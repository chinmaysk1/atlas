import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { transact, AtlasError } from '../src/services';
import { createNodeTx } from '../src/services/nodes';
import { count, db, fresh, id, sql, type Harness } from './helpers';

let h: Harness;
beforeEach(async () => {
  h = await fresh();
});
afterAll(async () => {
  await sql.end();
});

const spotter = id('spotter');
const calpoly = id('calpoly');
const uiux = id('uiux');
const csc = id('csc365');
const atlas = id('atlas');
const market = id('market');

const eventTypes = () => h.events.map((e) => (e.type === 'node' || e.type === 'link' || e.type === 'suggestion' ? `${e.type}:${e.op}` : e.type));

describe('seed and world', () => {
  it('seeds areas, districts, Spotter and landmarks only, in production mode', async () => {
    h = await fresh({ fixtures: false });
    const w = await h.svc.world.get();
    expect(w.places.map((p) => p.name)).toEqual(['Projects', 'Academics', 'Personal', 'Tech district', 'Cal Poly', 'Downtown', 'Spotter']);
    expect(w.landmarks.map((l) => l.asset)).toEqual(['ring-campus', 'calpoly-campus', 'stadium-bowl', 'p-letter', 'market-hall']);
    expect(w.pins).toEqual([]);
    expect(w.links).toEqual([]);
    expect(w.grown).toEqual([id('projects'), id('academics'), id('personal')]);
    expect(await count('suggestions')).toBe(0);
  });

  it('is idempotent: a second seed does nothing', async () => {
    const { seedDatabase } = await import('../src/seed');
    expect((await seedDatabase(db, { fixtures: true })).seeded).toBe(false);
  });

  it('dev fixtures reproduce the P1 data: positions, pins, counts, links, snippets', async () => {
    const w = await h.svc.world.get();
    const sp = w.places.find((p) => p.id === spotter)!;
    expect(sp).toMatchObject({ x: 1505, z: 4118, scene: 'spotter', scale: 1.5, kind: 'place', address: 'spotter', subtitle: 'Sim-racing voice spotter' });
    expect(sp.counts).toEqual({ notes: 3, openTasks: 2, doneTasks: 1 });
    const tech = w.places.find((p) => p.name === 'Tech district')!;
    expect(tech.subtree.openTasks).toBe(2 + 2); // spotter + atlas
    const area = w.places.find((p) => p.name === 'Academics')!;
    expect(area).toMatchObject({ x: -360, z: 2579, growRadiusM: 3400, labelY: 100 });
    expect(area.recent.length).toBe(3);
    expect(area.recent[0]!.updatedAt >= area.recent[1]!.updatedAt).toBe(true);
    // pins: open tasks + recent notes, with the fixture slots
    const pit = w.pins.find((p) => p.title === 'Ship next build')!;
    expect(pit).toMatchObject({ slot: 'pit-garage', type: 'task', placeId: spotter, done: false });
    expect(w.pins.some((p) => p.title === 'Fix “car left” timing')).toBe(false); // done tasks have no pin
    // links join places: spotter-uiux, spotter-atlas, atlas-csc365
    expect(w.links.map((l) => [l.from, l.to].sort().join('|')).sort()).toEqual(
      [[spotter, uiux], [spotter, atlas], [atlas, csc]].map((p) => p.sort().join('|')).sort(),
    );
    // landmarks click through to the P1 owners
    expect(w.landmarks.find((l) => l.asset === 'ring-campus')!.ownerId).toBe(atlas);
    expect(w.landmarks.find((l) => l.asset === 'market-hall')!.ownerId).toBe(market);
    expect(w.counts.suggestions).toBe(2);
  });
});

describe('create', () => {
  it('writes node + revision + activity and emits after commit', async () => {
    const r = await h.svc.nodes.create({ kind: 'note', title: 'Hello', bodyMd: 'World', parentId: spotter });
    expect(r.node).toMatchObject({ title: 'Hello', parentId: spotter, status: null, createdBy: 'you', deletedAt: null });
    expect(r.activityId).toBeTruthy();
    const revs = await h.svc.nodes.revisions(r.node.id);
    expect(revs).toHaveLength(1);
    expect(revs[0]!.reason).toBe('create');
    const act = (await h.svc.activity.list({ limit: 1 }))[0]!;
    expect(act).toMatchObject({ action: 'create', actor: 'you', summary: 'added a note “Hello”', where: 'Projects › Tech district › Spotter', undoable: true });
    expect(eventTypes()).toEqual(['activity', 'node:created']);
  });

  it('defaults tasks to open and honors a client-chosen id (offline create)', async () => {
    const cid = '11111111-1111-4111-8111-111111111111';
    const r = await h.svc.nodes.create({ id: cid, kind: 'task', title: 'Buy bread', parentId: market });
    expect(r.node.id).toBe(cid);
    expect(r.node.status).toBe('open');
    await expect(h.svc.nodes.create({ id: cid, kind: 'note', title: 'again', parentId: market })).rejects.toMatchObject({ code: 'exists', status: 409 });
  });

  it('validates input and parents', async () => {
    await expect(h.svc.nodes.create({ kind: 'note', title: '   ', parentId: spotter })).rejects.toMatchObject({ code: 'invalid', status: 400 });
    await expect(h.svc.nodes.create({ kind: 'note', title: 'x' })).rejects.toMatchObject({ code: 'parent_required' });
    await expect(h.svc.nodes.create({ kind: 'note', title: 'x', parentId: '22222222-2222-4222-8222-222222222222' })).rejects.toMatchObject({ status: 404 });
    await expect(h.svc.nodes.create({ kind: 'district', title: 'x', parentId: spotter })).rejects.toMatchObject({ code: 'invalid_parent' });
    await expect(h.svc.nodes.create({ kind: 'area', title: 'x', parentId: spotter })).rejects.toMatchObject({ code: 'invalid_parent' });
    // P3: no position -> the similarity layout picks one on the island (and the new area grows its land)
    const auto = await h.svc.nodes.create({ kind: 'area', title: 'Nowhere' });
    expect(auto.place).toMatchObject({ growRadiusM: 2800, address: 'nowhere' });
    expect(Number.isFinite(auto.place!.x) && Number.isFinite(auto.place!.z)).toBe(true);
    await h.svc.nodes.delete(auto.node.id);
  });

  it('gives new places a stable, never-reused address at the parent spot', async () => {
    const a = await h.svc.nodes.create({ kind: 'place', title: 'Spotter', parentId: id('tech') });
    expect(a.place).toMatchObject({ address: 'spotter-2' }); // UI4: the spot follows the level footprints (packages/core/src/placement/kit.ts)
    await h.svc.nodes.delete(a.node.id);
    const b = await h.svc.nodes.create({ kind: 'place', title: 'Spotter', parentId: id('tech') });
    expect(b.place!.address).toBe('spotter-3'); // deleted addresses are not reused
    const c = await h.svc.nodes.create({ kind: 'area', title: 'Kitchen', place: { x: 10, z: 20, address: 'kitchen' } });
    expect(c.place).toMatchObject({ address: 'kitchen', x: 10, z: 20 });
  });
});

describe('update and revisions', () => {
  it('edits, snapshots every update, and skips no-ops', async () => {
    const n = (await h.svc.nodes.create({ kind: 'note', title: 'Draft', bodyMd: 'one', parentId: spotter })).node;
    const before = await h.svc.activity.list();
    const noop = await h.svc.nodes.update(n.id, { title: 'Draft' });
    expect(noop.activityId).toBeNull();
    expect((await h.svc.activity.list()).length).toBe(before.length);
    const u = await h.svc.nodes.update(n.id, { bodyMd: 'two' });
    expect(u.node.bodyMd).toBe('two');
    expect(u.node.updatedAt >= n.updatedAt).toBe(true);
    await h.svc.nodes.update(n.id, { title: 'Final', bodyMd: 'three' });
    const revs = await h.svc.nodes.revisions(n.id);
    expect(revs.map((r) => r.snapshot.bodyMd)).toEqual(['three', 'two', 'one']);
  });

  it('completing a task logs a plain sentence', async () => {
    const r = await h.svc.nodes.update(id('t2'), { status: 'done' });
    expect(r.node.status).toBe('done');
    expect((await h.svc.activity.list({ limit: 1 }))[0]!.summary).toBe('completed “Ship next build”');
  });

  it('restores an earlier revision as a new, undoable edit', async () => {
    const n = (await h.svc.nodes.create({ kind: 'note', title: 'Note', bodyMd: 'v1', parentId: spotter })).node;
    await h.svc.nodes.update(n.id, { bodyMd: 'v2' });
    const revs = await h.svc.nodes.revisions(n.id);
    const v1 = revs.find((r) => r.snapshot.bodyMd === 'v1')!;
    const r = await h.svc.nodes.revert(n.id, v1.id);
    expect(r.node.bodyMd).toBe('v1');
    expect((await h.svc.nodes.revisions(n.id))[0]!.reason).toBe('revert');
    await h.svc.activity.undo(r.activityId!);
    expect((await h.svc.nodes.get(n.id)).node.bodyMd).toBe('v2');
    await expect(h.svc.nodes.revert(n.id, '33333333-3333-4333-8333-333333333333')).rejects.toMatchObject({ status: 404 });
  });
});

describe('move', () => {
  it('moves under a new parent and drags a place on the map', async () => {
    const r = await h.svc.nodes.move(id('n3'), { parentId: atlas });
    expect(r.node.parentId).toBe(atlas);
    expect((await h.svc.activity.list({ limit: 1 }))[0]!.summary).toBe('moved “Settings redesign” to “Atlas”');
    const m = await h.svc.nodes.move(spotter, { parentId: id('tech'), x: 1600, z: 4000 });
    expect(m.place).toMatchObject({ x: 1600, z: 4000, lat: null });
    expect(h.events.some((e) => e.type === 'place')).toBe(true);
  });

  it('refuses cycles, bad parents and half coordinates', async () => {
    await expect(h.svc.nodes.move(id('tech'), { parentId: id('tech') })).rejects.toBeInstanceOf(AtlasError);
    await expect(h.svc.nodes.move(id('projects'), { parentId: spotter })).rejects.toMatchObject({ code: 'invalid_parent' });
    await expect(h.svc.nodes.move(id('tech'), { parentId: spotter })).rejects.toMatchObject({ code: 'invalid_parent' });
    await expect(h.svc.nodes.move(id('n3'), { parentId: atlas, x: 1 })).rejects.toMatchObject({ code: 'invalid' });
    // a district cannot move into its own descendant
    await expect(h.svc.nodes.move(calpoly, { parentId: id('projects') })).resolves.toBeTruthy();
    await expect(h.svc.nodes.move(id('projects'), { parentId: null })).resolves.toMatchObject({ activityId: null });
  });
});

describe('delete and restore', () => {
  it('soft-deletes a place with everything under it, then restores exactly that batch', async () => {
    await h.svc.nodes.delete(id('t3')); // deleted earlier on its own: must stay deleted after the cascade restore
    const d = await h.svc.nodes.delete(spotter);
    expect(d.affected).toHaveLength(1 + 3 + 2); // spotter + 3 notes + 2 open tasks (t3 was already gone)
    expect(d.node.deletedAt).toBeTruthy();
    expect((await h.svc.world.get()).places.some((p) => p.id === spotter)).toBe(false);
    expect((await h.svc.nodes.list({ parentId: spotter })).nodes).toHaveLength(0);
    expect((await h.svc.nodes.list({ parentId: spotter, deleted: '1' })).nodes).toHaveLength(3 + 2 + 1);

    const r = await h.svc.nodes.restore(spotter);
    expect(r.affected).toHaveLength(6);
    const kids = (await h.svc.nodes.list({ parentId: spotter })).nodes.map((n) => n.title).sort();
    expect(kids).toEqual(['Blind-test the new voice clips', 'Release checklist', 'Settings redesign', 'Ship next build', 'Voice callout test']);
    expect(eventTypes().filter((e) => e === 'node:deleted')).toHaveLength(7); // t3, then the 6 in the cascade
  });

  it('delete and restore are idempotent, and a child cannot come back under a deleted parent', async () => {
    const a = await h.svc.nodes.delete(id('n1'));
    const again = await h.svc.nodes.delete(id('n1'));
    expect(again.activityId).toBeNull();
    expect(a.activityId).toBeTruthy();
    await h.svc.nodes.delete(spotter);
    await expect(h.svc.nodes.restore(id('n1'))).rejects.toMatchObject({ code: 'parent_deleted', status: 409 });
    await h.svc.nodes.restore(spotter);
    expect((await h.svc.nodes.restore(id('n2'))).activityId).toBeNull();
    await expect(h.svc.nodes.update(id('n1'), { title: 'x' })).rejects.toMatchObject({ code: 'deleted' });
  });

  it('keeps links to a deleted node out of reads and brings them back on restore', async () => {
    await h.svc.nodes.delete(uiux);
    const detail = await h.svc.nodes.get(spotter);
    expect(detail.links.some((l) => l.src === uiux || l.dst === uiux)).toBe(false);
    expect((await h.svc.world.get()).links).toHaveLength(2);
    await h.svc.nodes.restore(uiux);
    expect((await h.svc.world.get()).links).toHaveLength(3);
  });
});

describe('transactions', () => {
  it('rolls everything back, and emits nothing, if a step fails after the write', async () => {
    const nodesBefore = await count('nodes');
    const revBefore = await count('revisions');
    const actBefore = await count('activity');
    await expect(
      transact(h.svc.ctx, 'you', async (t) => {
        await createNodeTx(t, { kind: 'note', title: 'doomed', parentId: spotter });
        await createNodeTx(t, { kind: 'note', title: 'also doomed', parentId: spotter });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await count('nodes')).toBe(nodesBefore);
    expect(await count('revisions')).toBe(revBefore);
    expect(await count('activity')).toBe(actBefore);
    expect(h.events).toHaveLength(0);
  });

  it('rolls back a merge that fails halfway', async () => {
    const [a, b] = [
      (await h.svc.nodes.create({ kind: 'note', title: 'A', parentId: spotter })).node,
      (await h.svc.nodes.create({ kind: 'note', title: 'B', parentId: spotter })).node,
    ];
    const before = await count('activity');
    h.events.length = 0;
    await expect(h.svc.nodes.merge({ keep: a.id, merge: [b.id, '44444444-4444-4444-8444-444444444444'] })).rejects.toMatchObject({ status: 404 });
    expect((await h.svc.nodes.get(b.id)).node.deletedAt).toBeNull();
    expect(await count('activity')).toBe(before);
    expect(h.events).toHaveLength(0);
  });
});

describe('undo', () => {
  it('undoes create, update, move, delete, restore and link actions', async () => {
    const c = await h.svc.nodes.create({ kind: 'note', title: 'Temp', parentId: spotter });
    await h.svc.activity.undo(c.activityId!);
    expect((await h.svc.nodes.get(c.node.id)).node.deletedAt).toBeTruthy();

    const u = await h.svc.nodes.update(id('n1'), { title: 'Changed' });
    await h.svc.activity.undo(u.activityId!);
    expect((await h.svc.nodes.get(id('n1'))).node.title).toBe('Voice callout test');

    const m = await h.svc.nodes.move(id('n3'), { parentId: atlas });
    await h.svc.activity.undo(m.activityId!);
    expect((await h.svc.nodes.get(id('n3'))).node.parentId).toBe(spotter);

    const pos = await h.svc.nodes.move(spotter, { parentId: id('tech'), x: 5, z: 6 });
    await h.svc.activity.undo(pos.activityId!);
    expect((await h.svc.nodes.get(spotter)).place).toMatchObject({ x: 1505, z: 4118 });

    const d = await h.svc.nodes.delete(spotter);
    const undone = await h.svc.activity.undo(d.activityId!);
    expect(undone.affected).toHaveLength(7); // all 7 live nodes come back (t3, done, was live too)
    expect((await h.svc.nodes.get(spotter)).node.deletedAt).toBeNull();
    expect((await h.svc.nodes.list({ parentId: spotter })).nodes).toHaveLength(6);

    const l = await h.svc.links.create({ src: id('n1'), dst: id('n5') });
    await h.svc.activity.undo(l.activityId!);
    expect((await h.svc.nodes.get(id('n1'))).links.some((x) => x.dst === id('n5'))).toBe(false);

    const rm = await h.svc.links.delete((await h.svc.nodes.get(spotter, 0)).links[0]!.id);
    await h.svc.activity.undo(rm.activityId!);
    expect((await h.svc.nodes.get(spotter, 0)).links).toHaveLength(2);
  });

  it('records the undo, marks the original, and refuses to run twice', async () => {
    const u = await h.svc.nodes.update(id('n1'), { title: 'Changed' });
    const r = await h.svc.activity.undo(u.activityId!);
    expect(r.undone.undoneAt).toBeTruthy();
    expect(r.undone.undoable).toBe(false);
    expect(r.activity).toMatchObject({ action: 'undo', undoable: false, summary: 'undid: renamed note “Voice callout test” to “Changed”' });
    await expect(h.svc.activity.undo(u.activityId!)).rejects.toMatchObject({ code: 'already_undone', status: 409 });
    await expect(h.svc.activity.undo(r.activity.id)).rejects.toMatchObject({ code: 'not_undoable' });
  });

  it('refuses when the item changed since (never clobbers newer edits)', async () => {
    const first = await h.svc.nodes.update(id('n1'), { title: 'One' });
    await h.svc.nodes.update(id('n1'), { title: 'Two' });
    await expect(h.svc.activity.undo(first.activityId!)).rejects.toMatchObject({ code: 'undo_conflict', status: 409 });
    expect((await h.svc.nodes.get(id('n1'))).node.title).toBe('Two');
  });

  it('only the last 20 actions can be undone', async () => {
    const first = await h.svc.nodes.update(id('n1'), { title: 'Edit 0' });
    for (let i = 1; i <= 20; i++) await h.svc.nodes.update(id('n2'), { title: `Edit ${i}` });
    await expect(h.svc.activity.undo(first.activityId!)).rejects.toMatchObject({ code: 'too_old' });
    const list = await h.svc.activity.list({ limit: 100 });
    expect(list.filter((a) => a.undoable)).toHaveLength(20);
    expect(list.find((a) => a.id === first.activityId)!.undoable).toBe(false);
  });
});

describe('links', () => {
  it('creates once, treats related as symmetric, rejects self-links and deleted ends', async () => {
    const a = await h.svc.links.create({ src: id('n1'), dst: id('n5'), reason: 'same idea' });
    expect(a).toMatchObject({ created: true, link: { kind: 'related', state: 'approved', reason: 'same idea' } });
    const dup = await h.svc.links.create({ src: id('n5'), dst: id('n1') });
    expect(dup).toMatchObject({ created: false, activityId: null });
    expect(dup.link.id).toBe(a.link.id);
    const other = await h.svc.links.create({ src: id('n5'), dst: id('n1'), kind: 'supports' });
    expect(other.created).toBe(true);
    await expect(h.svc.links.create({ src: id('n1'), dst: id('n1') })).rejects.toMatchObject({ code: 'invalid_link' });
    await h.svc.nodes.delete(id('n5'));
    await expect(h.svc.links.create({ src: id('n1'), dst: id('n5'), kind: 'blocks' })).rejects.toMatchObject({ code: 'deleted' });
  });

  it('note-task links inside a place are ordinary links and show in node detail', async () => {
    await h.svc.links.create({ src: id('t1'), dst: id('n1'), kind: 'supports' });
    const d = await h.svc.nodes.get(spotter, 1);
    expect(d.links.some((l) => l.src === id('t1') && l.dst === id('n1'))).toBe(true);
    expect(d.refs[id('t1')]!.breadcrumb.map((c) => c.title)).toEqual(['Projects', 'Tech district', 'Spotter']);
    expect(d.refs[id('t1')]!.placeId).toBe(spotter);
  });
});

describe('merge', () => {
  it('moves children, links and sources to the kept item and trashes the rest', async () => {
    await sql`INSERT INTO sources (node_id, tool, excerpt) VALUES (${id('uiux')}, 'canvas', 'from canvas')`;
    const r = await h.svc.nodes.merge({ keep: csc, merge: [uiux] });
    expect(r.merged).toEqual([uiux]);
    expect((await h.svc.nodes.get(uiux)).node.deletedAt).toBeTruthy();
    const d = await h.svc.nodes.get(csc, 1);
    expect(d.children.map((c) => c.title).sort()).toEqual(['Case study: Spotter settings', 'Homework 6', 'Indexes cheat sheet', 'Quiz 3 review', 'Quiz 4 on Tuesday']);
    expect(d.sources.map((s) => s.excerpt)).toEqual(['from canvas']);
    // spotter-uiux became spotter-csc365; atlas-csc365 stays
    const pairs = d.links.map((l) => [l.src, l.dst].sort().join('|'));
    expect(pairs).toContain([spotter, csc].sort().join('|'));
    expect(pairs).toContain([atlas, csc].sort().join('|'));
    expect((await h.svc.activity.list({ limit: 1 }))[0]!.summary).toBe('merged 1 item into “CSC 365”');
  });

  it('drops links that would become self-links or duplicates, and undo restores everything', async () => {
    await h.svc.links.create({ src: uiux, dst: csc }); // becomes a self-link after the merge
    await h.svc.links.create({ src: csc, dst: spotter }); // duplicates spotter-uiux after the merge
    const linksBefore = await count('links');
    const m = await h.svc.nodes.merge({ keep: csc, merge: [uiux] });
    const d = await h.svc.nodes.get(csc, 0);
    expect(d.links.filter((l) => l.src === l.dst)).toHaveLength(0);
    expect(d.links.filter((l) => [l.src, l.dst].includes(spotter))).toHaveLength(1);

    await h.svc.activity.undo(m.activityId!);
    expect((await h.svc.nodes.get(uiux)).node.deletedAt).toBeNull();
    expect((await h.svc.nodes.get(uiux, 1)).children).toHaveLength(3);
    expect((await h.svc.nodes.get(csc, 1)).children).toHaveLength(2);
    expect(await count('links')).toBe(linksBefore);
    expect((await h.svc.nodes.get(spotter, 0)).links.some((l) => [l.src, l.dst].includes(uiux))).toBe(true);
  });

  it('rejects bad merges', async () => {
    await expect(h.svc.nodes.merge({ keep: csc, merge: [csc] })).rejects.toMatchObject({ code: 'invalid_merge' });
    await expect(h.svc.nodes.merge({ keep: id('n1'), merge: [csc] })).rejects.toMatchObject({ code: 'invalid_merge' });
    await expect(h.svc.nodes.merge({ keep: id('tech'), merge: [id('projects')] })).rejects.toMatchObject({ code: 'invalid_merge' });
    await expect(h.svc.nodes.merge({ keep: calpoly, merge: [id('academics')] })).rejects.toMatchObject({ code: 'invalid_merge' });
  });
});

describe('search', () => {
  it('finds places, notes and tasks with breadcrumbs, best match first', async () => {
    const r = await h.svc.search.search('voice');
    expect(r[0]!.title).toMatch(/voice/i);
    const callout = r.find((x) => x.title === 'Voice callout test')!;
    expect(callout).toMatchObject({ kind: 'note', placeId: spotter, via: 'title' });
    expect(callout.breadcrumb.map((c) => c.title)).toEqual(['Projects', 'Tech district', 'Spotter']);
    expect(r.some((x) => x.title === 'Blind-test the new voice clips')).toBe(true);
  });

  it('ranks title matches above body-only matches and exact above partial', async () => {
    const r = await h.svc.search.search('spotter', { expand: false });
    expect(r[0]).toMatchObject({ title: 'Spotter', kind: 'place' });
    const body = r.findIndex((x) => x.title === 'Settings redesign'); // only mentions Spotter in its body? no: via case study
    expect(body === -1 || body > 0).toBe(true);
    expect((await h.svc.search.search('quiz'))[0]!.title).toMatch(/^Quiz/);
    expect((await h.svc.search.search('quiz 4'))[0]!.title).toBe('Quiz 4 on Tuesday');
  });

  it('matches as you type (prefixes) and tolerates typos', async () => {
    expect((await h.svc.search.search('blind te'))[0]!.title).toBe('Blind-test the new voice clips');
    expect((await h.svc.search.search('Indx'))[0]!.title).toBe('Indexes cheat sheet'); // trigram
    expect((await h.svc.search.search('spot'))[0]!.title).toBe('Spotter');
  });

  it('searches note bodies and returns a snippet around the match', async () => {
    const r = await h.svc.search.search('tamale');
    expect(r[0]).toMatchObject({ title: 'Stalls to visit', via: 'text' });
    expect(r[0]!.snippet.toLowerCase()).toContain('tamale');
  });

  it('expands through approved links, but not deleted or unapproved ones', async () => {
    const r = await h.svc.search.search('Atlas');
    const via = r.filter((x) => x.via === 'link');
    expect(via.map((x) => x.title)).toEqual(expect.arrayContaining(['Spotter', 'CSC 365']));
    expect(via[0]!.viaTitle).toBe('Atlas');
    const none = await h.svc.search.search('Atlas', { expand: false });
    expect(none.some((x) => x.via === 'link')).toBe(false);
  });

  it('filters by type and by subtree, hides deleted, and ignores empty queries', async () => {
    const tasks = await h.svc.search.search('test', { types: ['task'] });
    expect(tasks.every((x) => x.kind === 'task')).toBe(true);
    const inAcademics = await h.svc.search.search('quiz', { under: id('academics') });
    expect(inAcademics.length).toBeGreaterThan(0);
    expect(await h.svc.search.search('quiz', { under: id('personal') })).toEqual([]);
    await h.svc.nodes.delete(id('t6'));
    expect((await h.svc.search.search('quiz 4')).some((x) => x.id === id('t6'))).toBe(false);
    expect(await h.svc.search.search('   ')).toEqual([]);
    expect((await h.svc.search.search("'; DROP TABLE nodes; --")).length).toBe(0);
    expect(await count('nodes')).toBeGreaterThan(10);
  });

  it('follows edits: new text is findable, old text is not', async () => {
    const n = (await h.svc.nodes.create({ kind: 'note', title: 'Ramen night', bodyMd: 'spicy miso broth', parentId: market })).node;
    expect((await h.svc.search.search('miso'))[0]!.id).toBe(n.id);
    await h.svc.nodes.update(n.id, { bodyMd: 'shoyu broth' });
    expect(await h.svc.search.search('miso')).toEqual([]);
  });
});

describe('suggest-home', () => {
  const home = (text: string, kind: 'note' | 'task' = 'task') => h.svc.home.suggest({ text, kind });

  it('PLAN fixtures: puts each thought where it belongs, with plain reasons', async () => {
    const a = await home('Blind-test the new voice clips');
    expect(a.home).toMatchObject({ nodeId: spotter, title: 'Spotter' });
    expect(a.home!.reason).toMatch(/voice/i);
    const b = await home('UI/UX quiz 4 Tuesday');
    expect(b.home!.nodeId).toBe(uiux);
    const c = await home('Buy eggs and milk');
    expect(c.home).toMatchObject({ nodeId: market, title: 'Farmers market' });
    expect(c.home!.breadcrumb.map((x) => x.title)).toEqual(['Personal', 'Downtown']);
    const d = await home('Homework on database indexes');
    expect(d.home!.nodeId).toBe(csc);
  });

  it('gives a home, two alternates (distinct) and up to three links with reasons', async () => {
    const r = await home('Spotter voice callouts need a settings screen');
    expect(r.home!.nodeId).toBe(spotter);
    expect(r.alternates.length).toBeLessThanOrEqual(2);
    expect(new Set([r.home!.nodeId, ...r.alternates.map((x) => x.nodeId)]).size).toBe(1 + r.alternates.length);
    expect(r.alternates.length).toBe(2);
    expect(r.links.length).toBeGreaterThan(0);
    expect(r.links.length).toBeLessThanOrEqual(3);
    for (const l of r.links) {
      expect(l.reason.length).toBeGreaterThan(3);
      expect(l.nodeId).not.toBe(r.home!.nodeId);
      expect(['area', 'district']).not.toContain(l.kind);
    }
    expect(r.links.some((l) => l.title === 'Settings redesign')).toBe(true);
  });

  it('honors an @mention', async () => {
    const r = await home('@atlas remember to write the readme');
    expect(r.home).toMatchObject({ nodeId: atlas });
    expect(r.home!.reason).toBe('You mentioned @atlas');
  });

  it('falls back to recently used places when nothing matches', async () => {
    await h.svc.nodes.update(csc, { bodyMd: 'touched' });
    await h.svc.nodes.create({ kind: 'note', title: 'fresh', parentId: market });
    const r = await home('zzzz qqqq xxxx');
    expect(r.home!.nodeId).toBe(market); // the most recently touched home
    expect(r.home!.score).toBe(0);
    expect(r.home!.reason).toBe('Your most recently used place');
    expect(r.alternates).toHaveLength(2);
    expect(r.links).toEqual([]);
  });

  it('homes are places and districts only, and need the kind and text validated', async () => {
    const r = await home('Projects and academics and personal');
    for (const x of [r.home!, ...r.alternates]) expect(['place', 'district']).toContain(x.kind);
    await expect(h.svc.home.suggest({ text: '', kind: 'note' })).rejects.toMatchObject({ code: 'invalid' });
    h = await fresh({ seed: false });
    expect(await home('anything')).toEqual({ home: null, alternates: [], links: [], create: null, createFirst: false });
  });
});

describe('suggestions', () => {
  it('lists pending with a badge count, approves (running the op) and dismisses', async () => {
    const nodesBefore = await count('nodes');
    const list = await h.svc.suggestions.list('pending');
    expect(list.pendingCount).toBe(2);
    const linkS = list.suggestions.find((s) => s.op.op === 'link')!;
    expect(linkS.refs.map((r) => r.title).sort()).toEqual(['Case study: Spotter settings', 'Settings redesign']);
    const ok = await h.svc.suggestions.approve(linkS.id);
    expect(ok.suggestion.state).toBe('approved');
    expect(ok.activityId).toBeTruthy();
    expect(ok.focus?.itemId).toBe(linkS.op.op === 'link' ? linkS.op.link.src : null);
    expect((await h.svc.nodes.get(id('n3'), 0)).links.some((l) => l.dst === id('n5') || l.src === id('n5'))).toBe(true);
    await h.svc.activity.undo(ok.activityId!); // approving is undoable like any write
    expect((await h.svc.nodes.get(id('n3'), 0)).links.some((l) => l.dst === id('n5'))).toBe(false);
    await expect(h.svc.suggestions.approve(linkS.id)).rejects.toMatchObject({ code: 'resolved', status: 409 });

    const taskS = list.suggestions.find((s) => s.op.op === 'create_node')!;
    const gone = await h.svc.suggestions.dismiss(taskS.id);
    expect(gone.suggestion.state).toBe('dismissed');
    expect((await h.svc.suggestions.list('pending')).pendingCount).toBe(0);
    expect(await count('nodes')).toBe(nodesBefore); // nothing was created
    expect(eventTypes()).toEqual(expect.arrayContaining(['suggestion:approved', 'suggestion:dismissed']));
  });

  it('agents propose; approving a create adds the node, and a failing op leaves it pending', async () => {
    const s = await h.svc.suggestions.propose(
      { op: { op: 'create_node', node: { kind: 'task', title: 'Read chapter 9', parentId: csc } }, reason: 'On the syllabus', sourceRef: 'Canvas' },
      'Codex',
    );
    expect(s).toMatchObject({ state: 'pending', createdBy: 'Codex', title: 'Add a task “Read chapter 9” to “CSC 365”' });
    const ok = await h.svc.suggestions.approve(s.id);
    // UI4: the map flies to where it landed and highlights the new row
    expect(ok.focus).toMatchObject({ placeId: csc, itemId: expect.any(String) });
    expect((await h.svc.nodes.list({ parentId: csc })).nodes.some((n) => n.title === 'Read chapter 9')).toBe(true);

    const bad = await h.svc.suggestions.propose({ op: { op: 'update_node', id: id('t8'), patch: { title: 'x' } }, reason: 'r' }, 'Claude');
    await h.svc.nodes.delete(id('t8'));
    await expect(h.svc.suggestions.approve(bad.id)).rejects.toMatchObject({ code: 'deleted' });
    expect((await h.svc.suggestions.list('pending')).suggestions.some((x) => x.id === bad.id)).toBe(true);
    await expect(h.svc.suggestions.propose({ op: { op: 'nope' }, reason: 'r' }, 'Claude')).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('suggestion homes with a district (Canvas on a blank island)', () => {
  const propose = (title: string, home = { kind: 'area' as const, title: 'Academics', district: 'Cal Poly' }) =>
    h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'task', title, home } }, reason: 'New on Canvas', sourceRef: 'canvas:assignment:' + title }, 'runner');
  const rows = async (kind: string) => await sql`SELECT id, title, parent_id FROM nodes WHERE kind = ${kind} ORDER BY title`;

  it('approving creates Academics → Cal Poly once, and the second approval reuses them', async () => {
    h = await fresh({ seed: false });
    const a = await propose('Lab 1');
    const b = await propose('Lab 2');
    expect(a.title).toBe('Add a task “Lab 1” to “Cal Poly” (new district in new area Academics)');
    expect(await count('nodes')).toBe(0);
    await h.svc.suggestions.approve(a.id);
    await h.svc.suggestions.approve(b.id);
    const [area] = await rows('area');
    const [district] = await rows('district');
    expect(await rows('area')).toHaveLength(1);
    expect(await rows('district')).toHaveLength(1);
    expect(area).toMatchObject({ title: 'Academics', parent_id: null });
    expect(district).toMatchObject({ title: 'Cal Poly', parent_id: area!.id });
    expect(await rows('task')).toEqual([
      expect.objectContaining({ title: 'Lab 1', parent_id: district!.id }),
      expect.objectContaining({ title: 'Lab 2', parent_id: district!.id }),
    ]);
  });

  it('reuses an existing area (by normalized title) and only adds the missing district', async () => {
    h = await fresh({ seed: false });
    const area = await h.svc.nodes.create({ kind: 'area', title: 'Academics' }, 'you');
    const s = await propose('Lab 3', { kind: 'area', title: ' academics ', district: 'Cal Poly' });
    const res = await h.svc.suggestions.approve(s.id);
    expect(await rows('area')).toHaveLength(1);
    const [district] = await rows('district');
    expect(district).toMatchObject({ title: 'Cal Poly', parent_id: area.node.id });
    expect(res.focus?.placeId).toBe(district!.id);
  });

  it('reuses the seeded Cal Poly district and keeps the plain area home working', async () => {
    const before = await count('nodes');
    const s = await propose('Lab 4');
    await h.svc.suggestions.approve(s.id);
    expect(await count('nodes')).toBe(before + 1);
    expect((await h.svc.nodes.list({ parentId: calpoly })).nodes.some((n) => n.title === 'Lab 4')).toBe(true);
    const plain = await h.svc.nodes.create({ kind: 'note', title: 'Hello home', home: { kind: 'area', title: 'Brand new area' } }, 'you');
    expect(plain.node.parentId).toBeTruthy();
  });
});

describe('home paths: area → district → place (LEVELS)', () => {
  type Home = { kind: 'area'; title: string; district?: string; place?: string };
  const path = (place: string, district = 'Cal Poly', title = 'Academics'): Home => ({ kind: 'area', title, district, place });
  const propose = (title: string, home: Home, kind: 'task' | 'note' | 'place' = 'task') =>
    h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind, title, home } }, reason: 'test', sourceRef: 'canvas:assignment:' + title }, 'runner');
  const rows = async (kind: string) => await sql`SELECT id, title, parent_id FROM nodes WHERE kind = ${kind} AND deleted_at IS NULL ORDER BY created_at, title`;

  it('on a blank island creates area, district and place once; two items with the same path share one place', async () => {
    h = await fresh({ seed: false });
    const a = await propose('Quiz 4', path('CSC 4553 Operating Systems'));
    const b = await propose('Lab 2', path(' csc 4553  operating systems ', ' CAL POLY ', 'academics'));
    expect(a.title).toBe('Add a task “Quiz 4” to “CSC 4553 Operating Systems” (new place in new area Academics → Cal Poly)');
    expect(await count('nodes')).toBe(0);
    const ra = await h.svc.suggestions.approve(a.id);
    await h.svc.suggestions.approve(b.id);
    const [area] = await rows('area');
    const [district] = await rows('district');
    const places = await rows('place');
    expect([await rows('area'), await rows('district'), places].map((r) => r.length)).toEqual([1, 1, 1]);
    expect(district).toMatchObject({ title: 'Cal Poly', parent_id: area!.id });
    expect(places[0]).toMatchObject({ title: 'CSC 4553 Operating Systems', parent_id: district!.id });
    expect((await rows('task')).map((t) => t.parent_id)).toEqual([places[0]!.id, places[0]!.id]);
    expect(ra.focus).toEqual({ placeId: places[0]!.id, itemId: expect.any(String) });
    // the new place is on the map like any created place
    expect((await h.svc.world.get()).places.find((p) => p.id === places[0]!.id)).toBeTruthy();
  });

  it('reuses each existing level and labels only what is new', async () => {
    // seeded: Academics → Cal Poly → CSC 365
    const before = await count('nodes');
    const all = await propose('HW 1', path('csc 365'));
    expect(all.title).toBe('Add a task “HW 1” to “csc 365”');
    const newPlace = await propose('Quiz 4', path('CSC 4553'));
    expect(newPlace.title).toBe('Add a task “Quiz 4” to “CSC 4553” (new place in Academics → Cal Poly)');
    const newDistrict = await propose('Essay', path('ENGL 134', 'Cuesta'));
    expect(newDistrict.title).toBe('Add a task “Essay” to “ENGL 134” (new place in Academics → new district Cuesta)');
    await h.svc.suggestions.approve(all.id);
    expect(await count('nodes')).toBe(before + 1);
    expect((await h.svc.nodes.list({ parentId: csc })).nodes.some((n) => n.title === 'HW 1')).toBe(true);
    await h.svc.suggestions.approve(newPlace.id);
    expect(await count('nodes')).toBe(before + 3);
    const place = (await h.svc.nodes.list({ parentId: calpoly })).nodes.find((n) => n.title === 'CSC 4553')!;
    expect((await h.svc.nodes.list({ parentId: place.id })).nodes.map((n) => n.title)).toEqual(['Quiz 4']);
    await h.svc.suggestions.approve(newDistrict.id);
    expect((await rows('area')).filter((a) => a.title === 'Academics')).toHaveLength(1);
    expect(await count('nodes')).toBe(before + 6);
  });

  it('a proposed project place reuses the place an item already made (and gets its text)', async () => {
    h = await fresh({ seed: false });
    const task = await propose('Ship v1', { kind: 'area', title: 'Projects', district: 'Software', place: 'Atlas' });
    const project = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'place', title: 'atlas', bodyMd: 'Second brain', home: { kind: 'area', title: 'Projects', district: 'Software' } } }, reason: 'test' }, 'runner');
    expect(project.title).toBe('Add a place “atlas” to “Software” (new district in new area Projects)');
    await h.svc.suggestions.approve(task.id);
    const r = await h.svc.suggestions.approve(project.id);
    const places = await rows('place');
    expect(places).toHaveLength(1);
    expect(r.focus).toEqual({ placeId: places[0]!.id, itemId: null });
    expect((await h.svc.nodes.get(places[0]!.id)).node.bodyMd).toBe('Second brain');
    // the other order: the project first, then its task lands inside it
    const p2 = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'place', title: 'Spotter', home: { kind: 'area', title: 'Projects', district: 'Software' } } }, reason: 'test' }, 'runner');
    const t2 = await propose('Record callouts', { kind: 'area', title: 'Projects', district: 'Software', place: 'Spotter' });
    await h.svc.suggestions.approve(p2.id);
    await h.svc.suggestions.approve(t2.id);
    const spot = (await rows('place')).find((p) => p.title === 'Spotter')!;
    expect((await rows('task')).find((t) => t.title === 'Record callouts')!.parent_id).toBe(spot.id);
    expect(await rows('district')).toHaveLength(1);
  });

  it('an agent can withdraw only its own pending suggestion', async () => {
    const s = await propose('Oops', path('CSC 365'));
    await expect(h.svc.suggestions.withdraw(s.id, 'someone else')).rejects.toThrow(/Only the agent/);
    await h.svc.suggestions.withdraw(s.id, 'runner');
    expect((await h.svc.suggestions.list('pending')).suggestions.some((x) => x.id === s.id)).toBe(false);
  });
});

describe('known landmarks: Cal Poly (APPROVE-SIZE)', () => {
  const home = { kind: 'area' as const, title: 'Academics', district: 'Cal Poly', place: 'CSC 4553 Operating Systems' };
  it('an approval that makes Academics → Cal Poly gives the district the campus set, the area no AI model, and the place a spot off the campus', async () => {
    h = await fresh({ seed: false });
    const s = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'task', title: 'Quiz 4', home } }, reason: 'Canvas' }, 'runner');
    await h.svc.suggestions.approve(s.id);
    const w = await h.svc.world.get();
    const area = w.places.find((p) => p.name === 'Academics')!;
    const cp = w.places.find((p) => p.name === 'Cal Poly')!;
    const csc = w.places.find((p) => p.name === home.place)!;
    expect(w.landmarks.filter((l) => l.ownerId === cp.id).map((l) => l.asset)).toEqual(['calpoly-campus', 'stadium-bowl', 'p-letter']);
    const campus = w.landmarks.find((l) => l.asset === 'calpoly-campus')!;
    expect([campus.x, campus.z]).toEqual([cp.x, cp.z]);
    const stadium = w.landmarks.find((l) => l.asset === 'stadium-bowl')!;
    expect([stadium.x - cp.x, stadium.z - cp.z]).toEqual([-568, 320]);
    // the area shows the campus, not a placeholder: no model job for it (the place still gets one)
    expect(area.placeholder).toBe(false);
    expect((await sql`SELECT node_id FROM asset_jobs`).map((r) => r.node_id)).toEqual([csc.id]);
    // the place keeps clear of the drawn campus footprint (area level: 260 m) about the district's spot
    expect(Math.hypot(csc.x - cp.x, csc.z - cp.z)).toBeGreaterThanOrEqual(260 + 80);
    // one campus per island: another Cal Poly district gets none; other districts never do
    const other = await h.svc.nodes.create({ kind: 'district', title: 'cal  poly', parentId: area.id }, 'you');
    const plain = await h.svc.nodes.create({ kind: 'district', title: 'Labs', parentId: area.id }, 'you');
    const lms = (await h.svc.world.get()).landmarks;
    expect(lms.filter((l) => l.ownerId === other.node.id || l.ownerId === plain.node.id)).toEqual([]);
    expect(lms).toHaveLength(3);
  });

  it('a place made by a home path keeps clear of its area’s own (AI placeholder) model', async () => {
    h = await fresh({ seed: false });
    const s = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'task', title: 'Sand it', home: { kind: 'area', title: 'Hobbies', district: 'Workshop', place: 'Bench' } } }, reason: 'r' }, 'runner');
    await h.svc.suggestions.approve(s.id);
    const w = await h.svc.world.get();
    const area = w.places.find((p) => p.name === 'Hobbies')!;
    const bench = w.places.find((p) => p.name === 'Bench')!;
    expect(area.placeholder).toBe(true);
    expect(Math.hypot(bench.x - area.x, bench.z - area.z)).toBeGreaterThanOrEqual(260 + 80);
  });

  it('a manually created area keeps its AI model job; a Cal Poly district made in it later drops the unstarted job', async () => {
    h = await fresh({ seed: false });
    const area = await h.svc.nodes.create({ kind: 'area', title: 'Academics' }, 'you');
    expect((await h.svc.world.get()).places.find((p) => p.id === area.node.id)!.placeholder).toBe(true);
    await h.svc.nodes.create({ kind: 'district', title: 'Cal Poly', parentId: area.node.id }, 'you');
    expect((await h.svc.world.get()).places.find((p) => p.id === area.node.id)!.placeholder).toBe(false);
    expect(await count('asset_jobs')).toBe(0);
  });
});

describe('sync (offline outbox)', () => {
  const nid = '55555555-5555-4555-8555-555555555555';
  const lid = '66666666-6666-4666-8666-666666666666';

  it('applies a batch in order and replays are idempotent', async () => {
    const batch = {
      ops: [
        { opId: 'op-create-0001', op: 'create_node' as const, node: { id: nid, kind: 'note' as const, title: 'Typed offline', parentId: spotter } },
        { opId: 'op-update-0002', op: 'update_node' as const, id: nid, patch: { bodyMd: 'added later' } },
        { opId: 'op-link-00003', op: 'create_link' as const, link: { id: lid, src: nid, dst: id('n1') } },
      ],
    };
    const first = await h.svc.sync.apply(batch);
    expect(first.results.map((r) => r.status)).toEqual(['ok', 'ok', 'ok']);
    const nodesAfter = await count('nodes');
    const actAfter = await count('activity');
    const again = await h.svc.sync.apply(batch);
    expect(again.results.map((r) => r.status)).toEqual(['duplicate', 'duplicate', 'duplicate']);
    expect(again.results[0]!.result).toEqual(first.results[0]!.result);
    expect(await count('nodes')).toBe(nodesAfter);
    expect(await count('activity')).toBe(actAfter);
    expect((await h.svc.nodes.get(nid)).node.bodyMd).toBe('added later');
    expect((await h.svc.nodes.get(nid, 0)).links[0]!.id).toBe(lid);
  });

  it('a failed op reports its error, does not stop the batch, and is not recorded', async () => {
    const r = await h.svc.sync.apply({
      ops: [
        { opId: 'op-bad-000001', op: 'update_node', id: '77777777-7777-4777-8777-777777777777', patch: { title: 'x' } },
        { opId: 'op-good-00001', op: 'create_node', node: { kind: 'task', title: 'Still works', parentId: market } },
      ],
    });
    expect(r.results[0]).toMatchObject({ status: 'error', result: null, error: { code: 'not_found' } });
    expect(r.results[1]!.status).toBe('ok');
    expect(await count('sync_ops')).toBe(1);
  });

  it('handles delete/restore/move ops, and concurrent replays of one op apply it once', async () => {
    const del = { opId: 'op-delete-0001', op: 'delete_node' as const, id: id('n1') };
    const [a, b] = await Promise.all([h.svc.sync.apply({ ops: [del] }), h.svc.sync.apply({ ops: [del] })]);
    expect([a.results[0]!.status, b.results[0]!.status].sort()).toEqual(['duplicate', 'ok']);
    expect((await h.svc.nodes.get(id('n1'))).node.deletedAt).toBeTruthy();
    const r = await h.svc.sync.apply({
      ops: [
        { opId: 'op-restore-001', op: 'restore_node', id: id('n1') },
        { opId: 'op-move-000001', op: 'move_node', id: id('n2'), move: { parentId: atlas } },
        { opId: 'op-unlink-0001', op: 'delete_link', id: (await h.svc.nodes.get(spotter, 0)).links[0]!.id },
      ],
    });
    expect(r.results.map((x) => x.status)).toEqual(['ok', 'ok', 'ok']);
    await expect(h.svc.sync.apply({ ops: [] })).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('settings and events', () => {
  it('saves palette and accents and emits a settings event', async () => {
    expect(await h.svc.settings.get()).toMatchObject({ palette: 'day', primary: '#0a84ff', secondary: '#34c759', placeView: 'cards' });
    const s = await h.svc.settings.put({ palette: 'night', primary: '#FF9F0A', placeView: 'sheet' });
    // UI6b: placeView is accepted and ignored (the side-sheet mode was removed)
    expect(s).toMatchObject({ palette: 'night', primary: '#ff9f0a', secondary: '#34c759', placeView: 'cards' });
    // UI4: theme and island style are separate settings; custom colors are stored lowercase and can be cleared
    expect(await h.svc.settings.get()).toMatchObject({ theme: 'light', islandStyle: 'day', islandCustom: null });
    const custom = { landLow: '#A8C98A', landHigh: '#6f9a5b', rock: '#b9b2a4', sand: '#e9dcb8', water: '#3d7fb8', foliage: '#4f8a43' };
    const u = await h.svc.settings.put({ theme: 'dark', islandStyle: 'custom', islandCustom: custom });
    expect(u).toMatchObject({ theme: 'dark', islandStyle: 'custom', islandCustom: { ...custom, landLow: '#a8c98a' }, palette: 'night' });
    expect((await h.svc.settings.put({ islandStyle: 'auto', islandCustom: null })).islandCustom).toBeNull();
    await expect(h.svc.settings.put({ theme: 'sepia' })).rejects.toThrow();
    expect((await h.svc.settings.get()).palette).toBe('night');
    expect(h.events.at(-1)).toMatchObject({ type: 'settings', actor: 'you' });
    await expect(h.svc.settings.put({ primary: 'red' })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('numbers events in order and replays what a reconnecting client missed', async () => {
    const start = h.svc.bus.seq;
    await h.svc.nodes.create({ kind: 'note', title: 'a', parentId: spotter });
    await h.svc.nodes.create({ kind: 'note', title: 'b', parentId: spotter });
    expect(h.svc.bus.seq).toBe(start + 4); // 2 x (activity + node)
    const missed = h.svc.bus.since(start + 2)!;
    expect(missed.map((e) => e.seq)).toEqual([start + 3, start + 4]);
    expect(h.svc.bus.since(start + 4)).toEqual([]);
    expect(h.svc.bus.since(start - 99999)).toBeNull(); // before the buffer: resync
    expect(h.svc.bus.since(start + 1000)).toBeNull(); // from a different run: resync
    expect(h.events.every((e) => typeof e.at === 'string' && e.actor === 'you')).toBe(true);
  });

  it('carries the full changed row and the actor', async () => {
    await h.svc.nodes.update(id('n1'), { title: 'Renamed' }, 'Claude');
    const ev = h.events.find((e) => e.type === 'node')!;
    expect(ev).toMatchObject({ type: 'node', op: 'updated', actor: 'Claude', node: { id: id('n1'), title: 'Renamed' } });
  });
});
