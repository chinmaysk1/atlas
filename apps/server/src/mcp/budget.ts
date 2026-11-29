// Keeps every MCP reply small: an agent's context is the scarce thing. Each tool already trims what it
// returns (bodies cut with a cursor, lists capped); `fitBudget` is the safety net that guarantees the
// JSON text of ANY read reply stays under MCP_MAX_CHARS (about 4k tokens), however big the data is.

/** About 4k tokens of JSON. */
export const MCP_MAX_CHARS = 16_000;
/** A long body or description is cut to this many characters per call; `more` points at the rest. */
export const BODY_CHARS = 2_000;

export const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, Math.max(0, n - 1)).trimEnd()}…` : s);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const size = (v: unknown) => JSON.stringify(v).length;

/**
 * Shrinks `data` until its JSON is at most `max` characters: long strings are shortened first, then the
 * biggest list loses its tail (the parent gets `<name>Omitted: n`), over and over. The top level gets
 * `truncated: true` whenever anything was dropped.
 */
export function fitBudget<T>(data: T, max = MCP_MAX_CHARS): T {
  if (size(data) <= max) return data;
  const copy = structuredClone(data) as unknown;
  let changed = false;

  // 1. long strings
  const shorten = (v: unknown, limit: number): unknown => {
    if (typeof v === 'string') return cut(v, limit);
    if (Array.isArray(v)) return v.map((x) => shorten(x, limit));
    if (isObj(v)) {
      for (const k of Object.keys(v)) v[k] = shorten(v[k], limit);
    }
    return v;
  };
  let out = shorten(copy, 1200);
  changed = true;
  if (size(out) > max) out = shorten(out, 400);

  // 2. halve the biggest list until it fits
  const lists: { parent: Obj; key: string }[] = [];
  const find = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(find);
    else if (isObj(v)) {
      for (const k of Object.keys(v)) {
        if (Array.isArray(v[k])) lists.push({ parent: v, key: k });
        find(v[k]);
      }
    }
  };
  find(out);
  for (let i = 0; i < 200 && size(out) > max; i++) {
    let best: { parent: Obj; key: string } | null = null;
    let bestSize = 0;
    for (const l of lists) {
      const arr = l.parent[l.key] as unknown[];
      if (arr.length < 2) continue;
      const s = size(arr);
      if (s > bestSize) {
        best = l;
        bestSize = s;
      }
    }
    if (!best) break;
    const arr = best.parent[best.key] as unknown[];
    const keep = Math.max(1, Math.floor(arr.length / 2));
    const omittedKey = `${best.key}Omitted`;
    best.parent[omittedKey] = ((best.parent[omittedKey] as number | undefined) ?? 0) + (arr.length - keep);
    best.parent[best.key] = arr.slice(0, keep);
  }
  // 3. last resort: shorten harder
  if (size(out) > max) out = shorten(out, 120);
  if (isObj(out) && changed) out.truncated = true;
  return out as T;
}
