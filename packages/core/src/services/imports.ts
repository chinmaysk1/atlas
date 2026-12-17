import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { type ImportCandidate, type ImportClaimResult, type ImportExcerpt, type ImportSession, type ImportSessionFolder, type ImportStatus } from '../api/contract';
import { folderName, looseName, planImportHomes, projectFolder, toolProjectName, type PlannedImport } from '../api/importHomes';
import { normalizeLocalPath } from '../api/locations';
import { importExcerpts, importSessions, nodes, sources, suggestions } from '../db/schema';
import { conflict, transact, type Ctx, type Exec, type TxCtx } from './core';
import { proposeFilteredTx } from './suggestions';
import type { TokenPrincipal } from './tokens';

const LEASE_MS = 45 * 60_000;
const DEDUPE_LOCK = 7_266_006;
const CLEAR_LEASE = { claimId: null, claimedBy: null, claimUntil: null };
const TARGET_KINDS = ['area', 'district', 'place', 'project'];
const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const normalizedSql = (value: SQL) => sql`lower(btrim(regexp_replace(normalize(${value}, NFKC), '[[:space:]]+', ' ', 'g')))`;

/** Is this planned suggestion already in Atlas (a live node, or an earlier suggestion in any state)? */
async function duplicate(x: Exec, plan: PlannedImport, excerpt: ImportExcerpt) {
  const { candidate: { title }, kind, parentId, home } = plan;
  const sourceRef = `${excerpt.tool}:${excerpt.sessionId}`;
  const isPlace = kind === 'place';
  const sameTitle = (value: SQL) => sql`${normalizedSql(value)} = ${normalizedSql(sql`${title}::text`)}`;
  const [existing] = await x.select({ id: nodes.id }).from(nodes).where(and(
    isPlace ? inArray(nodes.kind, ['project', 'place']) : eq(nodes.kind, kind),
    isNull(nodes.deletedAt),
    sameTitle(sql`${nodes.title}`),
    isPlace ? undefined : or(
      parentId ? eq(nodes.parentId, parentId) : undefined,
      sql`EXISTS (SELECT 1 FROM ${sources} WHERE ${sources.nodeId} = ${nodes.id}
        AND ${sources.tool} = ${excerpt.tool} AND ${sources.sessionId} = ${excerpt.sessionId})`,
    ),
  )).limit(1);
  if (existing) return true;
  const node = (path: string) => sql.raw(`(${suggestions.opJson.name}->'node'${path})`);
  const proposedKind = node(`->>'kind'`);
  const level = (path: string, value: string | undefined) =>
    sql`${normalizedSql(sql`coalesce(${node(`->'home'->>'${path}'`)}, '')`)} = ${normalizedSql(sql`${value ?? ''}::text`)}`;
  const [previous] = await x.select({ id: suggestions.id }).from(suggestions).where(and(
    sql`${suggestions.opJson}->>'op' = 'create_node'`,
    isPlace ? inArray(proposedKind, ['project', 'place']) : sql`${proposedKind} = ${kind}`,
    sameTitle(node(`->>'title'`)),
    isPlace ? undefined : or(
      parentId ? sql`${node(`->>'parentId'`)} = ${parentId}` : undefined,
      home ? and(sql`${node(`->'home'->>'kind'`)} = 'area'`, level('title', home.title), level('district', home.district), level('place', home.place)) : undefined,
      eq(suggestions.sourceRef, sourceRef),
    ),
  )).limit(1);
  return !!previous;
}

/**
 * A project place's new status (body) and, when it has none yet, its folder: once per chat session and only
 * when something changed.
 */
async function proposeStatusUpdate(t: TxCtx, placeId: string, candidate: ImportCandidate, excerpt: ImportExcerpt, folder: string | null) {
  const bodyMd = candidate.bodyMd.trim();
  const [place] = await t.tx.select({ title: nodes.title, bodyMd: nodes.bodyMd, locations: nodes.locations }).from(nodes).where(eq(nodes.id, placeId));
  if (!place) return false;
  const patch: { bodyMd?: string; locations?: { id?: string; kind: 'folder' | 'file' | 'url'; value: string; label: string | null }[] } = {};
  if (bodyMd && place.bodyMd.trim() !== bodyMd) patch.bodyMd = bodyMd;
  if (folder && !place.locations.some((l) => l.kind !== 'url' && l.value.toLowerCase() === folder.toLowerCase())) {
    patch.locations = [...place.locations, { kind: 'folder', value: folder, label: null }];
  }
  if (!Object.keys(patch).length) return false;
  const sourceRef = `${excerpt.tool}:${excerpt.sessionId}`;
  const [earlier] = await t.tx.select({ id: suggestions.id }).from(suggestions).where(and(
    sql`${suggestions.opJson}->>'op' = 'update_node'`, sql`${suggestions.opJson}->>'id' = ${placeId}`,
    or(eq(suggestions.sourceRef, sourceRef), patch.bodyMd ? sql`${suggestions.opJson}->'patch'->>'bodyMd' = ${patch.bodyMd}` : undefined),
  )).limit(1);
  if (earlier) return false;
  // the code filters apply: not what the user dismissed before, and not a chat memory older than the project's last edit
  const r = await proposeFilteredTx(t, {
    op: { op: 'update_node', id: placeId, patch },
    title: `Update the status of “${place.title}”`,
    reason: candidate.reason,
    sourceRef,
    importExcerptId: excerpt.id,
    sourceAt: new Date(excerpt.at),
  });
  return !!r.suggestion;
}

function excerptOut(row: typeof importExcerpts.$inferSelect): ImportExcerpt {
  const { id, tool, sessionId, project, role, at, text } = row;
  return { id, tool: tool as ImportExcerpt['tool'], sessionId, project, role: role as ImportExcerpt['role'], at: at.toISOString(), text };
}

const sessionKey = (tool: string, sessionId: string) => `${tool}:${sessionId}`;

/**
 * LOCATIONS: the project folder of each excerpt's chat session (undefined: the importer has not sent the
 * session yet; null: home or tool folder, so the chat is classified by its content).
 */
async function sessionFolders(x: Exec, rows: { tool: string; sessionId: string }[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const keys = [...new Map(rows.map((r) => [sessionKey(r.tool, r.sessionId), r])).values()];
  if (!keys.length) return out;
  const found = await x.select().from(importSessions).where(or(...keys.map((k) => and(eq(importSessions.tool, k.tool), eq(importSessions.sessionId, k.sessionId)))));
  for (const s of found) out.set(sessionKey(s.tool, s.sessionId), projectFolder(s.cwd));
  return out;
}

/** The project name the planner and the model see: the project folder's name, '' for home/tool-folder chats. */
function effectiveProject(excerpt: ImportExcerpt, folders: Map<string, string | null>): string {
  const key = sessionKey(excerpt.tool, excerpt.sessionId);
  if (folders.has(key)) {
    const f = folders.get(key);
    return f ? folderName(f).slice(0, 200) : '';
  }
  return toolProjectName(excerpt.project) ? '' : excerpt.project;
}

export function importService(ctx: Ctx) {
  return {
    async ingest(excerpts: ImportExcerpt[]) {
      const accepted = await ctx.db.insert(importExcerpts).values(excerpts.map((excerpt) => ({
        ...excerpt,
        at: new Date(excerpt.at),
        textHash: createHash('sha256').update(normalize(excerpt.text)).digest('hex'),
      }))).onConflictDoNothing().returning({ id: importExcerpts.id });
      return { accepted: accepted.length, duplicates: excerpts.length - accepted.length };
    },

    /** LOCATIONS: each chat session's working folder (re-sent sessions overwrite: the newest folder wins). */
    async ingestSessions(sessions: ImportSession[]) {
      const now = new Date();
      const rows = [...new Map(sessions.map((s) => [sessionKey(s.tool, s.sessionId), s])).values()].map((s) => {
        const p = normalizeLocalPath(s.cwd);
        return { tool: s.tool, sessionId: s.sessionId, cwd: p.ok ? p.value : s.cwd.trim(), project: s.project?.trim() ?? '', updatedAt: now };
      });
      if (!rows.length) return { stored: 0 };
      await ctx.db.insert(importSessions).values(rows).onConflictDoUpdate({
        target: [importSessions.tool, importSessions.sessionId],
        set: { cwd: sql`excluded.cwd`, project: sql`excluded.project`, updatedAt: sql`excluded.updated_at` },
      });
      return { stored: rows.length };
    },

    async status(): Promise<ImportStatus> {
      const [row] = await ctx.db.select({
        last: sql<Date | null>`max(${importExcerpts.receivedAt})`.mapWith(importExcerpts.receivedAt),
        received: sql<number>`count(*)::int`,
        pending: sql<number>`(count(*) FILTER (WHERE ${importExcerpts.processedAt} IS NULL))::int`,
        proposed: sql<number>`(SELECT count(*)::int FROM ${suggestions} WHERE ${suggestions.importExcerptId} IS NOT NULL)`,
      }).from(importExcerpts);
      return {
        lastImportedAt: row?.last?.toISOString() ?? null,
        received: row?.received ?? 0, pending: row?.pending ?? 0, proposed: row?.proposed ?? 0,
      };
    },

    async claim(who: TokenPrincipal, limit: number): Promise<ImportClaimResult> {
      const now = new Date();
      return ctx.db.transaction(async (tx) => {
        const rows = await tx.select().from(importExcerpts)
          .where(and(isNull(importExcerpts.processedAt), or(isNull(importExcerpts.claimUntil), lte(importExcerpts.claimUntil, now))))
          .orderBy(asc(importExcerpts.receivedAt), asc(importExcerpts.at), asc(importExcerpts.id))
          .limit(limit).for('update', { skipLocked: true });
        if (!rows.length) return { claimId: null, excerpts: [], targets: [] };
        const claimId = randomUUID();
        await tx.update(importExcerpts)
          .set({ claimId, claimedBy: who.id, claimUntil: new Date(now.getTime() + LEASE_MS) })
          .where(inArray(importExcerpts.id, rows.map(({ id }) => id)));
        const folders = await sessionFolders(tx, rows);
        const excerpts = rows.map((r) => {
          const e = excerptOut(r);
          return { ...e, project: effectiveProject(e, folders) };
        });
        const sessions: ImportSessionFolder[] = [...new Map(rows.map((r) => [sessionKey(r.tool, r.sessionId), r])).values()]
          .filter((r) => folders.has(sessionKey(r.tool, r.sessionId)))
          .map((r) => ({ tool: r.tool as ImportSessionFolder['tool'], sessionId: r.sessionId, folder: folders.get(sessionKey(r.tool, r.sessionId)) ?? null }));
        const projects = [...new Set(excerpts.map(({ project }) => project).filter(Boolean))];
        const title = normalizedSql(sql`${nodes.title}`);
        const match = projects.length ? inArray(title, projects.map(normalize)) : sql`false`;
        const targets = await tx.select({ id: nodes.id, title: nodes.title, kind: nodes.kind, parentId: nodes.parentId })
          .from(nodes)
          .where(and(isNull(nodes.deletedAt), inArray(nodes.kind, TARGET_KINDS)))
          .orderBy(sql`CASE WHEN ${match} THEN 0 WHEN ${nodes.kind} = 'area' THEN 1
            WHEN ${nodes.kind} = 'district' THEN 2 ELSE 3 END`, asc(nodes.title), asc(nodes.id)).limit(300);
        return { claimId, excerpts, targets, sessions };
      });
    },

    ack(who: TokenPrincipal, claimId: string, candidates: ImportCandidate[]) {
      return transact(ctx, who.name, async (t) => {
        const rows = await t.tx.select().from(importExcerpts)
          .where(and(eq(importExcerpts.claimId, claimId), eq(importExcerpts.claimedBy, who.id), gt(importExcerpts.claimUntil, t.now)))
          .for('update');
        if (!rows.length) throw conflict('stale_claim', 'That import claim has expired or was already handled');
        const folders = await sessionFolders(t.tx, rows);
        const excerpts = new Map(rows.map((row) => {
          const e = excerptOut(row);
          return [row.id, { ...e, project: effectiveProject(e, folders) }];
        }));
        const known = new Map([...folders.values()].filter((f): f is string => !!f).map((f) => [f.toLowerCase(), f]));
        /** A project's folder: the one the model named (only a claimed session's folder counts), else its own chat's folder when the names match. */
        const folderFor = (c: ImportCandidate, e: ImportExcerpt): string | null => {
          if (c.kind !== 'project') return null;
          const named = c.folder ? normalizeLocalPath(c.folder) : null;
          if (named?.ok && known.has(named.value.toLowerCase())) return known.get(named.value.toLowerCase())!;
          const own = folders.get(sessionKey(e.tool, e.sessionId));
          return own && looseName(folderName(own)) === looseName(c.title) ? own : null;
        };
        // Different runner claims can suggest the same thing at once. Serialize the duplicate check and insert.
        await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${DEDUPE_LOCK})`);
        let proposed = 0;
        const tree = await t.tx.select({ id: nodes.id, kind: nodes.kind, title: nodes.title, parentId: nodes.parentId }).from(nodes)
          .where(and(isNull(nodes.deletedAt), inArray(nodes.kind, TARGET_KINDS))).orderBy(asc(nodes.createdAt), asc(nodes.id)).limit(5000);
        const usable = candidates.filter((c) => excerpts.has(c.excerptId));
        for (const plan of planImportHomes(usable, tree, (id) => excerpts.get(id)?.project ?? '')) {
          const { candidate } = plan;
          const excerpt = excerpts.get(candidate.excerptId)!;
          if (plan.existingId) {
            // the project is already a place: suggest a status update of it, never a second place
            if (await proposeStatusUpdate(t, plan.existingId, candidate, excerpt, folderFor(candidate, excerpt))) proposed++;
            continue;
          }
          if (await duplicate(t.tx, plan, excerpt)) continue;
          const folder = folderFor(candidate, excerpt);
          const made = await proposeFilteredTx(t, {
            op: { op: 'create_node', node: {
              kind: plan.kind, title: candidate.title, bodyMd: candidate.bodyMd,
              ...(plan.parentId ? { parentId: plan.parentId } : { home: plan.home! }),
              ...(folder ? { locations: [{ kind: 'folder' as const, value: folder }] } : {}),
              sources: [{ tool: excerpt.tool, sessionId: excerpt.sessionId, at: excerpt.at, excerpt: excerpt.text.slice(0, 300) }],
            } },
            reason: candidate.reason,
            sourceRef: `${excerpt.tool}:${excerpt.sessionId}`,
            importExcerptId: excerpt.id,
          });
          if (made.suggestion) proposed++;
        }
        await t.tx.update(importExcerpts).set({ ...CLEAR_LEASE, processedAt: t.now })
          .where(eq(importExcerpts.claimId, claimId));
        return { proposed };
      });
    },

    async release(who: TokenPrincipal, claimId: string) {
      await ctx.db.update(importExcerpts).set(CLEAR_LEASE)
        .where(and(eq(importExcerpts.claimId, claimId), eq(importExcerpts.claimedBy, who.id)));
      return { ok: true };
    },
  };
}
