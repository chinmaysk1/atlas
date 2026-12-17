// SUGGESTION TUNING over HTTP and MCP: the rules routes, Propose messages and the runner kick, the runner's queue
// endpoint, the push messages, and the two filters through the agents' own tools.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_RULES, createClient, createEventBus, createServices, migrate, seedDatabase, seedId, type AtlasClient, type Services, type SseEvent } from '@atlas/core';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import type { PushPayload, PushSender, PushSub } from '../src/reminders/types';
import { SetupCode } from '../src/setup-code';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const spotter = seedId('spotter');

class RecordingPush implements PushSender {
  publicKey = 'unused';
  calls: PushPayload[] = [];
  async send(_sub: PushSub, payload: PushPayload) {
    this.calls.push(payload);
    return { kind: 'ok' as const };
  }
}

interface Rig {
  app: ReturnType<typeof createApp>;
  svc: Services;
  client: AtlasClient;
  push: RecordingPush;
  kicks: string[];
  events: SseEvent[];
  cookie: string;
  csrf: string;
  raw: (path: string, init?: RequestInit & { cookie?: string | null; csrf?: string | null }) => Promise<Response>;
  bearer: (path: string, secret: string | null) => Promise<Response>;
  connect: (name: string, scope?: 'full' | 'propose') => Promise<{ mcp: Client; secret: string }>;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens, push_subscriptions CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, suggestion_rules, suggestion_drops, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-tuning-'));
  dirs.push(dataDir);
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const config: Config = { databaseUrl: url, port: 0, dataDir, webDist: null, publicOrigin: null, cookieSecure: true, trustProxy: true, rateLimitPerMinute: 1000 };
  const push = new RecordingPush();
  const kicks: string[] = [];
  const bus = createEventBus();
  const events: SseEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const svc = createServices(db, bus);
  const app = createApp({ db, config, setupCode, services: svc, push, email: null, kick: (job) => kicks.push(job) });
  const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.9', 'x-forwarded-proto': 'https' };
  const setup = await app.request('/api/setup', { method: 'POST', headers: { ...base, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: 'correct horse battery' }) });
  expect(setup.status).toBe(201);
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const client = createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...base, origin: ORIGIN, cookie } });
  const csrf = (await client.me()).csrfToken!;
  await sql`INSERT INTO push_subscriptions (endpoint, p256dh, auth, label) VALUES ('https://push.example.test/send/1', 'k', 'a', 'iPhone')`;
  const raw: Rig['raw'] = async (path, init = {}) => {
    const headers: Record<string, string> = { ...base, 'content-type': 'application/json', origin: ORIGIN };
    if (init.cookie !== null) headers.cookie = init.cookie ?? cookie;
    if (init.csrf !== null) headers['x-csrf-token'] = init.csrf ?? csrf;
    return app.request(path, { ...init, headers: { ...headers, ...(init.headers as object) } });
  };
  return {
    app, svc, client, push, kicks, events, cookie, csrf, raw,
    bearer: async (path, secret) => app.request(path, { headers: { ...base, ...(secret ? { authorization: `Bearer ${secret}` } : {}) } }),
    connect: async (name, scope = 'propose') => {
      const t = await svc.tokens.create({ name, scope });
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: async (input, init) => app.request(input as string, init),
        requestInit: { headers: { ...base, authorization: `Bearer ${t.secret}` } },
      });
      const mcp = new Client({ name: 'test', version: '1' });
      await mcp.connect(transport);
      return { mcp, secret: t.secret };
    },
  };
}

let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterAll(async () => {
  await sql.end();
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
async function call(mcp: Client, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; data: Json; text: string }> {
  const r = (await mcp.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = r.content[0]!.text;
  let data: Json = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* an error message */
  }
  return { isError: !!r.isError, data, text };
}

const rule = (r: (typeof SEED_RULES)[number]) => ({ id: r.id, text: r.text, applies: r.applies, origin: r.origin });
const seedOp = () => ({ op: 'set_rules', baseVersion: 0, rules: SEED_RULES.map(rule), changes: SEED_RULES.map((r) => ({ ruleId: r.id, kind: 'add', why: 'Starting rule', evidence: [], source: 'decisions' })) });
const taskOp = (title: string) => ({ op: 'create_node', node: { kind: 'task', title, parentId: spotter } });

/** v1 active: the seed proposed over MCP by the runner and approved over REST. */
async function seedV1(runner: Client) {
  const p = await call(runner, 'propose', { op: seedOp(), reason: 'First rules' });
  expect(p.data.proposed).toBe(true);
  const approved = await rig.client.approveSuggestion(p.data.suggestionId);
  return { id: p.data.suggestionId as string, activityId: approved.activityId! };
}

describe('rules routes', () => {
  it('need a session; writes need CSRF', async () => {
    expect((await rig.raw('/api/rules', { cookie: null })).status).toBe(401);
    expect((await rig.raw('/api/rules', { method: 'PUT', cookie: null, body: '{}' })).status).toBe(401);
    expect((await rig.raw('/api/rules', { method: 'PUT', csrf: null, body: '{"baseVersion":0,"rules":[]}' })).status).toBe(403);
    expect((await rig.raw('/api/rules/revert', { method: 'POST', csrf: null, body: '{"version":1}' })).status).toBe(403);
    expect((await rig.raw('/api/suggestions/00000000-0000-4000-8000-000000000000/messages', { method: 'POST', csrf: null, body: '{"body":"x"}' })).status).toBe(403);
    expect((await rig.raw('/api/suggestions/00000000-0000-4000-8000-000000000000/revision/retry', { method: 'POST', cookie: null, body: '{}' })).status).toBe(401);
  });

  it('start empty; the seed proposal is approved into v1 with an Activity row, and the page data follows', async () => {
    expect(await rig.client.getRules()).toMatchObject({ version: 0, rules: [], versions: [], pendingSuggestionId: null, limits: { maxMessages: 5 } });
    const { mcp } = await rig.connect('runner');
    const p = await call(mcp, 'propose', { op: seedOp(), reason: 'First rules' });
    expect(p.data).toMatchObject({ proposed: true, title: 'Suggestion rules (v1): 4 starting rules' });
    expect((await rig.client.getRules()).pendingSuggestionId).toBe(p.data.suggestionId);
    const tray = (await rig.client.listSuggestions('pending')).suggestions.find((s) => s.id === p.data.suggestionId)!;
    expect(tray.op).toMatchObject({ op: 'set_rules', baseVersion: 0 });
    expect(tray.revision).toMatchObject({ state: 'none', used: 0, max: 5 });
    const done = await rig.client.approveSuggestion(p.data.suggestionId);
    const s = await rig.client.getRules();
    expect(s).toMatchObject({ version: 1, pendingSuggestionId: null });
    expect(s.rules.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(s.versions).toHaveLength(1);
    expect(s.versions[0]).toMatchObject({ version: 1, state: 'active', createdBy: 'seed', ruleCount: 4 });
    expect(rig.events.some((e) => e.type === 'rules' && e.version === 1)).toBe(true);
    const act = (await rig.client.activity({ limit: 5 })).find((a) => a.id === done.activityId)!;
    expect(act.summary).toMatch(/suggestion rules \(v1\)/);
    // Undo goes back to no rules
    await rig.client.undo(done.activityId!);
    expect(await rig.client.getRules()).toMatchObject({ version: 0, rules: [] });
  });

  it('a hand edit and Revert are new versions and are locked from the tuner', async () => {
    const { mcp } = await rig.connect('runner');
    await seedV1(mcp);
    const cur = await rig.client.getRules();
    const edited = await rig.client.putRules({ baseVersion: 1, rules: [...cur.rules.map((r) => ({ id: r.id, text: r.id === 'r3' ? 'Only projects with a repo.' : r.text, applies: r.applies })), { text: 'No shopping lists.', applies: ['extract'] }] });
    expect(edited.version).toBe(2);
    const after = await rig.client.getRules();
    expect(after.rules.find((r) => r.id === 'r3')).toMatchObject({ origin: 'you' });
    expect(after.rules.find((r) => r.text === 'No shopping lists.')).toMatchObject({ origin: 'you' });
    expect(after.versions.map((v) => `${v.version}:${v.state}`)).toEqual(['2:active', '1:retired']);
    await expect(rig.client.putRules({ baseVersion: 1, rules: [] })).rejects.toMatchObject({ status: 409 });
    const back = await rig.client.revertRules(1);
    expect(back.version).toBe(3);
    expect((await rig.client.getRules()).rules).toHaveLength(4);
    await expect(rig.client.revertRules(3)).rejects.toMatchObject({ status: 409 });
    await expect(rig.client.revertRules(99)).rejects.toMatchObject({ status: 404 });
  });
});

describe('Propose over HTTP', () => {
  async function proposal() {
    const { mcp } = await rig.connect('runner');
    const p = await call(mcp, 'propose', { op: seedOp(), reason: 'First rules' });
    rig.kicks.length = 0;
    rig.push.calls.length = 0;
    return { mcp, id: p.data.suggestionId as string };
  }

  it('a message queues a revision, kicks the runner once, and shows "queued" in the tray; a second message waits', async () => {
    const { id } = await proposal();
    const s = await rig.client.sendSuggestionMessage(id, 'Make rule 3 stricter');
    expect(s.revision).toMatchObject({ state: 'queued', used: 1 });
    expect(s.thread).toMatchObject([{ author: 'you', body: 'Make rule 3 stricter', diff: null }]);
    expect(rig.kicks).toEqual(['tune-revise']);
    await expect(rig.client.sendSuggestionMessage(id, 'and one more')).rejects.toMatchObject({ status: 409 });
    expect(rig.kicks).toEqual(['tune-revise']);
    // approve / dismiss wait for the agent
    await expect(rig.client.approveSuggestion(id)).rejects.toMatchObject({ status: 409 });
    await expect(rig.client.dismissSuggestion(id)).rejects.toMatchObject({ status: 409 });
    expect(rig.events.some((e) => e.type === 'suggestion' && e.op === 'updated' && e.suggestion.id === id)).toBe(true);
    await expect(rig.client.sendSuggestionMessage(id, '   ')).rejects.toMatchObject({ status: 400 });
  });

  it('the whole round trip: the runner claims, revises, and the user sees the reply; a push goes out', async () => {
    const { mcp, id } = await proposal();
    await rig.client.sendSuggestionMessage(id, 'Drop rule 4');
    const claim = await call(mcp, 'claim_revision');
    expect(claim.data).toMatchObject({ suggestionId: id, thread: [{ author: 'you', body: 'Drop rule 4' }] });
    expect((await rig.client.listSuggestions('pending')).suggestions.find((s) => s.id === id)!.revision!.state).toBe('working');
    const rules = SEED_RULES.slice(0, 3).map(rule);
    const done = await call(mcp, 'revise_suggestion', {
      id,
      op: { op: 'set_rules', baseVersion: 0, rules, changes: rules.map((r) => ({ ruleId: r.id, kind: 'add', why: 'Starting rule', evidence: [], source: 'decisions' })) },
      reply: 'Dropped rule 4.',
    });
    expect(done.isError).toBe(false);
    const s = (await rig.client.listSuggestions('pending')).suggestions.find((x) => x.id === id)!;
    expect(s.revision).toMatchObject({ state: 'none' });
    expect(s.thread.map((m) => m.author)).toEqual(['you', 'tune']);
    expect(s.thread[1]).toMatchObject({ body: 'Dropped rule 4.', diff: { removed: [{ id: 'r4' }] } });
    expect(s.op.op === 'set_rules' && s.op.rules).toHaveLength(3);
    await vi.waitFor(() => expect(rig.push.calls.map((c) => c.body)).toContain('Rules proposal revised'));
  });

  it('retry after a failure queues the same message and kicks again; the runner can release it for later', async () => {
    const { mcp, id } = await proposal();
    await rig.client.sendSuggestionMessage(id, 'x');
    await call(mcp, 'claim_revision');
    await call(mcp, 'release_revision', { id, until: '2999-01-01T00:00:00Z', note: 'Out of Claude usage until 3:10 PM, will retry then' });
    const waiting = (await rig.client.listSuggestions('pending')).suggestions.find((s) => s.id === id)!;
    expect(waiting.revision).toMatchObject({ state: 'queued', note: 'Out of Claude usage until 3:10 PM, will retry then', until: '2999-01-01T00:00:00.000Z' });
    expect((await call(mcp, 'claim_revision')).data).toEqual({ none: true }); // not before the time
    await call(mcp, 'fail_revision', { id, error: 'Could not revise' });
    expect((await rig.client.listSuggestions('pending')).suggestions.find((s) => s.id === id)!.revision).toMatchObject({ state: 'failed', note: 'Could not revise' });
    rig.kicks.length = 0;
    const again = await rig.client.retrySuggestionRevision(id);
    expect(again.revision!.state).toBe('queued');
    expect(again.thread).toHaveLength(1); // the same message, not a new one
    expect(rig.kicks).toEqual(['tune-revise']);
    await expect(rig.client.retrySuggestionRevision(id)).rejects.toMatchObject({ status: 409 });
  });

  it('a message on anything but a rules proposal is refused, and no kick happens', async () => {
    const { mcp } = await rig.connect('runner');
    const p = await call(mcp, 'propose', { op: taskOp('A plain task'), reason: 'r' });
    await expect(rig.client.sendSuggestionMessage(p.data.suggestionId, 'hi')).rejects.toMatchObject({ status: 409 });
    expect(rig.kicks).toEqual([]);
  });

  it('pushes "to review" when a rules proposal lands, and says how many changes; plain suggestions do not push', async () => {
    const { mcp } = await rig.connect('runner');
    await call(mcp, 'propose', { op: taskOp('A plain task'), reason: 'r' });
    expect(rig.push.calls).toEqual([]);
    const p = await call(mcp, 'propose', { op: seedOp(), reason: 'First rules' });
    await vi.waitFor(() => expect(rig.push.calls).toMatchObject([{ title: 'Suggestion rules', body: '4 starting rules to review', tag: 'atlas-rules' }]));
    await rig.client.approveSuggestion(p.data.suggestionId);
    rig.push.calls.length = 0;
    const cur = (await rig.client.getRules()).rules.map((r) => ({ id: r.id, text: r.text, applies: r.applies, origin: r.origin }));
    // a later proposal built on the active version
    const op = { op: 'set_rules', baseVersion: 1, rules: cur.filter((r) => r.id !== 'r4'), changes: [{ ruleId: 'r4', kind: 'remove', why: 'No longer needed', evidence: [], source: 'decisions' }] };
    expect((await call(mcp, 'propose', { op, reason: 'weekly' })).isError).toBe(true); // a removal with no decisions behind it is refused, and no push goes out
    expect(rig.push.calls).toEqual([]);
  });
});

describe('the runner queue endpoint', () => {
  it('answers a propose or full token with the count of messages waiting, and nobody else', async () => {
    const { mcp, secret } = await rig.connect('runner');
    const p = await call(mcp, 'propose', { op: seedOp(), reason: 'First rules' });
    expect(await (await rig.bearer('/api/tune/queue', secret)).json()).toEqual({ queued: 0, nextAt: null });
    await rig.client.sendSuggestionMessage(p.data.suggestionId, 'hi');
    expect(await (await rig.bearer('/api/tune/queue', secret)).json()).toEqual({ queued: 1, nextAt: null });
    expect((await rig.bearer('/api/tune/queue', null)).status).toBe(401);
    expect((await rig.bearer('/api/tune/queue', 'nope')).status).toBe(401);
    const importer = await rig.svc.tokens.create({ name: 'pc', scope: 'import' });
    expect((await rig.bearer('/api/tune/queue', importer.secret)).status).toBe(403);
    // the session cookie alone does not open it
    expect((await rig.raw('/api/tune/queue')).status).toBe(401);
    // another agent's proposals are not counted for this runner
    const other = await rig.connect('someone-else');
    expect(await (await rig.bearer('/api/tune/queue', other.secret)).json()).toEqual({ queued: 0, nextAt: null });
  });
});

describe('the filters, through the agents\' tools', () => {
  it('a proposal the user dismissed is refused with a plain note (and counted); an approved twin goes through', async () => {
    const { mcp } = await rig.connect('runner');
    const first = await call(mcp, 'propose', { op: taskOp('Paste the key'), reason: 'r' });
    await rig.client.dismissSuggestion(first.data.suggestionId);
    const again = await call(mcp, 'propose', { op: taskOp('  paste the KEY '), reason: 'r' });
    expect(again.data).toMatchObject({ proposed: false, dropped: 'dismissed_before' });
    expect(again.data.note).toMatch(/dismissed/);
    expect((await rig.client.listSuggestions('pending')).suggestions.filter((x) => x.title.includes('Paste the key'))).toHaveLength(0);
    const counts = await call(mcp, 'get_drop_counts', { since: new Date(Date.now() - 60_000).toISOString() });
    expect(counts.data).toMatchObject({ dismissedBefore: 1, stale: 0, total: 1 });
    // another title is fine
    expect((await call(mcp, 'propose', { op: taskOp('Something else'), reason: 'r' })).data.proposed).toBe(true);
    // the same through write tools of a propose-only token
    const viaCreate = await call(mcp, 'create_node', { kind: 'task', title: 'Paste the key', parentId: spotter });
    expect(viaCreate.data).toMatchObject({ proposed: false });
  });

  it('an update built on a chat memory older than the project\'s last edit is refused; a newer one is not', async () => {
    const { mcp } = await rig.connect('runner');
    const patch = { bodyMd: 'Status: shipped.' };
    const op = { op: 'update_node', id: spotter, patch };
    const stale = await rig.svc.suggestions.proposeFiltered({ op, reason: 'r', sourceRef: 'claude:old', sourceAt: new Date('2020-01-01T00:00:00Z') }, 'runner');
    expect(stale).toMatchObject({ dropped: 'stale' });
    const fresh = await rig.svc.suggestions.proposeFiltered({ op, reason: 'r', sourceRef: 'claude:new', sourceAt: new Date(Date.now() + 60_000) }, 'runner');
    expect(fresh.suggestion).toBeTruthy();
    const counts = await call(mcp, 'get_drop_counts', { since: new Date(Date.now() - 60_000).toISOString() });
    expect(counts.data).toMatchObject({ stale: 1 });
  });

  it('through the import API a stale status update is refused (the import counts only what was filed)', async () => {
    const importer = await rig.svc.tokens.create({ name: 'pc', scope: 'import' });
    const runner = await rig.svc.tokens.create({ name: 'runner', scope: 'propose' });
    const post = (path: string, secret: string, body: unknown) => rig.raw(path, { method: 'POST', csrf: null, cookie: null, headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(body) });
    const row = { id: 'a'.repeat(64), tool: 'claude', sessionId: 'old-chat', role: 'user', project: 'spotter', text: 'Spotter status chat', at: '2020-01-01T00:00:00.000Z' };
    expect((await post('/api/import', importer.secret, { excerpts: [row] })).status).toBe(200);
    const claim = (await (await post('/api/import/claim', runner.secret, {})).json()) as Json;
    const c = { excerptId: row.id, kind: 'project', title: 'Spotter', bodyMd: 'Status: v9 shipped.', reason: 'Chat', home: { area: 'Projects', district: 'Software' } };
    const acked = (await (await post('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates: [c] })).json()) as Json;
    expect(acked.proposed).toBe(0);
    expect((await rig.svc.rules.dropCounts(new Date(Date.now() - 60_000))).stale).toBe(1);
  });
});

describe('the agents\' rules tools', () => {
  it('get_rules gives all rules or the ones for a job; get_tuning_inputs counts decisions', async () => {
    const { mcp } = await rig.connect('runner');
    expect((await call(mcp, 'get_rules')).data).toMatchObject({ version: 0, rules: [], pendingProposal: null });
    await seedV1(mcp);
    const all = await call(mcp, 'get_rules');
    expect(all.data.rules).toHaveLength(4);
    const links = await call(mcp, 'get_rules', { job: 'links' });
    expect(links.data.rules.map((r: { id: string }) => r.id)).toEqual(['r4']); // only the "all" rule
    const extract = await call(mcp, 'get_rules', { job: 'extract' });
    expect(extract.data.rules.map((r: { id: string }) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    const inputs = await call(mcp, 'get_tuning_inputs');
    expect(inputs.data).toMatchObject({ activeVersion: 1, newDecisions: 0, minDecisions: 10, pending: null });
  });

  it('bulk_apply and the rules ops: bulk_apply refuses a rules change; another agent cannot revise or release', async () => {
    const full = await rig.connect('boss', 'full');
    const bulk = await call(full.mcp, 'bulk_apply', { ops: [seedOp()] });
    expect(bulk.isError).toBe(true);
    expect((await rig.client.getRules()).version).toBe(0);
    const runner = await rig.connect('runner');
    const p = await call(runner.mcp, 'propose', { op: seedOp(), reason: 'First rules' });
    await rig.client.sendSuggestionMessage(p.data.suggestionId, 'hi');
    const intruder = await rig.connect('intruder');
    expect((await call(intruder.mcp, 'claim_revision')).data).toEqual({ none: true });
    expect((await call(intruder.mcp, 'revise_suggestion', { id: p.data.suggestionId, op: seedOp(), reply: 'mine now' })).isError).toBe(true);
    expect((await call(intruder.mcp, 'fail_revision', { id: p.data.suggestionId, error: 'x' })).isError).toBe(true);
    expect((await call(intruder.mcp, 'release_revision', { id: p.data.suggestionId })).isError).toBe(true);
  });

  it('a rules proposal cannot be withdrawn while the agent is revising it, and a second proposal waits for the first', async () => {
    const { mcp } = await rig.connect('runner');
    const p = await call(mcp, 'propose', { op: seedOp(), reason: 'First rules' });
    expect((await call(mcp, 'propose', { op: seedOp(), reason: 'again' })).isError).toBe(true);
    await rig.client.sendSuggestionMessage(p.data.suggestionId, 'hi');
    expect((await call(mcp, 'withdraw_suggestion', { id: p.data.suggestionId })).isError).toBe(true);
    await call(mcp, 'fail_revision', { id: p.data.suggestionId, error: 'x' });
    expect((await call(mcp, 'withdraw_suggestion', { id: p.data.suggestionId })).isError).toBe(false);
    expect((await rig.client.getRules()).pendingSuggestionId).toBeNull();
  });
});
