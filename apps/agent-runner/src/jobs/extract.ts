// extract (when imports arrive): turn uploaded chat excerpts into proposed projects, tasks and decisions,
// each with a source ref back to its session. The importer itself is P6; until then excerpts arrive as
// JSON files in an inbox folder (<state>/imports/*.json), which is also what the tests use:
//   { "excerpts": [ { "id": "...", "tool": "codex" | "claude", "sessionId": "...", "at": "ISO",
//                     "project": "optional working folder name", "role": "user" | "assistant", "text": "≤ 2 KB" } ] }
// Processed files move to imports/done/.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prompt, type JobContext, type JobOutcome } from '../runner';
import { PROPOSE_TOOLS } from './links';

export interface Excerpt {
  id: string;
  tool: 'codex' | 'claude';
  sessionId: string;
  at: string;
  project?: string;
  role?: string;
  text: string;
}

const MAX_EXCERPTS = 40;

export function pendingImports(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f));
}

function readExcerpts(file: string): Excerpt[] {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { excerpts?: Excerpt[] };
    return (j.excerpts ?? []).filter((e) => e && e.sessionId && e.text && (e.tool === 'codex' || e.tool === 'claude'));
  } catch {
    return [];
  }
}

function moveTo(file: string, sub: string) {
  const dir = join(file, '..', sub);
  mkdirSync(dir, { recursive: true });
  renameSync(file, join(dir, file.split(/[\\/]/).pop()!));
}

export async function extractJob(ctx: JobContext): Promise<JobOutcome> {
  const { config, atlas } = ctx;
  const files = pendingImports(config.importsDir);
  if (!files.length) return { result: 'idle', message: 'no imports waiting' };

  const batch: string[] = [];
  const excerpts: Excerpt[] = [];
  for (const f of files) {
    const ex = readExcerpts(f);
    if (!ex.length) {
      moveTo(f, 'failed');
      continue;
    }
    if (excerpts.length && excerpts.length + ex.length > MAX_EXCERPTS) break;
    batch.push(f);
    excerpts.push(...ex.slice(0, MAX_EXCERPTS));
  }
  if (!excerpts.length) return { result: 'idle', message: 'import files had no usable excerpts' };

  // what each session already produced, so a re-run adds only what is new
  const refs = [...new Set(excerpts.map((e) => `${e.tool}:${e.sessionId}`))];
  const matches = ((await atlas.call('find_sources', { refs })).matches ?? []) as { ref: string; nodes: { title: string }[]; suggestions: { title: string; state: string }[] }[];
  const already = matches
    .filter((m) => m.nodes.length || m.suggestions.length)
    .map((m) => `- ${m.ref}: ${[...m.nodes.map((n) => n.title), ...m.suggestions.map((s) => `${s.title} (${s.state})`)].slice(0, 8).join('; ')}`)
    .join('\n');

  const bySession = new Map<string, Excerpt[]>();
  for (const e of excerpts) {
    const k = `${e.tool}:${e.sessionId}`;
    if (!bySession.has(k)) bySession.set(k, []);
    bySession.get(k)!.push(e);
  }
  const text = [...bySession.entries()]
    .map(([ref, ex]) => `### ${ref}${ex[0]!.project ? ` (project folder: ${ex[0]!.project})` : ''}\n${ex.map((e) => `[${e.at} ${e.role ?? ''}] ${e.text.slice(0, 2000)}`).join('\n')}`)
    .join('\n\n');

  const dir = join(config.workDir, 'extract', ctx.now().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'excerpts.json'), JSON.stringify({ excerpts }, null, 2) + '\n');
  const before = (await atlas.call('list_suggestions', { state: 'pending' })).pendingCount as number;
  const r = await ctx.invoke({
    prompt: prompt('extract', { sessions: bySession.size, count: excerpts.length, excerpts: text, already: already || '(nothing yet)' }),
    cwd: dir,
    allowedTools: PROPOSE_TOOLS,
    codexSandbox: 'read-only',
    tier: ctx.tierFor(excerpts.length),
  });
  const made = Math.max(0, ((await atlas.call('list_suggestions', { state: 'pending' })).pendingCount as number) - before);
  if (!r.ok) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${made} proposals made; files left in the inbox` };
  for (const f of batch) moveTo(f, 'done');
  return { result: 'ok', message: `${excerpts.length} excerpts from ${bySession.size} sessions → ${made} proposals` };
}
