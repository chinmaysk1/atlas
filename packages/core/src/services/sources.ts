// P5: look items up by where they came from. A ref is `<tool>:<sessionId>` (e.g. `canvas:assignment:123`
// or `codex:<session id>`). Agents use it so a Canvas assignment or a chat excerpt is never proposed twice:
// it matches source rows on live or trashed items and suggestions in any state (a dismissed one stays
// dismissed).
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { nodes, sources, suggestions } from '../db/schema';
import type { Ctx } from './core';

export interface SourceMatch {
  ref: string;
  nodes: { id: string; title: string; deleted: boolean }[];
  /** For proposed creates, where the item would go (`parentId` or a `home` path) and who proposed it. */
  suggestions: { id: string; title: string; state: string; by?: string; parentId?: string | null; home?: unknown }[];
}

export function splitRef(ref: string): { tool: string; sessionId: string } | null {
  const i = ref.indexOf(':');
  if (i <= 0 || i === ref.length - 1) return null;
  return { tool: ref.slice(0, i), sessionId: ref.slice(i + 1) };
}

export function sourceService(ctx: Ctx) {
  return {
    async find(refs: string[]): Promise<SourceMatch[]> {
      const want = [...new Set(refs)].slice(0, 200);
      const parsed = want.map((r) => ({ ref: r, p: splitRef(r) }));
      const out = new Map<string, SourceMatch>(want.map((r) => [r, { ref: r, nodes: [], suggestions: [] }]));
      const valid = parsed.filter((x) => x.p) as { ref: string; p: { tool: string; sessionId: string } }[];
      if (valid.length) {
        const rows = await ctx.db
          .select({ tool: sources.tool, sessionId: sources.sessionId, id: nodes.id, title: nodes.title, deletedAt: nodes.deletedAt })
          .from(sources)
          .innerJoin(nodes, eq(nodes.id, sources.nodeId))
          .where(or(...valid.map((v) => and(eq(sources.tool, v.p.tool), eq(sources.sessionId, v.p.sessionId)))));
        for (const r of rows) {
          const m = out.get(`${r.tool}:${r.sessionId}`);
          if (m && !m.nodes.some((n) => n.id === r.id)) m.nodes.push({ id: r.id, title: r.title, deleted: !!r.deletedAt });
        }
      }
      if (want.length) {
        // suggestions: by their source ref, or by a source inside a proposed create_node
        const conds = [inArray(suggestions.sourceRef, want)];
        for (const v of valid)
          conds.push(
            sql`${suggestions.opJson} @> ${JSON.stringify({ node: { sources: [{ tool: v.p.tool, sessionId: v.p.sessionId }] } })}::jsonb`,
          );
        const rows = await ctx.db
          .select({ id: suggestions.id, title: suggestions.title, state: suggestions.state, sourceRef: suggestions.sourceRef, op: suggestions.opJson, by: suggestions.createdBy })
          .from(suggestions)
          .where(or(...conds));
        for (const r of rows) {
          const hits = new Set<string>();
          if (r.sourceRef && out.has(r.sourceRef)) hits.add(r.sourceRef);
          const srcs = (r.op as { node?: { sources?: { tool: string; sessionId?: string | null }[] } }).node?.sources ?? [];
          for (const s of srcs) if (out.has(`${s.tool}:${s.sessionId}`)) hits.add(`${s.tool}:${s.sessionId}`);
          const node = (r.op as { op?: string; node?: { parentId?: string | null; home?: unknown } }).op === 'create_node' ? (r.op as { node: { parentId?: string | null; home?: unknown } }).node : null;
          const where = node ? { parentId: node.parentId ?? null, ...(node.home ? { home: node.home } : {}) } : {};
          for (const h of hits) out.get(h)!.suggestions.push({ id: r.id, title: r.title, state: r.state, by: r.by, ...where });
        }
      }
      return [...out.values()];
    },
  };
}
