// Search v1: Postgres full-text (stemmed + prefix, for typing as you go) + trigram on titles +
// expansion through approved links. No paid embeddings.
import { sql } from 'drizzle-orm';
import { searchMisses } from '../db/schema';
import type { Crumb, NodeKind, SearchMiss, SearchResult } from '../api/contract';
import { desc, eq } from 'drizzle-orm';
import { idList, isPlaceKind, snippetOf, transact, type Ctx, type Exec } from './core';
import { crumbsFor, loadNodes, placeIdOf, subtree } from './tree';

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
      hit: 'node' as const,
      via,
      viaTitle,
      breadcrumb: bc,
      placeId: placeIdOf({ id: r.id, kind: r.kind }, bc),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  });
}

type ChunkHit = {
  attachment_id: string;
  node_id: string;
  filename: string;
  mime: string;
  page: number | null;
  text: string;
  score: number;
};

/** Attachment text (chunks) and file names that match, one hit per file (its best chunk), as search results. */
export async function searchAttachments(x: Exec, query: string, opts: SearchOptions = {}): Promise<SearchResult[]> {
  const raw = query.trim().slice(0, 200);
  const words = wordsOf(raw);
  if (!words.length) return [];
  const limit = opts.limit ?? 12;
  const prefix = opts.any ? words.join(' | ') : words.map((w) => `${w}:*`).join(' & ');
  const underCond = opts.under
    ? sql`AND n.id IN (
        WITH RECURSIVE sub AS (
          SELECT id FROM nodes WHERE id = ${opts.under}
          UNION ALL SELECT c.id FROM nodes c JOIN sub ON c.parent_id = sub.id)
        SELECT id FROM sub)`
    : sql``;
  const kindCond = opts.types?.length ? sql`AND n.kind IN ${idList(opts.types)}` : sql``;
  const like = `%${raw.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  const rows = await x.execute<ChunkHit>(sql`
    WITH q AS (SELECT websearch_to_tsquery('english', ${raw}) AS ws, to_tsquery('english', ${prefix}) AS pq),
    text_hits AS (
      SELECT DISTINCT ON (c.attachment_id) c.attachment_id, c.page, c.text,
        3 * ts_rank_cd(c.search, q.ws, 32) + 2 * ts_rank_cd(c.search, q.pq, 32) AS score
      FROM attachment_chunks c, q
      WHERE c.search @@ q.ws OR c.search @@ q.pq
      ORDER BY c.attachment_id, 3 * ts_rank_cd(c.search, q.ws, 32) + 2 * ts_rank_cd(c.search, q.pq, 32) DESC, c.ordinal
    ),
    name_hits AS (
      SELECT a.id AS attachment_id, NULL::int AS page, a.filename AS text,
        GREATEST(similarity(a.filename, ${raw}), word_similarity(${raw}, a.filename), (a.filename ILIKE ${like})::int) AS score
      FROM attachments a
      WHERE a.filename ILIKE ${like} OR a.filename % ${raw} OR ${raw} <% a.filename
    ),
    best AS (
      SELECT DISTINCT ON (attachment_id) attachment_id, page, text, score
      FROM (SELECT * FROM text_hits UNION ALL SELECT * FROM name_hits) u
      ORDER BY attachment_id, score DESC
    )
    SELECT b.attachment_id, a.node_id, a.filename, a.mime, b.page, b.text, b.score
    FROM best b
    JOIN attachments a ON a.id = b.attachment_id AND a.deleted_at IS NULL
    JOIN nodes n ON n.id = a.node_id AND n.deleted_at IS NULL
    WHERE true ${kindCond} ${underCond}
    ORDER BY b.score DESC
    LIMIT ${limit}`);
  if (!rows.length) return [];
  const nodeIds = [...new Set(rows.map((r) => r.node_id))];
  const nodeRows = await loadNodes(x, nodeIds);
  const byId = new Map(nodeRows.map((n) => [n.id, n]));
  const crumbs = await crumbsFor(x, nodeIds);
  return rows.flatMap((r) => {
    const n = byId.get(r.node_id);
    if (!n) return [];
    const bc: Crumb[] = crumbs.get(n.id) ?? [];
    return [
      {
        id: n.id,
        kind: n.kind as NodeKind,
        title: n.title,
        snippet: excerpt(r.text, words),
        status: n.status as SearchResult['status'],
        // a little below a node match of the same strength: the note itself comes first
        score: Math.round(Number(r.score) * 0.8 * 1000) / 1000,
        via: 'text' as const,
        viaTitle: null,
        breadcrumb: bc,
        placeId: placeIdOf(n, bc),
        updatedAt: n.updatedAt.toISOString(),
        hit: 'attachment' as const,
        attachment: { id: r.attachment_id, filename: r.filename, mime: r.mime, page: r.page === null ? null : Number(r.page) },
      },
    ];
  });
}

const MISS_MIN_CHARS = 3;
const MISS_MERGE_MS = 30_000;

export function searchService(ctx: Ctx) {
  /** Notes and tasks plus, unless `attachments` is false, the text of attached files. */
  async function search(q: string, o: SearchOptions & { attachments?: boolean } = {}, actor = 'you'): Promise<SearchResult[]> {
    const { attachments: withFiles = true, ...opts } = o;
    const limit = opts.limit ?? 12;
    const nodeHits = await searchNodes(ctx.db, q, opts);
    let results = nodeHits;
    if (withFiles) {
      const files = await searchAttachments(ctx.db, q, opts);
      if (files.length) results = [...nodeHits, ...files].sort((a, b) => b.score - a.score).slice(0, limit);
    }
    const text = q.trim().slice(0, 200);
    if (!results.length && text.length >= MISS_MIN_CHARS) await logMiss(text, actor).catch(() => {});
    return results;
  }

  /** Typing "spo", "spot", "spotter" is one miss, not three: a longer query within 30 s replaces its own prefix. */
  async function logMiss(query: string, actor: string) {
    await transact(ctx, actor, async (t) => {
      const [last] = await t.tx.select().from(searchMisses).where(eq(searchMisses.actor, actor)).orderBy(desc(searchMisses.at)).limit(1);
      const recent = last ? Date.now() - last.at.getTime() : Infinity;
      if (last && recent < MISS_MERGE_MS && query.toLowerCase().startsWith(last.query.toLowerCase())) {
        await t.tx.update(searchMisses).set({ query, at: t.now }).where(eq(searchMisses.id, last.id));
      } else if (!last || last.query.toLowerCase() !== query.toLowerCase() || recent > 10 * 60_000) {
        await t.tx.insert(searchMisses).values({ query, actor, at: t.now });
      }
    });
  }

  return {
    search,
    async misses(limit = 100): Promise<SearchMiss[]> {
      const rows = await ctx.db.select().from(searchMisses).orderBy(desc(searchMisses.at)).limit(limit);
      return rows.map((r) => ({ id: r.id, query: r.query, actor: r.actor, at: r.at.toISOString() }));
    },
  };
}
