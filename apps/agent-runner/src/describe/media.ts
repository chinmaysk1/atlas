// Turns an attachment into pictures a model can look at: an image resized to a sane size, 3-4 frames of a
// video (ffmpeg), the pages of a scanned PDF (pdftoppm, at most `maxPages`). The tools are external
// processes (both ship for linux-arm64 in the runner image); their command lines come from the config.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { RunnerConfig } from '../config';

export class MediaToolMissing extends Error {}
export class UnreadableMedia extends Error {}

interface Out {
  code: number | null;
  stdout: string;
  stderr: string;
}

function exec(bin: string[], args: string[], timeoutMs = 120_000): Promise<Out> {
  return new Promise((resolve, reject) => {
    const [cmd, ...pre] = bin;
    const child = spawn(cmd!, [...pre, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b: Buffer) => (stdout += b.toString()));
    child.stderr.on('data', (b: Buffer) => (stderr = (stderr + b.toString()).slice(-4000)));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (e.code === 'ENOENT') reject(new MediaToolMissing(`${cmd} is not installed`));
      else reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const DIRECT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

/** One picture, at most 1568 px wide (what vision models take without resizing); other formats become jpg. */
export async function prepareImage(cfg: RunnerConfig, src: string, dir: string, filename: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const out = join(dir, 'image.jpg');
  const r = await exec(cfg.describe.ffmpeg, ['-y', '-v', 'error', '-i', src, '-frames:v', '1', '-vf', "scale='min(1568,iw)':-2", '-q:v', '3', out]);
  if (r.code === 0) return ['image.jpg'];
  const ext = extname(filename).toLowerCase();
  if (DIRECT.has(ext)) {
    copyFileSync(src, join(dir, `image${ext}`));
    return [`image${ext}`];
  }
  throw new UnreadableMedia(`could not read ${filename} as an image`);
}

/** Up to 4 frames spread over the video (10%, 35%, 60%, 85%), 1024 px wide. No audio is looked at. */
export async function prepareVideo(cfg: RunnerConfig, src: string, dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const probe = await exec(cfg.describe.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]).catch((e) => {
    if (e instanceof MediaToolMissing) throw e;
    return null;
  });
  const duration = probe && probe.code === 0 ? Number.parseFloat(probe.stdout.trim()) : NaN;
  const times = Number.isFinite(duration) && duration > 0 ? [0.1, 0.35, 0.6, 0.85].map((f) => (duration * f).toFixed(2)) : ['0'];
  const frames: string[] = [];
  for (const [i, t] of times.entries()) {
    const name = `frame-${i + 1}.jpg`;
    const r = await exec(cfg.describe.ffmpeg, ['-y', '-v', 'error', '-ss', t, '-i', src, '-frames:v', '1', '-vf', 'scale=1024:-2', '-q:v', '4', join(dir, name)]);
    if (r.code === 0) frames.push(name);
  }
  if (!frames.length) throw new UnreadableMedia('no frames could be read from the video');
  return frames;
}

/** The first `maxPages` pages of a PDF as jpg files; returns `{ file, page }` with the real page numbers. */
export async function preparePdf(cfg: RunnerConfig, src: string, dir: string): Promise<{ file: string; page: number }[]> {
  mkdirSync(dir, { recursive: true });
  const r = await exec(cfg.describe.pdftoppm, ['-r', '70', '-f', '1', '-l', String(cfg.describe.maxPages), '-jpeg', src, join(dir, 'page')], 300_000);
  if (r.code !== 0) throw new UnreadableMedia(`the PDF could not be rendered (${r.stderr.trim().split('\n').pop() ?? 'unknown error'})`);
  const pages = readdirSync(dir)
    .map((f) => ({ file: f, m: /^page-(\d+)\.jpg$/.exec(f) }))
    .filter((x): x is { file: string; m: RegExpExecArray } => !!x.m)
    .map((x) => ({ file: x.file, page: Number(x.m[1]) }))
    .sort((a, b) => a.page - b.page);
  if (!pages.length) throw new UnreadableMedia('the PDF has no pages to read');
  return pages;
}
