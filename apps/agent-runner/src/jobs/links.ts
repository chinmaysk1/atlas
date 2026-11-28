// links (nightly): look at what changed since the last run and propose links and merges, with reasons.
// Only proposals: the token is propose-scope, so even a direct `link` becomes a suggestion.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prompt, type JobContext, type JobOutcome } from '../runner';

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

const PLACE_ACTIONS = new Set(['create', 'update', 'move', 'merge', 'restore', 'approve']);

export async function linksJob(ctx: JobContext): Promise<JobOutcome> {
  const { atlas, config, status } = ctx;
  const prev = status.read().jobs.links?.lastOkAt;
  const since = prev ?? new Date(ctx.now().getTime() - 24 * 3_600_000).toISOString();
  const rows = ((await atlas.call('get_activity', { since, limit: 100 })).activity ?? []) as ActivityRow[];
  // what people (not this runner) changed; one entry per item
  const changed = new Map<string, ActivityRow>();
  for (const r of rows) if (r.targetId && r.actor !== config.tokenName && PLACE_ACTIONS.has(r.action) && !changed.has(r.targetId)) changed.set(r.targetId, r);
  if (!changed.size) return { result: 'idle', message: `nothing changed since ${since}` };

  const dir = join(config.workDir, 'links', ctx.now().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const items = [...changed.entries()].slice(0, 40).map(([id, r]) => ({ id, summary: r.summary, where: r.where, at: r.at }));
  writeFileSync(join(dir, 'changed.json'), JSON.stringify({ since, items }, null, 2) + '\n');
  const pending = (await atlas.call('list_suggestions', { state: 'pending' })).pendingCount as number;

  const before = pending;
  const r = await ctx.invoke({
    prompt: prompt('links', { count: items.length, since, items: items.map((i) => `- ${i.id}: ${i.summary}${i.where ? ` (in ${i.where})` : ''}`).join('\n'), pending, maxProposals: 10 }),
    cwd: dir,
    allowedTools: PROPOSE_TOOLS,
    codexSandbox: 'read-only',
    tier: ctx.tierFor(items.length),
  });
  const after = (await atlas.call('list_suggestions', { state: 'pending' })).pendingCount as number;
  const made = Math.max(0, after - before);
  if (!r.ok) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${made} proposals were made` };
  return { result: 'ok', message: `looked at ${items.length} changed items; ${made} new proposals` };
}
