// AI mode ("Ask Atlas"): the server POSTs a question here (internal endpoint on the compose network, shared
// secret), and this streams the answer back as NDJSON while the CLI writes it.
//
// - Claude Code first (Sonnet, medium effort), with ONLY the atlas MCP server (strict config, the run's own
//   token from the server), no built-in tools (`--tools ""`), and the atlas tools allow-listed. The thread's
//   CLI session is kept: the first message starts it with `--session-id`, follow-ups `--resume` it.
// - When Claude is at its usage limit, Codex answers (AI mode only; RUNNER_CLI_ASK). It cannot resume a
//   Claude session, so it gets a short recap of the thread. Read-only sandbox, no environment for shell
//   commands, only the atlas MCP server.
// - Never counts against the daily cap and never waits for the job lock or the scheduler. Only a real usage
//   limit skips a CLI (the same back-off the jobs record).
import { spawn } from 'node:child_process';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CliName, RunnerConfig } from './config';
import { writeClaudeMcpConfig } from './cli';
import { backingOff, detectLimit, recordLimit, type LimitHit } from './limits';
import { prompt } from './runner';
import type { StatusStore } from './status';

/** The atlas tools AI mode may use (no asset/describe plumbing, no style guide). */
export const ASK_TOOLS = [
  'search',
  'get_node',
  'get_context',
  'get_links',
  'list_tasks',
  'get_activity',
  'list_suggestions',
  'get_world',
  'find_sources',
  'read_attachment',
  'create_node',
  'update_node',
  'move_node',
  'set_status',
  'link',
  'unlink',
  'merge_nodes',
  'delete_node',
  'restore_node',
  'purge_node',
  'bulk_apply',
  'propose',
  'withdraw_suggestion',
  'resolve_suggestion',
  'set_summary',
].map((t) => `mcp__atlas__${t}`);

export interface AskRequest {
  runId: string;
  threadId: string;
  message: string;
  history: { role: 'user' | 'assistant'; text: string; cli?: CliName }[];
  session: { cli: CliName; id: string | null } | null;
  mcpToken: string;
}

export type AskOut =
  | { type: 'cli'; cli: CliName; note?: string }
  | { type: 'session'; cli: CliName; id: string | null }
  | { type: 'text'; delta: string }
  | { type: 'step'; id: string; tool: string; input?: unknown }
  | { type: 'done'; text: string; cli: CliName }
  | { type: 'error'; kind: 'limit' | 'failed' | 'busy' | 'unavailable'; message: string; resetAt?: string | null };

interface Attempt {
  ok: boolean;
  text: string;
  /** Text already reached the user (a fallback then cannot start over silently). */
  streamed: boolean;
  limit: LimitHit | null;
  error: string | null;
  resumeMissing: boolean;
  cancelled: boolean;
}

const NAMES: Record<CliName, string> = { claude: 'Claude Code', codex: 'Codex' };
const RECAP_TURNS = 10;
const RECAP_CHARS = 700;

function clip(s: string, n: number) {
  const t = s.trim().replace(/\s+\n/g, '\n');
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** The question as a fresh CLI session sees it: a recap of the thread so far, then the new message. */
export function freshPrompt(req: AskRequest, withSystem: string | null): string {
  const parts: string[] = [];
  if (withSystem) parts.push(withSystem.trim(), '');
  const turns = req.history.slice(-RECAP_TURNS);
  if (turns.length) {
    parts.push('## The conversation so far (a recap; you are continuing it)');
    for (const m of turns) parts.push(`${m.role === 'user' ? 'User' : 'You'}: ${clip(m.text, RECAP_CHARS)}`);
    parts.push('', "## The user's new message");
  }
  parts.push(req.message);
  return parts.join('\n');
}

export function askClaudeArgs(cfg: RunnerConfig, o: { mcpConfig: string; system: string; resume: string | null; sessionId: string }): string[] {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--mcp-config',
    o.mcpConfig,
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    // no built-in tools at all (no Bash, Read, Write, Edit, WebFetch...): only the atlas MCP tools below
    '--tools',
    '',
    '--allowedTools',
    ASK_TOOLS.join(','),
    '--model',
    cfg.ask.model,
    '--effort',
    cfg.ask.effort,
    '--system-prompt',
    o.system,
    ...(o.resume ? ['--resume', o.resume] : ['--session-id', o.sessionId]),
  ];
}

export function askCodexArgs(cfg: RunnerConfig, cwd: string): string[] {
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--cd',
    cwd,
    '--sandbox',
    'read-only',
    // passed per run (not via config.toml, which the scheduled jobs rewrite): only atlas, no env for shell commands
    '-c',
    'approval_policy="never"',
    '-c',
    'shell_environment_policy.inherit="none"',
    '-c',
    `mcp_servers.atlas.url=${JSON.stringify(cfg.mcpUrl)}`,
    '-c',
    'mcp_servers.atlas.bearer_token_env_var="ATLAS_MCP_TOKEN"',
    ...(cfg.models.codex ? ['--model', cfg.models.codex] : []),
    '-',
  ];
}

/** The child's environment: the run's MCP token, nothing of the runner's own secrets. */
function childEnv(cfg: RunnerConfig, cli: CliName, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ['RUNNER_ASK_SECRET', 'ATLAS_RUNNER_TOKEN', 'ATLAS_MCP_TOKEN', 'ATLAS_MCP_URL', 'CANVAS_BASE_URL', 'CANVAS_COOKIES_FILE']) delete env[k];
  if (cli === 'codex') for (const k of ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']) delete env[k];
  return { ...env, ATLAS_MCP_TOKEN: token, CODEX_HOME: cfg.codexHome, NO_COLOR: '1', CI: '1' };
}

interface Spawned {
  code: number | null;
  timedOut: boolean;
  cancelled: boolean;
  stderr: string;
}

function spawnCli(
  cfg: RunnerConfig,
  cli: CliName,
  args: string[],
  o: { cwd: string; env: NodeJS.ProcessEnv; stdin: string; signal: AbortSignal; onLine: (line: string) => void },
): Promise<Spawned> {
  const [cmd, ...pre] = cfg.bins[cli];
  return new Promise((done) => {
    const child = spawn(cmd!, [...pre, ...args], { cwd: o.cwd, env: o.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let buf = '';
    let timedOut = false;
    let cancelled = false;
    const kill = () => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
    };
    const onAbort = () => {
      cancelled = true;
      kill();
    };
    if (o.signal.aborted) onAbort();
    else o.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, cfg.ask.timeoutMs);
    child.stdout.on('data', (b: Buffer) => {
      buf += b.toString('utf8');
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) o.onLine(line);
      }
    });
    child.stderr.on('data', (b: Buffer) => {
      stderr += b.toString('utf8');
      if (stderr.length > 64 * 1024) stderr = stderr.slice(-64 * 1024);
    });
    child.on('error', (e) => {
      stderr += `\n[runner] could not start ${cli}: ${e.message}\n`;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      o.signal.removeEventListener('abort', onAbort);
      if (buf.trim()) o.onLine(buf.trim());
      done({ code: timedOut ? null : code, timedOut, cancelled, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(o.stdin);
  });
}

/** One Claude Code turn; streams text deltas and tool steps from stream-json. */
async function claudeTurn(cfg: RunnerConfig, req: AskRequest, dir: string, system: string, resume: string | null, emit: (e: AskOut) => void, signal: AbortSignal): Promise<Attempt> {
  const sessionId = resume ?? randomUUID();
  const mcpConfig = writeClaudeMcpConfig(cfg, dir);
  const args = askClaudeArgs(cfg, { mcpConfig, system, resume, sessionId });
  let text = '';
  let streamed = false;
  let sawDelta = false;
  let newMessage = false;
  let result: { text: string; isError: boolean } | null = null;
  let other = '';
  const stepsSeen = new Set<string>();
  const say = (s: string) => {
    if (!s) return;
    const piece = newMessage && text && !text.endsWith('\n') ? `\n\n${s}` : s;
    newMessage = false;
    text += piece;
    streamed = true;
    emit({ type: 'text', delta: piece });
  };
  if (resume) emit({ type: 'session', cli: 'claude', id: sessionId });
  const r = await spawnCli(cfg, 'claude', args, {
    cwd: dir,
    env: childEnv(cfg, 'claude', req.mcpToken),
    stdin: resume ? req.message : freshPrompt(req, null),
    signal,
    onLine: (line) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        other += `${line}\n`;
        return;
      }
      if (m.type === 'system' && m.subtype === 'init' && !resume) emit({ type: 'session', cli: 'claude', id: m.session_id ?? sessionId });
      else if (m.type === 'stream_event') {
        const ev = m.event ?? {};
        if (ev.type === 'message_start') {
          sawDelta = false;
          newMessage = true;
        } else if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
          stepsSeen.add(ev.content_block.id);
          emit({ type: 'step', id: ev.content_block.id, tool: ev.content_block.name });
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          sawDelta = true;
          say(ev.delta.text ?? '');
        }
      } else if (m.type === 'assistant') {
        for (const b of m.message?.content ?? []) {
          if (b.type === 'text' && !sawDelta) say(b.text ?? '');
          else if (b.type === 'tool_use') emit({ type: 'step', id: b.id, tool: b.name, input: b.input });
        }
        // the next assistant message (after a tool call) starts a new paragraph
        newMessage = true;
        sawDelta = false;
      } else if (m.type === 'result') {
        result = { text: typeof m.result === 'string' ? m.result : '', isError: !!m.is_error };
      }
    },
  });
  const res = result as { text: string; isError: boolean } | null;
  const failed = r.code !== 0 || r.timedOut || !!res?.isError || !res;
  const diag = `${r.stderr}\n${other}\n${res?.isError ? res.text : ''}`;
  const limit = failed && !r.cancelled ? detectLimit(diag, 1, new Date()) : null;
  return {
    ok: !failed,
    text: text || res?.text || '',
    streamed,
    limit,
    error: failed ? (r.timedOut ? 'The answer took too long and was stopped.' : clip(res?.isError ? res.text : r.stderr || other || `exited with ${r.code}`, 400)) : null,
    resumeMissing: !!resume && /no conversation found/i.test(diag),
    cancelled: r.cancelled,
  };
}

/** One Codex turn (fresh session, recap in the prompt); `codex exec --json` items. */
async function codexTurn(cfg: RunnerConfig, req: AskRequest, dir: string, system: string, emit: (e: AskOut) => void, signal: AbortSignal): Promise<Attempt> {
  let text = '';
  let streamed = false;
  let failedMsg: string | null = null;
  let other = '';
  const r = await spawnCli(cfg, 'codex', askCodexArgs(cfg, dir), {
    cwd: dir,
    env: childEnv(cfg, 'codex', req.mcpToken),
    stdin: freshPrompt(req, system),
    signal,
    onLine: (line) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        other += `${line}\n`;
        return;
      }
      const item = m.item ?? {};
      if (m.type === 'thread.started') emit({ type: 'session', cli: 'codex', id: m.thread_id ?? null });
      else if ((m.type === 'item.started' || m.type === 'item.completed') && item.type === 'mcp_tool_call') emit({ type: 'step', id: String(item.id), tool: String(item.tool ?? ''), input: item.arguments });
      else if (m.type === 'item.started' && item.type === 'command_execution') emit({ type: 'step', id: String(item.id), tool: 'shell' });
      else if (m.type === 'item.completed' && item.type === 'agent_message' && item.text) {
        const piece = text ? `\n\n${item.text}` : String(item.text);
        text += piece;
        streamed = true;
        emit({ type: 'text', delta: piece });
      } else if (m.type === 'item.completed' && item.type === 'error') other += `${item.message ?? ''}\n`;
      else if (m.type === 'turn.failed') failedMsg = String(m.error?.message ?? 'turn failed');
      else if (m.type === 'error') other += `${m.message ?? ''}\n`;
    },
  });
  const failed = r.code !== 0 || r.timedOut || !!failedMsg;
  const diag = `${r.stderr}\n${other}\n${failedMsg ?? ''}`;
  const limit = failed && !r.cancelled ? detectLimit(diag, 1, new Date()) : null;
  return {
    ok: !failed,
    text,
    streamed,
    limit,
    error: failed ? (r.timedOut ? 'The answer took too long and was stopped.' : clip(failedMsg ?? (other || r.stderr || `exited with ${r.code}`), 400)) : null,
    resumeMissing: false,
    cancelled: r.cancelled,
  };
}

const timeOf = (iso: string) => {
  try {
    return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  } catch {
    return iso;
  }
};

/** Answers one question; every event goes to `emit`. Resolves when the answer is complete (or stopped). */
export async function runAsk(cfg: RunnerConfig, status: StatusStore, req: AskRequest, emit: (e: AskOut) => void, signal: AbortSignal, log: (msg: string, extra?: Record<string, unknown>) => void = () => {}) {
  const t0 = Date.now();
  const dir = join(cfg.workDir, 'ask', req.threadId);
  mkdirSync(dir, { recursive: true });
  const system = prompt('ask', { today: new Date().toDateString() });
  const why: string[] = [];
  let usageUntil: string | null = null;
  let anyUsage = false;
  let prev: CliName | null = null;
  const record = (cli: CliName | null, result: 'ok' | 'limit' | 'failed' | 'cancelled') =>
    status.update((s) => {
      s.ask = { lastAt: new Date().toISOString(), cli, result, ms: Date.now() - t0 };
    });

  for (const cli of cfg.ask.order) {
    const s = status.read();
    const b = s.backoff[cli];
    // only a real usage limit skips a CLI (a login problem is tried again: it costs nothing)
    if (b && backingOff(s, cli, new Date()) && b.reason.startsWith('usage')) {
      anyUsage = true;
      usageUntil ??= b.until;
      why.push(`${NAMES[cli]} is at its usage limit until ${timeOf(b.until)}`);
      log(`ask: skipping ${cli} (usage limit until ${b.until})`);
      continue;
    }
    emit({ type: 'cli', cli, ...(why.length ? { note: `${why.join('; ')}, so ${NAMES[cli]} is answering.` } : {}) });
    log(`ask: ${cli}`, { thread: req.threadId, run: req.runId });
    let a: Attempt;
    if (cli === 'claude') {
      const resume = req.session?.cli === 'claude' && req.session.id ? req.session.id : null;
      a = await claudeTurn(cfg, req, dir, system, resume, emit, signal);
      if (!a.ok && a.resumeMissing && !a.streamed && !a.cancelled) {
        log('ask: claude session not found, starting fresh with a recap');
        a = await claudeTurn(cfg, req, dir, system, null, emit, signal);
      }
    } else {
      a = await codexTurn(cfg, req, dir, system, emit, signal);
    }
    prev = cli;
    if (a.cancelled || signal.aborted) {
      record(cli, 'cancelled');
      return;
    }
    if (a.ok) {
      emit({ type: 'done', text: a.text, cli });
      record(cli, 'ok');
      log(`ask: answered by ${cli}`, { ms: Date.now() - t0 });
      return;
    }
    if (a.limit) {
      let until = '';
      status.update((st) => {
        until = recordLimit(st, cli, a.limit!, new Date(), cfg.backoffBaseMs, cfg.backoffMaxMs).toISOString();
      });
      if (a.limit.kind === 'usage') {
        anyUsage = true;
        usageUntil ??= a.limit.resetAt ? a.limit.resetAt.toISOString() : until;
        why.push(`${NAMES[cli]} hit its usage limit${a.limit.resetAt ? ` (resets ${timeOf(a.limit.resetAt.toISOString())})` : ''}`);
      } else why.push(`${NAMES[cli]} is not logged in on the server`);
      log(`ask: ${cli} ${a.limit.kind === 'usage' ? 'usage limit' : 'login problem'}`, { line: a.limit.line });
      continue;
    }
    emit({ type: 'error', kind: 'failed', message: `${NAMES[cli]} could not answer: ${a.error ?? 'unknown error'}` });
    record(cli, 'failed');
    return;
  }
  const message = why.length ? `${why.join('. ')}.` : 'No CLI is set up for AI mode (RUNNER_CLI_ASK).';
  emit({ type: 'error', kind: anyUsage ? 'limit' : 'failed', message, resetAt: anyUsage ? usageUntil : null });
  record(prev, anyUsage ? 'limit' : 'failed');
}

/** Removes the work folders and Claude session files of threads idle for longer than `maxAgeMs`. */
export function sweepAsk(cfg: RunnerConfig, maxAgeMs = 6 * 3_600_000, now = Date.now()) {
  const root = join(cfg.workDir, 'ask');
  if (!existsSync(root)) return 0;
  let n = 0;
  const projects = join(process.env.HOME ?? '/home/node', '.claude', 'projects');
  const sessionDirs = existsSync(projects) ? readdirSync(projects) : [];
  for (const id of readdirSync(root)) {
    const p = join(root, id);
    try {
      if (now - statSync(p).mtimeMs < maxAgeMs) continue;
      rmSync(p, { recursive: true, force: true });
      for (const d of sessionDirs) if (d.endsWith(id)) rmSync(join(projects, d), { recursive: true, force: true });
      n++;
    } catch {
      /* gone already */
    }
  }
  return n;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseRequest(raw: unknown): AskRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.runId !== 'string' || typeof r.threadId !== 'string' || !UUID.test(r.threadId)) return null;
  if (typeof r.message !== 'string' || !r.message.trim() || r.message.length > 8000) return null;
  if (typeof r.mcpToken !== 'string' || !r.mcpToken) return null;
  const history = Array.isArray(r.history)
    ? (r.history as unknown[])
        .filter((h): h is { role: 'user' | 'assistant'; text: string; cli?: CliName } => !!h && typeof h === 'object' && typeof (h as { text?: unknown }).text === 'string')
        .map((h) => ({ role: h.role === 'assistant' ? ('assistant' as const) : ('user' as const), text: h.text, ...(h.cli === 'claude' || h.cli === 'codex' ? { cli: h.cli } : {}) }))
    : [];
  const s = r.session as { cli?: unknown; id?: unknown } | null | undefined;
  const session = s && (s.cli === 'claude' || s.cli === 'codex') ? { cli: s.cli as CliName, id: typeof s.id === 'string' && UUID.test(s.id) ? s.id : null } : null;
  return { runId: r.runId, threadId: r.threadId, message: r.message, history, session, mcpToken: r.mcpToken };
}

function bearerOk(req: IncomingMessage, secret: string) {
  const got = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Jobs the server may wake with POST /kick (a Propose message on a rules proposal). */
export const KICKABLE = ['tune-revise'] as const;

/** The internal endpoint: POST /ask (NDJSON stream back), POST /kick {job} (wake the scheduler), GET /health. Closing the request stops the CLI. */
export function startAskServer(o: { cfg: RunnerConfig; status: StatusStore; log?: (line: string) => void; port?: number; onKick?: (job: (typeof KICKABLE)[number]) => void }): { server: Server; ready: Promise<number>; close: () => Promise<void> } {
  const { cfg, status } = o;
  const secret = cfg.ask.secret;
  if (!secret) throw new Error('RUNNER_ASK_SECRET is not set');
  const out = o.log ?? ((l: string) => console.log(l));
  const log = (msg: string, extra: Record<string, unknown> = {}) => out(JSON.stringify({ t: new Date().toISOString(), job: 'ask', msg, ...extra }));
  const active = new Map<string, AbortController>();

  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true, running: active.size });
    if (req.method === 'POST' && req.url === '/kick') {
      if (!bearerOk(req, secret)) return json(res, 401, { error: 'unauthorized' });
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 4096) return json(res, 413, { error: 'too_large' });
      }
      let job: unknown;
      try {
        job = (JSON.parse(raw) as { job?: unknown }).job;
      } catch {
        /* invalid */
      }
      if (!(KICKABLE as readonly unknown[]).includes(job)) return json(res, 400, { error: 'invalid' });
      log('kicked', { job });
      o.onKick?.(job as (typeof KICKABLE)[number]);
      return json(res, 202, { ok: true });
    }
    if (req.method !== 'POST' || req.url !== '/ask') return json(res, 404, { error: 'not_found' });
    if (!bearerOk(req, secret)) return json(res, 401, { error: 'unauthorized' });
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 512 * 1024) return json(res, 413, { error: 'too_large' });
    }
    let parsed: AskRequest | null = null;
    try {
      parsed = parseRequest(JSON.parse(body));
    } catch {
      /* invalid */
    }
    if (!parsed) return json(res, 400, { error: 'invalid' });
    if (active.has(parsed.threadId)) return json(res, 409, { error: 'busy', message: 'Still answering the last message in this conversation.' });
    if (active.size >= cfg.ask.max) return json(res, 503, { error: 'busy', message: 'Too many questions are running at once. Try again in a moment.' });
    const ac = new AbortController();
    active.set(parsed.threadId, ac);
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    res.flushHeaders();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });
    try {
      await runAsk(cfg, status, parsed, (e) => void (res.writableEnded || res.write(`${JSON.stringify(e)}\n`)), ac.signal, log);
    } catch (e) {
      log('ask failed', { error: e instanceof Error ? e.message : String(e) });
      if (!res.writableEnded) res.write(`${JSON.stringify({ type: 'error', kind: 'failed', message: 'The runner failed while answering.' })}\n`);
    } finally {
      active.delete(parsed.threadId);
      res.end();
    }
  });
  const ready = new Promise<number>((ok) =>
    server.listen(o.port ?? cfg.ask.port, cfg.ask.host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : cfg.ask.port;
      log('ask endpoint listening', { port, order: cfg.ask.order, model: cfg.ask.model, effort: cfg.ask.effort });
      ok(port);
    }),
  );
  const sweeper = setInterval(() => {
    try {
      sweepAsk(cfg);
    } catch {
      /* best effort */
    }
  }, 30 * 60_000);
  sweeper.unref();
  return {
    server,
    ready,
    close: () =>
      new Promise<void>((ok) => {
        clearInterval(sweeper);
        for (const ac of active.values()) ac.abort();
        server.closeAllConnections?.();
        server.close(() => ok());
      }),
  };
}
