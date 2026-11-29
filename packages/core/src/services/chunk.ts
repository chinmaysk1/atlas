// Splits extracted text into search chunks of roughly 1-2k characters, on page and paragraph boundaries.
export interface TextChunk {
  /** 1-based page, or null when the source has no pages. */
  page: number | null;
  text: string;
}

export const CHUNK_TARGET = 1200;
export const CHUNK_MAX = 2000;

/** Hard-splits a long paragraph at sentence ends, then at spaces, never above `max`. */
function splitLong(p: string, max: number): string[] {
  const out: string[] = [];
  let rest = p;
  while (rest.length > max) {
    let cut = Math.max(rest.lastIndexOf('. ', max - 2), rest.lastIndexOf('\n', max - 1));
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max - 1);
    if (cut < max * 0.3) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/** One page (or the whole text) into chunks: paragraphs are packed up to ~CHUNK_TARGET characters. */
export function chunkText(text: string, page: number | null = null): TextChunk[] {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const paras = clean.split(/\n\s*\n/).flatMap((p) => (p.length > CHUNK_MAX ? splitLong(p, CHUNK_MAX) : [p.trim()]));
  const out: TextChunk[] = [];
  let cur = '';
  for (const p of paras) {
    if (!p) continue;
    if (cur && cur.length + p.length + 2 > CHUNK_TARGET) {
      out.push({ page, text: cur });
      cur = p;
    } else cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) out.push({ page, text: cur });
  return out;
}

/** Pages (1-based, in order) into chunks. A chunk never spans two pages, so `page` is exact. */
export function chunkPages(pages: { page: number; text: string }[]): TextChunk[] {
  return pages.flatMap((p) => chunkText(p.text, p.page));
}
