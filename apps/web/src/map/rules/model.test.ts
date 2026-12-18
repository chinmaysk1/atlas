import { describe, expect, it } from 'vitest';
import type { SetRulesOp, SuggestionMessage, SuggestionRule } from '@atlas/core/api';
import {
  appliesLabel,
  changeViews,
  evidenceText,
  isRevising,
  lastRevised,
  messagesLeft,
  revisedCount,
  revisionLine,
  versionLine,
  wordDiff,
} from './model';

const rule = (
  id: string,
  text: string,
  applies: SuggestionRule['applies'] = ['extract'],
  origin: SuggestionRule['origin'] = 'seed',
): SuggestionRule => ({ id, text, applies, origin });
const active = [
  rule('r1', 'No task that is an agent asking you to do a step.'),
  rule('r2', 'At most one status update per project every 7 days.'),
  rule('r4', 'Never propose again something you dismissed.', ['all']),
];
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
const msg = (
  author: 'you' | 'tune',
  body: string,
  diff: SuggestionMessage['diff'] = null,
): SuggestionMessage => ({ id: ids(1)[0]!, author, body, diff, createdAt: '2026-12-17T12:00:00Z' });

describe('appliesLabel', () => {
  it('names the jobs plainly, in a fixed order; All wins', () => {
    expect(appliesLabel(['extract'])).toBe('Chat imports');
    expect(appliesLabel(['links', 'extract'])).toBe('Chat imports · Links');
    expect(appliesLabel(['canvas', 'all'])).toBe('All');
  });
});

describe('wordDiff', () => {
  it('marks the words that changed and keeps the rest', () => {
    expect(wordDiff('every 7 days.', 'every 14 days.')).toEqual([
      { t: 'same', s: 'every ' },
      { t: 'del', s: '7 ' },
      { t: 'ins', s: '14 ' },
      { t: 'same', s: 'days.' },
    ]);
  });
  it('an added tail, an emptied text, the same text', () => {
    expect(wordDiff('a b', 'a b c')).toEqual([
      { t: 'same', s: 'a b ' },
      { t: 'ins', s: 'c' },
    ]);
    expect(wordDiff('a', '')).toEqual([{ t: 'del', s: 'a' }]);
    expect(wordDiff('same', 'same')).toEqual([{ t: 'same', s: 'same' }]);
  });
  it('joined back, each side reads as its text', () => {
    const a = 'A status update only when the chat is newer than the project’s last update.';
    const b =
      'A status update only when the chat is clearly newer than the last update, at most weekly.';
    const d = wordDiff(a, b);
    expect(
      d
        .filter((s) => s.t !== 'ins')
        .map((s) => s.s)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    ).toBe(a);
    expect(
      d
        .filter((s) => s.t !== 'del')
        .map((s) => s.s)
        .join('')
        .replace(/\s+/g, ' ')
        .trim(),
    ).toBe(b);
  });
});

describe('changeViews', () => {
  const op: SetRulesOp = {
    op: 'set_rules',
    baseVersion: 1,
    version: 2,
    rules: [
      active[0]!,
      { ...active[1]!, text: 'At most one status update per project every 14 days.' },
      rule('r5', 'No task to check on a run an agent started.'),
      active[2]!,
    ],
    changes: [
      {
        ruleId: 'r2',
        kind: 'edit',
        why: 'Status updates came too often',
        evidence: ids(7),
        source: 'decisions',
        counts: { approved: 1, dismissed: 6 },
      },
      {
        ruleId: 'r5',
        kind: 'add',
        why: 'Run check-ins were dismissed',
        evidence: ids(9),
        source: 'decisions',
        counts: { approved: 0, dismissed: 9 },
      },
    ],
  };
  it('numbers each rule in the new list, diffs edits against the active rules, shows the evidence', () => {
    const v = changeViews(op, active, new Set(['r5']));
    expect(v.map((c) => [c.kind, c.n, c.label, c.evidence, c.revised])).toEqual([
      ['edit', 2, 'Chat imports', 'You dismissed 6 of 7', false],
      ['add', 3, 'Chat imports', 'You dismissed 9 of 9', true],
    ]);
    expect(v[0]!.segs.filter((s) => s.t !== 'same').map((s) => [s.t, s.s.trim()])).toEqual([
      ['del', '7'],
      ['ins', '14'],
    ]);
    expect(v[1]!.segs).toEqual([{ t: 'ins', s: 'No task to check on a run an agent started.' }]);
  });
  it('a removed rule shows struck through with its old number; a moved job shows where it was', () => {
    const rm: SetRulesOp = {
      ...op,
      rules: [active[0]!, { ...active[1]!, applies: ['links'] }],
      changes: [
        { ruleId: 'r4', kind: 'remove', why: 'x', evidence: [], source: 'message' },
        { ruleId: 'r2', kind: 'edit', why: 'y', evidence: [], source: 'message' },
      ],
    };
    const v = changeViews(rm, active);
    expect(v[0]).toMatchObject({
      n: 3,
      label: 'All',
      segs: [{ t: 'del', s: 'Never propose again something you dismissed.' }],
      evidence: 'You asked for this',
    });
    expect(v[1]).toMatchObject({ label: 'Links', was: 'Chat imports' });
  });
  it('before the active rules load, an edit shows its new text', () => {
    expect(changeViews(op, null)[0]!.segs).toEqual([
      { t: 'same', s: 'At most one status update per project every 14 days.' },
    ]);
  });
});

describe('evidenceText', () => {
  it('says which way the decisions went; nothing when it cites none', () => {
    expect(
      evidenceText({
        evidence: ids(5),
        counts: { approved: 4, dismissed: 1 },
        source: 'decisions',
      }),
    ).toBe('You approved 4 of 5');
    expect(evidenceText({ evidence: ids(3), source: 'decisions' })).toBe('3 of your decisions');
    expect(evidenceText({ evidence: [], source: 'decisions' })).toBeNull();
  });
});

describe('the Propose thread and state', () => {
  const thread = [
    msg('you', 'Make it 10 days'),
    msg('tune', 'Changed rule 2.', { added: ['r6'], edited: ['r2'], removed: [] }),
    msg('you', 'Drop rule 6'),
    msg('tune', 'Kept it: you dismissed 7 of those.'),
  ];
  it('counts the answers; "revised" marks what the last answer changed', () => {
    expect(revisedCount(thread)).toBe(2);
    expect([...lastRevised(thread)]).toEqual([]);
    expect([...lastRevised(thread.slice(0, 2))]).toEqual(['r6', 'r2']);
  });
  it('while queued or working the agent has it; a failure says so; a usage wait shows its note', () => {
    const r = { note: null, until: null, used: 2, max: 5 };
    expect(isRevising({ ...r, state: 'queued' })).toBe(true);
    expect(isRevising({ ...r, state: 'failed' })).toBe(false);
    expect(revisionLine({ ...r, state: 'working' })).toEqual({
      busy: true,
      text: 'Agent is revising… usually about a minute',
    });
    expect(
      revisionLine({
        ...r,
        state: 'queued',
        note: 'Out of Claude usage until 3:10 PM, will retry then',
      })?.text,
    ).toBe('Out of Claude usage until 3:10 PM, will retry then');
    expect(revisionLine({ ...r, state: 'failed' })).toEqual({
      busy: false,
      text: 'Couldn’t revise',
    });
    expect(revisionLine({ ...r, state: 'none' })).toBeNull();
    expect(messagesLeft({ ...r, state: 'none' })).toBe(3);
  });
});

describe('versionLine', () => {
  it('date and what changed; the year only when it isn’t this one', () => {
    const now = new Date(2026, 11, 17);
    expect(
      versionLine(
        { createdAt: new Date(2026, 11, 14, 9).toISOString(), summary: 'First 4 rules' },
        now,
      ),
    ).toBe('Dec 14 · First 4 rules');
    expect(
      versionLine(
        { createdAt: new Date(2025, 0, 2, 9).toISOString(), summary: 'Edited by you' },
        now,
      ),
    ).toBe('Jan 2, 2025 · Edited by you');
  });
});
