import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { type ImportCandidate, type ImportClaimResult, type ImportExcerpt, type ImportStatus } from '../api/contract';
import { importExcerpts, nodes, sources, suggestions } from '../db/schema';
import { conflict, transact, type Ctx, type Exec } from './core';
import { findImportHome, proposeSuggestionTx } from './suggestions';
import type { TokenPrincipal } from './tokens';

const LEASE_MS = 45 * 60_000;
const DEDUPE_LOCK = 7_266_006;
const CLEAR_LEASE = { claimId: null, claimedBy: null, claimUntil: null };
const IMPORT_HOME = 'Projects';
const TARGET_KINDS = ['area', 'district', 'place', 'project'];
const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const normalizedSql = (value: SQL) => sql`lower(btrim(regexp_replace(normalize(${value}, NFKC), '[[:space:]]+', ' ', 'g')))`;

async function duplicate(x: Exec, candidate: ImportCandidate, excerpt: ImportExcerpt, seedHome: boolean) {
  const { kind, title, parentId } = candidate;
  const sourceRef = `${excerpt.tool}:${excerpt.sessionId}`;
  const sameTitle = (value: SQL) => sql`${normalizedSql(value)} = ${normalizedSql(sql`${title}::text`)}`;
  const [existing] = await x.select({ id: nodes.id }).from(nodes).where(and(
    kind === 'project' ? inArray(nodes.kind, ['project', 'place']) : eq(nodes.kind, kind),
    sameTitle(sql`${nodes.title}`),
    kind === 'project' ? undefined : or(
      parentId ? eq(nodes.parentId, parentId) : undefined,
      sql`EXISTS (SELECT 1 FROM ${sources} WHERE ${sources.nodeId} = ${nodes.id}
        AND ${sources.tool} = ${excerpt.tool} AND ${sources.sessionId} = ${excerpt.sessionId})`,
    ),
  )).limit(1);
  if (existing) return true;
  const proposedKind = sql`${suggestions.opJson}->'node'->>'kind'`;
  const [previous] = await x.select({ id: suggestions.id }).from(suggestions).where(and(
    sql`${suggestions.opJson}->>'op' = 'create_node'`,
    kind === 'project' ? inArray(proposedKind, ['project', 'place']) : sql`${proposedKind} = ${kind}`,
    sameTitle(sql`${suggestions.opJson}->'node'->>'title'`),
    kind === 'project' ? undefined : or(
      parentId ? sql`${suggestions.opJson}->'node'->>'parentId' = ${parentId}` : undefined,
      seedHome ? sql`${suggestions.opJson}->'node'->'home'->>'kind' = 'area'
        AND ${suggestions.opJson}->'node'->'home'->>'title' = ${IMPORT_HOME}` : undefined,
      eq(suggestions.sourceRef, sourceRef),
    ),
  )).limit(1);
  return !!previous;
}

function excerptOut(row: typeof importExcerpts.$inferSelect): ImportExcerpt {
  const { id, tool, sessionId, project, role, at, text } = row;
  return { id, tool: tool as ImportExcerpt['tool'], sessionId, project, role: role as ImportExcerpt['role'], at: at.toISOString(), text };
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
        const projects = [...new Set(rows.map(({ project }) => project).filter(Boolean))];
        const title = normalizedSql(sql`${nodes.title}`);
        const match = projects.length ? inArray(title, projects.map(normalize)) : sql`false`;
        const targets = await tx.select({ id: nodes.id, title: nodes.title, kind: nodes.kind, parentId: nodes.parentId })
          .from(nodes)
          .where(and(isNull(nodes.deletedAt), inArray(nodes.kind, TARGET_KINDS)))
          .orderBy(sql`CASE WHEN ${match} THEN 0 WHEN ${nodes.kind} = 'area' THEN 1
            WHEN ${nodes.kind} = 'district' THEN 2 ELSE 3 END`, asc(nodes.title), asc(nodes.id)).limit(120);
        return { claimId, excerpts: rows.map(excerptOut), targets };
      });
    },

    ack(who: TokenPrincipal, claimId: string, candidates: ImportCandidate[]) {
      return transact(ctx, who.name, async (t) => {
        const rows = await t.tx.select().from(importExcerpts)
          .where(and(eq(importExcerpts.claimId, claimId), eq(importExcerpts.claimedBy, who.id), gt(importExcerpts.claimUntil, t.now)))
          .for('update');
        if (!rows.length) throw conflict('stale_claim', 'That import claim has expired or was already handled');
        const excerpts = new Map(rows.map((row) => [row.id, excerptOut(row)]));
        // Different runner claims can suggest the same thing at once. Serialize the duplicate check and insert.
        await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${DEDUPE_LOCK})`);
        let proposed = 0;
        for (const candidate of candidates) {
          const excerpt = excerpts.get(candidate.excerptId);
          if (!excerpt) continue;
          let parentId = candidate.parentId;
          let seedHome = true;
          if (parentId) {
            const [parent] = await t.tx.select({ kind: nodes.kind, title: nodes.title }).from(nodes)
              .where(and(eq(nodes.id, parentId), isNull(nodes.deletedAt)));
            if (!parent || !TARGET_KINDS.includes(parent.kind)) continue;
            seedHome = parent.kind === 'area' && normalize(parent.title) === normalize(IMPORT_HOME);
          } else {
            parentId = (await findImportHome(t.tx, IMPORT_HOME))?.id ?? null;
          }
          if (await duplicate(t.tx, { ...candidate, parentId }, excerpt, seedHome)) continue;
          await proposeSuggestionTx(t, {
            op: { op: 'create_node', node: {
              kind: candidate.kind, title: candidate.title, bodyMd: candidate.bodyMd, parentId,
              ...(parentId ? {} : { home: { kind: 'area', title: IMPORT_HOME } }),
              sources: [{ tool: excerpt.tool, sessionId: excerpt.sessionId, at: excerpt.at, excerpt: excerpt.text.slice(0, 300) }],
            } },
            reason: candidate.reason,
            sourceRef: `${excerpt.tool}:${excerpt.sessionId}`,
            importExcerptId: excerpt.id,
          });
          proposed++;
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
