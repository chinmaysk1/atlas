// The bytes of attachments: streamed upload to the data volume (no whole-file buffering, sha256 on the
// way), and download with Range support. Files live at `<dataDir>/files/<id>` (no extension).
import Busboy from 'busboy';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Context } from 'hono';
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_VIDEO_BYTES,
  AtlasError,
  attachmentLimitFor,
  kindOf,
  mimeFor,
  type Services,
  type UploadResult,
} from '@atlas/core';

export const filesDir = (dataDir: string) => join(dataDir, 'files');
export const storagePathOf = (id: string) => `files/${id}`;

const tooLarge = (mime: string) =>
  new AtlasError(
    'too_large',
    413,
    mime.startsWith('video/')
      ? `That video is over the ${ATTACHMENT_MAX_VIDEO_BYTES / 1048576} MB limit.`
      : `That file is over the ${ATTACHMENT_MAX_BYTES / 1048576} MB limit (${ATTACHMENT_MAX_VIDEO_BYTES / 1048576} MB for video).`,
  );

/** A safe display name: no path, no control characters, at most 200 characters. */
export function cleanFilename(name: string): string {
  const base = basename(name.replace(/\\/g, '/'))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  const out = base.length > 200 ? `${base.slice(0, 150)}${base.slice(-45)}` : base;
  return out || 'file';
}

class Limiter extends Transform {
  bytes = 0;
  readonly hash = createHash('sha256');
  constructor(private readonly limit: number, private readonly mime: string) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null, data?: Buffer) => void) {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) return cb(tooLarge(this.mime));
    this.hash.update(chunk);
    cb(null, chunk);
  }
}

interface Parsed {
  tmp: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
}

/** Reads the multipart body, streaming the one `file` part to a temp file. */
function receive(c: Context, dir: string, id: string): Promise<Parsed> {
  const ct = c.req.header('content-type') ?? '';
  if (!/^multipart\/form-data/i.test(ct)) throw new AtlasError('no_file', 400, 'Send the file as multipart/form-data in a field named “file”');
  const len = Number(c.req.header('content-length') ?? NaN);
  // body = file + a little multipart framing; refuse early what cannot fit even as a video
  if (Number.isFinite(len) && len > ATTACHMENT_MAX_VIDEO_BYTES + 64 * 1024) throw tooLarge('video/');
  const body = c.req.raw.body;
  if (!body) throw new AtlasError('no_file', 400, 'The request has no body');

  return new Promise<Parsed>((resolvePromise, reject) => {
    const tmp = join(dir, `${id}.part`);
    let file: Promise<Parsed> | null = null;
    let failed = false;
    const bb = Busboy({ headers: { 'content-type': ct }, limits: { files: 1, fields: 5, fileSize: ATTACHMENT_MAX_VIDEO_BYTES + 1 }, defParamCharset: 'utf8' });
    const fail = (err: unknown) => {
      if (failed) return;
      failed = true;
      reject(err);
    };
    bb.on('file', (name, stream, info) => {
      if (name !== 'file' || file) {
        stream.resume();
        return;
      }
      const filename = cleanFilename(info.filename || 'file');
      const mime = mimeFor(filename, info.mimeType);
      const limiter = new Limiter(attachmentLimitFor(mime), mime);
      file = pipeline(stream, limiter, createWriteStream(tmp)).then(() => ({
        tmp,
        filename,
        mime,
        size: limiter.bytes,
        sha256: limiter.hash.digest('hex'),
      }));
      file.catch(fail);
    });
    bb.on('error', fail);
    bb.on('close', () => {
      if (failed) return;
      if (!file) return fail(new AtlasError('no_file', 400, 'No file was sent (use a form field named “file”)'));
      file.then(resolvePromise, fail);
    });
    // a request that is dropped half way leaves no file behind
    Readable.fromWeb(body as never).on('error', fail).pipe(bb);
  });
}

/** POST /nodes/:id/attachments: stream the file to disk, record it, queue text extraction. */
export async function handleUpload(
  c: Context,
  svc: Services,
  dataDir: string,
  nodeId: string,
  actor: string,
  onAdded: (r: UploadResult) => void,
): Promise<{ result: UploadResult; status: 200 | 201 }> {
  await svc.nodes.get(nodeId, 0); // 404 for an unknown node before any bytes are written
  const dir = filesDir(dataDir);
  await mkdir(dir, { recursive: true });
  const id = randomUUID();
  let parsed: Parsed;
  try {
    parsed = await receive(c, dir, id);
  } catch (err) {
    await unlink(join(dir, `${id}.part`)).catch(() => {});
    throw err;
  }
  const final = join(dir, id);
  try {
    await rename(parsed.tmp, final);
    const result = await svc.attachments.add(
      { id, nodeId, filename: parsed.filename, mime: parsed.mime, size: parsed.size, sha256: parsed.sha256, storagePath: storagePathOf(id) },
      actor,
    );
    if (!result.created) await unlink(final).catch(() => {}); // same bytes already attached to this node
    else onAdded(result);
    return { result, status: result.created ? 201 : 200 };
  } catch (err) {
    await unlink(final).catch(() => {});
    await unlink(parsed.tmp).catch(() => {});
    throw err;
  }
}

/* ------------------------------------------------------------------ download */

const INLINE_KINDS = new Set(['image', 'video', 'audio', 'pdf', 'text']);

function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()]/g, escape)}`;
}

/** What to send for a stored file: type, inline or download, and the headers that keep it from running as a page. */
export function fileHeaders(row: { mime: string; filename: string }, download: boolean): Record<string, string> {
  const kind = kindOf(row.mime, row.filename);
  const mime = row.mime.toLowerCase();
  // pages that could run script when opened are always a download, never shown inline
  const scripted = /^(text\/html|application\/xhtml|text\/xml|application\/xml)/.test(mime);
  const inline = !download && INLINE_KINDS.has(kind) && !scripted;
  const headers: Record<string, string> = {
    'Content-Type': scripted ? 'application/octet-stream' : kind === 'text' ? 'text/plain; charset=utf-8' : row.mime,
    'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', row.filename),
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
    'Cross-Origin-Resource-Policy': 'same-origin',
    // the app embeds PDFs in an iframe from its own origin
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': mime.startsWith('image/svg') || kind === 'other' || kind === 'document'
      ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; sandbox"
      : "frame-ancestors 'self'",
  };
  return headers;
}

/** Parses `Range: bytes=a-b` (one range). Returns null for none, 'bad' for unsatisfiable. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | 'bad' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'bad';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'bad';
  return { start, end };
}

/** Sends a stored file with ETag, Range (206) and the right headers. */
export async function serveFile(
  c: Context,
  dataDir: string,
  row: { id: string; mime: string; filename: string; sha256: string; storagePath: string },
  download = false,
): Promise<Response> {
  const root = resolve(dataDir);
  const file = resolve(join(root, row.storagePath));
  if (!file.startsWith(root)) return c.json({ error: 'not_found' }, 404);
  let size: number;
  try {
    size = (await stat(file)).size;
  } catch {
    return c.json({ error: 'not_found', message: 'The file is missing from storage' }, 404);
  }
  const etag = `"${row.sha256.slice(0, 32)}"`;
  const base = { ...fileHeaders(row, download), ETag: etag, 'Cache-Control': 'private, max-age=3600' };
  if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers: base });
  const range = parseRange(c.req.header('range'), size);
  if (range === 'bad') return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } });
  const [start, end] = range ? [range.start, range.end] : [0, size - 1];
  const stream = size === 0 ? Readable.from([]) : createReadStream(file, { start, end });
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    status: range ? 206 : 200,
    headers: {
      ...base,
      'Content-Length': String(size === 0 ? 0 : end - start + 1),
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}
