// LOCATIONS: each chat session's working folder, sent to Atlas so a project suggestion can carry the
// project's folder (where an agent starts). Git worktrees map to their main repo folder.
import { readFileSync, statSync } from 'node:fs';
import { win32 } from 'node:path';

export interface SessionRecord {
  tool: 'codex' | 'claude';
  sessionId: string;
  cwd: string;
  project?: string;
}

/** Small fs surface so the mapping is testable without real folders. */
export interface FolderFs {
  /** 'dir' | 'file' | null (missing). */
  kind(path: string): 'dir' | 'file' | null;
  read(path: string): string;
}

export const realFs: FolderFs = {
  kind(path) {
    try {
      const s = statSync(path);
      return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
    } catch {
      return null;
    }
  },
  read: (path) => readFileSync(path, 'utf8'),
};

const norm = (p: string) => win32.normalize(p).replace(/[\\/]+$/, '');
const same = (a: string, b: string) => norm(a).toLowerCase() === norm(b).toLowerCase();

/**
 * The folder to record for a chat that ran in `cwd`: the root of the git repo it is in (walking up, but never
 * to or above the home folder, which may itself be a repo), with a linked worktree (`.git` FILE saying
 * `gitdir: <repo>\.git\worktrees\<name>`) mapped to its main repo. `<repo>\.claude\worktrees\<name>` folders
 * map to `<repo>` even after the worktree was removed. Anything else is returned as is (the server decides
 * whether the home folder or a tool folder counts as a project).
 */
export function repoFolder(cwd: string, home: string, fs: FolderFs = realFs): string {
  if (!/^[A-Za-z]:[\\/]/.test(cwd.trim())) return cwd.trim();
  const start = norm(cwd.trim());
  const wt = /^(.*?)[\\/]\.(?:claude|codex)[\\/]worktrees[\\/][^\\/]+/i.exec(start);
  if (wt?.[1]) return norm(wt[1]);
  if (same(start, home) || !/^[A-Za-z]:\\/.test(start)) return start;
  const inHome = start.toLowerCase().startsWith(norm(home).toLowerCase() + '\\');
  let dir = start;
  for (let hops = 0; hops < 12; hops++) {
    if (inHome && same(dir, home)) break;
    const git = win32.join(dir, '.git');
    const kind = fs.kind(git);
    if (kind === 'dir') return dir;
    if (kind === 'file') {
      let text = '';
      try {
        text = fs.read(git);
      } catch {
        return dir;
      }
      const m = /^gitdir:\s*(.+)$/m.exec(text);
      if (!m) return dir;
      const raw = m[1]!.trim();
      const gitdir = win32.isAbsolute(raw) ? raw : win32.resolve(dir, raw);
      // <main>\.git\worktrees\<name>  ->  <main>
      const main = /^(.*?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/i.exec(norm(gitdir));
      return main?.[1] ? norm(main[1]) : dir;
    }
    const up = win32.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
}
