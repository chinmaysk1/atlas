// The write pipeline's building blocks, used inside a `transact` callback: revision snapshots, the
// activity row (with its undo recipe) and the events that go out after commit.
import { eq } from 'drizzle-orm';
import { activityLog, places, revisions } from '../db/schema';
import type { Activity, NodeKind } from '../api/contract';
import {
  linkOut,
  nodeOut,
  placeOut,
  type Json,
  type LinkRow,
  type NodeRow,
  type PlaceRow,
  type TxCtx,
} from './core';

/** One reversible step. Rows are the full "before" state; `stamp` guards against later edits. */
export type UndoStep =
  | { t: 'node_state'; row: Json<NodeRow> }
  | { t: 'place_state'; row: PlaceRow }
  | { t: 'soft_delete_node'; id: string }
  | { t: 'link_state'; row: Json<LinkRow> }
  | { t: 'soft_delete_link'; id: string }
  | { t: 'landmark_owner'; id: string; ownerId: string }
  | { t: 'landmark_state'; id: string; x: number; z: number; lat: number | null; lon: number | null }
  | { t: 'source_owner'; id: string; nodeId: string }
  /** UI6: an attachment's trash state (deleted: true puts it in the trash, false brings it back). */
  | { t: 'attachment_state'; id: string; deleted: boolean }
  | { t: 'attachment_owner'; id: string; nodeId: string }
  /** SUGGESTION TUNING: rules version `activeAfter` was made active over `restore` (null: there were none). */
  | { t: 'rules_state'; activeAfter: number; restore: number | null };

export interface UndoRecipe {
  /** The `updated_at` every row touched by the action got; undo refuses if a row has changed since. */
  stamp: string;
  steps: UndoStep[];
}

export async function revise(t: TxCtx, row: NodeRow, reason: string): Promise<void> {
  await t.tx.insert(revisions).values({
    nodeId: row.id,
    snapshotJson: nodeOut(row),
    reason,
    actor: t.actor,
    at: t.now,
  });
}

export type ActivityRow = typeof activityLog.$inferSelect;

export function activityOut(r: ActivityRow, undoable: boolean): Activity {
  return {
    id: r.id,
    seq: r.seq,
    actor: r.actor,
    action: r.action,
    targetId: r.targetId,
    targetKind: r.targetKind as NodeKind | null,
    targetTitle: r.targetTitle,
    summary: r.summary,
    where: r.whereText,
    undoable,
    undoneAt: r.undoneAt ? r.undoneAt.toISOString() : null,
    at: r.at.toISOString(),
  };
}

export async function recordActivity(
  t: TxCtx,
  a: {
    action: string;
    target?: Pick<NodeRow, 'id' | 'kind' | 'title'> | null;
    summary: string;
    where?: string | null;
    undo?: UndoStep[] | null;
  },
): Promise<Activity> {
  const [row] = await t.tx
    .insert(activityLog)
    .values({
      actor: t.actor,
      action: a.action,
      targetId: a.target?.id ?? null,
      targetKind: a.target?.kind ?? null,
      targetTitle: a.target?.title ?? null,
      summary: a.summary,
      whereText: a.where ?? null,
      undoJson: a.undo?.length ? ({ stamp: t.now.toISOString(), steps: a.undo } satisfies UndoRecipe) : null,
      at: t.now,
    })
    .returning();
  const out = activityOut(row!, !!a.undo?.length);
  t.events.push({ type: 'activity', activity: out });
  return out;
}

export async function emitNode(
  t: TxCtx,
  op: 'created' | 'updated' | 'moved' | 'deleted' | 'restored' | 'merged' | 'reverted',
  row: NodeRow,
  affected: string[] = [],
): Promise<void> {
  const [p] = await t.tx.select().from(places).where(eq(places.nodeId, row.id));
  t.events.push({
    type: 'node',
    op,
    node: nodeOut(row),
    place: p ? placeOut(p) : null,
    affected: affected.length ? affected : [row.id],
  });
}

export function emitLink(t: TxCtx, op: 'created' | 'deleted' | 'restored', row: LinkRow): void {
  t.events.push({ type: 'link', op, link: linkOut(row) });
}
