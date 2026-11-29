// Where new areas and places go on the island (server side). Reads the baked placement grid (land.bin,
// the same heights the web engine and the P1 layout use) and the grown state (every live place row with a
// growth radius lowers the sea around it). Two entry points:
//   fitSpot   a spot the user clicked: checked (land, flat, free) and moved to the nearest good spot;
//   autoSpot  no spot given: the similarity layout (`placeOne`) next to similar and linked things.
// Pure reads; the caller writes in its own transaction. Existing places never move.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { isNull } from 'drizzle-orm';
import { assetJobs, landmarks, links, nodes, places } from '../db/schema';
import {
  gridLand,
  groundUnder,
  hash01,
  levelFootprint,
  placeOne,
  seaLevel,
  type Growth,
  type Land,
  type PlacedItem,
  type PlaceItem,
  type Spot,
} from '../placement';
import type { Exec } from './core';
import { drawnLandmarks } from './known';

export interface Terrain {
  /** Real ground heights (m; at or below 0 is the real sea). */
  land: Land;
  /** Sea level far from every grown area (above the highest peak). */
  top: number;
}

let cached: Terrain | null | undefined;

/** Finds the baked terrain: ATLAS_TERRAIN_DIR, then the built web app, then the repo's public folder. */
function terrainDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const cands = [
    process.env.ATLAS_TERRAIN_DIR,
    process.env.WEB_DIST ? join(process.env.WEB_DIST, 'world/terrain') : undefined,
    resolve(here, '../../../../apps/web/public/world/terrain'),
  ];
  return cands.find((d): d is string => !!d && existsSync(join(d, 'index.json'))) ?? null;
}

/** The placement grid, loaded once. Null when no terrain is baked (then places sit at their parent's spot). */
export function loadTerrain(): Terrain | null {
  if (cached !== undefined) return cached;
  const dir = terrainDir();
  if (!dir) return (cached = null);
  const ix = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')) as {
    peak: number;
    land: { file: string; x0: number; z0: number; cell: number; nx: number; nz: number };
  };
  const raw = gunzipSync(readFileSync(join(dir, ix.land.file)));
  const i16 = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  const heights = Float32Array.from(i16, (v) => v / 10);
  cached = { land: gridLand({ ...ix.land, heights }), top: ix.peak + 15 };
  return cached;
}

/** Growth radius (m) of a new area, and of a place whose spot needed new land. */
export const AREA_GROW_R = 2800;
export const PLACE_GROW_R = 1100;
/** Footprint radius of an area for spacing (room for its districts). */
const AREA_R = 1100;
/** A clicked new area keeps at least this far from other areas' anchors (the island-zoom hit radius is ~0.45 x 3.4 km). */
const AREA_GAP_CLICK = 1500;

export interface MapState {
  items: PlacedItem[];
  growth: Growth[];
  byId: Map<string, PlacedItem>;
}

/** Everything on the map as placement items (areas, districts, places, landmarks) plus the grown land. */
export async function loadMap(x: Exec): Promise<MapState> {
  const rows = await x
    .select({ id: nodes.id, kind: nodes.kind, title: nodes.title, parentId: nodes.parentId, deletedAt: nodes.deletedAt, createdAt: nodes.createdAt })
    .from(nodes)
    .where(isNull(nodes.deletedAt));
  const live = new Map(rows.map((r) => [r.id, r]));
  const prow = (await x.select().from(places)).filter((p) => live.has(p.nodeId));
  const lms = (await x.select().from(landmarks)).filter((l) => live.has(l.ownerId));
  // areas waiting for (or showing) an agent-built model stand it on their spot
  const modelling = new Set((await x.select({ nodeId: assetJobs.nodeId, status: assetJobs.status }).from(assetJobs)).filter((j) => j.nodeId && j.status !== 'done').map((j) => j.nodeId!));
  const linkRows = await x.select({ src: links.src, dst: links.dst, deletedAt: links.deletedAt }).from(links);
  const linksOf = new Map<string, string[]>();
  for (const l of linkRows) {
    if (l.deletedAt) continue;
    linksOf.set(l.src, [...(linksOf.get(l.src) ?? []), l.dst]);
    linksOf.set(l.dst, [...(linksOf.get(l.dst) ?? []), l.src]);
  }
  const lmByOwnerAt = (id: string, px: number, pz: number) => lms.filter((l) => l.ownerId === id && Math.hypot(l.x - px, l.z - pz) < 5);
  prow.sort((a, b) => live.get(a.nodeId)!.createdAt.getTime() - live.get(b.nodeId)!.createdAt.getTime());
  const items: PlacedItem[] = [];
  const growth: Growth[] = [];
  for (const p of prow) {
    const n = live.get(p.nodeId)!;
    const kind = n.kind as 'area' | 'district' | 'place';
    let radius: number;
    // every model is shown at its level's base footprint (the map normalizes it), so spacing uses that
    if (kind === 'area') radius = AREA_R;
    else if (p.footprintM) radius = p.footprintM;
    else if (lmByOwnerAt(n.id, p.x, p.z).length) radius = levelFootprint('area');
    else if (p.scene || p.kit || kind === 'place') radius = levelFootprint(kind);
    else radius = lmByOwnerAt(n.id, p.x, p.z).length ? levelFootprint('area') : 60;
    items.push({ id: n.id, kind, title: n.title, parent: n.parentId ?? undefined, links: linksOf.get(n.id), radius, x: p.x, z: p.z, inside: false });
    // APPROVE-SIZE: an area's own model (kit, scene, custom or its placeholder) is drawn at the area level's
    // footprint on the area's spot; the area item itself only spaces areas, so places keep clear of the model here
    if (kind === 'area' && (p.kit || p.scene || p.assetId || modelling.has(n.id)))
      items.push({ id: `model:${n.id}`, kind: 'landmark', title: n.title, parent: n.id, radius: p.footprintM ?? levelFootprint('area'), x: p.x, z: p.z });
    if (p.growRadiusM) growth.push({ x: p.x, z: p.z, r: p.growRadiusM, p: 1 });
  }
  // a district standing on its area's modelled spot reads as that model: its places start outside it
  for (const d of items) {
    if (d.kind !== 'district' || !d.parent) continue;
    const m = items.find((i) => i.id === `model:${d.parent}`);
    if (m && Math.hypot(m.x - d.x, m.z - d.z) < 5) d.radius = Math.max(d.radius, m.radius);
  }
  // landmarks where the map draws them: an owner's set is drawn scaled about the owner's spot to the area
  // level's base footprint (APPROVE-SIZE: a wide set like the Cal Poly campus + stadium is drawn tight)
  const owners = new Map(items.map((i) => [i.id, i]));
  const byOwner = new Map<string, typeof lms>();
  for (const l of lms) byOwner.set(l.ownerId, [...(byOwner.get(l.ownerId) ?? []), l]);
  for (const [ownerId, set] of byOwner) {
    const o = owners.get(ownerId);
    const drawn = o ? drawnLandmarks({ x: o.x, z: o.z, kind: o.kind as 'area' | 'district' | 'place' }, set) : set.map((l) => ({ id: l.id, x: l.x, z: l.z, radius: levelFootprint('area') }));
    for (const l of drawn) {
      const row = set.find((r) => r.id === l.id)!;
      if (o && Math.hypot(o.x - row.x, o.z - row.z) < 5) continue; // the owner's own model (its item has the area footprint)
      items.push({ id: `lm:${l.id}`, kind: 'landmark', title: row.asset, parent: ownerId, radius: l.radius, x: l.x, z: l.z });
    }
  }
  return { items, growth, byId: new Map(items.map((i) => [i.id, i])) };
}

/** Land as it is now: ground height above the local (grown) sea. */
export function visibleLand(t: Terrain, growth: readonly Growth[]): Land {
  return { height: (x, z) => t.land.height(x, z) - seaLevel(x, z, growth, t.top) };
}

const MAX_SLOPE = 0.16;

function clearOf(s: Spot, r: number, kind: 'area' | 'place', items: PlacedItem[], selfParent?: string): boolean {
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
 * Checks a clicked spot for a new area or place and moves it to the nearest good spot: dry land
 * (areas may also take real land under the sea: they grow it), flat, clear of everything else.
 * Returns null if nothing suitable is near.
 */
/** True if (x, z) is dry land that has grown (UI6: a district dropped where no full-size spot is free). */
export function dryLand(t: Terrain, map: MapState, x: number, z: number): boolean {
  return visibleLand(t, map.growth).height(x, z) >= 3;
}

export function fitSpot(t: Terrain, map: MapState, kind: 'area' | 'place', want: Spot, radius: number, parentId?: string): Spot | null {
  const vis = visibleLand(t, map.growth);
  const land = kind === 'area' ? t.land : vis;
  const probe = kind === 'area' ? 140 : radius;
  const maxR = kind === 'area' ? 1800 : 520;
  const step = kind === 'area' ? 60 : Math.max(10, radius * 0.4);
  for (let r = 0; r <= maxR; r += step) {
    const n = r === 0 ? 1 : Math.max(10, Math.round((2 * Math.PI * r) / step));
    const a0 = hash01(`${want.x}|${want.z}`) * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i / n) * Math.PI * 2;
      const s = { x: want.x + Math.cos(a) * r, z: want.z + Math.sin(a) * r };
      const g = groundUnder(land, s, probe);
      if (!g.ok || g.slope > MAX_SLOPE) continue;
      if (kind === 'place' && vis.height(s.x, s.z) < 3) continue;
      if (!clearOf(s, radius, kind, map.items, parentId)) continue;
      return { x: Math.round(s.x), z: Math.round(s.z) };
    }
  }
  return null;
}

export interface AutoResult extends Spot {
  /** Set when the spot is on real land still under the sea: the place grows it. */
  growRadiusM: number | null;
}

/**
 * The similarity layout for a new item with no spot: next to similar and linked things, on flat
 * land, clear of everything. Seeded by `seed` (the address), so the same adds land on the same spots.
 * A place first looks on land that is up; if none suits, it takes real land under the sea and grows it.
 */
export function autoSpot(t: Terrain, map: MapState, item: Omit<PlaceItem, 'id'>, seed: string): AutoResult | null {
  const it: PlaceItem = { ...item, id: seed };
  if (item.kind === 'area') {
    const s = placeOne(it, map.items, t.land, { areaGap: 2400, maxSlope: 0.18 });
    return s ? { x: Math.round(s.x), z: Math.round(s.z), growRadiusM: AREA_GROW_R } : null;
  }
  const vis = visibleLand(t, map.growth);
  const up = placeOne(it, map.items, vis, { maxSlope: MAX_SLOPE });
  if (up) return { x: Math.round(up.x), z: Math.round(up.z), growRadiusM: null };
  const under = placeOne(it, map.items, t.land, { maxSlope: MAX_SLOPE });
  return under ? { x: Math.round(under.x), z: Math.round(under.z), growRadiusM: PLACE_GROW_R } : null;
}

/** Footprint radius of a new place's (or area's) model: its level's base footprint (kit, custom or placeholder alike). */
export const newPlaceRadius = (kind: 'area' | 'place' = 'place') => levelFootprint(kind);
