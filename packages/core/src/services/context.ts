// Read models for agents: `get_context` (what an agent needs to pick a project up) and `list_tasks`.
// Small and source-backed: every item carries its id and breadcrumb so the agent can cite it.
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { nodes } from '../db/schema';
import type { Crumb, NodeKind, NodeRef, Source } from '../api/contract';
import { AtlasError, notFound, snippetOf, type Ctx, type Exec, type NodeRow } from './core';
import { searchNodes } from './search';
import { crumbsFor, loadNodes, subtree, whereText } from './tree';
import { getNodeDetail } from './nodes';

/** Anything not touched for this long counts as historical. */
export const CURRENT_DAYS = 90;
const DAY = 86_400_000;

export interface ContextItem {
  id: string;
  kind: NodeKind;
  title: string;
  snippet: string;
  status: string | null;
  priority: number;
  dueAt: string | null;
  updatedAt: string;
  /** Where it sits, e.g. `Projects › Tech district › Spotter`. */
  where: string | null;
}

export interface BrainContext {
  node: ContextItem & { goal: string; breadcrumb: Crumb[] };
  current: { openTasks: ContextItem[]; recentNotes: ContextItem[]; decisions: ContextItem[]; ideas: ContextItem[] };
  /** Done or archived work, and anything not touched for 90 days. Treat as background, not as the plan. */
  historical: { doneTasks: ContextItem[]; olderNotes: ContextItem[]; olderDecisions: ContextItem[] };
  links: { id: string; kind: string; reason: string | null; direction: 'out' | 'in'; other: NodeRef }[];
  sources: Source[];
  counts: { descendants: number };
  note: string;
}

export interface TaskQuery {
  status?: 'open' | 'done' | 'archived' | 'any';
  under?: string;
  dueBefore?: string;
  limit?: number;
}

function item(r: NodeRow, crumbs: Crumb[]): ContextItem {
  return {
    id: r.id,
    kind: r.kind as NodeKind,
    title: r.title,
    snippet: snippetOf(r.bodyMd, 160),
    status: r.status,
    priority: r.priority,
    dueAt: r.dueAt ? r.dueAt.toISOString() : null,
    updatedAt: r.updatedAt.toISOString(),
    where: whereText(crumbs),
  };
}

async function resolveRoot(x: Exec, q: { id?: string; project?: string }): Promise<NodeRow> {
  if (q.id) {
    const [r] = await loadNodes(x, [q.id]);
    if (!r) throw notFound();
    return r;
  }
  const name = q.project?.trim();
  if (!name) throw new AtlasError('invalid', 400, 'Give an id or a project name');
  const exact = await x
    .select()
    .from(nodes)
    .where(and(isNull(nodes.deletedAt), sql`lower(${nodes.title}) = ${name.toLowerCase()}`))
    .orderBy(sql`CASE WHEN ${nodes.kind} IN ('project','place','district','area') THEN 0 ELSE 1 END`)
    .limit(1);
  if (exact[0]) return exact[0];
  const hits = await searchNodes(x, name, { limit: 5, expand: false });
  const top = hits.find((h) => ['project', 'place', 'district', 'area'].includes(h.kind)) ?? hits[0];
  if (!top) throw notFound(`Nothing called “${name}”`);
  const [r] = await loadNodes(x, [top.id]);
  return r!;
}

export async function getContext(x: Exec, q: { id?: string; project?: string }): Promise<BrainContext> {
  const root = await resolveRoot(x, q);
  const ids = (await subtree(x, root.id, { liveOnly: true, maxDepth: 6 })).map((s) => s.id).filter((i) => i !== root.id);
  const rows = (await loadNodes(x, ids)).sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const crumbs = await crumbsFor(x, [root.id, ...ids]);
  const cutoff = Date.now() - CURRENT_DAYS * DAY;
  const fresh = (r: NodeRow) => r.updatedAt.getTime() >= cutoff;
  const it = (r: NodeRow) => item(r, crumbs.get(r.id) ?? []);
  const open = (r: NodeRow) => r.kind === 'task' && r.status === 'open';
  const take = (arr: NodeRow[], n: number) => arr.slice(0, n).map(it);

  const openTasks = rows
    .filter(open)
    .sort((a, b) => b.priority - a.priority || (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity));
  const notes = rows.filter((r) => r.kind === 'note');
  const decisions = rows.filter((r) => r.kind === 'decision');

  const detail = await getNodeDetail(x, root.id, 0);
  return {
    node: { ...item(root, crumbs.get(root.id) ?? []), goal: snippetOf(root.bodyMd, 600), breadcrumb: detail.breadcrumb },
    current: {
      openTasks: take(openTasks, 15),
      recentNotes: take(notes.filter(fresh), 8),
      decisions: take(decisions.filter(fresh), 6),
      ideas: take(rows.filter((r) => ['idea', 'someday'].includes(r.kind) && fresh(r)), 5),
    },
    historical: {
      doneTasks: take(rows.filter((r) => r.kind === 'task' && r.status !== 'open'), 5),
      olderNotes: take(notes.filter((r) => !fresh(r)), 5),
      olderDecisions: take(decisions.filter((r) => !fresh(r)), 5),
    },
    links: detail.links.map((l) => {
      const out = l.src === root.id;
      return { id: l.id, kind: l.kind, reason: l.reason, direction: out ? ('out' as const) : ('in' as const), other: detail.refs[out ? l.dst : l.src]! };
    }).filter((l) => l.other),
    sources: detail.sources,
    counts: { descendants: ids.length },
    note: `Current = open tasks and anything touched in the last ${CURRENT_DAYS} days. Historical items are background. Cite ids.`,
  };
}

export async function listTasks(x: Exec, q: TaskQuery = {}): Promise<ContextItem[]> {
  const status = q.status ?? 'open';
  const scope = q.under ? (await subtree(x, q.under, { liveOnly: true })).map((s) => s.id) : null;
  const rows = await x
    .select()
    .from(nodes)
    .where(
      and(
        eq(nodes.kind, 'task'),
        isNull(nodes.deletedAt),
        status === 'any' ? undefined : eq(nodes.status, status),
        scope ? inArray(nodes.id, scope) : undefined,
        q.dueBefore ? lt(nodes.dueAt, new Date(q.dueBefore)) : undefined,
      ),
    )
    .orderBy(desc(nodes.priority), sql`${nodes.dueAt} ASC NULLS LAST`, desc(nodes.updatedAt), asc(nodes.id))
    .limit(q.limit ?? 30);
  const crumbs = await crumbsFor(x, rows.map((r) => r.id));
  return rows.map((r) => item(r, crumbs.get(r.id) ?? []));
}

export function contextService(ctx: Ctx) {
  return {
    get: (q: { id?: string; project?: string }) => getContext(ctx.db, q),
    tasks: (q: TaskQuery = {}) => listTasks(ctx.db, q),
  };
}
