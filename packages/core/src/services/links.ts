import { randomUUID } from 'node:crypto';
import { and, eq, isNull, or } from 'drizzle-orm';
import { links, nodes } from '../db/schema';
import { createLinkInput, type LinkResult } from '../api/contract';
import { badRequest, linkOut, notFound, parseInput, quote, toJson, transact, type Ctx, type Exec, type TxCtx, conflict } from './core';
import { crumbsFor, whereText } from './tree';
import { emitLink, recordActivity } from './writes';

async function liveNode(x: Exec, id: string) {
  const [r] = await x.select().from(nodes).where(eq(nodes.id, id));
  if (!r) throw notFound('Item not found');
  if (r.deletedAt) throw conflict('deleted', 'That item is deleted');
  return r;
}

export async function createLinkTx(t: TxCtx, raw: unknown): Promise<LinkResult> {
  const input = parseInput(createLinkInput, raw);
  if (input.src === input.dst) throw badRequest('invalid_link', 'An item cannot link to itself');
  const [a, b] = [await liveNode(t.tx, input.src), await liveNode(t.tx, input.dst)];
  // an identical live link (either direction for `related`) is returned as is
  const dir = and(eq(links.src, input.src), eq(links.dst, input.dst));
  const rev = and(eq(links.src, input.dst), eq(links.dst, input.src));
  const [existing] = await t.tx
    .select()
    .from(links)
    .where(and(isNull(links.deletedAt), eq(links.kind, input.kind), input.kind === 'related' ? or(dir, rev) : dir));
  if (existing) return { link: linkOut(existing), created: false, activityId: null };
  if (input.id) {
    const [taken] = await t.tx.select({ id: links.id }).from(links).where(eq(links.id, input.id));
    if (taken) throw conflict('exists', 'A link with that id already exists');
  }
  const [row] = await t.tx
    .insert(links)
    .values({
      id: input.id ?? randomUUID(),
      src: input.src,
      dst: input.dst,
      kind: input.kind,
      reason: input.reason ?? null,
      state: 'approved',
      createdBy: t.actor,
      createdAt: t.now,
      updatedAt: t.now,
    })
    .returning();
  const crumbs = (await crumbsFor(t.tx, [a.id])).get(a.id) ?? [];
  const act = await recordActivity(t, {
    action: 'link',
    target: a,
    summary: `linked ${quote(a.title)} and ${quote(b.title)}`,
    where: whereText(crumbs),
    undo: [{ t: 'soft_delete_link', id: row!.id }],
  });
  emitLink(t, 'created', row!);
  return { link: linkOut(row!), created: true, activityId: act.id };
}

export async function deleteLinkTx(t: TxCtx, id: string): Promise<{ link: ReturnType<typeof linkOut>; activityId: string | null }> {
  const [row] = await t.tx.select().from(links).where(eq(links.id, id));
  if (!row) throw notFound('Link not found');
  if (row.deletedAt) return { link: linkOut(row), activityId: null };
  const [after] = await t.tx
    .update(links)
    .set({ deletedAt: t.now, updatedAt: t.now })
    .where(eq(links.id, id))
    .returning();
  const [a] = await t.tx.select().from(nodes).where(eq(nodes.id, row.src));
  const [b] = await t.tx.select().from(nodes).where(eq(nodes.id, row.dst));
  const crumbs = a ? ((await crumbsFor(t.tx, [a.id])).get(a.id) ?? []) : [];
  const act = await recordActivity(t, {
    action: 'unlink',
    target: a ?? null,
    summary: `removed the link between ${quote(a?.title ?? 'an item')} and ${quote(b?.title ?? 'an item')}`,
    where: whereText(crumbs),
    undo: [{ t: 'link_state', row: toJson(row) }],
  });
  emitLink(t, 'deleted', after!);
  return { link: linkOut(after!), activityId: act.id };
}

export function linkService(ctx: Ctx) {
  return {
    create: (input: unknown, actor = 'you') => transact(ctx, actor, (t) => createLinkTx(t, input)),
    delete: (id: string, actor = 'you') => transact(ctx, actor, (t) => deleteLinkTx(t, id)),
  };
}
