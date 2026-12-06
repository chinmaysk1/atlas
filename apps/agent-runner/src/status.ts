// The status file (<state>/status.json): the runner's small persistent state, and what health tooling reads.
// Writes are read-modify-write, synchronous and atomic (temp file + rename), so the daemon and a manual
// `run` in the same container never leave a half-written file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CliName, JobName } from './config';

export type JobResult = 'ok' | 'idle' | 'skipped' | 'limited' | 'error';

export interface JobStatus {
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  result: JobResult | null;
  message: string;
  durationMs: number;
  /** CLI runs this job made in its last run. */
  cliRuns: number;
  lastOkAt: string | null;
  /** Tier and Claude model of the last CLI run, e.g. "high:opus". */
  model?: string;
}

export interface Backoff {
  until: string;
  /** Consecutive usage-limit hits (the wait doubles each time). */
  strikes: number;
  reason: string;
}

export interface Status {
  version: 1;
  updatedAt: string;
  daemon: { pid: number; startedAt: string; heartbeatAt: string } | null;
  running: { job: JobName; cli: CliName | null; startedAt: string; pid: number } | null;
  cap: { day: string; used: number; limit: number };
  backoff: Partial<Record<CliName, Backoff>>;
  jobs: Partial<Record<JobName, JobStatus>>;
  /** Canvas refs already handed to an agent (so a skipped announcement is not sent again). */
  canvasSeen: string[];
  /** describe: runs that ended without a usable result, per attachment id (two strikes and it is marked failed). */
  describeTries: Record<string, number>;
  /** AI mode: the last question (it never counts against the cap). */
  ask?: { lastAt: string; cli: CliName | null; result: 'ok' | 'limit' | 'failed' | 'cancelled'; ms: number };
}

export const emptyJob = (): JobStatus => ({
  lastStartedAt: null,
  lastFinishedAt: null,
  result: null,
  message: '',
  durationMs: 0,
  cliRuns: 0,
  lastOkAt: null,
});

const empty = (limit: number): Status => ({
  version: 1,
  updatedAt: new Date(0).toISOString(),
  daemon: null,
  running: null,
  cap: { day: '', used: 0, limit },
  backoff: {},
  jobs: {},
  canvasSeen: [],
  describeTries: {},
});

export class StatusStore {
  readonly file: string;
  constructor(
    readonly dir: string,
    private capLimit: number,
    private now: () => Date = () => new Date(),
  ) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'status.json');
  }

  read(): Status {
    if (!existsSync(this.file)) return empty(this.capLimit);
    try {
      const s = JSON.parse(readFileSync(this.file, 'utf8')) as Status;
      return { ...empty(this.capLimit), ...s, cap: { ...s.cap, limit: this.capLimit } };
    } catch {
      return empty(this.capLimit);
    }
  }

  update(fn: (s: Status) => void): Status {
    const s = this.read();
    fn(s);
    s.updatedAt = this.now().toISOString();
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
    renameSync(tmp, this.file);
    return s;
  }

  job(s: Status, name: JobName): JobStatus {
    return (s.jobs[name] ??= emptyJob());
  }
}
