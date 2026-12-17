// The schedule: assets every 30 min, extract every 15 min (both only call a CLI when there is work),
// canvas every 6 h, links nightly at a set local time, the rules review (tune) weekly (off until enabled), and a
// Propose message on a rules proposal (tune-revise) as soon as one waits. One tick a minute; due jobs run one after another.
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

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** The most recent "thu 04:15" (a weekday and a local time) that is not after `now`. */
export function lastWeekSlot(now: Date, spec: string): Date {
  const m = /^\s*([a-z]{3})[a-z]*\s+(\d{1,2}:\d{2})\s*$/i.exec(spec);
  const day = Math.max(0, DAYS.indexOf((m?.[1] ?? 'thu').toLowerCase()));
  const d = lastSlot(now, m?.[2] ?? '04:15');
  d.setDate(d.getDate() - ((d.getDay() - day + 7) % 7));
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
    case 'tune': {
      // weekly; after an error or a limit one retry an hour later, then wait for the next week
      const slot = lastWeekSlot(now, cfg.schedule.tuneAt).getTime();
      return last < slot || (retry && last < slot + 60 * MIN);
    }
    case 'tune-revise':
      return false; // not on a timer: the scheduler runs it when a message waits (see startScheduler)
  }
}

/** Due jobs in priority order (assets first: they are what the user sees on the map). */
export function dueJobs(s: Status, now: Date, cfg: RunnerConfig): JobName[] {
  return JOB_NAMES.filter((j) => isDue(j, s, now, cfg));
}

export interface Scheduler {
  stop(): Promise<void>;
  /** Something changed (the server kicked the runner): look now instead of at the next tick. */
  kick(): void;
}

/** Ticks every `tickMs`: heartbeat, then each due job in turn (never two at once). */
export function startScheduler(opts: {
  cfg: RunnerConfig;
  read: () => Status;
  heartbeat: () => void;
  run: (job: JobName) => Promise<unknown>;
  /** Is a Propose message waiting for the tuner? (asked every tick and when kicked) */
  reviseWaiting?: () => Promise<boolean>;
  now?: () => Date;
  tickMs?: number;
}): Scheduler {
  const now = opts.now ?? (() => new Date());
  let stopped = false;
  let busy: Promise<void> | null = null;
  let again = false;
  const tick = async () => {
    opts.heartbeat();
    // a message to the rules tuner goes first (the user is waiting); it takes the job lock like any job
    if (!opts.cfg.disabled.has('tune-revise') && opts.reviseWaiting && (await opts.reviseWaiting().catch(() => false))) {
      await opts.run('tune-revise');
      opts.heartbeat();
    }
    for (const job of dueJobs(opts.read(), now(), opts.cfg)) {
      if (stopped) break;
      await opts.run(job);
      opts.heartbeat();
    }
  };
  const fire = (urgent = false) => {
    if (stopped) return;
    if (busy) {
      if (urgent) again = true; // a kick: look again as soon as this tick ends
      return;
    }
    again = false;
    busy = tick()
      .catch((e) => console.error('[runner] tick failed', e))
      .finally(() => {
        busy = null;
        if (again && !stopped) fire(true);
      });
  };
  fire();
  const timer = setInterval(() => fire(), opts.tickMs ?? MIN);
  return {
    kick: () => fire(true),
    async stop() {
      stopped = true;
      clearInterval(timer);
      await busy;
    },
  };
}
