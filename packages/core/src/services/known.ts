// APPROVE-SIZE: known landmarks. A few well-known districts get a built-in landmark set (the P1 seed's
// models) instead of waiting for an AI-built one: a district titled "Cal Poly" gets the Cal Poly campus,
// the stadium and the hillside P, laid out around the district's spot as in the seed. Applied when such
// a district is created by any path (click, approval, MCP), and to existing data by the server CLI
// `apply-known-landmarks`. The district's area then shows no AI placeholder (as the seeded Academics
// area never had one): its queued model job is dropped.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { assetJobs, landmarks, nodes, places } from '../db/schema';
import { kitRadius, levelFootprint } from '../placement';
import { nodeOut, placeOut, transact, type Ctx, type Exec, type TxCtx } from './core';
import { HOME_LOCK, moveNodeTx } from './nodes';
import { loadMap, loadTerrain } from './placing';
import { subtree } from './tree';

export interface KnownPiece {
  asset: string;
  /** Offset (m) from the district's spot. */
  dx: number;
  dz: number;
  scale: number;
}

/** District title (normalized) -> its built-in set. Offsets from the seed layout (LAYOUT.calpoly/stadium/p-letter). */
export const KNOWN_DISTRICTS: Record<string, KnownPiece[]> = {
  'cal poly': [
    { asset: 'calpoly-campus', dx: 0, dz: 0, scale: 2.5 },
    { asset: 'stadium-bowl', dx: -568, dz: 320, scale: 2.1 },
    { asset: 'p-letter', dx: -630, dz: -95, scale: 6 },
  ],
};

/** Hillside letters are drawn on the ground (a decal): the map leaves them out of a group's size. */
const DECALS = new Set(['p-letter']);

/** Same normalization as home paths (nodes.normalizeTitle). */
export const knownSetFor = (title: string): KnownPiece[] | null => KNOWN_DISTRICTS[title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()] ?? null;

/** Model job states nobody is building yet (they can simply go). */
const UNSTARTED = ['queued', 'held', 'failed'];

export interface KnownResult {
  districtId: string;
  title: string;
  /** Landmark rows added (0 when the district already had its set). */
  added: string[];
  /** The parent area's unstarted model jobs that were dropped. */
  droppedJobs: number;
  /** The area's model job is being built right now (left alone). */
  areaJobClaimed: boolean;
}

/**
 * Gives a known district its landmark set (once: a district that owns landmarks, or a set whose main
 * model already stands elsewhere on the map, is left alone) and drops its area's placeholder job.
 * Returns null when the district is not a known one.
 */
export async function applyKnownLandmarksTx(t: TxCtx, districtId: string): Promise<KnownResult | null> {
  const [d] = await t.tx.select().from(nodes).where(eq(nodes.id, districtId));
  if (!d || d.kind !== 'district' || d.deletedAt) return null;
  const set = knownSetFor(d.title);
  if (!set) return null;
  const [spot] = await t.tx.select().from(places).where(eq(places.nodeId, districtId));
  if (!spot) return null;
  const res: KnownResult = { districtId, title: d.title, added: [], droppedJobs: 0, areaJobClaimed: false };

  const owned = await t.tx.select({ id: landmarks.id }).from(landmarks).where(eq(landmarks.ownerId, districtId));
  const elsewhere = await liveOwnersOf(t.tx, set[0]!.asset);
  if (!owned.length && !elsewhere.length) {
    for (const p of set) {
      const [row] = await t.tx
        .insert(landmarks)
        .values({ ownerId: districtId, asset: p.asset, x: spot.x + p.dx, z: spot.z + p.dz, lat: null, lon: null, scale: p.scale, createdAt: t.now })
        .returning({ id: landmarks.id });
      res.added.push(row!.id);
    }
  }

  // the area shows the campus, not an AI-built model: drop a model job nobody has started
  const hasSet = owned.length > 0 || res.added.length > 0;
  if (hasSet && d.parentId) {
    const [area] = await t.tx.select().from(places).where(eq(places.nodeId, d.parentId));
    if (area && !area.assetId && !area.kit && !area.scene) {
      const jobs = await t.tx.select({ id: assetJobs.id, status: assetJobs.status }).from(assetJobs).where(eq(assetJobs.nodeId, d.parentId));
      const drop = jobs.filter((j) => UNSTARTED.includes(j.status)).map((j) => j.id);
      if (drop.length) await t.tx.delete(assetJobs).where(inArray(assetJobs.id, drop));
      res.droppedJobs = drop.length;
      res.areaJobClaimed = jobs.some((j) => j.status === 'claimed');
      if (drop.length) {
        const [areaNode] = await t.tx.select().from(nodes).where(eq(nodes.id, d.parentId));
        if (areaNode) t.events.push({ type: 'place', place: placeOut(area), node: nodeOut(areaNode) });
      }
    }
  }
  // open maps refetch the world (new landmark rows, the area's placeholder gone)
  if (res.added.length) t.events.push({ type: 'place', place: placeOut(spot), node: nodeOut(d) });
  return res;
}

async function liveOwnersOf(x: Exec, asset: string): Promise<string[]> {
  const rows = await x
    .select({ ownerId: landmarks.ownerId })
    .from(landmarks)
    .innerJoin(nodes, eq(nodes.id, landmarks.ownerId))
    .where(and(eq(landmarks.asset, asset), isNull(nodes.deletedAt)));
  return rows.map((r) => r.ownerId);
}

/**
 * Where an owner's landmarks stand on the map. The map draws an owner's models as one group scaled
 * about the owner's spot so the group fills its level's base footprint (World.updateSizeTargets), so a
 * set laid out wide (the campus and its stadium ~650 m apart) is drawn much tighter than its rows say.
 * Returns each landmark's drawn spot and radius (m), for placement to keep clear of.
 */
export function drawnLandmarks(
  owner: { x: number; z: number; kind: 'area' | 'district' | 'place' },
  lms: { id: string; asset: string; x: number; z: number; scale: number | null }[],
): { id: string; x: number; z: number; radius: number }[] {
  const sized = lms.map((l) => ({ ...l, rad: kitRadius(l.asset, l.scale) }));
  const body = sized.filter((l) => !DECALS.has(l.asset));
  let n = 1;
  if (body.length) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const l of body) {
      x0 = Math.min(x0, l.x - l.rad);
      x1 = Math.max(x1, l.x + l.rad);
      z0 = Math.min(z0, l.z - l.rad);
      z1 = Math.max(z1, l.z + l.rad);
    }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const R = Math.max(...body.map((l) => Math.hypot(l.x - cx, l.z - cz) + l.rad));
    // owners with landmarks are drawn at the area level's base footprint (World.baseOf)
    if (R > 1) n = levelFootprint('area') / R;
  }
  return sized.map((l) => ({ id: l.id, x: owner.x + (l.x - owner.x) * n, z: owner.z + (l.z - owner.z) * n, radius: Math.max(10, l.rad * n) }));
}

/* ------------------------------------------------------------------ existing data (cli apply-known-landmarks) */

export interface NudgedPlace {
  id: string;
  title: string;
  from: { x: number; z: number };
  to: { x: number; z: number } | null;
}

export interface KnownPlan {
  districts: (KnownResult & { nudged: NudgedPlace[] })[];
}

class DryRun extends Error {
  constructor(readonly plan: KnownPlan) {
    super('dry run');
  }
}

/**
 * Places in a district that stand on its landmarks (as the map draws them) move to the nearest open,
 * flat spot (a normal map move: activity with undo, live events). The rule is clearOf's: a place keeps
 * its radius + 10 m from its own district's footprint and + 20 m from a landmark.
 */
export async function nudgePlacesOffLandmarksTx(t: TxCtx, districtId: string): Promise<NudgedPlace[]> {
  const terrain = loadTerrain();
  const map = await loadMap(t.tx);
  const district = map.byId.get(districtId);
  if (!district) return [];
  const obstacles = [district, ...map.items.filter((i) => i.kind === 'landmark' && i.parent === districtId)];
  const inside = new Set((await subtree(t.tx, districtId, { liveOnly: true })).map((s) => s.id));
  const out: NudgedPlace[] = [];
  for (const p of map.items) {
    if (p.kind !== 'place' || !inside.has(p.id)) continue;
    const hit = obstacles.some((o) => Math.hypot(p.x - o.x, p.z - o.z) < o.radius + p.radius + (o === district ? 10 : 20));
    if (!hit) continue;
    const [row] = await t.tx.select({ title: nodes.title, parentId: nodes.parentId }).from(nodes).where(eq(nodes.id, p.id));
    let to: { x: number; z: number } | null = null;
    if (terrain && row) {
      try {
        const r = await moveNodeTx(t, p.id, { parentId: row.parentId, x: p.x, z: p.z, fit: true });
        if (r.place) to = { x: r.place.x, z: r.place.z };
      } catch {
        to = null; // no free spot near: it stays (reported)
      }
    }
    out.push({ id: p.id, title: row?.title ?? p.title, from: { x: p.x, z: p.z }, to });
  }
  return out;
}

/** Applies the known landmark sets to every live known district (cli). `dryRun` rolls everything back. */
export async function applyKnownLandmarks(ctx: Ctx, opts: { dryRun: boolean; actor?: string }): Promise<KnownPlan> {
  try {
    return await transact(ctx, opts.actor ?? 'atlas', async (t) => {
      await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${HOME_LOCK})`);
      const ds = await t.tx.select({ id: nodes.id, title: nodes.title }).from(nodes).where(and(eq(nodes.kind, 'district'), isNull(nodes.deletedAt))).orderBy(nodes.createdAt, nodes.id);
      const plan: KnownPlan = { districts: [] };
      for (const d of ds) {
        if (!knownSetFor(d.title)) continue;
        const r = await applyKnownLandmarksTx(t, d.id);
        if (!r) continue;
        plan.districts.push({ ...r, nudged: await nudgePlacesOffLandmarksTx(t, d.id) });
      }
      if (opts.dryRun) throw new DryRun(plan);
      return plan;
    });
  } catch (e) {
    if (e instanceof DryRun) return e.plan;
    throw e;
  }
}
