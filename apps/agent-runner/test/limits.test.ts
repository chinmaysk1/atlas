// Lock, daily cap, usage-limit back-off and the schedule: pure logic plus the runner with the fake CLI
// (no Atlas server needed: the MCP client is stubbed).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig, type RunnerConfig } from '../src/config';
import { backoffMs, capDay, detectLimit, parseReset } from '../src/limits';
import { acquireLock } from '../src/lock';
import type { Atlas } from '../src/mcp';
import { runJob, type JobFn } from '../src/runner';
import { dueJobs, isDue, lastSlot } from '../src/scheduler';
import { StatusStore, type Status } from '../src/status';
import { FAKE_CLI } from './fake';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'atlas-limits-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

describe('usage-limit detection', () => {
  const now = new Date('2026-11-28T10:00:00');
  it('recognises the CLIs’ limit messages and reads the reset time', () => {
    const c = detectLimit('Claude AI usage limit reached|1796500000', 1, now)!;
    expect(c.kind).toBe('usage');
    expect(c.resetAt?.getTime()).toBe(1796500000 * 1000);
    const c2 = detectLimit("5-hour limit reached ∙ resets 3pm", 1, now)!;
    expect(c2.resetAt?.getHours()).toBe(15);
    expect(c2.resetAt!.getTime()).toBeGreaterThan(now.getTime());
    const x = detectLimit("■ You've hit your usage limit. Upgrade to Pro, or try again in 2 hours 13 minutes.", 1, now)!;
    expect(x.kind).toBe('usage');
    expect(x.resetAt!.getTime() - now.getTime()).toBe((2 * 60 + 13) * 60_000);
    expect(detectLimit('stream error: 429 Too Many Requests', 1, now)?.kind).toBe('usage');
  });
  it('loose words only count when the CLI failed; login problems are their own kind', () => {
    expect(detectLimit('I added a rate limit to the login route.', 0, now)).toBeNull();
    expect(detectLimit('Proposed 3 links. Done.', 0, now)).toBeNull();
    expect(detectLimit('Error: Not logged in. Please run `claude login`', 1, now)?.kind).toBe('auth');
    // the real messages (checked against the CLIs in the runner image, not logged in)
    expect(detectLimit('Not logged in · Please run /login', 1, now)?.kind).toBe('auth');
    expect(detectLimit('ERROR: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses', 1, now)?.kind).toBe('auth');
  });
  it('parses "resets 9:30am" as the next such time', () => {
    const r = parseReset('resets 9:30am', now)!;
    expect([r.getDate(), r.getHours(), r.getMinutes()]).toEqual([29, 9, 30]);
  });
  it('backs off exponentially up to the max', () => {
    const base = 30 * 60_000, max = 8 * 3_600_000;
    expect([1, 2, 3, 4, 5, 6, 9].map((s) => backoffMs(s, base, max) / 60_000)).toEqual([30, 60, 120, 240, 480, 480, 480]);
  });
  it('the cap day can start at a set hour', () => {
    expect(capDay(new Date('2026-11-28T02:00:00'), 0)).toBe('2026-11-28');
    expect(capDay(new Date('2026-11-28T02:00:00'), 4)).toBe('2026-11-27');
  });
});

describe('lock', () => {
  it('one holder at a time; a dead holder’s lock is taken over; release frees it', () => {
    const file = join(tmp(), 'job.lock');
    const a = acquireLock(file, 'assets', 60_000);
    expect('release' in a).toBe(true);
    const b = acquireLock(file, 'links', 60_000);
    expect('heldBy' in b && b.heldBy.job).toBe('assets');
    (a as { release: () => void }).release();
    const c = acquireLock(file, 'links', 60_000);
    expect('release' in c).toBe(true);
    (c as { release: () => void }).release();
    // a lock from a process that no longer exists
    writeFileSync(file, JSON.stringify({ pid: 999_999_99, job: 'canvas', at: new Date().toISOString() }));
    const d = acquireLock(file, 'assets', 60_000);
    expect('release' in d).toBe(true);
    (d as { release: () => void }).release();
    // a live but ancient lock (stale age passed)
    writeFileSync(file, JSON.stringify({ pid: process.pid, job: 'canvas', at: new Date(Date.now() - 3_600_000).toISOString() }));
    expect('release' in acquireLock(file, 'assets', 60_000)).toBe(true);
  });
});

describe('schedule', () => {
  const cfg = loadConfig({});
  const status = (jobs: Status['jobs'] = {}): Status => ({ version: 1, updatedAt: '', daemon: null, running: null, cap: { day: '', used: 0, limit: 12 }, backoff: {}, jobs, canvasSeen: [], describeTries: {} });
  const job = (lastStartedAt: string, result: 'ok' | 'limited' | 'error' = 'ok') => ({ lastStartedAt, lastFinishedAt: lastStartedAt, result, message: '', durationMs: 0, cliRuns: 0, lastOkAt: null });
  it('everything is due on a fresh start', () => {
    expect(dueJobs(status(), new Date('2026-11-28T12:00:00'), cfg)).toEqual(['assets', 'canvas', 'extract', 'links']);
  });
  it('assets every 30 min, extract every 15, canvas every 6 h, links once a night at 03:30', () => {
    const now = new Date('2026-11-28T12:00:00');
    const s = status({
      assets: job('2026-11-28T11:40:00'),
      extract: job('2026-11-28T11:40:00'),
      canvas: job('2026-11-28T07:00:00'),
      links: job('2026-11-28T03:31:00'),
    });
    expect(dueJobs(s, now, cfg)).toEqual(['extract']);
    expect(isDue('assets', s, new Date('2026-11-28T12:10:00'), cfg)).toBe(true);
    expect(isDue('canvas', s, new Date('2026-11-28T13:00:00'), cfg)).toBe(true);
    expect(isDue('links', s, new Date('2026-11-29T03:29:00'), cfg)).toBe(false);
    expect(isDue('links', s, new Date('2026-11-29T03:30:00'), cfg)).toBe(true);
    expect(lastSlot(new Date('2026-11-28T01:00:00'), '03:30').getDate()).toBe(27);
  });
  it('a limited links run is retried after an hour, and disabled jobs never run', () => {
    const s = status({ links: job('2026-11-28T03:30:00', 'limited') });
    expect(isDue('links', s, new Date('2026-11-28T04:00:00'), cfg)).toBe(false);
    expect(isDue('links', s, new Date('2026-11-28T04:31:00'), cfg)).toBe(true);
    expect(isDue('assets', status(), new Date(), { ...cfg, disabled: new Set(['assets']) })).toBe(false);
  });
});

describe('runner: cap, back-off, fallback (fake CLI)', () => {
  const stubAtlas = async (): Promise<Atlas> => ({ call: async () => ({}) as never, close: async () => {} });
  function setup(over: Partial<RunnerConfig> = {}) {
    const root = tmp();
    const scriptFile = join(root, 'script.json');
    process.env.FAKE_CLI_SCRIPT = scriptFile;
    process.env.FAKE_CLI_LOG = join(root, 'cli.jsonl');
    const cfg: RunnerConfig = { ...loadConfig({ HOME: root }), stateDir: join(root, 'state'), workDir: join(root, 'work'), codexHome: join(root, 'codex'), bins: { claude: FAKE_CLI, codex: FAKE_CLI }, mcpToken: 'atl_x', ...over };
    const status = new StatusStore(cfg.stateDir, cfg.dailyCap);
    return { cfg, status, script: (s: unknown) => writeFileSync(scriptFile, JSON.stringify(s)), cwd: join(root, 'work') };
  }
  const invokeOnce: (n?: number) => JobFn = (n = 1) => async (ctx) => {
    let cli = '';
    for (let i = 0; i < n; i++) cli = (await ctx.invoke({ prompt: 'hi', cwd: join(ctx.config.workDir, String(i)), allowedTools: [] })).cli;
    return { result: 'ok', message: `used ${cli}` };
  };
  const jobs = (fn: JobFn) => ({ assets: fn, canvas: fn, extract: fn, links: fn, describe: fn });

  it('a usage limit backs that CLI off (to the stated reset) and the job falls through to the other CLI (only when its order lists one)', async () => {
    // scheduled jobs default to Claude only; the fall-through mechanism itself still works for an explicit order
    const both = ['claude', 'codex'] as const;
    const t = setup({ order: { assets: [...both], canvas: [...both], extract: [...both], links: [...both], describe: [...both] } });
    const reset = Date.parse('2026-11-28T12:00:00Z') / 1000; // two hours from "now"
    t.script({ claude: { steps: [{ print: `Claude AI usage limit reached|${reset}` }, { exit: 1 }] }, codex: { steps: [{ print: 'ok' }] } });
    const now = () => new Date('2026-11-28T10:00:00Z');
    const r = await runJob('extract', { config: t.cfg, status: t.status, jobs: jobs(invokeOnce()), connect: stubAtlas, now, log: () => {} });
    expect(r).toEqual({ result: 'ok', message: 'used codex' });
    const s = t.status.read();
    expect(s.backoff.claude?.strikes).toBe(1);
    expect(Date.parse(s.backoff.claude!.until)).toBe(reset * 1000 + 5 * 60_000);
    expect(s.cap.used).toBe(2);
    expect(s.jobs.extract).toMatchObject({ result: 'ok', cliRuns: 2 });
    // next run: claude is still backing off, so codex goes first without trying claude
    const r2 = await runJob('extract', { config: t.cfg, status: t.status, jobs: jobs(invokeOnce()), connect: stubAtlas, now, log: () => {} });
    expect(r2.message).toBe('used codex');
    expect(t.status.read().cap.used).toBe(3);
  });

  it('every CLI limited → the job stops as "limited"; strikes double the wait without a stated reset', async () => {
    const t = setup({ order: { assets: ['claude'], canvas: ['claude'], extract: ['claude'], links: ['claude'], describe: ['claude'] } });
    t.script({ steps: [{ print: 'Error: 429 Too Many Requests' }, { exit: 1 }] });
    let now = new Date('2026-11-28T10:00:00Z');
    const deps = { config: t.cfg, status: t.status, jobs: jobs(invokeOnce()), connect: stubAtlas, now: () => now, log: () => {} };
    expect((await runJob('links', deps)).result).toBe('limited');
    expect(Date.parse(t.status.read().backoff.claude!.until) - now.getTime()).toBe(30 * 60_000);
    expect((await runJob('links', deps)).message).toMatch(/backing off/); // no CLI started
    expect(t.status.read().cap.used).toBe(1);
    now = new Date(now.getTime() + 31 * 60_000);
    expect((await runJob('links', deps)).result).toBe('limited');
    expect(t.status.read().backoff.claude!.strikes).toBe(2);
    expect(Date.parse(t.status.read().backoff.claude!.until) - now.getTime()).toBe(60 * 60_000);
    // a clean run clears the back-off
    t.script({ steps: [{ print: 'fine' }] });
    now = new Date(now.getTime() + 61 * 60_000);
    expect((await runJob('links', deps)).result).toBe('ok');
    expect(t.status.read().backoff.claude).toBeUndefined();
  });

  it('a login problem backs off for 2 h but does not use up the daily cap', async () => {
    const t = setup({ order: { assets: ['claude'], canvas: ['claude'], extract: ['claude'], links: ['claude'], describe: ['claude'] } });
    t.script({ steps: [{ print: 'Not logged in · Please run /login' }, { exit: 1 }] });
    const now = new Date('2026-11-28T10:00:00Z');
    const r = await runJob('canvas', { config: t.cfg, status: t.status, jobs: jobs(invokeOnce()), connect: stubAtlas, now: () => now, log: () => {} });
    expect(r.result).toBe('limited');
    const s = t.status.read();
    expect(s.backoff.claude?.reason).toMatch(/^auth/);
    expect(Date.parse(s.backoff.claude!.until) - now.getTime()).toBe(2 * 3600_000);
    expect(s.cap.used).toBe(0);
    expect(s.jobs.canvas).toMatchObject({ cliRuns: 1 });
  });

  it('the daily cap stops further CLI runs until the next day', async () => {
    const t = setup({ dailyCap: 2 });
    t.status = new StatusStore(t.cfg.stateDir, 2);
    t.script({ steps: [{ print: 'fine' }] });
    let now = new Date('2026-11-28T10:00:00');
    const deps = () => ({ config: t.cfg, status: t.status, jobs: jobs(invokeOnce(3)), connect: stubAtlas, now: () => now, log: () => {} });
    const r = await runJob('assets', deps());
    expect(r.result).toBe('limited');
    expect(r.message).toMatch(/daily cap reached/);
    expect(t.status.read().cap).toMatchObject({ day: '2026-11-28', used: 2 });
    now = new Date('2026-11-29T00:05:00');
    t.script({ steps: [{ print: 'fine' }] });
    expect((await runJob('assets', { ...deps(), jobs: jobs(invokeOnce(1)) })).result).toBe('ok');
    expect(t.status.read().cap).toMatchObject({ day: '2026-11-29', used: 1 });
  });

  it('two jobs never run at once: the second is skipped while the first holds the lock', async () => {
    const t = setup();
    let release!: () => void;
    const slow: JobFn = () => new Promise((ok) => (release = () => ok({ result: 'ok', message: 'slow done' })));
    const first = runJob('assets', { config: t.cfg, status: t.status, jobs: jobs(slow), connect: stubAtlas, log: () => {} });
    await new Promise((r) => setTimeout(r, 50));
    expect(t.status.read().running?.job).toBe('assets');
    const second = await runJob('links', { config: t.cfg, status: t.status, jobs: jobs(slow), connect: stubAtlas, log: () => {} });
    expect(second.result).toBe('skipped');
    release();
    expect((await first).result).toBe('ok');
    expect(t.status.read().running).toBeNull();
  });

  it('passes each CLI only the atlas MCP server and the allowed tools', async () => {
    const t = setup();
    t.script({ steps: [{ print: 'fine' }] });
    await runJob('assets', { config: t.cfg, status: t.status, jobs: jobs(async (ctx) => {
      await ctx.invoke({ prompt: 'p', cwd: join(ctx.config.workDir, 'x'), allowedTools: ['mcp__atlas__search', 'Read'], addDirs: ['/kit'] });
      return { result: 'ok', message: '' };
    }), connect: stubAtlas, log: () => {} });
    const { readFileSync } = await import('node:fs');
    const inv = readFileSync(process.env.FAKE_CLI_LOG!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(inv[0].flavour).toBe('claude');
    expect(inv[0].argv).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config', '--permission-mode', 'dontAsk', '--allowedTools', 'mcp__atlas__search,Read', '--add-dir', '/kit']));
    const toml = (await import('node:fs')).existsSync(join(t.cfg.codexHome, 'config.toml'));
    expect(toml).toBe(false); // codex config is only written when codex runs
  });
});
