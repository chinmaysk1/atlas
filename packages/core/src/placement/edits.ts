// FREE-PLACEMENT: the land adapts to what is put on it. Two kinds of edits sit on top of the baked
// terrain, shared by the web engine (baked into the terrain chunks, so there is no cap and no per-frame
// cost) and the server's placement grid (so both agree on where land is):
//   islands   something dropped in the sea raises a natural island under it, shaped like the real ones
//             (in "height above the local sea" space: it shows whatever the sea level is there);
//   terraces  something dropped on land (a mountain too) gets a level pad that blends into the slope.
// Islands are derived from where things are (no table): anything whose footprint is not on dry land
// gets one, an area or district's island also covers its wet places. One rule decides where a drop
// may go (`dropSpot`): anywhere on the map, nudged only to keep clear of other things.
import { levelFootprint } from './kit';
import { hash01, type Land, type PlacedItem, type Spot } from './place';
import { seaLevel, vnoise, warpNoise, type Growth } from './sea';

/**
 * A raised island, shaped like the real ones around it: a long, irregular coast with bays, headlands,
 * beaches and some cliffs, a coastal plain at h, and ridged hills rising along its spine. The level
 * plateau things stand on (radius p, at h) stays round; the shape starts past it.
 */
export interface Island {
  x: number;
  z: number;
  /** Radius (m): the coast is at about ISLAND_COAST of it, the shelf ends at it. */
  r: number;
  /** Height (m above the local sea) of the plateau and the coastal plain. */
  h: number;
  /** Radius (m) of the level plateau at the center (default r * ISLAND_PLATEAU). */
  p?: number;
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
/** Plateau radius of an island that doesn't say (fraction of its radius). */
export const ISLAND_PLATEAU = 0.5;
/** How far the coast wanders in and out (bays, headlands), as a fraction of the radius. */
export const ISLAND_WARP = 1.1;
/** Finer coast detail (coves, points), as a fraction of the radius. */
export const ISLAND_WARP_FINE = 0.3;
/** The coast's noise is scaled to the island (a small island gets coves too, not a circle): noise units per radius. */
export const ISLAND_NOISE = 1100;
/** Where the coast is, as a fraction of the radius (the shelf runs from there down to ISLAND_SHELF at r). */
export const ISLAND_COAST = 0.86;
/** Short-to-long axis ratio: islands are longer than wide, like the real ones. */
export const ISLAND_ELONG = 0.62;
/** How far the island's body sits from its plateau along the long axis (fraction of r): the plateau is in the lowland, the hills beside it. */
export const ISLAND_SHIFT = 0.36;
/** Largest island radius (m). */
export const ISLAND_MAX_R = 3200;
/**
 * Smallest island per level (m). An area's island is about the size of the land an area's growth shows
 * on the real island (a main island), never a speck; a place's is a small islet with its own hill.
 */
export const ISLAND_MIN_R = { area: 2700, district: 1400, place: 520 } as const;
/** Below this (m above the sea) a footprint point counts as wet. */
const WET = 1;

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Farthest an island reaches from its center (m): nothing of it lies beyond. */
export const islandReach = (s: Island) => s.r * (1 + (ISLAND_WARP + ISLAND_WARP_FINE) * 0.5 + ISLAND_SHIFT);
/** Radius (m) of an island's level plateau. */
export const islandPlateau = (s: Island) => s.p ?? s.r * ISLAND_PLATEAU;
/** Width (m) over which a plateau blends into the ground around it. */
export const islandBlend = (p: number) => p * 0.35 + 40;
/** Height (m) the hills of an island of radius r rise above its plain: a main-island-sized one gets real mountains. */
/** How high an island's hills rise above its plain: k * r, within min..max (m). */
export const ISLAND_RELIEF = { k: 0.13, min: 14, max: 380 } as const;
export const islandRelief = (r: number) => Math.min(ISLAND_RELIEF.max, Math.max(ISLAND_RELIEF.min, r * ISLAND_RELIEF.k));
/** Highest an island can stand (m above the local sea). */
export const islandPeak = (s: Island) => Math.max(s.h, 0) + islandRelief(s.r) * 1.1 + 2;
/** Heading (radians) of an island's long axis: slow noise in its position, so a drag turns it gently. */
export const islandHeading = (x: number, z: number) => warpNoise(x / 9 + 11, z / 9 - 5) * Math.PI * 4;

interface Prep {
  /** Long axis (unit vector). */
  c: number;
  s: number;
  /** Center of the island's body. */
  bx: number;
  bz: number;
  p: number;
  H: number;
  q: number;
}
const preps = new WeakMap<Island, Prep>();
function prep(s: Island): Prep {
  let k = preps.get(s);
  if (!k) {
    const th = islandHeading(s.x, s.z), c = Math.cos(th), sn = Math.sin(th);
    k = { c, s: sn, bx: s.x + c * s.r * ISLAND_SHIFT, bz: s.z + sn * s.r * ISLAND_SHIFT, p: islandPlateau(s), H: islandRelief(s.r), q: ISLAND_NOISE / s.r };
    preps.set(s, k);
  }
  return k;
}

/** Ridged value noise, 0..1 (1 on the ridge line). */
const ridged = (x: number, z: number) => {
  const n = 1 - Math.abs(2 * vnoise(x, z) - 1);
  return n * n;
};

/**
 * One island's own ground (m above the local sea) at a point, -Infinity outside it; no plateau leveling.
 * The GLSL mirror (drag preview) lives in apps/web/src/world/terrain.ts; keep the two in step.
 */
export function islandShape(s: Island, x: number, z: number): number {
  const dx = x - s.x, dz = z - s.z, d2 = dx * dx + dz * dz, reach = islandReach(s);
  if (d2 >= reach * reach) return -Infinity;
  const k = prep(s), r = s.r, p = k.p, q = k.q;
  const d0 = Math.sqrt(d2);
  // the body: long along its axis, its coast wandering (bays and headlands, then coves and points)
  const ex = x - k.bx, ez = z - k.bz;
  const b = ez * k.c - ex * k.s;
  const along = ex * k.c + ez * k.s, bb = b / ISLAND_ELONG, el = Math.sqrt(along * along + bb * bb);
  // far out (past the plateau, beyond the most the coast can wander): open sea, no noise needed
  if (d0 > p * 1.6 && el - (ISLAND_WARP + ISLAND_WARP_FINE) * 0.5 * r >= r) return -Infinity;
  const de = el + (warpNoise(x * q * 1.6, z * q * 1.6) * ISLAND_WARP + warpNoise(x * q * 3.3 + 4.1, z * q * 3.3 - 2.7) * ISLAND_WARP_FINE) * r;
  // the plateau stays round (things stand on it): near it the distance is the plain one from its center
  const out = smooth((d0 - p * 0.6) / Math.max(p, 1));
  const d = d0 + (de - d0) * out;
  if (d >= r) return -Infinity;
  const C = r * ISLAND_COAST;
  // under water: the shelf drops off the coast quickly (a thin band of shallows, like the real coasts)
  if (d >= C) {
    const t = (d - C) / (r - C);
    return -ISLAND_SHELF * (1 - (1 - t) * (1 - t));
  }
  const u = (C - d) / C; // 0 at the coast, 1 in the middle
  // the coast: mostly a gentle rise (beaches), steep where the noise says so (cliffs)
  const cliff = smooth((vnoise((x * q) / 420 + 17.1, (z * q) / 420 + 3.7) - 0.5) / 0.2);
  // (a cliff is a coastal bluff: the ground behind it settles back to the plain, so plateaus never sit in a pit)
  const plain = (s.h + cliff * 0.08 * k.H * (1 - smooth((u - 0.08) / 0.22))) * smooth(u / (0.16 - 0.13 * cliff));
  // a ridged range along the spine on the body's far side (the plateau stays in the lowland by the coast,
  // the range behind it), low rolling ground elsewhere; valleys and gullies cut both
  const sp = b / (C * ISLAND_ELONG * 0.6);
  const range = smooth((d0 - p * 1.15) / (r * 0.1 + 20)) * smooth((along + r * 0.25) / (r * 0.3)) * Math.exp(-sp * sp) * smooth(u / 0.5);
  const roll = smooth((d0 - p) / (p + r * 0.15)) * smooth(u / 0.3);
  if (range <= 0 && roll <= 0) return plain;
  // spurs and valleys run from the spine down to the sea (radial drainage, like the real volcanic islands),
  // with finer gullies over them: noise sampled on a circle around the body's middle, stretched along each ray
  const er = Math.sqrt(ex * ex + ez * ez) + 1, cr = ex / er, sr = ez / er, rr = er / (r * 0.3);
  const radial = ridged(cr * 2.6 + rr * 1.1 + 5.3, sr * 2.6 + rr * 1.1 + 1.9) * 0.62 + ridged(cr * 6.1 + rr * 2.4 + 2.2, sr * 6.1 + rr * 2.4 + 8.4) * 0.38;
  // ...that fade into plain hills near the middle (no star where the rays meet)
  const iso = ridged((x * q) / 170 + 3.1, (z * q) / 170 + 4.7);
  const wr = smooth((er - r * 0.05) / (r * 0.35));
  const ridge = (iso + (radial - iso) * wr) * 0.8 + ridged((x * q) / 60 + 7.7, (z * q) / 60 + 0.6) * 0.2;
  return plain + k.H * (range * (0.25 + 0.75 * ridge) + roll * 0.14 * ridge);
}

/**
 * Highest island ground at a point (m above the local sea), -Infinity where there is none. Every
 * island's plateau is level at its h, also where it stands on another island's hills (like a terrace).
 */
export function islandsAt(list: readonly Island[], x: number, z: number): number {
  let v = -Infinity;
  for (const s of list) {
    const h = islandShape(s, x, z);
    if (h > v) v = h;
  }
  if (v === -Infinity) return v;
  for (const s of list) {
    const dx = x - s.x, dz = z - s.z, p = islandPlateau(s), bl = islandBlend(p), reach = p + bl, d2 = dx * dx + dz * dz;
    if (d2 >= reach * reach) continue;
    v += (s.h - v) * (1 - smooth((Math.sqrt(d2) - p) / bl));
  }
  return v;
}

/** One island's ground at a point, plateau leveled (-Infinity outside it). */
export const islandAt = (s: Island, x: number, z: number) => islandsAt([s], x, z);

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

/** Island radius (m) that holds, on land, everything within `foot` m of its center (at least the level's smallest). */
export const islandRadiusFor = (foot: number, kind: LandItem['kind'] = 'place') => Math.min(ISLAND_MAX_R, Math.max(ISLAND_MIN_R[kind], foot / 0.35 + 100));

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
 * mapHalf (half the terrain's size, m) keeps an island near the edge of the map on the map: it comes out
 * smaller there, never cut off.
 */
export function deriveIslands(items: readonly LandItem[], rel: (x: number, z: number) => number, mapHalf = Infinity): Island[] {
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
    const own = footOf(it);
    let foot = own;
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
    // its own level plateau holds what stands at its spot; its places get their own plateaus on its land
    const room = (mapHalf - Math.max(Math.abs(it.x), Math.abs(it.z))) / 1.5;
    const r = Math.max(ISLAND_MIN_R.place, Math.min(islandRadiusFor(foot, it.kind), room));
    out.push({ x: it.x, z: it.z, r, h: islandHeight(r), p: own + 35 });
  }
  // a plateau on another island's hills sits at the height of the ground there (like a terrace on a slope)
  return out.map((s, i) => {
    let h = s.h;
    out.forEach((o, j) => {
      if (j !== i) h = Math.max(h, islandShape(o, s.x, s.z));
    });
    return h === s.h ? s : { ...s, h };
  });
}

/** Land as it shows with the islands: height above the local sea. */
export function landWithIslands(rel: (x: number, z: number) => number, islands: readonly Island[]): Land {
  if (!islands.length) return { height: rel };
  return { height: (x, z) => Math.max(rel(x, z), islandsAt(islands, x, z)) };
}

/** How far inside the terrain's edge things may be put (m). */
export const DROP_MARGIN = 2500;

/** Half-size (m) of the square things may be put in, from the terrain's root size. */
export const dropBounds = (root: number) => root / 2 - DROP_MARGIN;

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
