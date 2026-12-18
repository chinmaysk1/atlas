// SUGGESTION TUNING (S7) web side: what the rules rows show, as pure functions (tested in model.test.ts).
// A rules proposal is a suggestion whose op is `set_rules` (the whole new list + its changes); the tray row and
// Settings → Suggestion rules show each change against the active rules, the Propose thread and its state.
import { MAX_MESSAGES_PER_PROPOSAL } from '@atlas/core/rules';
import type {
  RuleChange,
  RulesVersion,
  SetRulesOp,
  Suggestion,
  SuggestionMessage,
  SuggestionRevision,
  SuggestionRule,
} from '@atlas/core/api';

export type RulesSuggestion = Suggestion & { op: SetRulesOp };
export const isRules = (s: Suggestion): s is RulesSuggestion => s.op.op === 'set_rules';

const JOBS: [string, string][] = [
  ['extract', 'Chat imports'],
  ['canvas', 'Canvas'],
  ['links', 'Links'],
];
/** Where a rule applies, in plain words: "Chat imports", "Chat imports · Links", "All". */
export function appliesLabel(applies: readonly string[]): string {
  if (applies.includes('all')) return 'All';
  return JOBS.filter(([k]) => applies.includes(k))
    .map(([, l]) => l)
    .join(' · ');
}
/** Rules the weekly review won't change (written by hand, or asked for in a Propose message). */
export const isYours = (r: SuggestionRule) => r.origin === 'you' || r.origin === 'you-asked';

/* ------------------------------------------------------------------ word diff */

export interface Seg {
  t: 'same' | 'del' | 'ins';
  s: string;
}
/** Word-level difference from `a` to `b` (spaces stay with the words they follow). */
export function wordDiff(a: string, b: string): Seg[] {
  if (a === b) return a ? [{ t: 'same', s: a }] : [];
  const x = a.match(/\S+\s*|\s+/g) ?? [];
  const y = b.match(/\S+\s*|\s+/g) ?? [];
  // the rules are short (≤ 600 characters); anything bigger shows as a whole swap
  if (x.length * y.length > 90_000)
    return [
      ...(a ? [{ t: 'del' as const, s: a }] : []),
      ...(b ? [{ t: 'ins' as const, s: b }] : []),
    ];
  const key = (w: string) => w.trimEnd();
  const n = x.length,
    m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      L[i]![j] =
        key(x[i]!) === key(y[j]!) ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: Seg[] = [];
  const push = (t: Seg['t'], s: string) => {
    const last = out[out.length - 1];
    if (last && last.t === t) last.s += s;
    else out.push({ t, s });
  };
  let i = 0,
    j = 0;
  while (i < n && j < m) {
    if (key(x[i]!) === key(y[j]!)) {
      push('same', y[j]!);
      i++;
      j++;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) push('del', x[i++]!);
    else push('ins', y[j++]!);
  }
  while (i < n) push('del', x[i++]!);
  while (j < m) push('ins', y[j++]!);
  return out;
}

/* ------------------------------------------------------------------ a proposal's changes */

export interface ChangeView {
  ruleId: string;
  kind: RuleChange['kind'];
  /** The rule's number in the list it is shown in (the new list; the active one for a removed rule). 0: unknown. */
  n: number;
  /** Where it applies ("Chat imports"), and where it applied before when that changed. */
  label: string;
  was: string | null;
  segs: Seg[];
  why: string;
  evidence: string | null;
  /** The agent changed this rule in its last answer to a Propose message. */
  revised: boolean;
}

/** "You dismissed 17 of 17", "You approved 4 of 5", "You asked for this"; null when it cites nothing. */
export function evidenceText(c: Pick<RuleChange, 'evidence' | 'counts' | 'source'>): string | null {
  if (c.source === 'message') return 'You asked for this';
  const n = c.evidence.length;
  if (!n) return null;
  if (!c.counts) return `${n} of your decisions`;
  return c.counts.dismissed >= c.counts.approved
    ? `You dismissed ${c.counts.dismissed} of ${n}`
    : `You approved ${c.counts.approved} of ${n}`;
}

/** Each change of a proposal against the active rules (null while they load: edits then show the new text only). */
export function changeViews(
  op: SetRulesOp,
  active: readonly SuggestionRule[] | null,
  revised: ReadonlySet<string> = new Set(),
): ChangeView[] {
  const before = new Map((active ?? []).map((r, i) => [r.id, { r, n: i + 1 }]));
  const after = new Map(op.rules.map((r, i) => [r.id, { r, n: i + 1 }]));
  return op.changes.map((c) => {
    const b = before.get(c.ruleId),
      a = after.get(c.ruleId);
    const rule = c.kind === 'remove' ? b?.r : a?.r;
    const label = rule ? appliesLabel(rule.applies) : '';
    const was =
      c.kind === 'edit' && a && b && appliesLabel(b.r.applies) !== label
        ? appliesLabel(b.r.applies)
        : null;
    const segs: Seg[] =
      c.kind === 'add'
        ? [{ t: 'ins', s: a?.r.text ?? '' }]
        : c.kind === 'remove'
          ? [{ t: 'del', s: b?.r.text ?? '' }]
          : a && b
            ? wordDiff(b.r.text, a.r.text)
            : [{ t: 'same', s: a?.r.text ?? '' }];
    return {
      ruleId: c.ruleId,
      kind: c.kind,
      n: (c.kind === 'remove' ? b?.n : a?.n) ?? 0,
      label,
      was,
      segs,
      why: c.why,
      evidence: evidenceText(c),
      revised: revised.has(c.ruleId),
    };
  });
}

export const KIND_WORD: Record<RuleChange['kind'], string> = {
  add: 'Add',
  edit: 'Edit',
  remove: 'Remove',
};

/* ------------------------------------------------------------------ the Propose thread and state */

/** How many times the agent answered (and so revised) this proposal. */
export const revisedCount = (thread: readonly SuggestionMessage[]) =>
  thread.filter((m) => m.author === 'tune').length;

/** The rules the agent's last answer added or changed (marked "revised" on the changes). */
export function lastRevised(thread: readonly SuggestionMessage[]): Set<string> {
  const last = [...thread].reverse().find((m) => m.author === 'tune');
  return new Set(last?.diff ? [...last.diff.added, ...last.diff.edited] : []);
}

/** The agent has the last message (Approve, Propose and Dismiss wait). */
export const isRevising = (r: SuggestionRevision | null | undefined) =>
  r?.state === 'queued' || r?.state === 'working';

/** The line under a proposal while the agent works, or after it failed; null otherwise. */
export function revisionLine(
  r: SuggestionRevision | null | undefined,
): { busy: boolean; text: string } | null {
  if (!r) return null;
  if (r.state === 'queued' || r.state === 'working')
    return { busy: true, text: r.note ?? 'Agent is revising… usually about a minute' };
  if (r.state === 'failed') return { busy: false, text: r.note ?? 'Couldn’t revise' };
  return null;
}

/** Propose messages left on this proposal. */
export const messagesLeft = (r: SuggestionRevision | null | undefined) =>
  r ? Math.max(0, r.max - r.used) : MAX_MESSAGES_PER_PROPOSAL;

/* ------------------------------------------------------------------ version history */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 14 · First 4 rules" (the year only when it isn't this one). */
export function versionLine(
  v: Pick<RulesVersion, 'createdAt' | 'summary'>,
  now = new Date(),
): string {
  const d = new Date(v.createdAt);
  const year = d.getFullYear() === now.getFullYear() ? '' : `, ${d.getFullYear()}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year} · ${v.summary}`;
}
