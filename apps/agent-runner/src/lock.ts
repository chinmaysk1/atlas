// One job at a time: an exclusive lock file (<state>/job.lock) shared by the daemon and manual runs.
// A lock left behind by a dead process, or older than the stale age, is taken over.
import { openSync, closeSync, readFileSync, unlinkSync, writeSync } from 'node:fs';

export interface LockInfo {
  pid: number;
  job: string;
  at: string;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readLock(file: string): LockInfo | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as LockInfo;
  } catch {
    return null;
  }
}

/** Takes the lock, or returns null (with who holds it) when another live job has it. */
export function acquireLock(
  file: string,
  job: string,
  staleMs: number,
  now: () => Date = () => new Date(),
): { release: () => void } | { heldBy: LockInfo } {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(file, 'wx');
      writeSync(fd, JSON.stringify({ pid: process.pid, job, at: now().toISOString() } satisfies LockInfo));
      closeSync(fd);
      let released = false;
      return {
        release: () => {
          if (released) return;
          released = true;
          const cur = readLock(file);
          if (cur && cur.pid === process.pid && cur.job === job) {
            try {
              unlinkSync(file);
            } catch {
              /* already gone */
            }
          }
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const cur = readLock(file);
      const stale = !cur || !alive(cur.pid) || now().getTime() - Date.parse(cur.at) > staleMs;
      if (!stale) return { heldBy: cur };
      try {
        unlinkSync(file);
      } catch {
        /* someone else took it over first */
      }
    }
  }
  return { heldBy: readLock(file) ?? { pid: 0, job: 'unknown', at: now().toISOString() } };
}
