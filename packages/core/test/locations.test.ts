import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { checkLocation, guessLocationKind, locationHref, locationName, normalizeLocalPath, normalizeUrl } from '../src/api/locations';
import { locationInput } from '../src/api/contract';
import { fresh, id, sql, type Harness } from './helpers';

describe('location values', () => {
  it('normalizes drive paths and refuses network, relative and odd paths', () => {
    expect(normalizeLocalPath('C:\\Users\\chinm\\Music\\Projects\\track1')).toEqual({ ok: true, value: 'C:\\Users\\chinm\\Music\\Projects\\track1' });
    expect(normalizeLocalPath(' "c:/Users/chinm/Music//track 1/" ')).toEqual({ ok: true, value: 'C:\\Users\\chinm\\Music\\track 1' });
    expect(normalizeLocalPath('D:')).toEqual({ ok: true, value: 'D:\\' });
    expect(normalizeLocalPath('D:\\')).toEqual({ ok: true, value: 'D:\\' });
    for (const bad of ['\\\\server\\share\\x', '//server/share', '\\\\?\\C:\\x', 'Users\\me', '..\\x', '~/Music', 'C:\\a\\..\\b', 'C:\\a|b', 'C:\\a"b', 'C:\\a\nb', 'C:\\a?b', 'C:\\a:b', '', 'file:///C:/x']) {
      expect(normalizeLocalPath(bad).ok, bad).toBe(false);
    }
    expect(normalizeLocalPath('C:\\' + 'a'.repeat(500)).ok).toBe(false);
  });

  it('accepts only http(s) links without credentials', () => {
    expect(normalizeUrl('https://github.com/chinmaysk1/atlas')).toEqual({ ok: true, value: 'https://github.com/chinmaysk1/atlas' });
    expect(normalizeUrl('http://example.com').ok).toBe(true);
    for (const bad of ['javascript:alert(1)', 'file:///C:/x', 'ftp://x.org', 'https://user:pw@x.org', 'not a url', 'atlas-open:C%3A']) {
      expect(normalizeUrl(bad).ok, bad).toBe(false);
    }
  });

  it('guesses the kind, names rows and builds link targets', () => {
    expect(guessLocationKind('https://x.org')).toBe('url');
    expect(guessLocationKind('C:\\Music\\track1')).toBe('folder');
    expect(guessLocationKind('C:\\Music\\track1.flp')).toBe('file');
    expect(locationName({ kind: 'folder', value: 'C:\\Music\\track1', label: null })).toBe('track1');
    expect(locationName({ kind: 'folder', value: 'C:\\Music\\track1', label: 'Stems' })).toBe('Stems');
    expect(locationName({ kind: 'url', value: 'https://github.com/a/atlas' })).toBe('github.com › atlas');
    expect(locationHref({ kind: 'url', value: 'https://x.org/' })).toBe('https://x.org/');
    expect(locationHref({ kind: 'folder', value: 'C:\\My Music\\a&b' })).toBe('atlas-open:C%3A%5CMy%20Music%5Ca%26b');
    expect(checkLocation('file', 'C:/x/y.wav')).toEqual({ ok: true, value: 'C:\\x\\y.wav' });
  });

  it('contract input guesses the kind and reports a readable error', () => {
    expect(locationInput.parse({ value: 'C:/Users/me/song.flp', label: '  Mix  ' })).toEqual({ kind: 'file', value: 'C:\\Users\\me\\song.flp', label: 'Mix' });
    const bad = locationInput.safeParse({ kind: 'folder', value: '\\\\nas\\music' });
    expect(bad.success).toBe(false);
    expect(bad.error!.issues[0]!.message).toMatch(/Network paths/);
  });
});

describe('locations on nodes', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await fresh();
  });
  afterAll(async () => {
    await sql.end();
  });
  const spotter = id('spotter');

  it('adds, edits and removes; each is an undoable node update with a revision, activity and an event', async () => {
    const a = await h.svc.nodes.addLocation(spotter, { kind: 'folder', value: 'C:/Users/chinm/spotter' });
    const loc = a.node.locations![0]!;
    expect(loc).toMatchObject({ kind: 'folder', value: 'C:\\Users\\chinm\\spotter', label: null });
    expect(h.events.find((e) => e.type === 'node')).toMatchObject({ op: 'updated', node: { locations: [loc] } });
    const acts = await h.svc.activity.list({ limit: 1 });
    expect(acts[0]!.summary).toBe('added a folder location to “Spotter”');

    await h.svc.nodes.addLocation(spotter, { value: 'https://github.com/x/spotter', label: 'Repo' });
    const e = await h.svc.nodes.updateLocation(spotter, loc.id, { label: 'Code' });
    expect(e.node.locations!.map((l) => [l.kind, l.label])).toEqual([['folder', 'Code'], ['url', 'Repo']]);
    expect(e.node.locations![0]!.id).toBe(loc.id);
    await expect(h.svc.nodes.updateLocation(spotter, loc.id, { value: '\\\\nas\\x' })).rejects.toMatchObject({ code: 'invalid' });

    const r = await h.svc.nodes.removeLocation(spotter, loc.id);
    expect(r.node.locations!.map((l) => l.kind)).toEqual(['url']);
    expect((await h.svc.activity.list({ limit: 1 }))[0]!.summary).toBe('removed a folder location from “Spotter”');
    // undo the remove: the folder is back
    await h.svc.activity.undo(r.activityId!);
    expect((await h.svc.nodes.get(spotter, 0)).node.locations!.map((l) => l.id)).toContain(loc.id);
    // revisions carry the list, and restoring one brings its list back
    const revs = await h.svc.nodes.revisions(spotter);
    const first = revs.find((v) => v.snapshot.locations?.length === 1)!;
    await h.svc.nodes.revert(spotter, first.id);
    expect((await h.svc.nodes.get(spotter, 0)).node.locations!.length).toBe(1);
    // world places carry them for the map sheets
    expect((await h.svc.world.get()).places.find((p) => p.id === spotter)!.locations!.length).toBe(1);
  });

  it('update_node replaces the list (ids kept, duplicates dropped); create takes locations', async () => {
    const n = await h.svc.nodes.create({ kind: 'note', title: 'Mixdown', parentId: spotter, locations: [{ value: 'C:\\Music\\mix.wav' }, { value: 'c:/music/MIX.wav' }] });
    expect(n.node.locations!.length).toBe(1);
    const keep = n.node.locations![0]!;
    const u = await h.svc.nodes.update(n.node.id, { locations: [{ id: keep.id, kind: keep.kind, value: keep.value }, { value: 'https://x.org/a' }] });
    expect(u.node.locations!.map((l) => l.id)[0]).toBe(keep.id);
    // same list again: no write
    const again = await h.svc.nodes.update(n.node.id, { locations: u.node.locations });
    expect(again.activityId).toBeNull();
    await expect(h.svc.nodes.update(n.node.id, { locations: Array.from({ length: 21 }, (_, i) => ({ value: `C:\\a${i}` })) })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('get_context gives the node its own locations, or the nearest parent’s', async () => {
    await h.svc.nodes.addLocation(spotter, { value: 'C:\\Users\\chinm\\spotter' });
    const own = await h.svc.context.get({ id: spotter });
    expect(own.node.locations.map((l) => l.value)).toEqual(['C:\\Users\\chinm\\spotter']);
    expect(own.node.inheritedLocations).toBeNull();
    const note = await h.svc.nodes.create({ kind: 'note', title: 'Callouts', parentId: spotter });
    const inh = await h.svc.context.get({ id: note.node.id });
    expect(inh.node.locations).toEqual([]);
    expect(inh.node.inheritedLocations).toMatchObject({ from: { id: spotter, title: 'Spotter' }, locations: [{ value: 'C:\\Users\\chinm\\spotter' }] });
  });

  it('a pending suggestion’s locations can be edited before approval; approving a reused project place adds its folder', async () => {
    const s = await h.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'note', title: 'Stems', parentId: spotter, locations: [{ value: 'C:\\a' }] } }, reason: 'r' }, 'agent');
    const e = await h.svc.suggestions.setLocations(s.id, [{ value: 'D:\\music\\stems' }]);
    expect(e.op).toMatchObject({ node: { locations: [{ kind: 'folder', value: 'D:\\music\\stems' }] } });
    expect(h.events.at(-1)).toMatchObject({ type: 'suggestion', op: 'updated' });
    const done = await h.svc.suggestions.approve(s.id);
    const made = (await h.svc.nodes.get(done.focus!.itemId!, 0)).node;
    expect(made.locations!.map((l) => l.value)).toEqual(['D:\\music\\stems']);

    // an imported project that already exists as a place: approval keeps the place and adds the folder
    const p = await h.svc.suggestions.propose(
      { op: { op: 'create_node', node: { kind: 'place', title: 'Spotter', home: { kind: 'area', title: 'Projects', district: 'Tech district' }, locations: [{ kind: 'folder', value: 'C:\\Users\\chinm\\spotter' }] } }, reason: 'r' },
      'agent',
    );
    await h.svc.suggestions.approve(p.id);
    expect((await h.svc.nodes.get(spotter, 0)).node.locations!.map((l) => l.value)).toEqual(['C:\\Users\\chinm\\spotter']);
  });
});
