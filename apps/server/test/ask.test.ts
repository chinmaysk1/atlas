// AI mode routes against a fake agent runner (a tiny HTTP server that streams NDJSON the way the real one
// does): auth + CSRF, the SSE stream (snapshot, deltas, steps, done), one run per thread, follow-ups carry the
// session + history, cancel aborts the runner request, end forgets the thread, and the run's MCP token is
// full scope only while the run lasts (purge only when the message asks for it).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError, createClient, createEventBus, createServices, migrate, seedDatabase, seedId, type AskEvent, type AtlasClient } from '@atlas/core';
import { createApp } from '../src/app';
import type { RunnerRequest } from '../src/ask/hub';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import { SetupCode } from '../src/setup-code';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.9', 'x-forwarded-proto': 'https' };

/** The fake runner: each POST /ask runs the next scenario (it gets the request, a line writer and the close signal). */
type Scenario = (body: RunnerRequest, write: (o: unknown) => void, closed: Promise<void>, res: ServerResponse) => Promise<void>;
interface FakeRunner {
  url: string;
  bodies: RunnerRequest[];
  auths: string[];
  next: Scenario[];
  close(): Promise<void>;
}
async function fakeRunner(): Promise<FakeRunner> {
  const f = { bodies: [] as RunnerRequest[], auths: [] as string[], next: [] as Scenario[] };
  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    for await (const c of req) raw += c;
    f.auths.push(req.headers.authorization ?? '');
    const body = JSON.parse(raw) as RunnerRequest;
    f.bodies.push(body);
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.flushHeaders();
    const closed = new Promise<void>((ok) => res.on('close', () => ok()));
    const scenario = f.next.shift() ?? (async (_b, w) => w({ type: 'done', text: 'ok', cli: 'claude' }));
    await scenario(body, (o) => res.write(`${JSON.stringify(o)}\n`), closed, res);
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  const port = (server.address() as { port: number }).port;
  return Object.assign(f, {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  });
}

interface Rig {
  app: ReturnType<typeof createApp>;
  web: AtlasClient;
  cookie: string;
  runner: FakeRunner;
  raw: (path: string, init?: RequestInit & { csrf?: boolean; cookie?: boolean }) => Promise<Response>;
  /** Collects stream events until `until` matches (or times out). */
  collect: (threadId: string, until: (e: AskEvent) => boolean, lastEventId?: number | null) => Promise<AskEvent[]>;
}

async function makeRig(opts: { configured?: boolean } = {}): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-ask-'));
  dirs.push(dataDir);
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const runner = await fakeRunner();
  const config: Config = {
    databaseUrl: url,
    port: 0,
    dataDir,
    webDist: null,
    publicOrigin: null,
    cookieSecure: true,
    trustProxy: true,
    rateLimitPerMinute: 1000,
    askRunnerUrl: opts.configured === false ? null : runner.url,
    askSecret: opts.configured === false ? null : 'shared-secret',
  };
  const app = createApp({ db, config, setupCode, services: createServices(db, createEventBus()) });
  const setup = await app.request('/api/setup', {
    method: 'POST',
    headers: { ...base, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: 'correct horse battery' }),
  });
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const web = createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...base, origin: ORIGIN, cookie } });
  const csrf = (await web.me()).csrfToken!;
  const raw: Rig["raw"] = async (path, init = {}) =>
    app.request(path, {
      ...init,
      headers: { ...base, origin: ORIGIN, 'content-type': 'application/json', ...(init.cookie === false ? {} : { cookie }), ...(init.csrf === false ? {} : { 'x-csrf-token': csrf }), ...(init.headers as object) },
    });
  // lastEventId 0 (default) replays the thread from its first event; null asks for a snapshot first
  const collect: Rig['collect'] = (threadId, until, lastEventId = 0) =>
    new Promise((ok, fail) => {
      const got: AskEvent[] = [];
      const timer = setTimeout(() => {
        stop();
        fail(new Error(`timed out; got ${JSON.stringify(got.map((e) => e.type))}`));
      }, 10_000);
      const stop = web.askSubscribe(
        threadId,
        (e) => {
          got.push(e);
          if (until(e)) {
            clearTimeout(timer);
            stop();
            ok(got);
          }
        },
        { lastEventId: lastEventId ?? undefined, validate: true },
      );
    });
  return { app, web, cookie, runner, raw, collect };
}

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  rig.app.ask.close();
  await rig.runner.close();
});
afterAll(async () => {
  await sql.end();
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const tick = (ms = 30) => new Promise((ok) => setTimeout(ok, ms));
async function waitFor(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timed out');
    await tick(20);
  }
}
const send = (body: unknown) => rig.raw('/api/ask', { method: 'POST', body: JSON.stringify(body) });

describe('AI mode routes', () => {
  it('needs a session and the CSRF token', async () => {
    expect((await rig.raw('/api/ask', { method: 'POST', body: JSON.stringify({ message: 'hi' }), cookie: false, csrf: false })).status).toBe(401);
    const r = await rig.raw('/api/ask', { method: 'POST', body: JSON.stringify({ message: 'hi' }), csrf: false });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: string }).error).toBe("bad_csrf");
    expect((await rig.raw('/api/ask', { method: 'POST', body: JSON.stringify({ message: '' }) })).status).toBe(400);
    expect((await rig.raw(`/api/ask/${seedId('spotter')}/stream`, { cookie: false })).status).toBe(401);
  });

  it('says plainly when AI mode is not set up', async () => {
    rig.app.ask.close();
    await rig.runner.close();
    rig = await makeRig({ configured: false });
    const r = await send({ message: 'hi' });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: 'ask_unavailable', message: expect.stringMatching(/not set up/) });
  });

  it('streams the answer: start, cli, steps with plain labels, text deltas, done; the run token is full scope only while it runs', async () => {
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    rig.runner.next.push(async (_b, w) => {
      w({ type: 'cli', cli: 'claude' });
      w({ type: 'session', cli: 'claude', id: '11111111-1111-4111-8111-111111111111' });
      w({ type: 'step', id: 't1', tool: 'mcp__atlas__search' });
      w({ type: 'step', id: 't2', tool: 'mcp__atlas__create_node' });
      w({ type: 'step', id: 't2', tool: 'mcp__atlas__create_node', input: { kind: 'place', title: 'Garden' } });
      await gate;
      w({ type: 'text', delta: 'Added the place ' });
      w({ type: 'text', delta: '**Garden**.' });
      w({ type: 'done', text: 'Added the place **Garden**.', cli: 'claude' });
    });
    const r = await send({ message: 'Add a place called Garden under Personal' });
    expect(r.status).toBe(201);
    const { threadId, runId } = (await r.json()) as { threadId: string; runId: string };
    const events = rig.collect(threadId, (e) => e.type === 'done');
    await waitFor(() => rig.runner.bodies.length > 0);

    // the runner got the run's own token: a working full-scope MCP token, no purge (not asked for)
    const body = rig.runner.bodies[0]!;
    expect(rig.runner.auths[0]).toBe('Bearer shared-secret');
    expect(body).toMatchObject({ runId, threadId, message: 'Add a place called Garden under Personal', history: [], session: null });
    expect(rig.app.ask.authenticate(body.mcpToken)).toMatchObject({ name: 'Ask Atlas', scope: 'full', purge: false });
    const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      fetch: async (input, init) => rig.app.request(input as string, init),
      requestInit: { headers: { ...base, authorization: `Bearer ${body.mcpToken}` } },
    });
    const mcp = new Client({ name: 'test', version: '1' });
    await mcp.connect(transport);
    const created = (await mcp.callTool({ name: 'create_node', arguments: { kind: 'note', title: 'Ask note', parentId: seedId('spotter') } })) as { isError?: boolean; content: { text: string }[] };
    expect(created.isError).toBeFalsy();
    expect(JSON.parse(created.content[0]!.text)).toMatchObject({ ok: true, title: 'Ask note' });
    const purge = (await mcp.callTool({ name: 'purge_node', arguments: { id: seedId('n1'), confirm: true } })) as { isError?: boolean; content: { text: string }[] };
    expect(purge.isError).toBe(true);
    expect(purge.content[0]!.text).toMatch(/needs the user to ask for a permanent delete/);
    await mcp.close();
    const act = await rig.web.activity({ limit: 3 });
    expect(act.some((a) => a.actor === 'Ask Atlas')).toBe(true);

    release();
    const got = await events;
    expect(got.map((e) => e.type)).toEqual(['start', 'cli', 'step', 'step', 'step', 'text', 'text', 'done']);
    const steps = got.filter((e) => e.type === 'step').map((e) => (e as Extract<AskEvent, { type: 'step' }>).step.label);
    expect(steps).toEqual(['Searching', 'Adding', 'Adding a place']);
    expect(got.at(-1)).toMatchObject({ type: 'done', text: 'Added the place **Garden**.', cli: 'claude' });
    await tick();
    // the token is gone with the run
    expect(rig.app.ask.authenticate(body.mcpToken)).toBeNull();
    const after = await rig.app.request('/mcp', {
      method: 'POST',
      headers: { ...base, 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${body.mcpToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(after.status).toBe(401);

    // a new stream sees the finished thread in its snapshot
    const snap = await rig.collect(threadId, (e) => e.type === 'snapshot', null);
    expect(snap[0]).toMatchObject({ type: 'snapshot', running: false, messages: [{ role: 'user', text: 'Add a place called Garden under Personal' }, { role: 'assistant', text: 'Added the place **Garden**.', cli: 'claude', pending: false }] });
  });

  it('one run per thread; a follow-up carries the session and the history; Last-Event-ID replays only what was missed', async () => {
    let release!: () => void;
    const gate = new Promise<void>((ok) => (release = ok));
    rig.runner.next.push(async (_b, w) => {
      w({ type: 'cli', cli: 'claude' });
      w({ type: 'session', cli: 'claude', id: '22222222-2222-4222-8222-222222222222' });
      await gate;
      w({ type: 'text', delta: 'First answer.' });
      w({ type: 'done', text: 'First answer.', cli: 'claude' });
    });
    const { threadId } = (await (await send({ message: 'First question' })).json()) as { threadId: string };
    await tick(50);
    const busy = await send({ threadId, message: 'Too soon' });
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ error: 'busy', message: expect.stringMatching(/Still answering/) });
    const firstEvents = rig.collect(threadId, (e) => e.type === 'done');
    release();
    const first = await firstEvents;
    await tick();
    const lastSeq = (first.at(-1) as { seq: number }).seq;

    rig.runner.next.push(async (_b, w) => {
      w({ type: 'cli', cli: 'codex', note: 'Claude Code hit its usage limit, so Codex is answering.' });
      w({ type: 'text', delta: 'Second answer.' });
      w({ type: 'done', text: 'Second answer.', cli: 'codex' });
    });
    expect((await send({ threadId, message: 'Follow-up' })).status).toBe(201);
    const replay = await rig.collect(threadId, (e) => e.type === 'done', lastSeq);
    expect(replay[0]!.type).toBe('start');
    expect(replay.map((e) => e.type)).toEqual(['start', 'cli', 'text', 'done']);
    expect(replay[1]).toMatchObject({ cli: 'codex', note: expect.stringMatching(/Codex is answering/) });
    const second = rig.runner.bodies[1]!;
    expect(second.session).toEqual({ cli: 'claude', id: '22222222-2222-4222-8222-222222222222' });
    expect(second.history).toEqual([
      { role: 'user', text: 'First question' },
      { role: 'assistant', text: 'First answer.', cli: 'claude' },
    ]);
  });

  it('Stop aborts the runner request (the runner kills the CLI); the thread stays', async () => {
    let runnerSawClose = false;
    rig.runner.next.push(async (_b, w, closed) => {
      w({ type: 'cli', cli: 'claude' });
      w({ type: 'text', delta: 'Working on it' });
      await closed;
      runnerSawClose = true;
    });
    const { threadId } = (await (await send({ message: 'Long question' })).json()) as { threadId: string };
    const events = rig.collect(threadId, (e) => e.type === 'error');
    await tick(100);
    expect((await rig.raw(`/api/ask/${threadId}/cancel`, { method: 'POST' })).status).toBe(200);
    const got = await events;
    expect(got.at(-1)).toMatchObject({ type: 'error', kind: 'cancelled', message: 'Stopped.' });
    await tick(200);
    expect(runnerSawClose).toBe(true);
    // the thread is still there for a follow-up
    rig.runner.next.push(async (_b, w) => w({ type: 'done', text: 'ok', cli: 'claude' }));
    expect((await send({ threadId, message: 'Again' })).status).toBe(201);
  });

  it('a runner error (usage limit) is relayed plainly', async () => {
    rig.runner.next.push(async (_b, w) => {
      w({ type: 'cli', cli: 'claude' });
      w({ type: 'error', kind: 'limit', message: 'Claude Code hit its usage limit (resets 3:00 PM).', resetAt: '2026-12-05T23:00:00.000Z' });
    });
    const { threadId } = (await (await send({ message: 'Hi' })).json()) as { threadId: string };
    const got = await rig.collect(threadId, (e) => e.type === 'error');
    expect(got.at(-1)).toMatchObject({ type: 'error', kind: 'limit', message: 'Claude Code hit its usage limit (resets 3:00 PM).', resetAt: '2026-12-05T23:00:00.000Z' });
  });

  it('closing AI mode ends the thread: the stream is gone and a follow-up is refused', async () => {
    const { threadId } = (await (await send({ message: 'Hi' })).json()) as { threadId: string };
    await rig.collect(threadId, (e) => e.type === 'done');
    expect((await rig.raw(`/api/ask/${threadId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await rig.raw(`/api/ask/${threadId}/stream`)).status).toBe(404);
    const r = await send({ threadId, message: 'Still there?' });
    expect(r.status).toBe(404);
    await expect(rig.web.askSend({ threadId, message: 'x' })).rejects.toBeInstanceOf(ApiError);
  });

  it('purge is allowed only when the message asks for a permanent delete', async () => {
    rig.runner.next.push(async (_b, w) => {
      await tick(200);
      w({ type: 'done', text: 'ok', cli: 'claude' });
    });
    await send({ message: 'Purge the trashed note Voice callout test for good' });
    await tick(50);
    expect(rig.app.ask.authenticate(rig.runner.bodies[0]!.mcpToken)?.purge).toBe(true);
  });

  it('the runner being down is an error in the chat, not a hang', async () => {
    await rig.runner.close();
    const { threadId } = (await (await send({ message: 'Hi' })).json()) as { threadId: string };
    const got = await rig.collect(threadId, (e) => e.type === 'error');
    expect(got.at(-1)).toMatchObject({ kind: 'unavailable' });
  });
});
