// One place that applies a suggestion-shaped operation inside an open transaction. Used when a
// suggestion is approved and by `bulk_apply` (so a batch is one transaction: all or nothing).
import { z } from 'zod';
import { directOp, suggestionOp } from '../api/contract';
import { AtlasError, parseInput, transact, type Ctx, type TxCtx } from './core';
import { createLinkTx, deleteLinkTx } from './links';
import { applyRulesOpTx } from './rules';
import { createNodeTx, deleteNodeTx, mergeNodesTx, moveNodeTx, restoreNodeTx, updateNodeTx } from './nodes';

export type Op = z.output<typeof suggestionOp>;

export async function applyOpTx(t: TxCtx, op: Op): Promise<{ activityId: string | null; ids: string[] }> {
  switch (op.op) {
    case 'create_node': {
      const r = await createNodeTx(t, op.node);
      return { activityId: r.activityId, ids: [r.node.id] };
    }
    case 'update_node': {
      const r = await updateNodeTx(t, op.id, op.patch);
      return { activityId: r.activityId, ids: [r.node.id] };
    }
    case 'move_node': {
      const r = await moveNodeTx(t, op.id, op.move);
      return { activityId: r.activityId, ids: [r.node.id] };
    }
    case 'delete_node': {
      const r = await deleteNodeTx(t, op.id);
      return { activityId: r.activityId, ids: r.affected };
    }
    case 'restore_node': {
      const r = await restoreNodeTx(t, op.id);
      return { activityId: r.activityId, ids: r.affected };
    }
    case 'link': {
      const r = await createLinkTx(t, op.link);
      return { activityId: r.activityId, ids: [r.link.id] };
    }
    case 'unlink': {
      const r = await deleteLinkTx(t, op.id);
      return { activityId: r.activityId, ids: [r.link.id] };
    }
    case 'merge': {
      const r = await mergeNodesTx(t, { keep: op.keep, merge: op.merge });
      return { activityId: r.activityId, ids: [r.node.id] };
    }
    case 'set_rules': {
      // only reached by approving a suggestion: bulk_apply does not accept this op
      const r = await applyRulesOpTx(t, op);
      return { activityId: r.activityId, ids: [] };
    }
  }
}

/** A batch never contains a rules change: those only go through the review queue. */
export const bulkInput = z.object({ ops: z.array(directOp).min(1).max(100) });

export function opsService(ctx: Ctx) {
  return {
    /** Applies every op in ONE transaction. Any failure rolls the whole batch back and emits nothing. */
    bulk: (raw: unknown, actor = 'you') =>
      transact(ctx, actor, async (t) => {
        const { ops } = parseInput(bulkInput, raw);
        const results: { op: string; activityId: string | null; ids: string[] }[] = [];
        for (const [i, op] of ops.entries()) {
          try {
            results.push({ op: op.op, ...(await applyOpTx(t, op)) });
          } catch (e) {
            if (e instanceof AtlasError) throw new AtlasError(e.code, e.status, `op ${i + 1} (${op.op}): ${e.message}`, e.fields);
            throw e;
          }
        }
        return { results };
      }),
  };
}
