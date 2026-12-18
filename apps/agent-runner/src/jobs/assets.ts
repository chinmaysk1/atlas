// assets (every 30 min, only when jobs are queued): claim a placeholder's job, have the CLI write a model
// from code with the kit helpers, build + render + self-check it here, then submit_asset. A failed attempt
// goes back through fail_asset_job (the server re-queues the first failure, so the same run tries once
// more with the failure as feedback, starting from the failed model.ts); after the second the job stays failed
// and the placeholder stays, until the next run past AUTO_RETRY_AFTER_MS re-queues it (capped by the server).
// Each attempt also gets REPAIR_PASSES extra CLI runs when the runner's own check still fails.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PKG_DIR } from '../config';
import { DEFAULT_FOOTPRINT_M, type BuildReport } from '../asset/build';
import { CANON, levelOf } from '../asset/check';
import { LimitedError, prompt, type JobContext, type JobOutcome } from '../runner';

interface AssetJob {
  id: string;
  nodeId: string | null;
  nodeTitle: string | null;
  spec: {
    name?: string;
    kind?: string;
    address?: string;
    brief?: string;
    footprintM?: number | null;
    retries?: number;
  } | null;
  status: string;
  claimedBy: string | null;
  attempts: number;
  error: string | null;
  updatedAt?: string;
}

/** A failed job is re-queued on its own after this long (spec.retries counts it; the server caps it). */
export const AUTO_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
/** Failures an overseer set by hand ("held by overseer ...") are never retried automatically. */
const HELD = /^held\b/i;

export const ASSET_TOOLS = [
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  'Bash(atlas-asset:*)',
  'Bash(atlas-asset check)',
  'mcp__atlas__get_node',
  'mcp__atlas__get_context',
  'mcp__atlas__search',
  'mcp__atlas__get_style_guide',
];

export const TOOLS_HINT =
  'Reminder: create and change files ONLY with the Write/Edit tools (never shell redirects or heredocs); the only shell command you may run is exactly `atlas-asset check` on its own (no cd, ;, &&, pipes or redirects). If a shell command is denied, do not stop: keep going with Write/Edit and the bare `atlas-asset check`. To look at preview.png use the Read tool.';
const DENIED = /permission|denied|not allowed|blocked/i;

/** Builds + checks <dir>/model.ts in a child process (agent code never runs inside the runner itself). */
export function buildInChild(dir: string, timeoutMs = 120_000): Promise<BuildReport | null> {
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', tsx, join(PKG_DIR, 'src/asset/cli.ts'), 'check', dir], {
      cwd: PKG_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let err = '';
    child.stderr.on('data', (b: Buffer) => (err += b.toString()));
    child.stdout.resume();
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', () => {
      clearTimeout(timer);
      const f = join(dir, 'check.json');
      if (!existsSync(f)) {
        if (err) writeFileSync(join(dir, 'build-error.txt'), err.slice(-4000));
        return resolve(null);
      }
      resolve(JSON.parse(readFileSync(f, 'utf8')) as BuildReport);
    });
  });
}

/** What Atlas knows about a place besides its name ("Sample Deck", an audio app, once became a deck of cards). */
export function aboutPlace(d: {
  node?: { bodyMd?: string; summary?: string | null };
  locations?: { value: string; label?: string | null }[];
  links?: { reason?: string | null; other?: { title: string; where?: string } }[];
}): string[] {
  const line = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
  const out: string[] = [];
  const body = line(d.node?.bodyMd ?? '', 600);
  if (body) out.push(`- description: ${body}`);
  if (d.node?.summary) out.push(`- summary: ${line(d.node.summary, 600)}`);
  for (const l of (d.locations ?? []).slice(0, 5)) out.push(`- lives at: ${line(`${l.label ? `${l.label}: ` : ''}${l.value}`, 200)}`);
  for (const l of (d.links ?? []).slice(0, 8))
    if (l.other) out.push(`- linked to: ${line(`${l.other.title}${l.other.where ? ` (in ${l.other.where})` : ''}${l.reason ? `: ${l.reason}` : ''}`, 250)}`);
  return out;
}

/** STYLE.md §8 has twelve items (1 = a stranger would guess the place, 2 = the signature element). */
export const SELF_REVIEW_ITEMS = 12;

/** The agent's own review of the preview (STYLE.md §8): every item answered, all yes. */
export function readSelfReview(dir: string): { ok: boolean; problem: string } {
  const f = join(dir, 'selfcheck.json');
  if (!existsSync(f))
    return {
      ok: false,
      problem: 'selfcheck.json is missing (the STYLE.md §8 review of preview.png)',
    };
  try {
    const j = JSON.parse(readFileSync(f, 'utf8')) as {
      items?: { n: number; ok: boolean; note?: string }[];
      purpose?: { means?: string; evidence?: string; heroFits?: boolean };
    };
    const items = j.items ?? [];
    const p = j.purpose;
    if (!p?.means?.trim() || !p.evidence?.trim()) return { ok: false, problem: 'selfcheck.json has no "purpose": say what this place is FOR ("means") and which line about the place shows it ("evidence"), and whether the hero shows that ("heroFits": true or false)' };
    if (p.heroFits !== true) return { ok: false, problem: `the hero does not show what the place is for (${p.means}): replace the hero, do not start from the literal words of the name` };
    const answered = new Set(items.map((i) => i.n));
    for (let n = 1; n <= SELF_REVIEW_ITEMS; n++) if (!answered.has(n)) return { ok: false, problem: `selfcheck.json does not answer item ${n}` };
    const no = items.filter((i) => !i.ok);
    if (no.length)
      return {
        ok: false,
        problem: `self-review says no to item(s) ${no.map((i) => `${i.n}${i.note ? ` (${i.note})` : ''}`).join(', ')}`,
      };
    return { ok: true, problem: '' };
  } catch {
    return { ok: false, problem: 'selfcheck.json is not valid JSON' };
  }
}

const STARTER = `// Write the model here. Run \`atlas-asset check\` to build model.glb + preview.png and see the checks.
import { MeshBuilder, T, box } from '@atlas/world/kit';

export default function build() {
  const b = new MeshBuilder();
  b.add('concrete', box(20, 0.16, 16, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('offwhite', box(12, 6, 8, 0.25, 2), T(0, 0.16, 0));
  return b.build('model');
}
`;

async function attempt(ctx: JobContext, job: AssetJob, n: number, feedback: string | null): Promise<{ ok: true; report: BuildReport; dir: string } | { ok: false; error: string }> {
  const { config, atlas } = ctx;
  const dir = join(config.workDir, 'assets', job.id, `attempt-${n}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const spec = job.spec ?? {};
  const name = job.nodeTitle ?? spec.name ?? 'model'; // the live title: the place may have been renamed since
  // `footprintM` is the spot's size on the map (80 place, 260 area); the model is built at the canonical
  // size either way (the web world scales it from its bounds), so it only says what kind of spot it is.
  const footprintM = spec.footprintM ?? DEFAULT_FOOTPRINT_M;
  const level = levelOf(footprintM);
  let where = '';
  let notes = '';
  if (job.nodeId) {
    try {
      const d = await atlas.call('get_node', { id: job.nodeId, depth: 1 });
      where = d.where ?? '';
      notes = (d.children ?? [])
        .slice(0, 12)
        .map((c: { kind: string; title: string }) => `- ${c.kind}: ${c.title}`)
        .join('\n');
      notes = [notes, ...aboutPlace(d)].filter(Boolean).join('\n');
    } catch (e) {
      // without it the model would be a guess from the name alone: try again on a later run
      throw new Error(`could not read the place: ${String(e)}`);
    }
  }
  writeFileSync(
    join(dir, 'job.json'),
    JSON.stringify(
      {
        jobId: job.id,
        nodeId: job.nodeId,
        name,
        address: spec.address ?? 'custom-model',
        where,
        footprintM,
        brief: spec.brief ?? '',
      },
      null,
      2,
    ) + '\n',
  );
  // a retry fixes the previous model instead of starting over from the blank starter
  const prev = join(config.workDir, 'assets', job.id, `attempt-${n - 1}`, 'model.ts');
  const carried = n > 1 && existsSync(prev) && readFileSync(prev, 'utf8') !== STARTER;
  writeFileSync(join(dir, 'model.ts'), carried ? readFileSync(prev, 'utf8') : STARTER);
  const style = join(config.worldDir, 'STYLE.md');
  if (existsSync(style)) copyFileSync(style, join(dir, 'STYLE.md'));
  copyFileSync(join(PKG_DIR, 'fixtures/ramen-kitchen/model.ts'), join(dir, 'example-model.ts'));
  copyFileSync(join(PKG_DIR, 'fixtures/casino/model.ts'), join(dir, 'example-casino.ts'));

  const text = prompt('assets', {
    name,
    where: where || '(unknown)',
    notes: notes || '(none yet)',
    brief: spec.brief ?? '',
    spot:
      level === 'area'
        ? 'an AREA landmark (a whole district of the map). It can be a small campus or ensemble of 2-4 buildings around one shared signature element'
        : 'a single PLACE: one building or one small group',
    padMin: CANON.padMin,
    padMax: CANON.padMax,
    maxSide: CANON.maxSide,
    worldDir: config.worldDir,
    dir,
    feedback: feedback
      ? `\n## Your previous attempt failed\n${feedback}\n${carried ? '`model.ts` already holds that attempt: change it to fix these problems (do not start over unless the idea itself was wrong).' : 'Fix these problems this time.'}\n`
      : '',
  });
  // one CLI run, then up to REPAIR_PASSES more in the same folder when the runner's own check still fails:
  // a model that is one fix away should not cost a whole attempt
  let problem = '';
  let r = await ctx.invoke({
    prompt: text,
    cwd: dir,
    allowedTools: ASSET_TOOLS,
    addDirs: [config.worldDir],
    tier: ctx.tierFor(),
  });
  for (let pass = 0; ; pass++) {
    if (!r.ok) ctx.log(`the CLI did not finish cleanly (code ${r.code}${r.timedOut ? ', timed out' : ''}); checking what it wrote anyway`);
    problem = await verify(dir, r);
    if (!problem) break;
    if (pass >= REPAIR_PASSES || r.timedOut) break;
    ctx.log(`check failed, repair pass ${pass + 1}: ${problem.slice(0, 200)}`);
    ctx.ensureCli();
    r = await ctx.invoke({
      prompt: repairPrompt(problem),
      cwd: dir,
      allowedTools: ASSET_TOOLS,
      addDirs: [config.worldDir],
      tier: ctx.tierFor(),
    });
  }
  if (problem) return { ok: false, error: problem };
  const report = (await buildInChild(dir))!;
  return { ok: true, report, dir };
}

/** Repair passes per attempt after the first CLI run (each is one more CLI run in the same folder). */
export const REPAIR_PASSES = 1;

function repairPrompt(problem: string): string {
  return `You are continuing work on a custom 3D model for Atlas in this folder. Read \`job.json\` (the place), \`STYLE.md\` and the current \`model.ts\`, then fix this so the runner's check passes:\n\n${problem}\n\nRules: change files only with Write/Edit; the only shell command is exactly \`atlas-asset check\` on its own. Run it until it passes, look at \`preview.png\` with Read, and rewrite \`selfcheck.json\` (all twelve STYLE.md §8 items) honestly. Then stop with a one-line summary.`;
}

/** The runner's own verdict on what the CLI left in `dir`: '' when it is ready to submit. */
async function verify(dir: string, r: { output: string; code: number | null; timedOut?: boolean }): Promise<string> {
  const tail = r.output.trim().slice(-300).replace(/\s+/g, ' ');
  if (readFileSync(join(dir, 'model.ts'), 'utf8') === STARTER)
    return `the agent never wrote model.ts (it still holds the blank starter; CLI exit ${r.code}${r.timedOut ? ', timed out' : ''}${tail ? `; last output: ${tail}` : ''}). Write the model in model.ts with the Write tool. ${TOOLS_HINT}`;
  const report = await buildInChild(dir);
  if (!report) {
    const err = existsSync(join(dir, 'build-error.txt')) ? readFileSync(join(dir, 'build-error.txt'), 'utf8').slice(-400) : 'unknown';
    return `the model did not build: ${err}`;
  }
  if (!report.pass) return report.failures.join('; ');
  const review = readSelfReview(dir);
  if (!review.ok) return review.problem + (/missing/.test(review.problem) || DENIED.test(r.output) ? ` ${TOOLS_HINT}` : '');
  return '';
}

/** Re-queues failed jobs whose last failure is old enough (the server caps how often). Returns their titles. */
async function autoRetry(ctx: JobContext, now = Date.now()): Promise<string[]> {
  const out: string[] = [];
  for (const j of ((await ctx.atlas.call('list_asset_jobs', { status: 'failed' })).jobs ?? []) as AssetJob[]) {
    if (HELD.test(j.error ?? '') || !j.nodeId || !j.nodeTitle) continue;
    if (j.updatedAt && now - Date.parse(j.updatedAt) < AUTO_RETRY_AFTER_MS) continue;
    try {
      await ctx.atlas.call('retry_asset_job', { job_id: j.id, auto: true });
      out.push(j.nodeTitle);
    } catch {
      /* retries used up (the server says no): it stays failed */
    }
  }
  if (out.length) ctx.log(`re-queued failed asset jobs: ${out.join(', ')}`);
  return out;
}

export async function assetsJob(ctx: JobContext): Promise<JobOutcome> {
  const { atlas, config } = ctx;
  // a claim of ours left by a crash or restart: give it back without spending an attempt
  for (const j of ((await atlas.call('list_asset_jobs', { status: 'claimed' })).jobs ?? []) as AssetJob[]) {
    if (j.claimedBy === config.tokenName) {
      await atlas.call('release_asset_job', { job_id: j.id });
      ctx.log(`released a stale claim on job ${j.id}`);
    }
  }
  await autoRetry(ctx);
  const queued = ((await atlas.call('list_asset_jobs', { status: 'queued' })).jobs ?? []) as AssetJob[];
  if (!queued.length) return { result: 'idle', message: 'no asset jobs queued' };

  const done: string[] = [];
  const failed: string[] = [];
  for (const q of queued.slice(0, config.assetsPerRun)) {
    ctx.ensureCli(); // before claiming: never hold a job we cannot work on
    let job = (await atlas.call('claim_asset_job', { job_id: q.id })).job as AssetJob | null;
    if (!job) continue;
    let feedback = job.error;
    for (;;) {
      ctx.log(`job ${job.id} "${job.nodeTitle ?? job.spec?.name}": attempt ${job.attempts}`);
      let res: Awaited<ReturnType<typeof attempt>>;
      try {
        res = await attempt(ctx, job, job.attempts, feedback);
      } catch (e) {
        if (e instanceof LimitedError) await atlas.call('release_asset_job', { job_id: job.id }).catch(() => {});
        else
          await atlas
            .call('fail_asset_job', {
              job_id: job.id,
              error: `runner error: ${String(e)}`.slice(0, 500),
            })
            .catch(() => {});
        throw e;
      }
      if (res.ok) {
        const glb = readFileSync(res.report.files.glb).toString('base64');
        const png = readFileSync(res.report.files.preview).toString('base64');
        const sub = await atlas.call('submit_asset', {
          job_id: job.id,
          glb_base64: glb,
          preview_png_base64: png,
        });
        ctx.log(`submitted asset ${sub.assetId} for job ${job.id}`, {
          tris: res.report.stats.tris,
          drawCalls: res.report.stats.drawCalls,
        });
        done.push(job.nodeTitle ?? job.id);
        break;
      }
      ctx.log(`attempt failed: ${res.error.slice(0, 300)}`);
      const f = (await atlas.call('fail_asset_job', { job_id: job.id, error: res.error.slice(0, 500) })).job as AssetJob;
      if (f.status !== 'queued') {
        failed.push(job.nodeTitle ?? job.id);
        break;
      }
      ctx.ensureCli();
      job = (await atlas.call('claim_asset_job', { job_id: job.id })).job as AssetJob;
      feedback = res.error;
    }
  }
  const parts = [done.length ? `built ${done.join(', ')}` : '', failed.length ? `gave up on ${failed.join(', ')} (placeholder stays)` : ''].filter(Boolean);
  return {
    result: failed.length && !done.length ? 'error' : 'ok',
    message: parts.join('; ') || 'nothing claimed',
  };
}
