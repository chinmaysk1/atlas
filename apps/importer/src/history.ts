import { createHash } from 'node:crypto';
import { readdir, open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanText, splitText } from './redact.js';

export type Tool = 'codex' | 'claude';
export type Role = 'user' | 'assistant';

export interface Excerpt {
  id: string;
  tool: Tool;
  sessionId: string;
  at: string;
  project: string;
  role: Role;
  text: string;
}

export interface Cursor {
  offset: number;
  inode: string;
  size: number;
  mtime: number;
  guard: string;
  sessionId?: string;
  project?: string;
  /** LOCATIONS: the session's working folder, as the tool recorded it. */
  cwd?: string;
}

export interface HistoryFile { tool: Tool; path: string }

async function* filesIn(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* filesIn(path);
    if (entry.isFile() && entry.name.endsWith('.jsonl')) yield path;
  }
}

export async function* historyFiles(home: string): AsyncGenerator<HistoryFile> {
  const roots = [
    ['codex', join(home, '.codex', 'sessions')],
    ['claude', join(home, '.claude', 'projects')],
  ] as const;
  for (const [tool, root] of roots) {
    for await (const path of filesIn(root)) yield { tool, path };
  }
}

const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const projectName = (cwd: unknown) => typeof cwd === 'string'
  ? cleanText(cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? '').slice(0, 200)
  : '';
const session = (id: unknown) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id) ? id : undefined;
// eslint-disable-next-line no-control-regex
const folder = (cwd: unknown) => typeof cwd === 'string' && cwd.length <= 400 && !/[\u0000-\u001f]/.test(cwd) ? cwd : undefined;

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};

function message(line: string, tool: Tool, cursor: Cursor) {
  let row: Json;
  try {
    row = object(JSON.parse(line));
  } catch {
    return;
  }
  if (tool === 'codex') {
    const p = object(row.payload);
    if (row.type === 'session_meta') {
      cursor.sessionId = session(p.id) ?? session(p.session_id);
      cursor.project = projectName(p.cwd);
      cursor.cwd = folder(p.cwd) ?? cursor.cwd;
    }
    if (row.type === 'turn_context' && typeof p.cwd === 'string') {
      cursor.project = projectName(p.cwd);
      cursor.cwd = folder(p.cwd) ?? cursor.cwd;
    }
    if (row.type !== 'response_item' || p.type !== 'message' || !cursor.sessionId) return;
    return { role: p.role, content: p.content, at: row.timestamp, block: p.role === 'user' ? 'input_text' : 'output_text' };
  }
  if (row.type !== 'user' && row.type !== 'assistant') return;
  // the folder is on every record, even the ones skipped below
  if (typeof row.cwd === 'string') cursor.cwd = folder(row.cwd) ?? cursor.cwd;
  if (!cursor.sessionId && session(row.sessionId)) cursor.sessionId = session(row.sessionId);
  const p = object(row.message);
  if (p.role !== row.type || row.isMeta || row.isSidechain || row.isCompactSummary || row.isVisibleInTranscriptOnly || row.isSynthetic || row.toolUseResult !== undefined) return;
  cursor.sessionId = session(row.sessionId);
  if (typeof row.cwd === 'string') cursor.project = projectName(row.cwd);
  return { role: p.role, content: p.content, at: row.timestamp, block: 'text' };
}

const READ_SIZE = 64 * 1024;
const MAX_LINE_BYTES = 1024 * 1024;
const GUARD_BYTES = 4096;

async function fileGuard(file: FileHandle, offset: number, size: number) {
  const head = Buffer.alloc(Math.min(offset, GUARD_BYTES));
  const tail = Buffer.alloc(Math.min(offset, GUARD_BYTES));
  const end = Buffer.alloc(Math.min(size, GUARD_BYTES));
  await file.read(head, 0, head.length, 0);
  await file.read(tail, 0, tail.length, offset - tail.length);
  await file.read(end, 0, end.length, size - end.length);
  return hash(Buffer.concat([head, tail, end]));
}

export async function scanFile(
  source: HistoryFile,
  saved: Cursor | undefined,
  cutoff: number,
  consume: (excerpts: Excerpt[]) => Promise<void>,
): Promise<Cursor> {
  const file = await open(source.path, 'r');
  try {
    const stat = await file.stat();
    const inode = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
    const resume = saved && saved.inode === inode && stat.size >= saved.size && stat.mtimeMs >= saved.mtime
      && (stat.size > saved.size || stat.mtimeMs === saved.mtime)
      && await fileGuard(file, saved.offset, saved.size) === saved.guard;
    const cursor: Cursor = { ...(resume ? saved : { offset: 0 }), inode, size: stat.size, mtime: stat.mtimeMs, guard: '' };
    let position = cursor.offset;
    let parts: Buffer[] = [];
    let lineBytes = 0;
    const batch: Excerpt[] = [];
    while (position < stat.size) {
      const buffer = Buffer.allocUnsafe(Math.min(READ_SIZE, stat.size - position));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (!bytesRead) break;
      let start = 0;
      while (start < bytesRead) {
        const newline = buffer.indexOf(10, start);
        const complete = newline >= 0 && newline < bytesRead;
        const end = complete ? newline : bytesRead;
        lineBytes += end - start;
        if (lineBytes <= MAX_LINE_BYTES) parts.push(buffer.subarray(start, end));
        if (!complete) break;
        if (lineBytes <= MAX_LINE_BYTES) {
          const row = message(Buffer.concat(parts).toString('utf8'), source.tool, cursor);
          const at = typeof row?.at === 'string' ? Date.parse(row.at) : NaN;
          if (row && cursor.sessionId && (row.role === 'user' || row.role === 'assistant') && at >= cutoff) {
            const content = typeof row.content === 'string' && source.tool === 'claude' ? row.content
              : Array.isArray(row.content) ? row.content.map(object)
                .filter((block) => block.type === row.block && typeof block.text === 'string')
                .map((block) => block.text).join('\n') : '';
            const { sessionId, project } = cursor;
            for (const [part, excerpt] of splitText(cleanText(content)).entries()) {
              batch.push({
                id: hash(JSON.stringify([source.tool, sessionId, cursor.offset, part])),
                tool: source.tool, sessionId, project: project ?? '', role: row.role,
                at: new Date(at).toISOString(), text: excerpt,
              });
            }
          }
        }
        cursor.offset = position + end + 1;
        lineBytes = 0;
        parts = [];
        start = end + 1;
        if (batch.length >= 20) await consume(batch.splice(0));
      }
      position += bytesRead;
      if (lineBytes > MAX_LINE_BYTES) parts = [];
    }
    if (batch.length) await consume(batch);
    const after = await file.stat();
    if (after.size < stat.size || (after.size === stat.size && after.mtimeMs !== stat.mtimeMs)) {
      throw new Error('History changed while reading. The previous cursor is retained.');
    }
    cursor.guard = await fileGuard(file, cursor.offset, stat.size);
    return cursor;
  } finally {
    await file.close();
  }
}

const HEAD_BYTES = 512 * 1024;

/**
 * LOCATIONS: a session's id and working folder from the start of its history file (for sessions imported
 * before the importer kept the folder in its cursor). Reads at most 512 KB.
 */
export async function sessionHead(source: HistoryFile): Promise<{ sessionId?: string; cwd?: string }> {
  const file = await open(source.path, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await file.read(buffer, 0, HEAD_BYTES, 0);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    if (bytesRead === HEAD_BYTES) lines.pop(); // a cut-off last line
    const cursor: Cursor = { offset: 0, inode: '', size: 0, mtime: 0, guard: '' };
    for (const line of lines) {
      if (line.length > MAX_LINE_BYTES) continue;
      message(line, source.tool, cursor);
      if (cursor.sessionId && cursor.cwd) break;
    }
    return { sessionId: cursor.sessionId, cwd: cursor.cwd };
  } finally {
    await file.close();
  }
}
