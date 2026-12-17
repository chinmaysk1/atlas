// SUGGESTION TUNING: the two proposal filters, the rules (one list, one version history), the guardrails on a
// proposal, and the Propose thread with its revisions.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { SEED_RULES, normText, type RuleChange, type SuggestionRule } from '../src';
import { MAX_RULES_BYTES } from '../src/rules';
import { fresh, id, sql, type Harness } from './helpers';

let h: Harness;
beforeEach(async () => {
  h = await fresh();
  await sql`TRUNCATE suggestion_rules, suggestion_drops, import_excerpts RESTART IDENTITY CASCADE`;
  n = 0;
});
afterAll(async () => {
  await sql.end();
});

const csc = id('csc365');
let n = 0;

const taskOp = (title: string, parentId = csc) => ({ op: 'create_node' as const, node: { kind: 'task' as const, title, parentId } });
/** Resolved suggestions to cite as evidence. */
async function decide(state: 'approved' | 'dismissed', count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const s = await h.svc.suggestions.propose({ op: taskOp(`Evidence ${++n}`), reason: 'r', sourceRef: 'claude:chat-1' }, 'runner');
    if (state === 'approved') await h.svc.suggestions.approve(s.id);
    else await h.svc.suggestions.dismiss(s.id);
    ids.push(s.id);
  }
  return ids;
}
const add = (ruleId: string, evidence: string[] = [], why = 'because'): RuleChange => ({ ruleId, kind: 'add', why, evidence, source: 'decisions' });
const setRules = (baseVersion: number, rules: unknown[], changes: unknown[]) => ({ op: 'set_rules' as const, baseVersion, rules, changes });
const plain = (r: SuggestionRule) => ({ id: r.id, text: r.text, applies: r.applies, origin: r.origin });
const SEED = SEED_RULES.map(plain);

/** v1 active (the first rules, approved). */
async function seed() {
  const s = await h.svc.suggestions.propose({ op: setRules(0, SEED, SEED.map((r) => add(r.id))), reason: 'First rules' }, 'runner');
  return { s, r: await h.svc.suggestions.approve(s.id) };
}
const propose = (op: unknown, actor = 'runner') => h.svc.suggestions.propose({ op, reason: 'weekly' }, actor);
const rulesOf = async () => (await h.svc.rules.state()).rules;

describe('filter: never again what the user dismissed', () => {
  const run = (title: string, actor = 'runner') =>
    h.svc.suggestions.proposeFiltered({ op: taskOp(title), reason: 'r', sourceRef: 'claude:chat-9' }, actor);

  it('refuses the same title and target dismissed in the last 90 days, and logs it', async () => {
    const first = await run('Paste the key');
    expect(first.suggestion).toBeTruthy();
    await h.svc.suggestions.dismiss(first.suggestion!.id);
    const again = await run('Paste the key');
    expect(again).toMatchObject({ dropped: 'dismissed_before' });
    expect(again.suggestion).toBeUndefined();
    expect(await sql`SELECT reason, created_by FROM suggestion_drops`).toMatchObject([{ reason: 'dismissed_before', created_by: 'runner' }]);
    expect((await h.svc.rules.dropCounts(new Date(Date.now() - 60_000))).dismissedBefore).toBe(1);
  });

  it('matches a differently spaced or cased title, but not another place or another title', async () => {
    const first = await run('Paste the key');
    await h.svc.suggestions.dismiss(first.suggestion!.id);
    expect(await run('  paste   THE key ')).toMatchObject({ dropped: 'dismissed_before' });
    expect((await run('Paste the other key')).suggestion).toBeTruthy();
    const other = await h.svc.suggestions.proposeFiltered({ op: taskOp('Paste the key', id('spotter')), reason: 'r' }, 'runner');
    expect(other.suggestion).toBeTruthy(); // the same title in another place is another suggestion
  });

  it('lets it through once the dismissal is older than 90 days', async () => {
    const first = await run('Old news');
    await h.svc.suggestions.dismiss(first.suggestion!.id);
    await sql`UPDATE suggestions SET resolved_at = now() - interval '91 days' WHERE id = ${first.suggestion!.id}`;
    expect((await run('Old news')).suggestion).toBeTruthy();
  });

  it('an approved suggestion does not block a new one, and a status update is judged by its content', async () => {
    const a = await run('Approved once');
    await h.svc.suggestions.approve(a.suggestion!.id);
    expect((await run('Approved once')).suggestion).toBeTruthy();
    const upd = (bodyMd: string) => h.svc.suggestions.proposeFiltered({ op: { op: 'update_node', id: id('spotter'), patch: { bodyMd } }, reason: 'r' }, 'runner');
    const u1 = await upd('Status: P1 approved');
    await h.svc.suggestions.dismiss(u1.suggestion!.id);
    expect(await upd('Status: P1 approved')).toMatchObject({ dropped: 'dismissed_before' });
    expect((await upd('Status: P2 started')).suggestion).toBeTruthy(); // a new status for the same project is a different suggestion
  });

  it('the plain propose (dev seed, tests) is not filtered', async () => {
    const first = await run('Unfiltered');
    await h.svc.suggestions.dismiss(first.suggestion!.id);
    await expect(h.svc.suggestions.propose({ op: taskOp('Unfiltered'), reason: 'r' }, 'runner')).resolves.toMatchObject({ state: 'pending' });
  });
});

describe('filter: not stale', () => {
  const upd = (extra: Record<string, unknown> = {}) =>
    h.svc.suggestions.proposeFiltered({ op: { op: 'update_node', id: id('spotter'), patch: { bodyMd: `Status ${++n}` } }, reason: 'r', ...extra }, 'runner');
  const excerpt = (at: string, session = 'chat-s', tool = 'claude') =>
    sql`INSERT INTO import_excerpts (id, tool, session_id, at, project, role, text, text_hash) VALUES (${`ex-${++n}`}, ${tool}, ${session}, ${at}, 'p', 'user', 'text', ${`h-${n}`})`;

  it('refuses an update built on a memory older than the item was last edited', async () => {
    await h.svc.nodes.update(id('spotter'), { bodyMd: 'edited just now' });
    expect(await upd({ sourceAt: new Date(Date.now() - 3 * 86_400_000) })).toMatchObject({ dropped: 'stale' });
    expect((await upd({ sourceAt: new Date(Date.now() + 60_000) })).suggestion).toBeTruthy();
    expect((await h.svc.rules.dropCounts(new Date(Date.now() - 60_000))).stale).toBe(1);
  });

  it('finds the memory time itself: from the import excerpt, or the newest memory of the chat session', async () => {
    await h.svc.nodes.update(id('spotter'), { bodyMd: 'edited just now' });
    await excerpt(new Date(Date.now() - 10 * 86_400_000).toISOString(), 'old-chat');
    expect(await upd({ sourceRef: 'claude:old-chat' })).toMatchObject({ dropped: 'stale' });
    await excerpt(new Date(Date.now() + 5 * 60_000).toISOString(), 'new-chat');
    expect((await upd({ sourceRef: 'claude:new-chat' })).suggestion).toBeTruthy();
    // no known memory time (a Canvas ref, or a chat that was never imported): nothing to compare, so it passes
    expect((await upd({ sourceRef: 'canvas:assignment:1' })).suggestion).toBeTruthy();
    expect((await upd({ sourceRef: 'claude:never-imported' })).suggestion).toBeTruthy();
  });

  it('only judges updates (a new task from an old memory is fine)', async () => {
    await excerpt(new Date(Date.now() - 10 * 86_400_000).toISOString(), 'old-chat');
    const r = await h.svc.suggestions.proposeFiltered({ op: taskOp('From an old chat'), reason: 'r', sourceRef: 'claude:old-chat' }, 'runner');
    expect(r.suggestion).toBeTruthy();
  });
});

describe('suggestion rules: one list, one version history', () => {
  it('starts with no rules; the seed proposal is the first rules and becomes v1 when approved', async () => {
    expect(await h.svc.rules.state()).toMatchObject({ version: 0, rules: [], versions: [], pendingSuggestionId: null });
    const s = await propose(setRules(0, SEED, SEED.map((r) => add(r.id))));
    expect(s.title).toBe('Suggestion rules (v1): 4 starting rules');
    expect(s.op).toMatchObject({ op: 'set_rules', version: 1, baseVersion: 0 });
    expect(s.revision).toMatchObject({ state: 'none', used: 0, max: 5 });
    expect(s.thread).toEqual([]);
    expect((await h.svc.rules.state()).pendingSuggestionId).toBe(s.id);
    expect((await h.svc.rules.state()).version).toBe(0); // nothing changes until it is approved
    const ok = await h.svc.suggestions.approve(s.id);
    const st = await h.svc.rules.state();
    expect(st).toMatchObject({ version: 1, pendingSuggestionId: null });
    expect(st.rules.map((r) => [r.id, r.origin])).toEqual([['r1', 'seed'], ['r2', 'seed'], ['r3', 'seed'], ['r4', 'seed']]);
    expect(st.versions).toMatchObject([{ version: 1, state: 'active', createdBy: 'seed', ruleCount: 4, summary: 'First 4 rules' }]);
    expect(ok.activityId).toBeTruthy();
    expect((await h.svc.activity.get(ok.activityId!)).summary).toBe('updated the suggestion rules (v1)');
    expect(h.events.some((e) => e.type === 'rules' && e.version === 1)).toBe(true);
  });

  it('an approval is an Activity row whose Undo goes back to the version before', async () => {
    await seed();
    const ev = await decide('dismissed', 3);
    const next = SEED.map((r) => (r.id === 'r2' ? { ...r, text: 'A status update at most once every 14 days.' } : r));
    const s = await propose(setRules(1, next, [{ ruleId: 'r2', kind: 'edit', why: 'You dismissed 3 of 3 early updates', evidence: ev }]));
    expect(s.title).toBe('Update suggestion rules (v2): 1 change');
    const ok = await h.svc.suggestions.approve(s.id);
    expect((await h.svc.rules.state()).version).toBe(2);
    expect((await h.svc.activity.get(ok.activityId!)).undoable).toBe(true);
    await h.svc.activity.undo(ok.activityId!);
    const back = await h.svc.rules.state();
    expect(back.version).toBe(1);
    expect(back.rules.find((r) => r.id === 'r2')!.text).toMatch(/every 7 days/);
    expect(back.versions.map((v) => [v.version, v.state])).toEqual([[2, 'retired'], [1, 'active']]);
  });

  it('undo of the first rules leaves none; undo is refused when the rules changed since', async () => {
    const { r } = await seed();
    await h.svc.activity.undo(r.activityId!);
    expect(await h.svc.rules.state()).toMatchObject({ version: 0, rules: [] });
    const again = await seed();
    await h.svc.rules.put({ baseVersion: 2, rules: [{ id: 'r1', text: 'Mine', applies: ['all'] }] });
    await expect(h.svc.activity.undo(again.r.activityId!)).rejects.toMatchObject({ code: 'undo_conflict' });
  });

  it('dismissing keeps the proposal as a dismissed version (evidence), and the rules stay', async () => {
    await seed();
    const ev = await decide('dismissed', 3);
    const s = await propose(setRules(1, [...SEED, { id: 'new-1', text: 'No run-check tasks.', applies: ['extract'], origin: 'tune' }], [add('new-1', ev)]));
    await h.svc.suggestions.dismiss(s.id);
    const st = await h.svc.rules.state();
    expect(st.version).toBe(1);
    expect(st.versions.map((v) => [v.version, v.state])).toEqual([[2, 'dismissed'], [1, 'active']]);
    expect(st.versions[0]!.changes[0]).toMatchObject({ ruleId: 'r5', kind: 'add' });
  });

  it('only one proposal waits at a time; its creator can withdraw it', async () => {
    await seed();
    const ev = await decide('dismissed', 3);
    const body = (text: string) => setRules(1, [...SEED, { id: 'new-1', text, applies: ['extract'], origin: 'tune' }], [add('new-1', ev)]);
    const a = await propose(body('One'));
    await expect(propose(body('Two'))).rejects.toMatchObject({ code: 'rules_pending', status: 409 });
    await expect(h.svc.suggestions.withdraw(a.id, 'someone-else')).rejects.toMatchObject({ status: 403 });
    await h.svc.suggestions.withdraw(a.id, 'runner');
    const b = await propose(body('Two'));
    expect(b.op).toMatchObject({ version: 2 }); // the withdrawn one gave its number back
    expect(await sql`SELECT count(*)::int AS n FROM suggestion_rules`).toMatchObject([{ n: 1 }]);
  });

  it('bulk_apply cannot run a rules change', async () => {
    await expect(h.svc.ops.bulk({ ops: [setRules(0, SEED, SEED.map((r) => add(r.id)))] })).rejects.toMatchObject({ code: 'invalid' });
  });
});

describe('guardrails on a proposal', () => {
  const edit = (ruleId: string, text: string, evidence: string[]): [unknown[], unknown[]] => [
    SEED.map((r) => (r.id === ruleId ? { ...r, text } : r)),
    [{ ruleId, kind: 'edit', why: 'w', evidence }],
  ];

  it('rejects a change that cites fewer than 3 of your decisions', async () => {
    await seed();
    const ev = await decide('dismissed', 2);
    const [rules, changes] = edit('r2', 'Changed', ev);
    await expect(propose(setRules(1, rules, changes))).rejects.toMatchObject({ code: 'guardrail', message: expect.stringMatching(/at least 3.*cites 2/) });
    const real = [...ev, ...(await decide('approved', 1))];
    await expect(propose(setRules(1, rules, [{ ruleId: 'r2', kind: 'edit', why: 'w', evidence: [...real, '0b1ea3c2-7a2e-4c51-9d0f-111111111111'] }]))).resolves.toBeTruthy();
  });

  it('does not count evidence that is not a resolved suggestion (made-up ids, pending ones, rules proposals)', async () => {
    await seed();
    const pend = await h.svc.suggestions.propose({ op: taskOp('Still pending'), reason: 'r' }, 'runner');
    const [rules, changes] = edit('r2', 'Changed', [pend.id, '0b1ea3c2-7a2e-4c51-9d0f-111111111111', '0b1ea3c2-7a2e-4c51-9d0f-222222222222']);
    await expect(propose(setRules(1, rules, changes))).rejects.toMatchObject({ code: 'guardrail' });
  });

  it('rejects more than 5 changes, an unlisted change, a wrong kind, and a listed rule that did not change', async () => {
    await seed();
    const ev = await decide('dismissed', 3);
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `new-${i + 1}`, text: `Rule ${i}`, applies: ['all'], origin: 'tune' }));
    await expect(propose(setRules(1, [...SEED, ...six], six.map((r) => add(r.id, ev))))).rejects.toMatchObject({ code: 'invalid' });
    const [rules] = edit('r2', 'Changed', ev);
    await expect(propose(setRules(1, rules, [add('r3', ev)]))).rejects.toMatchObject({ message: expect.stringMatching(/r2 changed but is not listed/) });
    await expect(propose(setRules(1, rules, [{ ruleId: 'r2', kind: 'remove', why: 'w', evidence: ev }]))).rejects.toMatchObject({ message: expect.stringMatching(/listed as "remove"/) });
    const same = [{ ruleId: 'r2', kind: 'edit', why: 'w', evidence: ev }, { ruleId: 'r1', kind: 'edit', why: 'w', evidence: ev }];
    await expect(propose(setRules(1, rules, same))).rejects.toMatchObject({ message: expect.stringMatching(/r1, which did not change/) });
  });

  it('a weekly run cannot claim a change came from your message', async () => {
    await seed();
    const rule = { id: 'new-1', text: 'Never weather.', applies: ['all'], origin: 'tune' };
    await expect(propose(setRules(1, [...SEED, rule], [{ ruleId: 'new-1', kind: 'add', why: 'w', evidence: [], source: 'message' }]))).rejects.toMatchObject({ code: 'guardrail' });
  });

  it('keeps the whole list under 6 KB and 30 rules', async () => {
    await seed();
    const ev = await decide('dismissed', 3);
    const fat = Array.from({ length: 12 }, (_, i) => ({ id: `new-${i + 1}`, text: `${i} ${'x'.repeat(590)}`, applies: ['all'], origin: 'tune' }));
    const four = fat.slice(0, 4);
    await expect(propose(setRules(1, [...SEED, ...fat], four.map((r) => add(r.id, ev))))).rejects.toMatchObject({ code: 'guardrail', message: expect.stringMatching(new RegExp(`over ${MAX_RULES_BYTES / 1024} KB|not listed`)) });
    const many = Array.from({ length: 27 }, (_, i) => ({ id: `new-${i + 1}`, text: `r${i}`, applies: ['all'], origin: 'tune' }));
    await expect(propose(setRules(1, [...SEED, ...many], [add('new-1', ev)]))).rejects.toMatchObject({ code: 'invalid' });
  });

  it('rejects a proposal built on an older version, and cannot approve one that went stale', async () => {
    await seed();
    const ev = await decide('dismissed', 3);
    const [rules, changes] = edit('r2', 'Changed', ev);
    await expect(propose(setRules(0, rules, changes))).rejects.toMatchObject({ code: 'stale_rules', status: 409 });
    const s = await propose(setRules(1, rules, changes));
    await h.svc.rules.put({ baseVersion: 1, rules: [{ id: 'r1', text: SEED[0]!.text, applies: ['extract'] }, { text: 'Something I wrote', applies: ['all'] }] });
    await expect(h.svc.suggestions.approve(s.id)).rejects.toMatchObject({ code: 'stale_rules', status: 409 });
    expect((await h.svc.suggestions.list('pending')).suggestions.some((x) => x.id === s.id)).toBe(true);
  });

  it('the tuner cannot edit or remove a rule you wrote or asked for; the server sets the origins itself', async () => {
    await seed();
    await h.svc.rules.put({ baseVersion: 1, rules: [...SEED.map((r) => ({ id: r.id, text: r.text, applies: r.applies })), { text: 'No Friday tasks.', applies: ['all'] }] });
    const st = await h.svc.rules.state();
    const mine = st.rules.find((r) => r.text === 'No Friday tasks.')!;
    expect(mine).toMatchObject({ id: 'r5', origin: 'you' });
    const ev = await decide('dismissed', 3);
    const without = st.rules.filter((r) => r.id !== mine.id);
    await expect(propose(setRules(2, without, [{ ruleId: mine.id, kind: 'remove', why: 'w', evidence: ev }]))).rejects.toMatchObject({ message: expect.stringMatching(/the tuner cannot change it/) });
    // a made-up origin does not stick: an edited seed rule becomes the tuner's, an untouched one keeps its own
    const next = st.rules.map((r) => (r.id === 'r2' ? { ...r, text: 'Edited by the tuner', origin: 'you' } : r));
    const s = await propose(setRules(2, next, [{ ruleId: 'r2', kind: 'edit', why: 'w', evidence: ev }]));
    expect(s.op.op === 'set_rules' && s.op.rules.map((r) => [r.id, r.origin])).toEqual([['r1', 'seed'], ['r2', 'tune'], ['r3', 'seed'], ['r4', 'seed'], ['r5', 'you']]);
  });

  it('a change you dismissed is not proposed again without 3 newer decisions', async () => {
    await seed();
    const old = await decide('dismissed', 3);
    const rule = { id: 'new-1', text: 'No run-check tasks.', applies: ['extract'], origin: 'tune' };
    const first = await propose(setRules(1, [...SEED, rule], [add('new-1', old)]));
    await h.svc.suggestions.dismiss(first.id);
    await expect(propose(setRules(1, [...SEED, rule], [add('new-1', old)]))).rejects.toMatchObject({ message: expect.stringMatching(/dismissed this change before/) });
    const fresh3 = await decide('dismissed', 3);
    await expect(propose(setRules(1, [...SEED, rule], [add('new-1', [...old, ...fresh3])]))).resolves.toMatchObject({ state: 'pending' });
  });

  it('counts the evidence from the database (the tuner cannot claim more than it cites)', async () => {
    await seed();
    const ev = [...(await decide('dismissed', 3)), ...(await decide('approved', 1))];
    const [rules] = edit('r2', 'Changed', ev);
    const s = await propose(setRules(1, rules, [{ ruleId: 'r2', kind: 'edit', why: 'w', evidence: ev, counts: { approved: 40, dismissed: 40 } }]));
    expect(s.op.op === 'set_rules' && s.op.changes[0]!.counts).toEqual({ approved: 1, dismissed: 3 });
  });
});

describe('hand edits and Revert', () => {
  it('a hand edit is a new version; its rules are locked; unchanged ones keep their origin', async () => {
    await seed();
    const r = await h.svc.rules.put({ baseVersion: 1, rules: [{ id: 'r1', text: 'Only tasks I state myself.', applies: ['extract'] }, ...SEED.slice(1).map((x) => ({ id: x.id, text: x.text, applies: x.applies }))] });
    expect(r.version).toBe(2);
    const st = await h.svc.rules.state();
    expect(st.rules.map((x) => [x.id, x.origin])).toEqual([['r1', 'you'], ['r2', 'seed'], ['r3', 'seed'], ['r4', 'seed']]);
    expect(st.versions[0]).toMatchObject({ version: 2, createdBy: 'you', summary: 'Edited by you' });
    await expect(h.svc.rules.put({ baseVersion: 2, rules: st.rules.map((x) => ({ id: x.id, text: x.text, applies: x.applies })) })).rejects.toMatchObject({ code: 'no_change' });
    await expect(h.svc.rules.put({ baseVersion: 1, rules: [] })).rejects.toMatchObject({ code: 'stale_rules' });
    await expect(h.svc.rules.put({ baseVersion: 2, rules: [{ id: 'zz', text: 'x', applies: ['all'] }] })).rejects.toMatchObject({ code: 'invalid' });
  });

  it('Revert makes an old version the next version (history stays linear) and has its own Undo', async () => {
    await seed();
    await h.svc.rules.put({ baseVersion: 1, rules: [{ text: 'Only this.', applies: ['all'] }] });
    expect((await rulesOf()).map((r) => r.text)).toEqual(['Only this.']);
    const back = await h.svc.rules.revert(1);
    expect(back.version).toBe(3);
    const st = await h.svc.rules.state();
    expect(st.rules.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(st.versions.map((v) => [v.version, v.state, v.summary])).toEqual([[3, 'active', 'Reverted to v1'], [2, 'retired', 'Edited by you'], [1, 'retired', 'First 4 rules']]);
    expect((await h.svc.activity.get(back.activityId!)).summary).toBe('reverted the suggestion rules to v1 (now v3)');
    await expect(h.svc.rules.revert(3)).rejects.toMatchObject({ code: 'already_active' });
    await expect(h.svc.rules.revert(9)).rejects.toMatchObject({ status: 404 });
    await h.svc.activity.undo(back.activityId!);
    expect((await h.svc.rules.state()).version).toBe(2);
  });
});

describe('Propose: messages, revisions and their limits', () => {
  /** A pending tuner proposal with a change that cites 3 dismissals. */
  async function pendingProposal() {
    await seed();
    const ev = await decide('dismissed', 3);
    const rules = [...SEED, { id: 'new-1', text: 'No tasks about running a build.', applies: ['extract'], origin: 'tune' }];
    const s = await propose(setRules(1, rules, [add('new-1', ev)]));
    return { s, ev, rules };
  }
  const revised = (s: Awaited<ReturnType<typeof propose>>, mutate: (rules: SuggestionRule[], changes: RuleChange[]) => { rules: unknown[]; changes: unknown[] }) => {
    const op = s.op as { rules: SuggestionRule[]; changes: RuleChange[]; baseVersion: number };
    return { op: 'set_rules', baseVersion: op.baseVersion, ...mutate(op.rules, op.changes) };
  };

  it('a message queues a revision; claim takes it; revise replaces the proposal in place and answers in the thread', async () => {
    const { s } = await pendingProposal();
    const queued = await h.svc.tuning.sendMessage(s.id, 'Make it every 10 days instead');
    expect(queued.revision).toMatchObject({ state: 'queued', used: 1 });
    expect(queued.thread.map((m) => [m.author, m.body])).toEqual([['you', 'Make it every 10 days instead']]);
    await expect(h.svc.suggestions.approve(s.id)).rejects.toMatchObject({ code: 'revising' }); // Approve and Dismiss wait for the answer
    await expect(h.svc.suggestions.dismiss(s.id)).rejects.toMatchObject({ code: 'revising' });
    await expect(h.svc.suggestions.withdraw(s.id, 'runner')).rejects.toMatchObject({ code: 'revising' });
    await expect(h.svc.tuning.sendMessage(s.id, 'again')).rejects.toMatchObject({ code: 'revising' });
    expect(await h.svc.tuning.queue('runner')).toMatchObject({ queued: 1 });
    expect(await h.svc.tuning.queue('someone-else')).toMatchObject({ queued: 0 });

    const claimed = await h.svc.tuning.claim('runner');
    expect(claimed!.suggestion.revision).toMatchObject({ state: 'working' });
    expect(claimed!.active.version).toBe(1);
    expect(await h.svc.tuning.claim('runner')).toBeNull(); // taken
    expect(await h.svc.tuning.queue('runner')).toMatchObject({ queued: 0 });

    const out = await h.svc.tuning.revise(
      s.id,
      revised(s, (rules, changes) => ({
        rules: rules.map((r) => (r.id === 'r5' ? { ...r, text: 'No tasks about running a build, a backtest or a render.' } : r)),
        changes: changes.map((c) => ({ ...c, source: 'message' })),
      })),
      'Added backtests and renders to the new rule.',
      'runner',
    );
    expect(out.id).toBe(s.id); // the same row, revised in place
    expect(out.revision).toMatchObject({ state: 'none', note: null });
    expect(out.thread.map((m) => [m.author, m.body])).toEqual([['you', 'Make it every 10 days instead'], ['tune', 'Added backtests and renders to the new rule.']]);
    expect(out.thread[1]!.diff).toEqual({ added: [], edited: ['r5'], removed: [] });
    expect(out.op.op === 'set_rules' && out.op.rules.find((r) => r.id === 'r5')).toMatchObject({ origin: 'you-asked', text: expect.stringMatching(/render/) });
    expect(h.events.filter((e) => e.type === 'suggestion' && e.op === 'updated').length).toBeGreaterThanOrEqual(3);
    await expect(h.svc.suggestions.approve(s.id)).resolves.toMatchObject({ suggestion: { state: 'approved' } });
    expect((await rulesOf()).find((r) => r.id === 'r5')!.origin).toBe('you-asked');
  });

  it('the revision may use your message as its evidence (no decisions needed) and only for what you asked', async () => {
    const { s } = await pendingProposal();
    await h.svc.tuning.sendMessage(s.id, 'Also never propose tasks about the weather');
    await h.svc.tuning.claim('runner');
    const op = revised(s, (rules, changes) => ({
      rules: [...rules, { id: 'new-2', text: 'Never propose tasks about the weather.', applies: ['all'], origin: 'tune' }],
      changes: [...changes, { ruleId: 'new-2', kind: 'add', why: 'You asked for it', evidence: [], source: 'message' }],
    }));
    const out = await h.svc.tuning.revise(s.id, op, 'Added it for every job.', 'runner');
    expect(out.op.op === 'set_rules' && out.op.rules.map((r) => [r.id, r.origin]).slice(-2)).toEqual([['r5', 'tune'], ['r6', 'you-asked']]);
    expect(out.thread.at(-1)!.diff).toEqual({ added: ['r6'], edited: [], removed: [] });
  });

  it('the revision may change a rule you asked for, but the weekly run may not; it survives the next weekly run', async () => {
    const { s } = await pendingProposal();
    await h.svc.tuning.sendMessage(s.id, 'x');
    await h.svc.tuning.claim('runner');
    await h.svc.tuning.revise(s.id, revised(s, (r, c) => ({ rules: r.map((x) => (x.id === 'r5' ? { ...x, text: 'Asked for.' } : x)), changes: c.map((x) => ({ ...x, source: 'message' })) })), 'Done.', 'runner');
    await h.svc.suggestions.approve(s.id);
    const ev = await decide('dismissed', 3);
    const rules = (await rulesOf()).filter((r) => r.id !== 'r5');
    await expect(propose(setRules(2, rules, [{ ruleId: 'r5', kind: 'remove', why: 'w', evidence: ev }]))).rejects.toMatchObject({ message: expect.stringMatching(/the tuner cannot change it/) });
  });

  it('refuses a revision from another agent, one with no message waiting, and one that breaks a guardrail', async () => {
    const { s } = await pendingProposal();
    const same = revised(s, (r, c) => ({ rules: r, changes: c }));
    await expect(h.svc.tuning.revise(s.id, same, 'x', 'runner')).rejects.toMatchObject({ code: 'no_message' });
    await h.svc.tuning.sendMessage(s.id, 'x');
    await h.svc.tuning.claim('runner');
    await expect(h.svc.tuning.revise(s.id, same, 'x', 'someone-else')).rejects.toMatchObject({ status: 403 });
    const uncited = revised(s, (r, c) => ({ rules: r, changes: c.map((x) => ({ ...x, evidence: [] })) }));
    await expect(h.svc.tuning.revise(s.id, uncited, 'x', 'runner')).rejects.toMatchObject({ code: 'guardrail' });
    // a failed answer leaves it working until the runner releases or fails it
    expect((await h.svc.suggestions.list('pending')).suggestions.find((x) => x.id === s.id)!.revision!.state).toBe('working');
  });

  it('push back: a reply with the proposal as it was is allowed (nothing changed, no diff)', async () => {
    const { s } = await pendingProposal();
    await h.svc.tuning.sendMessage(s.id, 'Drop it');
    await h.svc.tuning.claim('runner');
    const out = await h.svc.tuning.revise(s.id, revised(s, (r, c) => ({ rules: r, changes: c })), "That would let back 3 items you dismissed. Reply 'do it anyway' to keep it.", 'runner');
    expect(out.thread.at(-1)).toMatchObject({ author: 'tune', diff: null });
    expect(out.revision!.state).toBe('none');
  });

  it('release waits until a time with a note; fail shows the error and Try again queues it once more', async () => {
    const { s } = await pendingProposal();
    await h.svc.tuning.sendMessage(s.id, 'x');
    await h.svc.tuning.claim('runner');
    const until = new Date(Date.now() + 3600_000);
    const waiting = await h.svc.tuning.release(s.id, { until, note: 'Out of Claude usage until 3:10 PM, will retry then' }, 'runner');
    expect(waiting.revision).toMatchObject({ state: 'queued', note: 'Out of Claude usage until 3:10 PM, will retry then', until: until.toISOString() });
    expect(await h.svc.tuning.claim('runner')).toBeNull(); // not before the time
    expect(await h.svc.tuning.queue('runner')).toMatchObject({ queued: 0, nextAt: until.toISOString() });
    await sql`UPDATE suggestions SET revision_until = now() - interval '1 minute' WHERE id = ${s.id}`;
    expect(await h.svc.tuning.claim('runner')).not.toBeNull();
    const failed = await h.svc.tuning.fail(s.id, 'The runner failed', 'runner');
    expect(failed.revision).toMatchObject({ state: 'failed', note: 'The runner failed' });
    await expect(h.svc.suggestions.approve(s.id)).resolves.toBeTruthy(); // a failed revision does not lock the proposal
  });

  it('retry queues the same message again (not a new one); a stale claim is offered again', async () => {
    const { s } = await pendingProposal();
    await expect(h.svc.tuning.retry(s.id)).rejects.toMatchObject({ code: 'not_failed' });
    await h.svc.tuning.sendMessage(s.id, 'x');
    await h.svc.tuning.claim('runner');
    await h.svc.tuning.fail(s.id, 'boom', 'runner');
    const again = await h.svc.tuning.retry(s.id);
    expect(again.revision).toMatchObject({ state: 'queued', used: 1 });
    await h.svc.tuning.claim('runner');
    expect(await h.svc.tuning.claim('runner')).toBeNull();
    await sql`UPDATE suggestions SET revision_started_at = now() - interval '21 minutes' WHERE id = ${s.id}`;
    expect(await h.svc.tuning.claim('runner')).not.toBeNull(); // a claim the runner never finished comes back
  });

  it('allows 5 messages per proposal, and only on a rules proposal', async () => {
    const { s } = await pendingProposal();
    for (let i = 0; i < 5; i++) {
      await h.svc.tuning.sendMessage(s.id, `message ${i}`);
      await h.svc.tuning.claim('runner');
      await h.svc.tuning.revise(s.id, revised(s, (r, c) => ({ rules: r, changes: c })), 'ok', 'runner');
    }
    await expect(h.svc.tuning.sendMessage(s.id, 'a sixth')).rejects.toMatchObject({ code: 'revision_limit' });
    const plain = await h.svc.suggestions.propose({ op: taskOp('Not rules'), reason: 'r' }, 'runner');
    await expect(h.svc.tuning.sendMessage(plain.id, 'hi')).rejects.toMatchObject({ code: 'not_revisable' });
  });

  it('allows 20 messages a day across proposals', async () => {
    const { s } = await pendingProposal();
    const other = await h.svc.suggestions.propose({ op: taskOp('Holds the day count'), reason: 'r' }, 'runner');
    await sql`INSERT INTO suggestion_messages (suggestion_id, author, body) SELECT ${other.id}, 'you', 'm' FROM generate_series(1, 20)`;
    await expect(h.svc.tuning.sendMessage(s.id, 'over the day')).rejects.toMatchObject({ code: 'daily_limit' });
    await sql`UPDATE suggestion_messages SET created_at = now() - interval '25 hours'`;
    await expect(h.svc.tuning.sendMessage(s.id, 'a new day')).resolves.toMatchObject({ revision: { state: 'queued' } });
  });

  it('the proposal and its thread come back in the tray list, and are removed with it', async () => {
    const { s } = await pendingProposal();
    await h.svc.tuning.sendMessage(s.id, 'hello');
    const listed = (await h.svc.suggestions.list('pending')).suggestions.find((x) => x.id === s.id)!;
    expect(listed.thread).toHaveLength(1);
    expect(listed.revision!.state).toBe('queued');
    const plain = await h.svc.suggestions.propose({ op: taskOp('A plain suggestion'), reason: 'r' }, 'runner');
    const other = (await h.svc.suggestions.list('pending')).suggestions.find((x) => x.id === plain.id)!;
    expect(other).toMatchObject({ revision: null, thread: [] });
    // the thread goes with the proposal (withdrawn by its creator)
    await h.svc.tuning.claim('runner');
    await h.svc.tuning.fail(s.id, 'x', 'runner');
    await h.svc.suggestions.withdraw(s.id, 'runner');
    expect((await sql`SELECT 1 FROM suggestion_messages WHERE suggestion_id = ${s.id}`).length).toBe(0);
  });
});

describe('what the weekly tuner reads', () => {
  it('counts the decisions (not rules proposals), by source, and marks the ones after the last rules version', async () => {
    await seed();
    await decide('dismissed', 4);
    await decide('approved', 2);
    const canvas = await h.svc.suggestions.propose({ op: taskOp('Quiz 5'), reason: 'r', sourceRef: 'canvas:assignment:5' }, 'runner');
    await h.svc.suggestions.approve(canvas.id);
    const inp = await h.svc.rules.tuningInputs();
    expect(inp).toMatchObject({ activeVersion: 1, newDecisions: 7, minDecisions: 10, pending: null });
    expect(inp.stats.all).toEqual({ approved: 3, dismissed: 4 });
    expect(inp.stats.byJob).toMatchObject({ chats: { approved: 2, dismissed: 4 }, canvas: { approved: 1, dismissed: 0 } });
    expect(inp.decisions.every((d) => d.id && d.title)).toBe(true);
    expect(inp.decisions.some((d) => d.op === 'set_rules')).toBe(false);
    await h.svc.rules.put({ baseVersion: 1, rules: [{ text: 'new list', applies: ['all'] }] });
    expect((await h.svc.rules.tuningInputs()).newDecisions).toBe(0); // counted from the newest rules version
  });

  it('lists the rules for one job and renders the prompt block', async () => {
    await seed();
    expect((await h.svc.rules.forJob('canvas')).rules.map((r) => r.id)).toEqual(['r4']);
    expect((await h.svc.rules.forJob('extract')).rules.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(normText('  A  b ')).toBe('a b');
  });
});
