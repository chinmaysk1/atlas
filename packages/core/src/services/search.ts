// Search v1: Postgres full-text (stemmed + prefix, for typing as you go) + trigram on titles +
// expansion through approved links. No paid embeddings.
import { sql } from 'drizzle-orm';
import type { Crumb, NodeKind, SearchResult } from '../api/contract';
import { idList, isPlaceKind, snippetOf, type Ctx, type Exec } from './core';
import { crumbsFor, placeIdOf, subtree } from './tree';

type Hit = {
  id: string;
  kind: string;
  title: string;
  body_md: string;
  status: string | null;
  updated_at: Date;
  r_ws: number;
  r_pq: number;
  sim: number;
  wsim: number;
  pre: number;
  exact: number;
};

export interface SearchOptions {
  types?: string[];
  under?: string;
  limit?: number;
  /** Add items linked to the best matches (default true). */
  expand?: boolean;
  /** Match ANY word instead of all of them (for whole sentences, e.g. placing a thought). */
  any?: boolean;
}

const wordsOf = (q: string) => q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** An excerpt of the body around the first query word, else the body's first line. */
function excerpt(body: string, words: string[]): string {
  const flat = body.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const lower = flat.toLowerCase();
  let at = -1;
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  if (at < 0) return snippetOf(body, 120);
  const from = Math.max(0, at - 40);
  const piece = flat.slice(from, from + 130).replace(/[*_`#>]/g, '');
  return `${from > 0 ? '…' : ''}${piece.trim()}${from + 130 < flat.length ? '…' : ''}`;
}

export async function searchNodes(x: Exec, query: string, opts: SearchOptions = {}): Promise<SearchResult[]> {
  const raw = query.trim().slice(0, 200);
  if (!raw) return [];
  const limit = opts.limit ?? 12;
  const words = wordsOf(raw);
  const prefix = opts.any ? words.join(' | ') : words.map((w) => `${w}:*`).join(' & ');
  const wsQuery = opts.any ? sql`to_tsquery('english', ${prefix})` : sql`websearch_to_tsquery('english', ${raw})`;
  const kindCond = opts.types?.length ? sql`AND n.kind IN ${idList(opts.types)}` : sql``;
  const underCond = opts.under
    ? sql`AND n.id IN (
        WITH RECURSIVE sub AS (
          SELECT id FROM nodes WHERE id = ${opts.under}
          UNION ALL SELECT c.id FROM nodes c JOIN sub ON c.parent_id = sub.id)
        SELECT id FROM sub)`
    : sql``;

  const rows = await x.execute<Hit>(sql`
    SELECT n.id, n.kind, n.title, n.body_md, n.status, n.updated_at,
      ts_rank_cd(n.search, q.ws, 32) AS r_ws,
      ts_rank_cd(n.search, q.pq, 32) AS r_pq,
      similarity(n.title, ${raw}) AS sim,
      word_similarity(${raw}, n.title) AS wsim,
      (n.title ILIKE ${raw.replace(/[%_\\]/g, '\\$&')} || '%')::int AS pre,
      (lower(n.title) = lower(${raw}))::int AS exact
    FROM nodes n,
      (SELECT ${wsQuery} AS ws, to_tsquery('english', ${prefix}) AS pq) q
    WHERE n.deleted_at IS NULL
      AND (n.search @@ q.ws OR n.search @@ q.pq OR n.title % ${raw} OR ${raw} <% n.title)
      ${kindCond} ${underCond}
    ORDER BY n.updated_at DESC
    LIMIT 80`);

  const scored = rows
    .map((r) => {
      const score =
        3 * Number(r.r_ws) +
        2 * Number(r.r_pq) +
        2 * Number(r.sim) +
        1.5 * Number(r.wsim) +
        Number(r.pre) +
        2 * Number(r.exact) +
        (isPlaceKind(r.kind) ? 0.25 : 0);
      const titleMatch = r.exact || r.pre || Number(r.sim) > 0.3 || r.title.toLowerCase().includes(raw.toLowerCase());
      return { r, score, via: (titleMatch ? 'title' : 'text') as 'title' | 'text' };
    })
    .sort((a, b) => b.score - a.score || new Date(b.r.updated_at).getTime() - new Date(a.r.updated_at).getTime());

  const direct = scored.slice(0, Math.max(limit, 5));
  const out: { r: Pick<Hit, 'id' | 'kind' | 'title' | 'body_md' | 'status' | 'updated_at'>; score: number; via: 'text' | 'title' | 'link'; viaTitle: string | null }[] =
    direct.map((s) => ({ r: s.r, score: s.score, via: s.via, viaTitle: null }));

  // items linked to the best matches
  if (opts.expand !== false && direct.length) {
    const top = direct.slice(0, 5);
    const have = new Set(out.map((o) => o.r.id));
    const topIds = top.map((t) => t.r.id);
    const linked = await x.execute<Hit & { from_id: string }>(sql`
      SELECT n.id, n.kind, n.title, n.body_md, n.status, n.updated_at,
        CASE WHEN l.src IN ${idList(topIds)} THEN l.src ELSE l.dst END AS from_id
      FROM links l
      JOIN nodes n ON n.id = CASE WHEN l.src IN ${idList(topIds)} THEN l.dst ELSE l.src END
      WHERE l.deleted_at IS NULL AND l.state = 'approved' AND n.deleted_at IS NULL
        AND (l.src IN ${idList(topIds)} OR l.dst IN ${idList(topIds)})
        ${kindCond}`);
    const underSet = opts.under ? new Set((await subtree(x, opts.under, { liveOnly: true })).map((s) => s.id)) : null;
    for (const l of linked) {
      if (have.has(l.id) || (underSet && !underSet.has(l.id))) continue;
      const parent = top.find((t) => t.r.id === l.from_id)!;
      have.add(l.id);
      out.push({ r: l, score: parent.score * 0.4, via: 'link', viaTitle: parent.r.title });
    }
  }

  out.sort((a, b) => b.score - a.score);
  const page = out.slice(0, limit);
  const crumbs = await crumbsFor(x, page.map((p) => p.r.id));
  return page.map(({ r, score, via, viaTitle }) => {
    const bc: Crumb[] = crumbs.get(r.id) ?? [];
    return {
      id: r.id,
      kind: r.kind as NodeKind,
      title: r.title,
      snippet: excerpt(r.body_md, words),
      status: r.status as SearchResult['status'],
      score: Math.round(score * 1000) / 1000,
      via,
      viaTitle,
      breadcrumb: bc,
      placeId: placeIdOf({ id: r.id, kind: r.kind }, bc),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  });
}

export function searchService(ctx: Ctx) {
  return { search: (q: string, o: SearchOptions = {}) => searchNodes(ctx.db, q, o) };
}
