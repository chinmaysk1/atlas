// Every job end to end against the in-process Atlas server, with the fake CLI standing in for Claude Code
// and Codex (it replays canned MCP tool calls through the same config the real CLIs get).
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedId, type ImportCandidate, type ImportExcerpt } from '@atlas/core';
import { PKG_DIR } from '../src/config';
import type { CanvasItem } from '../src/canvas';
import { JOBS } from '../src/jobs';
import { canvasJob } from '../src/jobs/canvas';
import { SUMMARY_TOOLS } from '../src/jobs/links';
import { runJob, type JobFn } from '../src/runner';
import { makeRig, sql, type Rig } from './rig';

const id = seedId;
let rig: Rig;
beforeEach(async () => {
  rig = await makeRig();
});
afterEach(async () => {
  await rig.close();
});
afterAll(async () => {
  await sql.end();
});

const run = (job: keyof typeof JOBS, jobs: Partial<Record<keyof typeof JOBS, JobFn>> = {}) =>
  runJob(job, { config: rig.cfg, status: rig.status, jobs: { ...JOBS, ...jobs }, log: () => {} });

const allYes = { purpose: { means: 'a ramen kitchen', evidence: 'its notes', heroFits: true }, items: Array.from({ length: 12 }, (_, i) => ({ n: i + 1, ok: true, note: 'checked in preview.png' })), summary: 'calm ramen kitchen' };
const RAMEN = join(PKG_DIR, 'fixtures/ramen-kitchen/model.ts');

async function ramenPlaceholder() {
  // the P3 flow: a recipe note that needs a new Kitchen place, which has no kit piece → placeholder + job
  const r = await rig.svc.nodes.create({ kind: 'note', title: 'Spicy miso ramen recipe', home: { kind: 'place', title: 'Kitchen', parentId: id('personal') } }, 'you');
  const kitchen = r.node.parentId!;
  const w = await rig.svc.world.get();
  expect(w.places.find((p) => p.id === kitchen)?.placeholder).toBe(true);
  return kitchen;
}

describe('assets', () => {
  it('idle (no CLI run) when nothing is queued', async () => {
    await sql`DELETE FROM asset_jobs`;
    const r = await run('assets');
    expect(r).toEqual({ result: 'idle', message: 'no asset jobs queued' });
    expect(rig.invocations()).toHaveLength(0);
  });

  it('a ramen placeholder becomes a custom model: claimed, built, self-checked, submitted, swapped in', async () => {
    await sql`DELETE FROM asset_jobs`;
    const kitchen = await ramenPlaceholder();
    rig.script({ steps: [{ copy: RAMEN, to: 'model.ts' }, { write: 'selfcheck.json', json: allYes }, { print: 'Built a ramen kitchen.' }] });
    const r = await run('assets');
    expect(r.result).toBe('ok');
    expect(r.message).toMatch(/built Kitchen/);
    const w = await rig.svc.world.get();
    const place = w.places.find((p) => p.id === kitchen)!;
    expect(place.placeholder).toBe(false);
    expect(place.assetUrl).toMatch(/^\/api\/assets\/.+\.glb$/);
    const files = readdirSync(join(rig.dataDir, 'assets'));
    expect(files.some((f) => f.endsWith('.glb')) && files.some((f) => f.endsWith('.png'))).toBe(true);
    // the agent got the job details, the kit sources and only the allowed tools
    const inv = rig.invocations();
    expect(inv).toHaveLength(1);
    expect(inv[0]!.prompt).toMatch(/Kitchen/);
    expect(inv[0]!.argv).toEqual(expect.arrayContaining(['--add-dir', rig.cfg.worldDir]));
    expect(inv[0]!.argv.join(' ')).toMatch(/Bash\(atlas-asset:\*\)/);
    expect(inv[0]!.argv.slice(inv[0]!.argv.indexOf('--model'), inv[0]!.argv.indexOf('--model') + 2)).toEqual(['--model', 'opus']);
    expect(inv[0]!.prompt).toMatch(/ONLY with the Write and Edit tools/);
    // UI4 models: recognisability first, canonical build size (the place's 80 m map radius is NOT the build size)
    expect(inv[0]!.prompt).toMatch(/guess what the place is/);
    expect(inv[0]!.prompt).toMatch(/sig-red, sig-black, sig-green, sig-gold/);
    expect(inv[0]!.prompt).toMatch(/a single PLACE/);
    expect(inv[0]!.prompt).toMatch(/at most 64 x 64 m/);
    expect(inv[0]!.prompt).not.toMatch(/160 x 160|\{\{/);
    expect(rig.status.read().jobs.assets?.model).toBe('high:opus');
    expect(existsSync(join(inv[0]!.cwd, 'STYLE.md'))).toBe(true);
    // activity names the runner token
    const act = await rig.svc.activity.list({ limit: 5 });
    expect(act.some((a) => a.actor === 'runner' && a.action === 'asset')).toBe(true);
  }, 180_000);

  it('two failed attempts (with feedback on the second) → fail_asset_job, the placeholder stays', async () => {
    await sql`DELETE FROM asset_jobs`;
    const kitchen = await ramenPlaceholder();
    const dir = join(rig.cfg.workDir, '..', 'models');
    mkdirSync(dir, { recursive: true });
    const bad = join(dir, 'bad.ts');
    writeFileSync(bad, `import { MeshBuilder, T, box } from '@atlas/world/kit';\nexport default function build() { const b = new MeshBuilder(); b.add('white', box(200, 5, 200), T(0, 0, 0)); return b.build('m'); }\n`);
    rig.script({ steps: [{ copy: bad, to: 'model.ts' }, { write: 'selfcheck.json', json: allYes }] });
    const r = await run('assets');
    expect(r.result).toBe('error');
    expect(r.message).toMatch(/gave up on Kitchen \(placeholder stays\)/);
    const inv = rig.invocations();
    expect(inv).toHaveLength(4); // each attempt = first run + one repair pass
    expect(inv[1]!.prompt).toMatch(/continuing work[\s\S]*larger than the 64 m build limit/);
    expect(inv[2]!.prompt).toMatch(/Your previous attempt failed[\s\S]*larger than the 64 m build limit/); // canonical build size, whatever the spot reserves on the map (UI4)
    expect(inv[2]!.prompt).toMatch(/`model.ts` already holds that attempt/); // the retry fixes the old model
    const [job] = await sql`SELECT status, attempts, error FROM asset_jobs`;
    expect(job).toMatchObject({ status: 'failed', attempts: 2 });
    expect((await rig.svc.world.get()).places.find((p) => p.id === kitchen)?.placeholder).toBe(true);
  }, 180_000);

  it('an attempt without the STYLE.md self-review is not submitted', async () => {
    await sql`DELETE FROM asset_jobs`;
    await ramenPlaceholder();
    rig.script({ steps: [{ copy: RAMEN, to: 'model.ts' }] });
    const r = await run('assets');
    expect(r.result).toBe('error');
    const [job] = await sql`SELECT status, error FROM asset_jobs`;
    expect(job).toMatchObject({ status: 'failed' });
    expect(job!.error).toMatch(/selfcheck.json is missing/);
    // the retry prompt carries the tools hint
    expect(rig.invocations()[1]!.prompt).toMatch(/If a shell command is denied, do not stop/);
  }, 180_000);

  it('a repair pass fixes a failed check inside the same attempt', async () => {
    await sql`DELETE FROM asset_jobs`;
    await ramenPlaceholder();
    rig.script({ runs: [{ steps: [{ copy: RAMEN, to: 'model.ts' }] }, { steps: [{ write: 'selfcheck.json', json: allYes }] }] });
    const r = await run('assets');
    expect(r.result).toBe('ok');
    expect(rig.invocations()).toHaveLength(2);
    expect(rig.invocations()[1]!.prompt).toMatch(/selfcheck.json is missing/);
    const [job] = await sql`SELECT status, attempts FROM asset_jobs`;
    expect(job).toMatchObject({ status: 'done', attempts: 1 });
  }, 180_000);

  it('an agent that never writes model.ts gets a clear error, not a style failure', async () => {
    await sql`DELETE FROM asset_jobs`;
    await ramenPlaceholder();
    rig.script({ steps: [{ print: 'I could not do it.' }] });
    await run('assets');
    const [job] = await sql`SELECT status, error FROM asset_jobs`;
    expect(job!.error).toMatch(/never wrote model.ts[\s\S]*I could not do it/);
    expect(job!.error).not.toMatch(/no signature element/);
  }, 180_000);

  it('a failed job is re-queued on its own after a while, with the live (renamed) title', async () => {
    await sql`DELETE FROM asset_jobs`;
    const kitchen = await ramenPlaceholder();
    await sql`UPDATE asset_jobs SET status = 'failed', attempts = 2, error = 'no signature element', spec = spec || '{"name":"Old name"}'::jsonb, updated_at = now() - interval '7 hours'`;
    await rig.svc.nodes.update(kitchen, { title: 'Ramen Kitchen' }, 'you');
    rig.script({ steps: [{ copy: RAMEN, to: 'model.ts' }, { write: 'selfcheck.json', json: allYes }] });
    const r = await run('assets');
    expect(r.message).toMatch(/built Ramen Kitchen/);
    const inv = rig.invocations();
    expect(inv[0]!.prompt).toMatch(/\*\*Ramen Kitchen\*\*/);
    expect(inv[0]!.prompt).toMatch(/Your previous attempt failed[\s\S]*no signature element/);
    // a fresh failure, a held one, and one whose retries are used up are left alone
    await sql`UPDATE asset_jobs SET status = 'failed', error = 'held by overseer (test data)', updated_at = now() - interval '7 hours'`;
    expect((await run('assets')).result).toBe('idle');
    await sql`UPDATE asset_jobs SET error = 'x', spec = spec || '{"retries":3}'::jsonb`;
    expect((await run('assets')).result).toBe('idle');
  }, 180_000);

  it('a usage limit gives the claim back without spending an attempt', async () => {
    await sql`DELETE FROM asset_jobs`;
    await ramenPlaceholder();
    rig.cfg.order.assets = ['claude'];
    rig.script({ steps: [{ print: "You've hit your usage limit. Try again in 3 hours." }, { exit: 1 }] });
    const r = await run('assets');
    expect(r.result).toBe('limited');
    const [job] = await sql`SELECT status, attempts, claimed_by FROM asset_jobs`;
    expect(job).toMatchObject({ status: 'queued', attempts: 0, claimed_by: null });
    expect(rig.status.read().backoff.claude?.reason).toMatch(/usage/);
  }, 180_000);

  it('releases a stale claim of its own (left by a restart) before working', async () => {
    await sql`DELETE FROM asset_jobs`;
    await ramenPlaceholder();
    await rig.svc.assets.claim('runner');
    rig.script({ steps: [{ copy: RAMEN, to: 'model.ts' }, { write: 'selfcheck.json', json: allYes }] });
    const r = await run('assets');
    expect(r.result).toBe('ok');
    const [job] = await sql`SELECT status, attempts FROM asset_jobs`;
    expect(job).toMatchObject({ status: 'done', attempts: 1 });
  }, 180_000);
});

describe('canvas', () => {
  const items: CanvasItem[] = [
    { ref: 'canvas:assignment:9001', type: 'assignment', id: '9001', title: 'Lab 6: Query plans', course: 'CSC-365-01', courseId: 77, due: '2026-12-04T23:59:00-08:00', url: 'https://canvas.example/courses/77/assignments/9001', submitted: false, excerpt: 'Explain three query plans.' },
    { ref: 'canvas:quiz:9002', type: 'quiz', id: '9002', title: 'Quiz 4', course: 'UI/UX', courseId: 78, due: '2026-12-02T10:00:00-08:00', url: 'https://canvas.example/courses/78/quizzes/9002', submitted: false, excerpt: '' },
    { ref: 'canvas:assignment:9003', type: 'assignment', id: '9003', title: 'Already handed in', course: 'CSC-365-01', courseId: 77, due: '2026-12-01T10:00:00-08:00', url: null, submitted: true, excerpt: '' },
  ];
  const job = canvasJob({ canvas: () => ({ upcoming: async () => items }) });
  const proposeAll = {
    steps: [
      {
        tool: 'create_node',
        forEach: 'canvas-new.json:items',
        args: {
          kind: 'task',
          title: '${item.title}',
          parentId: '${item.parentId}',
          home: '${item.home}',
          dueAt: '${item.due}',
          bodyMd: '${item.url}',
          sources: [{ tool: 'canvas', sessionId: '${item.type}:${item.id}', url: '${item.url}', excerpt: '${item.excerpt}' }],
          source: '${item.ref}',
          reason: 'New on Canvas: ${item.course}',
        },
      },
    ],
  };

  it('proposes new assignments in their class place (matched by course code) with their Canvas id in sources, and never twice', async () => {
    rig.script(proposeAll);
    const r = await run('canvas', { canvas: job });
    expect(r).toEqual({ result: 'ok', message: '2 of 2 new Canvas items proposed' });
    const pending = (await rig.svc.suggestions.list('pending')).suggestions.filter((s) => s.createdBy === 'runner');
    expect(pending).toHaveLength(2);
    const op = pending.find((s) => s.sourceRef === 'canvas:assignment:9001')!.op as { node: { parentId: string; sources: { sessionId: string }[] } };
    // CSC-365-01 → the seeded CSC 365 place; UI/UX → the seeded UI/UX course place (never loose in Cal Poly)
    expect(op.node.parentId).toBe(id('csc365'));
    expect((pending.find((s) => s.sourceRef === 'canvas:quiz:9002')!.op as { node: { parentId: string } }).node.parentId).toBe(id('uiux'));
    expect(op.node.sources[0]!.sessionId).toBe('assignment:9001');
    // the prompt told the agent where things go and gave it the course places
    expect(rig.invocations()[0]!.prompt).toMatch(/CSC 365/);
    expect(rig.invocations()[0]!.flavour).toBe('claude'); // scheduled jobs are Claude-only

    // again: nothing new, no CLI run (canvasSeen)
    expect((await run('canvas', { canvas: job })).message).toBe('3 Canvas items, nothing new');
    // even without the runner's own memory, find_sources sees the pending suggestions
    rig.status.update((s) => {
      s.canvasSeen = [];
    });
    expect((await run('canvas', { canvas: job })).result).toBe('idle');
    // approved → a real task with a source row; a dismissed one is not proposed again either
    const [a, b] = pending;
    await rig.svc.suggestions.approve(a!.id);
    await rig.svc.suggestions.dismiss(b!.id);
    expect((await run('canvas', { canvas: job })).result).toBe('idle');
    expect(rig.invocations()).toHaveLength(1);
  }, 120_000);

  it('on a blank island: two courses → two class places under Academics → Cal Poly, each item in its own class, levels made once', async () => {
    await sql`TRUNCATE nodes, suggestions CASCADE`;
    const four: CanvasItem[] = [
      { ...items[0]!, ref: 'canvas:assignment:1', id: '1', title: 'Lab 1: Threads', course: 'CSC-4553-01 Operating Systems (2268)', courseId: 1 },
      { ...items[0]!, ref: 'canvas:quiz:2', type: 'quiz', id: '2', title: 'Quiz 4', course: 'CSC-4553-01 Operating Systems (2268)', courseId: 1 },
      { ...items[0]!, ref: 'canvas:assignment:3', id: '3', title: 'Community audit', course: 'CSC 4184 Online Communities', courseId: 2 },
      { ...items[0]!, ref: 'canvas:assignment:4', id: '4', title: 'Reading 2', course: 'CSC 4184 Online Communities', courseId: 2 },
    ];
    const blank = canvasJob({ canvas: () => ({ upcoming: async () => four }) });
    rig.script(proposeAll);
    const r = await run('canvas', { canvas: blank });
    expect(r).toEqual({ result: 'ok', message: '4 of 4 new Canvas items proposed' });
    expect(rig.invocations()[0]!.prompt).toContain('no Cal Poly district yet');
    expect(rig.invocations()[0]!.prompt).toContain('"place":"CSC 4553 Operating Systems"');
    const pending = (await rig.svc.suggestions.list('pending')).suggestions;
    expect(pending).toHaveLength(4);
    expect(pending.find((x) => x.sourceRef === 'canvas:quiz:2')!.title).toBe('Add a task “Quiz 4” to “CSC 4553 Operating Systems” (new place in new area Academics → Cal Poly)');
    // never twice, even with the runner's own memory gone
    rig.status.update((st) => {
      st.canvasSeen = [];
    });
    expect((await run('canvas', { canvas: blank })).result).toBe('idle');
    for (const x of pending) await rig.svc.suggestions.approve(x.id);
    expect(await sql`SELECT title FROM nodes WHERE kind = 'area'`).toEqual([{ title: 'Academics' }]);
    const d = await sql`SELECT id, title FROM nodes WHERE kind = 'district'`;
    expect(d).toEqual([expect.objectContaining({ title: 'Cal Poly' })]);
    const places = await sql`SELECT id, title, parent_id FROM nodes WHERE kind = 'place' ORDER BY title`;
    expect(places.map((p) => [p.title, p.parent_id])).toEqual([['CSC 4184 Online Communities', d[0]!.id], ['CSC 4553 Operating Systems', d[0]!.id]]);
    const kids = async (pid: string) => (await sql`SELECT title FROM nodes WHERE kind = 'task' AND parent_id = ${pid} ORDER BY title`).map((t) => t.title);
    expect(await kids(places[0]!.id)).toEqual(['Community audit', 'Reading 2']);
    expect(await kids(places[1]!.id)).toEqual(['Lab 1: Threads', 'Quiz 4']);
    expect(await sql`SELECT id FROM nodes WHERE kind = 'task' AND parent_id = ${d[0]!.id}`).toHaveLength(0);

    // a later run reuses the class place that now exists (by course code) as the parent
    const later = canvasJob({ canvas: () => ({ upcoming: async () => [{ ...four[0]!, ref: 'canvas:assignment:5', id: '5', title: 'Lab 2', course: 'CSC 4553 Operating Systems' }] }) });
    expect((await run('canvas', { canvas: later })).message).toBe('1 of 1 new Canvas items proposed');
    const lab2 = (await rig.svc.suggestions.list('pending')).suggestions.find((x) => x.sourceRef === 'canvas:assignment:5')!;
    expect((lab2.op as { node: { parentId: string } }).node.parentId).toBe(places[1]!.id);
  }, 120_000);

  it('a task the CLI put in the wrong place is withdrawn and proposed again in its class', async () => {
    rig.script({ steps: [{ ...proposeAll.steps[0]!, args: { ...proposeAll.steps[0]!.args, parentId: id('atlas'), home: undefined } }] });
    const r = await run('canvas', { canvas: job });
    expect(r).toEqual({ result: 'ok', message: '2 of 2 new Canvas items proposed; 2 moved to the right class' });
    const pending = (await rig.svc.suggestions.list('pending')).suggestions.filter((s) => s.createdBy === 'runner');
    expect(pending).toHaveLength(2);
    expect(pending.map((s) => [s.sourceRef, (s.op as { node: { parentId: string } }).node.parentId]).sort()).toEqual([
      ['canvas:assignment:9001', id('csc365')],
      ['canvas:quiz:9002', id('uiux')],
    ]);
    expect((pending[0]!.op as { node: { sources: unknown[] } }).node.sources).toHaveLength(1);
  }, 120_000);

  it('a Canvas session that expired is an error, with no CLI run', async () => {
    const { CanvasAuthError } = await import('../src/canvas');
    const broken = canvasJob({
      canvas: () => ({
        upcoming: async () => {
          throw new CanvasAuthError('the Canvas session expired (the keepalive needs a fresh canvas-mcp login)');
        },
      }),
    });
    const r = await run('canvas', { canvas: broken });
    expect(r.result).toBe('error');
    expect(r.message).toMatch(/session expired/);
    expect(rig.invocations()).toHaveLength(0);
  });

  it('is idle when Canvas is not configured', async () => {
    rig.cfg.canvas = { baseUrl: null, cookiesFile: null, days: 14, announcementDays: 7 };
    expect((await run('canvas')).message).toMatch(/not configured/);
  });
});

describe('extract', () => {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const candidate = (excerptId: string, kind: ImportCandidate['kind'], title: string): ImportCandidate => ({
    excerptId, kind, title, parentId: id('spotter'), bodyMd: 'Agreed in the chat.', reason: 'Next step from the session',
  });
  const proposals = [
    candidate(hash('019a-spotter-voice#12'), 'idea', 'Try pre-recorded Spotter clips'),
    candidate(hash('5c1e-callouts#4'), 'task', 'Record the left/right callouts'),
  ];
  const script = (candidates: ImportCandidate[]) => rig.script({
    steps: [{ isolated: true }, { write: 'proposals.json', json: candidates }],
  });

  it('keeps the fixture inbox working and skips its proposals on re-import', async () => {
    expect((await run('extract')).message).toBe('no imports waiting');
    mkdirSync(rig.cfg.importsDir, { recursive: true });
    copyFileSync(join(PKG_DIR, 'fixtures/imports/excerpts.json'), join(rig.cfg.importsDir, '2026-11-28T09-00.json'));
    script(proposals);
    const r = await run('extract');
    expect(r).toEqual({ result: 'ok', message: '4 chat memories from 2 sessions → 2 proposals' });
    expect(readdirSync(join(rig.cfg.importsDir, 'done'))).toEqual(['2026-11-28T09-00.json']);
    expect(rig.invocations()[0]!.prompt).toMatch(/4 chat memories from 2 sessions/);
    expect(rig.invocations()[0]!.prompt).not.toMatch(/decision`/);
    const m = await rig.svc.sources.find(['codex:019a-spotter-voice', 'claude:5c1e-callouts']);
    expect(m.map((x) => x.suggestions.length)).toEqual([1, 1]);
    expect((await run('extract')).result).toBe('idle');

    copyFileSync(join(PKG_DIR, 'fixtures/imports/excerpts.json'), join(rig.cfg.importsDir, '2026-11-28T10-00.json'));
    script(proposals);
    expect((await run('extract')).message).toMatch(/→ 0 proposals/);
  }, 120_000);

  it('claims server excerpts and proposes sourced projects, tasks and decisions once across reviews and retries', async () => {
    const importer = await rig.svc.tokens.create({ name: 'test importer', scope: 'import' });
    const upload = async (excerpts: ImportExcerpt[]) => {
      const response = await fetch(new URL('/api/import', rig.cfg.mcpUrl), {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${importer.secret}` },
        body: JSON.stringify({ excerpts }),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const excerpt: ImportExcerpt = {
      id: hash('server-excerpt-1'), tool: 'codex', sessionId: 'workshop-session', project: 'spotter', role: 'user',
      at: '2026-11-20T21:14:00.000Z', text: 'Make a workshop map, use a printed legend, and sketch the entry.',
    };
    await rig.svc.nodes.create({ kind: 'task', parentId: id('spotter'), title: 'Existing workshop task' }, 'you');
    expect(await upload([excerpt])).toEqual({ accepted: 1, duplicates: 0 });
    rig.script({ steps: [{ isolated: true }, { exit: 1 }] });
    expect((await run('extract')).result).toBe('error');
    expect(await rig.svc.imports.status()).toMatchObject({ pending: 1, proposed: 0 });

    const suggest = (excerptId: string) => [
      candidate(excerptId, 'project', 'Make a workshop map'),
      candidate(excerptId, 'task', 'Sketch the entry'),
      candidate(excerptId, 'idea', 'Try a printed legend'),
      candidate(excerptId, 'task', ' EXISTING workshop TASK '),
      candidate(excerptId, 'project', 'Spotter'),
      candidate(excerptId, 'idea', 'TRY A PRINTED LEGEND'),
    ];
    script(suggest(excerpt.id));
    // 3 new items, plus a status update of the existing Spotter place (never a second Spotter)
    expect((await run('extract')).message).toMatch(/→ 4 proposals/);
    const all = (await rig.svc.suggestions.list('pending')).suggestions.filter((row) => row.sourceRef === 'codex:workshop-session');
    expect(all.find((row) => row.op.op === 'update_node')).toMatchObject({ title: 'Update the status of “Spotter”', op: { id: id('spotter') } });
    const created = all.filter((row) => row.op.op === 'create_node');
    expect(created).toHaveLength(3);
    // the new project is a place in Spotter's district (a place cannot hold a place)
    expect(created.find((row) => row.op.op === 'create_node' && row.op.node.title === 'Make a workshop map')!.op).toMatchObject({ node: { kind: 'place', parentId: id('tech') } });
    for (const suggestion of created) {
      expect(suggestion.op).toMatchObject({
        op: 'create_node', node: { sources: [{ tool: 'codex', sessionId: excerpt.sessionId, at: excerpt.at, excerpt: excerpt.text }] },
      });
    }
    expect(await rig.svc.search.search('Sketch the entry', { types: ['task'] }))
      .not.toContainEqual(expect.objectContaining({ title: 'Sketch the entry' }));
    const task = created.find((s) => s.op.op === 'create_node' && s.op.node.kind === 'task')!;
    const decision = created.find((s) => s.op.op === 'create_node' && s.op.node.kind === 'idea')!;
    const approval = await rig.svc.suggestions.approve(task.id);
    expect((await rig.svc.nodes.get(approval.focus!.itemId!)).sources).toMatchObject([{ tool: excerpt.tool, at: excerpt.at }]);
    await rig.svc.suggestions.dismiss(decision.id);
    expect(await upload([excerpt])).toEqual({ accepted: 0, duplicates: 1 });
    expect((await run('extract')).result).toBe('idle');

    const later = { ...excerpt, id: hash('server-excerpt-2'), text: 'Repeating yesterday’s plans for the workshop.' };
    expect(await upload([later])).toEqual({ accepted: 1, duplicates: 0 });
    script(suggest(later.id));
    expect((await run('extract')).message).toMatch(/→ 0 proposals/);
    expect(await rig.svc.imports.status()).toMatchObject({ received: 2, pending: 0, proposed: 4 });
    expect(readdirSync(join(rig.cfg.workDir, 'extract'))).toEqual([]);
  }, 120_000);
});

describe('extract: levels', () => {
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  it('a project and its tasks proposed together share one home path, and approving lands them in one place', async () => {
    mkdirSync(rig.cfg.importsDir, { recursive: true });
    copyFileSync(join(PKG_DIR, 'fixtures/imports/excerpts.json'), join(rig.cfg.importsDir, '2026-11-29T09-00.json'));
    const e = hash('5c1e-callouts#4');
    const base = { excerptId: e, bodyMd: 'Status: idea stage. Next: sketch the trails.', reason: 'From the chat' };
    rig.script({ steps: [{ isolated: true }, { write: 'proposals.json', json: [
      { ...base, kind: 'task', title: 'Buy a trail map', home: { area: 'Projects', place: 'trail map' } },
      { ...base, kind: 'project', title: 'Trail Map', home: { area: 'Projects', district: 'Outdoors' } },
      { ...base, kind: 'idea', title: 'Print a poster version', home: { area: 'Projects', district: 'Outdoors', place: 'Trail Map' } },
    ] }] });
    expect((await run('extract')).message).toMatch(/→ 3 proposals/);
    // the model saw the island tree
    expect(rig.invocations()[0]!.prompt).toMatch(/chat memories/);
    const queue = (await rig.svc.suggestions.list('pending')).suggestions.filter((x) => x.sourceRef === 'claude:5c1e-callouts');
    const node = (t: string) => (queue.find((x) => x.op.op === 'create_node' && x.op.node.title === t)!.op as { node: { kind: string; home: unknown } }).node;
    expect(node('Trail Map')).toMatchObject({ kind: 'place', home: { kind: 'area', title: 'Projects', district: 'Outdoors' } });
    expect(node('Buy a trail map').home).toEqual({ kind: 'area', title: 'Projects', district: 'Outdoors', place: 'Trail Map' });
    expect(node('Print a poster version').home).toEqual({ kind: 'area', title: 'Projects', district: 'Outdoors', place: 'Trail Map' });
    for (const x of queue) await rig.svc.suggestions.approve(x.id);
    const places = await sql`SELECT id FROM nodes WHERE kind = 'place' AND title = 'Trail Map'`;
    expect(places).toHaveLength(1);
    expect((await sql`SELECT title FROM nodes WHERE parent_id = ${places[0]!.id} ORDER BY title`).map((r) => r.title)).toEqual(['Buy a trail map', 'Print a poster version']);
    expect(await sql`SELECT id FROM nodes WHERE kind = 'area' AND title = 'Projects'`).toHaveLength(1);
  }, 120_000);
});

describe('links', () => {
  it('proposes links between recently changed items (as suggestions, never direct writes)', async () => {
    // the seed's own activity is older than the window; make two fresh changes
    const since = new Date(Date.now() - 1000).toISOString();
    rig.status.update((s) => {
      s.jobs.links = { lastStartedAt: since, lastFinishedAt: since, result: 'ok', message: '', durationMs: 0, cliRuns: 0, lastOkAt: since };
    });
    const a = await rig.svc.nodes.create({ kind: 'note', title: 'Voice clip latency numbers', parentId: id('spotter') }, 'you');
    const b = await rig.svc.nodes.create({ kind: 'task', title: 'Measure clip latency on the sim rig', parentId: id('spotter') }, 'you');
    // run 1 = the links step (a proposal), run 2 = the summaries step (the new places get a summary through set_summary)
    rig.script({
      runs: [
        { steps: [{ tool: 'link', file: 'changed.json:', args: { src: '${file.items.0.id}', dst: '${file.items.1.id}', kind: 'supports', reason: 'The numbers support the measuring task' } }] },
        { steps: [{ tool: 'set_summary', forEach: 'summaries.json:items', args: { id: '${item.id}', summary: 'Holds ${item.descendants} items.' } }] },
      ],
    });
    const r = await run('links');
    expect(r.result).toBe('ok');
    expect(r.message).toMatch(/^looked at 2 changed items; 1 new proposals; refreshed \d+ of \d+ summaries$/);
    expect(rig.invocations()).toHaveLength(2);
    // the summaries step is light tier (haiku), medium above 10 candidates, and may write summaries directly
    const sumRun = rig.invocations()[1]!;
    expect(sumRun.prompt).toContain("keep short **summaries**");
    expect(SUMMARY_TOOLS).toContain('mcp__atlas__set_summary');
    expect(SUMMARY_TOOLS).not.toContain('mcp__atlas__propose');
    const spotter = (await rig.svc.nodes.get(id('spotter'), 0)).node;
    expect(spotter.summary).toMatch(/^Holds \d+ items\.$/);
    const s = (await rig.svc.suggestions.list('pending')).suggestions.find((x) => x.createdBy === 'runner')!;
    expect(s.op).toMatchObject({ op: 'link' });
    expect([a.node.id, b.node.id]).toContain((s.op as { link: { src: string } }).link.src);
    expect((await rig.svc.nodes.get(a.node.id, 0)).links).toHaveLength(0); // nothing applied
    // the next night: only the runner's own proposal happened since, and every summary is fresh → idle, no CLI run
    for (const c of await rig.svc.context.summaryCandidates(100)) await rig.svc.nodes.setSummary(c.id, `Summary of ${c.title}`);
    expect((await run('links')).result).toBe('idle');
    expect(rig.invocations()).toHaveLength(2);
  }, 120_000);
});
