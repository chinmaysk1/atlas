// "Where does this thought go?": best home + 2 alternates + up to 3 links, each with a plain reason.
// P2 homes are existing places and districts only (brand-new places with growth come in P3). Built on
// the placement similarity (shared words, links, category) plus the search index.
import { sql } from 'drizzle-orm';
import { categorize, similarity, tokens, wordOverlap } from '../placement';
import { suggestHomeInput, type HomeSuggestion, type LinkSuggestion, type NodeKind, type SuggestHomeResult } from '../api/contract';
import { idList, isPlaceKind, parseInput, slugify, type Ctx, type Exec } from './core';
import { searchNodes } from './search';
import { crumbsFor } from './tree';

interface Cand {
  id: string;
  title: string;
  kind: NodeKind;
  address: string;
  parentId: string | null;
  /** Titles + first lines of what is already there, for word matching. */
  words: string[];
  itemCount: number;
  updated: number;
}

const quoted = (ws: string[]) => ws.slice(0, 3).map((w) => `“${w}”`).join(', ').replace(/, ([^,]*)$/, ' and $1');

/** stem -> first original word of `text` with that stem (to quote what matched). */
function originals(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const raw of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
    for (const stem of tokens(raw)) if (!m.has(stem)) m.set(stem, raw.toLowerCase());
  }
  return m;
}

async function loadCandidates(x: Exec): Promise<Cand[]> {
  const base = await x.execute<{ id: string; title: string; kind: string; address: string; parent_id: string | null; body: string; updated_at: Date }>(sql`
    SELECT n.id, n.title, n.kind, p.address, n.parent_id, left(n.body_md, 200) AS body, n.updated_at
    FROM nodes n JOIN places p ON p.node_id = n.id
    WHERE n.deleted_at IS NULL AND n.kind IN ('place', 'district')`);
  if (!base.length) return [];
  const ids = base.map((b) => b.id);
  const kids = await x.execute<{ parent_id: string; title: string; kind: string; body: string; updated_at: Date }>(sql`
    SELECT parent_id, title, kind, left(body_md, 200) AS body, updated_at
    FROM nodes WHERE deleted_at IS NULL AND parent_id IN ${idList(ids)}
    ORDER BY updated_at DESC`);
  const byParent = new Map<string, (typeof kids)[number][]>();
  for (const k of kids) {
    const l = byParent.get(k.parent_id) ?? [];
    l.push(k);
    byParent.set(k.parent_id, l);
  }
  return base.map((b) => {
    const mine = (byParent.get(b.id) ?? []).slice(0, 60);
    const items = mine.filter((k) => !isPlaceKind(k.kind));
    return {
      id: b.id,
      title: b.title,
      kind: b.kind as NodeKind,
      address: b.address,
      parentId: b.parent_id,
      words: [b.body, ...mine.flatMap((k) => (isPlaceKind(k.kind) ? [k.title] : [k.title, k.body]))].filter(Boolean),
      itemCount: items.length,
      updated: Math.max(new Date(b.updated_at).getTime(), ...mine.map((k) => new Date(k.updated_at).getTime())),
    };
  });
}

export async function suggestHome(x: Exec, raw: unknown): Promise<SuggestHomeResult> {
  const input = parseInput(suggestHomeInput, raw);
  const text = input.text;
  const cands = await loadCandidates(x);
  const textTok = tokens(text);
  const orig = originals(text);
  const mentions = (text.match(/@([\p{L}\p{N}_-]+)/gu) ?? []).map((m) => m.slice(1).toLowerCase());

  // what the search index finds for the text, credited to the place/district it lives in
  const hits = await searchNodes(x, text, { expand: false, any: true, limit: 30 });
  const ftsSum = new Map<string, number>();
  const ftsTop = new Map<string, string>();
  for (const h of hits) {
    const home = h.placeId;
    if (!home || !cands.some((c) => c.id === home)) continue;
    ftsSum.set(home, (ftsSum.get(home) ?? 0) + h.score);
    if (!ftsTop.has(home)) ftsTop.set(home, h.title);
  }
  const ftsMax = Math.max(0.0001, ...ftsSum.values());

  const scored = cands.map((c) => {
    const titleTok = tokens(c.title);
    const kidTok = tokens(c.words.join(' '));
    const sharedTitle = [...textTok].filter((t) => titleTok.has(t));
    const sharedBody = [...textTok].filter((t) => kidTok.has(t) && !titleTok.has(t));
    const mention = mentions.find((m) => m === c.address || m === slugify(c.title) || slugify(c.title).startsWith(m) || [...titleTok].some((t) => t === m));
    const sim = similarity({ id: 'new', title: text }, { id: c.id, title: c.title, words: c.words });
    const titleHit = wordOverlap(textTok, titleTok) > 0 ? 1 : 0;
    const bodyOverlap = textTok.size ? sharedBody.length / textTok.size : 0;
    const fts = (ftsSum.get(c.id) ?? 0) / ftsMax;
    const score = Math.min(1, 0.3 * Math.min(1, sim / 0.3) + 0.25 * bodyOverlap + 0.25 * fts + 0.35 * titleHit + (mention ? 0.6 : 0));
    let reason: string;
    const word = (stem: string) => orig.get(stem) ?? stem;
    if (mention) reason = `You mentioned @${mention}`;
    else if (sharedTitle.length)
      reason = `Its name matches ${quoted(sharedTitle.map(word))}${sharedBody.length ? `; it also holds ${quoted(sharedBody.map(word))}` : ''}`;
    else if (sharedBody.length)
      reason = c.itemCount
        ? `Mentions ${quoted(sharedBody.map(word))}; ${c.title} already holds ${c.itemCount} related ${c.itemCount === 1 ? 'item' : 'items'}`
        : `Mentions ${quoted(sharedBody.map(word))}, like ${c.title}`;
    else if (ftsTop.has(c.id)) reason = `Close to “${ftsTop.get(c.id)}” in ${c.title}`;
    else reason = '';
    return { c, score, reason };
  });

  // categories (no AI): groceries, food, outdoors, school, reading. An existing home of that kind wins;
  // otherwise suggest making one ("New place: Groceries in Personal")
  const cat = categorize(text);
  let create: SuggestHomeResult['create'] = null;
  let createFirst = false;
  if (cat) {
    const words = quoted(cat.matched.map((s) => orig.get(s) ?? s));
    const areas = await x.execute<{ id: string; title: string }>(sql`SELECT id, title FROM nodes WHERE kind = 'area' AND deleted_at IS NULL ORDER BY created_at`);
    const area = areas.find((a) => slugify(a.title) === slugify(cat.cat.area));
    const named = scored.find((s) => slugify(s.c.title) === slugify(cat.cat.name) && (!area || s.c.kind !== 'area'));
    const strong = scored.some((s) => s !== named && (s.score >= 0.6 || s.reason.startsWith('You mentioned')));
    let home = named;
    if (!home && cat.cat.existing && area) {
      // the area's main district (e.g. Cal Poly for classes)
      const d = scored.filter((s) => s.c.kind === 'district').find((s) => s.c.parentId === area.id);
      if (d) home = d;
    }
    if (home && !strong) {
      home.score = Math.max(home.score, 0.9);
      home.reason = cat.cat.existing ? cat.cat.why.replace('{w}', words).replace('{home}', home.c.title) : `Mentions ${words}; ${home.c.title} is where those go`;
    } else if (!home && !cat.cat.existing) {
      const parentArea = cat.cat.ownArea ? null : area;
      if (cat.cat.ownArea && area) {
        // the category's own area exists already (no candidate: areas aren't homes) -> nothing to make
      } else {
        const district = parentArea ? scored.filter((s) => s.c.kind === 'district').find((s) => s.c.parentId === parentArea.id) : undefined;
        const parentId = district?.c.id ?? parentArea?.id ?? null;
        const kind = cat.cat.ownArea || !parentId ? 'area' : 'place';
        const where = parentId ? ((await crumbsFor(x, [parentId])).get(parentId) ?? []).concat([{ id: parentId, title: district?.c.title ?? parentArea!.title, kind: district ? 'district' : 'area' }]) : [];
        create = {
          kind,
          title: kind === 'area' ? cat.cat.area : cat.cat.name,
          parentId: kind === 'area' ? null : parentId,
          breadcrumb: where,
          kit: cat.cat.kit,
          high: !!cat.cat.high,
          reason: cat.cat.why.replace('{w}', words).replace('{home}', cat.cat.name),
        };
        createFirst = !strong;
      }
    }
  }

  const ranked = scored.filter((s) => s.score > 0.05 && s.reason).sort((a, b) => b.score - a.score);
  const picked = ranked.slice(0, 3);
  // not enough signal: fill with the most recently used places so there are always options
  if (picked.length < 3) {
    const have = new Set(picked.map((p) => p.c.id));
    const recent = scored
      .filter((s) => !have.has(s.c.id))
      .sort((a, b) => b.c.updated - a.c.updated)
      .slice(0, 3 - picked.length)
      .map((s, i) => ({ ...s, score: 0, reason: i === 0 && !picked.length ? 'Your most recently used place' : 'Recently used' }));
    picked.push(...recent);
  }
  const crumbs = await crumbsFor(x, picked.map((p) => p.c.id));
  const toHome = (p: (typeof picked)[number]): HomeSuggestion => ({
    nodeId: p.c.id,
    title: p.c.title,
    kind: p.c.kind,
    breadcrumb: crumbs.get(p.c.id) ?? [],
    reason: p.reason,
    score: Math.round(p.score * 100) / 100,
  });
  const homes = picked.map(toHome);

  // items worth linking
  const homeId = homes[0]?.nodeId;
  const linkHits = hits
    .filter((h) => h.id !== homeId && h.kind !== 'area' && h.kind !== 'district' && h.score >= 0.45)
    .filter((h) => h.title.trim().toLowerCase() !== text.trim().toLowerCase())
    .slice(0, 3);
  const links: LinkSuggestion[] = linkHits.map((h) => {
    const shared = [...tokens(`${h.title} ${h.snippet}`)].filter((t) => textTok.has(t));
    return {
      nodeId: h.id,
      title: h.title,
      kind: h.kind,
      breadcrumb: h.breadcrumb,
      linkKind: 'related',
      reason: shared.length ? `Both mention ${quoted(shared.map((s) => orig.get(s) ?? s))}` : `Similar to “${h.title}”`,
      score: Math.round(Math.min(1, h.score / 3) * 100) / 100,
    };
  });

  return { home: homes[0] ?? null, alternates: homes.slice(1, 3), links, create, createFirst };
}

export function homeService(ctx: Ctx) {
  return { suggest: (input: unknown) => suggestHome(ctx.db, input) };
}
