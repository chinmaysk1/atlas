// links (nightly): look at what changed since the last run and propose links and merges, with reasons.
// Only proposals: the token is propose-scope, so even a direct `link` becomes a suggestion.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countingDrops, learnedRules } from '../learned';
import { prompt, type JobContext, type JobFn, type JobOutcome } from '../runner';
import { pickSummaryTier } from '../tiers';

export const PROPOSE_TOOLS = [
  'mcp__atlas__search',
  'mcp__atlas__get_node',
  'mcp__atlas__get_context',
  'mcp__atlas__get_links',
  'mcp__atlas__get_world',
  'mcp__atlas__list_suggestions',
  'mcp__atlas__find_sources',
  'mcp__atlas__list_tasks',
  'mcp__atlas__propose',
  'mcp__atlas__link',
  'mcp__atlas__merge_nodes',
  'mcp__atlas__create_node',
];

interface ActivityRow {
  at: string;
  actor: string;
  action: string;
  summary: string;
  where: string | null;
  targetId: string | null;
}

/** Read tools plus the one direct write the summaries step is allowed. */
export const SUMMARY_TOOLS = ['mcp__atlas__get_context', 'mcp__atlas__get_node', 'mcp__atlas__search', 'mcp__atlas__list_summary_candidates', 'mcp__atlas__set_summary'];
const SUMMARIES_PER_RUN = 15;

interface Candidate {
  id: string;
  kind: string;
  title: string;
  where: string | null;
  summary: string | null;
  changedAt: string;
  descendants: number;
}

/** Refreshes the summaries of projects/areas/districts/places that are new or changed since their last one (light tier). */
async function summariesStep(ctx: JobContext, dir: string): Promise<{ wrote: number; seen: number; error?: string }> {
  const { atlas } = ctx;
  const list = async () => ((await atlas.call('list_summary_candidates', { limit: SUMMARIES_PER_RUN })).candidates ?? []) as Candidate[];
  const todo = await list();
  if (!todo.length) return { wrote: 0, seen: 0 };
  writeFileSync(join(dir, 'summaries.json'), JSON.stringify({ items: todo }, null, 2) + '\n');
  const items = todo
    .map((c) => `- ${c.id}: ${c.kind} “${c.title}”${c.where ? ` (in ${c.where})` : ''}, ${c.descendants} items under it, ${c.summary ? 'changed since its summary' : 'no summary yet'}`)
    .join('\n');
  const r = await ctx.invoke({
    prompt: prompt('summaries', { count: todo.length, items }),
    cwd: dir,
    allowedTools: SUMMARY_TOOLS,
    codexSandbox: 'read-only',
    tier: pickSummaryTier(todo.length, ctx.prevResult),
  });
  const still = new Set((await list()).map((c) => c.id));
  const wrote = todo.filter((c) => !still.has(c.id)).length;
  return { wrote, seen: todo.length, ...(r.ok ? {} : { error: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}` }) };
}

const PLACE_ACTIONS = new Set(['create', 'update', 'move', 'merge', 'restore', 'approve']);

export const linksJob: JobFn = countingDrops(linksJobInner);

async function linksJobInner(ctx: JobContext): Promise<JobOutcome> {
  const { atlas, config, status } = ctx;
  const prev = status.read().jobs.links?.lastOkAt;
  const since = prev ?? new Date(ctx.now().getTime() - 24 * 3_600_000).toISOString();
  const rows = ((await atlas.call('get_activity', { since, limit: 100 })).activity ?? []) as ActivityRow[];
  // what people (not this runner) changed; one entry per item
  const changed = new Map<string, ActivityRow>();
  for (const r of rows) if (r.targetId && r.actor !== config.tokenName && PLACE_ACTIONS.has(r.action) && !changed.has(r.targetId)) changed.set(r.targetId, r);
  const dir = join(config.workDir, 'links', ctx.now().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  if (!changed.size) {
    // nothing to link, but summaries may still be due (new places, or changes the links step does not look at)
    const s = await summariesStep(ctx, dir);
    if (!s.seen) return { result: 'idle', message: `nothing changed since ${since}` };
    if (s.error) return { result: 'error', message: `summaries: ${s.error}; ${s.wrote} of ${s.seen} written` };
    return { result: 'ok', message: `nothing to link; refreshed ${s.wrote} of ${s.seen} summaries` };
  }
  const items = [...changed.entries()].slice(0, 40).map(([id, r]) => ({ id, summary: r.summary, where: r.where, at: r.at }));
  writeFileSync(join(dir, 'changed.json'), JSON.stringify({ since, items }, null, 2) + '\n');
  const pending = (await atlas.call('list_suggestions', { state: 'pending' })).pendingCount as number;

  const before = pending;
  const learned = await learnedRules(ctx, 'links');
  const r = await ctx.invoke({
    prompt: prompt('links', { count: items.length, since, items: items.map((i) => `- ${i.id}: ${i.summary}${i.where ? ` (in ${i.where})` : ''}`).join('\n'), pending, maxProposals: 10 }) + learned,
    cwd: dir,
    allowedTools: PROPOSE_TOOLS,
    codexSandbox: 'read-only',
    tier: ctx.tierFor(items.length),
  });
  const after = (await atlas.call('list_suggestions', { state: 'pending' })).pendingCount as number;
  const made = Math.max(0, after - before);
  if (!r.ok) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${made} proposals were made` };
  const s = await summariesStep(ctx, dir);
  const sum = s.seen ? `; refreshed ${s.wrote} of ${s.seen} summaries` : '';
  if (s.error) return { result: 'error', message: `looked at ${items.length} changed items; ${made} new proposals; summaries: ${s.error}` };
  return { result: 'ok', message: `looked at ${items.length} changed items; ${made} new proposals${sum}` };
}
