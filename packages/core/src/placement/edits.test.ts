import { describe, expect, it } from 'vitest';
import { deriveIslands, dropSpot, inBounds, islandAt, isWet, landWithIslands, terraceAt, type LandItem } from './edits';
import { levelFootprint } from './kit';
import type { PlacedItem } from './place';

/** A synthetic world (height above the sea): a plain east of x = 0, a steep mountain at (3000, 0), deep sea west of x = 0. */
const rel = (x: number, z: number) => {
  if (x < 0) return -900;
  const peak = Math.max(0, 600 - Math.hypot(x - 3000, z) * 0.8);
  return 20 + peak;
};
const HALF = 13000;
const place = (id: string, x: number, z: number, parent?: string): PlacedItem => ({ id, kind: 'place', title: id, parent, radius: 80, x, z });

describe('free placement (the shared drop rule)', () => {
  it('a drop in deep sea is allowed and raises an island under it', () => {
    const s = dropSpot(HALF, [], 'place', { x: -4000, z: 500 }, 80);
    expect(s).toEqual({ x: -4000, z: 500 });
    const items: LandItem[] = [{ id: 'p', kind: 'place', x: s!.x, z: s!.z }];
    const islands = deriveIslands(items, rel);
    expect(islands).toHaveLength(1);
    const land = landWithIslands(rel, islands);
    // the whole footprint stands on dry, level plateau
    expect(isWet(land.height, s!.x, s!.z, levelFootprint('place'))).toBe(false);
    const hs = [0, 1, 2, 3, 4, 5].map((i) => land.height(s!.x + Math.cos(i) * 70, s!.z + Math.sin(i) * 70));
    expect(Math.max(...hs) - Math.min(...hs)).toBeLessThan(0.01);
    expect(Math.min(...hs)).toBeGreaterThan(3);
    // far away it is still the sea
    expect(land.height(s!.x + 1500, s!.z)).toBe(-900);
  });

  it('a drop on a steep mountain is allowed: no island, a terrace levels it', () => {
    const want = { x: 3300, z: 0 }; // ~0.8 rise over run
    expect(dropSpot(HALF, [], 'place', want, 80)).toEqual(want);
    expect(deriveIslands([{ id: 'p', kind: 'place', ...want }], rel)).toHaveLength(0);
    const t = { x: want.x, z: want.z, r: 84, blend: 60, h: rel(want.x, want.z) };
    const flat = [-60, 0, 60].map((d) => terraceAt(rel(want.x + d, want.z), [t], want.x + d, want.z));
    expect(Math.max(...flat) - Math.min(...flat)).toBeLessThan(0.01);
    // and it blends back into the slope
    expect(terraceAt(rel(want.x + 200, 0), [t], want.x + 200, 0)).toBeCloseTo(rel(want.x + 200, 0), 5);
  });

  it('an overlapping drop is nudged to the nearest free spot', () => {
    const items = [place('a', 1000, 1000)];
    const s = dropSpot(HALF, items, 'place', { x: 1010, z: 1000 }, 80)!;
    const d = Math.hypot(s.x - 1000, s.z - 1000);
    expect(d).toBeGreaterThanOrEqual(80 + 80 + 20);
    expect(d).toBeLessThan(260);
  });

  it('refuses only a drop off the map', () => {
    expect(inBounds(HALF, 12000, -12000)).toBe(true);
    expect(dropSpot(HALF, [], 'place', { x: 20000, z: 0 }, 80)).toBeNull();
  });

  it("an area's island grows to hold its wet places", () => {
    const area: LandItem = { id: 'a', kind: 'area', x: -5000, z: 0 };
    const alone = deriveIslands([area], rel)[0]!;
    const withKid = deriveIslands([area, { id: 'k', kind: 'place', parent: 'a', x: -5000 + 1500, z: 0 }], rel);
    const big = withKid.find((i) => i.x === area.x)!;
    expect(big.r).toBeGreaterThan(alone.r);
    // the place and the land between them are dry
    expect(landWithIslands(rel, withKid).height(-5000 + 1500, 0)).toBeGreaterThan(1);
    expect(landWithIslands(rel, withKid).height(-5000 + 750, 0)).toBeGreaterThan(1);
  });

  it('island profile: plateau, coast, shelf, nothing beyond', () => {
    const s = { x: 0, z: 0, r: 300, h: 8 };
    expect(islandAt(s, 0, 0)).toBe(8);
    expect(islandAt(s, 2000, 0)).toBe(-Infinity);
  });
});
