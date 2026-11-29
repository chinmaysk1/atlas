// LOCATIONS: where a project, song or note lives on the user's computer (a folder or file) or elsewhere
// (a link), so the user can jump there and an agent knows where to start. Shared by the server (validation),
// the web app (validation before saving, link targets) and the importer's link handler.

export const LOCATION_KINDS = ['folder', 'file', 'url'] as const;
export type LocationKind = (typeof LOCATION_KINDS)[number];
/** At most this many locations per node. */
export const MAX_LOCATIONS = 20;
export const LOCATION_PATH_MAX = 400;
export const LOCATION_URL_MAX = 2000;
export const LOCATION_LABEL_MAX = 120;
/** The Windows URL protocol the importer registers: it reveals a folder/file in File Explorer, never runs it. */
export const OPEN_SCHEME = 'atlas-open:';

export type LocationCheck = { ok: true; value: string } | { ok: false; error: string };

// characters Windows never allows in a path segment (besides the drive colon) plus control characters
// eslint-disable-next-line no-control-regex
const BAD_PATH_CHARS = /[<>:"|?*\u0000-\u001f\u007f]/;

/**
 * A local Windows drive path, normalized: `C:\Users\me\Music\track1`. Accepts forward slashes and the
 * quotes Explorer's "Copy as path" adds. Rejects UNC/network paths (`\\server\share`), device paths
 * (`\\?\`), relative paths, `..` segments and characters Windows does not allow.
 */
export function normalizeLocalPath(raw: string): LocationCheck {
  let v = raw.trim();
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).trim();
  if (!v) return { ok: false, error: 'Enter a folder or file path.' };
  v = v.replace(/\//g, '\\');
  if (v.startsWith('\\\\')) return { ok: false, error: 'Network paths (\\\\server\\share) are not supported. Use a drive path like C:\\Users\\…' };
  if (!/^[A-Za-z]:\\/.test(v) && !/^[A-Za-z]:$/.test(v)) return { ok: false, error: 'Use a full drive path like C:\\Users\\you\\Music\\track1.' };
  const drive = v.slice(0, 2).toUpperCase();
  const segments = v.slice(2).split('\\').filter(Boolean);
  for (const s of segments) {
    if (BAD_PATH_CHARS.test(s)) return { ok: false, error: 'That path has characters Windows does not allow (< > : " | ? *).' };
    if (s === '.' || s === '..') return { ok: false, error: 'Use the full path without . or .. parts.' };
  }
  const out = `${drive}\\${segments.join('\\')}`;
  if (out.length > LOCATION_PATH_MAX) return { ok: false, error: `Paths can be at most ${LOCATION_PATH_MAX} characters.` };
  return { ok: true, value: out };
}

/** An http(s) link, normalized by the URL parser. No other schemes, no user:password@. */
export function normalizeUrl(raw: string): LocationCheck {
  const v = raw.trim();
  if (!v) return { ok: false, error: 'Enter a link.' };
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return { ok: false, error: 'Links start with https:// (or http://).' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, error: 'Links start with https:// (or http://).' };
  if (u.username || u.password) return { ok: false, error: 'Leave passwords out of links.' };
  if (!u.hostname) return { ok: false, error: 'That link has no site name.' };
  const out = u.toString();
  if (out.length > LOCATION_URL_MAX) return { ok: false, error: `Links can be at most ${LOCATION_URL_MAX} characters.` };
  return { ok: true, value: out };
}

export function checkLocation(kind: LocationKind, value: string): LocationCheck {
  return kind === 'url' ? normalizeUrl(value) : normalizeLocalPath(value);
}

/** What a pasted value probably is: a link, or a path (folder unless it ends in a file extension). */
export function guessLocationKind(value: string): LocationKind {
  const v = value.trim().replace(/^"|"$/g, '');
  if (/^https?:\/\//i.test(v)) return 'url';
  const last = v.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
  return /\.[A-Za-z0-9]{1,8}$/.test(last) && !/^[A-Za-z]:$/.test(last) ? 'file' : 'folder';
}

/** The short name a row shows: the label, else the last path segment, else the link's site. */
export function locationName(loc: { kind: LocationKind; value: string; label?: string | null }): string {
  if (loc.label?.trim()) return loc.label.trim();
  if (loc.kind === 'url') {
    try {
      const u = new URL(loc.value);
      const tail = u.pathname.split('/').filter(Boolean).at(-1);
      return tail ? `${u.hostname} › ${decodeURIComponent(tail)}` : u.hostname;
    } catch {
      return loc.value;
    }
  }
  return loc.value.split('\\').filter(Boolean).at(-1) ?? loc.value;
}

/** The link a row opens: the URL itself, or `atlas-open:<encoded path>` for the Explorer handler. */
export function locationHref(loc: { kind: LocationKind; value: string }): string {
  return loc.kind === 'url' ? loc.value : `${OPEN_SCHEME}${encodeURIComponent(loc.value)}`;
}
