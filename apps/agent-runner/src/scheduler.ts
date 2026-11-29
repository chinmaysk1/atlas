// The schedule: assets every 30 min, extract every 15 min (both only call a CLI when there is work),
// canvas every 6 h, links nightly at a set local time. One tick a minute; due jobs run one after another.
import { JOB_NAMES, type JobName, type RunnerConfig } from './config';
import type { Status } from './status';

const MIN = 60_000;

/** Today's (or yesterday's, if not reached yet) HH:MM in local time. */
export function lastSlot(now: Date, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h ?? 3, m ?? 30, 0, 0);
  if (d.getTime() > now.getTime()) d.setDate(d.getDate() - 1);
  return d;
}

export function isDue(job: JobName, s: Status, now: Date, cfg: RunnerConfig): boolean {
  if (cfg.disabled.has(job)) return false;
  const j = s.jobs[job];
  const last = j?.lastStartedAt ? Date.parse(j.lastStartedAt) : 0;
  const since = now.getTime() - last;
  // a run that stopped on a limit or an error is retried after an hour at most
  const retry = (j?.result === 'limited' || j?.result === 'error') && since >= 60 * MIN;
  switch (job) {
    case 'assets':
      return since >= cfg.schedule.assetsEveryMin * MIN;
    case 'extract':
      return since >= cfg.schedule.extractEveryMin * MIN;
    case 'canvas':
      return since >= cfg.schedule.canvasEveryHours * 60 * MIN || retry;
    case 'links':
      return last < lastSlot(now, cfg.schedule.linksAt).getTime() || retry;
    case 'describe':
      return since >= cfg.schedule.describeEveryMin * MIN;
  }
}

/** Due jobs in priority order (assets first: they are what the user sees on the map). */
export function dueJobs(s: Status, now: Date, cfg: RunnerConfig): JobName[] {
  return JOB_NAMES.filter((j) => isDue(j, s, now, cfg));
}

export interface Scheduler {
  stop(): Promise<void>;
}

/** Ticks every `tickMs`: heartbeat, then each due job in turn (never two at once). */
export function startScheduler(opts: {
  cfg: RunnerConfig;
  read: () => Status;
  heartbeat: () => void;
  run: (job: JobName) => Promise<unknown>;
  now?: () => Date;
  tickMs?: number;
}): Scheduler {
  const now = opts.now ?? (() => new Date());
  let stopped = false;
  let busy: Promise<void> | null = null;
  const tick = async () => {
    opts.heartbeat();
    for (const job of dueJobs(opts.read(), now(), opts.cfg)) {
      if (stopped) break;
      await opts.run(job);
      opts.heartbeat();
    }
  };
  const fire = () => {
    if (busy || stopped) return;
    busy = tick()
      .catch((e) => console.error('[runner] tick failed', e))
      .finally(() => {
        busy = null;
      });
  };
  fire();
  const timer = setInterval(fire, opts.tickMs ?? MIN);
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await busy;
    },
  };
}
