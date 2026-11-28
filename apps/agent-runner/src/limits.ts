// Protecting the user's subscription windows: a daily cap on CLI runs, and exponential back-off per CLI
// when one prints a usage-limit message (or a login problem).
import type { CliName } from './config';
import type { Status } from './status';

export interface LimitHit {
  kind: 'usage' | 'auth';
  /** When the CLI said the limit resets, if it said. */
  resetAt: Date | null;
  line: string;
}

// Messages the CLIs print when a subscription window is used up. Specific enough to match on any exit code.
const USAGE_STRICT = [
  /claude ai usage limit reached/i,
  /\b(5-hour|five-hour|weekly|opus|session) limit reached/i,
  /you'?ve (hit|reached) your (usage )?limit/i,
  /usage[_ ]limit[_ ]reached/i,
  /you'?ve hit your usage limit/i,
];
// Looser, only trusted when the CLI also failed.
const USAGE_LOOSE = [/rate[_ ]limit/i, /too many requests/i, /\b429\b/, /quota exceeded/i, /usage limit/i, /limit reached/i];
const AUTH = [
  /not logged in/i,
  /please (run )?[`'"]?(claude|codex) login/i,
  /invalid (api key|bearer token)/i,
  /oauth token (has )?expired/i,
  /authentication[_ ]error/i,
  /\b401\b.*unauthori[sz]ed/i,
  /login required/i,
];

function lineOf(text: string, re: RegExp): string {
  const m = re.exec(text);
  if (!m) return '';
  const start = text.lastIndexOf('\n', m.index) + 1;
  const end = text.indexOf('\n', m.index);
  return text.slice(start, end < 0 ? undefined : end).trim().slice(0, 300);
}

/** Reads a reset time from a limit message: a unix epoch (`|1735689600`), "resets 3pm", "try again in 2 hours 5 minutes", "try again at 3:05 PM". Local time = the process TZ. */
export function parseReset(text: string, now: Date): Date | null {
  const epoch = /\|\s*(\d{10})\b/.exec(text);
  if (epoch) return new Date(Number(epoch[1]) * 1000);
  const rel = /(?:in|after)\s+(\d+)\s*(hours?|hrs?|h|minutes?|mins?|m)\b(?:,?\s*(?:and\s*)?(\d+)\s*(?:minutes?|mins?|m)\b)?/i.exec(text);
  if (rel) {
    const hours = /^h/i.test(rel[2]!);
    const mins = hours ? Number(rel[1]) * 60 + Number(rel[3] ?? 0) : Number(rel[1]);
    return new Date(now.getTime() + mins * 60_000);
  }
  const at = /(?:resets?|again at|available at|until)\s*(?:at\s*)?(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)/i.exec(text);
  if (at) {
    let h = Number(at[1]) % 12;
    if (/^p/i.test(at[3]!)) h += 12;
    const d = new Date(now);
    d.setHours(h, Number(at[2] ?? 0), 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    return d;
  }
  return null;
}

/** Looks at a CLI's output for a usage-limit or login problem. */
export function detectLimit(output: string, exitCode: number | null, now: Date): LimitHit | null {
  const tail = output.slice(-6000);
  for (const re of AUTH) if (exitCode !== 0 && re.test(tail)) return { kind: 'auth', resetAt: null, line: lineOf(tail, re) };
  const pats = exitCode === 0 ? USAGE_STRICT : [...USAGE_STRICT, ...USAGE_LOOSE];
  for (const re of pats) {
    if (re.test(tail)) {
      const line = lineOf(tail, re);
      return { kind: 'usage', resetAt: parseReset(line || tail, now), line };
    }
  }
  return null;
}

/** Wait after the n-th consecutive limit hit: base, 2x, 4x... up to max. */
export function backoffMs(strikes: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, strikes - 1));
}

/** The cap's day key: the local date, shifted so the day starts at `resetHour`. */
export function capDay(now: Date, resetHour = 0): string {
  const d = new Date(now.getTime() - resetHour * 3_600_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function capLeft(s: Status, now: Date, resetHour: number): number {
  const used = s.cap.day === capDay(now, resetHour) ? s.cap.used : 0;
  return Math.max(0, s.cap.limit - used);
}

/** Counts one CLI run against the cap (mutates the status). */
export function useCap(s: Status, now: Date, resetHour: number): void {
  const day = capDay(now, resetHour);
  if (s.cap.day !== day) s.cap = { day, used: 0, limit: s.cap.limit };
  s.cap.used++;
}

export function backingOff(s: Status, cli: CliName, now: Date): boolean {
  const b = s.backoff[cli];
  return !!b && Date.parse(b.until) > now.getTime();
}

/** Records a limit hit (mutates the status) and returns when the CLI may be used again. */
export function recordLimit(s: Status, cli: CliName, hit: LimitHit, now: Date, baseMs: number, maxMs: number): Date {
  const strikes = (s.backoff[cli]?.strikes ?? 0) + 1;
  let until: Date;
  if (hit.kind === 'auth') until = new Date(now.getTime() + 2 * 3_600_000);
  else {
    const exp = new Date(now.getTime() + backoffMs(strikes, baseMs, maxMs));
    // trust a stated reset time (plus a little slack), but never wait longer than the max
    until = hit.resetAt && hit.resetAt > now ? new Date(Math.min(hit.resetAt.getTime() + 5 * 60_000, now.getTime() + maxMs)) : exp;
  }
  s.backoff[cli] = { until: until.toISOString(), strikes, reason: `${hit.kind}: ${hit.line || 'limit'}`.slice(0, 300) };
  return until;
}

export function clearBackoff(s: Status, cli: CliName): void {
  delete s.backoff[cli];
}

/** The first CLI in `order` that is not backing off, or null. */
export function pickCli(order: CliName[], s: Status, now: Date, skip: Set<CliName> = new Set()): CliName | null {
  return order.find((c) => !skip.has(c) && !backingOff(s, c, now)) ?? null;
}
