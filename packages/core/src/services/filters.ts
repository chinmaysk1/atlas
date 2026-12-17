// SUGGESTION TUNING: the two filters the server applies to what agents propose, whatever the prompts say.
//  1. Never again what the user dismissed: a proposal with the same title and target as one dismissed in the last 90 days.
//  2. Not stale: an update_node built on a chat memory older than the item's last edit.
// Each refusal is logged in suggestion_drops, so the runner can count them.
import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import { importExcerpts, nodes, suggestionDrops, suggestions } from '../db/schema';
import type { SuggestionOp } from '../api/contract';
import { DISMISSED_WINDOW_DAYS, fingerprint } from '../rules';
import type { Exec, TxCtx } from './core';

export type DropReason = 'dismissed_before' | 'stale';

export interface SourceInfo {
  sourceRef?: string | null;
  importExcerptId?: string | null;
  /** When the chat memory behind the proposal was said (else looked up from the import excerpts). */
  sourceAt?: Date | null;
}

const DAY = 86_400_000;

/** When the memory behind a proposal happened: given, else its import excerpt, else the newest excerpt of its chat session. */
async function sourceTime(x: Exec, src: SourceInfo): Promise<Date | null> {
  if (src.sourceAt) return src.sourceAt;
  if (src.importExcerptId) {
    const [e] = await x.select({ at: importExcerpts.at }).from(importExcerpts).where(eq(importExcerpts.id, src.importExcerptId));
    if (e) return e.at;
  }
  const m = /^(claude|codex):(.+)$/.exec(src.sourceRef ?? '');
  if (m) {
    const [e] = await x
      .select({ at: sql<Date | null>`max(${importExcerpts.at})`.mapWith(importExcerpts.at) })
      .from(importExcerpts)
      .where(and(eq(importExcerpts.tool, m[1]!), eq(importExcerpts.sessionId, m[2]!)));
    if (e?.at) return e.at;
  }
  return null;
}

/** Why the server would refuse this proposal, or null. Rules proposals have their own guardrails and skip both filters. */
export async function filterReason(x: Exec, op: SuggestionOp, title: string, src: SourceInfo, now: Date): Promise<DropReason | null> {
  if (op.op === 'set_rules') return null;
  const fp = fingerprint(title, op);
  const dismissed = await x
    .select({ title: suggestions.title, opJson: suggestions.opJson })
    .from(suggestions)
    .where(and(eq(suggestions.state, 'dismissed'), gt(suggestions.resolvedAt, new Date(now.getTime() - DISMISSED_WINDOW_DAYS * DAY)), sql`${suggestions.opJson}->>'op' = ${op.op}`))
    .orderBy(desc(suggestions.resolvedAt))
    .limit(1000);
  if (dismissed.some((d) => fingerprint(d.title, d.opJson as SuggestionOp) === fp)) return 'dismissed_before';
  if (op.op === 'update_node') {
    const [n] = await x.select({ updatedAt: nodes.updatedAt }).from(nodes).where(eq(nodes.id, op.id));
    const at = n ? await sourceTime(x, src) : null;
    if (n && at && at.getTime() < n.updatedAt.getTime()) return 'stale';
  }
  return null;
}

export async function recordDrop(t: TxCtx, reason: DropReason, title: string): Promise<void> {
  await t.tx.insert(suggestionDrops).values({ reason, title: title.slice(0, 300), createdBy: t.actor, createdAt: t.now });
  await t.tx.delete(suggestionDrops).where(lt(suggestionDrops.createdAt, new Date(t.now.getTime() - 90 * DAY)));
}

export const DROP_NOTE: Record<DropReason, string> = {
  dismissed_before: 'Not proposed: the user already dismissed this (same title and target) in the last 90 days.',
  stale: "Not proposed: the chat memory behind it is older than the item's last edit, so it would restate an old status.",
};
