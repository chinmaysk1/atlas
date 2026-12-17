// The MCP tools. Everything goes through the shared services (packages/core), never SQL, so a write by an
// agent is validated, revisioned, logged (actor = token name), undoable and pushed to the open map like any
// other. Scope `propose` turns every write into a suggestion the user approves in the tray.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { BODY_CHARS, MCP_MAX_CHARS, cut, fitBudget } from './budget';
import {
  AtlasError,
  MAX_LOCATIONS,
  createLinkInput,
  locationKind,
  updateNodeInput,
  reminderList,
  createNodeInput,
  dueInput,
  moveNodeInput,
  nodeKind,
  nodeStatus,
  directOp,
  suggestionOp,
  suggestionState,
  setRulesOp,
  RULE_JOBS,
  rulesForJob,
  type Crumb,
  type Location,
  type Services,
  type SuggestionOp,
  type TokenPrincipal,
} from '@atlas/core';

const uuid = z.string().uuid();
const LEAF_KINDS = new Set(['note', 'task', 'decision', 'idea', 'someday']);
const where = (c: Crumb[]) => (c.length ? c.map((x) => x.title).join(' › ') : null);
/** A location as agents pass it (checked and normalized by the services). */
const locationArg = z.object({
  id: uuid.optional().describe('Keep this existing location (when replacing the list)'),
  kind: locationKind.optional().describe('folder | file | url (guessed from the value when left out)'),
  value: z.string().max(2010).describe('A drive path like C:\\Users\\me\\Music\\track1 (no network paths), or an https:// link'),
  label: z.string().max(120).nullish().describe('Short name shown instead of the last path segment'),
});
const locationView = (l: Location) => ({ id: l.id, kind: l.kind, value: l.value, ...(l.label ? { label: l.label } : {}) });
const inheritedView = (i: { from: { id: string; title: string; kind: string }; locations: Location[] } | null) =>
  i ? { from: i.from, locations: i.locations.map(locationView) } : undefined;

const GUIDE = `Atlas is the user's private second brain: an island map whose places hold notes, tasks and decisions.
Rules for agents:
- Do what the user asked for directly (create_node, update_node, set_status, link, move_node...).
- Anything you discovered on your own (a link you noticed, a merge, a cleanup, a task you think is missing) goes through propose, never as a direct write.
- Search or get_context before you write, cite node ids when you answer, and prefer update_node over creating duplicates.
- Levels: areas hold districts (categories), districts hold places (the most specific category: a class, a project). A note, task or idea always goes in a PLACE, never loose in an area or district. Do not propose decisions or implementation notes (those live in the codebase's own docs); propose only big things: projects (a place, body = short status + next step), the user's own to-dos, someday ideas. If the right place (or district/area) does not exist yet, give create_node/propose a home path instead of parentId: home: {kind:"area", title:"Academics", district:"Cal Poly", place:"CSC 4553 Operating Systems"}. Approving creates only the missing levels, once, and reuses existing ones by name.
- Deletes are soft (restore_node undoes them). purge_node is permanent and needs the user's explicit say-so.
- Locations: any item can carry folders/files on the user's Windows PC (C:\\...) or links (https). get_node and get_context return them (and the nearest parent’s when the item has none): that is where to start working (open that folder/repo, read its docs). Set them with update_node (addLocations, or locations = the full list) when the user asks; when you found a folder on your own, propose it (propose with an update_node op). Decisions and design notes stay in the project's own docs, not on the map.
Keep your context small:
- search first, then read summaries (get_context starts with the node's summary), then read only what you need. Every reply is capped at about 4k tokens.
- Long note bodies come back cut (about 2k characters) with truncated: true and a "more" offset: call get_node again with offset only if you really need the rest.
- Notes list their attachments (filename, type, size, pages, description) without the content. Use read_attachment(id, pages) for text, a few pages at a time; it returns a "next" cursor. Images and videos give a description, not the file.
- search also finds text inside attachments; those hits carry the attachment id and page.`;

const here = dirname(fileURLToPath(import.meta.url));

export interface McpOptions {
  assetsDir: string;
  /** Overrides where STYLE.md is read from (default: packages/world/STYLE.md in the repo). */
  styleGuidePath?: string;
}

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };
/** Every reply is held under about 4k tokens (see budget.ts); `max` is Infinity only for the style guide. */
const ok = (data: unknown, max = MCP_MAX_CHARS): Result => ({ content: [{ type: 'text', text: JSON.stringify(Number.isFinite(max) ? fitBudget(data, max) : data) }] });
const fail = (message: string): Result => ({ isError: true, content: [{ type: 'text', text: message }] });

const slimNode = (n: { id: string; kind: string; title: string; status: string | null; parentId: string | null }) => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  status: n.status,
  parentId: n.parentId,
});

export function createMcpServer(svc: Services, who: TokenPrincipal, opts: McpOptions): McpServer {
  const server = new McpServer({ name: 'atlas', version: '0.1.0' }, { instructions: GUIDE });
  const actor = who.name;
  const proposeOnly = who.scope === 'propose';

  function def<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<Result>,
    hint: { readOnly?: boolean; destructive?: boolean } = {},
  ) {
    const run = async (args: unknown): Promise<Result> => {
      try {
        return await handler(args as z.infer<z.ZodObject<S>>);
      } catch (e) {
        if (e instanceof AtlasError) return fail(`${e.code}: ${e.message}`);
        console.error(`[atlas] mcp tool ${name} failed`, e);
        return fail('internal: something went wrong');
      }
    };
    server.registerTool(
      name,
      {
        description,
        inputSchema: shape,
        annotations: { readOnlyHint: !!hint.readOnly, destructiveHint: !!hint.destructive, openWorldHint: false },
      },
      run as never,
    );
  }

  const proposed = (s: { id: string; title: string }) =>
    ok({
      proposed: true,
      suggestionId: s.id,
      title: s.title,
      note: 'Saved as a suggestion for the user to approve in the tray. Nothing changed yet.',
    });
  type Filtered = Awaited<ReturnType<Services['suggestions']['proposeFiltered']>>;
  /** What an agent hears when the server's filters refused the proposal (the user dismissed it before, or it is stale). */
  const answer = (r: Filtered) =>
    'suggestion' in r && r.suggestion ? proposed(r.suggestion) : ok({ proposed: false, dropped: 'dropped' in r ? r.dropped : undefined, note: 'note' in r ? r.note : undefined });

  /**
   * Proposals follow the levels rule: a note/task/idea (or any leaf item) goes in a place, never loose in an area or
   * district (a home path must name its place). Returns why not, or null.
   */
  async function misplaced(op: SuggestionOp): Promise<string | null> {
    if (op.op !== 'create_node' || !LEAF_KINDS.has(op.node.kind)) return null;
    const fix = 'Pass parentId of a place, or home: {kind:"area", title, district, place} (missing levels are created on approval).';
    const h = op.node.home;
    if (h) return h.kind === 'area' && !h.place ? `misplaced: a ${op.node.kind} goes in a place, so a home path needs place (the most specific category). ${fix}` : null;
    if (!op.node.parentId) return null;
    const parent = await svc.nodes.get(op.node.parentId, 0).catch(() => null);
    const k = parent?.node.kind;
    return k === 'area' || k === 'district'
      ? `misplaced: a ${op.node.kind} goes in a place, not directly in the ${k} “${parent!.node.title}”. ${fix}`
      : null;
  }
  async function propose(op: SuggestionOp, reason: string, sourceRef: string | null) {
    const why = await misplaced(op);
    if (why) throw new AtlasError('misplaced', 400, why.replace(/^misplaced: /, ''));
    return svc.suggestions.proposeFiltered({ op, reason, sourceRef }, actor);
  }

  /** A write: applied for `full` tokens, saved as a suggestion for `propose` tokens. */
  async function write(op: SuggestionOp, extra: { reason?: string; source?: string }, direct: () => Promise<unknown>) {
    if (proposeOnly) {
      if (op.op === 'create_node') return answer(await propose(op, extra.reason?.trim() || `Proposed by ${actor}`, extra.source ?? null));
      return answer(
        await svc.suggestions.proposeFiltered({ op, reason: extra.reason?.trim() || `Proposed by ${actor}`, sourceRef: extra.source ?? null }, actor),
      );
    }
    return ok(await direct());
  }
  const mutation = (r: { node: Parameters<typeof slimNode>[0]; affected: string[]; activityId: string | null }) => ({
    ok: true,
    ...slimNode(r.node),
    affected: r.affected.length > 1 ? r.affected : undefined,
    activityId: r.activityId,
  });
  const reasonArgs = {
    reason: z.string().max(500).optional().describe('Why (shown to the user when this is a proposal)'),
    source: z.string().max(300).optional().describe('Where the idea came from (a session id, a file...)'),
  };
  const fullOnly = (what: string) =>
    fail(`forbidden: ${what} needs a full-scope token (this one is propose-only). Use propose instead.`);

  /* ------------------------------------------------------------------ read tools */

  def(
    'search',
    'Search the whole brain (full text + fuzzy titles + items linked to matches). Returns small results with breadcrumbs. Use before creating anything.',
    {
      query: z.string().min(1).max(200),
      types: z.array(nodeKind).optional().describe('Only these kinds'),
      under: uuid.optional().describe('Only inside this area/place/project'),
      status: nodeStatus.optional(),
      limit: z.number().int().min(1).max(50).default(10),
    },
    async (a) => {
      let results = await svc.search.search(a.query, { types: a.types, under: a.under, limit: a.limit });
      if (a.status) results = results.filter((r) => r.status === a.status);
      return ok({
        results: results.map((r) => ({
          id: r.id,
          kind: r.kind,
          title: r.title,
          snippet: r.snippet,
          status: r.status,
          where: where(r.breadcrumb),
          via: r.via === 'link' ? `linked from ${r.viaTitle}` : r.via,
          attachment: r.attachment ? { id: r.attachment.id, filename: r.attachment.filename, page: r.attachment.page } : undefined,
          updatedAt: r.updatedAt,
        })),
      });
    },
    { readOnly: true },
  );

  def(
    'get_node',
    'One item: breadcrumb, summary, locations (folders/files on the user’s PC and links: where to start; inheritedLocations = the nearest parent’s when it has none), the start of its text (bodyMd is cut at about 2k characters: when truncated is true, pass offset=more to read on), children (titles only), links, sources and its attachments (listed, not opened: use read_attachment). depth 0..3 controls how many levels of children.',
    { id: uuid, depth: z.number().int().min(0).max(3).default(1), offset: z.number().int().min(0).default(0).describe('Where in bodyMd to start (use the previous reply\'s "more")') },
    async (a) => {
      const d = await svc.nodes.get(a.id, a.depth);
      const body = d.node.bodyMd;
      const part = body.slice(a.offset, a.offset + BODY_CHARS);
      const end = a.offset + part.length;
      return ok({
        node: {
          ...slimNode(d.node),
          summary: d.node.summary ?? undefined,
          bodyMd: part,
          bodyLength: body.length,
          ...(a.offset > 0 ? { offset: a.offset } : {}),
          truncated: end < body.length ? true : undefined,
          more: end < body.length ? end : undefined,
          priority: d.node.priority,
          dueAt: d.node.dueAt,
          dueAllDay: d.node.dueAt ? d.node.dueAllDay : undefined,
          reminders: d.node.reminders?.length ? d.node.reminders : undefined,
          updatedAt: d.node.updatedAt,
          createdBy: d.node.createdBy,
          deleted: !!d.node.deletedAt,
        },
        where: where(d.breadcrumb),
        address: d.place?.address ?? undefined,
        locations: d.node.locations?.length ? d.node.locations.map(locationView) : undefined,
        inheritedLocations: d.node.locations?.length ? undefined : inheritedView(await svc.context.nearestLocations(d.breadcrumb)),
        children: d.children.slice(0, 40).map((c) => ({ ...slimNode(c), ...(c.summary ? { summary: cut(c.summary, 160) } : {}), updatedAt: c.updatedAt })),
        childrenOmitted: d.children.length > 40 ? d.children.length - 40 : undefined,
        links: d.links.slice(0, 30).map((l) => linkView(l, a.id, d.refs)),
        linksOmitted: d.links.length > 30 ? d.links.length - 30 : undefined,
        attachments: (d.attachments ?? []).slice(0, 30).map(attachmentView),
        sources: d.sources.slice(0, 10).map((s) => ({
          tool: s.tool,
          sessionId: s.sessionId,
          url: s.url,
          excerpt: cut(s.excerpt, 200),
          at: s.at,
        })),
      });
    },
    { readOnly: true },
  );

  def(
    'get_context',
    'Everything needed to pick a project/place up: where it lives (locations: its folder/repo on the user’s PC, files, links; or the nearest parent’s), goal, open tasks, recent notes and decisions, links, sources. Marks what is current vs historical. Pass an id or a project name.',
    { id: uuid.optional(), project: z.string().max(200).optional() },
    async (a) => {
      const c = await svc.context.get(a);
      const slim = (i: { snippet: string }) => ({ ...i, snippet: cut(i.snippet, 110) });
      return ok({
        // the summary comes first: often it is all the agent needs
        node: {
          summary: c.node.summary ?? undefined,
          id: c.node.id,
          kind: c.node.kind,
          title: c.node.title,
          where: c.node.where,
          goal: c.node.summary ? undefined : cut(c.node.goal, 300),
          status: c.node.status,
          updatedAt: c.node.updatedAt,
          locations: c.node.locations.length ? c.node.locations.map(locationView) : undefined,
          inheritedLocations: inheritedView(c.node.inheritedLocations),
          attachments: c.node.attachments.slice(0, 20).map(attachmentView),
        },
        current: {
          openTasks: c.current.openTasks.slice(0, 12).map(slim),
          recentNotes: c.current.recentNotes.slice(0, 6).map(slim),
          decisions: c.current.decisions.slice(0, 4).map(slim),
          ideas: c.current.ideas.slice(0, 3).map(slim),
        },
        historical: {
          doneTasks: c.historical.doneTasks.slice(0, 3).map(slim),
          olderNotes: c.historical.olderNotes.slice(0, 3).map(slim),
          olderDecisions: c.historical.olderDecisions.slice(0, 3).map(slim),
        },
        links: c.links.slice(0, 15).map((l) => ({ id: l.id, kind: l.kind, reason: l.reason, direction: l.direction, other: { id: l.other.id, kind: l.other.kind, title: l.other.title } })),
        sources: c.sources.slice(0, 5).map((s) => ({ tool: s.tool, sessionId: s.sessionId, url: s.url, excerpt: cut(s.excerpt, 150) })),
        counts: c.counts,
        note: c.note + ' Lists are trimmed: use get_node, search or list_tasks for more.',
      });
    },
    { readOnly: true },
  );

  def(
    'list_tasks',
    'List tasks (default: open), highest priority and nearest due date first.',
    {
      status: z.enum(['open', 'done', 'archived', 'any']).default('open'),
      under: uuid.optional().describe('Only inside this area/place/project'),
      dueBefore: z.string().datetime({ offset: true }).optional(),
      limit: z.number().int().min(1).max(100).default(30),
    },
    async (a) => ok({ tasks: await svc.context.tasks(a) }),
    { readOnly: true },
  );

  def(
    'get_links',
    'The live links of one item, each with the item on the other end.',
    { id: uuid },
    async (a) => {
      const d = await svc.nodes.get(a.id, 0);
      return ok({ links: d.links.map((l) => linkView(l, a.id, d.refs)) });
    },
    { readOnly: true },
  );

  def(
    'get_activity',
    'What changed recently and who did it (newest first). Each row says whether the user could still undo it.',
    { since: z.string().datetime({ offset: true }).optional(), limit: z.number().int().min(1).max(100).default(20) },
    async (a) => {
      const rows = await svc.activity.list({ since: a.since, limit: a.limit });
      return ok({
        activity: rows.map((r) => ({
          id: r.id,
          at: r.at,
          actor: r.actor,
          action: r.action,
          summary: r.summary,
          where: r.where,
          targetId: r.targetId,
          undoable: r.undoable,
        })),
      });
    },
    { readOnly: true },
  );

  def(
    'list_suggestions',
    'The review queue (default: pending): what agents proposed and the user has not decided yet.',
    { state: suggestionState.default('pending') },
    async (a) => {
      const r = await svc.suggestions.list(a.state);
      return ok({
        pendingCount: r.pendingCount,
        suggestions: r.suggestions.slice(0, 50).map((s) => ({
          id: s.id,
          title: s.title,
          reason: s.reason,
          by: s.createdBy,
          state: s.state,
          sourceRef: s.sourceRef,
          op: s.op,
          ...(s.revision ? { revision: s.revision.state } : {}),
          createdAt: s.createdAt,
        })),
      });
    },
    { readOnly: true },
  );

  def(
    'get_world',
    'The island map: areas and districts with counts and positions. Pass ids (places/districts/areas) to get their places, pins and landmarks too.',
    { ids: z.array(uuid).max(50).optional() },
    async (a) => {
      const w = await svc.world.get();
      const want = a.ids ? new Set(a.ids) : null;
      const kids = new Set<string>();
      if (want) for (const p of w.places) if (want.has(p.id) || (p.parentId && want.has(p.parentId))) kids.add(p.id);
      const places = w.places.filter((p) => (want ? kids.has(p.id) : p.kind !== 'place'));
      const view = (p: (typeof w.places)[number]) => ({
        id: p.id,
        kind: p.kind,
        name: p.name,
        subtitle: p.subtitle,
        parentId: p.parentId,
        address: p.address,
        x: p.x,
        z: p.z,
        scene: p.scene,
        kit: p.kit,
        counts: p.counts,
        subtree: p.subtree,
        recent: want ? p.recent.map((r) => ({ id: r.id, title: r.title, snippet: r.snippet, type: r.type })) : undefined,
      });
      return ok({
        counts: w.counts,
        places: places.map(view),
        pins: want
          ? w.pins
              .filter((p) => kids.has(p.placeId))
              .map((p) => ({ id: p.id, placeId: p.placeId, title: p.title, type: p.type, done: p.done }))
          : undefined,
        landmarks: want ? w.landmarks.filter((l) => want.has(l.ownerId) || kids.has(l.ownerId)) : undefined,
        links: want ? w.links.filter((l) => kids.has(l.from) || kids.has(l.to)) : undefined,
      });
    },
    { readOnly: true },
  );

  def(
    'get_style_guide',
    'The world style guide (STYLE.md): read it before building a custom 3D asset.',
    {},
    async () => {
      const path = opts.styleGuidePath ?? resolve(here, '../../../../packages/world/STYLE.md');
      try {
        return ok({ markdown: await readFile(path, 'utf8') }, Infinity);
      } catch {
        return fail('not_found: the style guide is not available on this server');
      }
    },
    { readOnly: true },
  );

  def(
    'find_sources',
    'Which items and suggestions already came from these sources. A ref is `<tool>:<sessionId>`, e.g. `canvas:assignment:123` or `codex:<session id>`. Check before proposing anything from Canvas or an imported chat, so nothing is proposed twice (dismissed suggestions count too).',
    { refs: z.array(z.string().min(3).max(220)).min(1).max(200) },
    async (a) => ok({ matches: await svc.sources.find(a.refs) }),
    { readOnly: true },
  );

  def(
    'read_attachment',
    'Read the extracted text of an attachment (PDF text layer, docx, txt/md/csv/json, or the description and visible text an agent wrote for an image/video/scanned PDF). Never the whole file: at most about 14k characters per call. pages is "3" or "2-4" (PDFs); when next is not null, call again with cursor=next for the following part. Images and videos return their description and metadata only.',
    {
      id: uuid.describe('The attachment id (listed by get_node / get_context, or in a search hit)'),
      pages: z.string().regex(/^\d{1,5}(-\d{1,5})?$/).optional().describe('Page or range, e.g. "2" or "2-4"'),
      cursor: z.number().int().min(0).optional().describe('Continue from this chunk (the previous reply\'s next)'),
    },
    async (a) => {
      const m = a.pages ? /^(\d+)(?:-(\d+))?$/.exec(a.pages) : null;
      const fromPage = m ? Number(m[1]) : undefined;
      const toPage = m ? Number(m[2] ?? m[1]) : undefined;
      if (fromPage !== undefined && toPage !== undefined && toPage < fromPage) return fail('invalid: pages must be like "2" or "2-4"');
      const r = await svc.attachments.read(a.id, { fromPage, toPage, cursor: a.cursor, maxChars: READ_CHARS });
      const att = r.attachment;
      // the description itself is returned separately; everything else is the text
      const chunks = r.chunks.filter((c) => !(c.source === 'describe' && c.page === null && c.text === att.description));
      let lastPage: number | null | undefined;
      const text = chunks
        .map((c) => {
          const head = c.page !== null && c.page !== lastPage ? `[page ${c.page}]\n` : '';
          lastPage = c.page;
          return head + c.text;
        })
        .join('\n\n');
      const pages = [...new Set(chunks.map((c) => c.page).filter((p): p is number => p !== null))];
      const notes: string[] = [];
      if (att.textStatus === 'pending') notes.push('Text extraction is still running: try again in a minute.');
      if (att.textStatus === 'failed') notes.push('Text could not be extracted from this file.');
      if (att.describeStatus === 'pending') notes.push('No description yet: the describe job has not reached this file.');
      if (att.kind === 'video') notes.push('Videos have no speech transcription: only a description from a few frames.');
      if (att.kind === 'audio') notes.push('Audio is not transcribed.');
      if (!text && !att.description && !notes.length) notes.push(att.pageCount && fromPage ? 'No text on those pages.' : 'This file has no readable text.');
      return ok({
        attachment: attachmentView(att),
        node: att.nodeId,
        description: att.description ?? undefined,
        text: text || undefined,
        pages: pages.length ? pages : undefined,
        totalChunks: r.totalChunks,
        next: r.next ?? null,
        truncated: r.next !== null ? true : undefined,
        note: notes.length ? notes.join(' ') : undefined,
      });
    },
    { readOnly: true },
  );

  def(
    'list_summary_candidates',
    'Projects, areas, districts and places that hold something and have no summary yet or changed since their last one (deepest first, so a parent summary can use its children). Read-only; write with set_summary.',
    { limit: z.number().int().min(1).max(50).default(15) },
    async (a) => ok({ candidates: await svc.context.summaryCandidates(a.limit) }),
    { readOnly: true },
  );

  /* ------------------------------------------------------------------ write tools */

  def(
    'create_node',
    'Create a note, task, project, idea, decision or someday item (kind) under a parent (parentId; required except for areas). Notes, tasks and ideas go in a PLACE (the most specific category: a class, a project), never directly in an area or district. When the place does not exist yet, pass home instead of parentId: {kind:"area", title:"<area>", district:"<district>", place:"<place>"}; missing levels are made (once, reusing existing ones by name). locations: where it lives ([{kind: folder|file|url, value, label?}], e.g. a project’s repo folder). Use this for what the user asked you to add; propose anything you found on your own.',
    { ...createNodeInput.shape, ...reasonArgs },
    async ({ reason, source, ...node }) =>
      write({ op: 'create_node', node }, { reason, source }, async () => mutation(await svc.nodes.create(node, actor))),
  );

  def(
    'update_node',
    'Edit an item: title, bodyMd (full replacement text), status, priority 0-3, dueAt, dueAllDay, reminders, revisitAt, locations. Reminders (tasks only): minutes before the due time, at most 2, e.g. [0, 1440] = at the time and 1 day before; all-day dues take whole days (multiples of 1440). A task given a due date with no reminders gets the user’s default reminders; [] means none. They are sent as phone notifications. Only the fields you pass change; the old text is kept as a revision. Locations (where it lives: kind folder|file on the user’s Windows PC as a drive path like C:\\Users\\me\\Music\\track1, or url https://...; optional short label): addLocations appends (duplicates skipped); locations replaces the whole list (keep an entry by passing its id; [] clears). Set them when the user asks; propose them when you found the folder yourself.',
    {
      id: uuid,
      title: z.string().trim().min(1).max(300).optional(),
      bodyMd: z.string().max(200_000).optional(),
      status: nodeStatus.nullable().optional(),
      priority: z.number().int().min(0).max(3).optional(),
      dueAt: dueInput.nullable().optional(),
      dueAllDay: z.boolean().optional().describe('The due is a date with no time of day (set by itself when dueAt is just YYYY-MM-DD; pass false when you give an all-day due a time)'),
      reminders: reminderList.optional().describe('Minutes before the due time, at most 2 ([] = none)'),
      revisitAt: z.string().datetime({ offset: true }).nullable().optional(),
      slot: z.string().max(64).nullable().optional(),
      locations: z.array(locationArg).max(MAX_LOCATIONS).optional().describe('The whole new list of locations (replaces the old one)'),
      addLocations: z.array(locationArg).max(MAX_LOCATIONS).optional().describe('Locations to add to the current list'),
      ...reasonArgs,
    },
    async ({ id, reason, source, addLocations, ...patch }) => {
      if (addLocations?.length) {
        const cur = (await svc.nodes.get(id, 0)).node.locations ?? [];
        patch.locations = [...(patch.locations ?? cur), ...addLocations];
      }
      // checked here so a bad path fails the call (and never sits in the review queue)
      const parsed = updateNodeInput.safeParse(patch);
      if (!parsed.success) return fail(`invalid: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
      return write({ op: 'update_node', id, patch }, { reason, source }, async () =>
        mutation(await svc.nodes.update(id, patch, actor)),
      );
    },
  );

  def(
    'move_node',
    'Move an item to another parent (parentId). Areas, districts and places do not move on their own: moving one (or setting its map x/z) becomes a suggestion for the user, unless this is a full-scope token AND the user asked for this move (set userAsked: true).',
    {
      id: uuid,
      ...moveNodeInput.shape,
      userAsked: z.boolean().optional().describe('True only if the user asked for this exact move of a place/district/area.'),
      ...reasonArgs,
    },
    async ({ id, reason, source, userAsked, ...move }) => {
      const kind = (await svc.nodes.get(id, 0)).node.kind;
      const isPlace = kind === 'area' || kind === 'district' || kind === 'place';
      if (isPlace && !(userAsked && !proposeOnly)) {
        // places never move on an agent's own initiative: the user approves it in the tray
        return answer(await svc.suggestions.proposeFiltered({ op: { op: 'move_node', id, move }, reason: reason?.trim() || `Proposed by ${actor}`, sourceRef: source ?? null }, actor));
      }
      return write({ op: 'move_node', id, move }, { reason, source }, async () => mutation(await svc.nodes.move(id, move, actor)));
    },
  );

  def(
    'set_status',
    'Set a task or project status: open, done or archived.',
    { id: uuid, status: nodeStatus, ...reasonArgs },
    async ({ id, status, reason, source }) =>
      write({ op: 'update_node', id, patch: { status } }, { reason, source }, async () =>
        mutation(await svc.nodes.update(id, { status }, actor)),
      ),
  );

  def(
    'link',
    'Link two items (related, supports, part_of, blocks, mentions) with a short reason. An identical live link is not duplicated.',
    { ...createLinkInput.shape },
    async (l) =>
      write({ op: 'link', link: l }, { reason: l.reason ?? undefined }, async () => {
        const r = await svc.links.create(l, actor);
        return { ok: true, linkId: r.link.id, created: r.created, activityId: r.activityId };
      }),
  );

  def(
    'unlink',
    'Remove a link by its id (see get_links).',
    { linkId: uuid, ...reasonArgs },
    async ({ linkId, reason, source }) =>
      write({ op: 'unlink', id: linkId }, { reason, source }, async () => {
        const r = await svc.links.delete(linkId, actor);
        return { ok: true, linkId: r.link.id, activityId: r.activityId };
      }),
  );

  def(
    'merge_nodes',
    'Merge duplicates: children, links and sources move to `keep`, the others go to the trash. Undoable.',
    { keep: uuid, merge: z.array(uuid).min(1).max(50), ...reasonArgs },
    async ({ keep, merge, reason, source }) =>
      write({ op: 'merge', keep, merge }, { reason, source }, async () => {
        const r = await svc.nodes.merge({ keep, merge }, actor);
        return { ok: true, keep: r.node.id, merged: r.merged, activityId: r.activityId };
      }),
    { destructive: true },
  );

  def(
    'delete_node',
    'Move an item (and everything under it) to the trash. Reversible with restore_node.',
    { id: uuid, ...reasonArgs },
    async ({ id, reason, source }) =>
      write({ op: 'delete_node', id }, { reason, source }, async () => mutation(await svc.nodes.delete(id, actor))),
    { destructive: true },
  );

  def(
    'restore_node',
    'Bring a trashed item back, with exactly what was deleted along with it.',
    { id: uuid, ...reasonArgs },
    async ({ id, reason, source }) =>
      write({ op: 'restore_node', id }, { reason, source }, async () => mutation(await svc.nodes.restore(id, actor))),
  );

  def(
    'purge_node',
    "PERMANENTLY delete a trashed item. Cannot be undone. Only on the user's explicit instruction; needs confirm: true. Full-scope tokens only.",
    { id: uuid, confirm: z.literal(true) },
    async ({ id }) => {
      if (proposeOnly) return fullOnly('purge_node');
      if (who.purge === false)
        return fail('forbidden: purge_node needs the user to ask for a permanent delete in this message (say "purge" or "delete permanently"). Use delete_node (soft, undoable) instead.');
      const r = await svc.nodes.purge(id, actor);
      return ok({ ok: true, purged: r.purged.length, activityId: r.activityId });
    },
    { destructive: true },
  );

  def(
    'bulk_apply',
    'Apply several operations in ONE transaction: all succeed or none do. ops use the same shapes as propose (create_node, update_node, move_node, link, unlink, merge, delete_node, restore_node). Give new nodes an id so later ops can refer to them. Propose-only tokens get one suggestion per op instead.',
    { ops: z.array(directOp).min(1).max(100) },
    async ({ ops }) => {
      if (proposeOnly) {
        const made = [];
        for (const op of ops) {
          const why = await misplaced(op);
          if (why) return fail(`${why} (op ${made.length + 1}; nothing after it was proposed)`);
        }
        for (const op of ops) made.push(await propose(op, `Proposed by ${actor} (batch of ${ops.length})`, null));
        const kept = made.flatMap((r) => (r.suggestion ? [r.suggestion] : []));
        return ok({
          proposed: true,
          suggestionIds: kept.map((s) => s.id),
          ...(kept.length < made.length ? { dropped: made.length - kept.length } : {}),
          note: 'Propose-only token: saved as suggestions, nothing changed yet.',
        });
      }
      const r = await svc.ops.bulk({ ops }, actor);
      return ok({ ok: true, applied: r.results.length, results: r.results });
    },
    { destructive: true },
  );

  def(
    'propose',
    'Suggest a change for the user to approve in the tray. Use this for everything you found on your own (links, merges, new tasks, moves, cleanups). op is one of create_node, update_node, move_node, link, unlink, merge, delete_node, restore_node (or set_rules, only for the weekly rules tuner); reason is shown to the user. The server refuses a proposal the user already dismissed in the last 90 days, and an update built on a memory older than the item\'s last edit: you then get proposed:false and the reason. Propose only big things (projects, the user’s own to-dos, someday ideas; never decisions or implementation notes). A proposed note/task/idea must land in a PLACE (the most specific category), never loose in an area or district: give op.node.parentId of a place, or op.node.home = {kind:"area", title, district, place} when levels are missing (approving makes them once, reusing existing ones by name). A new project is a place: kind "place" with home {kind:"area", title:"Projects", district:"<theme, e.g. Software>"}; for an existing project propose update_node of its place (status + next step) instead of a duplicate.',
    { op: suggestionOp, reason: z.string().trim().min(1).max(500), source: z.string().max(300).optional() },
    async ({ op, reason, source }) => answer(await propose(op, reason, source ?? null)),
  );

  def(
    'withdraw_suggestion',
    'Take back a pending suggestion that you (this token) proposed, e.g. one put in the wrong place. It is removed from the tray. Any scope; only your own pending suggestions.',
    { id: uuid },
    async ({ id }) => ok(await svc.suggestions.withdraw(id, actor)),
  );

  def(
    'resolve_suggestion',
    'Approve (applies the stored operation) or dismiss a pending suggestion. Only when the user told you to. Full-scope tokens only.',
    { id: uuid, action: z.enum(['approve', 'dismiss']) },
    async ({ id, action }) => {
      if (proposeOnly) return fullOnly('resolve_suggestion');
      const r =
        action === 'approve' ? await svc.suggestions.approve(id, actor) : await svc.suggestions.dismiss(id, actor);
      return ok({ ok: true, state: r.suggestion.state, title: r.suggestion.title, activityId: r.activityId });
    },
  );

  /* ------------------------------------------------------------------ suggestion rules (any scope; the weekly tuner and its revisions) */

  def(
    'get_rules',
    'The suggestion rules the user approved: short plain rules learned from what they approved and dismissed. Pass job (extract = chat imports, canvas, links) to get only the rules that apply to that job. Add them to your own judgment as constraints. Also tells whether a rules proposal is waiting.',
    { job: z.enum(RULE_JOBS).optional() },
    async ({ job }) => {
      const a = await svc.rules.active();
      const state = await svc.rules.state();
      return ok({
        version: a.version,
        rules: (job && job !== 'all' ? rulesForJob(a.rules, job) : a.rules).map((r) => ({ id: r.id, text: r.text, applies: r.applies, origin: r.origin })),
        pendingProposal: state.pendingSuggestionId,
      });
    },
    { readOnly: true },
  );

  def(
    'get_tuning_inputs',
    'For the weekly rules tuner: the active rules, how many decisions are new since the last rules version, approval rates by source, the newest 200 approved or dismissed suggestions (with their ids, to cite as evidence), and changes the user dismissed before.',
    {},
    async () => ok(await svc.rules.tuningInputs(), 120_000),
    { readOnly: true },
  );

  def(
    'get_drop_counts',
    'How many proposals the server refused since a time (the user had dismissed the same thing in the last 90 days, or it restated an older status).',
    { since: z.string().datetime({ offset: true }) },
    async ({ since }) => ok(await svc.rules.dropCounts(new Date(since))),
    { readOnly: true },
  );

  def(
    'claim_revision',
    'For the rules tuner: take the oldest rules proposal the user sent a message about (it shows as "revising" until you answer). Returns the proposal, the thread, the active rules and the decisions the proposal cites; or { none: true }. Answer with revise_suggestion; if you cannot, release_revision or fail_revision.',
    {},
    async () => {
      const r = await svc.tuning.claim(actor);
      if (!r) return ok({ none: true });
      const op = r.suggestion.op;
      const cited = op.op === 'set_rules' ? [...new Set(op.changes.flatMap((c) => c.evidence))] : [];
      return ok(
        {
          suggestionId: r.suggestion.id,
          title: r.suggestion.title,
          proposal: op,
          thread: r.suggestion.thread,
          activeRules: r.active,
          evidence: await svc.rules.decisionsByIds(cited),
        },
        60_000,
      );
    },
  );

  def(
    'revise_suggestion',
    'Answer a Propose message: replace YOUR OWN pending rules proposal with a revised one (op = the whole new set_rules op, built on the active rules: baseVersion = the active version, rules = the full new list, changes = every difference from the active rules) and reply to the user in at most 3 sentences: what you changed, and anything you did not do and why. A change the user asked for has source "message" and needs no decisions; any other change needs 3 cited decisions. Rules the user wrote or asked for are only changed when the user asks. You may push back once, but never ignore the message.',
    { id: uuid, op: setRulesOp, reply: z.string().trim().min(1).max(700) },
    async ({ id, op, reply }) => {
      const s = await svc.tuning.revise(id, op, reply, actor);
      return ok({ ok: true, title: s.title, changes: s.op.op === 'set_rules' ? s.op.changes.length : 0 });
    },
  );

  def(
    'release_revision',
    'For the rules tuner: give back a revision you claimed without answering (a usage limit): it waits in the queue, not before "until", with a note the user sees.',
    { id: uuid, until: z.string().datetime({ offset: true }).optional(), note: z.string().max(300).optional() },
    async ({ id, until, note }) => {
      await svc.tuning.release(id, { until: until ? new Date(until) : null, note: note ?? null }, actor);
      return ok({ ok: true });
    },
  );

  def(
    'fail_revision',
    'For the rules tuner: report that you could not revise a proposal you claimed. The user sees the note and can try again.',
    { id: uuid, error: z.string().min(1).max(300) },
    async ({ id, error }) => {
      await svc.tuning.fail(id, error, actor);
      return ok({ ok: true });
    },
  );

  /* ------------------------------------------------------------------ summaries + descriptions (any scope) */

  def(
    'set_summary',
    'Write the short summary (at most about 150 words) of a project, area, district or place: what it holds, what is current, what matters. Applied directly for any token: a summary is derived from what is already there, so it makes no suggestion, no activity row and no revision. Never put new facts in it.',
    { id: uuid, summary: z.string().trim().min(1).max(1200) },
    async (a) => ok({ ok: true, ...(await svc.nodes.setSummary(a.id, a.summary, actor)) }),
  );

  def(
    'list_describe_jobs',
    'Attachments waiting for a description: images, videos and PDFs without a text layer (oldest first).',
    { limit: z.number().int().min(1).max(50).default(10) },
    async (a) =>
      ok({
        jobs: (await svc.attachments.describeQueue(a.limit)).map((j) => ({
          id: j.id,
          nodeId: j.nodeId,
          filename: j.filename,
          mime: j.mime,
          kind: j.kind,
          size: j.size,
          pageCount: j.pageCount,
        })),
      }),
    { readOnly: true },
  );
  def(
    'submit_description',
    'Store what you saw in an attachment: description (at most 80 words) and any visible text (OCR). For a scanned PDF pass pages [{page, text}] with the text of each page. This makes the file searchable.',
    {
      id: uuid,
      description: z.string().trim().min(1).max(1200),
      text: z.string().max(40_000).optional().describe('Visible text in an image or video frames'),
      pages: z.array(z.object({ page: z.number().int().min(1), text: z.string().max(20_000) })).max(40).optional(),
    },
    async (a) => {
      const r = await svc.attachments.submitDescription(a.id, { description: a.description, text: a.text, pages: a.pages }, actor);
      return ok({ ok: true, id: r.id, describeStatus: r.describeStatus });
    },
  );
  def(
    'fail_describe',
    'Report that you could not describe an attachment (unreadable, too large, a corrupt file). It will not be offered again.',
    { id: uuid, error: z.string().max(500).optional() },
    async (a) => {
      const r = await svc.attachments.failDescription(a.id, actor);
      return ok({ ok: true, id: r.id, describeStatus: r.describeStatus });
    },
  );

  /* ------------------------------------------------------------------ asset tools (any scope) */

  def(
    'list_asset_jobs',
    'Custom-model jobs for the agent runner (default: queued).',
    { status: z.enum(['queued', 'claimed', 'done', 'failed']).default('queued') },
    async (a) => ok({ jobs: await svc.assets.listJobs(a.status) }),
    { readOnly: true },
  );
  def(
    'claim_asset_job',
    'Claim the oldest queued asset job (or a given job_id). Returns null when nothing is queued.',
    { job_id: uuid.optional() },
    async (a) => ok({ job: await svc.assets.claim(actor, a.job_id) }),
  );
  def(
    'submit_asset',
    'Submit the finished model for a job you claimed: a .glb and a preview PNG, both base64.',
    { job_id: uuid, glb_base64: z.string().min(8), preview_png_base64: z.string().min(8) },
    async (a) => {
      const glb = Buffer.from(a.glb_base64, 'base64');
      const png = Buffer.from(a.preview_png_base64, 'base64');
      if (glb.length > 20 * 1024 * 1024 || glb.subarray(0, 4).toString('latin1') !== 'glTF')
        return fail('invalid: glb_base64 is not a binary glTF (.glb) file under 20 MB');
      if (png.length > 5 * 1024 * 1024 || png.subarray(1, 4).toString('latin1') !== 'PNG')
        return fail('invalid: preview_png_base64 is not a PNG under 5 MB');
      const written: string[] = [];
      try {
        const r = await svc.assets.submit(a.job_id, actor, async (assetId) => {
          await mkdir(opts.assetsDir, { recursive: true });
          const glbFile = join(opts.assetsDir, `${assetId}.glb`);
          const pngFile = join(opts.assetsDir, `${assetId}.png`);
          written.push(glbFile, pngFile);
          await writeFile(glbFile, glb);
          await writeFile(pngFile, png);
          return { glbPath: `assets/${assetId}.glb`, previewPath: `assets/${assetId}.png` };
        });
        return ok({ ok: true, assetId: r.assetId });
      } catch (e) {
        await Promise.all(written.map((f) => unlink(f).catch(() => {})));
        throw e;
      }
    },
  );
  def(
    'release_asset_job',
    'Give back a job you claimed without counting the attempt (you hit a usage limit or were interrupted). It goes back to the queue.',
    { job_id: uuid },
    async (a) => ok({ job: await svc.assets.release(a.job_id, actor) }),
  );
  def(
    'fail_asset_job',
    'Report that you could not build the model for a job you claimed. The first failure re-queues it; the second leaves the placeholder.',
    { job_id: uuid, error: z.string().min(1).max(500) },
    async (a) => ok({ job: await svc.assets.fail(a.job_id, a.error, actor) }),
  );
  def(
    'retry_asset_job',
    'Put a failed asset job back in the queue with fresh attempts (its last error is kept as feedback). auto=true is the runner retrying on its own: those are capped; without auto it always re-queues.',
    { job_id: uuid, auto: z.boolean().default(false) },
    async (a) => ok({ job: await svc.assets.retry(a.job_id, { auto: a.auto }) }),
  );

  return server;
}

/** Cap on the text one read_attachment call returns (the reply as a whole stays under MCP_MAX_CHARS). */
const READ_CHARS = 14_000;

/** An attachment as an agent sees it listed: what it is, how big, and what it shows; never its content. */
function attachmentView(a: {
  id: string;
  filename: string;
  mime: string;
  kind: string;
  size: number;
  pageCount: number | null;
  description: string | null;
  textStatus: string;
  describeStatus: string;
}) {
  return {
    id: a.id,
    filename: a.filename,
    mime: a.mime,
    size: a.size,
    pages: a.pageCount ?? undefined,
    description: a.description ? cut(a.description, 240) : undefined,
    text: a.textStatus === 'done' ? 'readable' : a.textStatus === 'pending' ? 'extracting' : a.textStatus === 'failed' ? 'failed' : undefined,
    describe: a.describeStatus === 'pending' ? 'pending' : a.describeStatus === 'failed' ? 'failed' : undefined,
  };
}

function linkView(
  l: { id: string; src: string; dst: string; kind: string; reason: string | null },
  me: string,
  refs: Record<string, { id: string; kind: string; title: string; breadcrumb: Crumb[] }>,
) {
  const out = l.src === me;
  const o = refs[out ? l.dst : l.src];
  return {
    id: l.id,
    kind: l.kind,
    reason: l.reason,
    direction: out ? 'out' : 'in',
    other: o ? { id: o.id, kind: o.kind, title: o.title, where: where(o.breadcrumb) } : { id: out ? l.dst : l.src },
  };
}
