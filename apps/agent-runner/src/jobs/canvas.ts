// canvas (every 6 h): read upcoming assignments and recent announcements with the keepalive's cookies,
// drop everything already in Atlas (find_sources on the Canvas id: items, and suggestions in any state),
// and have the CLI propose tasks. Where each one goes is decided HERE, not by the model: one place per
// class inside Academics → Cal Poly (an existing place with the same course code is reused; otherwise the
// suggestion carries the path and approving it makes the missing levels once). After the run every
// suggestion's parent/home is checked; a wrong one is withdrawn and proposed again in the right place.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Canvas, CanvasAuthError, cookieHeader, type CanvasItem } from '../canvas';
import { countingDrops, learnedRules } from '../learned';
import { prompt, type JobContext, type JobOutcome } from '../runner';
import { PROPOSE_TOOLS } from './links';

const AREA = 'Academics';
const DISTRICT = 'Cal Poly';
/** Items with no course (a personal calendar event) still go in a place. */
const NO_COURSE = 'Other coursework';

export interface CanvasJobDeps {
  /** Tests inject a fake Canvas. */
  canvas?: (ctx: JobContext) => { upcoming: Canvas['upcoming'] };
}

interface SourceMatch {
  ref: string;
  nodes: unknown[];
  suggestions: { id: string; title: string; state: string; by?: string; parentId?: string | null; home?: Home }[];
}
interface Home {
  kind: 'area';
  title: string;
  district?: string;
  place?: string;
}
type Where = { parentId: string; home?: undefined } | { home: Home; parentId?: undefined };
type WorldPlace = { id: string; kind: string; name: string; parentId: string | null };

const norm = (s: string) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const CODE = /\b([A-Za-z]{2,5})[\s_-]*(\d{3,4})\b/;

/** "CSC 4553" from "CSC-4553-01 Operating Systems", or null. */
export function courseCode(s: string | null | undefined): string | null {
  const m = s ? CODE.exec(s) : null;
  return m ? `${m[1]!.toUpperCase()} ${m[2]}` : null;
}

/** The place title for a Canvas course: course code + short name ("CSC 4553 Operating Systems"). */
export function coursePlaceTitle(course: string | null | undefined): string {
  const raw = (course ?? '').trim();
  if (!raw) return NO_COURSE;
  const m = CODE.exec(raw);
  let rest = m ? raw.slice(0, m.index) + ' ' + raw.slice(m.index + m[0].length) : raw;
  rest = rest
    .replace(/^(?:\s*[-_]\s*[A-Za-z]?\d{1,4}\b)+/, ' ') // section/term right after the code: "-01", "-S01-2268" (Cal Poly)
    .replace(/\((?:[^)]*\d[^)]*)\)|\[[^\]]*\]/g, ' ') // "(01)", "(Fall 2026)", "[2268]"
    .replace(/\b(?:fall|winter|spring|summer)\s*'?\d{2,4}\b/gi, ' ')
    .replace(/\b(?:sec(?:tion)?\.?\s*)?\d{1,4}\b/gi, (x) => (/[a-z]/i.test(x) || x.length >= 2 ? ' ' : x))
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:|,._/]+|[\s\-–—:|,._/]+$/g, '')
    .trim();
  const code = m ? `${m[1]!.toUpperCase()} ${m[2]}` : null;
  return (code ? `${code} ${rest}` : rest || raw).trim().slice(0, 300);
}

/** An existing class place for this course: same course code, or (no code) the same leading name. */
export function matchCoursePlace(course: string | null, places: { id: string; name: string }[]): { id: string; name: string } | undefined {
  const code = courseCode(course);
  if (code) return places.find((p) => courseCode(p.name) === code);
  const want = norm(coursePlaceTitle(course));
  return places.find((p) => norm(p.name) === want || norm(p.name).startsWith(want + ' ') || want.startsWith(norm(p.name) + ' '));
}

async function known(ctx: JobContext, refs: string[]): Promise<Map<string, SourceMatch>> {
  const have = new Map<string, SourceMatch>();
  for (let i = 0; i < refs.length; i += 100) {
    const m = (await ctx.atlas.call('find_sources', { refs: refs.slice(i, i + 100) })).matches as SourceMatch[];
    for (const x of m) if (x.nodes.length || x.suggestions.length) have.set(x.ref, x);
  }
  return have;
}

const sameHome = (a: Home | undefined, b: Home) =>
  !!a && a.kind === 'area' && norm(a.title) === norm(b.title) && norm(a.district ?? '') === norm(b.district ?? '') && norm(a.place ?? '') === norm(b.place ?? '');
const placedRight = (s: SourceMatch['suggestions'][number], w: Where) => (w.parentId ? s.parentId === w.parentId && !s.home : sameHome(s.home, w.home!));

export function canvasJob(deps: CanvasJobDeps = {}) {
  return countingDrops(async (ctx: JobContext): Promise<JobOutcome> => {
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

    // where they go: the Cal Poly district (under its area) and one place per class inside it
    const world = ((await atlas.call('get_world')).places ?? []) as WorldPlace[];
    const calPoly = world.find((p) => p.kind === 'district' && norm(p.name) === norm(DISTRICT)) ?? world.find((p) => p.kind === 'district' && /cal poly/i.test(p.name));
    const area = calPoly ? world.find((p) => p.id === calPoly.parentId) : undefined;
    const classes = calPoly
      ? (((await atlas.call('get_world', { ids: [calPoly.id] })).places ?? []) as WorldPlace[]).filter((p) => p.kind === 'place' && p.parentId === calPoly.id)
      : [];
    const whereFor = (i: CanvasItem): Where => {
      const hit = matchCoursePlace(i.course, classes);
      if (hit) return { parentId: hit.id };
      return { home: { kind: 'area', title: area?.name ?? AREA, district: calPoly?.name ?? DISTRICT, place: coursePlaceTitle(i.course) } };
    };
    const planned = fresh.map((i) => ({ ...i, where: whereFor(i) }));
    const whereText = (w: Where) => (w.parentId ? `parentId: "${w.parentId}"` : `home: ${JSON.stringify(w.home)}`);

    const learned = await learnedRules(ctx, 'canvas');
    const dir = join(config.workDir, 'canvas', ctx.now().toISOString().replace(/[:.]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'canvas-new.json'), JSON.stringify({ calPolyId: calPoly?.id ?? null, items: planned.map(({ where, ...i }) => ({ ...i, ...where })) }, null, 2) + '\n');
    const r = await ctx.invoke({
      prompt: prompt('canvas', {
        where: calPoly
          ? `${area?.name ?? AREA} → ${calPoly.name} (district id \`${calPoly.id}\`), one place per class.`
          : `There is no ${DISTRICT} district yet: approving the first suggestion creates ${AREA} → ${DISTRICT} and the class place.`,
        courses: classes.length ? classes.map((c) => `- ${c.name} (id ${c.id})`).join('\n') : '(no class places yet)',
        count: planned.length,
        items: planned
          .map((i) => `- ref ${i.ref} | ${i.type} | ${i.title} | course: ${i.course ?? '?'} | due: ${i.due ?? 'none'} | url: ${i.url ?? '-'}\n  where: ${whereText(i.where)}${i.excerpt ? `\n  ${i.excerpt.replace(/\n/g, ' ').slice(0, 300)}` : ''}`)
          .join('\n'),
      }) + learned,
      cwd: dir,
      allowedTools: PROPOSE_TOOLS,
      codexSandbox: 'read-only',
      tier: ctx.tierFor(planned.length),
    });

    // check the CLI put each one where it was told; withdraw and re-propose the ones it did not
    const after = await known(ctx, planned.map((i) => i.ref));
    let repaired = 0;
    for (const item of planned) {
      const mine = (after.get(item.ref)?.suggestions ?? []).filter((s) => s.state === 'pending' && s.by === config.tokenName);
      for (const s of mine.filter((x) => !placedRight(x, item.where))) {
        await atlas.call('withdraw_suggestion', { id: s.id });
        await atlas.call('propose', {
          op: { op: 'create_node', node: {
            kind: 'task', title: (s.title.split('“')[1]?.split('”')[0] ?? item.title).trim() || item.title, ...item.where,
            ...(item.due ? { dueAt: item.due } : {}), bodyMd: item.url ?? '',
            sources: [{ tool: 'canvas', sessionId: item.ref.replace(/^canvas:/, ''), url: item.url, excerpt: item.excerpt.slice(0, 300) }],
          } },
          reason: `New on Canvas: ${item.course ?? 'Cal Poly'}${item.due ? `, due ${item.due.slice(0, 10)}` : ''}`,
          source: item.ref,
        });
        repaired++;
      }
    }
    const proposed = planned.filter((i) => after.has(i.ref)).length;
    const fixed = repaired ? `; ${repaired} moved to the right class` : '';
    if (!r.ok) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${proposed} of ${planned.length} new Canvas items proposed${fixed}` };
    // the agent saw them all: don't send the ones it chose to skip again
    status.update((s) => {
      s.canvasSeen = [...new Set([...s.canvasSeen, ...planned.map((i) => i.ref)])].slice(-2000);
    });
    return { result: 'ok', message: `${proposed} of ${planned.length} new Canvas items proposed${fixed}` };
  });
}
