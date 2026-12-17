// SUGGESTION TUNING: the learned rules (one list, one version history), the guardrails on a proposal, the
// numbers the weekly tuner reads, and the two code filters' log. A rules proposal lives in the review queue
// like any suggestion (op = set_rules); approving it makes the next version active, dismissing it keeps it as
// evidence so the same change is not proposed again.
import { and, count, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { suggestionDrops, suggestionRules, suggestions } from '../db/schema';
import {
  type RuleChange,
  type RulesResult,
  type RulesState,
  type RulesVersion,
  type SetRulesOp,
  type SuggestionRule,
} from '../api/contract';
import {
  MAX_MESSAGES_PER_PROPOSAL,
  MAX_RULES,
  MAX_RULES_BYTES,
  MAX_RULE_TEXT,
  MIN_DECISIONS,
  assignIds,
  checkProposal,
  diffRules,
  jobOf,
  normText,
  rulesBytes,
  rulesForJob,
  type RuleJob,
} from '../rules';
import { AtlasError, badRequest, conflict, notFound, transact, type Ctx, type Exec, type TxCtx } from './core';
import { recordActivity, type UndoStep } from './writes';

type RulesRow = typeof suggestionRules.$inferSelect;
const VERSION_LOCK = 7_266_008;

const asRules = (j: unknown): SuggestionRule[] => (Array.isArray(j) ? (j as SuggestionRule[]) : []);
const asChanges = (j: unknown): RuleChange[] => (Array.isArray(j) ? (j as RuleChange[]) : []);

export async function activeRulesRow(x: Exec): Promise<RulesRow | null> {
  const [r] = await x.select().from(suggestionRules).where(eq(suggestionRules.state, 'active')).limit(1);
  return r ?? null;
}

/** The active version (0 and no rules until the first approval) and its rules. */
export async function activeRules(x: Exec): Promise<{ version: number; rules: SuggestionRule[] }> {
  const r = await activeRulesRow(x);
  return { version: r?.version ?? 0, rules: r ? asRules(r.rulesJson) : [] };
}

async function nextVersion(x: Exec): Promise<number> {
  const [r] = await x.select({ v: sql<number>`coalesce(max(${suggestionRules.version}), 0)::int` }).from(suggestionRules);
  return (r?.v ?? 0) + 1;
}

/** Every rule id any version ever used (a new rule never reuses one). */
async function usedRuleIds(x: Exec): Promise<Set<string>> {
  const rows = await x.select({ rules: suggestionRules.rulesJson }).from(suggestionRules);
  return new Set(rows.flatMap((r) => asRules(r.rules).map((x) => x.id)));
}

function versionOut(r: RulesRow): RulesVersion {
  return {
    version: r.version,
    state: r.state as RulesVersion['state'],
    createdBy: r.createdBy as RulesVersion['createdBy'],
    createdAt: r.createdAt.toISOString(),
    summary: r.summary,
    ruleCount: asRules(r.rulesJson).length,
    changes: asChanges(r.changesJson),
  };
}

export async function pendingRulesRow(x: Exec) {
  const [r] = await x
    .select()
    .from(suggestions)
    .where(and(eq(suggestions.state, 'pending'), sql`${suggestions.opJson}->>'op' = 'set_rules'`))
    .limit(1);
  return r ?? null;
}

export async function getRulesState(x: Exec): Promise<RulesState> {
  const act = await activeRules(x);
  const rows = await x.select().from(suggestionRules).orderBy(desc(suggestionRules.version));
  const pending = await pendingRulesRow(x);
  return {
    version: act.version,
    rules: act.rules,
    versions: rows.map(versionOut),
    pendingSuggestionId: pending?.id ?? null,
    bytes: rulesBytes(act.rules),
    limits: { maxRules: MAX_RULES, maxText: MAX_RULE_TEXT, maxBytes: MAX_RULES_BYTES, maxMessages: MAX_MESSAGES_PER_PROPOSAL },
  };
}

/* ------------------------------------------------------------------ writing a version */

/** Makes `rules` the active version (the old one is retired), with its Activity row and undo. */
async function activateTx(
  t: TxCtx,
  v: { rules: SuggestionRule[]; changes: RuleChange[]; stats?: Record<string, unknown>; createdBy: 'seed' | 'tune' | 'you'; summary: string; baseVersion: number; activity: string },
): Promise<RulesResult> {
  await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${VERSION_LOCK})`);
  const cur = await activeRulesRow(t.tx);
  if ((cur?.version ?? 0) !== v.baseVersion) throw conflict('stale_rules', 'The rules changed since this was written. Ask for a new proposal (Propose) or dismiss this one.');
  if (cur) await t.tx.update(suggestionRules).set({ state: 'retired' }).where(eq(suggestionRules.id, cur.id));
  const version = await nextVersion(t.tx);
  await t.tx.insert(suggestionRules).values({
    version,
    rulesJson: v.rules,
    changesJson: v.changes,
    statsJson: v.stats ?? {},
    summary: v.summary,
    createdBy: v.createdBy,
    state: 'active',
    baseVersion: v.baseVersion,
    createdAt: t.now,
  });
  const undo: UndoStep[] = [{ t: 'rules_state', activeAfter: version, restore: cur?.version ?? null }];
  const act = await recordActivity(t, { action: 'rules', summary: v.activity.replace('{v}', `v${version}`), where: 'Settings › Suggestion rules', undo });
  t.events.push({ type: 'rules', version });
  return { version, activityId: act.id };
}

/** Undo of a rules change: the version it made is retired and the one before it is active again (refused if the rules changed since). */
export async function undoRulesStateTx(t: TxCtx, step: Extract<UndoStep, { t: 'rules_state' }>): Promise<void> {
  await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${VERSION_LOCK})`);
  const cur = await activeRulesRow(t.tx);
  if ((cur?.version ?? 0) !== step.activeAfter) throw conflict('undo_conflict', 'The suggestion rules changed since, so this cannot be undone safely');
  if (cur) await t.tx.update(suggestionRules).set({ state: 'retired' }).where(eq(suggestionRules.id, cur.id));
  if (step.restore !== null) await t.tx.update(suggestionRules).set({ state: 'active' }).where(eq(suggestionRules.version, step.restore));
  t.events.push({ type: 'rules', version: step.restore ?? 0 });
}

/** Approving a rules proposal. */
export async function applyRulesOpTx(t: TxCtx, op: SetRulesOp): Promise<{ activityId: string | null }> {
  const first = op.baseVersion === 0;
  const r = await activateTx(t, {
    rules: op.rules,
    changes: op.changes,
    stats: op.stats,
    createdBy: first ? 'seed' : 'tune',
    summary: first ? `First ${op.rules.length} rules` : `${op.changes.length} ${op.changes.length === 1 ? 'change' : 'changes'}`,
    baseVersion: op.baseVersion,
    activity: `updated the suggestion rules ({v})`,
  });
  return { activityId: r.activityId };
}

/** Dismissing a rules proposal keeps it as evidence (its changes are not proposed again without new decisions). */
export async function dismissRulesTx(t: TxCtx, op: SetRulesOp): Promise<void> {
  await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${VERSION_LOCK})`);
  await t.tx.insert(suggestionRules).values({
    version: await nextVersion(t.tx),
    rulesJson: op.rules,
    changesJson: op.changes,
    statsJson: op.stats ?? {},
    summary: 'Dismissed',
    createdBy: op.baseVersion === 0 ? 'seed' : 'tune',
    state: 'dismissed',
    baseVersion: op.baseVersion,
    createdAt: t.now,
  });
}

/* ------------------------------------------------------------------ guardrails on a proposal */

/**
 * Checks a rules proposal and returns it cleaned: new rule ids assigned, origins set by the server (an unchanged
 * rule keeps its own; a rule added or changed because the user asked becomes `you-asked`), the evidence counted
 * from the database, and the version number filled in. Throws 400 `guardrail` with what is wrong, 409 `stale_rules`
 * when it was written against an older version.
 */
export async function normalizeRulesOp(x: Exec, raw: SetRulesOp, mode: 'propose' | 'revise'): Promise<SetRulesOp> {
  const act = await activeRules(x);
  if (raw.baseVersion !== act.version) throw conflict('stale_rules', `This builds on rules v${raw.baseVersion}, but v${act.version} is active now. Read the rules again and redo it.`);
  const first = act.version === 0;
  // the first rules (none active yet) may reuse the ids of an undone first version
  const used = first ? new Set<string>() : await usedRuleIds(x);
  const { rules: withIds, renamed } = assignIds(act.rules, raw.rules, used);
  const baseById = new Map(act.rules.map((r) => [r.id, r]));
  const changeSource = new Map(raw.changes.map((c) => [renamed.get(c.ruleId) ?? c.ruleId, c.source]));
  const changes = raw.changes.map((c) => ({ ...c, ruleId: renamed.get(c.ruleId) ?? c.ruleId }));
  const rules: SuggestionRule[] = withIds.map((r) => {
    const b = baseById.get(r.id);
    if (b && diffRules([b], [r]).edited.length === 0) return b; // untouched: its own text and origin
    const fromUser = mode === 'revise' && changeSource.get(r.id) === 'message';
    return { ...r, applies: [...new Set(r.applies)], origin: fromUser ? 'you-asked' : first ? 'seed' : 'tune' };
  });
  const ids = [...new Set(changes.flatMap((c) => c.evidence))];
  const found = ids.length
    ? await x
        .select({ id: suggestions.id, state: suggestions.state, resolvedAt: suggestions.resolvedAt })
        .from(suggestions)
        .where(and(inArray(suggestions.id, ids), inArray(suggestions.state, ['approved', 'dismissed']), sql`${suggestions.opJson}->>'op' <> 'set_rules'`))
    : [];
  const decisions = new Map(found.map((d) => [d.id, { state: d.state as 'approved' | 'dismissed', resolvedAt: d.resolvedAt?.getTime() ?? 0 }]));
  const dismissedRows = await x.select().from(suggestionRules).where(eq(suggestionRules.state, 'dismissed'));
  const dismissed = dismissedRows.map((r) => ({ at: r.createdAt.getTime(), changes: asChanges(r.changesJson), rules: asRules(r.rulesJson) }));
  const bad = checkProposal(rules, changes, { base: act.rules, revision: mode === 'revise', usedIds: used, decisions, dismissed, first });
  if (bad.length) throw new AtlasError('guardrail', 400, bad.slice(0, 4).join('. '));
  const counted = changes.map((c) => {
    const cited = c.evidence.filter((id) => decisions.has(id));
    return {
      ...c,
      evidence: [...new Set(cited)],
      counts: { approved: cited.filter((id) => decisions.get(id)!.state === 'approved').length, dismissed: cited.filter((id) => decisions.get(id)!.state === 'dismissed').length },
    };
  });
  const stats = raw.stats && rulesBytes(raw.stats) <= 4096 ? raw.stats : undefined;
  return { op: 'set_rules', baseVersion: act.version, version: await nextVersion(x), rules, changes: counted, ...(stats ? { stats } : {}) };
}

/* ------------------------------------------------------------------ reading for the weekly tuner */

const trim = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export interface Decision {
  id: string;
  state: 'approved' | 'dismissed';
  job: 'canvas' | 'chats' | 'links' | 'other';
  op: string;
  kind: string | null;
  title: string;
  reason: string;
  by: string;
  at: string;
  /** Resolved after the last rules version. */
  isNew: boolean;
}

type Tally = { approved: number; dismissed: number };
const bump = (m: Record<string, Tally>, key: string, state: 'approved' | 'dismissed') => {
  (m[key] ??= { approved: 0, dismissed: 0 })[state]++;
};

/** What the weekly tuner reads: the rules now, the decisions (newest 200) with rates by source, and earlier dismissed proposals. All built here, not by the model. */
export async function tuningInputs(x: Exec) {
  const act = await activeRules(x);
  const rows = await x.select().from(suggestionRules).orderBy(desc(suggestionRules.createdAt)).limit(1);
  const sinceAt = rows[0]?.createdAt ?? null;
  const resolved = await x
    .select()
    .from(suggestions)
    .where(and(inArray(suggestions.state, ['approved', 'dismissed']), sql`${suggestions.opJson}->>'op' <> 'set_rules'`))
    .orderBy(desc(suggestions.resolvedAt), desc(suggestions.id))
    .limit(200);
  const decisions: Decision[] = resolved.map((s) => {
    const op = s.opJson as { op: string; node?: { kind?: string } };
    return {
      id: s.id,
      state: s.state as 'approved' | 'dismissed',
      job: jobOf({ op: op as never, sourceRef: s.sourceRef, fromImport: !!s.importExcerptId }),
      op: op.op,
      kind: op.node?.kind ?? null,
      title: trim(s.title, 120),
      reason: trim(s.reason, 160),
      by: s.createdBy,
      at: (s.resolvedAt ?? s.createdAt).toISOString(),
      isNew: !!s.resolvedAt && (!sinceAt || s.resolvedAt.getTime() > sinceAt.getTime()),
    };
  });
  const stats = { all: { approved: 0, dismissed: 0 } as Tally, byJob: {} as Record<string, Tally>, byOp: {} as Record<string, Tally>, byKind: {} as Record<string, Tally> };
  for (const d of decisions) {
    stats.all[d.state]++;
    bump(stats.byJob, d.job, d.state);
    bump(stats.byOp, d.op, d.state);
    if (d.kind) bump(stats.byKind, d.kind, d.state);
  }
  const dismissedRows = await x.select().from(suggestionRules).where(eq(suggestionRules.state, 'dismissed')).orderBy(desc(suggestionRules.version));
  const pending = await pendingRulesRow(x);
  return {
    activeVersion: act.version,
    rules: act.rules,
    sinceAt: sinceAt?.toISOString() ?? null,
    newDecisions: decisions.filter((d) => d.isNew).length,
    minDecisions: MIN_DECISIONS,
    stats,
    decisions,
    dismissedProposals: dismissedRows.map((r) => ({
      version: r.version,
      at: r.createdAt.toISOString(),
      changes: asChanges(r.changesJson).map((c) => ({ ruleId: c.ruleId, kind: c.kind, why: c.why, text: asRules(r.rulesJson).find((x) => x.id === c.ruleId)?.text ?? null })),
    })),
    pending: pending ? { id: pending.id, createdBy: pending.createdBy, revision: pending.revision } : null,
  };
}

/** What the code filters refused since `since`, for the runner's log. */
export async function dropCounts(x: Exec, since: Date) {
  const rows = await x
    .select({ reason: suggestionDrops.reason, n: count() })
    .from(suggestionDrops)
    .where(gt(suggestionDrops.createdAt, since))
    .groupBy(suggestionDrops.reason);
  const by = { dismissed_before: 0, stale: 0 } as Record<string, number>;
  for (const r of rows) by[r.reason] = Number(r.n);
  return { dismissedBefore: by.dismissed_before!, stale: by.stale!, total: (by.dismissed_before ?? 0) + (by.stale ?? 0) };
}

/* ------------------------------------------------------------------ the service */

export function rulesService(ctx: Ctx) {
  return {
    state: () => getRulesState(ctx.db),
    active: () => activeRules(ctx.db),
    /** The rules a job reads (its own and the ones for every job). */
    forJob: async (job: RuleJob) => {
      const a = await activeRules(ctx.db);
      return { version: a.version, rules: rulesForJob(a.rules, job) };
    },
    tuningInputs: () => tuningInputs(ctx.db),
    /** Title, state and reason of the given resolved suggestions (a proposal's cited evidence). */
    decisionsByIds: async (ids: string[]) => {
      if (!ids.length) return [];
      const rows = await ctx.db.select().from(suggestions).where(and(inArray(suggestions.id, ids.slice(0, 60)), inArray(suggestions.state, ['approved', 'dismissed'])));
      return rows.map((r) => ({ id: r.id, state: r.state, title: trim(r.title, 120), reason: trim(r.reason, 160), at: (r.resolvedAt ?? r.createdAt).toISOString() }));
    },
    dropCounts: (since: Date) => dropCounts(ctx.db, since),
    /** Edit the rules by hand: a new version. Rules you write or change are locked from the tuner. */
    put: (raw: { baseVersion: number; rules: { id?: string; text: string; applies: SuggestionRule['applies'] }[] }, actor = 'you'): Promise<RulesResult> =>
      transact(ctx, actor, async (t) => {
        const cur = await activeRules(t.tx);
        const base = new Map(cur.rules.map((r) => [r.id, r]));
        const used = await usedRuleIds(t.tx);
        const seen = new Set<string>();
        const next: SuggestionRule[] = [];
        for (const e of raw.rules) {
          const text = e.text.trim();
          const applies = [...new Set(e.applies)];
          if (e.id && seen.has(e.id)) throw badRequest('invalid', 'Two rules have the same id');
          if (e.id) seen.add(e.id);
          const b = e.id ? base.get(e.id) : undefined;
          if (e.id && !b) throw badRequest('invalid', `Unknown rule ${e.id}`);
          next.push(b && normText(b.text) === normText(text) && diffRules([b], [{ ...b, applies }]).edited.length === 0 ? b : { id: e.id ?? `new-${next.length + 1}`, text, applies, origin: 'you' });
        }
        const { rules } = assignIds(cur.rules, next, used);
        if (rules.length > MAX_RULES) throw badRequest('invalid', `At most ${MAX_RULES} rules`);
        if (rulesBytes(rules) > MAX_RULES_BYTES) throw badRequest('invalid', `The rules are over ${MAX_RULES_BYTES / 1024} KB`);
        const d = diffRules(cur.rules, rules);
        if (!d.added.length && !d.edited.length && !d.removed.length) throw conflict('no_change', 'Nothing changed');
        const changes: RuleChange[] = [
          ...d.added.map((r) => ({ ruleId: r.id, kind: 'add' as const, why: 'You added it', evidence: [], source: 'decisions' as const })),
          ...d.edited.map((e) => ({ ruleId: e.after.id, kind: 'edit' as const, why: 'You edited it', evidence: [], source: 'decisions' as const })),
          ...d.removed.map((r) => ({ ruleId: r.id, kind: 'remove' as const, why: 'You removed it', evidence: [], source: 'decisions' as const })),
        ];
        return activateTx(t, { rules, changes, createdBy: 'you', summary: 'Edited by you', baseVersion: raw.baseVersion, activity: 'edited the suggestion rules ({v})' });
      }),
    /** Makes an older version's rules the next version (the history stays linear). */
    revert: (version: number, actor = 'you'): Promise<RulesResult> =>
      transact(ctx, actor, async (t) => {
        const [target] = await t.tx.select().from(suggestionRules).where(eq(suggestionRules.version, version));
        if (!target || target.state === 'dismissed') throw notFound('That version does not exist');
        const cur = await activeRules(t.tx);
        if (cur.version === version) throw conflict('already_active', 'That version is already active');
        const changes: RuleChange[] = (() => {
          const d = diffRules(cur.rules, asRules(target.rulesJson));
          return [
            ...d.added.map((r) => ({ ruleId: r.id, kind: 'add' as const, why: `Back to v${version}`, evidence: [], source: 'decisions' as const })),
            ...d.edited.map((e) => ({ ruleId: e.after.id, kind: 'edit' as const, why: `Back to v${version}`, evidence: [], source: 'decisions' as const })),
            ...d.removed.map((r) => ({ ruleId: r.id, kind: 'remove' as const, why: `Back to v${version}`, evidence: [], source: 'decisions' as const })),
          ];
        })();
        return activateTx(t, { rules: asRules(target.rulesJson), changes, createdBy: 'you', summary: `Reverted to v${version}`, baseVersion: cur.version, activity: `reverted the suggestion rules to v${version} (now {v})` });
      }),
  };
}

