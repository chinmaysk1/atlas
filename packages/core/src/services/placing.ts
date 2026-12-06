// Where new areas and places go on the island (server side). Reads the baked placement grid (land.bin,
// the same heights the web engine and the P1 layout use) and the grown state (every live place row with a
// growth radius lowers the sea around it) plus the raised islands (FREE-PLACEMENT, derived from where
// things are, the same way the web engine derives them). Two entry points:
//   fitSpot   a spot the user clicked or dropped on: anywhere on the map (the land adapts), only nudged
//             to keep clear of other things (the shared `dropSpot` rule);
//   autoSpot  no spot given: the similarity layout (`placeOne`) next to similar and linked things.
// Pure reads; the caller writes in its own transaction. Existing places never move.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { isNull } from 'drizzle-orm';
import { assetJobs, landmarks, links, nodes, places } from '../db/schema';
import {
  bareRel,
  deriveIslands,
  DROP_MARGIN,
  dropBounds,
  dropSpot,
  gridLand,
  landWithIslands,
  levelFootprint,
  placeOne,
  type Growth,
  type Island,
  type Land,
  type LandItem,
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
  /** Half-size (m) of the square things may be put in. */
  half: number;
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
    root: number;
    land: { file: string; x0: number; z0: number; cell: number; nx: number; nz: number };
  };
  const raw = gunzipSync(readFileSync(join(dir, ix.land.file)));
  const i16 = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  const heights = Float32Array.from(i16, (v) => v / 10);
  cached = { land: gridLand({ ...ix.land, heights }), top: ix.peak + 15, half: dropBounds(ix.root ?? 32768) };
  return cached;
}

/** Growth radius (m) of a new area, and of a place whose spot needed new land. */
export const AREA_GROW_R = 2800;
export const PLACE_GROW_R = 1100;
/** Footprint radius of an area for spacing (room for its districts). */
const AREA_R = 1100;

export interface MapState {
  items: PlacedItem[];
  growth: Growth[];
  /** Raised islands under things put in the sea (derived from positions, like the map does). */
  islands: Island[];
  byId: Map<string, PlacedItem>;
}

/** The islands for a set of placed items over the grown terrain. */
export function islandsFor(t: Terrain, items: readonly PlacedItem[], growth: readonly Growth[]): Island[] {
  const land: LandItem[] = items.filter((i) => i.kind !== 'landmark').map((i) => ({ id: i.id, kind: i.kind as LandItem['kind'], parent: i.parent, x: i.x, z: i.z }));
  return deriveIslands(land, bareRel(t.land, growth, t.top), t.half + DROP_MARGIN);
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
  const t = loadTerrain();
  return { items, growth, islands: t ? islandsFor(t, items, growth) : [], byId: new Map(items.map((i) => [i.id, i])) };
}

/** Land as it is now: ground height above the local (grown) sea, with the raised islands. */
export function visibleLand(t: Terrain, growth: readonly Growth[], islands: readonly Island[] = []): Land {
  return landWithIslands(bareRel(t.land, growth, t.top), islands);
}

const MAX_SLOPE = 0.16;

/**
 * A spot the user clicked or dropped on for a new or moved area or place: anywhere on the map (sea,
 * coast, mountain: the land adapts with an island or a terrace), nudged to the nearest spot clear of
 * everything else. Null when it is off the map or nothing near it is free.
 */
export function fitSpot(t: Terrain, map: MapState, kind: 'area' | 'place', want: Spot, radius: number, parentId?: string): Spot | null {
  return dropSpot(t.half, map.items, kind, want, radius, parentId);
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
  const vis = visibleLand(t, map.growth, map.islands);
  const up = placeOne(it, map.items, vis, { maxSlope: MAX_SLOPE });
  if (up) return { x: Math.round(up.x), z: Math.round(up.z), growRadiusM: null };
  const under = placeOne(it, map.items, t.land, { maxSlope: MAX_SLOPE });
  if (under) return { x: Math.round(under.x), z: Math.round(under.z), growRadiusM: PLACE_GROW_R };
  // FREE-PLACEMENT: nothing on land suits (e.g. its area stands on a raised island): next to the parent,
  // clear of everything; its island rises (and the area's island grows to hold it)
  const parent = item.parent ? map.byId.get(item.parent) : undefined;
  if (!parent) return null;
  const s = dropSpot(t.half, map.items, 'place', { x: parent.x + (parent.kind === 'area' ? levelFootprint('area') : parent.radius) + item.radius + 30, z: parent.z }, item.radius, parent.id);
  return s ? { ...s, growRadiusM: null } : null;
}

/** Footprint radius of a new place's (or area's) model: its level's base footprint (kit, custom or placeholder alike). */
export const newPlaceRadius = (kind: 'area' | 'place' = 'place') => levelFootprint(kind);
