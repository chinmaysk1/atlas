// LOCATIONS on the server: REST (one location at a time), MCP (agents read them in get_node/get_context and
// set or propose them with update_node), the importer's session folders and project suggestions with folders.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createClient, createEventBus, createServices, migrate, projectFolder, routes, seedDatabase, seedId, type AtlasClient, type Services } from '@atlas/core';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import { SetupCode } from '../src/setup-code';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const id = seedId;
const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.7', 'x-forwarded-proto': 'https' };

interface Rig {
  app: ReturnType<typeof createApp>;
  svc: Services;
  web: AtlasClient;
  connect: (name: string, scope?: 'full' | 'propose') => Promise<Client>;
  post: (path: string, secret: string, body: unknown) => Promise<Response>;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts, import_sessions RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-loc-'));
  dirs.push(dataDir);
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const config: Config = { databaseUrl: url, port: 0, dataDir, webDist: null, publicOrigin: null, cookieSecure: true, trustProxy: true, rateLimitPerMinute: 1000 };
  const svc = createServices(db, createEventBus());
  const app = createApp({ db, config, setupCode, services: svc });
  const setup = await app.request('/api/setup', {
    method: 'POST',
    headers: { ...base, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: 'correct horse battery' }),
  });
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const web = createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...base, origin: ORIGIN, cookie } });
  return {
    app,
    svc,
    web,
    connect: async (name, scope = 'full') => {
      const t = await svc.tokens.create({ name, scope });
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: async (input, init) => app.request(input as string, init),
        requestInit: { headers: { ...base, authorization: `Bearer ${t.secret}` } },
      });
      const mcp = new Client({ name: 'test', version: '1' });
      await mcp.connect(transport);
      return mcp;
    },
    post: async (path, secret, body) =>
      app.request(path, { method: 'POST', headers: { ...base, 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(body) }),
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

const spotter = id('spotter');

describe('REST', () => {
  it('adds, edits and removes a location; bad values are refused with a readable message', async () => {
    const a = await rig.web.addLocation(spotter, { kind: 'folder', value: 'C:/Users/chinm/spotter', label: 'Code' });
    const loc = a.node.locations![0]!;
    expect(loc).toMatchObject({ kind: 'folder', value: 'C:\\Users\\chinm\\spotter', label: 'Code' });
    const e = await rig.web.updateLocation(spotter, loc.id, { label: null });
    expect(e.node.locations![0]!.label).toBeNull();
    const bad = await rig.web.addLocation(spotter, { kind: 'folder', value: '\\\\nas\\music' }).catch((x: unknown) => x as { status: number; message: string });
    expect(bad).toMatchObject({ status: 400 });
    const js = await rig.web.addLocation(spotter, { kind: 'url', value: 'javascript:alert(1)' }).catch((x: unknown) => x as { status: number });
    expect(js).toMatchObject({ status: 400 });
    await rig.web.removeLocation(spotter, loc.id);
    expect((await rig.web.getNode(spotter, 0)).node.locations).toEqual([]);
    // the web app's own path: update_node through /sync carries the list too
    const sync = await rig.web.sync([{ opId: 'loc-op-1', op: 'update_node', id: spotter, patch: { locations: [{ value: 'https://github.com/x/spotter' }] } }]);
    expect(sync.results[0]).toMatchObject({ status: 'ok' });
    expect((await rig.web.world()).places.find((p) => p.id === spotter)!.locations).toMatchObject([{ kind: 'url', value: 'https://github.com/x/spotter' }]);
  });
});

describe('MCP', () => {
  it('get_node and get_context show locations (own, else the nearest parent’s); update_node sets them when asked', async () => {
    const mcp = await rig.connect('claude');
    const note = await rig.web.createNode({ kind: 'note', title: 'Callouts', parentId: spotter });
    const added = await call(mcp, 'update_node', { id: spotter, addLocations: [{ value: 'C:\\Users\\chinm\\spotter', label: 'Repo' }] });
    expect(added.isError).toBe(false);
    const node = await call(mcp, 'get_node', { id: spotter, depth: 0 });
    expect(node.data.locations).toEqual([{ id: expect.any(String), kind: 'folder', value: 'C:\\Users\\chinm\\spotter', label: 'Repo' }]);
    const ctx = await call(mcp, 'get_context', { id: note.node.id });
    expect(ctx.data.node.locations).toBeUndefined();
    expect(ctx.data.node.inheritedLocations).toMatchObject({ from: { id: spotter, title: 'Spotter' }, locations: [{ value: 'C:\\Users\\chinm\\spotter' }] });
    const projCtx = await call(mcp, 'get_context', { project: 'Spotter' });
    expect(projCtx.data.node.locations).toHaveLength(1);
    // addLocations again with the same folder: no duplicate
    await call(mcp, 'update_node', { id: spotter, addLocations: [{ value: 'c:/users/chinm/spotter' }] });
    expect((await rig.web.getNode(spotter, 0)).node.locations).toHaveLength(1);
    // a bad path fails the call
    const bad = await call(mcp, 'update_node', { id: spotter, addLocations: [{ kind: 'folder', value: '\\\\server\\share' }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Network paths/);
    // descriptions tell agents what locations are for
    const tools = (await mcp.listTools()).tools;
    expect(tools.find((t) => t.name === 'update_node')!.description).toMatch(/locations/i);
    expect(tools.find((t) => t.name === 'get_context')!.description).toMatch(/locations/i);
  });

  it('a propose-only agent’s location becomes a suggestion; the user can edit its folder, then approve', async () => {
    const mcp = await rig.connect('codex', 'propose');
    const r = await call(mcp, 'update_node', { id: spotter, addLocations: [{ value: 'C:\\Users\\chinm\\spoter' }], reason: 'Found the repo' });
    expect(r.data).toMatchObject({ proposed: true });
    expect((await rig.web.getNode(spotter, 0)).node.locations).toEqual([]);
    const s = await rig.web.setSuggestionLocations(r.data.suggestionId, [{ kind: 'folder', value: 'C:\\Users\\chinm\\spotter' }]);
    expect(s.op).toMatchObject({ op: 'update_node', patch: { locations: [{ value: 'C:\\Users\\chinm\\spotter' }] } });
    await rig.web.approveSuggestion(s.id);
    expect((await rig.web.getNode(spotter, 0)).node.locations).toMatchObject([{ kind: 'folder', value: 'C:\\Users\\chinm\\spotter' }]);
  });
});

describe('import session folders', () => {
  it('classifies folders: home and tool folders are not project folders', () => {
    expect(projectFolder('C:\\Users\\chinm\\atlas')).toBe('C:\\Users\\chinm\\atlas');
    expect(projectFolder('c:/Users/chinm/Music/Projects/track1/')).toBe('C:\\Users\\chinm\\Music\\Projects\\track1');
    expect(projectFolder('C:\\Users\\chinm\\spotter\\.claude\\worktrees\\fix')).toBe('C:\\Users\\chinm\\spotter');
    for (const no of ['C:\\Users\\chinm', 'C:\\Users\\chinm\\', 'C:\\', 'C:\\Users\\chinm\\.lavish', 'C:\\Users\\chinm\\.claude\\projects', 'C:\\Users\\chinm\\AppData\\Local\\Temp\\claude\\x\\scratchpad', '/tmp/x', '', null]) {
      expect(projectFolder(no), String(no)).toBeNull();
    }
  });

  it('stores session folders (import scope only); a claim gives each session’s project folder and the project suggestion carries it', async () => {
    const importer = await rig.svc.tokens.create({ name: 'pc', scope: 'import' });
    const runner = await rig.svc.tokens.create({ name: 'runner', scope: 'propose' });
    const sessions = [
      { tool: 'claude', sessionId: 'sess-atlas', cwd: 'C:/Users/chinm/btb', project: 'btb' },
      { tool: 'claude', sessionId: 'sess-home', cwd: 'C:\\Users\\chinm', project: 'chinm' },
    ];
    expect((await rig.post('/api/import/sessions', runner.secret, { sessions })).status).toBe(403);
    expect(await (await rig.post('/api/import/sessions', importer.secret, { sessions })).json()).toEqual({ stored: 2 });
    // sent again (folder changed): the newest wins
    await rig.post('/api/import/sessions', importer.secret, { sessions: [{ ...sessions[0], cwd: 'C:\\Users\\chinm\\beyond-the-backtest' }] });
    expect((await rig.post('/api/import/sessions', importer.secret, { sessions: [{ tool: 'claude', sessionId: 'bad id!', cwd: 'x' }] })).status).toBe(400);
    const ex = (n: number, sessionId: string, project: string, text: string) => ({
      id: n.toString(16).padStart(64, '0'), tool: 'claude', sessionId, role: 'user', project, text, at: '2026-11-28T21:14:00.000Z',
    });
    const rows = [ex(1, 'sess-atlas', 'atlas', 'Atlas: next is locations'), ex(2, 'sess-home', 'chinm', 'Buy a new mic stand'), ex(3, 'sess-old', '.lavish', 'Spotter release')];
    await rig.post('/api/import', importer.secret, { excerpts: rows });
    const claim = routes.importClaim.res.parse(await (await rig.post('/api/import/claim', runner.secret, {})).json());
    expect(claim.sessions).toEqual(expect.arrayContaining([
      { tool: 'claude', sessionId: 'sess-atlas', folder: 'C:\\Users\\chinm\\beyond-the-backtest' },
      { tool: 'claude', sessionId: 'sess-home', folder: null },
    ]));
    // home/tool-folder chats have no project name: the model classifies them by content
    expect(Object.fromEntries(claim.excerpts.map((e) => [e.sessionId, e.project]))).toEqual({ 'sess-atlas': 'beyond-the-backtest', 'sess-home': '', 'sess-old': '' });
    const candidates = [
      // no folder named, but the title matches the chat's folder name
      { excerptId: rows[0]!.id, kind: 'project', title: 'Beyond the Backtest', home: { area: 'School', district: 'Cal Poly' }, bodyMd: 'Senior project.\nNext: results.', reason: 'The chat' },
      // a folder the model made up is ignored
      { excerptId: rows[2]!.id, kind: 'project', title: 'Kart Club', home: { area: 'Projects', district: 'Software' }, bodyMd: 'x', reason: 'The chat', folder: 'C:\\Users\\chinm\\bilvo' },
    ];
    expect(await (await rig.post('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates })).json()).toEqual({ proposed: 2 });
    const queue = (await rig.web.listSuggestions('pending')).suggestions;
    const op = (title: string) => queue.find((s) => s.op.op === 'create_node' && s.op.node.title === title)!.op as { node: { locations?: unknown[] } };
    expect(op('Beyond the Backtest').node.locations).toEqual([{ kind: 'folder', value: 'C:\\Users\\chinm\\beyond-the-backtest', label: null }]);
    expect(op('Kart Club').node.locations).toBeUndefined();
    // approving makes the place with its folder
    const atlas = queue.find((s) => s.op.op === 'create_node' && s.op.node.title === 'Beyond the Backtest')!;
    const done = await rig.web.approveSuggestion(atlas.id);
    expect((await rig.web.getNode(done.focus!.placeId, 0)).node.locations).toMatchObject([{ kind: 'folder', value: 'C:\\Users\\chinm\\beyond-the-backtest' }]);
  });

  it('an existing project without a folder gets it through a status update suggestion', async () => {
    const importer = await rig.svc.tokens.create({ name: 'pc2', scope: 'import' });
    const runner = await rig.svc.tokens.create({ name: 'runner2', scope: 'propose' });
    await rig.post('/api/import/sessions', importer.secret, { sessions: [{ tool: 'codex', sessionId: 'sp-1', cwd: 'C:\\Users\\chinm\\spotter\\src' }] });
    const row = { id: 'a'.repeat(64), tool: 'codex', sessionId: 'sp-1', role: 'user', project: 'src', text: 'Spotter: clips recorded', at: '2026-11-28T21:14:00.000Z' };
    await rig.post('/api/import', importer.secret, { excerpts: [row] });
    const claim = routes.importClaim.res.parse(await (await rig.post('/api/import/claim', runner.secret, {})).json());
    // no title match with the folder name ("src"), but the model named the session's folder
    const candidates = [{ excerptId: row.id, kind: 'project', title: 'Spotter', bodyMd: '', reason: 'The chat', folder: 'C:\\Users\\chinm\\spotter\\src' }];
    expect(await (await rig.post('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates })).json()).toEqual({ proposed: 1 });
    const s = (await rig.web.listSuggestions('pending')).suggestions[0]!;
    expect(s.op).toMatchObject({ op: 'update_node', id: spotter, patch: { locations: [{ kind: 'folder', value: 'C:\\Users\\chinm\\spotter\\src' }] } });
    expect((s.op as { patch: { bodyMd?: string } }).patch.bodyMd).toBeUndefined();
  });
});
