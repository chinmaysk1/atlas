// The suggestion-rules tuner end to end: the weekly review (tune), the answer to a Propose message (tune-revise),
// the first rules (seed-rules), the schedule and the wake-up call, against the in-process Atlas server with the fake CLI.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_RULES, seedId } from '@atlas/core';
import { JOB_NAMES, loadConfig } from '../src/config';
import { startAskServer } from '../src/ask';
import { JOBS } from '../src/jobs';
import { seedRules } from '../src/jobs/tune';
import { connectAtlas } from '../src/mcp';
import { runJob, type JobFn } from '../src/runner';
import { isDue, lastWeekSlot, startScheduler } from '../src/scheduler';
import { makeRig, sql, type Rig } from './rig';

let rig: Rig;
let n = 0;
beforeEach(async () => {
  rig = await makeRig();
  n = 0;
});
afterEach(async () => {
  await rig.close();
});
afterAll(async () => {
  await sql.end();
});

const csc = seedId('csc365');
const run = (job: keyof typeof JOBS, o: { dryRun?: boolean; jobs?: Partial<Record<keyof typeof JOBS, JobFn>> } = {}) =>
  runJob(job, { config: rig.cfg, status: rig.status, jobs: { ...JOBS, ...o.jobs }, log: () => {}, ...(o.dryRun ? { dryRun: true } : {}) });

const rule = (r: (typeof SEED_RULES)[number]) => ({ id: r.id, text: r.text, applies: r.applies, origin: r.origin });
const SEED = SEED_RULES.map(rule);

/** Resolved suggestions, as the user's decisions (made by some agent, not the runner). */
async function decide(state: 'approved' | 'dismissed', count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const s = await rig.svc.suggestions.propose({ op: { op: 'create_node', node: { kind: 'task', title: `Evidence ${++n}`, parentId: csc } }, reason: 'r', sourceRef: 'claude:chat-1' }, 'agent-x');
    if (state === 'approved') await rig.svc.suggestions.approve(s.id);
    else await rig.svc.suggestions.dismiss(s.id);
    ids.push(s.id);
  }
  return ids;
}

/** Files the first rules the way `atlas-runner seed-rules` does, and approves them (v1 active). */
async function activateSeed() {
  const atlas = await connectAtlas(rig.cfg.mcpUrl, rig.cfg.mcpToken);
  try {
    expect(await seedRules(atlas, { dryRun: false, rules: SEED_RULES })).toMatch(/^filed "Suggestion rules \(v1\): 4 starting rules"$/);
  } finally {
    await atlas.close();
  }
  const [pending] = (await rig.svc.suggestions.list('pending')).suggestions.filter((s) => s.op.op === 'set_rules');
  await rig.svc.suggestions.approve(pending!.id);
  expect((await rig.svc.rules.state()).version).toBe(1);
}

const add = (id: string, evidence: string[], why = 'You dismissed these') => ({ ruleId: id, kind: 'add', why, evidence });
const newRule = { id: 'new-1', text: 'Nothing that only an agent needs done.', applies: ['extract'], origin: 'tune' };
const proposalFile = (evidence: string[], extra: Record<string, unknown> = {}) => ({ rules: [...SEED, newRule], changes: [add('new-1', evidence.slice(0, 3))], ...extra });
const weekly = (json: unknown) => rig.script({ steps: [{ isolated: true }, { write: 'proposal.json', json }] });
const rulesProposals = async () => (await rig.svc.suggestions.list('pending')).suggestions.filter((s) => s.op.op === 'set_rules');
const argAfter = (argv: string[], f: string) => argv[argv.indexOf(f) + 1];

describe('seed-rules', () => {
  it('files the first rules once as one suggestion; a dry run files nothing; nothing is filed when rules exist or one waits', async () => {
    const atlas = await connectAtlas(rig.cfg.mcpUrl, rig.cfg.mcpToken);
    try {
      expect(await seedRules(atlas, { dryRun: true, rules: SEED_RULES })).toMatch(/^Would file 4 starting rules/);
      expect(await rulesProposals()).toHaveLength(0);
      expect(await seedRules(atlas, { dryRun: false, rules: SEED_RULES })).toMatch(/^filed /);
      expect(await rulesProposals()).toHaveLength(1);
      expect(await seedRules(atlas, { dryRun: false, rules: SEED_RULES })).toMatch(/already waiting/);
      expect(await rulesProposals()).toHaveLength(1);
      const [p] = await rulesProposals();
      await rig.svc.suggestions.approve(p!.id);
      expect(await seedRules(atlas, { dryRun: false, rules: SEED_RULES })).toMatch(/already at v1/);
    } finally {
      await atlas.close();
    }
    expect((await rig.svc.rules.state()).rules.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
  });
});

describe('weekly run (tune)', () => {
  it('skips with "not enough decisions" under 10 and does not start the CLI', async () => {
    await activateSeed();
    await decide('dismissed', 9);
    const r = await run('tune');
    expect(r).toEqual({ result: 'idle', message: 'not enough decisions (9 new, 10 needed)' });
    expect(rig.invocations()).toHaveLength(0);
  });

  it('files exactly one suggestion; nothing changes until Approve; Sonnet at high effort; the CLI has no Atlas access', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    const r = await run('tune');
    expect(r.result).toBe('ok');
    expect(r.message).toMatch(/^filed "Update suggestion rules \(v2\): 1 change"$/);
    const pending = await rulesProposals();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.createdBy).toBe('runner');
    expect(pending[0]!.op).toMatchObject({ op: 'set_rules', baseVersion: 1, version: 2 });
    // the evidence was recounted by the server
    expect((pending[0]!.op as { changes: { counts: unknown }[] }).changes[0]!.counts).toEqual({ approved: 0, dismissed: 3 });
    expect((await rig.svc.rules.state()).version).toBe(1); // nothing applied
    const [inv] = rig.invocations();
    expect(argAfter(inv!.argv, '--model')).toBe('sonnet');
    expect(argAfter(inv!.argv, '--effort')).toBe('high');
    expect(rig.status.read().jobs.tune?.model).toBe('medium:sonnet');
    expect(inv!.prompt).toMatch(/inputs\.json/);
    // approve -> v2 active, with the new rule's id assigned by the server
    await rig.svc.suggestions.approve(pending[0]!.id);
    const s = await rig.svc.rules.state();
    expect(s.version).toBe(2);
    expect(s.rules.map((x) => x.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(s.rules.at(-1)).toMatchObject({ origin: 'tune', text: newRule.text });
  });

  it('rejects a proposal with more than 5 changes, an uncited change, or an edit to a rule you wrote; nothing is filed', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `new-${i + 1}`, text: `Rule ${i + 1}`, applies: ['all'], origin: 'tune' }));
    weekly({ rules: [...SEED, ...six], changes: six.map((x) => add(x.id, ev.slice(0, 3))) });
    let r = await run('tune');
    expect(r.result).toBe('error');
    expect(r.message).toMatch(/proposal rejected: At most 5 changes/);
    // cites only two decisions
    weekly(proposalFile(ev, { changes: [add('new-1', ev.slice(0, 2))] }));
    r = await run('tune');
    expect(r.message).toMatch(/must cite at least 3/);
    // evidence ids that are not decisions do not count
    weekly(proposalFile(ev, { changes: [add('new-1', [seedId('csc365'), seedId('spotter'), ev[0]!])] }));
    expect((await run('tune')).message).toMatch(/must cite at least 3/);
    // garbage
    rig.script({ steps: [{ isolated: true }, { write: 'proposal.json', json: { nope: true } }] });
    expect((await run('tune')).message).toMatch(/proposal.json is not valid/);
    rig.script({ steps: [{ isolated: true }, { print: 'no file written' }] });
    expect((await run('tune')).message).toMatch(/did not write a readable proposal.json/);
    expect(await rulesProposals()).toHaveLength(0);
    // a rule you wrote is locked from the tuner
    await rig.svc.rules.put({ baseVersion: 1, rules: SEED.map((x) => ({ id: x.id, text: x.id === 'r2' ? 'My own rule 2.' : x.text, applies: x.applies })) });
    const ev2 = await decide('dismissed', 10);
    const cur = (await rig.svc.rules.state()).rules.map(rule);
    weekly({ rules: cur.map((x) => (x.id === 'r2' ? { ...x, text: 'Tuner rewrite.' } : x)), changes: [{ ruleId: 'r2', kind: 'edit', why: 'x', evidence: ev2.slice(0, 3) }] });
    const locked = await run('tune');
    expect(locked.result).toBe('error');
    expect(locked.message).toMatch(/written or asked for by the user/);
    expect(await rulesProposals()).toHaveLength(0);
  });

  it('proposes nothing when the model finds no change (idle, nothing filed)', async () => {
    await activateSeed();
    await decide('approved', 11);
    weekly({ rules: SEED, changes: [] });
    const r = await run('tune');
    expect(r.result).toBe('idle');
    expect(r.message).toMatch(/no rule changes needed/);
    expect(await rulesProposals()).toHaveLength(0);
  });

  it('replaces a proposal still waiting from last week, so the inbox never stacks versions', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    await run('tune');
    const [first] = await rulesProposals();
    weekly(proposalFile(ev.slice(3)));
    const r = await run('tune');
    expect(r.message).toMatch(/replaced last week's/);
    const now = await rulesProposals();
    expect(now).toHaveLength(1);
    expect(now[0]!.id).not.toBe(first!.id);
    expect(await sql`SELECT 1 FROM suggestions WHERE id = ${first!.id}`).toHaveLength(0);
  });

  it('waits while a revision is in progress, and leaves a proposal from somebody else alone', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    await run('tune');
    const [p] = await rulesProposals();
    await rig.svc.tuning.sendMessage(p!.id, 'wait for me');
    weekly(proposalFile(ev.slice(3)));
    const before = rig.invocations().length;
    const r = await run('tune');
    expect(r).toEqual({ result: 'idle', message: 'the waiting rules proposal is being revised; it is left alone' });
    expect(rig.invocations()).toHaveLength(before);
    expect((await rulesProposals())[0]!.id).toBe(p!.id);
    // somebody else's proposal is not the runner's to replace
    await sql`UPDATE suggestions SET created_by = 'someone', revision = 'none' WHERE id = ${p!.id}`;
    expect((await run('tune')).message).toMatch(/from someone is waiting/);
  });

  it('a dismissed change is not proposed again without 3 newer decisions; dismissing does not change the rules', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    await run('tune');
    const [p] = await rulesProposals();
    await rig.svc.suggestions.dismiss(p!.id);
    expect((await rig.svc.rules.state()).version).toBe(1);
    // ten more decisions arrive; the same change on the same old evidence is refused
    const fresh = await decide('dismissed', 10);
    const again = await run('tune');
    expect(again.result).toBe('error');
    expect(again.message).toMatch(/dismissed this change before/);
    expect(await rulesProposals()).toHaveLength(0);
    // newer decisions back it: it may come back
    weekly(proposalFile(fresh));
    expect((await run('tune')).result).toBe('ok');
    expect(await rulesProposals()).toHaveLength(1);
  });

  it('a dry run prints the diff, files nothing and withdraws nothing', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const r = await run('tune', { dryRun: true });
      expect(r).toEqual({ result: 'ok', message: 'dry run: 1 changes, nothing filed' });
      const shown = log.mock.calls.map((c) => String(c[0])).join('\n');
      expect(shown).toMatch(/Would file "Update suggestion rules \(v2\): 1 changes"/);
      expect(shown).toContain(`+ r5 [extract] ${newRule.text}`);
    } finally {
      log.mockRestore();
    }
    expect(await rulesProposals()).toHaveLength(0);
  });

  it('counts against the daily cap, and Revert goes back a version', async () => {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    await run('tune');
    expect(rig.status.read().cap.used).toBe(1);
    const [p] = await rulesProposals();
    await rig.svc.suggestions.approve(p!.id);
    await rig.svc.rules.revert(1);
    expect((await rig.svc.rules.state()).rules.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
  });
});

describe('answering a Propose message (tune-revise)', () => {
  /** v1 active, a weekly proposal waiting, and the user's message under it. */
  async function proposalWithMessage(message = 'Make the new rule apply to all jobs') {
    await activateSeed();
    const ev = await decide('dismissed', 12);
    weekly(proposalFile(ev));
    await run('tune');
    const [p] = await rulesProposals();
    await rig.svc.tuning.sendMessage(p!.id, message);
    return { id: p!.id, ev };
  }
  const revisedOp = (ev: string[], applies = ['all']) => ({
    op: 'set_rules',
    baseVersion: 1,
    rules: [...SEED, { ...newRule, applies }],
    changes: [{ ruleId: 'new-1', kind: 'add', why: 'You asked for it to apply everywhere', evidence: ev.slice(0, 3), source: 'decisions' }],
  });
  const reviseScript = (op: unknown, reply = 'Done: it now applies to every job.') =>
    rig.script({ steps: [{ tool: 'revise_suggestion', file: 'claim.json:', args: { id: '${file.suggestionId}', op, reply } }] });

  it('claims the message, revises the SAME suggestion in place, replies in the thread, and shows no revision left', async () => {
    const { id, ev } = await proposalWithMessage();
    reviseScript(revisedOp(ev));
    const before = rig.invocations().length;
    const r = await run('tune-revise');
    expect(r).toEqual({ result: 'ok', message: 'revised the proposal and replied' });
    const pending = await rulesProposals();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.id).toBe(id);
    expect(pending[0]!.revision).toMatchObject({ state: 'none', used: 1 });
    expect(pending[0]!.thread.map((m) => m.author)).toEqual(['you', 'tune']);
    expect(pending[0]!.thread[1]).toMatchObject({ body: 'Done: it now applies to every job.', diff: { edited: ['r5'], added: [], removed: [] } });
    expect((pending[0]!.op as { rules: { id: string; applies: string[] }[] }).rules.find((x) => x.id === 'r5')!.applies).toEqual(['all']);
    // Sonnet at medium effort; the revision does not use the daily cap
    const inv = rig.invocations().slice(before);
    expect(inv).toHaveLength(1);
    expect(argAfter(inv[0]!.argv, '--model')).toBe('sonnet');
    expect(argAfter(inv[0]!.argv, '--effort')).toBe('medium');
    expect(inv[0]!.argv.join(' ')).toMatch(/mcp__atlas__revise_suggestion/);
    expect(rig.status.read().cap.used).toBe(1); // only the weekly run
    // nothing waits any more
    expect((await run('tune-revise')).result).toBe('idle');
  });

  it('is not held back by a used-up daily cap', async () => {
    const { ev } = await proposalWithMessage();
    rig.status.update((s) => {
      s.cap.day = new Date().toLocaleDateString('en-CA');
      s.cap.used = 999;
    });
    reviseScript(revisedOp(ev));
    expect((await run('tune-revise')).result).toBe('ok');
  });

  it('a usage limit puts the message back with the retry time, and it is answered after the reset', async () => {
    const { id, ev } = await proposalWithMessage();
    const reset = Math.floor(Date.now() / 1000) + 2 * 3600;
    rig.script({ steps: [{ print: `Claude AI usage limit reached|${reset}` }, { exit: 1 }] });
    const r = await run('tune-revise');
    expect(r.result).toBe('limited');
    const [p] = await rulesProposals();
    expect(p!.id).toBe(id);
    expect(p!.revision).toMatchObject({ state: 'queued' });
    expect(p!.revision!.note).toMatch(/^Out of Claude usage until \d{1,2}:\d{2} [AP]M, will retry then$/);
    expect(Date.parse(p!.revision!.until!)).toBe(Date.parse(rig.status.read().backoff.claude!.until));
    expect(p!.thread).toHaveLength(1);
    // not claimable before then: the runner's queue says nothing is ready
    expect(await rig.svc.tuning.queue('runner')).toMatchObject({ queued: 0 });
    // after the reset
    await sql`UPDATE suggestions SET revision_until = now() - interval '1 minute' WHERE id = ${id}`;
    rig.status.update((s) => {
      s.backoff = {};
    });
    reviseScript(revisedOp(ev));
    expect((await run('tune-revise')).result).toBe('ok');
    expect((await rulesProposals())[0]!.revision!.state).toBe('none');
  });

  it('an agent that never answers, or exits with an error, shows "Could not revise" with a way to try again', async () => {
    const { id } = await proposalWithMessage();
    rig.script({ steps: [{ print: 'I thought about it.' }] });
    const r = await run('tune-revise');
    expect(r.result).toBe('error');
    expect((await rulesProposals())[0]!.revision).toMatchObject({ state: 'failed', note: 'The agent did not send a revised proposal' });
    await rig.svc.tuning.retry(id);
    rig.script({ steps: [{ print: 'boom' }, { exit: 2 }] });
    expect((await run('tune-revise')).result).toBe('error');
    expect((await rulesProposals())[0]!.revision!.state).toBe('failed');
  });

  it('a revision that breaks a guardrail is refused by the server, and the user is told it failed', async () => {
    const { ev } = await proposalWithMessage();
    const six = Array.from({ length: 6 }, (_, i) => ({ id: `new-${i + 1}`, text: `Rule ${i + 1}`, applies: ['all'], origin: 'tune' }));
    rig.script({
      steps: [
        {
          tool: 'revise_suggestion',
          file: 'claim.json:',
          args: {
            id: '${file.suggestionId}',
            op: { op: 'set_rules', baseVersion: 1, rules: [...SEED, ...six], changes: six.map((x) => ({ ruleId: x.id, kind: 'add', why: 'x', evidence: ev.slice(0, 3), source: 'decisions' })) },
            reply: 'More rules.',
          },
        },
      ],
    });
    expect((await run('tune-revise')).result).toBe('error');
    const [p] = await rulesProposals();
    expect(p!.revision!.state).toBe('failed');
    expect((p!.op as { rules: unknown[] }).rules).toHaveLength(5); // the proposal is as it was
  });

  it('rules asked for in a message become you-asked and the next weekly run cannot change them', async () => {
    const { id } = await proposalWithMessage('Add: no more than one project a week');
    const ask = { id: 'new-1', text: 'At most one new project a week.', applies: ['extract'], origin: 'you-asked' };
    rig.script({
      steps: [
        {
          tool: 'revise_suggestion',
          file: 'claim.json:',
          args: {
            id: '${file.suggestionId}',
            op: { op: 'set_rules', baseVersion: 1, rules: [...SEED, ask], changes: [{ ruleId: 'new-1', kind: 'add', why: 'You asked for it', evidence: [], source: 'message' }] },
            reply: 'Added.',
          },
        },
      ],
    });
    expect((await run('tune-revise')).result).toBe('ok');
    await rig.svc.suggestions.approve(id);
    expect((await rig.svc.rules.state()).rules.at(-1)).toMatchObject({ id: 'r5', origin: 'you-asked' });
    // next week
    const ev = await decide('dismissed', 12);
    const cur = (await rig.svc.rules.state()).rules.map(rule);
    weekly({ rules: cur.map((x) => (x.id === 'r5' ? { ...x, text: 'Tuner rewrite.' } : x)), changes: [{ ruleId: 'r5', kind: 'edit', why: 'x', evidence: ev.slice(0, 3) }] });
    const r = await run('tune');
    expect(r.result).toBe('error');
    expect(r.message).toMatch(/written or asked for by the user/);
    // removing it is just as locked
    weekly({ rules: cur.filter((x) => x.id !== 'r5'), changes: [{ ruleId: 'r5', kind: 'remove', why: 'x', evidence: ev.slice(0, 3) }] });
    expect((await run('tune')).message).toMatch(/written or asked for by the user/);
  });

  it('is idle with no message waiting (no CLI run)', async () => {
    const r = await run('tune-revise');
    expect(r).toEqual({ result: 'idle', message: 'no message waiting' });
    expect(rig.invocations()).toHaveLength(0);
  });
});

describe('what the other jobs do with the rules', () => {
  it('links reads the rules for its job into the prompt, and logs what the server refused', async () => {
    await activateSeed();
    const since = new Date(Date.now() - 1000).toISOString();
    rig.status.update((s) => {
      s.jobs.links = { lastStartedAt: since, lastFinishedAt: since, result: 'ok', message: '', durationMs: 0, cliRuns: 0, lastOkAt: since };
    });
    const a = await rig.svc.nodes.create({ kind: 'note', title: 'Voice clip latency numbers', parentId: seedId('spotter') }, 'you');
    const b = await rig.svc.nodes.create({ kind: 'task', title: 'Measure clip latency on the sim rig', parentId: seedId('spotter') }, 'you');
    // the user already dismissed this very link once
    const link = { op: 'link' as const, link: { src: a.node.id, dst: b.node.id, kind: 'supports' as const } };
    const first = await rig.svc.suggestions.propose({ op: link, reason: 'r' }, 'runner');
    await rig.svc.suggestions.dismiss(first.id);
    const logs: string[] = [];
    rig.script({ runs: [{ steps: [{ tool: 'link', args: { src: a.node.id, dst: b.node.id, kind: 'supports', reason: 'Same topic' } }] }, { steps: [] }] });
    await runJob('links', { config: rig.cfg, status: rig.status, jobs: JOBS, log: (l) => logs.push(l) });
    const prompt = rig.invocations()[0]!.prompt;
    expect(prompt).toMatch(/## Learned from the user's approvals \(v1\)/);
    expect(prompt).toContain('Never propose again something you dismissed.'); // rule 4 applies to every job
    expect(prompt).not.toContain('A new place only for a multi-session project'); // an extract-only rule
    // the same link was refused by the server's filter and counted in the log
    expect(await rulesProposals()).toHaveLength(0);
    expect((await rig.svc.suggestions.list('pending')).suggestions.filter((s) => s.op.op === 'link' && s.createdBy === 'runner')).toHaveLength(0);
    expect(logs.join('\n')).toMatch(/the server refused 1 proposals/);
  }, 120_000);

  it('with no rules yet a job adds nothing to its prompt', async () => {
    const since = new Date(Date.now() - 1000).toISOString();
    rig.status.update((s) => {
      s.jobs.links = { lastStartedAt: since, lastFinishedAt: since, result: 'ok', message: '', durationMs: 0, cliRuns: 0, lastOkAt: since };
    });
    await rig.svc.nodes.create({ kind: 'note', title: 'Something changed', parentId: seedId('spotter') }, 'you');
    rig.script({ steps: [] });
    await run('links');
    expect(rig.invocations()[0]!.prompt).not.toMatch(/Learned from/);
  }, 120_000);
});

describe('the schedule and the wake-up call', () => {
  const cfg = () => loadConfig({ HOME: '/tmp/x' });
  const status = (j: Record<string, unknown> = {}) => ({ jobs: j }) as never;

  it('tune is OFF unless RUNNER_ENABLE_TUNE=true; tune-revise is on', () => {
    expect(cfg().disabled.has('tune')).toBe(true);
    expect(cfg().disabled.has('tune-revise')).toBe(false);
    expect(loadConfig({ RUNNER_ENABLE_TUNE: 'true' }).disabled.has('tune')).toBe(false);
    expect(isDue('tune', status(), new Date(2026, 11, 17, 5, 0), cfg())).toBe(false); // disabled, even when a week is due
    expect(cfg().schedule.tuneAt).toBe('thu 04:15');
    expect(loadConfig({ RUNNER_TUNE_AT: 'fri 06:00' }).schedule.tuneAt).toBe('fri 06:00');
  });

  it('lastWeekSlot is the latest Thursday 04:15 that has passed', () => {
    const at = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`;
    expect(at(lastWeekSlot(new Date(2026, 11, 17, 5, 0), 'thu 04:15'))).toBe('2026-12-17 4:15');
    expect(at(lastWeekSlot(new Date(2026, 11, 17, 3, 0), 'thu 04:15'))).toBe('2026-12-10 4:15');
    expect(at(lastWeekSlot(new Date(2026, 11, 16, 20, 0), 'thu 04:15'))).toBe('2026-12-10 4:15');
    expect(at(lastWeekSlot(new Date(2026, 11, 20, 12, 0), 'thu 04:15'))).toBe('2026-12-17 4:15');
  });

  it('runs once a week, retries once an hour after an error, and never in between', () => {
    const on = loadConfig({ RUNNER_ENABLE_TUNE: 'true' });
    const slot = new Date(2026, 11, 17, 4, 15).getTime();
    const ran = (at: number, result: string) => status({ tune: { lastStartedAt: new Date(at).toISOString(), result } });
    expect(isDue('tune', status(), new Date(2026, 11, 17, 4, 16), on)).toBe(true);
    expect(isDue('tune', ran(slot + 60_000, 'ok'), new Date(2026, 11, 17, 9, 0), on)).toBe(false);
    expect(isDue('tune', ran(slot + 60_000, 'ok'), new Date(2026, 11, 24, 4, 16), on)).toBe(true); // next week
    // an error at 04:16: not due at once, due an hour later, once
    expect(isDue('tune', ran(slot + 60_000, 'error'), new Date(2026, 11, 17, 4, 30), on)).toBe(false);
    expect(isDue('tune', ran(slot + 60_000, 'error'), new Date(2026, 11, 17, 5, 17), on)).toBe(true);
    expect(isDue('tune', ran(slot + 62 * 60_000, 'limited'), new Date(2026, 11, 17, 9, 0), on)).toBe(false); // the retry failed too
    expect(isDue('tune-revise', status(), new Date(2026, 11, 17, 9, 0), on)).toBe(false); // never on a timer
  });

  it('a waiting message runs first, and a kick during a tick looks again at its end', async () => {
    const only = { ...cfg(), disabled: new Set(JOB_NAMES.filter((j) => j !== 'tune-revise')) };
    const runs: string[] = [];
    let waiting = true;
    let release: () => void = () => undefined;
    const sched = startScheduler({
      cfg: only,
      read: () => status(),
      heartbeat: () => undefined,
      run: async (job) => {
        runs.push(job);
        waiting = false;
        if (runs.length === 1) await new Promise<void>((ok) => (release = ok));
      },
      reviseWaiting: async () => waiting,
      tickMs: 3_600_000,
    });
    await vi.waitFor(() => expect(runs).toEqual(['tune-revise']));
    waiting = true;
    sched.kick(); // during the first run: remembered
    expect(runs).toHaveLength(1);
    release();
    await vi.waitFor(() => expect(runs).toEqual(['tune-revise', 'tune-revise']));
    waiting = false;
    sched.kick();
    await new Promise((ok) => setTimeout(ok, 50));
    expect(runs).toHaveLength(2); // nothing waits: nothing runs
    await sched.stop();
  });

  it('POST /kick on the internal endpoint wakes the scheduler (right secret, known job only)', async () => {
    rig.cfg.ask = { ...rig.cfg.ask, secret: 'test-secret', port: 0, host: '127.0.0.1' };
    const kicked: string[] = [];
    const ask = startAskServer({ cfg: rig.cfg, status: rig.status, log: () => undefined, onKick: (j) => kicked.push(j), port: 0 });
    const port = await ask.ready;
    const post = (body: unknown, secret: string | null) =>
      fetch(`http://127.0.0.1:${port}/kick`, { method: 'POST', headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify(body) });
    try {
      expect((await post({ job: 'tune-revise' }, null)).status).toBe(401);
      expect((await post({ job: 'tune-revise' }, 'wrong')).status).toBe(401);
      expect((await post({ job: 'assets' }, 'test-secret')).status).toBe(400);
      expect((await post({}, 'test-secret')).status).toBe(400);
      expect(kicked).toEqual([]);
      const ok = await post({ job: 'tune-revise' }, 'test-secret');
      expect(ok.status).toBe(202);
      expect(kicked).toEqual(['tune-revise']);
    } finally {
      await ask.close();
    }
  });
});
