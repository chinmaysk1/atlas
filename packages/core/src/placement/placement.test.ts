import { describe, expect, it } from 'vitest';
import { gridLand, hash01, layout, placeOne, similarity, tokens, type Land, type PlaceItem } from './index';

/** A synthetic island: a flat plain (20 m) inside a circle of radius 6 km, a ridge to the north, sea outside. */
const island: Land = {
  height(x, z) {
    const d = Math.hypot(x, z);
    if (d > 6000) return -20;
    const ridge = z < -2500 ? Math.min(400, (-2500 - z) * 0.6) : 0;
    return 20 + ridge;
  },
};

const area = (id: string, title: string, extra: Partial<PlaceItem> = {}): PlaceItem => ({ id, kind: 'area', title, radius: 1100, ...extra });
const opts = { start: { x: 0, z: 0 }, areaGap: 2000 };

describe('similarity', () => {
  it('tokenizes with stems and no stopwords', () => {
    expect([...tokens('The Indexes and the index cheat-sheet')].sort()).toEqual(['cheat', 'index', 'sheet']);
  });
  it('ranks links over words over category', () => {
    const a = { id: 'a', title: 'Spotter voice', links: ['b'] };
    const b = { id: 'b', title: 'Course' };
    const c = { id: 'c', title: 'Voice clips' };
    const d = { id: 'd', title: 'Groceries', category: 'x' };
    const e = { id: 'e', title: 'Laundry', category: 'x' };
    expect(similarity(a, b)).toBeGreaterThan(similarity(a, c));
    expect(similarity(a, c)).toBeGreaterThan(similarity(d, e));
    expect(similarity(d, e)).toBeGreaterThan(0);
    expect(similarity(a, d)).toBe(0);
  });
});

describe('placement', () => {
  it('puts the first area on land near the start', () => {
    const s = placeOne(area('projects', 'Projects'), [], island, opts)!;
    expect(s).not.toBeNull();
    expect(Math.hypot(s.x, s.z)).toBeLessThan(800);
  });

  it('is deterministic', () => {
    const items = [area('a', 'Projects'), area('b', 'School'), area('c', 'Home')];
    expect(layout(items, island, opts)).toEqual(layout(items, island, opts));
  });

  it('never moves existing items when something is added', () => {
    const items = [area('a', 'Projects'), area('b', 'School'), area('c', 'Home')];
    const before = layout(items, island, opts);
    const after = layout([...items, area('d', 'Music')], island, opts, before);
    for (const id of Object.keys(before)) expect(after[id]).toEqual(before[id]);
    // and running the longer list from scratch gives the same spots for the first three
    const fresh = layout([...items, area('d', 'Music')], island, opts);
    for (const id of Object.keys(before)) expect(fresh[id]).toEqual(before[id]);
  });

  it('places a new area next to the most similar one', () => {
    const items = [
      area('code', 'Projects', { words: ['typescript', 'app', 'build'] }),
      area('home', 'Personal', { words: ['groceries', 'laundry'] }),
    ];
    const base = layout(items, island, opts);
    const placed = items.map((it) => ({ ...it, ...base[it.id]! }));
    const s = placeOne(area('school', 'Academics', { links: ['code'], words: ['typescript', 'course'] }), placed, island, opts)!;
    const dCode = Math.hypot(s.x - base.code!.x, s.z - base.code!.z);
    const dHome = Math.hypot(s.x - base.home!.x, s.z - base.home!.z);
    expect(dCode).toBeLessThan(dHome);
    expect(dCode).toBeGreaterThanOrEqual(opts.areaGap);
  });

  it('keeps areas apart, on land and off steep ground', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => area(id, id));
    const out = layout(items, island, opts);
    const pts = Object.values(out);
    expect(pts).toHaveLength(5);
    for (const p of pts) expect(island.height(p.x, p.z)).toBeGreaterThan(3);
    for (let i = 0; i < pts.length; i++)
      for (let j = i + 1; j < pts.length; j++) expect(Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.z - pts[j]!.z)).toBeGreaterThanOrEqual(opts.areaGap - 1e-6);
  });

  it('places children near their parent without overlapping', () => {
    const items: PlaceItem[] = [
      area('projects', 'Projects'),
      { id: 'tech', kind: 'district', title: 'Tech district', parent: 'projects', radius: 260 },
      { id: 'spotter', kind: 'place', title: 'Spotter', parent: 'tech', radius: 120 },
      { id: 'kiosk', kind: 'place', title: 'Kiosk', parent: 'tech', radius: 60, links: ['spotter'] },
    ];
    const out = layout(items, island, opts);
    const d = (a: string, b: string) => Math.hypot(out[a]!.x - out[b]!.x, out[a]!.z - out[b]!.z);
    expect(d('tech', 'projects')).toBeLessThan(1100);
    expect(d('spotter', 'tech')).toBeGreaterThanOrEqual(260 + 120);
    expect(d('spotter', 'tech')).toBeLessThan(900);
    expect(d('kiosk', 'spotter')).toBeGreaterThanOrEqual(120 + 60);
    expect(d('kiosk', 'tech')).toBeGreaterThanOrEqual(260 + 60);
  });

  it('finds a hillside above the parent for hillside items', () => {
    const items: PlaceItem[] = [
      area('school', 'School', {}),
      { id: 'campus', kind: 'district', title: 'Campus', parent: 'school', radius: 300 },
      { id: 'letter', kind: 'landmark', title: 'Letter', parent: 'campus', radius: 80, terrain: 'hillside' },
    ];
    // start close to the ridge so a hillside is in reach
    const out = layout(items, island, { ...opts, start: { x: 0, z: -1800 } });
    const l = out.letter!, c = out.campus!;
    expect(island.height(l.x, l.z)).toBeGreaterThan(island.height(c.x, c.z) + 10);
  });

  it('keeps inside items within the parent footprint', () => {
    const items: PlaceItem[] = [
      area('school', 'School'),
      { id: 'campus', kind: 'district', title: 'Campus', parent: 'school', radius: 300 },
      { id: 'c1', kind: 'place', title: 'Course one', parent: 'campus', radius: 40, inside: true },
      { id: 'c2', kind: 'place', title: 'Course two', parent: 'campus', radius: 40, inside: true },
    ];
    const out = layout(items, island, opts);
    const d = (a: string, b: string) => Math.hypot(out[a]!.x - out[b]!.x, out[a]!.z - out[b]!.z);
    expect(d('c1', 'campus')).toBeLessThanOrEqual(180 + 1e-6);
    expect(d('c2', 'campus')).toBeLessThanOrEqual(180 + 1e-6);
    expect(d('c1', 'c2')).toBeGreaterThanOrEqual(80);
  });

  it('returns null when there is no land', () => {
    const sea: Land = { height: () => -10 };
    expect(placeOne(area('a', 'A'), [], sea, opts)).toBeNull();
  });

  it('samples a grid bilinearly and treats outside as sea', () => {
    const g = gridLand({ x0: 0, z0: 0, cell: 10, nx: 2, nz: 2, heights: [0, 10, 20, 30] });
    expect(g.height(5, 5)).toBeCloseTo(15);
    expect(g.height(-1, 0)).toBeLessThan(0);
  });

  it('hashes stably', () => {
    expect(hash01('spotter')).toBe(hash01('spotter'));
    expect(hash01('spotter')).not.toBe(hash01('atlas'));
  });
});
