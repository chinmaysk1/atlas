import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { win32 } from 'node:path';
import { historyFiles, scanFile, sessionHead, type Cursor, type Excerpt } from './history.js';
import { repoFolder, type FolderFs, type SessionRecord } from './sessions.js';

const BACKFILL_MS = 90 * 24 * 60 * 60 * 1000;
const REQUEST_BYTES = 256 * 1024;
export const statePath = (dir: string) => join(dir, 'state.json');
export const credentialsPath = (dir: string) => join(dir, 'credentials', 'config.json');

export interface Credentials { server: string; token: string }
export interface RunStats {
  at: string;
  files: number;
  excerpts: number;
  byTool: { codex: number; claude: number };
  accepted: number;
  duplicates: number;
  /** LOCATIONS: session folders sent (dry run: waiting to be sent). */
  sessions: number;
  errors: number;
  result: 'ok' | 'error';
}

interface State {
  version: 1;
  backfillFrom: number;
  cursors: Record<string, Cursor>;
  /** LOCATIONS: `tool:sessionId` -> the folder last sent, so each session's folder is sent once (again if it changes). */
  sessionsSent?: Record<string, string>;
  lastRun?: RunStats;
}

const SESSION_BATCH = 200;

export async function atomicJson(path: string, value: unknown) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export async function loadState(dir: string, now: number): Promise<State> {
  let raw: string;
  try {
    raw = await readFile(statePath(dir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { version: 1, backfillFrom: now - BACKFILL_MS, cursors: {} };
  }
  const state = JSON.parse(raw) as State;
  if (state.version !== 1 || !Number.isFinite(state.backfillFrom) || !state.cursors) {
    throw new Error('Unsupported importer state file.');
  }
  return state;
}

export function validateCredentials(server: string, token: string): Credentials {
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    throw new Error('Enter an HTTPS Atlas server origin.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter an HTTPS Atlas server origin.');
  }
  if (!/^atl_[\w-]{43}$/.test(token)) throw new Error('Enter an Atlas import-scope token.');
  return { server: url.origin, token };
}

class UploadError extends Error {}

async function upload(credentials: Credentials, excerpts: Excerpt[], send: typeof fetch): Promise<{ accepted: number; duplicates: number }> {
  const body = JSON.stringify({ excerpts });
  if (Buffer.byteLength(body) > REQUEST_BYTES) {
    // JSON escaping can expand control characters beyond their raw excerpt size.
    const mid = Math.floor(excerpts.length / 2);
    if (!mid) throw new UploadError('An excerpt exceeds the request limit.');
    const a = await upload(credentials, excerpts.slice(0, mid), send);
    const b = await upload(credentials, excerpts.slice(mid), send);
    return { accepted: a.accepted + b.accepted, duplicates: a.duplicates + b.duplicates };
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    let delay = 500 * 2 ** attempt;
    try {
      const response = await send(new URL('/api/import', credentials.server), {
        method: 'POST',
        body,
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        const r = await response.json() as { accepted: number; duplicates: number };
        if (Number.isSafeInteger(r?.accepted) && Number.isSafeInteger(r?.duplicates)
            && r.accepted >= 0 && r.duplicates >= 0 && r.accepted + r.duplicates === excerpts.length) return r;
        throw new UploadError('Atlas returned an invalid import receipt.');
      }
      await response.body?.cancel();
      if (response.status < 500 && ![408, 429].includes(response.status)) {
        throw new UploadError(`Atlas rejected the import (HTTP ${response.status}).`);
      }
      const retry = response.headers.get('Retry-After');
      if (retry) {
        const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
        if (ms > 10_000) break;
        if (ms > delay) delay = ms;
      }
    } catch (error) {
      if (error instanceof UploadError) throw error;
    }
    if (attempt < 2) await sleep(delay);
  }
  throw new UploadError('Atlas is unavailable. Import will resume on the next run.');
}

/** LOCATIONS: POST the session folders (import scope). Retries like the excerpt upload. */
async function uploadSessions(credentials: Credentials, sessions: SessionRecord[], send: typeof fetch): Promise<void> {
  const body = JSON.stringify({ sessions });
  if (Buffer.byteLength(body) > REQUEST_BYTES) {
    const mid = Math.floor(sessions.length / 2);
    if (!mid) throw new UploadError('A session record exceeds the request limit.');
    await uploadSessions(credentials, sessions.slice(0, mid), send);
    await uploadSessions(credentials, sessions.slice(mid), send);
    return;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await send(new URL('/api/import/sessions', credentials.server), {
        method: 'POST',
        body,
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credentials.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        const r = await response.json() as { stored?: number };
        if (Number.isSafeInteger(r?.stored)) return;
        throw new UploadError('Atlas returned an invalid session receipt.');
      }
      await response.body?.cancel();
      if (response.status < 500 && ![408, 429].includes(response.status)) {
        throw new UploadError(`Atlas rejected the session folders (HTTP ${response.status}).`);
      }
    } catch (error) {
      if (error instanceof UploadError) throw error;
    }
    if (attempt < 2) await sleep(500 * 2 ** attempt);
  }
  throw new UploadError('Atlas is unavailable. Session folders will be sent on the next run.');
}

export async function withRunLock<T>(dir: string, run: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, 'run.lock');
  const lock = await open(path, 'wx', 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Another import holds run.lock. If that process ended unexpectedly, remove the lock.');
  });
  try {
    await lock.writeFile(String(process.pid));
    return await run();
  } finally {
    await lock.close();
    await unlink(path);
  }
}

export async function runImport(opts: {
  home: string;
  dir: string;
  now?: number;
  credentials?: Credentials;
  send?: typeof fetch;
  /** Tests: the folder checks behind the worktree mapping. */
  fs?: FolderFs;
}) {
  const now = opts.now ?? Date.now();
  const state = await loadState(opts.dir, now);
  const stats: RunStats = {
    at: new Date(now).toISOString(), files: 0, excerpts: 0, byTool: { codex: 0, claude: 0 },
    accepted: 0, duplicates: 0, sessions: 0, errors: 0, result: 'ok',
  };
  const sessions = new Map<string, SessionRecord>();
  const samples: Excerpt[] = [];
  let message: string | undefined;
  const save = async () => {
    if (opts.credentials) await atomicJson(statePath(opts.dir), { ...state, lastRun: stats });
  };
  await save();
  try {
    for await (const file of historyFiles(opts.home)) {
      stats.files++;
      try {
        const cursor = await scanFile(file, state.cursors[file.path], state.backfillFrom, async (batch) => {
          stats.excerpts += batch.length;
          stats.byTool[file.tool] += batch.length;
          if (!opts.credentials) {
            samples.push(...batch.slice(0, 5 - samples.length));
            return;
          }
          const result = await upload(opts.credentials, batch, opts.send ?? fetch);
          stats.accepted += result.accepted;
          stats.duplicates += result.duplicates;
        });
        // LOCATIONS: sessions imported before the cursor kept the folder: read it from the file's start, once
        // ('' = looked, none). Only for files inside the import window.
        if (cursor.cwd === undefined && cursor.mtime >= state.backfillFrom) {
          const head = await sessionHead(file);
          cursor.sessionId ??= head.sessionId;
          cursor.cwd = head.cwd ?? '';
        }
        if (cursor.sessionId && cursor.cwd && cursor.mtime >= state.backfillFrom) {
          const cwd = repoFolder(cursor.cwd, opts.home, opts.fs);
          const project = win32.basename(cwd).slice(0, 200);
          sessions.set(`${file.tool}:${cursor.sessionId}`, { tool: file.tool, sessionId: cursor.sessionId, cwd, ...(project ? { project } : {}) });
        }
        const previous = state.cursors[file.path];
        state.cursors[file.path] = cursor;
        if (JSON.stringify(previous) !== JSON.stringify(cursor)) await save();
      } catch (error) {
        if (error instanceof UploadError) throw error;
        stats.errors++;
        message = 'Some history files could not be read or saved. Their batches may be retried.';
      }
    }
  } catch (error) {
    stats.errors++;
    message = error instanceof UploadError ? error.message : 'Could not enumerate chat history.';
  }
  // LOCATIONS: every session's folder, sent once (and again when it changes), separately from the excerpts
  const sent = (state.sessionsSent ??= {});
  const waiting = [...sessions.entries()].filter(([key, s]) => sent[key] !== s.cwd);
  if (!opts.credentials) stats.sessions = waiting.length;
  else if (!message) {
    try {
      for (let i = 0; i < waiting.length; i += SESSION_BATCH) {
        const part = waiting.slice(i, i + SESSION_BATCH);
        await uploadSessions(opts.credentials, part.map(([, s]) => s), opts.send ?? fetch);
        for (const [key, s] of part) sent[key] = s.cwd;
        stats.sessions += part.length;
        await save();
      }
    } catch (error) {
      stats.errors++;
      message = error instanceof UploadError ? error.message : 'Could not send the session folders.';
    }
  }
  stats.result = stats.errors ? 'error' : 'ok';
  await save();
  return { stats, samples, ...(message ? { message } : {}) };
}
