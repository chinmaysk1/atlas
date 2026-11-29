// canvas (every 6 h): read upcoming assignments and recent announcements with the keepalive's cookies,
// drop everything already in Atlas (find_sources on the Canvas id: items, and suggestions in any state),
// and have the CLI propose tasks under Academics → Cal Poly (or the matching course place).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Canvas, CanvasAuthError, cookieHeader, type CanvasItem } from '../canvas';
import { prompt, type JobContext, type JobOutcome } from '../runner';
import { PROPOSE_TOOLS } from './links';

/** Where Canvas tasks go when the island has no Cal Poly district: approval creates (or reuses) both levels. */
const NEW_HOME = { kind: 'area', title: 'Academics', district: 'Cal Poly' } as const;

export interface CanvasJobDeps {
  /** Tests inject a fake Canvas. */
  canvas?: (ctx: JobContext) => { upcoming: Canvas['upcoming'] };
}

interface SourceMatch {
  ref: string;
  nodes: unknown[];
  suggestions: unknown[];
}

async function known(ctx: JobContext, refs: string[]): Promise<Set<string>> {
  const have = new Set<string>();
  for (let i = 0; i < refs.length; i += 100) {
    const m = (await ctx.atlas.call('find_sources', { refs: refs.slice(i, i + 100) })).matches as SourceMatch[];
    for (const x of m) if (x.nodes.length || x.suggestions.length) have.add(x.ref);
  }
  return have;
}

export function canvasJob(deps: CanvasJobDeps = {}) {
  return async (ctx: JobContext): Promise<JobOutcome> => {
    const { config, atlas, status } = ctx;
    let client: { upcoming: Canvas['upcoming'] };
    if (deps.canvas) client = deps.canvas(ctx);
    else {
      const { baseUrl, cookiesFile } = config.canvas;
      if (!baseUrl || !cookiesFile || !existsSync(cookiesFile)) return { result: 'idle', message: 'Canvas is not configured (CANVAS_BASE_URL and the cookie mount)' };
      try {
        client = new Canvas(baseUrl, cookieHeader(cookiesFile, baseUrl));
      } catch (e) {
        return { result: 'error', message: e instanceof Error ? e.message : String(e) };
      }
    }
    let items: CanvasItem[];
    try {
      items = await client.upcoming(ctx.now(), config.canvas.days, config.canvas.announcementDays);
    } catch (e) {
      if (e instanceof CanvasAuthError) return { result: 'error', message: e.message };
      throw e;
    }
    const seen = new Set(status.read().canvasSeen);
    const candidates = items.filter((i) => !i.submitted && !seen.has(i.ref));
    const have = await known(ctx, candidates.map((i) => i.ref));
    const fresh = candidates.filter((i) => !have.has(i.ref)).slice(0, 30);
    if (!fresh.length) return { result: 'idle', message: `${items.length} Canvas items, nothing new` };

    // where they go: the Cal Poly district under Academics, and its course places
    const hits = ((await atlas.call('search', { query: 'Cal Poly', types: ['district', 'area', 'place'], limit: 10 })).results ?? []) as { id: string; kind: string; title: string; where: string | null }[];
    const calPoly = hits.find((h) => h.kind === 'district' && /cal poly/i.test(h.title)) ?? hits.find((h) => /cal poly/i.test(h.title));
    // a blank island has no Cal Poly yet: propose with a home, and approving the first one makes Academics → Cal Poly
    const courses = calPoly
      ? ((await atlas.call('get_world', { ids: [calPoly.id] })).places as { id: string; kind: string; name: string; parentId: string | null }[] | undefined ?? []).filter((p) => p.parentId === calPoly.id)
      : [];
    const home = calPoly ? null : NEW_HOME;

    const dir = join(config.workDir, 'canvas', ctx.now().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'canvas-new.json'), JSON.stringify({ calPolyId: calPoly?.id ?? null, home, courses, items: fresh }, null, 2) + '\n');
    const r = await ctx.invoke({
      prompt: prompt('canvas', {
        where: calPoly
          ? 'The Cal Poly district (under Academics): id `' + calPoly.id + '`. Use `parentId: "' + calPoly.id + '"`.'
          : 'There is no Cal Poly district yet. Do NOT pass `parentId`; pass `home: ' + JSON.stringify(NEW_HOME) + '` on every create_node (approving the first suggestion creates Academics → Cal Poly, later ones reuse it).',
        courses: courses.length ? courses.map((c) => `- ${c.name} (id ${c.id})`).join('\n') : '(no course places yet)',
        count: fresh.length,
        items: fresh
          .map((i) => `- ref ${i.ref} | ${i.type} | ${i.title} | course: ${i.course ?? '?'} | due: ${i.due ?? 'none'} | url: ${i.url ?? '-'}${i.excerpt ? `\n  ${i.excerpt.replace(/\n/g, ' ').slice(0, 300)}` : ''}`)
          .join('\n'),
      }),
      cwd: dir,
      allowedTools: PROPOSE_TOOLS,
      codexSandbox: 'read-only',
      tier: ctx.tierFor(fresh.length),
    });
    const after = await known(ctx, fresh.map((i) => i.ref));
    const proposed = fresh.filter((i) => after.has(i.ref)).length;
    if (!r.ok) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${proposed} of ${fresh.length} new Canvas items proposed` };
    // the agent saw them all: don't send the ones it chose to skip again
    status.update((s) => {
      s.canvasSeen = [...new Set([...s.canvasSeen, ...fresh.map((i) => i.ref)])].slice(-2000);
    });
    return { result: 'ok', message: `${proposed} of ${fresh.length} new Canvas items proposed` };
  };
}
