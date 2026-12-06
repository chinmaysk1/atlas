// AI mode ("Ask Atlas"): the search bar's questions go to the user's Claude Code on the agent runner.
//
// One AskHub per server process keeps the open threads in memory (a thread = one AI-mode session in the
// browser; closing AI mode ends it, 2 h idle expires it). A question becomes a run: the hub mints a
// short-lived full-scope MCP token for it (memory only, never in the tokens table), POSTs the question to the
// runner's internal endpoint (docker network, shared secret) and reads the NDJSON stream it answers with:
// text deltas, tool steps, the CLI session id, done/error. Every change is appended to the thread's event log
// and pushed to the browser over SSE (GET /api/ask/:id/stream). Writes the agent makes go through the MCP
// server and the normal services, so the map updates over the usual live channel.
import { randomBytes, randomUUID } from 'node:crypto';
import { AtlasError, askToolLabel, type AskCli, type AskEvent, type AskMessage, type AskStep, type TokenPrincipal } from '@atlas/core';

export interface AskOptions {
  /** The runner's ask endpoint base, e.g. http://agent-runner:3100 (null: AI mode is off). */
  runnerUrl: string | null;
  /** Shared secret for that endpoint (Bearer). */
  secret: string | null;
  /** Threads with no activity for this long are forgotten. */
  idleMs?: number;
  fetch?: typeof fetch;
  now?: () => number;
}

/** What the runner streams back, one JSON object per line. */
export type RunnerEvent =
  | { type: 'cli'; cli: AskCli; note?: string }
  | { type: 'session'; cli: AskCli; id: string | null }
  | { type: 'text'; delta: string }
  | { type: 'step'; id: string; tool: string; input?: unknown }
  | { type: 'done'; text: string; cli: AskCli }
  | { type: 'error'; kind: string; message: string; resetAt?: string | null };

/** What the hub sends the runner for one run. */
export interface RunnerRequest {
  runId: string;
  threadId: string;
  message: string;
  /** Earlier turns, for a recap when the CLI session cannot be resumed (new CLI, or Codex). */
  history: { role: 'user' | 'assistant'; text: string; cli?: AskCli }[];
  /** The CLI session to resume, if the last answer came from a resumable one. */
  session: { cli: AskCli; id: string | null } | null;
  /** The run's own MCP token (full scope, this run only). */
  mcpToken: string;
}

type Listener = { send: (e: AskEvent) => void; close: () => void };

interface Run {
  id: string;
  answer: AskMessage;
  abort: AbortController;
  token: string;
  cancelled: boolean;
}

interface Thread {
  id: string;
  messages: AskMessage[];
  log: AskEvent[];
  seq: number;
  listeners: Set<Listener>;
  lastActive: number;
  run: Run | null;
  session: { cli: AskCli; id: string | null } | null;
}

const LOG_MAX = 4000;
const THREADS_MAX = 20;
/** The user asked for a permanent delete in this message (purge_node stays refused otherwise). */
export const wantsPurge = (msg: string) => /\b(purge|permanent(ly)?|for good|hard[- ]delete)\b/i.test(msg);

export class AskHub {
  private threads = new Map<string, Thread>();
  private tokens = new Map<string, TokenPrincipal>();
  private readonly idleMs: number;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;
  private sweeper: ReturnType<typeof setInterval>;

  constructor(private opts: AskOptions) {
    this.idleMs = opts.idleMs ?? 2 * 3_600_000;
    this.now = opts.now ?? Date.now;
    this.fetchImpl = opts.fetch ?? fetch;
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref?.();
  }

  get configured() {
    return !!(this.opts.runnerUrl && this.opts.secret);
  }

  /** The principal for a run token (checked by /mcp before the stored tokens), or null. */
  authenticate(raw: string): TokenPrincipal | null {
    return this.tokens.get(raw) ?? null;
  }

  has(threadId: string) {
    return this.threads.has(threadId);
  }

  async send(input: { threadId?: string; message: string }): Promise<{ threadId: string; runId: string }> {
    if (!this.configured) throw new AtlasError('ask_unavailable', 503, 'AI mode is not set up on this server yet.');
    let t: Thread;
    if (input.threadId) {
      const found = this.threads.get(input.threadId);
      if (!found) throw new AtlasError('thread_gone', 404, 'This conversation has ended. Ask again to start a new one.');
      t = found;
    } else {
      t = this.newThread();
    }
    if (t.run) throw new AtlasError('busy', 409, 'Still answering your last message. Wait for it, or press Stop.');
    const history = t.messages.filter((m) => !m.pending && m.text).map((m) => ({ role: m.role, text: m.text, ...(m.cli ? { cli: m.cli } : {}) }));
    const user: AskMessage = { id: randomUUID(), role: 'user', text: input.message };
    const answer: AskMessage = { id: randomUUID(), role: 'assistant', text: '', steps: [], pending: true };
    const runId = randomUUID();
    const token = `atl_ask_${randomBytes(32).toString('base64url')}`;
    this.tokens.set(token, { id: `ask:${runId}`, name: 'Ask Atlas', scope: 'full', purge: wantsPurge(input.message) });
    const run: Run = { id: runId, answer, abort: new AbortController(), token, cancelled: false };
    t.run = run;
    t.messages.push(user, answer);
    t.lastActive = this.now();
    this.emit(t, { type: 'start', runId, user, answerId: answer.id });
    void this.drive(t, run, { runId, threadId: t.id, message: input.message, history, session: t.session, mcpToken: token });
    return { threadId: t.id, runId };
  }

  /** Stops the answer being written (the runner kills the CLI when the request is aborted). */
  cancel(threadId: string): boolean {
    const t = this.threads.get(threadId);
    if (!t) return false;
    const r = t.run;
    if (r && !r.cancelled) {
      r.cancelled = true;
      r.abort.abort();
      this.fail(t, r, 'cancelled', 'Stopped.');
      this.finish(t, r);
    }
    return true;
  }

  /** Ends the thread: stops any answer and forgets the conversation. */
  end(threadId: string): boolean {
    const t = this.threads.get(threadId);
    if (!t) return false;
    this.cancel(threadId);
    this.drop(t);
    return true;
  }

  /**
   * Live events for a thread: a snapshot (unless `lastSeq` can be replayed from the log), then every change.
   * Returns null when the thread does not exist, else an unsubscribe function.
   */
  subscribe(threadId: string, lastSeq: number | null, l: Listener): (() => void) | null {
    const t = this.threads.get(threadId);
    if (!t) return null;
    const first = t.log[0]?.seq ?? t.seq + 1;
    if (lastSeq !== null && lastSeq <= t.seq && lastSeq >= first - 1) {
      for (const e of t.log) if (e.seq > lastSeq) l.send(e);
    } else {
      l.send({ type: 'snapshot', seq: t.seq, messages: structuredClone(t.messages), running: !!t.run });
    }
    t.listeners.add(l);
    return () => t.listeners.delete(l);
  }

  /** Stops everything (server shutdown, tests). */
  close() {
    clearInterval(this.sweeper);
    for (const t of [...this.threads.values()]) this.end(t.id);
  }

  /* ------------------------------------------------------------------ internals */

  private newThread(): Thread {
    if (this.threads.size >= THREADS_MAX) {
      const idle = [...this.threads.values()].filter((x) => !x.run).sort((a, b) => a.lastActive - b.lastActive)[0];
      if (idle) this.drop(idle);
      else throw new AtlasError('busy', 409, 'Too many questions are running at once. Try again in a moment.');
    }
    const t: Thread = { id: randomUUID(), messages: [], log: [], seq: 0, listeners: new Set(), lastActive: this.now(), run: null, session: null };
    this.threads.set(t.id, t);
    return t;
  }

  private drop(t: Thread) {
    this.threads.delete(t.id);
    for (const l of t.listeners) l.close();
    t.listeners.clear();
  }

  private sweep() {
    const cutoff = this.now() - this.idleMs;
    for (const t of [...this.threads.values()]) if (!t.run && t.lastActive < cutoff) this.drop(t);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private emit(t: Thread, e: any) {
    const ev = { ...e, seq: ++t.seq } as AskEvent;
    t.log.push(ev);
    if (t.log.length > LOG_MAX) t.log.splice(0, t.log.length - LOG_MAX);
    for (const l of t.listeners) {
      try {
        l.send(ev);
      } catch {
        /* a closed stream; its abort handler removes it */
      }
    }
  }

  private fail(t: Thread, r: Run, kind: string, message: string, resetAt?: string | null) {
    if (r.answer.error || !r.answer.pending) return;
    r.answer.error = { kind, message, ...(resetAt ? { resetAt } : {}) };
    this.emit(t, { type: 'error', runId: r.id, kind, message, resetAt: resetAt ?? null });
  }

  private finish(t: Thread, r: Run) {
    r.answer.pending = false;
    this.tokens.delete(r.token);
    if (t.run === r) t.run = null;
    t.lastActive = this.now();
  }

  private async drive(t: Thread, r: Run, body: RunnerRequest) {
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.opts.runnerUrl!.replace(/\/+$/, '')}/ask`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.opts.secret}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: r.abort.signal,
        });
      } catch {
        if (!r.cancelled) this.fail(t, r, 'unavailable', 'The agent runner is not reachable right now. Try again in a minute.');
        return;
      }
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
        const kind = res.status === 409 ? 'busy' : res.status === 503 ? 'unavailable' : 'failed';
        this.fail(t, r, kind, j?.message ?? `The agent runner answered ${res.status}.`);
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let ended = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let ev: RunnerEvent;
          try {
            ev = JSON.parse(line) as RunnerEvent;
          } catch {
            continue;
          }
          if (r.cancelled) continue;
          if (this.apply(t, r, ev)) ended = true;
        }
      }
      if (!ended && !r.cancelled) this.fail(t, r, 'failed', 'The agent stopped without an answer.');
    } catch (e) {
      if (!r.cancelled) this.fail(t, r, 'failed', `The answer was cut off (${e instanceof Error ? e.message : 'stream error'}).`);
    } finally {
      if (!r.cancelled) this.finish(t, r);
    }
  }

  /** Applies one runner event to the thread. True when the run is over (done or error). */
  private apply(t: Thread, r: Run, ev: RunnerEvent): boolean {
    const a = r.answer;
    switch (ev.type) {
      case 'cli':
        a.cli = ev.cli;
        this.emit(t, { type: 'cli', runId: r.id, cli: ev.cli, ...(ev.note ? { note: ev.note } : {}) });
        return false;
      case 'session':
        t.session = { cli: ev.cli, id: ev.id };
        return false;
      case 'text':
        if (!ev.delta) return false;
        a.text += ev.delta;
        this.emit(t, { type: 'text', runId: r.id, delta: ev.delta });
        return false;
      case 'step': {
        const step: AskStep = { id: ev.id, tool: ev.tool.replace(/^mcp__atlas__/, ''), label: askToolLabel(ev.tool, ev.input) };
        const steps = (a.steps ??= []);
        const k = steps.findIndex((s) => s.id === step.id);
        if (k >= 0) {
          if (steps[k]!.label === step.label) return false;
          steps[k] = step;
        } else steps.push(step);
        this.emit(t, { type: 'step', runId: r.id, step });
        return false;
      }
      case 'done': {
        if (!a.text.trim() && ev.text) {
          a.text = ev.text;
        }
        a.cli = ev.cli;
        a.pending = false;
        this.emit(t, { type: 'done', runId: r.id, text: a.text, cli: ev.cli });
        return true;
      }
      case 'error':
        this.fail(t, r, ev.kind, ev.message, ev.resetAt ?? null);
        return true;
    }
    return false;
  }
}
