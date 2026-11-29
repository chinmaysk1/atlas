// Permanent delete. Only for nodes that are already in the trash; places, districts and areas are never
// purged (their addresses stay reserved forever). Not undoable, so it leaves one activity row and no recipe.
import { inArray, or } from 'drizzle-orm';
import { assetJobs, links, nodes, revisions, sources } from '../db/schema';
import { KIND_NOUN, badRequest, conflict, isPlaceKind, notFound, quote, type TxCtx } from './core';
import { purgeAttachmentsOf } from './attachments';
import { crumbsFor, loadNodes, subtree, whereText } from './tree';
import { recordActivity } from './writes';

export async function purgeNodeTx(t: TxCtx, id: string): Promise<{ purged: string[]; activityId: string; files: string[] }> {
  const [root] = await loadNodes(t.tx, [id]);
  if (!root) throw notFound();
  if (!root.deletedAt) throw conflict('not_deleted', 'Delete it first; only items in the trash can be purged');
  const ids = (await subtree(t.tx, id)).map((s) => s.id);
  const rows = await loadNodes(t.tx, ids);
  if (rows.some((r) => isPlaceKind(r.kind))) throw badRequest('purge_places', 'Areas, districts and places cannot be purged');
  if (rows.some((r) => !r.deletedAt)) throw conflict('not_deleted', 'Something under it is not deleted');
  const crumbs = (await crumbsFor(t.tx, [id])).get(id) ?? [];
  await t.tx.delete(links).where(or(inArray(links.src, ids), inArray(links.dst, ids)));
  await t.tx.delete(sources).where(inArray(sources.nodeId, ids));
  await t.tx.delete(revisions).where(inArray(revisions.nodeId, ids));
  await t.tx.delete(assetJobs).where(inArray(assetJobs.nodeId, ids));
  const files = await purgeAttachmentsOf(t.tx, ids);
  await t.tx.delete(nodes).where(inArray(nodes.id, ids));
  const act = await recordActivity(t, {
    action: 'purge',
    summary: `permanently deleted ${KIND_NOUN[root.kind] ?? 'item'} ${quote(root.title)}${ids.length > 1 ? ` and ${ids.length - 1} under it` : ''}`,
    where: whereText(crumbs),
    undo: null,
  });
  return { purged: ids, activityId: act.id, files };
}
