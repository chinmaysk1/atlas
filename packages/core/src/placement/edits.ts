// FREE-PLACEMENT: the land adapts to what is put on it. Two kinds of edits sit on top of the baked
// terrain, shared by the web engine (baked into the terrain chunks, so there is no cap and no per-frame
// cost) and the server's placement grid (so both agree on where land is):
//   islands   something dropped in the sea raises a low, natural island under it (in "height above the
//             local sea" space: it shows whatever the sea level is there);
//   terraces  something dropped on land (a mountain too) gets a level pad that blends into the slope.
// Islands are derived from where things are (no table): anything whose footprint is not on dry land
// gets one, an area or district's island also covers its wet places. One rule decides where a drop
// may go (`dropSpot`): anywhere on the map, nudged only to keep clear of other things.
import { levelFootprint } from './kit';
import { hash01, type Land, type PlacedItem, type Spot } from './place';
import { seaLevel, warpNoise, type Growth } from './sea';

/** A raised island: plateau at h (m above the local sea) out to about half of r, then down to the shelf at r. */
export interface Island {
  x: number;
  z: number;
  r: number;
  h: number;
}

/** A level terrace: ground within r goes to height h (raw m), blending back to the slope by r + blend. */
export interface Terrace {
  x: number;
  z: number;
  r: number;
  blend: number;
  h: number;
}

/** Depth (m below the local sea) an island's flank reaches at its rim. */
export const ISLAND_SHELF = 30;
/** Fraction of an island's radius that is level plateau (before the coast warp). */
export const ISLAND_PLATEAU = 0.5;
/** How irregular an island's coast is, as a fraction of its radius. */
export const ISLAND_WARP = 0.42;
/** The coast's noise is scaled to the island (a small island gets coves too, not a circle): noise units per radius. */
export const ISLAND_NOISE = 1100;
/** Largest island radius (m). */
export const ISLAND_MAX_R = 3200;
/** Below this (m above the sea) a footprint point counts as wet. */
const WET = 1;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * Height (m above the local sea) an island adds at a point, or -Infinity outside it. The coast is
 * warped by the same low noise as the growing sea, so islands read like the real ones. The GLSL
 * mirror (drag preview) lives in apps/web/src/world/terrain.ts; keep the two in step.
 */
export function islandAt(s: Island, x: number, z: number): number {
  const dx = x - s.x, dz = z - s.z, d2 = dx * dx + dz * dz;
  const reach = s.r * (1 + ISLAND_WARP * 0.5);
  if (d2 >= reach * reach) return -Infinity;
  const d0 = Math.sqrt(d2), core = s.r * ISLAND_PLATEAU;
  // the plateau stays round (things stand on it); only the flanks wander
  const q = ISLAND_NOISE / s.r;
  const d = d0 + warpNoise(x * q, z * q) * s.r * ISLAND_WARP * smooth((d0 - core * 0.6) / core);
  if (d >= s.r) return -Infinity;
  const t = (d - core) / (s.r - core);
  return s.h - (s.h + ISLAND_SHELF) * smooth(t);
}

/** Highest island height at a point (-Infinity where there is none). */
export function islandsAt(list: readonly Island[], x: number, z: number): number {
  let v = -Infinity;
  for (const s of list) {
    const h = islandAt(s, x, z);
    if (h > v) v = h;
  }
  return v;
}

/** Raw ground height with terraces applied (the shader-free mirror of the baked chunks). */
export function terraceAt(h: number, list: readonly Terrace[], x: number, z: number): number {
  for (const f of list) {
    const dx = x - f.x, dz = z - f.z, reach = f.r + f.blend;
    if (dx * dx + dz * dz >= reach * reach) continue;
    const t = Math.min(1, Math.max(0, (Math.sqrt(dx * dx + dz * dz) - f.r) / Math.max(1e-3, f.blend)));
    h += (f.h - h) * (1 - smooth(t));
  }
  return h;
}

/** Plateau height of an island of radius r: low and calm, a little higher for big ones. */
export const islandHeight = (r: number) => Math.min(16, Math.max(6, 4 + r * 0.008));

/** Smallest island whose plateau holds a footprint of radius `foot` (m). */
export const islandRadiusFor = (foot: number) => Math.min(ISLAND_MAX_R, foot / ISLAND_PLATEAU + 70);

/** One thing on the map, as the island rule sees it. */
export interface LandItem {
  id: string;
  kind: 'area' | 'district' | 'place';
  parent?: string;
  x: number;
  z: number;
  /** Footprint radius (m) of what stands there; default its level's base footprint. */
  foot?: number;
}

const footOf = (it: LandItem) => it.foot ?? levelFootprint(it.kind);

/** Height above the local sea of the bare terrain (no edits): the real ground minus the grown sea. */
export function bareRel(land: Land, growth: readonly Growth[], top: number): (x: number, z: number) => number {
  return (x, z) => land.height(x, z) - seaLevel(x, z, growth, top);
}

/** True when a footprint of radius r at (x, z) is not on dry land (its center or a fair share of its rim is wet). */
export function isWet(rel: (x: number, z: number) => number, x: number, z: number, r: number): boolean {
  if (rel(x, z) < WET) return true;
  let wet = 0;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    if (rel(x + Math.cos(a) * r * 0.75, z + Math.sin(a) * r * 0.75) < WET) wet++;
  }
  return wet >= 3;
}

/**
 * The islands the map needs: one under every item whose footprint is wet (sized to hold it), and for
 * an area or district one that also holds its wet places nearby (it grows as more is added).
 * Deterministic in the items and the grown sea, so the web and the server derive the same islands.
 */
export function deriveIslands(items: readonly LandItem[], rel: (x: number, z: number) => number): Island[] {
  const kids = new Map<string, LandItem[]>();
  for (const it of items) if (it.parent) kids.set(it.parent, [...(kids.get(it.parent) ?? []), it]);
  const wet = new Map<string, boolean>();
  const wetOf = (it: LandItem) => {
    let w = wet.get(it.id);
    if (w === undefined) wet.set(it.id, (w = isWet(rel, it.x, it.z, footOf(it))));
    return w;
  };
  const out: Island[] = [];
  for (const it of items) {
    if (!wetOf(it)) continue;
    let foot = footOf(it);
    if (it.kind !== 'place') {
      // what it holds: every wet descendant within reach shares this island
      const stack = [...(kids.get(it.id) ?? [])];
      while (stack.length) {
        const c = stack.pop()!;
        stack.push(...(kids.get(c.id) ?? []));
        const d = Math.hypot(c.x - it.x, c.z - it.z);
        if (d > 2600 || !wetOf(c)) continue;
        foot = Math.max(foot, d + footOf(c) * 1.15);
      }
    }
    const r = islandRadiusFor(foot);
    out.push({ x: it.x, z: it.z, r, h: islandHeight(r) });
  }
  return out;
}

/** Land as it shows with the islands: height above the local sea. */
export function landWithIslands(rel: (x: number, z: number) => number, islands: readonly Island[]): Land {
  if (!islands.length) return { height: rel };
  return { height: (x, z) => Math.max(rel(x, z), islandsAt(islands, x, z)) };
}

/** Half-size (m) of the square things may be put in, from the terrain's root size. */
export const dropBounds = (root: number) => root / 2 - 2500;

/** True when (x, z) is on the map (the only place a drop is refused). */
export const inBounds = (half: number, x: number, z: number) => Math.abs(x) <= half && Math.abs(z) <= half;

/** A clicked new area keeps at least this far from other areas' anchors. */
export const AREA_GAP_CLICK = 1500;

/** Whether a footprint at s keeps clear of everything else (the only thing a drop must respect). */
export function clearOf(s: Spot, r: number, kind: 'area' | 'place', items: readonly PlacedItem[], selfParent?: string): boolean {
  for (const p of items) {
    const d = Math.hypot(s.x - p.x, s.z - p.z);
    if (p.kind === 'area') {
      if (kind === 'area' && d < AREA_GAP_CLICK) return false;
      continue;
    }
    if (kind === 'area') {
      if (d < p.radius + 260) return false;
      continue;
    }
    // a district is mostly its landmark: keep clear of it, but its own places may sit close by
    const gap = p.kind === 'district' && p.id === selfParent ? 10 : 20;
    if (d < p.radius + r + gap) return false;
  }
  return true;
}

/**
 * THE drop rule (create, move, drag preview, tap-to-move): a spot anywhere on the map (sea, coast,
 * mountain: the land adapts) that keeps clear of other things, as close to `want` as there is one.
 * Null only when `want` is off the map, or nothing near it is free.
 */
export function dropSpot(half: number, items: readonly PlacedItem[], kind: 'area' | 'place', want: Spot, radius: number, parentId?: string): Spot | null {
  if (!inBounds(half, want.x, want.z)) return null;
  const maxR = kind === 'area' ? 1800 : 600;
  const step = kind === 'area' ? 60 : Math.max(10, radius * 0.4);
  const a0 = hash01(`${want.x}|${want.z}`) * Math.PI * 2;
  for (let r = 0; r <= maxR; r += step) {
    const n = r === 0 ? 1 : Math.max(10, Math.round((2 * Math.PI * r) / step));
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2;
      const s = { x: want.x + Math.cos(a) * r, z: want.z + Math.sin(a) * r };
      if (!inBounds(half, s.x, s.z) || !clearOf(s, radius, kind, items, parentId)) continue;
      return { x: Math.round(s.x), z: Math.round(s.z) };
    }
  }
  return null;
}
