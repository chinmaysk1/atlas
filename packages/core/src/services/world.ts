// GET /world: everything the World engine needs in one snapshot (places with positions, landmarks, pins,
// place-level links, counts). Computed in memory from the live rows: a single-user brain is small.
import { and, eq, isNull, sql } from 'drizzle-orm';
import { assetJobs, landmarks, links, nodes, places, suggestions } from '../db/schema';
import type {
  PlaceKind,
  WorldData,
  WorldLandmark,
  WorldLink,
  WorldPin,
  WorldPlace,
  WorldSnippet,
} from '../api/contract';
import { isPlaceKind, snippetOf, type Ctx, type Exec } from './core';

const MAX_TASK_PINS = 8;
const MAX_NOTE_PINS = 4;

export async function getWorld(x: Exec, seq: number): Promise<WorldData> {
  const nodeRows = await x
    .select({
      id: nodes.id,
      parentId: nodes.parentId,
      kind: nodes.kind,
      title: nodes.title,
      status: nodes.status,
      body: sql<string>`left(${nodes.bodyMd}, 200)`,
      slot: nodes.slot,
      updatedAt: nodes.updatedAt,
      createdAt: nodes.createdAt,
      sort: nodes.sort,
      locations: nodes.locations,
      dueAt: nodes.dueAt,
      dueAllDay: nodes.dueAllDay,
    })
    .from(nodes)
    .where(isNull(nodes.deletedAt));
  const byId = new Map(nodeRows.map((n) => [n.id, n]));
  const placeRows = new Map((await x.select().from(places)).map((p) => [p.nodeId, p]));

  /** Nearest place/district/area at or above `id` (live ancestors only). */
  const homeOf = (id: string | null): string | null => {
    for (let cur = id ? byId.get(id) : undefined, guard = 0; cur && guard < 64; cur = cur.parentId ? byId.get(cur.parentId) : undefined, guard++) {
      if (isPlaceKind(cur.kind)) return cur.id;
    }
    return null;
  };
  /** The place chain from `id` up to the area. */
  const chainOf = (id: string): string[] => {
    const out: string[] = [];
    for (let cur = byId.get(id), guard = 0; cur && guard < 64; cur = cur.parentId ? byId.get(cur.parentId) : undefined, guard++) {
      if (isPlaceKind(cur.kind)) out.push(cur.id);
    }
    return out;
  };

  const counts = new Map<string, { notes: number; openTasks: number; doneTasks: number }>();
  const subtree = new Map<string, { notes: number; openTasks: number }>();
  const recent = new Map<string, WorldSnippet[]>();
  const nextDue = new Map<string, { at: string; allDay: boolean; ms: number }>();
  const taskPins = new Map<string, WorldPin[]>();
  const notePins = new Map<string, WorldPin[]>();
  for (const n of nodeRows) {
    if (isPlaceKind(n.kind)) {
      counts.set(n.id, { notes: 0, openTasks: 0, doneTasks: 0 });
      subtree.set(n.id, { notes: 0, openTasks: 0 });
      recent.set(n.id, []);
    }
  }

  const items = nodeRows
    .filter((n) => !isPlaceKind(n.kind) && n.status !== 'archived')
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  let totalNotes = 0;
  let totalOpen = 0;
  for (const it of items) {
    const home = homeOf(it.parentId);
    if (!home) continue;
    const isTask = it.kind === 'task';
    const done = it.status === 'done';
    const c = counts.get(home)!;
    if (!isTask) {
      c.notes++;
      totalNotes++;
    } else if (done) c.doneTasks++;
    else {
      c.openTasks++;
      totalOpen++;
      if (it.dueAt) {
        const ms = it.dueAt.getTime();
        const cur = nextDue.get(home);
        if (!cur || ms < cur.ms) nextDue.set(home, { at: it.dueAt.toISOString(), allDay: it.dueAllDay, ms });
      }
    }
    for (const pid of chainOf(home)) {
      const s = subtree.get(pid)!;
      if (isTask) {
        if (!done) s.openTasks++;
      } else s.notes++;
      const r = recent.get(pid)!;
      if (r.length < 3 && !(isTask && done)) {
        r.push({ id: it.id, title: it.title, snippet: snippetOf(it.body), type: isTask ? 'task' : 'note', placeId: home, updatedAt: it.updatedAt.toISOString() });
      }
    }
    const pin: WorldPin = {
      id: it.id,
      placeId: home,
      slot: it.slot,
      title: it.title,
      snippet: snippetOf(it.body),
      type: isTask ? 'task' : 'note',
      done,
      updatedAt: it.updatedAt.toISOString(),
    };
    if (isTask && !done) {
      const l = taskPins.get(home) ?? taskPins.set(home, []).get(home)!;
      if (l.length < MAX_TASK_PINS) l.push(pin);
    } else if (!isTask) {
      const l = notePins.get(home) ?? notePins.set(home, []).get(home)!;
      if (l.length < MAX_NOTE_PINS) l.push(pin);
    }
  }

  // places waiting for an agent-built model show a placeholder
  const waiting = new Set((await x.select({ nodeId: assetJobs.nodeId, status: assetJobs.status }).from(assetJobs)).filter((j) => j.nodeId && j.status !== 'done').map((j) => j.nodeId!));
  const worldPlaces: WorldPlace[] = [];
  for (const n of nodeRows) {
    if (!isPlaceKind(n.kind)) continue;
    const p = placeRows.get(n.id);
    if (!p) continue;
    worldPlaces.push({
      id: n.id,
      kind: n.kind as PlaceKind,
      name: n.title,
      subtitle: snippetOf(n.body),
      parentId: n.parentId,
      x: p.x,
      z: p.z,
      lat: p.lat,
      lon: p.lon,
      address: p.address,
      scene: p.scene,
      kit: p.kit,
      scale: p.scale,
      growRadiusM: p.growRadiusM,
      footprintM: p.footprintM,
      labelX: p.labelX,
      labelZ: p.labelZ,
      labelY: p.labelY,
      counts: counts.get(n.id)!,
      subtree: subtree.get(n.id)!,
      recent: recent.get(n.id)!,
      nextDue: nextDue.has(n.id) ? { at: nextDue.get(n.id)!.at, allDay: nextDue.get(n.id)!.allDay } : null,
      placeholder: !p.assetId && !p.kit && !p.scene && waiting.has(n.id),
      assetUrl: p.assetId ? `/api/assets/${p.assetId}.glb` : null,
      locations: n.locations ?? [],
    });
  }
  const order = (id: string) => {
    const n = byId.get(id)!;
    return [n.createdAt.getTime(), n.sort] as const;
  };
  worldPlaces.sort((a, b) => order(a.id)[0] - order(b.id)[0] || order(a.id)[1] - order(b.id)[1]);

  const lm = await x.select().from(landmarks);
  const worldLandmarks: WorldLandmark[] = lm
    .filter((l) => byId.has(l.ownerId))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((l) => ({ id: l.id, asset: l.asset, ownerId: l.ownerId, x: l.x, z: l.z, lat: l.lat, lon: l.lon, scale: l.scale, heading: l.heading }));

  const linkRows = await x
    .select()
    .from(links)
    .where(and(isNull(links.deletedAt), eq(links.state, 'approved')))
    .orderBy(links.createdAt);
  const pairs = new Map<string, WorldLink>();
  for (const l of linkRows) {
    if (!byId.has(l.src) || !byId.has(l.dst)) continue;
    const a = homeOf(l.src);
    const b = homeOf(l.dst);
    if (!a || !b || a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    const have = pairs.get(key);
    if (have) have.count++;
    else pairs.set(key, { from: a, to: b, count: 1, linkId: l.id });
  }

  // grown land: every area, plus places whose spot needed new land
  const grown = worldPlaces.filter((p) => p.kind === 'area' || p.growRadiusM).map((p) => p.id);
  const [pending] = await x
    .select({ n: sql<number>`count(*)::int` })
    .from(suggestions)
    .where(eq(suggestions.state, 'pending'));

  const pins = worldPlaces.flatMap((p) => [...(taskPins.get(p.id) ?? []), ...(notePins.get(p.id) ?? [])]);
  return {
    places: worldPlaces,
    landmarks: worldLandmarks,
    pins,
    links: [...pairs.values()],
    grown,
    counts: { places: worldPlaces.length, notes: totalNotes, openTasks: totalOpen, suggestions: Number(pending?.n ?? 0) },
    seq,
    generatedAt: new Date().toISOString(),
  };
}

export function worldService(ctx: Ctx) {
  return { get: () => getWorld(ctx.db, ctx.bus.seq) };
}
