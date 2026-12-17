import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  IMPORT_BATCH_LIMIT, compactTree, importCandidates, importExcerpt, planImportHomes, routes,
  type ImportCandidate, type ImportClaimResult, type ImportExcerpt, type ImportSessionFolder, type TreeNode,
} from '@atlas/core/api';
import { countingDrops, learnedRules } from '../learned';
import { prompt, type JobContext, type JobFn, type JobOutcome } from '../runner';

type Target = ImportClaimResult['targets'][number];
type SourceMatch = { ref: string; nodes: { title: string }[]; suggestions: { title: string; state: string }[] };
const sourceRef = (excerpt: ImportExcerpt) => `${excerpt.tool}:${excerpt.sessionId}`;
const normalize = (title: string) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function pendingImports(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((file) => file.isFile() && file.name.endsWith('.json'))
    .map((file) => join(dir, file.name)).sort();
}

function readInbox(file: string): ImportExcerpt[] {
  try {
    const { excerpts } = JSON.parse(readFileSync(file, 'utf8')) as { excerpts?: Record<string, unknown>[] };
    return (excerpts ?? []).flatMap((row) => {
      if (!row || typeof row.id !== 'string') return [];
      const id = /^[0-9a-f]{64}$/.test(row.id) ? row.id : createHash('sha256').update(row.id).digest('hex');
      const parsed = importExcerpt.safeParse({ project: '', role: 'user', ...row, id });
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

function moveTo(file: string, sub: string) {
  const target = join(dirname(file), sub);
  mkdirSync(target, { recursive: true });
  renameSync(file, join(target, basename(file)));
}

async function request(ctx: JobContext, route: typeof routes.importClaim | typeof routes.importAck | typeof routes.importRelease, body: unknown) {
  const res = await fetch(new URL(`/api${route.path}`, ctx.config.mcpUrl), {
    method: route.method,
    headers: { authorization: `Bearer ${ctx.config.mcpToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Atlas ${route.path} returned HTTP ${res.status}`);
  }
  return res.json() as Promise<unknown>;
}

async function extractCandidates(ctx: JobContext, excerpts: ImportExcerpt[], targets: Target[], sessions: ImportSessionFolder[] = []) {
  ctx.ensureCli();
  const learned = await learnedRules(ctx, 'extract');
  // LOCATIONS: each session's project folder (null: the home or a tool folder, so the chat is classified by content)
  const folders = new Map(sessions.map((s) => [`${s.tool}:${s.sessionId}`, s.folder]));
  const grouped = new Map<string, { project: string; folder?: string | null; ref: string; excerpts: ImportExcerpt[] }>();
  for (const excerpt of excerpts) {
    const ref = sourceRef(excerpt);
    const key = JSON.stringify([excerpt.project, ref]);
    if (!grouped.has(key)) grouped.set(key, { project: excerpt.project, ...(folders.has(ref) ? { folder: folders.get(ref) ?? null } : {}), ref, excerpts: [] });
    grouped.get(key)!.excerpts.push(excerpt);
  }
  const groups = [...grouped.values()];
  const refs = [...new Set(groups.map(({ ref }) => ref))];
  const { matches = [] } = await ctx.atlas.call<{ matches?: SourceMatch[] }>('find_sources', { refs });
  const previous = matches.filter((m) => m.nodes.length || m.suggestions.length);
  const root = join(ctx.config.workDir, 'extract');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'run-'));
  try {
    // the island's area › district › place tree, compact, so homes reuse what exists
    const tree = compactTree(targets).split('\n').filter(Boolean);
    writeFileSync(join(dir, 'excerpts.json'), JSON.stringify({ groups, tree, targets, previous }, null, 2) + '\n');
    const result = await ctx.invoke({
      prompt: prompt('extract', { sessions: refs.length, count: excerpts.length }) + learned,
      cwd: dir,
      allowedTools: ['Read', 'Write'],
      isolated: true,
      codexSandbox: 'workspace-write',
      tier: ctx.tierFor(excerpts.length),
    });
    if (!result.ok) throw new Error(`${result.cli} ${result.timedOut ? 'timed out' : `exited with ${result.code}`}; imports will be retried`);
    const file = join(dir, 'proposals.json');
    const info = existsSync(file) ? statSync(file, { throwIfNoEntry: false }) : undefined;
    let raw: unknown;
    if (info?.isFile() && info.size < 128 * 1024) {
      try {
        raw = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        // An incomplete or malformed result is retried along with the imported excerpts.
      }
    }
    const candidates = importCandidates.safeParse(raw);
    if (!candidates.success) throw new Error('The extraction CLI did not produce valid proposals.json; imports will be retried');
    return { sessions: refs.length, candidates: candidates.data, previous };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function postInboxSuggestions(ctx: JobContext, excerpts: ImportExcerpt[], candidates: ImportCandidate[], previous: SourceMatch[], tree: TreeNode[]) {
  const byId = new Map(excerpts.map((excerpt) => [excerpt.id, excerpt]));
  const seen = new Set<string>();
  let proposed = 0;
  const usable = candidates.filter((c) => byId.has(c.excerptId));
  for (const { candidate, kind, parentId, home, existingId } of planImportHomes(usable, tree, (id) => byId.get(id)?.project ?? '')) {
    const { excerptId, title, bodyMd, reason } = candidate;
    const excerpt = byId.get(excerptId)!;
    const ref = sourceRef(excerpt);
    if (existingId) {
      // the project is already a place: a status update, once per chat session
      if (!bodyMd.trim() || seen.has(`update:${existingId}`)
        || previous.find((m) => m.ref === ref)?.suggestions.some((s) => s.title === `Edit “${tree.find((n) => n.id === existingId)?.title}”`)) continue;
      const made = await ctx.atlas.call<{ proposed?: boolean }>('propose', { op: { op: 'update_node', id: existingId, patch: { bodyMd: bodyMd.trim() } }, reason, source: ref });
      seen.add(`update:${existingId}`);
      if (made?.proposed !== false) proposed++; // false: the server refused it (dismissed before, or stale)
      continue;
    }
    const name = normalize(title);
    const key = JSON.stringify([kind, kind === 'place' ? null : parentId ?? [home?.title, home?.district, home?.place].map((x) => normalize(x ?? '')), name]);
    if (seen.has(key)) continue;
    const match = previous.find((m) => m.ref === ref);
    if (match?.nodes.some((n) => normalize(n.title) === name)
      || match?.suggestions.some((s) => normalize(s.title.split('“')[1]?.split('”')[0] ?? s.title) === name)) continue;
    const { results } = await ctx.atlas.call<{ results: { title: string }[] }>('search', {
      query: title.slice(0, 200), types: kind === 'place' ? ['project', 'place'] : [kind],
      ...(kind === 'place' || !parentId ? {} : { under: parentId }),
    });
    if (results.some((item) => normalize(item.title) === name)) continue;
    const made = await ctx.atlas.call<{ proposed?: boolean }>('propose', {
      op: { op: 'create_node', node: { kind, title, ...(parentId ? { parentId } : { home }), bodyMd, sources: [{
        tool: excerpt.tool, sessionId: excerpt.sessionId, at: excerpt.at, excerpt: excerpt.text.slice(0, 300),
      }] } }, reason, source: ref,
    });
    seen.add(key);
    if (made?.proposed !== false) proposed++;
  }
  return proposed;
}

/** Every area, district and place (get_world lists places only for the ids it is given). */
async function islandTree(ctx: JobContext): Promise<TreeNode[]> {
  type P = { id: string; kind: string; name: string; parentId: string | null };
  const { places: top } = await ctx.atlas.call<{ places: P[] }>('get_world');
  const all = new Map(top.map((p) => [p.id, p]));
  const ids = top.map((p) => p.id);
  for (let i = 0; i < ids.length; i += 50) {
    const { places } = await ctx.atlas.call<{ places: P[] }>('get_world', { ids: ids.slice(i, i + 50) });
    for (const p of places) all.set(p.id, p);
  }
  return [...all.values()].map(({ id, kind, name, parentId }) => ({ id, kind, title: name, parentId }));
}

function outcome(excerpts: number, sessions: number, proposed: number): JobOutcome {
  return { result: 'ok', message: `${excerpts} chat memories from ${sessions} sessions → ${proposed} proposals` };
}

async function extractInbox(ctx: JobContext): Promise<JobOutcome> {
  for (const file of pendingImports(ctx.config.importsDir)) {
    const rows = readInbox(file);
    if (!rows.length) {
      moveTo(file, 'failed');
      continue;
    }
    const excerpts = rows.slice(0, IMPORT_BATCH_LIMIT);
    const targets: Target[] = await islandTree(ctx);
    const { candidates, sessions, previous } = await extractCandidates(ctx, excerpts, targets);
    const proposed = await postInboxSuggestions(ctx, excerpts, candidates, previous, targets);
    if (rows.length > excerpts.length) {
      const temp = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temp, JSON.stringify({ excerpts: rows.slice(excerpts.length) }));
      renameSync(temp, file);
    } else {
      moveTo(file, 'done');
    }
    return outcome(excerpts.length, sessions, proposed);
  }
  return { result: 'idle', message: 'no imports waiting' };
}

export const extractJob: JobFn = countingDrops(extractJobInner);

async function extractJobInner(ctx: JobContext): Promise<JobOutcome> {
  const { importClaim, importAck, importRelease } = routes;
  const { claimId, excerpts, targets, sessions: folders } = importClaim.res.parse(await request(ctx, importClaim, {}));
  if (!claimId) return extractInbox(ctx);

  let acknowledged = false;
  try {
    const { candidates, sessions } = await extractCandidates(ctx, excerpts, targets, folders);
    const { proposed } = importAck.res.parse(await request(ctx, importAck, { claimId, candidates }));
    acknowledged = true;
    return outcome(excerpts.length, sessions, proposed);
  } finally {
    if (!acknowledged) {
      await request(ctx, importRelease, { claimId }).catch(() => ctx.log('Could not release the import claim; it will expire'));
    }
  }
}
