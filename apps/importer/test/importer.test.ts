import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli.js';
import { scanFile, type Excerpt, type HistoryFile } from '../src/history.js';
import { cleanText, splitText } from '../src/redact.js';
import { loadState, runImport, withRunLock } from '../src/run.js';

const now = Date.parse('2026-11-29T00:00:00Z');
const cutoff = now - 90 * 86_400_000;
const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);
const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function history() {
  const home = await mkdtemp(join(tmpdir(), 'atlas-importer-test-'));
  roots.push(home);
  const codex = join(home, '.codex', 'sessions', '2026');
  const claude = join(home, '.claude', 'projects', 'sample');
  await Promise.all([mkdir(codex, { recursive: true }), mkdir(claude, { recursive: true })]);
  const path = join(codex, 'sample.jsonl');
  await Promise.all([copyFile(fixture('codex.jsonl'), path), copyFile(fixture('claude.jsonl'), join(claude, 'record.jsonl'))]);
  return { home, path, dir: join(home, 'state') };
}

function line(text: string) {
  return JSON.stringify({
    timestamp: '2026-11-28T11:00:00Z', type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] },
  });
}

describe('Atlas importer', () => {
  it('filters real-shaped histories in a dry run and prints redacted output without state writes', async () => {
    const { home, dir } = await history();
    const log: string[] = [];
    expect(await runCli(['--dry-run'], { home, dir, now, out: (s) => log.push(s), err: (s) => log.push(s) })).toBe(0);
    const result = JSON.parse(log.join('\n'));
    expect(result.dryRun).toBe(true);
    expect(result.stats).toMatchObject({ files: 2, excerpts: 4, byTool: { codex: 2, claude: 2 }, accepted: 0 });
    expect(result.samples).toMatchObject([
      { project: 'atlas-sample', role: 'user', text: 'Build the workshop map. Email [email].' },
      { project: 'atlas-sample', role: 'assistant', text: 'I will write the draft.' },
      { project: 'gardens-demo', role: 'user', text: 'Record the choice to plant rosemary.' },
      { project: 'gardens-demo', role: 'assistant', text: 'Rosemary needs less water.' },
    ]);
    expect(log.join()).not.toMatch(/PRIVATE|Too old|secret-image|example\.test/);
    await expect(readFile(join(dir, 'state.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('redacts keys, credentials, addresses and hidden content before splitting', async () => {
    const source = await readFile(fixture('redaction.txt'), 'utf8');
    const result = cleanText(source);
    expect(result).not.toMatch(/notareal|not-a-real|AKIA|eyJ|aBcD|PRIVATE|secret(?:Private| with|Without|On)|client-secret|example\.test|192\.0|2001:db8|atl_/);
    expect(result).toContain('Host [ip] or [[ip]], not localhost.');
    expect(result).toContain('Connect to [ip].');
    expect(result).toContain('Let [email] know.');
    expect(result).toContain('Keep this sentence.');
    expect(cleanText('x'.repeat(13_000))).toBe('');
    const text = 'a🚲'.repeat(1500);
    const excerpts = splitText(text);
    expect(excerpts.length).toBeGreaterThan(1);
    expect(excerpts.join('')).toBe(text);
    expect(excerpts.every((s) => Buffer.byteLength(s) <= 2048)).toBe(true);
  });

  it('redacts more key formats, URL credentials and long random strings, but keeps normal text', () => {
    const nasty = [
      'google AIzaSyA1234567890abcdefghijklmnopqrstuv',
      'stripe sk_live_51HabcdefGHIJKLMNOP and whsec_abcdef123456',
      'hf hf_abcdefghijklmnopqrstuvwxyz12 npm npm_abcdefghijklmnopqrstuvwx12 gl glpat-abcdefghijklmnop1234',
      'db postgres://atlas:hunter2pass@db.internal:5432/atlas',
      'cookie a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8',
    ].join(' . ');
    const out = cleanText(nasty);
    for (const leak of ['AIzaSy', 'sk_live_', 'whsec_', 'hf_abc', 'npm_abc', 'glpat-', 'hunter2pass', 'a1b2c3d4e5f6']) expect(out).not.toContain(leak);
    expect(out).toContain('postgres://[secret]@db.internal');
    const plain = 'Fix packages/core/src/db/migrations/0004_ui6_attachments.sql and run pnpm test in apps/importer';
    expect(cleanText(plain)).toBe(plain);
  });

  it('resumes at a byte offset, waiting for a partial line, and restarts a rewritten file', async () => {
    const { path } = await history();
    const source: HistoryFile = { tool: 'codex', path };
    const rows: Excerpt[] = [];
    const collect = async (batch: Excerpt[]) => { rows.push(...batch); };
    const original = await readFile(path, 'utf8');
    await appendFile(path, line('Remember the café 🚲'));
    const first = await scanFile(source, undefined, cutoff, collect);
    expect(first.offset).toBe(Buffer.byteLength(original));
    const initialIds = rows.splice(0).map((row) => row.id);
    await appendFile(path, '\n' + line('🚲'.repeat(1200)) + '\n');
    await scanFile(source, first, cutoff, collect);
    expect(rows[0]?.text).toBe('Remember the café 🚲');
    expect(rows).toHaveLength(4);
    expect(new Set([...initialIds, ...rows.map((row) => row.id)])).toHaveProperty('size', 6);
    rows.length = 0;
    await writeFile(path, original);
    await scanFile(source, first, cutoff, collect);
    expect(rows.map((row) => row.id)).toEqual(initialIds);
    rows.length = 0;
    await writeFile(path, original.replaceAll('codex-example', 'codex-rewrite') + line('A different longer rewrite') + '\n');
    await scanFile(source, first, cutoff, collect);
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.sessionId === 'codex-rewrite')).toBe(true);
  });

  it('retains the cursor on failure and accepts a deduplicated receipt on replay', async () => {
    const { home, dir, path } = await history();
    const credentials = { server: 'https://atlas.example.test', token: 'atl_' + 'a'.repeat(43) };
    await appendFile(path, line('One other excerpt') + '\n');
    const failed = await withRunLock(dir, () => runImport({ home, dir, now, credentials, send: async () => new Response(null, {
      status: 429, headers: { 'Retry-After': '60' },
    }) }));
    expect(failed.stats).toMatchObject({ result: 'error', errors: 1 });
    expect((await loadState(dir, now)).cursors).toEqual({});
    const send: typeof fetch = async (url, req) => {
      if (String(url).endsWith('/api/import/sessions')) return Response.json({ stored: JSON.parse(String(req?.body)).sessions.length });
      const count = JSON.parse(String(req?.body)).excerpts.length;
      return Response.json({ accepted: 0, duplicates: count });
    };
    const res = await withRunLock(dir, () => runImport({ home, dir, now, credentials, send }));
    expect(res.stats).toMatchObject({ excerpts: 5, duplicates: 5, result: 'ok' });
    expect((await loadState(dir, now)).cursors[path]?.offset).toBeGreaterThan(0);
    const replay = await withRunLock(dir, () => runImport({ home, dir, now, credentials, send }));
    expect(replay.stats.excerpts).toBe(0);
  });
});
