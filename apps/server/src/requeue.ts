// LEVELS: cli requeue-pending. Deletes every PENDING agent suggestion that came from the importer or Canvas
// (approved and dismissed ones are never touched), and puts the chat memories they came from back in the
// import queue (processed/claim cleared, every row of the same chat sessions so the model sees the context
// again), so the extract job proposes them again with home paths. Prints the Canvas refs it removed, for
// the runner's canvasSeen.
import type { Sql } from 'postgres';

export interface RequeuePlan {
  /** Pending suggestions that would go (or went). */
  suggestions: { id: string; title: string; sourceRef: string | null; importExcerptId: string | null }[];
  /** `canvas:<type>:<id>` refs of the removed Canvas suggestions. */
  canvasRefs: string[];
  /** Import rows (chat memories) put back in the queue. */
  excerpts: number;
}

const TARGET = (sql: Sql) => sql`state = 'pending' AND (import_excerpt_id IS NOT NULL
  OR source_ref LIKE 'canvas:%' OR source_ref LIKE 'codex:%' OR source_ref LIKE 'claude:%')`;

async function plan(sql: Sql): Promise<{ plan: RequeuePlan; sessions: { tool: string; sessionId: string }[] }> {
  const rows = await sql<{ id: string; title: string; source_ref: string | null; import_excerpt_id: string | null }[]>`
    SELECT id, title, source_ref, import_excerpt_id FROM suggestions WHERE ${TARGET(sql)} ORDER BY created_at, id`;
  const ids = rows.flatMap((r) => (r.import_excerpt_id ? [r.import_excerpt_id] : []));
  const fromExcerpts = ids.length
    ? await sql<{ tool: string; session_id: string }[]>`SELECT DISTINCT tool, session_id FROM import_excerpts WHERE id IN ${sql(ids)}`
    : [];
  const sessions = new Map<string, { tool: string; sessionId: string }>();
  for (const s of fromExcerpts) sessions.set(`${s.tool}:${s.session_id}`, { tool: s.tool, sessionId: s.session_id });
  for (const r of rows) {
    const m = r.source_ref ? /^(codex|claude):(.+)$/.exec(r.source_ref) : null;
    if (m) sessions.set(r.source_ref!, { tool: m[1]!, sessionId: m[2]! });
  }
  let excerpts = 0;
  for (const s of sessions.values()) {
    const [c] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM import_excerpts WHERE tool = ${s.tool} AND session_id = ${s.sessionId}`;
    excerpts += Number(c?.n ?? 0);
  }
  return {
    plan: {
      suggestions: rows.map((r) => ({ id: r.id, title: r.title, sourceRef: r.source_ref, importExcerptId: r.import_excerpt_id })),
      canvasRefs: [...new Set(rows.flatMap((r) => (r.source_ref?.startsWith('canvas:') ? [r.source_ref] : [])))],
      excerpts,
    },
    sessions: [...sessions.values()],
  };
}

export async function planRequeue(sql: Sql): Promise<RequeuePlan> {
  return (await plan(sql)).plan;
}

/** Does it, in one transaction. */
export async function requeuePending(sql: Sql): Promise<RequeuePlan> {
  return (await sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    // the same lock the import ack uses, so a running extract does not interleave
    await t`SELECT pg_advisory_xact_lock(7266006)`;
    const { plan: p, sessions } = await plan(t);
    if (p.suggestions.length) await t`DELETE FROM suggestions WHERE id IN ${t(p.suggestions.map((s) => s.id))} AND state = 'pending'`;
    for (const s of sessions)
      await t`UPDATE import_excerpts SET processed_at = NULL, claim_id = NULL, claimed_by = NULL, claim_until = NULL
        WHERE tool = ${s.tool} AND session_id = ${s.sessionId}`;
    return p;
  })) as RequeuePlan;
}
