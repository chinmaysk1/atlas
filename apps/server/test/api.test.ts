import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ApiError,
  createClient,
  createEventBus,
  createServices,
  IMPORT_BATCH_LIMIT,
  IMPORT_REQUEST_BYTES,
  migrate,
  routes,
  seedDatabase,
  seedId,
  type AtlasClient,
  type ImportExcerpt,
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
const PASSWORD = 'correct horse battery';
const id = seedId;

interface Rig {
  app: ReturnType<typeof createApp>;
  client: AtlasClient;
  cookie: string;
  /** A client signed in as a second device. */
  second: () => Promise<{ client: AtlasClient; cookie: string }>;
  raw: (path: string, init?: RequestInit & { cookie?: string | null; csrf?: string | null; origin?: string | null }) => Promise<Response>;
  csrf: string;
}

async function makeRig(): Promise<Rig> {
  await migrate(sql);
  await sql`TRUNCATE users, sessions, auth_throttle CASCADE`;
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs, import_excerpts RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true, again: true });
  const dataDir = mkdtempSync(join(tmpdir(), 'atlas-data-'));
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
  const app = createApp({ db, config, setupCode, services: createServices(db, createEventBus()) });

  const baseHeaders = { host: 'atlas.test', origin: ORIGIN, 'x-forwarded-for': '10.0.0.1' };
  const raw: Rig['raw'] = async (path, init = {}) => {
    const headers: Record<string, string> = { 'content-type': 'application/json', host: 'atlas.test', 'x-forwarded-for': '10.0.0.1' };
    if (init.origin !== null) headers.origin = init.origin ?? ORIGIN;
    if (init.cookie) headers.cookie = init.cookie;
    if (init.csrf) headers['x-csrf-token'] = init.csrf;
    return app.request(path, { ...init, headers: { ...headers, ...(init.headers as object) } });
  };

  const setup = await raw('/api/setup', {
    method: 'POST',
    body: JSON.stringify({ setupCode: (await setupCode.read())!, username: 'chinmay', password: PASSWORD }),
  });
  expect(setup.status).toBe(201);
  const cookie = (setup.headers.get('set-cookie') ?? '').split(';')[0]!;

  const clientFor = (ck: string) =>
    createClient((u, init) => app.request(u, init), '', { validate: true, headers: { ...baseHeaders, cookie: ck } });
  const client = clientFor(cookie);
  const csrf = (await client.me()).csrfToken!;

  return {
    app,
    client,
    cookie,
    csrf,
    raw,
    second: async () => {
      const login = await raw('/api/login', { method: 'POST', body: JSON.stringify({ username: 'chinmay', password: PASSWORD }) });
      const ck = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
      return { client: clientFor(ck), cookie: ck };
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

const spotter = id('spotter');

const excerpt = (n: number, text = 'Plan the next workshop'): ImportExcerpt => ({
  id: n.toString(16).padStart(64, '0'), tool: 'codex', sessionId: 'example-session', role: 'user',
  project: 'workshop', text, at: '2026-11-20T21:14:00.000Z',
});

const bearerPost = (path: string, secret: string, body: unknown) => rig.raw(path, {
  method: 'POST', origin: null, body: JSON.stringify(body), headers: { authorization: `Bearer ${secret}` },
});

describe('import API', () => {
  it('restricts uploads to import tokens and keeps those tokens out of all read and runner endpoints', async () => {
    const importer = await rig.client.createToken({ name: 'pc API test', scope: 'import' });
    const full = await rig.client.createToken({ name: 'full API test', scope: 'full' });
    const propose = await rig.client.createToken({ name: 'propose API test', scope: 'propose' });
    const batch = { excerpts: [excerpt(1)] };
    expect((await rig.raw('/api/import', { method: 'POST', body: JSON.stringify(batch), cookie: rig.cookie, csrf: rig.csrf })).status).toBe(401);
    expect((await bearerPost('/api/import', 'invalid-example-secret', batch)).status).toBe(401);
    expect((await bearerPost('/api/import', full.secret, batch)).status).toBe(403);
    expect((await bearerPost('/api/import', propose.secret, batch)).status).toBe(403);
    expect((await bearerPost('/api/import', importer.secret, batch)).status).toBe(200);
    expect((await bearerPost('/api/import/claim', importer.secret, {})).status).toBe(403);
    expect((await bearerPost('/api/import/ack', importer.secret, {})).status).toBe(403);
    expect((await bearerPost('/api/import/release', importer.secret, {})).status).toBe(403);
    expect((await bearerPost('/mcp', importer.secret, {})).status).toBe(403);
    const headers = { authorization: `Bearer ${importer.secret}` };
    expect((await rig.raw('/agent-files/00000000-0000-4000-8000-000000000000', { headers })).status).toBe(403);
    expect((await rig.raw('/api/import/status', { headers })).status).toBe(401);
    await rig.client.revokeToken(importer.token.id);
    expect((await bearerPost('/api/import', importer.secret, batch)).status).toBe(401);
  });

  it('deduplicates by id and normalized text and validates request and excerpt sizes', async () => {
    const { secret } = await rig.client.createToken({ name: 'dedupe API test', scope: 'import' });
    expect(await rig.client.importStatus()).toEqual({ received: 0, pending: 0, proposed: 0, lastImportedAt: null });
    const send = (excerpts: ImportExcerpt[]) => bearerPost('/api/import', secret, { excerpts });
    const row = excerpt(1, 'Plan the Café workshop');
    expect(await (await send([row, excerpt(2, '  PLAN\tTHE Ｃafé workshop  ')])).json()).toEqual({ accepted: 1, duplicates: 1 });
    expect(await (await send([excerpt(1, 'This has a different text'), { ...row, id: excerpt(3).id, tool: 'claude' }])).json())
      .toEqual({ accepted: 0, duplicates: 2 });
    expect((await send([excerpt(4, '🚲'.repeat(512))])).status).toBe(200);
    expect((await send([excerpt(5, '🚲'.repeat(513))])).status).toBe(400);
    expect((await send(Array.from({ length: IMPORT_BATCH_LIMIT + 1 }, (_, n) => excerpt(n)))).status).toBe(400);
    const streamed = new Request(`${ORIGIN}/api/import`, {
      method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: new ReadableStream({
        start(controller) {
          for (let n = 0; n < 5; n++) controller.enqueue(Buffer.alloc(IMPORT_REQUEST_BYTES / 4, 32));
          controller.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect((await rig.app.request(streamed)).status).toBe(413);
    expect(await rig.client.importStatus()).toMatchObject({
      received: 2, pending: 2, proposed: 0, lastImportedAt: expect.any(String),
    });
  });

  it('leases disjoint batches and only their owner can acknowledge or release them', async () => {
    const { secret } = await rig.client.createToken({ name: 'queue API test', scope: 'import' });
    const runner = await rig.client.createToken({ name: 'worker API test', scope: 'propose' });
    const other = await rig.client.createToken({ name: 'other worker API test', scope: 'propose' });
    await bearerPost('/api/import', secret, { excerpts: [excerpt(1, 'First'), excerpt(2, 'Second')] });
    const claim = async (token: string) => {
      const response = await bearerPost('/api/import/claim', token, { limit: 1 });
      expect(response.status).toBe(200);
      return routes.importClaim.res.parse(await response.json());
    };
    const [a, b] = await Promise.all([claim(runner.secret), claim(other.secret)]);
    expect(a.excerpts[0]!.id).not.toBe(b.excerpts[0]!.id);
    expect((await bearerPost('/api/import/ack', other.secret, { claimId: a.claimId, candidates: [] })).status).toBe(409);
    await bearerPost('/api/import/release', other.secret, { claimId: a.claimId });
    expect((await claim(other.secret)).excerpts).toEqual([]);
    await bearerPost('/api/import/release', runner.secret, { claimId: a.claimId });
    const reclaimed = await claim(other.secret);
    expect(reclaimed.excerpts[0]!.id).toBe(a.excerpts[0]!.id);
    expect(await (await bearerPost('/api/import/ack', other.secret, { claimId: reclaimed.claimId, candidates: [] })).json()).toEqual({ proposed: 0 });
    await sql`UPDATE import_excerpts SET claim_until = now() - interval '1 second' WHERE claim_id = ${b.claimId}`;
    expect((await claim(runner.secret)).excerpts[0]!.id).toBe(b.excerpts[0]!.id);
    expect(await rig.client.importStatus()).toMatchObject({ received: 2, pending: 1, proposed: 0 });
  });

  it('seeds a blank island through approval and shares the first Projects area', async () => {
    await sql`TRUNCATE nodes, suggestions CASCADE`;
    const importer = await rig.client.createToken({ name: 'seed API importer', scope: 'import' });
    const runner = await rig.client.createToken({ name: 'seed API worker', scope: 'propose' });
    const row = excerpt(1);
    await bearerPost('/api/import', importer.secret, { excerpts: [row] });
    const claim = routes.importClaim.res.parse(await (await bearerPost('/api/import/claim', runner.secret, {})).json());
    expect(claim.targets).toEqual([]);
    const candidates = ['Workshop map', 'Workshop calendar'].map((title) => ({
      excerptId: row.id, title, kind: 'project', parentId: null, bodyMd: '', reason: 'Agreed in the workshop chat',
    }));
    expect(await (await bearerPost('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates })).json())
      .toEqual({ proposed: 2 });
    expect(await sql`SELECT id FROM nodes`).toHaveLength(0);
    const queue = await createServices(db).suggestions.list('pending');
    expect(queue.suggestions).toHaveLength(2);
    const svc = createServices(db);
    await Promise.all(queue.suggestions.map(({ id }) => svc.suggestions.approve(id)));
    // LEVELS: projects are places in a district (General when none was named) inside the Projects area
    const [area] = await sql`SELECT id, title FROM nodes WHERE kind = 'area'`;
    expect(area).toMatchObject({ title: 'Projects' });
    const districts = await sql`SELECT id, title, parent_id FROM nodes WHERE kind = 'district'`;
    expect(districts).toEqual([{ id: expect.any(String), title: 'General', parent_id: area!.id }]);
    expect(await sql`SELECT title, parent_id FROM nodes WHERE kind = 'place' ORDER BY title`).toEqual([
      { title: 'Workshop calendar', parent_id: districts[0]!.id },
      { title: 'Workshop map', parent_id: districts[0]!.id },
    ]);
    expect(await sql`SELECT id FROM nodes WHERE kind = 'area'`).toHaveLength(1);
  });

  it('a project and its tasks share one home path; approving lands them together, and the dedupe keeps working with paths', async () => {
    await sql`TRUNCATE nodes, suggestions CASCADE`;
    await sql`DELETE FROM import_excerpts`;
    const importer = await rig.client.createToken({ name: 'path importer', scope: 'import' });
    const runner = await rig.client.createToken({ name: 'path worker', scope: 'propose' });
    const row = { ...excerpt(7), project: 'atlas' };
    await bearerPost('/api/import', importer.secret, { excerpts: [row] });
    const ack = async (candidates: unknown[]) => {
      const claim = routes.importClaim.res.parse(await (await bearerPost('/api/import/claim', runner.secret, {})).json());
      return (await (await bearerPost('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates })).json()) as { proposed: number };
    };
    const base = { excerptId: row.id, bodyMd: 'From the chat', reason: 'Agreed in the chat' };
    const candidates = [
      { ...base, kind: 'task', title: 'Ship the levels', home: { area: 'Projects', place: 'Trail Map' } }, // district taken from the project
      { ...base, kind: 'project', title: 'Trail Map', home: { area: 'Projects', district: 'Software' } },
      { ...base, kind: 'idea', title: 'Try one place per class', home: { area: 'Projects', district: 'Software', place: 'trail map' } },
      { ...base, kind: 'idea', title: 'Loose idea' }, // no place named: the chat's project folder is its place
      { ...base, kind: 'task', title: 'SHIP THE LEVELS', home: { area: 'Projects', district: 'Software', place: 'Trail Map' } }, // same item twice
    ];
    expect(await ack(candidates)).toEqual({ proposed: 4 });
    const queue = (await createServices(db).suggestions.list('pending')).suggestions;
    const find = (title: string) => queue.find((s) => s.op.op === 'create_node' && s.op.node.title === title)!;
    const homeOf = (title: string) => (find(title).op as { node: { home: unknown } }).node.home;
    expect(homeOf('Trail Map')).toEqual({ kind: 'area', title: 'Projects', district: 'Software' });
    expect(homeOf('Ship the levels')).toEqual({ kind: 'area', title: 'Projects', district: 'Software', place: 'Trail Map' });
    expect(homeOf('Try one place per class')).toEqual({ kind: 'area', title: 'Projects', district: 'Software', place: 'Trail Map' });
    expect(homeOf('Loose idea')).toEqual({ kind: 'area', title: 'Projects', district: 'General', place: 'atlas' });
    expect(find('Ship the levels').title).toBe('Add a task “Ship the levels” to “Trail Map” (new place in new area Projects → Software)');
    const svc = createServices(db);
    for (const s of queue) await svc.suggestions.approve(s.id);
    expect(await sql`SELECT title FROM nodes WHERE kind = 'area'`).toEqual([{ title: 'Projects' }]);
    expect((await sql`SELECT title FROM nodes WHERE kind = 'district' ORDER BY title`).map((r) => r.title)).toEqual(['General', 'Software']);
    const places = await sql`SELECT id, title FROM nodes WHERE kind = 'place' ORDER BY lower(title)`;
    expect(places.map((p) => p.title)).toEqual(['atlas', 'Trail Map']);
    const trail = places.find((p) => p.title === 'Trail Map')!.id;
    expect((await sql`SELECT title FROM nodes WHERE parent_id = ${trail} ORDER BY title`).map((r) => r.title)).toEqual(['Ship the levels', 'Try one place per class']);
    // the same chat again: everything is already there, nothing new
    const again = { ...excerpt(8, 'Back to the trail map plans'), project: 'atlas', sessionId: row.sessionId };
    await bearerPost('/api/import', importer.secret, { excerpts: [again] });
    expect(await ack(candidates.map((c) => ({ ...c, excerptId: again.id })))).toEqual({ proposed: 0 });
    // decisions are never accepted from chats
    const third = { ...excerpt(9, 'A decision chat'), project: 'atlas' };
    await bearerPost('/api/import', importer.secret, { excerpts: [third] });
    const claim = routes.importClaim.res.parse(await (await bearerPost('/api/import/claim', runner.secret, {})).json());
    const bad = await bearerPost('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates: [{ ...base, excerptId: third.id, kind: 'decision', title: 'Use X', parentId: null }] });
    expect(bad.status).toBe(400);
  });

  it('an existing project gets a status update suggestion, not a second place (once per chat)', async () => {
    await sql`TRUNCATE nodes, suggestions CASCADE`;
    const importer = await rig.client.createToken({ name: 'status importer', scope: 'import' });
    const runner = await rig.client.createToken({ name: 'status worker', scope: 'propose' });
    const svc = createServices(db);
    const area = await svc.nodes.create({ kind: 'area', title: 'Projects', place: { x: 0, z: 0 } }, 'you');
    const district = await svc.nodes.create({ kind: 'district', title: 'Software', parentId: area.node.id }, 'you');
    const spot = await svc.nodes.create({ kind: 'place', title: 'Spotter', parentId: district.node.id, bodyMd: 'old' }, 'you');
    // the chat is newer than the project's last edit (an older chat memory would be refused as stale)
    const row = { ...excerpt(10, 'Spotter status chat'), project: 'spotter', at: new Date(Date.now() + 3_600_000).toISOString() };
    await bearerPost('/api/import', importer.secret, { excerpts: [row] });
    const claim = routes.importClaim.res.parse(await (await bearerPost('/api/import/claim', runner.secret, {})).json());
    const c = { excerptId: row.id, kind: 'project', title: 'spotter', bodyMd: 'Status: v0.3 sent. Next: test three-wide.', reason: 'Chat', home: { area: 'Projects', district: 'Racing' } };
    expect(await (await bearerPost('/api/import/ack', runner.secret, { claimId: claim.claimId, candidates: [c, c] })).json()).toEqual({ proposed: 1 });
    const s = (await svc.suggestions.list('pending')).suggestions.find((x) => x.op.op === 'update_node')!;
    expect(s.title).toBe('Update the status of “Spotter”');
    expect(s.op).toEqual({ op: 'update_node', id: spot.node.id, patch: { bodyMd: 'Status: v0.3 sent. Next: test three-wide.' } });
    await svc.suggestions.approve(s.id);
    expect((await svc.nodes.get(spot.node.id)).node.bodyMd).toMatch(/v0.3 sent/);
    expect(await sql`SELECT id FROM nodes WHERE kind = 'place'`).toHaveLength(1);
  });
});

describe('auth and CSRF', () => {
  it('every authenticated route answers 401 without a session', async () => {
    const dummy = '00000000-0000-4000-8000-000000000000';
    for (const def of Object.values(routes)) {
      if (!def.auth || def.path === '/logout') continue; // /logout is the P0 route, covered in auth.test.ts
      const path = `/api${def.path.replace(':id', dummy).replace(':rev', dummy)}`;
      const res = await rig.raw(path, { method: def.method, body: def.method === 'GET' || def.method === 'DELETE' ? undefined : '{}' });
      expect(res.status, `${def.method} ${def.path}`).toBe(401);
    }
  });

  it('writes need the CSRF token and our own origin; reads do not need the token', async () => {
    const body = JSON.stringify({ kind: 'note', title: 'x', parentId: spotter });
    const noToken = await rig.raw('/api/nodes', { method: 'POST', body, cookie: rig.cookie });
    expect(noToken.status).toBe(403);
    expect(await noToken.json()).toMatchObject({ error: 'bad_csrf' });
    const wrong = await rig.raw('/api/nodes', { method: 'POST', body, cookie: rig.cookie, csrf: 'nope' });
    expect(wrong.status).toBe(403);
    const foreign = await rig.raw('/api/nodes', { method: 'POST', body, cookie: rig.cookie, csrf: rig.csrf, origin: 'http://evil.test' });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ error: 'bad_origin' });
    const noOrigin = await rig.raw('/api/nodes', { method: 'POST', body, cookie: rig.cookie, csrf: rig.csrf, origin: null });
    expect(noOrigin.status).toBe(403);
    const ok = await rig.raw('/api/nodes', { method: 'POST', body, cookie: rig.cookie, csrf: rig.csrf });
    expect(ok.status).toBe(201);
    expect((await rig.raw('/api/world', { cookie: rig.cookie })).status).toBe(200);
    // a delete and a put need it too
    expect((await rig.raw(`/api/nodes/${id('n1')}`, { method: 'DELETE', cookie: rig.cookie })).status).toBe(403);
    expect((await rig.raw('/api/settings', { method: 'PUT', body: '{}', cookie: rig.cookie })).status).toBe(403);
  });

  it('a token from another session does not work', async () => {
    const other = await rig.second();
    const res = await rig.raw('/api/links', {
      method: 'POST',
      body: JSON.stringify({ src: id('n1'), dst: id('n2') }),
      cookie: rig.cookie,
      csrf: other.client.csrfToken ?? (await other.client.me()).csrfToken!,
    });
    expect(res.status).toBe(403);
  });

  it('maps errors to { error, message, fields }', async () => {
    const bad = await rig.raw('/api/nodes', { method: 'POST', body: JSON.stringify({ kind: 'note', title: '' }), cookie: rig.cookie, csrf: rig.csrf });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'invalid', fields: { title: expect.any(Array) } });
    const notJson = await rig.raw('/api/nodes', { method: 'POST', body: '{nope', cookie: rig.cookie, csrf: rig.csrf });
    expect(await notJson.json()).toMatchObject({ error: 'invalid_json' });
    await expect(rig.client.getNode('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(rig.client.getNode('not-a-uuid')).rejects.toMatchObject({ status: 400 });
    expect((await rig.raw('/api/nope', { cookie: rig.cookie })).status).toBe(404);
  });
});

describe('REST + typed client', () => {
  it('serves the world (validated against the contract)', async () => {
    const strict = createClient((u, init) => rig.app.request(u, init), '', {
      validate: true,
      headers: { host: 'atlas.test', origin: ORIGIN, cookie: rig.cookie, 'x-forwarded-for': '10.0.0.1' },
    });
    const w = await strict.world();
    expect(w.places).toHaveLength(11);
    expect(w.landmarks).toHaveLength(5);
    expect(w.pins.length).toBeGreaterThan(5);
    expect(w.seq).toBeGreaterThan(0);
  });

  it('the world gives each place the nearest due among its own open tasks', async () => {
    const c = rig.client;
    const day = (n: number) => new Date(Date.UTC(2031, 0, n, 17)).toISOString();
    expect((await c.world()).places.find((p) => p.id === id('market'))!.nextDue ?? null).toBeNull();
    const late = await c.createNode({ kind: 'task', title: 'later', parentId: id('market'), dueAt: day(9) });
    const soon = await c.createNode({ kind: 'task', title: 'sooner', parentId: id('market'), dueAt: day(5) });
    const note = await c.createNode({ kind: 'note', title: 'a note', parentId: id('market') });
    const place = async () => (await c.world()).places.find((p) => p.id === id('market'))!;
    expect((await place()).nextDue?.at).toBe(day(5));
    await c.patchNode(soon.node.id, { status: 'done' });
    expect((await place()).nextDue?.at).toBe(day(9));
    await c.deleteNode(late.node.id);
    expect((await place()).nextDue ?? null).toBeNull();
    expect(note.node.id).toBeTruthy();
  });

  it('the To do list: open tasks nearest due first, done ones from the last 24 h, no notes or deleted tasks', async () => {
    const c = rig.client;
    const day = (n: number) => new Date(Date.UTC(2031, 0, n, 17)).toISOString();
    const later = await c.createNode({ kind: 'task', title: 'todo later', parentId: id('market'), dueAt: day(9) });
    const sooner = await c.createNode({ kind: 'task', title: 'todo sooner', parentId: id('spotter'), dueAt: day(5) });
    const undated = await c.createNode({ kind: 'task', title: 'todo undated', parentId: id('market') });
    const done = await c.createNode({ kind: 'task', title: 'todo done', parentId: id('market') });
    await c.patchNode(done.node.id, { status: 'done' });
    const gone = await c.createNode({ kind: 'task', title: 'todo deleted', parentId: id('market') });
    await c.deleteNode(gone.node.id);
    await c.createNode({ kind: 'note', title: 'todo note', parentId: id('market') });
    const r = await c.listTodo();
    const mine = r.tasks.filter((t) => t.title.startsWith('todo '));
    expect(mine.map((t) => t.title)).toEqual(['todo sooner', 'todo later', 'todo undated', 'todo done']);
    expect(mine[0]).toMatchObject({ id: sooner.node.id, kind: 'task', parentId: id('spotter'), dueAt: day(5), dueAllDay: false, reminders: [0, 1440] });
    expect(mine.map((t) => t.id)).toEqual([sooner.node.id, later.node.id, undated.node.id, done.node.id]);
    expect(r.tasks.every((t) => t.kind === 'task' && !t.deletedAt && (t.status === 'open' || t.updatedAt >= r.doneSince))).toBe(true);
    expect(Date.now() - Date.parse(r.doneSince)).toBeGreaterThan(86_300_000);
    expect((await rig.raw('/api/tasks?view=todo', { cookie: null })).status).toBe(401);
    expect((await rig.raw('/api/tasks?view=week', { cookie: rig.cookie })).status).toBe(400);
  });

  it('runs the whole loop: add, find, edit, move, delete, restore, undo', async () => {
    const c = rig.client;
    const added = await c.createNode({ kind: 'note', title: 'Phone thought', bodyMd: 'remember the tamale stand', parentId: id('market') });
    expect(added.activityId).toBeTruthy();
    expect((await c.search('tamale')).map((r) => r.title)).toContain('Phone thought');
    const edited = await c.patchNode(added.node.id, { bodyMd: 'remember the tamale stand and the bread' });
    expect(edited.node.bodyMd).toContain('bread');
    expect((await c.getNode(added.node.id)).breadcrumb.map((b) => b.title)).toEqual(['Personal', 'Downtown', 'Farmers market']);
    await c.moveNode(added.node.id, { parentId: spotter });
    expect((await c.getNode(spotter, 1)).children.some((n) => n.id === added.node.id)).toBe(true);

    const del = await c.deleteNode(added.node.id);
    expect((await c.search('tamale')).some((r) => r.id === added.node.id)).toBe(false);
    expect((await c.listNodes({ deleted: true })).nodes.map((n) => n.id)).toContain(added.node.id);
    await c.restoreNode(added.node.id);
    expect((await c.search('tamale')).some((r) => r.id === added.node.id)).toBe(true);
    await c.undo(del.activityId!).catch((e) => expect(e).toMatchObject({ code: 'undo_conflict' })); // restore changed the row since

    const revs = await c.listRevisions(added.node.id);
    expect(revs.length).toBeGreaterThanOrEqual(5);
    const first = revs.find((r) => r.reason === 'create')!;
    const back = await c.restoreRevision(added.node.id, first.id);
    expect(back.node.bodyMd).toBe('remember the tamale stand');

    const acts = await c.activity({ limit: 5 });
    expect(acts[0]).toMatchObject({ action: 'revert', actor: 'you', undoable: true });
    const undone = await c.undo(acts[0]!.id);
    expect(undone.undone.undoneAt).toBeTruthy();
    expect((await c.getNode(added.node.id)).node.bodyMd).toContain('bread');
  });

  it('links, merge, suggestions, settings, suggest-home', async () => {
    const c = rig.client;
    const l = await c.createLink({ src: id('n1'), dst: id('n5'), kind: 'supports', reason: 'because' });
    expect(l.created).toBe(true);
    expect((await c.createLink({ src: id('n1'), dst: id('n5'), kind: 'supports' })).created).toBe(false);
    expect((await c.deleteLink(l.link.id)).link.deletedAt).toBeTruthy();

    const m = await c.mergeNodes(id('csc365'), [id('uiux')]);
    expect(m.merged).toEqual([id('uiux')]);

    const pending = await c.listSuggestions('pending');
    expect(pending.pendingCount).toBe(2);
    const approved = await c.approveSuggestion(pending.suggestions[0]!.id);
    expect(approved.suggestion.state).toBe('approved');
    expect((await c.dismissSuggestion(pending.suggestions[1]!.id)).suggestion.state).toBe('dismissed');
    await expect(c.approveSuggestion(pending.suggestions[1]!.id)).rejects.toMatchObject({ status: 409, code: 'resolved' });

    expect(await c.getSettings()).toMatchObject({ palette: 'day', placeView: 'cards' });
    expect(await c.putSettings({ palette: 'dusk', primary: '#112233' })).toMatchObject({ palette: 'dusk', primary: '#112233' });
    await expect(c.putSettings({ primary: 'bad' })).rejects.toMatchObject({ status: 400 });

    const home = await c.suggestHome('Blind-test the new voice clips', 'task');
    expect(home.home!.title).toBe('Spotter');
    expect(await c.search('voice', { types: ['task'], limit: 5 })).toSatisfy((r: { kind: string }[]) => r.every((x) => x.kind === 'task'));
  });

  it('syncs an offline outbox, and a replay changes nothing', async () => {
    const nid = '88888888-8888-4888-8888-888888888888';
    const ops = [
      { opId: 'offline-op-0001', op: 'create_node' as const, node: { id: nid, kind: 'note' as const, title: 'Typed on the train', parentId: id('market') } },
      { opId: 'offline-op-0002', op: 'update_node' as const, id: nid, patch: { bodyMd: 'no signal' } },
    ];
    const a = await rig.client.sync(ops);
    expect(a.results.map((r) => r.status)).toEqual(['ok', 'ok']);
    const b = await rig.client.sync(ops);
    expect(b.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate']);
    expect((await rig.client.getNode(nid)).node.bodyMd).toBe('no signal');
    expect((await rig.client.listNodes({ parentId: id('market') })).nodes.filter((n) => n.title === 'Typed on the train')).toHaveLength(1);
  });

  it('turns network failures into ApiError(status 0) so the web app can queue the write', async () => {
    const down = createClient(async () => {
      throw new TypeError('Failed to fetch');
    }, '', { csrfToken: 'x' });
    await expect(down.createNode({ kind: 'note', title: 'x', parentId: spotter })).rejects.toSatisfy((e: unknown) => e instanceof ApiError && e.isNetwork);
  });
});

describe('account', () => {
  it('lists devices, signs one out, and changes the password', async () => {
    const other = await rig.second();
    const sessions = await rig.client.listSessions();
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((s) => s.current)).toHaveLength(1);

    await expect(rig.client.changePassword({ currentPassword: 'wrong wrong wrong', newPassword: 'a brand new password' })).rejects.toMatchObject({ status: 403, code: 'invalid_credentials' });
    await expect(rig.client.changePassword({ currentPassword: PASSWORD, newPassword: 'short' })).rejects.toMatchObject({ status: 400 });
    await rig.client.changePassword({ currentPassword: PASSWORD, newPassword: 'a brand new password' });

    // the other device was signed out; this one stays in
    expect((await rig.raw('/api/world', { cookie: other.cookie })).status).toBe(401);
    expect((await rig.client.listSessions()).length).toBe(1);
    const oldLogin = await rig.raw('/api/login', { method: 'POST', body: JSON.stringify({ username: 'chinmay', password: PASSWORD }) });
    expect(oldLogin.status).toBe(401);
    const newLogin = await rig.raw('/api/login', { method: 'POST', body: JSON.stringify({ username: 'chinmay', password: 'a brand new password' }) });
    expect(newLogin.status).toBe(200);

    const list = await rig.client.listSessions();
    const target = list.find((s) => !s.current)!;
    await rig.client.deleteSession(target.id);
    await expect(rig.client.deleteSession(target.id)).rejects.toMatchObject({ status: 404 });
    expect((await rig.client.listSessions()).length).toBe(1);
  });
});

describe('live events (SSE)', () => {
  async function collect(client: AtlasClient, opts: { lastEventId?: number } = {}) {
    const events: SseEvent[] = [];
    let open!: () => void;
    const opened = new Promise<void>((r) => (open = r));
    const stop = client.subscribe((e) => events.push(e), { ...opts, onOpen: open, reconnect: false, validate: true });
    await opened;
    const until = async (pred: (e: SseEvent[]) => boolean) => {
      for (let i = 0; i < 100 && !pred(events); i++) await new Promise((r) => setTimeout(r, 20));
      expect(pred(events)).toBe(true);
    };
    return { events, stop, until };
  }

  it('needs a session', async () => {
    const res = await rig.raw('/api/events');
    expect(res.status).toBe(401);
  });

  it('pushes every change to the other device as it commits, with full rows', async () => {
    const phone = await rig.second();
    const live = await collect(phone.client);
    await live.until((e) => e.some((x) => x.type === 'hello'));

    const added = await rig.client.createNode({ kind: 'note', title: 'From the desktop', parentId: spotter });
    await rig.client.patchNode(added.node.id, { bodyMd: 'edited' });
    await rig.client.deleteNode(added.node.id);
    await rig.client.putSettings({ palette: 'night' });
    await live.until((e) => e.some((x) => x.type === 'settings'));

    const nodeEvents = live.events.filter((e) => e.type === 'node');
    expect(nodeEvents.map((e) => (e.type === 'node' ? e.op : ''))).toEqual(['created', 'updated', 'deleted']);
    const upd = nodeEvents[1]!;
    expect(upd.type === 'node' && upd.node).toMatchObject({ id: added.node.id, bodyMd: 'edited', title: 'From the desktop' });
    expect(live.events.some((e) => e.type === 'activity')).toBe(true);
    expect(live.events.every((e) => e.actor === 'you' || e.actor === 'server')).toBe(true);
    const seqs = live.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    live.stop();
  });

  it('resumes from Last-Event-ID, and asks for a resync when it cannot', async () => {
    const first = await rig.client.createNode({ kind: 'note', title: 'one', parentId: spotter });
    const seq = (await rig.client.world()).seq;
    await rig.client.patchNode(first.node.id, { title: 'two' });
    const live = await collect(rig.client, { lastEventId: seq });
    await live.until((e) => e.some((x) => x.type === 'hello'));
    expect(live.events.some((e) => e.type === 'node' && e.node.title === 'two')).toBe(true);
    live.stop();

    const lost = await collect(rig.client, { lastEventId: 5 });
    await lost.until((e) => e.some((x) => x.type === 'hello'));
    expect(lost.events.some((e) => e.type === 'resync')).toBe(true);
    lost.stop();
  });
});

describe('UI6: moving a whole landmark', () => {
  it('an area takes its districts, places and landmarks along; undo puts all of them back', async () => {
    const c = rig.client;
    const area = (await c.getNode(spotter)).breadcrumb[0]!.id;
    const before = await c.world();
    const at = (w: typeof before, nid: string) => w.places.find((p) => p.id === nid)!;
    const under = before.places.filter((p) => p.id !== area && (p.parentId === area || before.places.find((q) => q.id === p.parentId)?.parentId === area));
    expect(under.length).toBeGreaterThan(0);
    const lms = before.landmarks.filter((l) => l.ownerId === area || under.some((p) => p.id === l.ownerId));
    expect(lms.length).toBeGreaterThan(0);
    const a0 = at(before, area);

    const r = await c.moveNode(area, { parentId: null, x: a0.x + 300, z: a0.z - 120 });
    const after = await c.world();
    expect(at(after, area)).toMatchObject({ x: a0.x + 300, z: a0.z - 120 });
    for (const p of under) expect(at(after, p.id)).toMatchObject({ x: p.x + 300, z: p.z - 120, address: p.address });
    for (const l of lms) expect(after.landmarks.find((x) => x.id === l.id)).toMatchObject({ x: l.x + 300, z: l.z - 120 });

    await c.undo(r.activityId!);
    const back = await c.world();
    expect(at(back, area)).toMatchObject({ x: a0.x, z: a0.z });
    for (const p of under) expect(at(back, p.id)).toMatchObject({ x: p.x, z: p.z });
    for (const l of lms) expect(back.landmarks.find((x) => x.id === l.id)).toMatchObject({ x: l.x, z: l.z });
  });
});
