// SUGGESTION TUNING, "Propose": the user tells the tuner what to change in a rules proposal, the runner revises it
// (the tune-revise job), and the answer lands in the proposal's thread. The server only keeps the state; the
// runner does the work (claim_revision -> revise_suggestion, or release_revision / fail_revision).
import { and, asc, count, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { suggestionMessages, suggestions } from '../db/schema';
import { setRulesOp, type Suggestion } from '../api/contract';
import { MAX_MESSAGES_PER_DAY, MAX_MESSAGES_PER_PROPOSAL, REVISION_LEASE_MIN, diffRules, diffSummary, rulesTitle } from '../rules';
import { conflict, forbidden, notFound, parseInput, transact, type Ctx, type Exec, type TxCtx } from './core';
import { activeRules, normalizeRulesOp } from './rules';
import { pending, suggestionOut } from './suggestions';

type Row = typeof suggestions.$inferSelect;
const MIN = 60_000;

const rulesOp = (r: Row) => {
  const op = r.opJson as { op: string };
  return op.op === 'set_rules' ? (op as ReturnType<typeof setRulesOp.parse>) : null;
};

/** The runner can take this proposal's message now (queued and not waiting for a later time, or a claim that went stale). */
const claimable = (now: Date) =>
  and(
    eq(suggestions.state, 'pending'),
    sql`${suggestions.opJson}->>'op' = 'set_rules'`,
    or(
      and(eq(suggestions.revision, 'queued'), or(isNull(suggestions.revisionUntil), lte(suggestions.revisionUntil, now))),
      and(eq(suggestions.revision, 'working'), lte(suggestions.revisionStartedAt, new Date(now.getTime() - REVISION_LEASE_MIN * MIN))),
    ),
  );

async function emitUpdated(t: TxCtx, id: string): Promise<Suggestion> {
  const [r] = await t.tx.select().from(suggestions).where(eq(suggestions.id, id));
  const s = await suggestionOut(t.tx, r!);
  t.events.push({ type: 'suggestion', op: 'updated', suggestion: s });
  return s;
}

async function mine(t: TxCtx, id: string, actor: string, states: string[]): Promise<Row> {
  const row = await pending(t, id);
  if (!rulesOp(row)) throw conflict('not_revisable', 'Only a rules proposal can be revised');
  if (row.createdBy !== actor) throw forbidden('Only the agent that proposed it can revise it');
  if (!states.includes(row.revision)) throw conflict('no_message', 'There is no message waiting for a revision on this proposal');
  return row;
}

export function tuningService(ctx: Ctx) {
  return {
    /** Propose: the user's message under a rules proposal. Queues a revision (the caller then kicks the runner). */
    sendMessage: (id: string, body: string, actor = 'you'): Promise<Suggestion> =>
      transact(ctx, actor, async (t) => {
        const row = await pending(t, id);
        if (!rulesOp(row)) throw conflict('not_revisable', 'Only a rules proposal can be revised');
        if (row.revision === 'queued' || row.revision === 'working') throw conflict('revising', 'The agent is still working on your last message');
        const [mineCount] = await t.tx.select({ n: count() }).from(suggestionMessages).where(and(eq(suggestionMessages.suggestionId, id), eq(suggestionMessages.author, 'you')));
        if (Number(mineCount?.n ?? 0) >= MAX_MESSAGES_PER_PROPOSAL) throw conflict('revision_limit', `${MAX_MESSAGES_PER_PROPOSAL} revisions is the most for one proposal. Approve or dismiss it.`);
        const [today] = await t.tx
          .select({ n: count() })
          .from(suggestionMessages)
          .where(and(eq(suggestionMessages.author, 'you'), gt(suggestionMessages.createdAt, new Date(t.now.getTime() - 24 * 60 * MIN))));
        if (Number(today?.n ?? 0) >= MAX_MESSAGES_PER_DAY) throw conflict('daily_limit', `${MAX_MESSAGES_PER_DAY} messages a day is the most. Try again tomorrow.`);
        await t.tx.insert(suggestionMessages).values({ suggestionId: id, author: 'you', body, createdAt: t.now });
        await t.tx.update(suggestions).set({ revision: 'queued', revisionNote: null, revisionUntil: null, revisionStartedAt: null }).where(eq(suggestions.id, id));
        return emitUpdated(t, id);
      }),

    /** "Could not revise · Try again": queue the same message again. */
    retry: (id: string, actor = 'you'): Promise<Suggestion> =>
      transact(ctx, actor, async (t) => {
        const row = await pending(t, id);
        if (!rulesOp(row)) throw conflict('not_revisable', 'Only a rules proposal can be revised');
        if (row.revision !== 'failed') throw conflict('not_failed', 'There is nothing to retry');
        await t.tx.update(suggestions).set({ revision: 'queued', revisionNote: null, revisionUntil: null, revisionStartedAt: null }).where(eq(suggestions.id, id));
        return emitUpdated(t, id);
      }),

    /** How many revisions wait for the runner, and when the next one becomes ready if all are waiting for later. */
    queue: async (actor: string, now = new Date()) => {
      const [c] = await ctx.db.select({ n: count() }).from(suggestions).where(and(claimable(now), eq(suggestions.createdBy, actor)));
      const [later] = await ctx.db
        .select({ at: sql<Date | null>`min(${suggestions.revisionUntil})`.mapWith(suggestions.revisionUntil) })
        .from(suggestions)
        .where(and(eq(suggestions.state, 'pending'), eq(suggestions.revision, 'queued'), gt(suggestions.revisionUntil, now), eq(suggestions.createdBy, actor)));
      return { queued: Number(c?.n ?? 0), nextAt: later?.at ? later.at.toISOString() : null };
    },

    /** The runner takes the oldest waiting revision (it shows as "working" until it answers, releases or fails it). */
    claim: (actor: string) =>
      transact(ctx, actor, async (t) => {
        const [row] = await t.tx
          .select()
          .from(suggestions)
          .where(and(claimable(t.now), eq(suggestions.createdBy, actor)))
          .orderBy(asc(suggestions.createdAt))
          .limit(1)
          .for('update', { skipLocked: true });
        if (!row) return null;
        await t.tx.update(suggestions).set({ revision: 'working', revisionStartedAt: t.now, revisionNote: null, revisionUntil: null }).where(eq(suggestions.id, row.id));
        const suggestion = await emitUpdated(t, row.id);
        return { suggestion, active: await activeRules(t.tx) };
      }),

    /** The runner could not do it now (Claude usage out): back to the queue, not before `until`. */
    release: (id: string, o: { until?: Date | null; note?: string | null }, actor: string): Promise<Suggestion> =>
      transact(ctx, actor, async (t) => {
        await mine(t, id, actor, ['working', 'queued']);
        await t.tx
          .update(suggestions)
          .set({ revision: 'queued', revisionNote: o.note?.slice(0, 300) ?? null, revisionUntil: o.until ?? null, revisionStartedAt: null })
          .where(eq(suggestions.id, id));
        return emitUpdated(t, id);
      }),

    /** The runner gave up: the row says "Could not revise" with a Try again. */
    fail: (id: string, note: string, actor: string): Promise<Suggestion> =>
      transact(ctx, actor, async (t) => {
        await mine(t, id, actor, ['working', 'queued']);
        await t.tx.update(suggestions).set({ revision: 'failed', revisionNote: note.slice(0, 300), revisionUntil: null, revisionStartedAt: null }).where(eq(suggestions.id, id));
        return emitUpdated(t, id);
      }),

    /**
     * The tuner's answer: replaces the proposal in place (same guardrails as the weekly run; rules added or changed
     * because the user asked become `you-asked` and are locked from the tuner) and posts its reply in the thread.
     */
    revise: async (id: string, rawOp: unknown, reply: string, actor: string): Promise<Suggestion> => {
      const s = await transact(ctx, actor, async (t) => {
        const row = await mine(t, id, actor, ['working', 'queued']);
        const before = rulesOp(row)!;
        const op = await normalizeRulesOp(t.tx, parseInput(setRulesOp, rawOp), 'revise');
        const d = diffSummary(diffRules(before.rules, op.rules));
        const changed = d.added.length + d.edited.length + d.removed.length > 0;
        await t.tx.insert(suggestionMessages).values({ suggestionId: id, author: 'tune', body: reply, diff: changed ? d : null, createdAt: t.now });
        await t.tx
          .update(suggestions)
          .set({ opJson: op, title: rulesTitle(op.version ?? op.baseVersion + 1, op.changes.length, op.baseVersion), revision: 'none', revisionNote: null, revisionUntil: null, revisionStartedAt: null })
          .where(eq(suggestions.id, id));
        return emitUpdated(t, id);
      });
      ctx.notify?.({ title: 'Suggestion rules', body: 'Rules proposal revised', tag: 'atlas-rules', url: '/' });
      return s;
    },

    /** A proposal's thread and the rules a revision builds on (what the runner hands the agent). */
    get: async (id: string, x: Exec = ctx.db) => {
      const [r] = await x.select().from(suggestions).where(eq(suggestions.id, id));
      if (!r) throw notFound('Suggestion not found');
      return { suggestion: await suggestionOut(x, r), active: await activeRules(x) };
    },
  };
}

