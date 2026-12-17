// SUGGESTION TUNING: the learned rules (a list the agents add to their prompts), their guardrails and the two
// code filters. Pure functions only (no database): the services call them, and the runner reuses them.
import type { Suggestion, SuggestionOp, SuggestionRule, RuleChange } from './api/contract';

/** Which jobs a rule applies to. `extract` = chat imports; `all` = every job. */
export const RULE_JOBS = ['extract', 'canvas', 'links', 'all'] as const;
export type RuleJob = (typeof RULE_JOBS)[number];
/** seed: the first rules; tune: written by the weekly tuner; you: written or edited by hand; you-asked: written because the user asked in a Propose message. */
export const RULE_ORIGINS = ['seed', 'tune', 'you', 'you-asked'] as const;
export type RuleOrigin = (typeof RULE_ORIGINS)[number];
/** The tuner may not edit or remove these (only the user, by hand or through a Propose message). */
export const LOCKED_ORIGINS: ReadonlySet<string> = new Set(['you', 'you-asked']);

export const MAX_RULE_TEXT = 600;
export const MAX_RULES = 30;
/** The whole list, as JSON. */
export const MAX_RULES_BYTES = 6 * 1024;
/** Changes in one proposal. */
export const MAX_CHANGES = 5;
/** Decisions a change must cite (unless it comes from the user's own message). */
export const MIN_EVIDENCE = 3;
/** Propose messages per proposal, and per rolling day across proposals. */
export const MAX_MESSAGES_PER_PROPOSAL = 5;
export const MAX_MESSAGES_PER_DAY = 20;
/** The weekly run needs at least this many new decisions. */
export const MIN_DECISIONS = 10;
/** Proposals the server refuses when the same one was dismissed this recently. */
export const DISMISSED_WINDOW_DAYS = 90;
/** A revision the runner claimed and never finished is offered again after this long. */
export const REVISION_LEASE_MIN = 20;
export const RULE_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const normText = (s: string): string => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function rulesBytes(rules: unknown): number {
  return new TextEncoder().encode(JSON.stringify(rules)).length;
}

const sameApplies = (a: readonly string[], b: readonly string[]) => [...new Set(a)].sort().join() === [...new Set(b)].sort().join();

export interface RulesDiff {
  added: SuggestionRule[];
  edited: { before: SuggestionRule; after: SuggestionRule }[];
  removed: SuggestionRule[];
}

/** What changed from `base` to `next`, by rule id (text and where it applies; the origin is the server's business). */
export function diffRules(base: readonly SuggestionRule[], next: readonly SuggestionRule[]): RulesDiff {
  const before = new Map(base.map((r) => [r.id, r]));
  const after = new Map(next.map((r) => [r.id, r]));
  const out: RulesDiff = { added: [], edited: [], removed: [] };
  for (const r of next) {
    const b = before.get(r.id);
    if (!b) out.added.push(r);
    else if (normText(b.text) !== normText(r.text) || !sameApplies(b.applies, r.applies)) out.edited.push({ before: b, after: r });
  }
  for (const r of base) if (!after.has(r.id)) out.removed.push(r);
  return out;
}

/** What the thread shows under a revision: ids of rules added or edited, and the removed ones in full. */
export function diffSummary(d: RulesDiff): { added: string[]; edited: string[]; removed: { id: string; text: string }[] } {
  return { added: d.added.map((r) => r.id), edited: d.edited.map((e) => e.after.id), removed: d.removed.map((r) => ({ id: r.id, text: r.text })) };
}

/** A new rule may arrive as `new-1`, `new-2`...: give each the next free `r<N>` id (older ids are never reused). */
export function assignIds(base: readonly SuggestionRule[], next: readonly SuggestionRule[], used: ReadonlySet<string> = new Set()): { rules: SuggestionRule[]; renamed: Map<string, string> } {
  const taken = new Set<string>([...used, ...base.map((r) => r.id), ...next.filter((r) => !/^new-/.test(r.id)).map((r) => r.id)]);
  const renamed = new Map<string, string>();
  let n = 0;
  const free = () => {
    for (;;) {
      const id = `r${++n}`;
      if (!taken.has(id)) {
        taken.add(id);
        return id;
      }
    }
  };
  const rules = next.map((r) => {
    if (!/^new-/.test(r.id)) return r;
    const id = free();
    renamed.set(r.id, id);
    return { ...r, id };
  });
  return { rules, renamed };
}

/** The rules a job reads: its own and the ones for every job. */
export function rulesForJob(rules: readonly SuggestionRule[], job: RuleJob): SuggestionRule[] {
  return rules.filter((r) => r.applies.includes('all') || r.applies.includes(job));
}

/** The block a job adds to its prompt ('' when there are no rules for it). */
export function rulesBlock(version: number, rules: readonly SuggestionRule[]): string {
  if (!rules.length) return '';
  return [
    `## Learned from the user's approvals (v${version})`,
    `The user approved or dismissed earlier suggestions, and these rules came out of that. Follow them on top of everything above. ("You" below means the user.)`,
    ...rules.map((r, i) => `${i + 1}. ${r.text.replace(/\s+/g, ' ').trim()}`),
  ].join('\n');
}

/** The one-line title the tray shows for a rules proposal. */
export function rulesTitle(version: number, changes: number, base: number): string {
  if (base === 0) return `Suggestion rules (v${version}): ${changes} starting ${changes === 1 ? 'rule' : 'rules'}`;
  return `Update suggestion rules (v${version}): ${changes} ${changes === 1 ? 'change' : 'changes'}`;
}

/** The rules the first approval makes active (v1 = rules 1-4 of the analysis; filed after deploy by `seed-rules`). */
export const SEED_RULES: readonly SuggestionRule[] = [
  {
    id: 'r1',
    text: 'No task that is an agent asking you to do a step in a running chat. From chats, only to-dos you state yourself. School tasks come from Canvas only. No recurring or vague tasks.',
    applies: ['extract'],
    origin: 'seed',
  },
  {
    id: 'r2',
    text: "A status update only when the chat is newer than the project's last update (at most 14 days old) and reports a real change. At most one per project every 7 days.",
    applies: ['extract'],
    origin: 'seed',
  },
  {
    id: 'r3',
    text: 'A new place only for a multi-session project with its own folder or repo. Not trading experiments, single tracks or remixes, or housing logistics.',
    applies: ['extract'],
    origin: 'seed',
  },
  { id: 'r4', text: 'Never propose again something you dismissed.', applies: ['all'], origin: 'seed' },
];

/* ------------------------------------------------------------------ the code filters */

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sortKeys(x)])) : v;

/**
 * What a suggestion is about, for "has the user already dismissed this?". An update's title is only "Edit X", so
 * its patch counts too (a new status for the same project is a different suggestion).
 */
export function targetKey(op: SuggestionOp): string {
  switch (op.op) {
    case 'create_node': {
      const n = op.node;
      const home = n.home ? [n.home.kind, n.home.title, n.home.district ?? '', n.home.place ?? ''].map((x) => normText(String(x))).join('/') : '';
      return `create:${n.kind}:${n.parentId ?? home}`;
    }
    case 'update_node':
      return `update:${op.id}:${normText(JSON.stringify(sortKeys(op.patch)))}`;
    case 'move_node':
      return `move:${op.id}:${op.move.parentId ?? ''}`;
    case 'link':
      return `link:${[op.link.src, op.link.dst].sort().join('|')}:${op.link.kind ?? 'related'}`;
    case 'merge':
      return `merge:${op.keep}:${[...op.merge].sort().join('|')}`;
    case 'delete_node':
      return `delete:${op.id}`;
    case 'restore_node':
      return `restore:${op.id}`;
    case 'unlink':
      return `unlink:${op.id}`;
    case 'set_rules':
      return 'rules';
  }
}

/** Two suggestions with the same fingerprint are the same thing: same (normalized) title and same target. */
export function fingerprint(title: string, op: SuggestionOp): string {
  return `${normText(title)}|${targetKey(op)}`;
}

/** Which kind of source made a suggestion, for the weekly numbers. */
export function jobOf(s: Pick<Suggestion, 'op' | 'sourceRef'> & { fromImport?: boolean }): 'canvas' | 'chats' | 'links' | 'other' {
  if (s.sourceRef?.startsWith('canvas:')) return 'canvas';
  if (s.fromImport || /^(claude|codex):/.test(s.sourceRef ?? '')) return 'chats';
  if (s.op.op === 'link' || s.op.op === 'merge' || s.op.op === 'unlink') return 'links';
  return 'other';
}

/* ------------------------------------------------------------------ guardrails */

export interface GuardContext {
  /** The active rules this proposal builds on. */
  base: readonly SuggestionRule[];
  /** The proposal comes from the user's message (a revision): its changes may cite the message, and may touch locked rules. */
  revision: boolean;
  /** Every rule id used so far (a new rule may not reuse one). */
  usedIds: ReadonlySet<string>;
  /** For each cited suggestion id that exists and is resolved: its state and the time it was resolved. */
  decisions: ReadonlyMap<string, { state: 'approved' | 'dismissed'; resolvedAt: number }>;
  /** Changes of earlier dismissed proposals, with the time they were dismissed. */
  dismissed: readonly { at: number; changes: readonly RuleChange[]; rules: readonly SuggestionRule[] }[];
  /** No rules yet (version 0): the first rules need no evidence. */
  first: boolean;
}

const changeText = (c: RuleChange, rules: readonly SuggestionRule[]) => rules.find((r) => r.id === c.ruleId)?.text ?? '';

/** Everything wrong with a proposal ([] when it passes). The service turns the first problem into a 400. */
export function checkProposal(next: readonly SuggestionRule[], changes: readonly RuleChange[], ctx: GuardContext): string[] {
  const bad: string[] = [];
  if (next.length > MAX_RULES) bad.push(`At most ${MAX_RULES} rules`);
  if (rulesBytes(next) > MAX_RULES_BYTES) bad.push(`The rules are over ${MAX_RULES_BYTES / 1024} KB`);
  if (changes.length > MAX_CHANGES) bad.push(`At most ${MAX_CHANGES} changes in one proposal`);
  const ids = next.map((r) => r.id);
  if (new Set(ids).size !== ids.length) bad.push('Two rules have the same id');
  const d = diffRules(ctx.base, next);
  const changed = new Map<string, 'add' | 'edit' | 'remove'>([
    ...d.added.map((r) => [r.id, 'add'] as const),
    ...d.edited.map((e) => [e.after.id, 'edit'] as const),
    ...d.removed.map((r) => [r.id, 'remove'] as const),
  ]);
  const listed = new Map<string, RuleChange>();
  for (const c of changes) {
    if (listed.has(c.ruleId)) bad.push(`Rule ${c.ruleId} is listed twice in the changes`);
    listed.set(c.ruleId, c);
  }
  for (const [id, kind] of changed) {
    const c = listed.get(id);
    if (!c) bad.push(`Rule ${id} changed but is not listed in the changes`);
    else if (c.kind !== kind) bad.push(`Rule ${id} is listed as "${c.kind}" but it was ${kind === 'add' ? 'added' : kind === 'edit' ? 'edited' : 'removed'}`);
  }
  for (const c of changes) if (!changed.has(c.ruleId)) bad.push(`The changes list rule ${c.ruleId}, which did not change`);
  for (const r of d.added) if (ctx.usedIds.has(r.id)) bad.push(`Rule id ${r.id} was used before: pick a new one`);
  if (!ctx.revision) {
    for (const r of [...d.edited.map((e) => e.before), ...d.removed]) {
      if (LOCKED_ORIGINS.has(r.origin)) bad.push(`Rule ${r.id} was written or asked for by the user, so the tuner cannot change it`);
    }
  }
  if (ctx.first) return bad;
  for (const c of changes) {
    const fromUser = ctx.revision && c.source === 'message';
    if (!fromUser) {
      const cited = new Set(c.evidence.filter((id) => ctx.decisions.has(id)));
      if (cited.size < MIN_EVIDENCE) bad.push(`Rule ${c.ruleId}: a change must cite at least ${MIN_EVIDENCE} of your approvals or dismissals (it cites ${cited.size})`);
    }
    // the same change was dismissed before: it needs fresh decisions to come back
    if (!fromUser) {
      const text = normText(changeText(c, next));
      for (const prev of ctx.dismissed) {
        const same = prev.changes.some(
          (p) => p.kind === c.kind && (c.kind === 'remove' ? p.ruleId === c.ruleId : text !== '' && normText(changeText(p, prev.rules)) === text),
        );
        if (!same) continue;
        const since = c.evidence.filter((id) => (ctx.decisions.get(id)?.resolvedAt ?? 0) > prev.at).length;
        if (since < MIN_EVIDENCE) bad.push(`Rule ${c.ruleId}: you dismissed this change before; it needs ${MIN_EVIDENCE} newer decisions to come back`);
      }
    }
  }
  return bad;
}
