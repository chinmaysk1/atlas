// Containment-tree helpers: ancestors, breadcrumbs, subtrees, link-end refs.
import { inArray, sql } from 'drizzle-orm';
import { nodes } from '../db/schema';
import type { Crumb, NodeKind, NodeRef } from '../api/contract';
import { idList, isPlaceKind, type Exec, type NodeRow } from './core';

export async function loadNodes(x: Exec, ids: string[]): Promise<NodeRow[]> {
  if (!ids.length) return [];
  return x.select().from(nodes).where(inArray(nodes.id, ids));
}

/** Ancestors of each id, outermost first, not including the node itself (deleted ancestors included). */
export async function crumbsFor(x: Exec, ids: string[]): Promise<Map<string, Crumb[]>> {
  const out = new Map<string, Crumb[]>();
  if (!ids.length) return out;
  const rows = await x.execute<{ origin: string; id: string; title: string; kind: string; depth: number }>(sql`
    WITH RECURSIVE up AS (
      SELECT id AS origin, id, parent_id, title, kind, 0 AS depth FROM nodes WHERE id IN ${idList(ids)}
      UNION ALL
      SELECT up.origin, p.id, p.parent_id, p.title, p.kind, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id
    )
    SELECT origin, id, title, kind, depth FROM up WHERE depth > 0 ORDER BY origin, depth DESC`);
  for (const id of ids) out.set(id, []);
  for (const r of rows) out.get(r.origin)!.push({ id: r.id, title: r.title, kind: r.kind as NodeKind });
  return out;
}

export const whereText = (crumbs: Crumb[]): string | null => (crumbs.length ? crumbs.map((c) => c.title).join(' › ') : null);

/** Nearest place/district/area at or above a node (the node itself if it is one). */
export function placeIdOf(row: Pick<NodeRow, 'id' | 'kind'>, crumbs: Crumb[]): string | null {
  if (isPlaceKind(row.kind)) return row.id;
  for (let i = crumbs.length - 1; i >= 0; i--) if (isPlaceKind(crumbs[i]!.kind)) return crumbs[i]!.id;
  return null;
}

export async function refsFor(x: Exec, ids: string[]): Promise<Record<string, NodeRef>> {
  const uniq = [...new Set(ids)];
  const [rows, crumbs] = await Promise.all([loadNodes(x, uniq), crumbsFor(x, uniq)]);
  const out: Record<string, NodeRef> = {};
  for (const r of rows) {
    const bc = crumbs.get(r.id) ?? [];
    out[r.id] = {
      id: r.id,
      kind: r.kind as NodeKind,
      title: r.title,
      status: r.status as NodeRef['status'],
      parentId: r.parentId,
      deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
      placeId: placeIdOf(r, bc),
      breadcrumb: bc,
    };
  }
  return out;
}

/**
 * The node and everything under it (flat, with depth 0 for the root). `liveOnly` skips soft-deleted
 * nodes (and what is under them); `deletedAt` keeps only nodes deleted at exactly that instant
 * (the batch a cascade delete wrote).
 */
export async function subtree(
  x: Exec,
  rootId: string,
  opts: { liveOnly?: boolean; deletedAt?: Date; maxDepth?: number } = {},
): Promise<{ id: string; depth: number }[]> {
  const maxDepth = opts.maxDepth ?? 50;
  const cond = opts.liveOnly
    ? sql`AND n.deleted_at IS NULL`
    : opts.deletedAt
      ? sql`AND n.deleted_at = ${opts.deletedAt.toISOString()}::timestamptz`
      : sql``;
  const rows = await x.execute<{ id: string; depth: number }>(sql`
    WITH RECURSIVE sub AS (
      SELECT id, 0 AS depth FROM nodes WHERE id = ${rootId}
      UNION ALL
      SELECT n.id, sub.depth + 1 FROM nodes n JOIN sub ON n.parent_id = sub.id
      WHERE sub.depth < ${maxDepth} ${cond}
    )
    SELECT id, depth FROM sub ORDER BY depth`);
  return rows.map((r) => ({ id: r.id, depth: Number(r.depth) }));
}

/** True if `maybeDescendant` is `ancestor` or sits anywhere under it. */
export async function isWithin(x: Exec, ancestor: string, maybeDescendant: string): Promise<boolean> {
  const rows = await x.execute<{ ok: number }>(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id FROM nodes WHERE id = ${maybeDescendant}
      UNION ALL
      SELECT p.id, p.parent_id FROM nodes p JOIN up ON p.id = up.parent_id
    )
    SELECT 1 AS ok FROM up WHERE id = ${ancestor} LIMIT 1`);
  return rows.length > 0;
}
