// Asset jobs for the agent runner: it lists queued jobs, claims one, builds a model and submits it (or
// reports a failure). Files are written by the caller; this service only records them.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { assetJobs, assets, nodes, places } from '../db/schema';
import { conflict, notFound, placeOut, nodeOut, quote, transact, type Ctx, type Exec } from './core';
import { crumbsFor, whereText } from './tree';
import { recordActivity } from './writes';

export const MAX_ATTEMPTS = 2;
/** How many times the runner may re-queue a failed job on its own (each gives MAX_ATTEMPTS more tries). */
export const MAX_AUTO_RETRIES = 3;
type JobRow = typeof assetJobs.$inferSelect;

export interface AssetJob {
  id: string;
  nodeId: string | null;
  nodeTitle: string | null;
  spec: unknown;
  status: string;
  claimedBy: string | null;
  attempts: number;
  error: string | null;
  updatedAt: string;
}

async function jobOut(x: Exec, r: JobRow): Promise<AssetJob> {
  let nodeTitle: string | null = null;
  if (r.nodeId) nodeTitle = (await x.select({ t: nodes.title }).from(nodes).where(eq(nodes.id, r.nodeId)))[0]?.t ?? null;
  return {
    id: r.id,
    nodeId: r.nodeId,
    nodeTitle,
    spec: r.spec,
    status: r.status,
    claimedBy: r.claimedBy,
    attempts: r.attempts,
    error: r.error,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function assetService(ctx: Ctx) {
  return {
    /** File path of a ready custom model's glb, or null. */
    async glbPath(assetId: string): Promise<string | null> {
      const [a] = await ctx.db.select({ glbPath: assets.glbPath, status: assets.status }).from(assets).where(eq(assets.id, assetId));
      return a && a.status === 'ready' ? a.glbPath : null;
    },

    async listJobs(status?: string): Promise<AssetJob[]> {
      const rows = await ctx.db
        .select()
        .from(assetJobs)
        .where(status ? eq(assetJobs.status, status) : undefined)
        .orderBy(asc(assetJobs.createdAt))
        .limit(50);
      return Promise.all(rows.map((r) => jobOut(ctx.db, r)));
    },

    /** Claims the given job, or the oldest queued one. Returns null if nothing is queued. */
    async claim(actor: string, id?: string): Promise<AssetJob | null> {
      return ctx.db.transaction(async (tx) => {
        const pick = id
          ? await tx.select().from(assetJobs).where(eq(assetJobs.id, id)).for('update')
          : await tx
              .select()
              .from(assetJobs)
              .where(eq(assetJobs.status, 'queued'))
              .orderBy(asc(assetJobs.createdAt))
              .limit(1)
              .for('update', { skipLocked: true });
        const job = pick[0];
        if (!job) {
          if (id) throw notFound('Job not found');
          return null;
        }
        if (job.status !== 'queued') throw conflict('not_queued', `That job is ${job.status}`);
        const [u] = await tx
          .update(assetJobs)
          .set({ status: 'claimed', claimedBy: actor, attempts: sql`${assetJobs.attempts} + 1`, updatedAt: new Date() })
          .where(eq(assetJobs.id, job.id))
          .returning();
        return jobOut(tx, u!);
      });
    },

    /** Marks a claimed job failed. After MAX_ATTEMPTS it stays failed; before that it goes back to the queue. */
    async fail(id: string, error: string, actor: string): Promise<AssetJob> {
      const [job] = await ctx.db.select().from(assetJobs).where(eq(assetJobs.id, id));
      if (!job) throw notFound('Job not found');
      if (job.status !== 'claimed') throw conflict('not_claimed', `That job is ${job.status}`);
      if (job.claimedBy !== actor) throw conflict('not_yours', 'Another token claimed that job');
      const status = job.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
      const [u] = await ctx.db
        .update(assetJobs)
        .set({ status, error: error.slice(0, 500), claimedBy: null, updatedAt: new Date() })
        .where(and(eq(assetJobs.id, id), eq(assetJobs.status, 'claimed')))
        .returning();
      return jobOut(ctx.db, u!);
    },

    /** Gives a claimed job back without counting the attempt (the runner hit a usage limit or restarted). */
    async release(id: string, actor: string): Promise<AssetJob> {
      const [job] = await ctx.db.select().from(assetJobs).where(eq(assetJobs.id, id));
      if (!job) throw notFound('Job not found');
      if (job.status !== 'claimed') throw conflict('not_claimed', `That job is ${job.status}`);
      if (job.claimedBy !== actor) throw conflict('not_yours', 'Another token claimed that job');
      const [u] = await ctx.db
        .update(assetJobs)
        .set({ status: 'queued', claimedBy: null, attempts: sql`greatest(${assetJobs.attempts} - 1, 0)`, updatedAt: new Date() })
        .where(and(eq(assetJobs.id, id), eq(assetJobs.status, 'claimed')))
        .returning();
      return jobOut(ctx.db, u!);
    },

    /**
     * Puts a failed job back in the queue with fresh attempts (its last error stays as feedback for the next
     * try). `auto` retries are counted in spec.retries and capped at MAX_AUTO_RETRIES; a manual one always works.
     */
    async retry(id: string, opts: { auto?: boolean } = {}): Promise<AssetJob> {
      return ctx.db.transaction(async (tx) => {
        const [job] = await tx.select().from(assetJobs).where(eq(assetJobs.id, id)).for('update');
        if (!job) throw notFound('Job not found');
        if (job.status !== 'failed') throw conflict('not_failed', `That job is ${job.status}`);
        const spec = (job.spec ?? {}) as Record<string, unknown>;
        const retries = typeof spec.retries === 'number' ? spec.retries : 0;
        if (opts.auto && retries >= MAX_AUTO_RETRIES)
          throw conflict('retries_used', `That job was already retried ${retries} times`);
        const [u] = await tx
          .update(assetJobs)
          .set({
            status: 'queued',
            attempts: 0,
            claimedBy: null,
            spec: { ...spec, retries: opts.auto ? retries + 1 : 0 },
            updatedAt: new Date(),
          })
          .where(eq(assetJobs.id, id))
          .returning();
        return jobOut(tx, u!);
      });
    },

    /** Records a finished model. `write` stores the files for the new asset id and returns their paths. */
    submit: (
      id: string,
      actor: string,
      write: (assetId: string) => Promise<{ glbPath: string; previewPath: string }>,
    ) =>
      transact(ctx, actor, async (t) => {
        const [job] = await t.tx.select().from(assetJobs).where(eq(assetJobs.id, id)).for('update');
        if (!job) throw notFound('Job not found');
        if (job.status !== 'claimed') throw conflict('not_claimed', `That job is ${job.status}`);
        if (job.claimedBy !== actor) throw conflict('not_yours', 'Another token claimed that job');
        const spec = (job.spec ?? {}) as { name?: string; styleVersion?: string };
        const [node] = job.nodeId ? await t.tx.select().from(nodes).where(eq(nodes.id, job.nodeId)) : [];
        const assetId = randomUUID();
        const paths = await write(assetId);
        await t.tx.insert(assets).values({
          id: assetId,
          kind: 'custom',
          name: node?.title ?? spec.name ?? 'model',
          glbPath: paths.glbPath,
          previewPath: paths.previewPath,
          styleVersion: spec.styleVersion ?? null,
          status: 'ready',
          specJson: job.spec,
          createdBy: actor,
          createdAt: t.now,
        });
        await t.tx.update(assetJobs).set({ status: 'done', error: null, updatedAt: t.now }).where(eq(assetJobs.id, id));
        if (node) {
          const [p] = await t.tx.update(places).set({ assetId }).where(eq(places.nodeId, node.id)).returning();
          if (p) t.events.push({ type: 'place', place: placeOut(p), node: nodeOut(node) });
          const crumbs = (await crumbsFor(t.tx, [node.id])).get(node.id) ?? [];
          await recordActivity(t, {
            action: 'asset',
            target: node,
            summary: `built a model for ${quote(node.title)}`,
            where: whereText(crumbs),
            undo: null,
          });
        }
        return { assetId, jobId: id };
      }),
  };
}

