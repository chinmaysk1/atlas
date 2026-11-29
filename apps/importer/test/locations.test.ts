// LOCATIONS: session folders (worktree mapping, one-time pass, sent once) and the atlas-open: link handler.
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkPath, explorerArgs, parseOpenUrl, reveal, type RevealDeps } from '../src/open-link.js';
import { loadState, runImport, statePath } from '../src/run.js';
import { repoFolder, type FolderFs } from '../src/sessions.js';
import { linkLauncher } from '../src/windows.js';

const now = Date.parse('2026-11-29T00:00:00Z');
const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const HOME = 'C:\\Users\\me';
function fakeFs(files: Record<string, string>, dirs: string[]): FolderFs {
  const lower = (p: string) => p.toLowerCase();
  return {
    kind: (p) => (dirs.some((d) => lower(d) === lower(p)) ? 'dir' : Object.keys(files).some((f) => lower(f) === lower(p)) ? 'file' : null),
    read: (p) => files[Object.keys(files).find((f) => lower(f) === lower(p))!]!,
  };
}

describe('session folders', () => {
  it('maps a chat folder to its repo root, a linked worktree to its main repo, and stops at the home folder', () => {
    const fs = fakeFs(
      { 'C:\\Users\\me\\atlas-loc\\.git': 'gitdir: C:/Users/me/atlas/.git/worktrees/atlas-loc\n' },
      ['C:\\Users\\me\\atlas\\.git', 'C:\\Users\\me\\.git', 'D:\\music\\.git'],
    );
    expect(repoFolder('C:\\Users\\me\\atlas\\apps\\web', HOME, fs)).toBe('C:\\Users\\me\\atlas');
    expect(repoFolder('C:\\Users\\me\\atlas-loc', HOME, fs)).toBe('C:\\Users\\me\\atlas');
    expect(repoFolder('C:\\Users\\me\\atlas-loc\\packages\\core', HOME, fs)).toBe('C:\\Users\\me\\atlas');
    // the home folder is a repo itself: never map a folder inside it to the home folder
    expect(repoFolder('C:\\Users\\me\\Music\\track1', HOME, fs)).toBe('C:\\Users\\me\\Music\\track1');
    expect(repoFolder('C:\\Users\\me', HOME, fs)).toBe('C:\\Users\\me');
    expect(repoFolder('C:\\Users\\me\\spotter\\.claude\\worktrees\\fix-1', HOME, fs)).toBe('C:\\Users\\me\\spotter');
    expect(repoFolder('D:\\music\\album\\song', HOME, fs)).toBe('D:\\music');
    expect(repoFolder('/tmp/gardens-demo', HOME, fs)).toBe('/tmp/gardens-demo');
  });

  it('sends every session folder once (with a one-time pass over sessions imported before), and again only when it changes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'atlas-importer-loc-'));
    roots.push(home);
    const codex = join(home, '.codex', 'sessions', '2026');
    const claude = join(home, '.claude', 'projects', 'sample');
    await Promise.all([mkdir(codex, { recursive: true }), mkdir(claude, { recursive: true })]);
    const codexFile = join(codex, 'sample.jsonl');
    await copyFile(fixture('codex.jsonl'), codexFile);
    await copyFile(fixture('claude.jsonl'), join(claude, 'record.jsonl'));
    const dir = join(home, 'state');
    await mkdir(dir, { recursive: true });
    const credentials = { server: 'https://atlas.example.test', token: 'atl_' + 'a'.repeat(43) };
    const posts: { sessions: { tool: string; sessionId: string; cwd: string; project?: string }[] }[] = [];
    const send: typeof fetch = async (url, req) => {
      const body = JSON.parse(String(req?.body));
      if (String(url).endsWith('/api/import/sessions')) {
        posts.push(body);
        return Response.json({ stored: body.sessions.length });
      }
      return Response.json({ accepted: body.excerpts.length, duplicates: 0 });
    };
    const fs = fakeFs({}, ['C:\\work\\atlas-sample\\.git']);
    // dry run: counts what would be sent
    expect((await runImport({ home, dir, now, fs })).stats.sessions).toBe(2);
    const first = await runImport({ home, dir, now, credentials, send, fs });
    expect(first.stats).toMatchObject({ sessions: 2, result: 'ok' });
    expect(posts.flatMap((p) => p.sessions).sort((a, b) => a.tool.localeCompare(b.tool))).toEqual([
      { tool: 'claude', sessionId: 'claude-example', cwd: '/tmp/gardens-demo', project: 'gardens-demo' },
      { tool: 'codex', sessionId: 'codex-example', cwd: 'C:\\work\\atlas-sample', project: 'atlas-sample' },
    ]);
    // nothing new: nothing sent
    posts.length = 0;
    expect((await runImport({ home, dir, now, credentials, send, fs })).stats.sessions).toBe(0);
    expect(posts).toEqual([]);

    // a state from before LOCATIONS (cursors without cwd, nothing sent): the head of each file is read once
    const state = await loadState(dir, now);
    for (const c of Object.values(state.cursors)) delete c.cwd;
    delete state.sessionsSent;
    await writeFile(statePath(dir), JSON.stringify(state));
    const again = await runImport({ home, dir, now, credentials, send, fs });
    expect(again.stats).toMatchObject({ excerpts: 0, sessions: 2 });
    expect(JSON.parse(await readFile(statePath(dir), 'utf8')).cursors[codexFile].cwd).toBe('C:\\work\\atlas-sample');
  });
});

describe('atlas-open: links', () => {
  const ok = (path: string) => ({ ok: true, path });
  it('decodes exactly what the web app writes', () => {
    expect(parseOpenUrl('atlas-open:' + encodeURIComponent('C:\\Users\\me\\Music\\My Song (v2) & more'))).toEqual(ok('C:\\Users\\me\\Music\\My Song (v2) & more'));
    expect(parseOpenUrl('ATLAS-OPEN:C%3A%5C')).toEqual(ok('C:\\'));
    // browsers may add // and a trailing slash
    expect(parseOpenUrl('atlas-open://C%3A%5CUsers%5Cme/')).toEqual(ok('C:\\Users\\me'));
  });

  it('refuses anything that is not a plain encoded local drive path', () => {
    const enc = (p: string) => 'atlas-open:' + encodeURIComponent(p);
    for (const bad of [
      undefined,
      '',
      'https://example.com',
      'atlas-open:',
      'atlas-open:C:\\Users\\me', // not encoded
      'atlas-open:C%3A%5Ca" & calc', // raw quote/space/&
      'atlas-open:%E0%A4%A', // broken encoding
      'atlas-open:%SystemRoot%',
      enc('\\\\server\\share\\x'),
      enc('//server/share'),
      enc('\\\\?\\C:\\Windows'),
      enc('relative\\path'),
      enc('C:\\a\\..\\Windows'),
      enc('C:\\a\\.\\b'),
      enc('C:\\a|b'),
      enc('C:\\a"b'),
      enc('C:\\a\nb'),
      enc('C:\\a\u0000b'),
      enc('C:/Users/me'),
      enc('C:\\a\\\\b'),
      enc('C:\\' + 'x'.repeat(500)),
      'atlas-open:' + 'A'.repeat(5000),
    ]) {
      expect(parseOpenUrl(bad).ok, String(bad)).toBe(false);
    }
    expect(checkPath('C:\\Users\\me\\a.txt')).toEqual(ok('C:\\Users\\me\\a.txt'));
  });

  it('reveals: a folder opens, a file is selected, never run; missing targets do nothing', () => {
    const calls: [string, string[]][] = [];
    const deps: RevealDeps = {
      kind: (p) => (p === 'C:\\Music\\track 1' ? 'dir' : p === 'C:\\Music\\track 1\\mix.wav' ? 'file' : p === 'C:\\' ? 'dir' : null),
      run: (exe, args) => calls.push([exe, args]),
      explorer: 'C:\\Windows\\explorer.exe',
    };
    expect(reveal('atlas-open:' + encodeURIComponent('C:\\Music\\track 1'), deps)).toEqual({ code: 0 });
    expect(reveal('atlas-open:' + encodeURIComponent('C:\\Music\\track 1\\mix.wav'), deps)).toEqual({ code: 0 });
    expect(reveal('atlas-open:C%3A%5C', deps)).toEqual({ code: 0 });
    expect(reveal('atlas-open:' + encodeURIComponent('C:\\Music\\gone'), deps)).toMatchObject({ code: 3 });
    expect(reveal('atlas-open:%5C%5Cnas%5Cx', deps)).toMatchObject({ code: 2 });
    expect(calls).toEqual([
      ['C:\\Windows\\explorer.exe', ['"C:\\Music\\track 1"']],
      ['C:\\Windows\\explorer.exe', ['/select,"C:\\Music\\track 1\\mix.wav"']],
      ['C:\\Windows\\explorer.exe', ['C:\\']],
    ]);
    expect(explorerArgs('C:\\a,b', 'file')).toEqual(['/select,"C:\\a,b"']);
  });

  it('the hidden launcher passes the URL in the environment, never on a command line', () => {
    const vbs = linkLauncher('C:\\Program Files\\nodejs\\node.exe', 'C:\\atlas\\apps\\importer\\dist\\open-link.js');
    expect(vbs).toContain('env.Item("ATLAS_OPEN_URL") = u');
    expect(vbs).toContain('sh.Run("""C:\\Program Files\\nodejs\\node.exe"" ""C:\\atlas\\apps\\importer\\dist\\open-link.js""", 0, False)');
    expect(vbs).not.toMatch(/Run\([^)]*\bu\b/);
  });
});
