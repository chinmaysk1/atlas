// describe: give images, videos and scanned PDFs a short description (and any visible text) so search can
// find them. The runner downloads each file with its token, turns it into pictures (ffmpeg / pdftoppm), and
// one Claude run (light tier) looks at them and writes a result.json per file. The RUNNER then validates the
// JSON and stores it through MCP (`submit_description`): the model never gets an Atlas tool, only Read, Write
// and Glob in its work folder, so text inside a picture cannot make it do anything but write a description.
// No speech transcription. Disabled unless RUNNER_ENABLE_DESCRIBE=true.
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { prepareImage, preparePdf, prepareVideo, MediaToolMissing, UnreadableMedia } from '../describe/media';
import { prompt, type JobContext, type JobOutcome } from '../runner';

export const DESCRIBE_TOOLS = ['Read', 'Write', 'Glob'];
const WORDS = 80;
/** Two runs without a usable result and a file is marked failed (so a poison file cannot cost a CLI run every 15 minutes). */
const MAX_TRIES = 2;

interface Job {
  id: string;
  nodeId: string;
  filename: string;
  mime: string;
  kind: string;
  size: number;
  pageCount: number | null;
}

interface Prepared {
  job: Job;
  folder: string;
  files: { file: string; page?: number }[];
}

const cutWords = (s: string, n: number) => {
  const w = s.trim().split(/\s+/);
  return w.length > n ? `${w.slice(0, n).join(' ')}…` : w.join(' ');
};

export interface Result {
  description: string;
  text?: string;
  pages?: { page: number; text: string }[];
}

/** Reads and cleans a result.json; null if it is missing or has no description. */
export function readResult(file: string): Result | null {
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const description = typeof r.description === 'string' ? cutWords(r.description, WORDS) : '';
  if (!description) return null;
  const text = typeof r.text === 'string' ? r.text.trim().slice(0, 20_000) : '';
  const pages = Array.isArray(r.pages)
    ? r.pages
        .flatMap((p): { page: number; text: string }[] => {
          const o = p as { page?: unknown; text?: unknown };
          return Number.isInteger(o.page) && (o.page as number) > 0 && typeof o.text === 'string' && o.text.trim() ? [{ page: o.page as number, text: o.text.trim().slice(0, 8000) }] : [];
        })
        .slice(0, 40)
    : [];
  return { description, ...(text ? { text } : {}), ...(pages.length ? { pages } : {}) };
}

async function download(ctx: JobContext, id: string, to: string): Promise<'ok' | 'gone' | 'retry'> {
  const url = new URL(`/agent-files/${id}`, ctx.config.mcpUrl);
  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: `Bearer ${ctx.config.mcpToken}` } });
  } catch {
    return 'retry';
  }
  if (res.status === 404) return 'gone';
  if (!res.ok || !res.body) return 'retry';
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(to));
  return 'ok';
}

export async function describeJob(ctx: JobContext): Promise<JobOutcome> {
  const { atlas, config, status } = ctx;
  const jobs = ((await atlas.call('list_describe_jobs', { limit: config.describe.perRun })).jobs ?? []) as Job[];
  if (!jobs.length) return { result: 'idle', message: 'nothing to describe' };
  ctx.ensureCli();

  const stamp = ctx.now().toISOString().replace(/[:.]/g, '-');
  const dir = join(config.workDir, 'describe', stamp);
  mkdirSync(dir, { recursive: true });
  const prepared: Prepared[] = [];
  let skipped = 0;
  let failed = 0;
  const fail = async (job: Job, why: string) => {
    ctx.log(`cannot describe ${job.filename}: ${why}`);
    await atlas.call('fail_describe', { id: job.id, error: why.slice(0, 400) });
    failed++;
  };

  try {
    for (const [i, job] of jobs.entries()) {
      const folder = join(dir, `item-${i + 1}`);
      mkdirSync(folder, { recursive: true });
      const src = join(folder, 'original');
      const got = await download(ctx, job.id, src);
      if (got === 'retry') {
        skipped++; // network trouble: try again next run
        continue;
      }
      if (got === 'gone') {
        await fail(job, 'the file is gone');
        continue;
      }
      try {
        let files: Prepared['files'];
        if (job.kind === 'video') files = (await prepareVideo(config, src, folder)).map((file) => ({ file }));
        else if (job.kind === 'pdf') files = (await preparePdf(config, src, join(folder, 'pages'))).map((p) => ({ file: `pages/${p.file}`, page: p.page }));
        else files = (await prepareImage(config, src, folder, job.filename)).map((file) => ({ file }));
        prepared.push({ job, folder: `item-${i + 1}`, files });
      } catch (e) {
        if (e instanceof MediaToolMissing) throw e; // the image is missing a tool: a job error, not this file's fault
        if (e instanceof UnreadableMedia) await fail(job, e.message);
        else throw e;
      }
      rmSync(src, { force: true }); // the originals can be big
    }
    if (!prepared.length) return { result: failed ? 'ok' : 'idle', message: `${failed} file(s) marked unreadable, ${skipped} to retry` };

    writeFileSync(join(dir, 'items.json'), JSON.stringify(prepared.map((p) => ({ folder: p.folder, filename: p.job.filename, kind: p.job.kind, files: p.files })), null, 2) + '\n');
    const list = prepared
      .map((p) => {
        const pdf = p.job.kind === 'pdf';
        const pages = pdf ? ` (a scanned PDF${p.job.pageCount ? ` of ${p.job.pageCount} pages` : ''}; the first ${p.files.length} pages are rendered)` : p.job.kind === 'video' ? ' (a video: these are frames spread over it)' : '';
        return `- ${p.folder}/ : ${p.job.filename}${pages}\n  look at: ${p.files.map((f) => `${p.folder}/${f.file}${f.page ? ` (page ${f.page})` : ''}`).join(', ')}\n  write: ${p.folder}/result.json`;
      })
      .join('\n');

    const r = await ctx.invoke({
      prompt: prompt('describe', { count: prepared.length, items: list, words: WORDS }),
      cwd: dir,
      allowedTools: DESCRIBE_TOOLS,
      codexSandbox: 'workspace-write',
      tier: ctx.tierFor(prepared.length),
    });

    let done = 0;
    for (const p of prepared) {
      const res = readResult(join(dir, p.folder, 'result.json'));
      if (res) {
        await atlas.call('submit_description', { id: p.job.id, description: res.description, ...(res.text ? { text: res.text } : {}), ...(res.pages ? { pages: res.pages } : {}) });
        status.update((s) => void delete s.describeTries[p.job.id]);
        done++;
        continue;
      }
      let tries = 0;
      status.update((s) => void (tries = s.describeTries[p.job.id] = (s.describeTries[p.job.id] ?? 0) + 1));
      if (tries >= MAX_TRIES) {
        await fail(p.job, 'no usable description after two tries');
        status.update((s) => void delete s.describeTries[p.job.id]);
      } else skipped++;
    }
    const msg = `described ${done} of ${jobs.length}${failed ? `, ${failed} unreadable` : ''}${skipped ? `, ${skipped} to retry` : ''}`;
    if (!r.ok && done === 0) return { result: 'error', message: `${r.cli} exited with ${r.code}${r.timedOut ? ' (timed out)' : ''}; ${msg}` };
    return { result: 'ok', message: msg };
  } finally {
    rmSync(dir, { recursive: true, force: true }); // pictures and downloads are not kept
  }
}
