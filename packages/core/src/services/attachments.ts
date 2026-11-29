// Attachments: files hung on a node. This service owns the rows (metadata, chunks of extracted text,
// statuses, soft delete + Undo); the bytes live on the data volume and are written and read by the
// server (apps/server/src/files). Extraction fills `attachment_chunks`; the runner's describe job adds a
// description (and any visible text) for images, videos and PDFs without a text layer.
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { attachmentChunks, attachments, nodes } from '../db/schema';
import {
  ATTACHMENT_STORAGE_WARN_BYTES,
  type Attachment,
  type AttachmentKind,
  type AttachmentStatus,
  type StorageInfo,
  type UploadResult,
} from '../api/contract';
import { KIND_NOUN, conflict, idList, notFound, quote, transact, type Ctx, type Exec, type TxCtx } from './core';
import { chunkText, type TextChunk } from './chunk';
import { crumbsFor, whereText } from './tree';
import { recordActivity } from './writes';

type Row = typeof attachments.$inferSelect;

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const EXT_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  docx: DOCX_MIME,
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  m4v: 'video/x-m4v',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
};

/** The mime to store: the client's, unless it is missing or generic, then a guess from the file name. */
export function mimeFor(filename: string, given: string | undefined | null): string {
  const g = (given ?? '').split(';')[0]!.trim().toLowerCase();
  if (g && g !== 'application/octet-stream') return g;
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  return (ext && EXT_MIME[ext]) || 'application/octet-stream';
}

export function kindOf(mime: string, filename = ''): AttachmentKind {
  const m = mime.toLowerCase();
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  if (m === 'application/pdf') return 'pdf';
  if (m === DOCX_MIME || /\.docx$/i.test(filename)) return 'document';
  if (m.startsWith('text/') || m === 'application/json' || /\.(txt|md|markdown|csv|json)$/i.test(filename)) return 'text';
  return 'other';
}

export function attachmentOut(r: Row): Attachment {
  return {
    id: r.id,
    nodeId: r.nodeId,
    filename: r.filename,
    mime: r.mime,
    size: r.size,
    sha256: r.sha256,
    kind: kindOf(r.mime, r.filename),
    textStatus: r.textStatus as AttachmentStatus,
    describeStatus: r.describeStatus as AttachmentStatus,
    pageCount: r.pageCount,
    description: r.description,
    url: `/api/attachments/${r.id}/file`,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    deletedAt: r.deletedAt ? r.deletedAt.toISOString() : null,
  };
}

/** What a new file starts as: which background pass (if any) it is waiting for. */
export function initialStatuses(kind: AttachmentKind): { text: AttachmentStatus; describe: AttachmentStatus } {
  if (kind === 'pdf' || kind === 'document' || kind === 'text') return { text: 'pending', describe: 'none' };
  if (kind === 'image' || kind === 'video') return { text: 'none', describe: 'pending' };
  return { text: 'none', describe: 'none' };
}

export interface AddAttachment {
  /** Chosen by the caller (the file is already stored at `storagePath` for this id). */
  id: string;
  nodeId: string;
  filename: string;
  mime: string;
  size: number;
  sha256: string;
  storagePath: string;
}

async function getRow(x: Exec, id: string): Promise<Row> {
  const [r] = await x.select().from(attachments).where(eq(attachments.id, id));
  if (!r) throw notFound('Attachment not found');
  return r;
}

export async function listAttachments(x: Exec, nodeId: string, deleted = false): Promise<Attachment[]> {
  const rows = await x
    .select()
    .from(attachments)
    .where(and(eq(attachments.nodeId, nodeId), deleted ? sql`${attachments.deletedAt} IS NOT NULL` : isNull(attachments.deletedAt)))
    .orderBy(desc(attachments.createdAt), desc(attachments.id));
  return rows.map(attachmentOut);
}

/** Live attachment count per node (only nodes with at least one). */
export async function attachmentCounts(x: Exec, nodeIds: string[]): Promise<Record<string, number>> {
  if (!nodeIds.length) return {};
  const rows = await x.execute<{ node_id: string; n: number }>(
    sql`SELECT node_id, count(*)::int AS n FROM attachments WHERE deleted_at IS NULL AND node_id IN ${idList(nodeIds)} GROUP BY node_id`,
  );
  return Object.fromEntries(rows.map((r) => [r.node_id, Number(r.n)]));
}

export async function storageInfo(x: Exec): Promise<StorageInfo> {
  const [r] = await x.execute<{ bytes: string | null; files: number }>(
    sql`SELECT coalesce(sum(size), 0)::bigint AS bytes, count(*)::int AS files FROM attachments`,
  );
  const bytes = Number(r?.bytes ?? 0);
  return { bytes, files: Number(r?.files ?? 0), warnBytes: ATTACHMENT_STORAGE_WARN_BYTES, warn: bytes > ATTACHMENT_STORAGE_WARN_BYTES };
}

/** Removes stored files (relative storage paths) under the data dir. Missing files are fine. */
export async function removeFiles(dataDir: string | undefined, paths: string[]): Promise<void> {
  if (!dataDir) return;
  const root = resolve(dataDir);
  await Promise.all(
    paths.map(async (p) => {
      const f = resolve(join(root, p));
      if (!f.startsWith(root)) return;
      await unlink(f).catch(() => {});
    }),
  );
}

export interface ChunkRow {
  ordinal: number;
  page: number | null;
  source: 'text' | 'describe';
  text: string;
}

async function replaceChunks(tx: Exec, attachmentId: string, source: 'text' | 'describe', chunks: TextChunk[]): Promise<void> {
  await tx.delete(attachmentChunks).where(and(eq(attachmentChunks.attachmentId, attachmentId), eq(attachmentChunks.source, source)));
  if (!chunks.length) return;
  const [m] = await tx
    .select({ max: sql<number>`coalesce(max(${attachmentChunks.ordinal}), -1)` })
    .from(attachmentChunks)
    .where(eq(attachmentChunks.attachmentId, attachmentId));
  const start = Number(m?.max ?? -1) + 1;
  for (let i = 0; i < chunks.length; i += 200) {
    await tx.insert(attachmentChunks).values(
      chunks.slice(i, i + 200).map((c, j) => ({ attachmentId, ordinal: start + i + j, page: c.page, source, text: c.text })),
    );
  }
}

/** Cap on the words of an agent's description (the brief says 80; a little slack, then cut). */
export const DESCRIPTION_MAX_CHARS = 700;

export function attachmentService(ctx: Ctx) {
  const emit = (t: TxCtx, op: 'created' | 'updated' | 'deleted' | 'restored' | 'purged', r: Row) =>
    t.events.push({ type: 'attachment', op, attachment: attachmentOut(r) });

  const liveNode = async (tx: Exec, id: string) => {
    const [n] = await tx.select().from(nodes).where(eq(nodes.id, id));
    if (!n) throw notFound('Item not found');
    if (n.deletedAt) throw conflict('deleted', 'That item is deleted. Restore it first.');
    return n;
  };

  const whereOf = async (tx: Exec, nodeId: string) => whereText((await crumbsFor(tx, [nodeId])).get(nodeId) ?? []);

  return {
    list: (nodeId: string, deleted = false) => listAttachments(ctx.db, nodeId, deleted),
    counts: (ids: string[]) => attachmentCounts(ctx.db, ids),
    storage: () => storageInfo(ctx.db),

    async get(id: string): Promise<Attachment> {
      return attachmentOut(await getRow(ctx.db, id));
    },
    /** For the file route: the stored row (path included). */
    async getStored(id: string): Promise<Row> {
      return getRow(ctx.db, id);
    },

    /** Records an uploaded file (already on disk). A file the node already has (same sha256) is returned instead. */
    add: (a: AddAttachment, actor = 'you'): Promise<UploadResult> =>
      transact(ctx, actor, async (t) => {
        const node = await liveNode(t.tx, a.nodeId);
        const [dupe] = await t.tx
          .select()
          .from(attachments)
          .where(and(eq(attachments.nodeId, a.nodeId), eq(attachments.sha256, a.sha256), isNull(attachments.deletedAt)));
        if (dupe) return { attachment: attachmentOut(dupe), created: false, activityId: null };
        const kind = kindOf(a.mime, a.filename);
        const st = initialStatuses(kind);
        const [row] = await t.tx
          .insert(attachments)
          .values({
            id: a.id,
            nodeId: a.nodeId,
            filename: a.filename,
            mime: a.mime,
            size: a.size,
            sha256: a.sha256,
            storagePath: a.storagePath,
            textStatus: st.text,
            describeStatus: st.describe,
            createdBy: t.actor,
            createdAt: t.now,
            updatedAt: t.now,
          })
          .returning();
        const act = await recordActivity(t, {
          action: 'attach',
          target: node,
          summary: `attached ${quote(a.filename)} to ${KIND_NOUN[node.kind] ?? 'item'} ${quote(node.title)}`,
          where: await whereOf(t.tx, node.id),
          undo: [{ t: 'attachment_state', id: a.id, deleted: true }],
        });
        emit(t, 'created', row!);
        return { attachment: attachmentOut(row!), created: true, activityId: act.id };
      }),

    delete: (id: string, actor = 'you') =>
      transact(ctx, actor, async (t) => {
        const cur = await getRow(t.tx, id);
        if (cur.deletedAt) return { attachment: attachmentOut(cur), activityId: null };
        const node = await liveNode(t.tx, cur.nodeId).catch(() => null);
        const [row] = await t.tx.update(attachments).set({ deletedAt: t.now, updatedAt: t.now }).where(eq(attachments.id, id)).returning();
        const act = await recordActivity(t, {
          action: 'detach',
          target: node,
          summary: `removed attachment ${quote(cur.filename)}`,
          where: await whereOf(t.tx, cur.nodeId),
          undo: [{ t: 'attachment_state', id, deleted: false }],
        });
        emit(t, 'deleted', row!);
        return { attachment: attachmentOut(row!), activityId: act.id };
      }),

    restore: (id: string, actor = 'you') =>
      transact(ctx, actor, async (t) => {
        const cur = await getRow(t.tx, id);
        if (!cur.deletedAt) return { attachment: attachmentOut(cur), activityId: null };
        const node = await liveNode(t.tx, cur.nodeId);
        const [row] = await t.tx.update(attachments).set({ deletedAt: null, updatedAt: t.now }).where(eq(attachments.id, id)).returning();
        const act = await recordActivity(t, {
          action: 'reattach',
          target: node,
          summary: `restored attachment ${quote(cur.filename)}`,
          where: await whereOf(t.tx, cur.nodeId),
          undo: [{ t: 'attachment_state', id, deleted: true }],
        });
        emit(t, 'restored', row!);
        return { attachment: attachmentOut(row!), activityId: act.id };
      }),

    /** Permanent. Only for attachments in the trash. Removes the file after the row is gone. */
    async purge(id: string, actor = 'you'): Promise<void> {
      const path = await transact(ctx, actor, async (t) => {
        const cur = await getRow(t.tx, id);
        if (!cur.deletedAt) throw conflict('not_deleted', 'Delete it first; only trashed attachments can be purged');
        await t.tx.delete(attachments).where(eq(attachments.id, id));
        const node = await t.tx.select().from(nodes).where(eq(nodes.id, cur.nodeId));
        await recordActivity(t, {
          action: 'purge',
          target: node[0] ?? null,
          summary: `permanently deleted attachment ${quote(cur.filename)}`,
          where: await whereOf(t.tx, cur.nodeId),
          undo: null,
        });
        emit(t, 'purged', cur);
        return cur.storagePath;
      });
      await removeFiles(ctx.dataDir, [path]);
    },

    /** Pending text extractions, oldest first (also used to resume after a restart). */
    async pendingText(limit = 20): Promise<Row[]> {
      return ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.textStatus, 'pending'), isNull(attachments.deletedAt)))
        .orderBy(asc(attachments.createdAt))
        .limit(limit);
    },

    /** Extraction finished: store the chunks. No text found (a scanned PDF) -> `none`, and a PDF is queued for describing. */
    saveText: (id: string, r: { chunks: TextChunk[]; pageCount?: number | null }) =>
      transact(ctx, 'server', async (t) => {
        const cur = await getRow(t.tx, id);
        await replaceChunks(t.tx, id, 'text', r.chunks);
        const found = r.chunks.length > 0;
        const kind = kindOf(cur.mime, cur.filename);
        const [row] = await t.tx
          .update(attachments)
          .set({
            textStatus: found ? 'done' : 'none',
            describeStatus: !found && kind === 'pdf' && cur.describeStatus === 'none' ? 'pending' : cur.describeStatus,
            pageCount: r.pageCount ?? cur.pageCount,
            updatedAt: t.now,
          })
          .where(eq(attachments.id, id))
          .returning();
        emit(t, 'updated', row!);
        return attachmentOut(row!);
      }),

    setTextFailed: (id: string) =>
      transact(ctx, 'server', async (t) => {
        const [row] = await t.tx
          .update(attachments)
          .set({ textStatus: 'failed', updatedAt: t.now })
          .where(eq(attachments.id, id))
          .returning();
        if (row) emit(t, 'updated', row);
      }),

    /** The describe job's queue: images, videos and text-less PDFs waiting for a description. */
    async describeQueue(limit = 20): Promise<(Attachment & { storagePath: string })[]> {
      const rows = await ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.describeStatus, 'pending'), isNull(attachments.deletedAt)))
        .orderBy(asc(attachments.createdAt))
        .limit(limit);
      return rows.map((r) => ({ ...attachmentOut(r), storagePath: r.storagePath }));
    },

    /** The describe job's result: a short description plus any visible text (page-tagged for scanned PDFs). */
    submitDescription: (id: string, r: { description: string; pages?: { page: number | null; text: string }[]; text?: string }, actor = 'runner') =>
      transact(ctx, actor, async (t) => {
        const cur = await getRow(t.tx, id);
        if (cur.deletedAt) throw conflict('deleted', 'That attachment is deleted');
        const description = r.description.replace(/\s+/g, ' ').trim().slice(0, DESCRIPTION_MAX_CHARS);
        const chunks: TextChunk[] = [{ page: null, text: description }];
        for (const p of r.pages ?? []) chunks.push(...chunkText(p.text, p.page));
        if (r.text) chunks.push(...chunkText(r.text, null));
        await replaceChunks(t.tx, id, 'describe', chunks.filter((c) => c.text));
        const [row] = await t.tx
          .update(attachments)
          .set({ describeStatus: 'done', description, updatedAt: t.now })
          .where(eq(attachments.id, id))
          .returning();
        emit(t, 'updated', row!);
        return attachmentOut(row!);
      }),

    failDescription: (id: string, actor = 'runner') =>
      transact(ctx, actor, async (t) => {
        const [row] = await t.tx
          .update(attachments)
          .set({ describeStatus: 'failed', updatedAt: t.now })
          .where(eq(attachments.id, id))
          .returning();
        if (!row) throw notFound('Attachment not found');
        emit(t, 'updated', row);
        return attachmentOut(row);
      }),

    /** Back to the queue (the runner hit a usage limit mid-run, or the user wants another try). */
    requeueDescription: (id: string, actor = 'runner') =>
      transact(ctx, actor, async (t) => {
        const [row] = await t.tx
          .update(attachments)
          .set({ describeStatus: 'pending', updatedAt: t.now })
          .where(and(eq(attachments.id, id), isNull(attachments.deletedAt)))
          .returning();
        if (!row) throw notFound('Attachment not found');
        emit(t, 'updated', row);
        return attachmentOut(row);
      }),

    /**
     * Extracted text in order, for agents: chunks of `page` range (inclusive) from ordinal `cursor`, stopping
     * before `maxChars` is exceeded. `next` is the ordinal to continue from, or null at the end.
     */
    async read(
      id: string,
      o: { fromPage?: number; toPage?: number; cursor?: number; maxChars?: number } = {},
    ): Promise<{ attachment: Attachment; chunks: { ordinal: number; page: number | null; source: string; text: string }[]; next: number | null; totalChunks: number }> {
      const att = attachmentOut(await getRow(ctx.db, id));
      const maxChars = o.maxChars ?? 16_000;
      const conds = [eq(attachmentChunks.attachmentId, id)];
      if (o.cursor !== undefined) conds.push(sql`${attachmentChunks.ordinal} >= ${o.cursor}`);
      if (o.fromPage !== undefined) conds.push(sql`${attachmentChunks.page} >= ${o.fromPage}`);
      if (o.toPage !== undefined) conds.push(sql`${attachmentChunks.page} <= ${o.toPage}`);
      const rows = await ctx.db
        .select()
        .from(attachmentChunks)
        .where(and(...conds))
        .orderBy(asc(attachmentChunks.ordinal));
      const [tot] = await ctx.db
        .select({ n: sql<number>`count(*)::int` })
        .from(attachmentChunks)
        .where(eq(attachmentChunks.attachmentId, id));
      const out: { ordinal: number; page: number | null; source: string; text: string }[] = [];
      let used = 0;
      let next: number | null = null;
      for (const r of rows) {
        if (out.length && used + r.text.length > maxChars) {
          next = r.ordinal;
          break;
        }
        // a single chunk is at most ~2k chars, so the first one always fits
        out.push({ ordinal: r.ordinal, page: r.page, source: r.source, text: r.text });
        used += r.text.length;
      }
      return { attachment: att, chunks: out, next, totalChunks: Number(tot?.n ?? 0) };
    },
  };
}

/** Files of the attachments under these (about to be purged) nodes, as relative storage paths; rows are removed. */
export async function purgeAttachmentsOf(tx: Exec, nodeIds: string[]): Promise<string[]> {
  if (!nodeIds.length) return [];
  const rows = await tx.select({ id: attachments.id, path: attachments.storagePath }).from(attachments).where(inArray(attachments.nodeId, nodeIds));
  if (rows.length)
    await tx.delete(attachments).where(
      inArray(
        attachments.id,
        rows.map((r) => r.id),
      ),
    );
  return rows.map((r) => r.path);
}
