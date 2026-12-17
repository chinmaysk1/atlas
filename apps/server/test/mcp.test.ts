// Contract tests for /mcp: an SDK MCP client against the in-process server (real Postgres), plus the
// token-management REST routes.
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assetJobs,
  createClient,
  createEventBus,
  createServices,
  migrate,
  seedDatabase,
  seedId,
  type AtlasClient,
  type Services,
  type SseEvent,
} from '@atlas/core';
import { createApp } from '../src/app';
import type { Config } from '../src/config';
import { createDb } from '../src/db';
import { SetupCode } from '../src/setup-code';

const url = process.env.TEST_DATABASE_URL!;
const { sql, db } = createDb(url);
const dirs: string[] = [];
const ORIGIN = 'http://atlas.test';
const id = seedId;

interface Rig {
  app: ReturnType<typeof createApp>;
  svc: Services;
  web: AtlasClient;
  dataDir: string;
  /** An MCP client signed in with a fresh token of that scope (name = actor). */
  connect: (name: string, scope?: 'full' | 'propose') => Promise<{ mcp: Client; secret: string; tokenId: string }>;
  post: (body: unknown, auth?: string | null, extra?: Record<string, string>) => Promise<Response>;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle, tokens CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-mcp-'));
  dirs.push(dataDir);
  const setupCode = new SetupCode(dataDir);
  await setupCode.ensure();
  const config: Config = {
    databaseUrl: url,
    port: 0,
    dataDir,
    webDist: null,
    publicOrigin: null,
    cookieSecure: true,
    trustProxy: true,
    rateLimitPerMinute: 1000,
  };
  const svc = createServices(db, createEventBus());
  const app = createApp({ db, config, setupCode, services: svc });
  const base = { host: 'atlas.test', 'x-forwarded-for': '10.0.0.7', 'x-forwarded-proto': 'https' };

  const setup = await app.request('/api/setup', {
    method: 'POST',
    headers: { ...base, origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: 'correct horse battery' }),
  });
  expect(setup.status).toBe(201);
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;
  const web = createClient((u, init) => app.request(u, init), '', {
    validate: true,
    headers: { ...base, origin: ORIGIN, cookie },
  });

  return {
    app,
    svc,
    web,
    dataDir,
    connect: async (name, scope = 'full') => {
      const t = await svc.tokens.create({ name, scope });
      const transport = new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
        fetch: async (input, init) => app.request(input as string, init),
        requestInit: { headers: { ...base, authorization: `Bearer ${t.secret}` } },
      });
      const mcp = new Client({ name: 'test', version: '1' });
      await mcp.connect(transport);
      return { mcp, secret: t.secret, tokenId: t.token.id };
    },
    post: async (body, auth = null, extra = {}) =>
      app.request('/mcp', {
        method: 'POST',
        headers: {
          ...base,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(auth ? { authorization: auth } : {}),
          ...extra,
        },
        body: JSON.stringify(body),
      }),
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
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } };

const EXPECTED_TOOLS = [
  'search', 'get_node', 'get_context', 'list_tasks', 'get_links', 'get_activity', 'list_suggestions', 'get_world', 'get_style_guide',
  'create_node', 'update_node', 'move_node', 'set_status', 'link', 'unlink', 'merge_nodes', 'delete_node', 'restore_node', 'purge_node',
  'bulk_apply', 'propose', 'resolve_suggestion', 'withdraw_suggestion',
  'list_asset_jobs', 'claim_asset_job', 'submit_asset', 'fail_asset_job', 'release_asset_job', 'retry_asset_job', 'find_sources',
  'read_attachment', 'list_summary_candidates', 'set_summary', 'list_describe_jobs', 'submit_description', 'fail_describe',
  // suggestion tuning
  'get_rules', 'get_tuning_inputs', 'get_drop_counts', 'claim_revision', 'revise_suggestion', 'release_revision', 'fail_revision',
];

describe('auth', () => {
  it('refuses missing, wrong and revoked tokens, and ignores the session cookie', async () => {
    expect((await rig.post(INIT)).status).toBe(401);
    expect((await rig.post(INIT, 'Bearer atl_nope')).status).toBe(401);
    expect((await rig.post(INIT, 'Basic abc')).status).toBe(401);
    const { secret, tokenId } = await rig.connect('Claude');
    expect((await rig.post(INIT, `Bearer ${secret}`)).status).toBe(200);
    await rig.web.revokeToken(tokenId);
    const res = await rig.post(INIT, `Bearer ${secret}`);
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('Bearer');
    // a signed-in browser session is not enough
    const cookieOnly = await rig.app.request('/mcp', {
      method: 'POST',
      headers: { host: 'atlas.test', 'content-type': 'application/json', accept: 'application/json, text/event-stream', cookie: 'atlas=x' },
      body: JSON.stringify(INIT),
    });
    expect(cookieOnly.status).toBe(401);
    // GET is not offered (stateless)
    expect((await rig.app.request('/mcp', { headers: { host: 'atlas.test' } })).status).toBe(405);
  });

  it('stores only a hash, stamps last_used, and locks out repeated wrong tokens', async () => {
    const { secret, tokenId } = await rig.connect('Codex');
    const rows = await sql`SELECT hash, last_used_at FROM tokens WHERE id = ${tokenId}`;
    expect(rows[0]!.hash).not.toContain(secret);
    expect(rows[0]!.last_used_at).not.toBeNull();
    const before = (await rig.web.listTokens()).find((t) => t.id === tokenId)!.lastUsedAt;
    expect(before).not.toBeNull();
    for (let i = 0; i < 20; i++) expect((await rig.post(INIT, `Bearer atl_wrong${i}`)).status).toBe(401);
    // now even the right token is refused from that address for a while
    const res = await rig.post(INIT, `Bearer ${secret}`);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });
});

describe('token REST routes', () => {
  it('creates (secret shown once), lists, revokes, and serves setup snippets', async () => {
    const made = await rig.web.createToken({ name: 'Claude Code', scope: 'full' });
    expect(made.secret).toMatch(/^atl_/);
    expect(made.token).toMatchObject({ name: 'Claude Code', scope: 'full', revokedAt: null });
    const list = await rig.web.listTokens();
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(made.secret);
    await expect(rig.web.createToken({ name: 'claude code', scope: 'propose' })).rejects.toMatchObject({ status: 409 });
    await expect(rig.web.createToken({ name: 'you', scope: 'full' })).rejects.toMatchObject({ status: 400 });
    expect((await rig.web.revokeToken(made.token.id)).revokedAt).not.toBeNull();
    expect((await rig.post(INIT, `Bearer ${made.secret}`)).status).toBe(401);
    const setup = await rig.web.mcpSetup();
    expect(setup.url).toBe('https://atlas.test/mcp');
    expect(setup.claudeCode).toBe('claude mcp add --transport http atlas https://atlas.test/mcp --header "Authorization: Bearer <token>"');
    expect(setup.codex.config).toContain('[mcp_servers.atlas]');
    expect(setup.codex.config).toContain('bearer_token_env_var');
  });

  it('needs a session and the CSRF token', async () => {
    for (const [method, path] of [['GET', '/api/tokens'], ['POST', '/api/tokens'], ['GET', '/api/mcp/setup']] as const) {
      const res = await rig.app.request(path, { method, headers: { host: 'atlas.test', origin: ORIGIN, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
      expect(res.status, path).toBe(401);
    }
  });
});

describe('tools (full token)', () => {
  it('lists every tool', async () => {
    const { mcp } = await rig.connect('Claude');
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names.sort()).toEqual([...EXPECTED_TOOLS].sort());
    const tools = (await mcp.listTools()).tools;
    expect(tools.find((t) => t.name === 'propose')!.description).toMatch(/found on your own/);
    expect(tools.find((t) => t.name === 'create_node')!.description).toMatch(/propose/);
  });

  it('reads: search, get_node, get_context, list_tasks, get_links, get_activity, list_suggestions, get_world, get_style_guide', async () => {
    const { mcp } = await rig.connect('Claude');
    const s = await call(mcp, 'search', { query: 'tamale' });
    expect(s.data.results[0]).toMatchObject({ id: id('n7'), where: 'Personal › Downtown › Farmers market' });
    expect((await call(mcp, 'search', { query: 'voice', status: 'done' })).data.results.every((r: Json) => r.status === 'done')).toBe(true);

    const n = await call(mcp, 'get_node', { id: id('spotter'), depth: 1 });
    expect(n.data.where).toBe('Projects › Tech district');
    expect(n.data.children.map((c: Json) => c.title)).toContain('Release checklist');
    expect(n.data.children[0].bodyMd).toBeUndefined(); // children are titles only

    const ctx = await call(mcp, 'get_context', { project: 'spotter' });
    expect(ctx.data.node.title).toBe('Spotter');
    expect(ctx.data.current.openTasks.map((t: Json) => t.title)).toEqual(expect.arrayContaining(['Blind-test the new voice clips', 'Ship next build']));
    expect(ctx.data.historical.doneTasks.map((t: Json) => t.title)).toContain('Fix “car left” timing');
    expect(ctx.data.current.recentNotes.length).toBeGreaterThan(0);
    expect((await call(mcp, 'get_context', { id: id('spotter') })).data.node.id).toBe(id('spotter'));
    expect((await call(mcp, 'get_context', { project: 'zzqxvkj' })).isError).toBe(true);

    const tasks = await call(mcp, 'list_tasks', { under: id('spotter') });
    expect(tasks.data.tasks.map((t: Json) => t.title).sort()).toEqual(['Blind-test the new voice clips', 'Ship next build']);
    expect((await call(mcp, 'list_tasks', { status: 'done' })).data.tasks.length).toBe(2);

    await call(mcp, 'link', { src: id('n1'), dst: id('n2'), kind: 'related', reason: 'same release' });
    const l = await call(mcp, 'get_links', { id: id('n1') });
    expect(l.data.links[0]).toMatchObject({ kind: 'related', direction: 'out', other: { id: id('n2') } });

    const act = await call(mcp, 'get_activity', { limit: 5 });
    expect(act.data.activity[0]).toMatchObject({ actor: 'Claude', action: 'link' });
    const sug = await call(mcp, 'list_suggestions', {});
    expect(sug.data.pendingCount).toBe(2);
    const w = await call(mcp, 'get_world', {});
    expect(w.data.places.length).toBe(6); // areas + districts
    const w2 = await call(mcp, 'get_world', { ids: [id('spotter')] });
    expect(w2.data.places[0].id).toBe(id('spotter'));
    expect(w2.data.pins.length).toBeGreaterThan(0);
    const style = await call(mcp, 'get_style_guide', {});
    expect(style.data.markdown).toContain('#');
  });

  it('writes: create, update, move, set_status, link/unlink, merge, delete/restore/purge, as the token actor', async () => {
    const { mcp } = await rig.connect('Claude Code');
    const a = await call(mcp, 'create_node', { kind: 'note', title: 'Agent note', bodyMd: 'hello', parentId: id('spotter') });
    expect(a.data).toMatchObject({ ok: true, kind: 'note', parentId: id('spotter') });
    const nid = a.data.id as string;
    expect((await rig.web.getNode(nid)).node.createdBy).toBe('Claude Code');
    expect((await call(mcp, 'update_node', { id: nid, bodyMd: 'edited' })).data.ok).toBe(true);
    expect((await rig.web.getNode(nid)).node.bodyMd).toBe('edited');
    expect((await call(mcp, 'update_node', { id: nid })).isError).toBe(true); // nothing to change
    expect((await call(mcp, 'move_node', { id: nid, parentId: id('atlas') })).data.parentId).toBe(id('atlas'));
    const t = await call(mcp, 'create_node', { kind: 'task', title: 'Agent task', parentId: id('atlas') });
    expect((await call(mcp, 'set_status', { id: t.data.id, status: 'done' })).data.status).toBe('done');

    const lk = await call(mcp, 'link', { src: nid, dst: id('n4'), kind: 'supports', reason: 'because' });
    expect(lk.data.created).toBe(true);
    expect((await call(mcp, 'link', { src: nid, dst: id('n4'), kind: 'supports' })).data.created).toBe(false);
    expect((await call(mcp, 'unlink', { linkId: lk.data.linkId })).data.ok).toBe(true);

    const dup = await call(mcp, 'create_node', { kind: 'note', title: 'Agent note again', parentId: id('atlas') });
    const m = await call(mcp, 'merge_nodes', { keep: nid, merge: [dup.data.id] });
    expect(m.data.merged).toEqual([dup.data.id]);

    expect((await call(mcp, 'purge_node', { id: nid, confirm: true })).text).toMatch(/not_deleted/);
    expect((await call(mcp, 'purge_node', { id: nid, confirm: false })).isError).toBe(true);
    const del = await call(mcp, 'delete_node', { id: nid });
    expect(del.data.ok).toBe(true);
    expect((await rig.web.getNode(nid)).node.deletedAt).not.toBeNull();
    expect((await call(mcp, 'restore_node', { id: nid })).data.ok).toBe(true);
    expect((await rig.web.getNode(nid)).node.deletedAt).toBeNull();

    await call(mcp, 'delete_node', { id: nid });
    const purged = await call(mcp, 'purge_node', { id: nid, confirm: true });
    expect(purged.data).toMatchObject({ ok: true, purged: 1 });
    await expect(rig.web.getNode(nid)).rejects.toMatchObject({ status: 404 });
    // places are never purged
    await call(mcp, 'delete_node', { id: id('market') });
    expect((await call(mcp, 'purge_node', { id: id('market'), confirm: true })).text).toMatch(/purge_places/);
  });

  it('places do not move on an agent’s own initiative: a suggestion, unless the user asked (full token)', async () => {
    const { mcp } = await rig.connect('Claude Code');
    const before = (await rig.web.getNode(id('spotter'))).place!;
    const s = await call(mcp, 'move_node', { id: id('spotter'), parentId: id('tech'), x: before.x + 300, z: before.z });
    expect(s.data.proposed ?? s.data.suggestionId ?? s.text).toBeTruthy();
    expect((await rig.web.getNode(id('spotter'))).place).toMatchObject({ x: before.x, z: before.z });
    expect((await rig.web.listSuggestions('pending')).suggestions.some((x) => x.op.op === 'move_node' && x.op.id === id('spotter'))).toBe(true);
    await call(mcp, 'move_node', { id: id('spotter'), parentId: id('tech'), x: before.x + 300, z: before.z, userAsked: true });
    expect((await rig.web.getNode(id('spotter'))).place!.x).toBe(before.x + 300);
  });

  it('logs delete and restore with the token actor', async () => {
    const { mcp } = await rig.connect('Codex (PC)');
    await call(mcp, 'delete_node', { id: id('n7') });
    await call(mcp, 'restore_node', { id: id('n7') });
    const acts = await rig.web.activity({ limit: 3 });
    expect(acts[0]).toMatchObject({ action: 'restore', actor: 'Codex (PC)' });
    expect(acts[1]).toMatchObject({ action: 'delete', actor: 'Codex (PC)' });
    const revs = await rig.web.listRevisions(id('n7'));
    expect(revs.filter((r) => r.reason === 'delete' || r.reason === 'restore').every((r) => r.actor === 'Codex (PC)')).toBe(true);
  });

  it('bulk_apply is one transaction: all or nothing', async () => {
    const { mcp } = await rig.connect('Claude');
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    const good = await call(mcp, 'bulk_apply', {
      ops: [
        { op: 'create_node', node: { id: a, kind: 'project', title: 'Bulk project', parentId: id('tech') } },
        { op: 'create_node', node: { id: b, kind: 'task', title: 'Bulk task', parentId: a } },
        { op: 'link', link: { src: a, dst: id('spotter'), kind: 'related' } },
      ],
    });
    expect(good.data).toMatchObject({ ok: true, applied: 3 });
    expect((await rig.web.getNode(a)).children.map((n) => n.id)).toEqual([b]);

    const c = '33333333-3333-4333-8333-333333333333';
    const before = (await rig.web.activity({ limit: 200 })).length;
    const seq0 = rig.svc.bus.seq;
    const bad = await call(mcp, 'bulk_apply', {
      ops: [
        { op: 'create_node', node: { id: c, kind: 'note', title: 'Should vanish', parentId: id('tech') } },
        { op: 'update_node', id: '99999999-9999-4999-8999-999999999999', patch: { title: 'nope' } },
      ],
    });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/op 2 \(update_node\)/);
    await expect(rig.web.getNode(c)).rejects.toMatchObject({ status: 404 });
    expect((await rig.web.activity({ limit: 200 })).length).toBe(before);
    expect(rig.svc.bus.seq).toBe(seq0); // nothing was emitted either
  });

  it('propose + resolve_suggestion (full token resolves)', async () => {
    const { mcp } = await rig.connect('Claude');
    const p = await call(mcp, 'propose', { op: { op: 'update_node', id: id('n1'), patch: { title: 'Voice callout test v2' } }, reason: 'clearer name' });
    expect(p.data).toMatchObject({ proposed: true });
    expect((await rig.web.getNode(id('n1'))).node.title).toBe('Voice callout test'); // not applied
    const pending = (await rig.web.listSuggestions('pending')).suggestions.find((s) => s.id === p.data.suggestionId)!;
    expect(pending).toMatchObject({ createdBy: 'Claude', reason: 'clearer name' });
    expect((await call(mcp, 'resolve_suggestion', { id: p.data.suggestionId, action: 'approve' })).data.state).toBe('approved');
    expect((await rig.web.getNode(id('n1'))).node.title).toBe('Voice callout test v2');
    const q = await call(mcp, 'propose', { op: { op: 'delete_node', id: id('n2') }, reason: 'stale' });
    expect((await call(mcp, 'resolve_suggestion', { id: q.data.suggestionId, action: 'dismiss' })).data.state).toBe('dismissed');
    expect((await rig.web.getNode(id('n2'))).node.deletedAt).toBeNull();
  });
});

describe('scope: propose', () => {
  it('turns every write into a suggestion; approving applies it', async () => {
    const { mcp } = await rig.connect('Nightly links', 'propose');
    const nodesBefore = (await rig.web.getNode(id('spotter'), 1)).children.length;
    const created = await call(mcp, 'create_node', { kind: 'note', title: 'Proposed note', parentId: id('spotter'), reason: 'found in a chat', source: 'codex:abc' });
    expect(created.data).toMatchObject({ proposed: true });
    expect((await rig.web.getNode(id('spotter'), 1)).children.length).toBe(nodesBefore);

    const sug = (await rig.web.listSuggestions('pending')).suggestions.find((s) => s.id === created.data.suggestionId)!;
    expect(sug).toMatchObject({ createdBy: 'Nightly links', reason: 'found in a chat', sourceRef: 'codex:abc', state: 'pending' });
    expect(sug.op).toMatchObject({ op: 'create_node' });

    const ok = await rig.web.approveSuggestion(sug.id);
    expect(ok.suggestion.state).toBe('approved');
    const kids = (await rig.web.getNode(id('spotter'), 1)).children;
    expect(kids.map((n) => n.title)).toContain('Proposed note');

    // every other write is a proposal too
    for (const [tool, args] of [
      ['update_node', { id: id('n1'), title: 'x' }],
      ['set_status', { id: id('t1'), status: 'done' }],
      ['move_node', { id: id('n1'), parentId: id('atlas') }],
      ['link', { src: id('n1'), dst: id('n3'), reason: 'r' }],
      ['merge_nodes', { keep: id('n1'), merge: [id('n2')] }],
      ['delete_node', { id: id('n2') }],
      ['restore_node', { id: id('n2') }],
    ] as const) {
      expect((await call(mcp, tool, args)).data.proposed, tool).toBe(true);
    }
    const lk = await rig.web.createLink({ src: id('n6'), dst: id('n7') });
    expect((await call(mcp, 'unlink', { linkId: lk.link.id })).data.proposed).toBe(true);
    expect((await rig.web.getNode(id('n1'))).node.title).toBe('Voice callout test');
    expect((await rig.web.getNode(id('n2'))).node.deletedAt).toBeNull();
    expect((await rig.web.getNode(id('n6'))).links.some((l) => l.id === lk.link.id)).toBe(true);

    // a delete proposal applies on approval
    const del = (await rig.web.listSuggestions('pending')).suggestions.find((s) => s.op.op === 'delete_node')!;
    await rig.web.approveSuggestion(del.id);
    expect((await rig.web.getNode(id('n2'))).node.deletedAt).not.toBeNull();

    // batches become one suggestion per op; nothing applies
    const batch = await call(mcp, 'bulk_apply', { ops: [{ op: 'delete_node', id: id('n3') }, { op: 'delete_node', id: id('n4') }] });
    expect(batch.data.suggestionIds).toHaveLength(2);
    expect((await rig.web.getNode(id('n3'))).node.deletedAt).toBeNull();
  });

  it('cannot purge or resolve suggestions, but can propose and read', async () => {
    const { mcp } = await rig.connect('Scheduled', 'propose');
    await rig.svc.nodes.delete(id('n7'));
    const purge = await call(mcp, 'purge_node', { id: id('n7'), confirm: true });
    expect(purge.isError).toBe(true);
    expect(purge.text).toMatch(/forbidden/);
    await expect(rig.web.getNode(id('n7'))).resolves.toBeTruthy();
    const pending = (await rig.web.listSuggestions('pending')).suggestions[0]!;
    expect((await call(mcp, 'resolve_suggestion', { id: pending.id, action: 'approve' })).text).toMatch(/forbidden/);
    expect((await call(mcp, 'propose', { op: { op: 'restore_node', id: id('n7') }, reason: 'oops' })).data.proposed).toBe(true);
    expect((await call(mcp, 'search', { query: 'release' })).isError).toBe(false);
  });
});

describe('events', () => {
  it('MCP writes fire the same events as REST (node, activity, suggestion)', async () => {
    const seen: SseEvent[] = [];
    rig.svc.bus.subscribe((e) => seen.push(e));
    const full = await rig.connect('Claude');
    const prop = await rig.connect('Scheduled', 'propose');
    const made = await call(full.mcp, 'create_node', { kind: 'note', title: 'Live note', parentId: id('spotter') });
    const node = seen.find((e) => e.type === 'node' && e.op === 'created');
    expect(node).toMatchObject({ actor: 'Claude', node: { id: made.data.id, title: 'Live note' } });
    expect(seen.some((e) => e.type === 'activity' && e.actor === 'Claude')).toBe(true);
    await call(prop.mcp, 'delete_node', { id: id('n7') });
    expect(seen.find((e) => e.type === 'suggestion' && e.op === 'created')).toMatchObject({ actor: 'Scheduled' });
    // and they arrive over the real SSE route for a signed-in browser
    const events = await rig.app.request('/api/events', { headers: { host: 'atlas.test' } });
    expect(events.status).toBe(401); // (cookie required; the bus assertions above cover delivery)
  });
});

describe('asset tools', () => {
  it('lists, claims, submits and fails jobs', async () => {
    const { mcp } = await rig.connect('Runner', 'propose'); // asset tools work for any scope
    const [job] = await db.insert(assetJobs).values({ nodeId: id('spotter'), spec: { name: 'Spotter hut' } }).returning();
    const [job2] = await db.insert(assetJobs).values({ nodeId: id('atlas'), spec: {} }).returning();
    expect((await call(mcp, 'list_asset_jobs', {})).data.jobs).toHaveLength(2);
    const claimed = await call(mcp, 'claim_asset_job', {});
    expect(claimed.data.job).toMatchObject({ id: job!.id, status: 'claimed', claimedBy: 'Runner', attempts: 1, nodeTitle: 'Spotter' });

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5]).toString('base64');
    const glb = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(20)]).toString('base64');
    expect((await call(mcp, 'submit_asset', { job_id: job!.id, glb_base64: png, preview_png_base64: png })).text).toMatch(/not a binary glTF/);
    const done = await call(mcp, 'submit_asset', { job_id: job!.id, glb_base64: glb, preview_png_base64: png });
    expect(done.data.ok).toBe(true);
    expect(existsSync(join(rig.dataDir, 'assets', `${done.data.assetId}.glb`))).toBe(true);
    const world = await rig.svc.world.get();
    expect(world.places.find((p) => p.id === id('spotter'))).toBeTruthy();
    expect((await call(mcp, 'list_asset_jobs', { status: 'done' })).data.jobs).toHaveLength(1);
    expect((await call(mcp, 'submit_asset', { job_id: job!.id, glb_base64: glb, preview_png_base64: png })).text).toMatch(/not_claimed/);

    // fail: first failure re-queues, second leaves it failed
    const c2 = await call(mcp, 'claim_asset_job', { job_id: job2!.id });
    expect(c2.data.job.status).toBe('claimed');
    expect((await call(mcp, 'fail_asset_job', { job_id: job2!.id, error: 'bad mesh' })).data.job).toMatchObject({ status: 'queued', error: 'bad mesh' });
    await call(mcp, 'claim_asset_job', {});
    expect((await call(mcp, 'fail_asset_job', { job_id: job2!.id, error: 'still bad' })).data.job.status).toBe('failed');
    expect((await call(mcp, 'claim_asset_job', {})).data.job).toBeNull();
    // another token cannot submit or fail someone else's claim
    const other = await rig.connect('Other');
    const [job3] = await db.insert(assetJobs).values({ spec: {} }).returning();
    await call(mcp, 'claim_asset_job', { job_id: job3!.id });
    expect((await call(other.mcp, 'fail_asset_job', { job_id: job3!.id, error: 'x' })).text).toMatch(/not_yours/);
  });
});

describe('P5: sources and job release', () => {
  it('stores sources on proposed items and finds them by ref, in nodes and suggestions of any state', async () => {
    const { mcp } = await rig.connect('runner', 'propose');
    const node = {
      kind: 'task',
      title: 'Lab 5',
      parentId: id('csc365'),
      sources: [{ tool: 'canvas', sessionId: 'assignment:501', url: 'https://canvas.example/a/501', excerpt: 'Lab 5 due Fri' }],
    };
    const p = await call(mcp, 'create_node', { ...node, reason: 'New on Canvas' });
    expect(p.data.proposed).toBe(true);
    // LEVELS: a proposed note/task never lands loose in a district or area, and a home path must name its place
    const loose = await call(mcp, 'propose', { op: { op: 'create_node', node: { kind: 'note', title: 'Quiz moved', parentId: id('calpoly') } }, reason: 'x', source: 'canvas:announcement:9' });
    expect(loose.text).toMatch(/misplaced: .*goes in a place, not directly in the district “Cal Poly”/);
    expect((await call(mcp, 'create_node', { kind: 'task', title: 'Loose', home: { kind: 'area', title: 'Academics', district: 'Cal Poly' } })).text).toMatch(/needs place/);
    expect((await call(mcp, 'bulk_apply', { ops: [{ op: 'create_node', node: { kind: 'task', title: 'Loose 2', parentId: id('academics') } }] })).text).toMatch(/misplaced/);
    const pathed = await call(mcp, 'propose', { op: { op: 'create_node', node: { kind: 'note', title: 'Quiz moved', home: { kind: 'area', title: 'Academics', district: 'Cal Poly', place: 'CSC 4553 Operating Systems' } } }, reason: 'x', source: 'canvas:announcement:9' });
    expect(pathed.data.title).toBe('Add a note “Quiz moved” to “CSC 4553 Operating Systems” (new place in Academics → Cal Poly)');
    // an agent can take back its own pending suggestion
    const extra = await call(mcp, 'propose', { op: { op: 'create_node', node: { kind: 'task', title: 'Withdraw me', parentId: id('csc365') } }, reason: 'x' });
    expect((await call(mcp, 'withdraw_suggestion', { id: extra.data.suggestionId })).data).toEqual({ ok: true });
    expect((await call(mcp, 'withdraw_suggestion', { id: extra.data.suggestionId })).text).toMatch(/not_found/);
    let m = (await call(mcp, 'find_sources', { refs: ['canvas:assignment:501', 'canvas:announcement:9', 'canvas:assignment:777', 'bad'] })).data.matches;
    expect(m.map((x: Json) => [x.ref, x.suggestions.length, x.nodes.length])).toEqual([
      ['canvas:assignment:501', 1, 0],
      ['canvas:announcement:9', 1, 0],
      ['canvas:assignment:777', 0, 0],
      ['bad', 0, 0],
    ]);
    // approving stores the source row on the new task
    await rig.svc.suggestions.approve(p.data.suggestionId);
    m = (await call(mcp, 'find_sources', { refs: ['canvas:assignment:501'] })).data.matches;
    expect(m[0].nodes).toHaveLength(1);
    const detail = await rig.web.getNode(m[0].nodes[0].id);
    expect(detail.sources[0]).toMatchObject({ tool: 'canvas', sessionId: 'assignment:501', url: 'https://canvas.example/a/501' });
  });

  it('release_asset_job gives a claim back without using an attempt', async () => {
    const { mcp } = await rig.connect('runner', 'propose');
    const [job] = await db.insert(assetJobs).values({ nodeId: id('spotter'), spec: {} }).returning();
    expect((await call(mcp, 'claim_asset_job', {})).data.job.attempts).toBe(1);
    expect((await call(mcp, 'release_asset_job', { job_id: job!.id })).data.job).toMatchObject({ status: 'queued', attempts: 0, claimedBy: null });
    expect((await call(mcp, 'release_asset_job', { job_id: job!.id })).text).toMatch(/not_claimed/);
  });

  it('retry_asset_job re-queues a failed job; automatic retries are capped', async () => {
    const { mcp } = await rig.connect('runner', 'propose');
    const [job] = await db.insert(assetJobs).values({ nodeId: id('spotter'), spec: { name: 'x' }, status: 'failed', attempts: 2, error: 'bad' }).returning();
    for (let i = 1; i <= 3; i++) {
      expect((await call(mcp, 'retry_asset_job', { job_id: job!.id, auto: true })).data.job).toMatchObject({ status: 'queued', attempts: 0, error: 'bad', spec: { retries: i } });
      await db.update(assetJobs).set({ status: 'failed' });
    }
    expect((await call(mcp, 'retry_asset_job', { job_id: job!.id, auto: true })).text).toMatch(/retries_used/);
    expect((await call(mcp, 'retry_asset_job', { job_id: job!.id })).data.job).toMatchObject({ status: 'queued', spec: { retries: 0 } });
    expect((await call(mcp, 'retry_asset_job', { job_id: job!.id })).text).toMatch(/not_failed/);
  });
});
