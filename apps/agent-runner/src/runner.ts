// Runs one job: takes the lock, gives the job an MCP client and a way to call a CLI (which enforces the
// daily cap and the per-CLI back-off), and records the outcome in the status file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAP_EXEMPT, PKG_DIR, orderOf, type CliName, type JobName, type RunnerConfig } from './config';
import { pickTier, type Tier } from './tiers';
import { runCli, type CliResult } from './cli';
import { backingOff, capLeft, clearBackoff, detectLimit, pickCli, recordLimit, useCap } from './limits';
import { acquireLock } from './lock';
import { connectAtlas, type Atlas } from './mcp';
import type { JobResult, StatusStore } from './status';

/** No CLI may run now: the cap is used up or every allowed CLI is backing off. The job stops cleanly. */
export class LimitedError extends Error {}

export interface InvokeOptions {
  prompt: string;
  cwd: string;
  allowedTools: string[];
  codexSandbox?: string;
  /** The child gets no Atlas credentials or MCP endpoint, and its output is kept out of the log. */
  isolated?: boolean;
  addDirs?: string[];
  /** Model tier for this run (default: medium). */
  tier?: Tier;
  /** Claude --effort (low|medium|high|xhigh|max). */
  effort?: string;
}

export interface InvokeResult extends CliResult {
  cli: CliName;
  ok: boolean;
}

export interface JobContext {
  config: RunnerConfig;
  atlas: Atlas;
  now: () => Date;
  log: (msg: string, extra?: Record<string, unknown>) => void;
  /** Throws LimitedError if no CLI could run now (check before claiming work). */
  ensureCli(): void;
  /** Runs the job's CLI (falls through to the next allowed CLI on a limit hit). Throws LimitedError. */
  invoke(opts: InvokeOptions): Promise<InvokeResult>;
  status: StatusStore;
  /** How the job's previous run ended (null if never), for tier escalation. */
  prevResult: JobResult | null;
  /** The tier for this run given the workload size (see tiers.ts). */
  tierFor(size?: number): Tier;
  /** `run <job> --dry-run`: show what would be filed and file nothing (only the tuner looks at this). */
  dryRun: boolean;
}

export interface JobOutcome {
  result: Exclude<JobResult, 'skipped' | 'limited'>;
  message: string;
}

export type JobFn = (ctx: JobContext) => Promise<JobOutcome>;

export interface RunnerDeps {
  config: RunnerConfig;
  status: StatusStore;
  jobs: Partial<Record<JobName, JobFn>>;
  now?: () => Date;
  log?: (line: string) => void;
  connect?: (cfg: RunnerConfig) => Promise<Atlas>;
  dryRun?: boolean;
}

export function logLine(job: string, msg: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ t: new Date().toISOString(), job, msg, ...extra });
}

/** A prompt file from prompts/, with {{name}} filled in. */
export function prompt(name: string, vars: Record<string, string | number>): string {
  const text = readFileSync(join(PKG_DIR, 'prompts', `${name}.md`), 'utf8');
  return text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{{${k}}}`));
}

export async function runJob(name: JobName, deps: RunnerDeps): Promise<{ result: JobResult; message: string }> {
  const { config, status } = deps;
  const now = deps.now ?? (() => new Date());
  const out = deps.log ?? ((l: string) => console.log(l));
  const log = (msg: string, extra?: Record<string, unknown>) => out(logLine(name, msg, extra));
  const started = now();

  const lock = acquireLock(join(config.stateDir, 'job.lock'), name, config.jobTimeoutMs + 10 * 60_000, now);
  if ('heldBy' in lock) {
    const message = `another job is running (${lock.heldBy.job}, pid ${lock.heldBy.pid})`;
    log(message);
    return { result: 'skipped', message };
  }

  const prevResult = status.read().jobs[name]?.result ?? null;
  let cliRuns = 0;
  status.update((s) => {
    s.running = { job: name, cli: null, startedAt: started.toISOString(), pid: process.pid };
    const j = status.job(s, name);
    j.lastStartedAt = started.toISOString();
  });

  const finish = (result: JobResult, message: string) => {
    const end = now();
    status.update((s) => {
      s.running = null;
      const j = status.job(s, name);
      j.lastFinishedAt = end.toISOString();
      j.result = result;
      j.message = message.slice(0, 500);
      j.durationMs = end.getTime() - started.getTime();
      j.cliRuns = cliRuns;
      if (result === 'ok' || result === 'idle') j.lastOkAt = end.toISOString();
    });
    log(`done: ${result}`, { message: message.slice(0, 300), cliRuns, ms: end.getTime() - started.getTime() });
    return { result, message };
  };

  const order = orderOf(config, name);
  // a job the user is waiting for (a Propose message) is not held back by, or counted in, the daily cap
  const capped = !CAP_EXEMPT.has(name);
  const whyLimited = () => {
    const s = status.read();
    if (capped && capLeft(s, now(), config.capResetHour) <= 0) return `daily cap reached (${s.cap.limit} CLI runs)`;
    const waits = order.map((c) => `${c} until ${s.backoff[c]?.until ?? '?'}`);
    return `every CLI is backing off (${waits.join(', ')})`;
  };

  let atlas: Atlas | null = null;
  try {
    atlas = await (deps.connect ?? ((c) => connectAtlas(c.mcpUrl, c.mcpToken)))(config);
    const ctx: JobContext = {
      config,
      atlas,
      now,
      log,
      status,
      prevResult,
      dryRun: deps.dryRun ?? false,
      tierFor: (size = 0) => pickTier(name, size, prevResult),
      ensureCli() {
        const s = status.read();
        if ((capped && capLeft(s, now(), config.capResetHour) <= 0) || !pickCli(order, s, now())) throw new LimitedError(whyLimited());
      },
      async invoke(opts) {
        const tried = new Set<CliName>();
        for (;;) {
          const s = status.read();
          if (capped && capLeft(s, now(), config.capResetHour) <= 0) throw new LimitedError(whyLimited());
          const cli = pickCli(order, s, now(), tried);
          if (!cli) throw new LimitedError(whyLimited());
          tried.add(cli);
          status.update((st) => {
            if (capped) useCap(st, now(), config.capResetHour);
            if (st.running) st.running.cli = cli;
          });
          cliRuns++;
          const tier = opts.tier ?? 'medium';
          const model = cli === 'claude' ? (config.models.claude ?? config.tierModels[tier]) : undefined;
          if (model) status.update((st) => void (status.job(st, name).model = `${tier}:${model}`));
          log(`starting ${cli}`, { cwd: opts.cwd, tier, ...(model ? { model } : {}) });
          const r = await runCli(config, { cli, ...opts, ...(model ? { model } : {}) }, (line) => {
            if (!opts.isolated) log(`${cli}> ${line}`);
          });
          const hit = detectLimit(r.output, r.code, now());
          if (hit) {
            let until = '';
            status.update((st) => {
              until = recordLimit(st, cli, hit, now(), config.backoffBaseMs, config.backoffMaxMs).toISOString();
              // a CLI that is not logged in spent no quota: give the cap run back
              if (hit.kind === 'auth' && capped) st.cap.used = Math.max(0, st.cap.used - 1);
            });
            log(`${cli} hit a ${hit.kind === 'auth' ? 'login problem' : 'usage limit'}; backing off until ${until}`, opts.isolated ? {} : { line: hit.line });
            continue; // the next allowed CLI, if any
          }
          if (r.code === 0) status.update((st) => clearBackoff(st, cli));
          log(`${cli} exited`, { code: r.code, timedOut: r.timedOut, ms: r.durationMs });
          return { ...r, cli, ok: r.code === 0 && !r.timedOut };
        }
      },
    };
    const job = deps.jobs[name];
    if (!job) throw new Error(`no job named ${name}`);
    const res = await job(ctx);
    return finish(res.result, res.message);
  } catch (e) {
    if (e instanceof LimitedError) return finish('limited', e.message);
    log('failed', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    return finish('error', e instanceof Error ? e.message : String(e));
  } finally {
    await atlas?.close().catch(() => {});
    lock.release();
  }
}

/** True if at least one of the job's CLIs could run now (used by the scheduler to skip, not to block). */
export function cliAvailable(cfg: RunnerConfig, s: ReturnType<StatusStore['read']>, job: JobName, now: Date): boolean {
  return (CAP_EXEMPT.has(job) || capLeft(s, now, cfg.capResetHour) > 0) && orderOf(cfg, job).some((c) => !backingOff(s, c, now));
}
