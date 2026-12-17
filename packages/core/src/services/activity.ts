// Activity log reads and undo. Undo replays the recipe an action stored: full "before" rows for the
// things it changed. It refuses (409) if any of those rows changed since, so it can never clobber
// newer edits. Only the last 20 undoable actions can be undone.
import { desc, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import { activityLog, attachments, landmarks, links, nodes, places, sources } from '../db/schema';
import { attachmentOut } from './attachments';
import type { Activity, UndoResult } from '../api/contract';
import {
  LINK_DATES,
  NODE_DATES,
  conflict,
  fromJson,
  nodeOut,
  notFound,
  transact,
  type Ctx,
  type Exec,
  type LinkRow,
  type NodeRow,
} from './core';
import { normalizeReminders, wasAllDay } from '../due';
import { skipPassedTx } from './reminders';
import { undoRulesStateTx } from './rules';
import { crumbsFor, subtree, whereText } from './tree';
import { activityOut, emitLink, emitNode, recordActivity, revise, type ActivityRow, type UndoRecipe } from './writes';

export const UNDO_WINDOW = 20;

async function undoableIds(x: Exec): Promise<Set<string>> {
  const rows = await x
    .select({ id: activityLog.id })
    .from(activityLog)
    .where(isNotNull(activityLog.undoJson))
    .orderBy(desc(activityLog.seq))
    .limit(UNDO_WINDOW);
  return new Set(rows.map((r) => r.id));
}

export async function listActivity(x: Exec, q: { since?: string; limit?: number } = {}): Promise<Activity[]> {
  const win = await undoableIds(x);
  const rows = await x
    .select()
    .from(activityLog)
    .where(q.since ? gt(activityLog.at, new Date(q.since)) : undefined)
    .orderBy(desc(activityLog.seq))
    .limit(q.limit ?? 50);
  return rows.map((r) => activityOut(r, win.has(r.id) && !r.undoneAt && r.undoJson !== null));
}

export async function getActivity(x: Exec, id: string): Promise<Activity> {
  const [r] = await x.select().from(activityLog).where(eq(activityLog.id, id));
  if (!r) throw notFound('Action not found');
  const win = await undoableIds(x);
  return activityOut(r, win.has(r.id) && !r.undoneAt && r.undoJson !== null);
}

export function activityService(ctx: Ctx) {
  return {
    list: (q: { since?: string; limit?: number } = {}) => listActivity(ctx.db, q),
    get: (id: string) => getActivity(ctx.db, id),
    undo: (id: string, actor = 'you'): Promise<UndoResult> =>
      transact(ctx, actor, async (t) => {
        const [orig] = await t.tx.select().from(activityLog).where(eq(activityLog.id, id)).for('update');
        if (!orig) throw notFound('Action not found');
        if (orig.undoneAt) throw conflict('already_undone', 'That was already undone');
        if (!orig.undoJson) throw conflict('not_undoable', 'That cannot be undone');
        if (!(await undoableIds(t.tx)).has(id)) throw conflict('too_old', 'Only the last 20 actions can be undone');
        const recipe = orig.undoJson as UndoRecipe;
        const stamp = new Date(recipe.stamp).toISOString();
        const touched = new Map<string, NodeRow>(); // node id -> row before undo
        const affected = new Set<string>();
        const bump = (iso: string | null | undefined, what: string) => {
          if (iso !== stamp) throw conflict('undo_conflict', `${what} changed since, so this cannot be undone safely`);
        };

        for (const step of [...recipe.steps].reverse()) {
          if (step.t === 'node_state') {
            const [cur] = await t.tx.select().from(nodes).where(eq(nodes.id, step.row.id));
            if (!cur) continue;
            bump(cur.updatedAt.toISOString(), `“${cur.title}”`);
            touched.set(cur.id, cur);
            const row = fromJson<NodeRow>(step.row as unknown as Record<string, unknown>, NODE_DATES);
            // REMINDERS: a step saved before them has no All-day flag or reminders
            row.dueAllDay ??= wasAllDay(row.dueAt);
            row.reminders ??= row.dueAt ? normalizeReminders(cur.reminders, row.dueAllDay) : [];
            await t.tx.update(nodes).set({ ...row, updatedAt: t.now }).where(eq(nodes.id, row.id));
            await skipPassedTx(t, row); // REMINDERS: undoing a delete or a due change must not fire a time that passed
            affected.add(row.id);
          } else if (step.t === 'soft_delete_node') {
            const [cur] = await t.tx.select().from(nodes).where(eq(nodes.id, step.id));
            if (!cur || cur.deletedAt) continue;
            bump(cur.updatedAt.toISOString(), `“${cur.title}”`);
            for (const s of await subtree(t.tx, cur.id, { liveOnly: true })) {
              const [c] = await t.tx.select().from(nodes).where(eq(nodes.id, s.id));
              if (c) touched.set(c.id, c);
              affected.add(s.id);
              await t.tx.update(nodes).set({ deletedAt: t.now, updatedAt: t.now }).where(eq(nodes.id, s.id));
            }
          } else if (step.t === 'place_state') {
            await t.tx.update(places).set(step.row).where(eq(places.nodeId, step.row.nodeId));
            const [n] = await t.tx.select().from(nodes).where(eq(nodes.id, step.row.nodeId));
            if (n) t.events.push({ type: 'place', place: step.row, node: nodeOut(n) });
          } else if (step.t === 'link_state') {
            const [cur] = await t.tx.select().from(links).where(eq(links.id, step.row.id));
            if (!cur) continue;
            bump(cur.updatedAt.toISOString(), 'A link');
            const row = fromJson<LinkRow>(step.row as unknown as Record<string, unknown>, LINK_DATES);
            await t.tx.update(links).set({ ...row, updatedAt: t.now }).where(eq(links.id, row.id));
            const [after] = await t.tx.select().from(links).where(eq(links.id, row.id));
            emitLink(t, after!.deletedAt ? 'deleted' : cur.deletedAt ? 'restored' : 'created', after!);
          } else if (step.t === 'soft_delete_link') {
            const [cur] = await t.tx.select().from(links).where(eq(links.id, step.id));
            if (!cur || cur.deletedAt) continue;
            bump(cur.updatedAt.toISOString(), 'A link');
            const [after] = await t.tx
              .update(links)
              .set({ deletedAt: t.now, updatedAt: t.now })
              .where(eq(links.id, step.id))
              .returning();
            emitLink(t, 'deleted', after!);
          } else if (step.t === 'landmark_owner') {
            await t.tx.update(landmarks).set({ ownerId: step.ownerId }).where(eq(landmarks.id, step.id));
          } else if (step.t === 'landmark_state') {
            await t.tx.update(landmarks).set({ x: step.x, z: step.z, lat: step.lat, lon: step.lon }).where(eq(landmarks.id, step.id));
          } else if (step.t === 'source_owner') {
            await t.tx.update(sources).set({ nodeId: step.nodeId }).where(eq(sources.id, step.id));
          } else if (step.t === 'attachment_state') {
            const [cur] = await t.tx.select().from(attachments).where(eq(attachments.id, step.id));
            if (!cur) throw conflict('undo_conflict', 'That attachment no longer exists, so this cannot be undone');
            if (!!cur.deletedAt === step.deleted) continue;
            const [after] = await t.tx
              .update(attachments)
              .set({ deletedAt: step.deleted ? t.now : null, updatedAt: t.now })
              .where(eq(attachments.id, step.id))
              .returning();
            t.events.push({ type: 'attachment', op: step.deleted ? 'deleted' : 'restored', attachment: attachmentOut(after!) });
          } else if (step.t === 'rules_state') {
            await undoRulesStateTx(t, step);
          } else if (step.t === 'attachment_owner') {
            const [after] = await t.tx.update(attachments).set({ nodeId: step.nodeId, updatedAt: t.now }).where(eq(attachments.id, step.id)).returning();
            if (after) t.events.push({ type: 'attachment', op: 'updated', attachment: attachmentOut(after) });
          }
        }

        // revisions + events for every node the undo changed
        const ids = [...touched.keys()];
        const afterRows = ids.length ? await t.tx.select().from(nodes).where(inArray(nodes.id, ids)) : [];
        for (const after of afterRows) {
          const before = touched.get(after.id)!;
          await revise(t, after, 'undo');
          const op = before.deletedAt && !after.deletedAt ? 'restored' : !before.deletedAt && after.deletedAt ? 'deleted' : before.parentId !== after.parentId ? 'moved' : 'updated';
          await emitNode(t, op, after, ids);
        }

        await t.tx.update(activityLog).set({ undoneAt: t.now }).where(eq(activityLog.id, id));
        const target = orig.targetId ? afterRows.find((r) => r.id === orig.targetId) ?? null : null;
        const crumbs = orig.targetId ? ((await crumbsFor(t.tx, [orig.targetId])).get(orig.targetId) ?? []) : [];
        const rec = await recordActivity(t, {
          action: 'undo',
          target: target ?? (orig.targetId ? { id: orig.targetId, kind: (orig.targetKind ?? 'note') as never, title: orig.targetTitle ?? '' } : null),
          summary: `undid: ${orig.summary}`,
          where: whereText(crumbs) ?? orig.whereText,
          undo: null,
        });
        const origOut = activityOut({ ...(orig as ActivityRow), undoneAt: t.now }, false);
        t.events.push({ type: 'activity', activity: origOut });
        return { undone: origOut, activity: rec, affected: [...affected] };
      }),
  };
}

