// Where imported chat suggestions land (pure, so the server's import ack and the runner's inbox fallback
// agree). Only big things come from chats: projects, the user's own to-dos and someday ideas (never
// decisions or build chatter). The rule: a task or idea always goes in a PLACE (its project), never loose in
// an area or district. A project is itself a place inside a district (a theme category: Software, Trading, Music...)
// inside an area (Projects). When a level is missing the suggestion carries a home path and approving it
// makes what is missing, once (see resolveHomePathTx).
import type { ImportCandidate } from './contract';

export interface TreeNode {
  id: string;
  kind: string;
  title: string;
  parentId: string | null;
}

export interface HomePathInput {
  kind: 'area';
  title: string;
  district?: string;
  place?: string;
}

export interface PlannedImport {
  candidate: ImportCandidate;
  /** The node kind to create: projects become places. */
  kind: 'place' | 'task' | 'idea';
  /** A project whose place already exists: propose a status update of that place instead of a new one. */
  existingId?: string;
  /** An existing parent, or null when `home` says where (approval makes the missing levels). */
  parentId: string | null;
  home: HomePathInput | null;
}

export const IMPORT_AREA = 'Projects';
export const IMPORT_DISTRICT = 'General';
const PLACE_PARENTS = new Set(['place', 'project']);
export const normalizeTitle = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** One line per area/district/place, indented (“Projects › Software › Atlas (place, id …)”), for the model. */
export function compactTree(tree: TreeNode[], max = 300): string {
  const kids = new Map<string | null, TreeNode[]>();
  for (const n of tree) if (['area', 'district', 'place', 'project'].includes(n.kind)) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
  const lines: string[] = [];
  const walk = (parent: string | null, path: string[]) => {
    for (const n of kids.get(parent) ?? []) {
      if (lines.length >= max) return;
      const p = [...path, n.title];
      lines.push(`${p.join(' › ')} (${n.kind}, id ${n.id})`);
      walk(n.id, p);
    }
  };
  walk(null, []);
  return lines.join('\n');
}

/**
 * Decide each candidate's parent or home path. `projectOf` gives the chat's project folder name (the
 * fallback place for an item whose place is unknown). Candidates with no possible place are dropped.
 */
export function planImportHomes(candidates: ImportCandidate[], tree: TreeNode[], projectOf: (excerptId: string) => string): PlannedImport[] {
  const byId = new Map(tree.map((n) => [n.id, n]));
  const up = (n: TreeNode | undefined, kind: string): TreeNode | undefined => {
    for (let x = n, hops = 0; x && hops < 12; x = x.parentId ? byId.get(x.parentId) : undefined, hops++) if (x.kind === kind) return x;
    return undefined;
  };
  const find = (kind: string, parentId: string | null, title: string) =>
    tree.find((n) => n.kind === kind && n.parentId === parentId && normalizeTitle(n.title) === normalizeTitle(title));
  const placeNamed = (title: string) => tree.find((n) => PLACE_PARENTS.has(n.kind) && normalizeTitle(n.title) === normalizeTitle(title));
  /** The deepest existing level of area → district (→ place), or null if one is missing. */
  const existing = (area: string, district?: string, place?: string) => {
    let n = find('area', null, area);
    if (n && district) n = find('district', n.id, district);
    if (n && place) n = find('place', n.id, place);
    return n?.id ?? null;
  };
  const parentOf = (c: ImportCandidate) => (c.parentId ? byId.get(c.parentId) : undefined);

  // projects first, so their items (same batch) can share the path
  const projects = new Map<string, { area: string; district: string; title: string }>();
  const out: PlannedImport[] = [];
  for (const c of candidates.filter((x) => x.kind === 'project')) {
    const parent = parentOf(c);
    const area = c.home?.area ?? up(parent, 'area')?.title ?? IMPORT_AREA;
    const district = c.home?.district ?? up(parent, 'district')?.title ?? IMPORT_DISTRICT;
    projects.set(normalizeTitle(c.title), { area, district, title: c.title });
    const same = placeNamed(c.title);
    if (same) {
      out.push({ candidate: c, kind: 'place', parentId: same.parentId, home: null, existingId: same.id });
      continue;
    }
    const at = existing(area, district);
    out.push({ candidate: c, kind: 'place', parentId: at, home: at ? null : { kind: 'area', title: area, district } });
  }
  for (const c of candidates.filter((x) => x.kind !== 'project')) {
    const kind = c.kind as PlannedImport['kind'];
    const parent = parentOf(c);
    if (parent && PLACE_PARENTS.has(parent.kind) && !c.home?.place) {
      out.push({ candidate: c, kind, parentId: parent.id, home: null });
      continue;
    }
    const place = c.home?.place ?? (projectOf(c.excerptId).trim() || null);
    if (!place) continue;
    const named = placeNamed(place);
    if (named) {
      out.push({ candidate: c, kind, parentId: named.id, home: null });
      continue;
    }
    const batch = projects.get(normalizeTitle(place));
    const area = batch?.area ?? c.home?.area ?? up(parent, 'area')?.title ?? IMPORT_AREA;
    const district = batch?.district ?? c.home?.district ?? up(parent, 'district')?.title ?? IMPORT_DISTRICT;
    // same spelling as the project proposed in this batch, whichever is approved first
    const name = batch?.title ?? place;
    const at = existing(area, district, name);
    out.push({ candidate: c, kind, parentId: at, home: at ? null : { kind: 'area', title: area, district, place: name } });
  }
  return out;
}
