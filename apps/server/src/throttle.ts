import { sql as dsql } from 'drizzle-orm';
import type { Db } from './db';

const WINDOW = '15 minutes';
const LOCK = '15 minutes';

export const LIMITS = { user: 5, ip: 20, setup: 5, mcp: 20 } as const;

/** Seconds left on a lock for any of the keys, or 0. */
export async function lockedFor(db: Db, keys: string[]): Promise<number> {
  const rows = await db.execute<{ secs: number | null }>(dsql`
    SELECT COALESCE(MAX(EXTRACT(EPOCH FROM (locked_until - now()))), 0)::float AS secs
    FROM auth_throttle WHERE key IN (${dsql.join(keys.map((k) => dsql`${k}`), dsql`, `)}) AND locked_until > now()`);
  return Math.ceil(Number(rows[0]?.secs ?? 0));
}

export async function recordFailure(db: Db, key: string, limit: number): Promise<void> {
  await db.execute(dsql`
    INSERT INTO auth_throttle (key, failures, window_start, locked_until)
    VALUES (${key}, 1, now(), CASE WHEN ${limit} <= 1 THEN now() + ${LOCK}::interval ELSE NULL END)
    ON CONFLICT (key) DO UPDATE SET
      failures = CASE WHEN auth_throttle.window_start < now() - ${WINDOW}::interval
                      THEN 1 ELSE auth_throttle.failures + 1 END,
      window_start = CASE WHEN auth_throttle.window_start < now() - ${WINDOW}::interval
                          THEN now() ELSE auth_throttle.window_start END,
      locked_until = CASE
        WHEN (CASE WHEN auth_throttle.window_start < now() - ${WINDOW}::interval
                   THEN 1 ELSE auth_throttle.failures + 1 END) >= ${limit}
          THEN now() + ${LOCK}::interval
        WHEN auth_throttle.window_start < now() - ${WINDOW}::interval THEN NULL
        ELSE auth_throttle.locked_until END`);
}

export async function clearFailures(db: Db, key: string): Promise<void> {
  await db.execute(dsql`DELETE FROM auth_throttle WHERE key = ${key}`);
}

/** Cheap in-memory per-IP request limiter (any outcome), a first line before the DB lockout. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs = 60_000) {}
  allow(key: string): boolean {
    const now = Date.now();
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.max) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 5000) this.hits.clear();
    return true;
  }
}
