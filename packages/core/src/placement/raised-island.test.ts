// A raised island is shaped like the real main islands wherever it is put: never a small round pancake.
// The bad case is the user's "test" area, dragged to the top of the map at (-6336, -8196): deep sea
// (the real floor is ~190 m down), so its own growth shows no real land and the map raised a 590 m flat
// disc there. Uses the real baked terrain (the same grid the server and the web place with).
import { describe, expect, it } from 'vitest';
import { loadTerrain, AREA_GROW_R } from '../services/placing';
import { bareRel, deriveIslands, DROP_MARGIN, islandPeak, islandReach, islandsAt, landWithIslands, type Island, type LandItem } from './edits';
import { levelFootprint } from './kit';

const t = loadTerrain();
const USER_TEST_ISLAND = { x: -6336, z: -8196 };
/** The P1 home areas (on the real island), as live: Projects, Academics, Casino Runs, Daily Todos, Bay Area Housing. */
const HOME: [number, number][] = [
  [399, -128],
  [-4931, 141],
  [-2594, 4408],
  [-2005, -390],
  [1557, 4090],
];

/** What an island looks like from above: land area, relief, coast radius spread and coast slopes. */
function survey(land: (x: number, z: number) => number, s: Island) {
  const reach = islandReach(s), step = 40;
  let area = 0, peak = -Infinity, cx = 0, cz = 0;
  for (let z = s.z - reach; z <= s.z + reach; z += step)
    for (let x = s.x - reach; x <= s.x + reach; x += step) {
      const v = islandsAt([s], x, z);
      if (v > 0) {
        area += step * step;
        cx += x;
        cz += z;
      }
      peak = Math.max(peak, v);
    }
  const n = area / (step * step);
  cx /= n;
  cz /= n;
  // the coast along 72 rays from the island's middle (the farthest land on each ray)
  const radii: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
    let last = 0;
    for (let d = 0; d < reach * 1.6; d += 10) if (islandsAt([s], cx + dx * d, cz + dz * d) > 0) last = d;
    radii.push(last);
    // slope of the land just inside the coast
    const x = cx + dx * (last - 40), z = cz + dz * (last - 40);
    slopes.push(Math.abs(land(x + dx * 20, z + dz * 20) - land(x - dx * 20, z - dz * 20)) / 40);
  }
  const mean = radii.reduce((a, b) => a + b, 0) / radii.length;
  const sd = Math.sqrt(radii.reduce((a, b) => a + (b - mean) ** 2, 0) / radii.length);
  return { km2: area / 1e6, peak, spread: sd / mean, minMax: Math.min(...radii) / Math.max(...radii), slopes };
}

describe.skipIf(!t)('raised islands look like the real islands (real terrain)', () => {
  const terrain = t!;
  const islandFor = (it: LandItem, extra: LandItem[] = [], growR = AREA_GROW_R) => {
    const growth = [...HOME, [it.x, it.z] as [number, number]].map(([x, z]) => ({ x, z, r: growR, p: 1 }));
    const rel = bareRel(terrain.land, growth, terrain.top);
    const list = deriveIslands([it, ...extra], rel, terrain.half + DROP_MARGIN);
    return { rel, list, own: list.find((s) => s.x === it.x && s.z === it.z) };
  };

  it("the user's test area at the top of the map gets a main-island-sized, realistic island (not a tiny circle)", () => {
    for (const growR of [AREA_GROW_R, 3400]) {
      const area: LandItem = { id: 'test', kind: 'area', ...USER_TEST_ISLAND };
      const { rel, list, own } = islandFor(area, [], growR);
      // deep sea there: the area's own growth shows no real land
      expect(rel(area.x, area.z)).toBeLessThan(-100);
      expect(own, 'an island under the area').toBeTruthy();
      const land = landWithIslands(rel, list).height;
      const s = survey(land, own!);
      // as big as the land an area's growth shows on the real island (the old raised island: ~1 km2, 9 m high)
      expect(s.km2).toBeGreaterThan(5);
      // real hills, not a pancake
      expect(s.peak).toBeGreaterThan(150);
      expect(s.peak).toBeLessThanOrEqual(islandPeak(own!));
      // not a circle: the coast wanders (bays, headlands) and the island is longer than wide
      expect(s.spread).toBeGreaterThan(0.18);
      expect(s.minMax).toBeLessThan(0.55);
      // gentle shores (beaches) and some steep ones (cliffs)
      expect(s.slopes.filter((v) => v < 0.12).length).toBeGreaterThan(10);
      expect(Math.max(...s.slopes)).toBeGreaterThan(0.25);
      // the area's model stands on dry, level ground
      const foot = levelFootprint('area');
      const hs = Array.from({ length: 24 }, (_, i) => land(area.x + Math.cos(i) * foot * ((i % 3) / 3 + 0.3), area.z + Math.sin(i) * foot * ((i % 3) / 3 + 0.3)));
      expect(Math.min(...hs)).toBeGreaterThan(5);
      expect(Math.max(...hs) - Math.min(...hs)).toBeLessThan(0.01);
    }
  });

  it('every deep-sea spot on the map (map edges too) gets a realistic, whole island, and its places stand level on it', () => {
    const half = terrain.half;
    let checked = 0;
    for (const fx of [-1, -0.6, -0.2, 0.3, 0.7, 1])
      for (const fz of [-1, -0.5, 0, 0.5, 1]) {
        const x = Math.round(fx * half), z = Math.round(fz * half);
        const area: LandItem = { id: 'a', kind: 'area', x, z };
        // a place of its own out on the island, 900 m away
        const kid: LandItem = { id: 'k', kind: 'place', parent: 'a', x: x - Math.sign(x || 1) * 900, z };
        const { rel, list, own } = islandFor(area, [kid]);
        if (!own) continue; // dry land there: a terrace, not an island
        checked++;
        const land = landWithIslands(rel, list).height;
        const s = survey(land, own);
        expect(s.km2, `size at ${x},${z}`).toBeGreaterThan(2);
        expect(s.peak, `hills at ${x},${z}`).toBeGreaterThan(80);
        expect(s.spread, `coast at ${x},${z}`).toBeGreaterThan(0.09);
        expect(s.minMax, `shape at ${x},${z}`).toBeLessThan(0.7);
        // the whole island is on the map (nothing cut off at the terrain's edge)
        expect(Math.max(Math.abs(own.x), Math.abs(own.z)) + own.r * 1.5).toBeLessThanOrEqual(half + DROP_MARGIN + 1);
        // the area and its place stand on level, dry ground
        for (const it of [area, kid]) {
          const f = levelFootprint(it.kind) * 0.9;
          const hs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => land(it.x + Math.cos(i * 0.785) * f, it.z + Math.sin(i * 0.785) * f));
          expect(Math.min(...hs), `dry at ${it.id} ${x},${z}`).toBeGreaterThan(3);
          expect(Math.max(...hs) - Math.min(...hs), `level at ${it.id} ${x},${z}`).toBeLessThan(0.05);
        }
      }
    expect(checked).toBeGreaterThan(10);
  });
});
