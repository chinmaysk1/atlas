import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  IMPORT_BATCH_LIMIT, importCandidates, importExcerpt, routes, type ImportCandidate, type ImportClaimResult, type ImportExcerpt,
} from '@atlas/core/api';
import { prompt, type JobContext, type JobOutcome } from '../runner';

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

async function extractCandidates(ctx: JobContext, excerpts: ImportExcerpt[], targets: Target[]) {
  ctx.ensureCli();
  const grouped = new Map<string, { project: string; ref: string; excerpts: ImportExcerpt[] }>();
  for (const excerpt of excerpts) {
    const ref = sourceRef(excerpt);
    const key = JSON.stringify([excerpt.project, ref]);
    if (!grouped.has(key)) grouped.set(key, { project: excerpt.project, ref, excerpts: [] });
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
    writeFileSync(join(dir, 'excerpts.json'), JSON.stringify({ groups, targets, previous }, null, 2) + '\n');
    const result = await ctx.invoke({
      prompt: prompt('extract', { sessions: refs.length, count: excerpts.length }),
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

async function postInboxSuggestions(ctx: JobContext, excerpts: ImportExcerpt[], candidates: ImportCandidate[], previous: SourceMatch[]) {
  const byId = new Map(excerpts.map((excerpt) => [excerpt.id, excerpt]));
  const seen = new Set<string>();
  let proposed = 0;
  for (const { excerptId, kind, title, parentId, bodyMd, reason } of candidates) {
    const excerpt = byId.get(excerptId);
    if (!excerpt || !parentId) continue;
    const ref = sourceRef(excerpt);
    const name = normalize(title);
    const key = JSON.stringify([kind, kind === 'project' ? null : parentId, name]);
    if (seen.has(key)) continue;
    const match = previous.find((m) => m.ref === ref);
    if (match?.nodes.some((n) => normalize(n.title) === name)
      || match?.suggestions.some((s) => normalize(s.title.split('“')[1]?.split('”')[0] ?? s.title) === name)) continue;
    const { results } = await ctx.atlas.call<{ results: { title: string }[] }>('search', {
      query: title.slice(0, 200), types: kind === 'project' ? ['project', 'place'] : [kind],
      ...(kind === 'project' ? {} : { under: parentId }),
    });
    if (results.some((item) => normalize(item.title) === name)) continue;
    await ctx.atlas.call('propose', {
      op: { op: 'create_node', node: { kind, title, parentId, bodyMd, sources: [{
        tool: excerpt.tool, sessionId: excerpt.sessionId, at: excerpt.at, excerpt: excerpt.text.slice(0, 300),
      }] } }, reason, source: ref,
    });
    seen.add(key);
    proposed++;
  }
  return proposed;
}

function outcome(excerpts: number, sessions: number, proposed: number): JobOutcome {
  return { result: 'ok', message: `${excerpts} excerpts from ${sessions} sessions → ${proposed} proposals` };
}

async function extractInbox(ctx: JobContext): Promise<JobOutcome> {
  for (const file of pendingImports(ctx.config.importsDir)) {
    const rows = readInbox(file);
    if (!rows.length) {
      moveTo(file, 'failed');
      continue;
    }
    const excerpts = rows.slice(0, IMPORT_BATCH_LIMIT);
    const { places } = await ctx.atlas.call<{ places: (Omit<Target, 'title'> & { name: string })[] }>('get_world');
    const targets: Target[] = places.map(({ id, kind, name, parentId }) => ({ id, kind, title: name, parentId }));
    const { candidates, sessions, previous } = await extractCandidates(ctx, excerpts, targets);
    const proposed = await postInboxSuggestions(ctx, excerpts, candidates, previous);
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

export async function extractJob(ctx: JobContext): Promise<JobOutcome> {
  const { importClaim, importAck, importRelease } = routes;
  const { claimId, excerpts, targets } = importClaim.res.parse(await request(ctx, importClaim, {}));
  if (!claimId) return extractInbox(ctx);

  let acknowledged = false;
  try {
    const { candidates, sessions } = await extractCandidates(ctx, excerpts, targets);
    const { proposed } = importAck.res.parse(await request(ctx, importAck, { claimId, candidates }));
    acknowledged = true;
    return outcome(excerpts.length, sessions, proposed);
  } finally {
    if (!acknowledged) {
      await request(ctx, importRelease, { claimId }).catch(() => ctx.log('Could not release the import claim; it will expire'));
    }
  }
}
