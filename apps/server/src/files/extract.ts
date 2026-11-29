// Text extraction for attachments, in the background and in pure JS (ARM friendly, no native tools):
// PDF text layer (pdfjs-dist, with page numbers), docx (mammoth), plain text / markdown / csv / json.
// The result is chunked on page and paragraph boundaries into `attachment_chunks` by the service.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chunkPages, chunkText, kindOf, type Services, type TextChunk } from '@atlas/core';

/** Stop reading after this many pages / characters (a 25 MB PDF can hold a book; search does not need all of it). */
export const MAX_PAGES = 1000;
export const MAX_CHARS = 3_000_000;
const MAX_CHUNKS = 3000;

export interface Extracted {
  chunks: TextChunk[];
  pageCount: number | null;
}

type PdfItem = { str?: string; hasEOL?: boolean };

async function pdfText(buf: Buffer): Promise<Extracted> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const pages: { page: number; text: string }[] = [];
    let chars = 0;
    const n = Math.min(doc.numPages, MAX_PAGES);
    for (let i = 1; i <= n && chars < MAX_CHARS; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const it of content.items as PdfItem[]) {
        text += it.str ?? '';
        text += it.hasEOL ? '\n' : ' ';
      }
      text = text.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
      page.cleanup();
      if (text) pages.push({ page: i, text });
      chars += text.length;
    }
    return { chunks: chunkPages(pages), pageCount: doc.numPages };
  } finally {
    await task.destroy();
  }
}

async function docxText(buf: Buffer): Promise<Extracted> {
  const mammoth = (await import('mammoth')).default;
  const r = await mammoth.extractRawText({ buffer: buf });
  return { chunks: chunkText(r.value.slice(0, MAX_CHARS)), pageCount: null };
}

/** Reads the stored file and extracts its text. Kinds without text (images, video, other) give no chunks. */
export async function extractFile(file: string, mime: string, filename: string): Promise<Extracted> {
  const kind = kindOf(mime, filename);
  let out: Extracted;
  if (kind === 'pdf') out = await pdfText(await readFile(file));
  else if (kind === 'document') out = await docxText(await readFile(file));
  else if (kind === 'text') out = { chunks: chunkText((await readFile(file, 'utf8')).slice(0, MAX_CHARS)), pageCount: null };
  else out = { chunks: [], pageCount: null };
  if (out.chunks.length > MAX_CHUNKS) out.chunks = out.chunks.slice(0, MAX_CHUNKS);
  return out;
}

/**
 * One extraction at a time, taken from the database (`text_status = 'pending'`), so a restart simply picks
 * up where it stopped: call `kick()` after an upload and once at startup.
 */
export function createExtractor(svc: Services, dataDir: string, log: (msg: string, err?: unknown) => void = () => {}) {
  let running: Promise<void> | null = null;
  let again = false;

  async function drain() {
    const tried = new Set<string>();
    for (;;) {
      const batch = (await svc.attachments.pendingText(10)).filter((r) => !tried.has(r.id));
      if (!batch.length) return;
      for (const row of batch) {
        tried.add(row.id);
        try {
          const file = resolve(join(dataDir, row.storagePath));
          const r = await extractFile(file, row.mime, row.filename);
          await svc.attachments.saveText(row.id, r);
        } catch (err) {
          log(`text extraction failed for ${row.filename}`, err);
          await svc.attachments.setTextFailed(row.id).catch(() => {});
        }
      }
    }
  }

  return {
    /** Starts (or continues) draining the queue in the background. */
    kick(): Promise<void> {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        do {
          again = false;
          await drain().catch((err) => log('extraction queue failed', err));
        } while (again);
      })().finally(() => {
        running = null;
      });
      return running;
    },
    /** Resolves when the queue is empty (tests). */
    async idle(): Promise<void> {
      while (running) await running;
    },
  };
}
export type Extractor = ReturnType<typeof createExtractor>;
