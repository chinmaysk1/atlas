// Offline outbox replay. Each op carries a client op id; an op that was applied before returns its
// stored result (status `duplicate`) instead of running again, so a flaky connection can retry freely.
import { eq } from 'drizzle-orm';
import { syncBody, type SyncOp, type SyncOpResult, type SyncResult } from '../api/contract';
import { syncOps } from '../db/schema';
import { AtlasError, parseInput, transact, type Ctx, type TxCtx } from './core';
import { createLinkTx, deleteLinkTx } from './links';
import { createNodeTx, deleteNodeTx, moveNodeTx, restoreNodeTx, updateNodeTx } from './nodes';

async function applyOp(t: TxCtx, op: SyncOp): Promise<NonNullable<SyncOpResult['result']>> {
  switch (op.op) {
    case 'create_node':
      return createNodeTx(t, op.node);
    case 'update_node':
      return updateNodeTx(t, op.id, op.patch);
    case 'move_node':
      return moveNodeTx(t, op.id, op.move);
    case 'delete_node':
      return deleteNodeTx(t, op.id);
    case 'restore_node':
      return restoreNodeTx(t, op.id);
    case 'create_link':
      return createLinkTx(t, op.link);
    case 'delete_link': {
      const r = await deleteLinkTx(t, op.id);
      return { link: r.link, created: false, activityId: r.activityId };
    }
  }
}

const isUniqueViolation = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505';

export function syncService(ctx: Ctx) {
  async function stored(opId: string) {
    const [r] = await ctx.db.select().from(syncOps).where(eq(syncOps.opId, opId));
    return r ? (r.resultJson as SyncOpResult['result']) : undefined;
  }

  return {
    /** Applies ops in order, each in its own transaction. A failed op does not stop the rest. */
    async apply(raw: unknown, actor = 'you'): Promise<SyncResult> {
      const { ops } = parseInput(syncBody, raw);
      const results: SyncOpResult[] = [];
      for (const op of ops) {
        const prior = await stored(op.opId);
        if (prior !== undefined) {
          results.push({ opId: op.opId, status: 'duplicate', result: prior, error: null });
          continue;
        }
        try {
          const result = await transact(ctx, actor, async (t) => {
            const r = await applyOp(t, op as SyncOp);
            await t.tx.insert(syncOps).values({ opId: op.opId, resultJson: r, at: t.now });
            return r;
          });
          results.push({ opId: op.opId, status: 'ok', result, error: null });
        } catch (err) {
          if (isUniqueViolation(err)) {
            // a concurrent replay of the same op won the race
            const prior2 = await stored(op.opId);
            if (prior2 !== undefined) {
              results.push({ opId: op.opId, status: 'duplicate', result: prior2, error: null });
              continue;
            }
          }
          const e = err instanceof AtlasError ? err : new AtlasError('internal', 500, 'Something went wrong');
          if (!(err instanceof AtlasError)) console.error('[atlas] sync op failed', err);
          results.push({ opId: op.opId, status: 'error', result: null, error: { code: e.code, message: e.message } });
        }
      }
      return { results, serverTime: new Date().toISOString() };
    },
  };
}
