// tune (weekly) and tune-revise (a Propose message): the suggestion-rules tuner.
//
// tune:  reads what the user approved and dismissed (built by the server, not the model), has Claude propose rule
//        changes in proposal.json (the CLI has no Atlas access), checks them against the guardrails, and files
//        EXACTLY ONE suggestion ("Update suggestion rules (vN)") that waits for the user's Approve. A proposal still
//        waiting from last week is withdrawn and replaced. Nothing changes until the user approves.
// tune-revise: the user wrote a message under a proposal; the runner claims it, Claude revises the proposal in place
//        with `revise_suggestion` and answers in the thread. No daily cap (the user is waiting).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tunerOutput, type RuleChange, type SuggestionRule, type TunerOutput } from '@atlas/core/api';
import {
  MAX_CHANGES,
  MAX_RULES_BYTES,
  MAX_RULE_TEXT,
  MIN_EVIDENCE,
  assignIds,
  checkProposal,
  diffRules,
} from '@atlas/core/rules';
import { LimitedError, prompt, type JobContext, type JobOutcome } from '../runner';
import type { Atlas } from '../mcp';

interface Inputs {
  activeVersion: number;
  rules: SuggestionRule[];
  sinceAt: string | null;
  newDecisions: number;
  minDecisions: number;
  stats: { all: { approved: number; dismissed: number }; byJob: Record<string, { approved: number; dismissed: number }> } & Record<string, unknown>;
  decisions: { id: string; state: 'approved' | 'dismissed'; at: string }[];
  dismissedProposals: { version: number; at: string; changes: { ruleId: string; kind: 'add' | 'edit' | 'remove'; why: string; text: string | null }[] }[];
  pending: { id: string; createdBy: string; revision: string } | null;
}

const vars = { minEvidence: MIN_EVIDENCE, maxChanges: MAX_CHANGES, maxText: MAX_RULE_TEXT, maxKb: MAX_RULES_BYTES / 1024 };

const lines = (rules: readonly SuggestionRule[]) => rules.map((r) => `  ${r.id} [${r.applies.join(', ')}] ${r.text}`).join('\n');

/** What the guardrails say about a proposal (the server checks the same again when it is filed). */
export function problemsWith(out: TunerOutput, inputs: Inputs): string[] {
  const { rules: next, renamed } = assignIds(inputs.rules, out.rules);
  const changes: RuleChange[] = out.changes.map((c): RuleChange => ({ ...c, ruleId: renamed.get(c.ruleId) ?? c.ruleId }));
  const decisions = new Map(inputs.decisions.map((d) => [d.id, { state: d.state, resolvedAt: Date.parse(d.at) }]));
  const dismissed = inputs.dismissedProposals.map((p) => ({
    at: Date.parse(p.at),
    changes: p.changes.map((c) => ({ ruleId: c.ruleId, kind: c.kind, why: c.why, evidence: [], source: 'decisions' as const })),
    rules: p.changes.flatMap((c) => (c.text ? [{ id: c.ruleId, text: c.text, applies: ['all' as const], origin: 'tune' as const }] : [])),
  }));
  // origins are the server's business: an unchanged rule keeps its own, anything else is the tuner's
  const base = new Map(inputs.rules.map((r) => [r.id, r]));
  const withOrigins = next.map((r) => (base.has(r.id) && diffRules([base.get(r.id)!], [r]).edited.length === 0 ? base.get(r.id)! : { ...r, origin: 'tune' as const }));
  return checkProposal(withOrigins, changes, { base: inputs.rules, revision: false, usedIds: new Set(), decisions, dismissed, first: inputs.activeVersion === 0 });
}

function readProposal(file: string): { ok: true; out: TunerOutput } | { ok: false; why: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { ok: false, why: 'the CLI did not write a readable proposal.json' };
  }
  const parsed = tunerOutput.safeParse(raw);
  if (!parsed.success) return { ok: false, why: `proposal.json is not valid: ${parsed.error.issues[0]?.path.join('.') ?? ''} ${parsed.error.issues[0]?.message ?? ''}`.trim() };
  return { ok: true, out: parsed.data };
}

export function describeDiff(base: readonly SuggestionRule[], next: readonly SuggestionRule[]): string {
  const d = diffRules(base, next);
  return [
    ...d.added.map((r) => `+ ${r.id} [${r.applies.join(', ')}] ${r.text}`),
    ...d.edited.map((e) => `~ ${e.after.id} [${e.after.applies.join(', ')}] ${e.after.text}\n    was: ${e.before.text}`),
    ...d.removed.map((r) => `- ${r.id} ${r.text}`),
  ].join('\n');
}

export async function tuneJob(ctx: JobContext): Promise<JobOutcome> {
  const { atlas, config } = ctx;
  const inputs = await atlas.call<Inputs>('get_tuning_inputs');
  if (inputs.newDecisions < inputs.minDecisions) {
    return { result: 'idle', message: `not enough decisions (${inputs.newDecisions} new, ${inputs.minDecisions} needed)` };
  }
  const waiting = inputs.pending;
  if (waiting && (waiting.revision === 'queued' || waiting.revision === 'working')) {
    return { result: 'idle', message: 'the waiting rules proposal is being revised; it is left alone' };
  }
  if (waiting && waiting.createdBy !== config.tokenName) {
    return { result: 'idle', message: `a rules proposal from ${waiting.createdBy} is waiting; the runner cannot replace it` };
  }
  ctx.ensureCli();

  const dir = join(config.workDir, 'tune', ctx.now().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'inputs.json'),
    JSON.stringify({ rules: inputs.rules, decisions: inputs.decisions, stats: inputs.stats, dismissedProposals: inputs.dismissedProposals, limits: vars }, null, 2) + '\n',
  );
  const r = await ctx.invoke({
    prompt: prompt('tune', { version: inputs.activeVersion, newCount: inputs.newDecisions, ...vars }),
    cwd: dir,
    allowedTools: ['Read', 'Write'],
    isolated: true,
    codexSandbox: 'workspace-write',
    tier: ctx.tierFor(),
    effort: 'high',
  });
  if (!r.ok) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; nothing was filed` };

  const read = readProposal(join(dir, 'proposal.json'));
  if (!read.ok) return { result: 'error', message: `${read.why}; nothing was filed` };
  const { out } = read;
  if (!out.changes.length) return { result: 'idle', message: `reviewed ${inputs.newDecisions} new decisions; no rule changes needed` };
  const bad = problemsWith(out, inputs);
  if (bad.length) {
    ctx.log('proposal rejected by the guardrails', { problems: bad });
    return { result: 'error', message: `proposal rejected: ${bad.slice(0, 2).join('. ')}; nothing was filed` };
  }
  const { rules: shown } = assignIds(inputs.rules, out.rules);
  const diff = describeDiff(inputs.rules, shown);
  if (ctx.dryRun) {
    console.log(`Would file "Update suggestion rules (v${inputs.activeVersion + 1}): ${out.changes.length} changes" (rules v${inputs.activeVersion} now):\n${diff}`);
    return { result: 'ok', message: `dry run: ${out.changes.length} changes, nothing filed` };
  }

  const stats = { newDecisions: inputs.newDecisions, approved: inputs.stats.all.approved, dismissed: inputs.stats.all.dismissed, byJob: inputs.stats.byJob };
  if (waiting) await atlas.call('withdraw_suggestion', { id: waiting.id });
  const filed = await atlas.call<{ proposed?: boolean; suggestionId?: string; title?: string }>('propose', {
    op: { op: 'set_rules', baseVersion: inputs.activeVersion, rules: out.rules, changes: out.changes, stats },
    reason: `Weekly review of ${inputs.newDecisions} new approvals and dismissals`,
    source: `tune:${ctx.now().toISOString().slice(0, 10)}`,
  });
  if (!filed.proposed) return { result: 'error', message: `the server did not take the proposal (${JSON.stringify(filed).slice(0, 200)})` };
  return { result: 'ok', message: `filed "${filed.title}"${waiting ? ' (replaced last week\'s)' : ''}` };
}

/** "3:10 PM" in the runner's time zone. */
const clock = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

interface Claim {
  none?: boolean;
  suggestionId: string;
  title: string;
  proposal: { baseVersion: number; rules: SuggestionRule[]; changes: RuleChange[] };
  thread: { author: 'you' | 'tune'; body: string }[];
  activeRules: { version: number; rules: SuggestionRule[] };
  evidence: unknown[];
}

async function revisionState(atlas: Atlas, id: string): Promise<string | null> {
  const r = await atlas.call<{ suggestions: { id: string; revision?: string }[] }>('list_suggestions', { state: 'pending' });
  const s = r.suggestions.find((x) => x.id === id);
  return s ? (s.revision ?? 'none') : null;
}

export async function tuneReviseJob(ctx: JobContext): Promise<JobOutcome> {
  const { atlas, config, status } = ctx;
  const claim = await atlas.call<Claim>('claim_revision');
  if (claim.none) return { result: 'idle', message: 'no message waiting' };
  const id = claim.suggestionId;
  const fail = async (note: string) => {
    await atlas.call('fail_revision', { id, error: note }).catch(() => undefined);
  };
  try {
    const dir = join(config.workDir, 'tune-revise', ctx.now().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'claim.json'), JSON.stringify({ ...claim, limits: vars }, null, 2) + '\n');
    const last = [...claim.thread].reverse().find((m) => m.author === 'you');
    ctx.log('revising', { id, message: last?.body.slice(0, 120) });
    const r = await ctx.invoke({
      prompt: prompt('revise', vars),
      cwd: dir,
      allowedTools: ['Read', 'mcp__atlas__get_rules', 'mcp__atlas__get_tuning_inputs', 'mcp__atlas__revise_suggestion'],
      codexSandbox: 'read-only',
      tier: ctx.tierFor(),
      effort: 'medium',
    });
    const now = await revisionState(atlas, id);
    if (now === 'none') return { result: 'ok', message: 'revised the proposal and replied' };
    await fail(r.ok ? 'The agent did not send a revised proposal' : `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}`);
    return { result: 'error', message: r.ok ? 'the agent did not call revise_suggestion' : `${r.cli} exited with ${r.code}` };
  } catch (e) {
    if (e instanceof LimitedError) {
      // out of Claude usage: back to the queue until it resets, with a line the user sees
      const until = status.read().backoff.claude?.until;
      await atlas
        .call('release_revision', {
          id,
          ...(until ? { until, note: `Out of Claude usage until ${clock(new Date(until))}, will retry then` } : { note: 'Out of Claude usage, will retry' }),
        })
        .catch(() => undefined);
    } else {
      await fail('Could not revise');
    }
    throw e;
  }
}

/** `atlas-runner seed-rules`: files the first rules (v1) as a suggestion for the user to approve. Run once, after a deploy. */
export async function seedRules(atlas: Atlas, o: { dryRun: boolean; rules: readonly SuggestionRule[] }): Promise<string> {
  const inputs = await atlas.call<Inputs>('get_tuning_inputs');
  if (inputs.activeVersion > 0) return `the rules are already at v${inputs.activeVersion}; nothing to seed`;
  if (inputs.pending) return 'a rules proposal is already waiting; nothing was filed';
  const body = `Would file ${o.rules.length} starting rules:\n${lines(o.rules)}`;
  if (o.dryRun) return body;
  const filed = await atlas.call<{ proposed?: boolean; title?: string }>('propose', {
    op: {
      op: 'set_rules',
      baseVersion: 0,
      rules: o.rules,
      changes: o.rules.map((r) => ({ ruleId: r.id, kind: 'add', why: 'Learned from what you approved and dismissed so far', evidence: [], source: 'decisions' })),
    },
    reason: 'The first suggestion rules, from your earlier approvals and dismissals',
    source: 'tune:seed',
  });
  return filed.proposed ? `filed "${filed.title}"` : `the server did not take it: ${JSON.stringify(filed).slice(0, 200)}`;
}
