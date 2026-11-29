// UI6 #3: moving a whole landmark. When an area or district moves on the map, everything in it moves
// by the same offset: its districts and places, its kit landmarks and their label anchors (its land
// follows, because grown land is drawn around the area's spot). Addresses stay as they are.
import { inArray, eq } from 'drizzle-orm';
import { landmarks, places } from '../db/schema';
import { nodeOut, placeOut, type PlaceRow, type TxCtx } from './core';
import { loadNodes, subtree } from './tree';
import type { UndoStep } from './writes';

/** Node ids of a node and everything under it (live). */
export async function groupIds(t: TxCtx, rootId: string): Promise<Set<string>> {
  return new Set((await subtree(t.tx, rootId, { liveOnly: true })).map((s) => s.id));
}

/**
 * Shifts what sits under `rootId` by (dx, dz) and pushes the undo steps. The root's own x/z is the
 * caller's (moveNodeTx); only its label anchor moves here.
 */
export async function shiftGroup(t: TxCtx, rootId: string, dx: number, dz: number, undo: UndoStep[]): Promise<number> {
  if (!dx && !dz) return 0;
  const ids = [...(await groupIds(t, rootId))];
  const rows = await t.tx.select().from(places).where(inArray(places.nodeId, ids));
  const nodeRows = new Map((await loadNodes(t.tx, ids)).map((n) => [n.id, n]));
  let moved = 0;
  for (const p of rows) {
    const root = p.nodeId === rootId;
    const patch: Partial<PlaceRow> = {};
    if (!root) Object.assign(patch, { x: p.x + dx, z: p.z + dz, lat: null, lon: null });
    if (p.labelX != null && p.labelZ != null) Object.assign(patch, { labelX: p.labelX + dx, labelZ: p.labelZ + dz });
    if (!Object.keys(patch).length) continue;
    // the root's "before" row is already in the recipe (moveNodeTx pushes it first)
    if (!root) undo.push({ t: 'place_state', row: p });
    const [after] = await t.tx.update(places).set(patch).where(eq(places.nodeId, p.nodeId)).returning();
    const n = nodeRows.get(p.nodeId);
    if (!root && after && n) {
      t.events.push({ type: 'place', place: placeOut(after), node: nodeOut(n) });
      moved++;
    }
  }
  const lms = await t.tx.select().from(landmarks).where(inArray(landmarks.ownerId, ids));
  for (const l of lms) {
    undo.push({ t: 'landmark_state', id: l.id, x: l.x, z: l.z, lat: l.lat, lon: l.lon });
    await t.tx.update(landmarks).set({ x: l.x + dx, z: l.z + dz, lat: null, lon: null }).where(eq(landmarks.id, l.id));
  }
  return moved;
}
