// The review queue. Agents (and the importer) discover things and `propose` them; the user approves or
// dismisses. Approving runs the stored operation through the same services, in one transaction.
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { nodes, suggestions } from '../db/schema';
import { suggestionOp, type Suggestion, type SuggestionList, type SuggestionResult } from '../api/contract';
import { KIND_LABEL, conflict, isPlaceKind, notFound, parseInput, quote, transact, type Ctx, type Exec, type TxCtx } from './core';
import { createNodeTx } from './nodes';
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

async function describeOp(x: Exec, op: SuggestionOp): Promise<string> {
  const refs = await refsFor(x, touchedIds(op));
  const t = (id: string) => quote(refs[id]?.title ?? 'an item');
  switch (op.op) {
    case 'create_node':
      return `Add ${KIND_LABEL[op.node.kind] ?? 'an item'} ${quote(op.node.title)}${op.node.home
        ? ` to ${quote(op.node.home.district ?? op.node.home.title)}` : op.node.parentId ? ` to ${t(op.node.parentId)}` : ''}`;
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

/** The district of that name in the area (live, by normalized title), oldest first. */
async function findDistrict(x: Exec, areaId: string, title: string) {
  const [d] = await x.select({ id: nodes.id }).from(nodes).where(and(
    eq(nodes.kind, 'district'), eq(nodes.parentId, areaId), isNull(nodes.deletedAt), sql`lower(btrim(${nodes.title})) = lower(btrim(${title}::text))`,
  )).orderBy(asc(nodes.createdAt), asc(nodes.id)).limit(1);
  return d;
}

/** Area → district homes (Canvas on a blank island): reuse what exists, make what is missing, under one lock. */
async function resolveDistrictHome(t: TxCtx, home: { title: string; district: string }): Promise<string> {
  await t.tx.execute(sql`SELECT pg_advisory_xact_lock(7266007)`);
  let areaId = (await findImportHome(t.tx, home.title))?.id;
  areaId ??= (await createNodeTx(t, { kind: 'area', title: home.title })).node.id;
  const d = await findDistrict(t.tx, areaId, home.district);
  return d?.id ?? (await createNodeTx(t, { kind: 'district', title: home.district, parentId: areaId })).node.id;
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
        if (op.op === 'create_node' && op.node.home?.kind === 'area' && op.node.home.district) {
          op = { ...op, node: { ...op.node, home: undefined, parentId: await resolveDistrictHome(t, { title: op.node.home.title, district: op.node.home.district }) } };
        } else if (row.importExcerptId && op.op === 'create_node' && op.node.home?.kind === 'area') {
          // Several proposals can seed the same area. The first approval creates it and the others reuse it.
          await t.tx.execute(sql`SELECT pg_advisory_xact_lock(7266007)`);
          const home = await findImportHome(t.tx, op.node.home.title);
          if (home) op = { ...op, node: { ...op.node, home: undefined, parentId: home.id } };
        }
        const { activityId, ids } = await applyOpTx(t, op);
        const focus = await focusOf(t, op, ids);
        const [u] = await t.tx
          .update(suggestions)
          .set({ state: 'approved', resolvedAt: t.now })
          .where(eq(suggestions.id, id))
          .returning();
        const s = await out(t.tx, u!);
        t.events.push({ type: 'suggestion', op: 'approved', suggestion: s });
        return { suggestion: s, activityId, focus };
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
