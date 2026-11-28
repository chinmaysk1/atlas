// Similarity layout: puts each new area or place next to the most similar things already on the map,
// on suitable land. Pure and deterministic (seeded by id). Existing positions never change: an item's
// spot depends only on the items placed before it.
import { similarity, type Similar } from './similarity';

/** Ground heights in world meters; at or below 0 is sea. */
export interface Land {
  height(x: number, z: number): number;
}

export interface Spot {
  x: number;
  z: number;
}

export type ItemKind = 'area' | 'district' | 'place' | 'landmark';

export interface PlaceItem extends Similar {
  kind: ItemKind;
  /** The item this one sits in (district -> area, place/landmark -> district or area). */
  parent?: string;
  /** Footprint radius (m) that must be on suitable land and clear of other items. */
  radius: number;
  /** 'flat' (default) needs level ground; 'hillside' wants a slope above its parent (e.g. a hillside letter). */
  terrain?: 'flat' | 'hillside';
  /** Sits inside its parent's footprint (e.g. a course inside a campus); may overlap the parent. */
  inside?: boolean;
  /** Prefers high ground (trails, viewpoints). */
  high?: boolean;
}

export interface PlacedItem extends PlaceItem, Spot {}

export interface PlacementOptions {
  /** Where the very first area goes (the best land near this point). */
  start: Spot;
  /** Minimum distance between two area anchors (m). */
  areaGap: number;
  /** Max rise over run across a flat footprint (0.14 ≈ 8°). */
  maxSlope: number;
  /** Land must be at least this high (m) everywhere under a footprint. */
  minHeight: number;
  /** Gap kept between neighbouring footprints (m). */
  gap: number;
}

export const DEFAULT_OPTIONS: PlacementOptions = { start: { x: 0, z: 0 }, areaGap: 2600, maxSlope: 0.14, minHeight: 3, gap: 20 };

/** Stable 0..1 hash of a string plus a salt. */
export function hash01(s: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export interface Ground {
  ok: boolean;
  /** Mean height under the footprint. */
  h: number;
  /** Worst rise over run across the footprint. */
  slope: number;
}

/** Samples a footprint: center, two rings. */
export function groundUnder(land: Land, s: Spot, r: number, minHeight = 3): Ground {
  return ground(land, s, r, minHeight);
}

function ground(land: Land, s: Spot, r: number, minHeight: number): Ground {
  const c = land.height(s.x, s.z);
  let ok = c > minHeight, sum = c, n = 1, lo = c, hi = c;
  for (const [k, rr] of [[8, 0.5], [12, 1]] as const) {
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2;
      const h = land.height(s.x + Math.cos(a) * r * rr, s.z + Math.sin(a) * r * rr);
      if (!(h > minHeight)) ok = false;
      sum += h;
      n++;
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
  }
  return { ok, h: sum / n, slope: (hi - lo) / Math.max(1, 2 * r) };
}

/**
 * How far the ground under a footprint is from a plane: RMS residual of a least-squares plane over
 * a 5x5 grid, relative to r. Low = one even slope (a hillside letter reads as one flat sheet).
 */
function bumpiness(land: Land, s: Spot, r: number): number {
  const pts: [number, number, number][] = [];
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) pts.push([(i / 2) * r, (j / 2) * r, land.height(s.x + (i / 2) * r, s.z + (j / 2) * r)]);
  // symmetric grid: the plane fit separates into mean + two slopes
  const n = pts.length, mh = pts.reduce((a, p) => a + p[2], 0) / n;
  const sxx = pts.reduce((a, p) => a + p[0] * p[0], 0);
  const gx = pts.reduce((a, p) => a + p[0] * p[2], 0) / sxx, gz = pts.reduce((a, p) => a + p[1] * p[2], 0) / sxx;
  const rms = Math.sqrt(pts.reduce((a, p) => a + (p[2] - mh - gx * p[0] - gz * p[1]) ** 2, 0) / n);
  return rms / Math.max(1, r);
}

const dist = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.z - b.z);

/** Candidate spots on rings around a center, rotated by a per-item seed so ties break stably. */
function rings(center: Spot, radii: number[], perRing: number, seed: number): Spot[] {
  const out: Spot[] = [];
  for (const r of radii) {
    if (r === 0) {
      out.push({ x: center.x, z: center.z });
      continue;
    }
    const n = Math.max(8, Math.round(perRing * Math.min(2, Math.sqrt(r / 400))));
    for (let i = 0; i < n; i++) {
      const a = ((i + seed) / n) * Math.PI * 2;
      out.push({ x: center.x + Math.cos(a) * r, z: center.z + Math.sin(a) * r });
    }
  }
  return out;
}

const range = (a: number, b: number, step: number) => {
  const out: number[] = [];
  for (let v = a; v <= b + 1e-6; v += step) out.push(v);
  return out;
};

function areaOf(id: string | undefined, byId: Map<string, PlacedItem>): PlacedItem | undefined {
  let p = id ? byId.get(id) : undefined;
  while (p && p.kind !== 'area' && p.parent) p = byId.get(p.parent);
  return p?.kind === 'area' ? p : undefined;
}

/**
 * Finds a spot for one new item, given everything already placed. Returns null only if no suitable
 * land exists anywhere it may go.
 */
export function placeOne(item: PlaceItem, placed: PlacedItem[], land: Land, options: Partial<PlacementOptions> = {}): Spot | null {
  const o = { ...DEFAULT_OPTIONS, ...options };
  const byId = new Map(placed.map((p) => [p.id, p]));
  const seed = hash01(item.id);
  const areas = placed.filter((p) => p.kind === 'area');
  const parent = item.parent ? byId.get(item.parent) : undefined;
  const hill = item.terrain === 'hillside';

  let cands: Spot[];
  if (item.kind === 'area') {
    if (!areas.length) cands = rings(o.start, range(0, o.areaGap * 0.6, 120), 16, seed);
    else {
      const radii = [1, 1.12, 1.25, 1.4, 1.6, 1.85].map((k) => k * o.areaGap);
      cands = areas.flatMap((a) => rings(a, radii, 28, seed));
    }
  } else {
    if (!parent) return null;
    const reach = item.inside ? parent.radius * 0.6 : parent.radius + item.radius * 1.5 + (hill ? 800 : 200);
    const step = Math.max(25, Math.min(item.radius * 0.6, reach / 6));
    cands = rings(parent, range(0, reach, step), 18, seed);
  }

  // what the new item is pulled toward: similar things at its own level
  const peers = item.kind === 'area' ? areas : placed.filter((p) => p.kind !== 'area' && p.id !== item.parent);
  const sims = peers.map((p) => ({ p, s: similarity(item, p) }));
  const myArea = item.kind === 'area' ? undefined : areaOf(item.parent, byId);
  const parentH = parent ? land.height(parent.x, parent.z) : 0;

  let best: Spot | null = null, bestCost = Infinity;
  cands.forEach((s, ci) => {
    // stay clear of other footprints
    for (const p of placed) {
      const d = dist(s, p);
      if (p.kind === 'area') {
        if (item.kind === 'area' && d < o.areaGap) return;
        // children stay closer to their own area than to any other
        if (myArea && p.id !== myArea.id && d < dist(s, myArea)) return;
        continue;
      }
      if (item.inside && p.id === item.parent) continue;
      if (p.id === item.parent && !item.inside) {
        if (d < p.radius + item.radius + o.gap) return;
        continue;
      }
      if (d < p.radius + item.radius + o.gap) return;
    }
    if (item.inside && parent && dist(s, parent) > parent.radius * 0.6) return;
    // suitable land
    const g = ground(land, s, item.kind === 'area' ? 260 : item.radius, o.minHeight);
    if (!g.ok) return;
    if (!hill && g.slope > o.maxSlope) return;
    let cost = 0;
    if (item.kind === 'area') {
      // room around the anchor for districts: share of flat land on a 600 m ring
      let flat = 0;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const q = ground(land, { x: s.x + Math.cos(a) * 600, z: s.z + Math.sin(a) * 600 }, 120, o.minHeight);
        if (q.ok && q.slope < o.maxSlope * 1.3) flat++;
      }
      if (flat < 5) return;
      cost += (1 - flat / 12) * 0.6;
      if (!areas.length) cost += dist(s, o.start) / o.areaGap;
      if (item.high) cost -= Math.min(1, g.h / 220) * 1.5;
      for (const { p, s: sim } of sims) {
        const d = dist(s, p) / o.areaGap;
        cost += (0.25 + sim * 2) * d; // pulled toward all areas, much harder toward similar ones
        cost -= (1 - sim) * 0.25 * Math.min(d, 2); // a gentle push from unlike areas
      }
    } else {
      const reach = parent!.radius + item.radius + 200;
      cost += dist(s, parent!) / reach;
      for (const { p, s: sim } of sims) if (sim > 0) cost += (sim * 0.8 * dist(s, p)) / reach;
      if (item.high) cost -= Math.min(1, g.h / 220) * 1.5;
    }
    if (hill) {
      // a real hillside above the parent: steep enough to read, not a cliff
      if (g.slope < 0.12 || g.slope > 0.9) return;
      const hc = Math.min(g.h, land.height(s.x, s.z));
      if (hc < parentH + 10) return;
      cost += Math.abs(g.slope - 0.35) * 2 - Math.min(1, (hc - parentH) / 120) * 0.5;
      // one even slope, not a ridge or a gully (the letter must lie flat on it)
      cost += bumpiness(land, s, item.radius) * 40;
    } else cost += (g.slope / o.maxSlope) * 0.3;
    cost += hash01(item.id, ci) * 1e-3;
    if (cost < bestCost) {
      bestCost = cost;
      best = s;
    }
  });
  return best;
}

/**
 * Places items in order. Items already in `fixed` keep their spot; each new item only sees the ones
 * before it, so adding things later never moves anything.
 */
export function layout(items: PlaceItem[], land: Land, options: Partial<PlacementOptions> = {}, fixed: Record<string, Spot> = {}): Record<string, Spot> {
  const placed: PlacedItem[] = [];
  const out: Record<string, Spot> = {};
  for (const it of items) {
    const s = fixed[it.id] ?? placeOne(it, placed, land, options);
    if (!s) continue;
    out[it.id] = { x: s.x, z: s.z };
    placed.push({ ...it, x: s.x, z: s.z });
  }
  return out;
}

/** Bilinear land sampler over a row-major height grid (e.g. the baked land.bin). Outside = sea. */
export function gridLand(g: { x0: number; z0: number; cell: number; nx: number; nz: number; heights: ArrayLike<number> }): Land {
  return {
    height(x, z) {
      const fx = (x - g.x0) / g.cell, fz = (z - g.z0) / g.cell;
      if (fx < 0 || fz < 0 || fx > g.nx - 1 || fz > g.nz - 1) return -100;
      const ix = Math.min(g.nx - 2, Math.floor(fx)), iz = Math.min(g.nz - 2, Math.floor(fz));
      const u = fx - ix, v = fz - iz, h = g.heights, n = g.nx;
      return (h[iz * n + ix]! * (1 - u) + h[iz * n + ix + 1]! * u) * (1 - v) + (h[(iz + 1) * n + ix]! * (1 - u) + h[(iz + 1) * n + ix + 1]! * u) * v;
    },
  };
}
