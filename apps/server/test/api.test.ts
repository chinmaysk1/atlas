import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ApiError,
  createClient,
  createEventBus,
  createServices,
  migrate,
  routes,
  seedDatabase,
  seedId,
  type AtlasClient,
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
  await sql`TRUNCATE nodes, links, places, landmarks, suggestions, revisions, activity, sources, sync_ops, assets, asset_jobs RESTART IDENTITY CASCADE`;
  await seedDatabase(db, { fixtures: true });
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
