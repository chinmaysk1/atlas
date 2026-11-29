// The review queue. Agents (and the importer) discover things and `propose` them; the user approves or
// dismisses. Approving runs the stored operation through the same services, in one transaction.
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { nodes, suggestions } from '../db/schema';
import { locationList, suggestionOp, type Suggestion, type SuggestionList, type SuggestionResult } from '../api/contract';
import { KIND_LABEL, conflict, forbidden, isPlaceKind, notFound, parseInput, quote, transact, type Ctx, type Exec, type TxCtx } from './core';
import { findLevel, lookupHomePath, resolveHomePathTx, updateNodeTx, type PathLevel } from './nodes';
import { applyOpTx } from './ops';
import { refsFor } from './tree';
import { recordActivity } from './writes';

type Row = typeof suggestions.$inferSelect;
type SuggestionOp = z.output<typeof suggestionOp>;

function touchedIds(op: SuggestionOp): string[] {
  switch (op.op) {
    case 'create_node':
      return op.node.parentId ? [op.node.parentId] : [];
    case 'update_node':
      return [op.id];
    case 'move_node':
      return op.move.parentId ? [op.id, op.move.parentId] : [op.id];
    case 'link':
      return [op.link.src, op.link.dst];
    case 'merge':
      return [op.keep, ...op.merge];
    case 'delete_node':
    case 'restore_node':
      return [op.id];
    case 'unlink':
      return [];
  }
}

/** UI4: the place (and item) an approved op touched, for the map to fly to. Deletes and unlinks have none. */
async function focusOf(t: TxCtx, op: SuggestionOp, ids: string[]): Promise<{ placeId: string; itemId: string | null } | null> {
  const start = op.op === 'link' ? op.link.src : op.op === 'delete_node' || op.op === 'unlink' ? null : ids[0];
  if (!start) return null;
  let itemId: string | null = null;
  // walk up to the nearest place, district or area
  for (let id: string | null = start, hops = 0; id && hops < 12; hops++) {
    const [row] = await t.tx.select({ kind: nodes.kind, parentId: nodes.parentId }).from(nodes).where(eq(nodes.id, id));
    if (!row) return null;
    if (isPlaceKind(row.kind)) return { placeId: id, itemId };
    itemId ??= id;
    id = row.parentId;
  }
  return null;
}

/** “ (new place in Academics → Cal Poly)” when approving will create levels of the home path; '' when all exist. */
function newLevels(levels: PathLevel[]): string {
  const miss = levels.findIndex((l) => !l.id);
  if (miss < 0) return '';
  const last = levels.length - 1;
  if (last === 0) return ' (new area)';
  const path = levels.slice(0, last).map((l, i) => (i === miss ? `new ${l.kind} ${l.title}` : l.title)).join(' → ');
  return ` (new ${levels[last]!.kind} in ${path})`;
}

async function describeOp(x: Exec, op: SuggestionOp): Promise<string> {
  const refs = await refsFor(x, touchedIds(op));
  const t = (id: string) => quote(refs[id]?.title ?? 'an item');
  switch (op.op) {
    case 'create_node': {
      const h = op.node.home;
      const what = `Add ${KIND_LABEL[op.node.kind] ?? 'an item'} ${quote(op.node.title)}`;
      if (h?.kind === 'area') {
        const levels = await lookupHomePath(x, { title: h.title, district: h.district, place: isPlaceKind(op.node.kind) ? undefined : h.place });
        return `${what} to ${quote(levels.at(-1)!.title)}${newLevels(levels)}`;
      }
      return `${what}${h ? ` to ${quote(h.title)}` : op.node.parentId ? ` to ${t(op.node.parentId)}` : ''}`;
    }
    case 'update_node':
      return `Edit ${t(op.id)}`;
    case 'move_node':
      return `Move ${t(op.id)}${op.move.parentId ? ` to ${t(op.move.parentId)}` : ''}`;
    case 'link':
      return `Link ${t(op.link.src)} and ${t(op.link.dst)}`;
    case 'merge':
      return `Merge ${op.merge.length} ${op.merge.length === 1 ? 'item' : 'items'} into ${t(op.keep)}`;
    case 'delete_node':
      return `Delete ${t(op.id)}`;
    case 'restore_node':
      return `Restore ${t(op.id)}`;
    case 'unlink':
      return 'Remove a link';
  }
}

async function out(x: Exec, r: Row): Promise<Suggestion> {
  const op = r.opJson as SuggestionOp;
  const refs = await refsFor(x, touchedIds(op));
  return {
    id: r.id,
    op,
    title: r.title,
    reason: r.reason,
    sourceRef: r.sourceRef,
    createdBy: r.createdBy,
    state: r.state as Suggestion['state'],
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
    refs: touchedIds(op).flatMap((id) => (refs[id] ? [refs[id]!] : [])),
  };
}

export async function listSuggestions(x: Exec, state?: string): Promise<SuggestionList> {
  const rows = await x
    .select()
    .from(suggestions)
    .where(state ? eq(suggestions.state, state) : undefined)
    .orderBy(desc(suggestions.createdAt), desc(suggestions.id))
    .limit(200);
  const [c] = await x
    .select({ n: sql<number>`count(*)::int` })
    .from(suggestions)
    .where(eq(suggestions.state, 'pending'));
  return { suggestions: await Promise.all(rows.map((r) => out(x, r))), pendingCount: Number(c?.n ?? 0) };
}

async function pending(t: TxCtx, id: string): Promise<Row> {
  const [r] = await t.tx.select().from(suggestions).where(eq(suggestions.id, id)).for('update');
  if (!r) throw notFound('Suggestion not found');
  if (r.state !== 'pending') throw conflict('resolved', `That suggestion was already ${r.state}`);
  return r;
}

export async function proposeSuggestionTx(
  t: TxCtx,
  input: { op: unknown; reason: string; sourceRef?: string | null; title?: string; importExcerptId?: string },
): Promise<Suggestion> {
  const op = parseInput(suggestionOp, input.op);
  const [r] = await t.tx
    .insert(suggestions)
    .values({
      opJson: op,
      title: input.title ?? (await describeOp(t.tx, op)),
      reason: input.reason,
      sourceRef: input.sourceRef ?? null,
      importExcerptId: input.importExcerptId,
      createdBy: t.actor,
      createdAt: t.now,
    })
    .returning();
  const s = await out(t.tx, r!);
  t.events.push({ type: 'suggestion', op: 'created', suggestion: s });
  return s;
}

export async function findImportHome(x: Exec, title: string) {
  const [home] = await x.select({ id: nodes.id }).from(nodes).where(and(
    eq(nodes.kind, 'area'), isNull(nodes.deletedAt), sql`lower(${nodes.title}) = lower(${title}::text)`,
  )).orderBy(asc(nodes.createdAt), asc(nodes.id)).limit(1);
  return home;
}

async function finish(t: TxCtx, id: string, r: { activityId: string | null; focus: SuggestionResult['focus'] }): Promise<SuggestionResult> {
  const [u] = await t.tx
    .update(suggestions)
    .set({ state: 'approved', resolvedAt: t.now })
    .where(eq(suggestions.id, id))
    .returning();
  const s = await out(t.tx, u!);
  t.events.push({ type: 'suggestion', op: 'approved', suggestion: s });
  return { suggestion: s, activityId: r.activityId, focus: r.focus };
}

/**
 * The place already exists (an earlier approval made it for an item): keep it, give it the text if it has
 * none, and add the proposal's locations (a project's folder) it does not have yet.
 */
async function reusePlace(t: TxCtx, placeId: string, bodyMd: string | undefined, locations: { kind: 'folder' | 'file' | 'url'; value: string; label: string | null }[] = []) {
  const [row] = await t.tx.select({ bodyMd: nodes.bodyMd, locations: nodes.locations }).from(nodes).where(eq(nodes.id, placeId));
  const patch: { bodyMd?: string; locations?: typeof locations } = {};
  if (bodyMd?.trim() && !row?.bodyMd.trim()) patch.bodyMd = bodyMd;
  const have = row?.locations ?? [];
  const extra = locations.filter((l) => !have.some((h) => h.kind === l.kind && h.value.toLowerCase() === l.value.toLowerCase()));
  if (extra.length) patch.locations = [...have, ...extra];
  const activityId = Object.keys(patch).length ? (await updateNodeTx(t, placeId, patch)).activityId : null;
  return { activityId, focus: { placeId, itemId: null } };
}

export function suggestionService(ctx: Ctx) {
  return {
    list: (state?: string) => listSuggestions(ctx.db, state),

    /** Used by agents and the importer (P4+) and by the dev seed. Always lands as `pending`. */
    propose: (
      input: { op: unknown; reason: string; sourceRef?: string | null; title?: string },
      actor: string,
    ): Promise<Suggestion> => transact(ctx, actor, (t) => proposeSuggestionTx(t, input)),

    approve: (id: string, actor = 'you'): Promise<SuggestionResult> =>
      transact(ctx, actor, async (t) => {
        const row = await pending(t, id);
        let op = row.opJson as SuggestionOp;
        const home = op.op === 'create_node' ? op.node.home : undefined;
        if (op.op === 'create_node' && op.node.kind === 'place' && home?.kind === 'area') {
          // a new place (an imported project) with a home path: reuse area → district, and a place of the same name in it
          const parentId = await resolveHomePathTx(t, { title: home.title, district: home.district });
          const same = await findLevel(t.tx, 'place', parentId, op.node.title);
          if (same) return finish(t, id, await reusePlace(t, same.id, op.node.bodyMd, op.node.locations));
          op = { ...op, node: { ...op.node, home: undefined, parentId } };
        } else if (row.importExcerptId && op.op === 'create_node' && home?.kind === 'area' && !home.district && !home.place) {
          // Several proposals can seed the same area. The first approval creates it and the others reuse it.
          await t.tx.execute(sql`SELECT pg_advisory_xact_lock(7266007)`);
          const area = await findImportHome(t.tx, home.title);
          if (area) op = { ...op, node: { ...op.node, home: undefined, parentId: area.id } };
        }
        // (a home path with a district or place is resolved, with reuse, inside createNodeTx)
        const { activityId, ids } = await applyOpTx(t, op);
        return finish(t, id, { activityId, focus: await focusOf(t, op, ids) });
      }),

    /** LOCATIONS: the user edits the locations a pending create/update would set (a project's folder) before approving. */
    setLocations: (id: string, raw: unknown, actor = 'you'): Promise<Suggestion> =>
      transact(ctx, actor, async (t) => {
        const row = await pending(t, id);
        const locations = parseInput(locationList, raw);
        const op = row.opJson as SuggestionOp;
        let next: SuggestionOp;
        if (op.op === 'create_node') next = { ...op, node: { ...op.node, locations } };
        else if (op.op === 'update_node') next = { ...op, patch: { ...op.patch, locations } };
        else throw conflict('no_locations', 'Only suggestions that add or edit an item can carry locations');
        const [u] = await t.tx.update(suggestions).set({ opJson: next }).where(eq(suggestions.id, id)).returning();
        const s = await out(t.tx, u!);
        t.events.push({ type: 'suggestion', op: 'updated', suggestion: s });
        return s;
      }),

    /** An agent takes back its own pending suggestion (e.g. the Canvas job repairing a wrong home). Deletes it. */
    withdraw: (id: string, actor: string): Promise<{ ok: true }> =>
      transact(ctx, actor, async (t) => {
        const row = await pending(t, id);
        if (row.createdBy !== actor) throw forbidden('Only the agent that proposed it can withdraw a suggestion');
        const s = { ...(await out(t.tx, row)), state: 'dismissed' as const, resolvedAt: t.now.toISOString() };
        await t.tx.delete(suggestions).where(eq(suggestions.id, id));
        t.events.push({ type: 'suggestion', op: 'dismissed', suggestion: s });
        return { ok: true as const };
      }),

    dismiss: (id: string, actor = 'you'): Promise<SuggestionResult> =>
      transact(ctx, actor, async (t) => {
        const row = await pending(t, id);
        const [u] = await t.tx
          .update(suggestions)
          .set({ state: 'dismissed', resolvedAt: t.now })
          .where(eq(suggestions.id, id))
          .returning();
        const s = await out(t.tx, u!);
        await recordActivity(t, { action: 'dismiss', summary: `dismissed the suggestion: ${row.title}`, undo: null });
        t.events.push({ type: 'suggestion', op: 'dismissed', suggestion: s });
        return { suggestion: s, activityId: null };
      }),
  };
}
