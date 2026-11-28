// How alike two map items are, from things the app already knows: category, shared words and links.
// No paid AI: plain tokens, a tiny stemmer and a stopword list.

export interface Similar {
  id: string;
  title: string;
  category?: string;
  words?: string[];
  links?: string[];
}

const STOP = new Set(
  'a an and are as at be but by for from has have i in into is it its me my of on or our so than that the their them then there these this to too up was we were what when where which who why will with you your about after again all also any because been before being both can could did does doing done down each few get got had how just more most much new next not now off once only other out over own same should some such very would yes'.split(
    ' ',
  ),
);

/** Lowercase word stems (≥ 3 letters, no stopwords). "Indexes" and "index" share a stem. */
export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    out.add(stem(raw));
  }
  return out;
}

function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function wordSet(a: Similar): Set<string> {
  return tokens([a.title, ...(a.words ?? [])].join(' '));
}

/** Overlap of two word sets, 0..1 (shared / smaller set, so a short title can still match well). */
export function wordOverlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.min(a.size, b.size);
}

/** Number of links between a and b (either direction). */
export function linkCount(a: Similar, b: Similar): number {
  let n = 0;
  for (const l of a.links ?? []) if (l === b.id) n++;
  for (const l of b.links ?? []) if (l === a.id) n++;
  return n;
}

/**
 * Similarity 0..1. Links weigh most (the user or an agent said these belong together), then shared
 * words, then the same category.
 */
export function similarity(a: Similar, b: Similar): number {
  if (a.id === b.id) return 1;
  const links = linkCount(a, b);
  const link = links ? Math.min(1, 0.6 + 0.2 * (links - 1)) : 0;
  const words = Math.min(1, wordOverlap(wordSet(a), wordSet(b)) * 1.5);
  const cat = a.category && b.category && a.category === b.category ? 1 : 0;
  return Math.min(1, 0.55 * link + 0.3 * words + 0.15 * cat);
}
