// LOCATIONS: the `atlas-open:` link handler. The Atlas web app links a folder/file location as
// `atlas-open:<encodeURIComponent(path)>`; Windows hands that URL to this script (through the hidden
// open-link.vbs launcher, in the ATLAS_OPEN_URL variable). It only REVEALS the target in File Explorer:
// a folder opens in Explorer, a file is selected in its folder. It never runs or opens the file itself, and
// it refuses anything that is not an existing local drive path.
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCHEME = 'atlas-open:';
const MAX_URL = 4000;
const MAX_PATH = 400;
// exactly what encodeURIComponent produces, so raw quotes, spaces, slashes, backslashes, &, | and the like
// in the URL are refused before decoding
const ENCODED = /^[A-Za-z0-9%\-_.!~*'()]+$/;
// eslint-disable-next-line no-control-regex
const BAD_SEGMENT = /[<>:"|?*\u0000-\u001f\u007f]/;

export type Parsed = { ok: true; path: string } | { ok: false; error: string };

/** `atlas-open:C%3A%5CUsers%5Cme%5CMusic` -> `C:\Users\me\Music`, or why not. */
export function parseOpenUrl(url: unknown): Parsed {
  if (typeof url !== 'string' || !url) return { ok: false, error: 'no link' };
  if (url.length > MAX_URL) return { ok: false, error: 'link too long' };
  if (url.slice(0, SCHEME.length).toLowerCase() !== SCHEME) return { ok: false, error: 'not an atlas-open link' };
  // some browsers send atlas-open://<path>/
  const rest = url.slice(SCHEME.length).replace(/^\/\//, '').replace(/\/$/, '');
  if (!rest || !ENCODED.test(rest)) return { ok: false, error: 'the link has characters it should not' };
  let path: string;
  try {
    path = decodeURIComponent(rest);
  } catch {
    return { ok: false, error: 'the link is not encoded properly' };
  }
  return checkPath(path);
}

/** A local drive path as the web app writes it (normalized): `C:\a\b`, `C:\`. Nothing else. */
export function checkPath(path: string): Parsed {
  if (path.length > MAX_PATH) return { ok: false, error: 'path too long' };
  if (path.startsWith('\\\\') || path.startsWith('//')) return { ok: false, error: 'network paths are not opened' };
  if (!/^[A-Za-z]:\\/.test(path)) return { ok: false, error: 'not a drive path' };
  if (path.includes('/')) return { ok: false, error: 'not a normalized path' };
  const segments = path.slice(3).split('\\');
  if (path.length > 3) {
    for (const s of segments) {
      if (!s) return { ok: false, error: 'empty path segment' };
      if (s === '.' || s === '..') return { ok: false, error: 'relative path segment' };
      if (BAD_SEGMENT.test(s)) return { ok: false, error: 'characters Windows does not allow' };
    }
  }
  return { ok: true, path };
}

/**
 * Explorer's arguments (passed verbatim: Explorer does its own parsing): a folder opens, a file is selected
 * in its folder. The path never holds a quote (checkPath), so quoting it is safe.
 */
export function explorerArgs(path: string, kind: 'dir' | 'file'): string[] {
  const quoted = /^[A-Za-z]:\\$/.test(path) ? path : `"${path}"`;
  return kind === 'dir' ? [quoted] : [`/select,${quoted}`];
}

export interface RevealDeps {
  kind(path: string): 'dir' | 'file' | null;
  run(exe: string, args: string[]): void;
  explorer: string;
}

export const realDeps: RevealDeps = {
  kind(path) {
    try {
      const s = statSync(path);
      return s.isDirectory() ? 'dir' : s.isFile() ? 'file' : null;
    } catch {
      return null;
    }
  },
  run(exe, args) {
    // an argument array, no shell; verbatim so Explorer sees /select,"C:\a b\c.wav" as written
    spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: true, shell: false }).unref();
  },
  explorer: join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'),
};

/** Reveal what an atlas-open link points at. Returns an exit code (0 = shown). */
export function reveal(url: unknown, deps: RevealDeps = realDeps): { code: number; error?: string } {
  const p = parseOpenUrl(url);
  if (!p.ok) return { code: 2, error: p.error };
  const kind = deps.kind(p.path);
  if (!kind) return { code: 3, error: 'not found on this PC' };
  deps.run(deps.explorer, explorerArgs(p.path, kind));
  return { code: 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // the launcher passes the URL in the environment (never on a command line Windows would re-parse)
  if (process.platform !== 'win32') process.exitCode = 1;
  else process.exitCode = reveal(process.env.ATLAS_OPEN_URL ?? process.argv[2]).code;
}
