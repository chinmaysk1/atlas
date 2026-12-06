// PHONE (and desktop): reordering a sheet row by dragging it. Pure helpers, no DOM (tested in reorder.test.ts).

/** While a row is dragged over its list: px per frame the list scrolls by itself (pointer near or past an edge). */
export function edgeScroll(y: number, top: number, bottom: number): number {
  const EDGE = 16;
  if (y > bottom - EDGE) return Math.min(10, Math.ceil((y - (bottom - EDGE)) / 3));
  if (y < top + EDGE) return -Math.min(10, Math.ceil((top + EDGE - y) / 3));
  return 0;
}

export interface RowBox {
  id: string;
  top: number;
  bottom: number;
}
/**
 * Where a row dragged over its own list (rows = its open rows, top to bottom) would go at height y: before
 * a row (or after the last one), or 'link' when it is over the middle of another row (dropping there links
 * the two, like dropping on a row in another sheet).
 */
export function gapAt(rows: RowBox[], y: number, from: string): { before: string | null; y: number } | 'link' {
  if (!rows.length) return { before: null, y };
  if (y < rows[0]!.top) return { before: rows[0]!.id, y: rows[0]!.top };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (y > r.bottom) continue;
    const q = (y - r.top) / Math.max(1, r.bottom - r.top);
    if (r.id !== from && q > 0.3 && q < 0.7) return 'link';
    return q <= 0.5 ? { before: r.id, y: r.top } : { before: rows[i + 1]?.id ?? null, y: r.bottom };
  }
  return { before: null, y: rows[rows.length - 1]!.bottom };
}

/**
 * The new `sort` for `from` dropped before `before` in a list (open items, top to bottom, highest sort
 * first), or null when that is where it already is.
 */
export function reorderSort(items: { id: string; sort: number }[], from: string, before: string | null): number | null {
  const i = items.findIndex((n) => n.id === from);
  if (i < 0 || before === from) return null;
  if ((items[i + 1]?.id ?? null) === before) return null;
  const rest = items.filter((n) => n.id !== from);
  const at = before === null ? rest.length : rest.findIndex((n) => n.id === before);
  if (at < 0) return null;
  const above = rest[at - 1]?.sort ?? null, below = rest[at]?.sort ?? null;
  if (above === null && below === null) return null;
  if (above === null) return below! + 1;
  if (below === null) return above - 1;
  return (above + below) / 2;
}
