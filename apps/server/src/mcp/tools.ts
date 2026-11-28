// The MCP tools. Everything goes through the shared services (packages/core), never SQL, so a write by an
// agent is validated, revisioned, logged (actor = token name), undoable and pushed to the open map like any
// other. Scope `propose` turns every write into a suggestion the user approves in the tray.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  AtlasError,
  createLinkInput,
  createNodeInput,
  moveNodeInput,
  nodeKind,
  nodeStatus,
  suggestionOp,
  suggestionState,
  type Crumb,
  type Services,
  type SuggestionOp,
  type TokenPrincipal,
} from '@atlas/core';

const uuid = z.string().uuid();
const where = (c: Crumb[]) => (c.length ? c.map((x) => x.title).join(' › ') : null);

const GUIDE = `Atlas is the user's private second brain: an island map whose places hold notes, tasks and decisions.
Rules for agents:
- Do what the user asked for directly (create_node, update_node, set_status, link, move_node...).
- Anything you discovered on your own (a link you noticed, a merge, a cleanup, a task you think is missing) goes through propose, never as a direct write.
- Search or get_context before you write, cite node ids when you answer, and prefer update_node over creating duplicates.
- Deletes are soft (restore_node undoes them). purge_node is permanent and needs the user's explicit say-so.`;

const here = dirname(fileURLToPath(import.meta.url));

export interface McpOptions {
  assetsDir: string;
  /** Overrides where STYLE.md is read from (default: packages/world/STYLE.md in the repo). */
  styleGuidePath?: string;
}

type Result = { content: { type: 'text'; text: string }[]; isError?: boolean };
const ok = (data: unknown): Result => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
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

  /** A write: applied for `full` tokens, saved as a suggestion for `propose` tokens. */
  async function write(op: SuggestionOp, extra: { reason?: string; source?: string }, direct: () => Promise<unknown>) {
    if (proposeOnly) {
      const s = await svc.suggestions.propose(
        { op, reason: extra.reason?.trim() || `Proposed by ${actor}`, sourceRef: extra.source ?? null },
        actor,
      );
      return proposed(s);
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
          updatedAt: r.updatedAt,
        })),
      });
    },
    { readOnly: true },
  );

  def(
    'get_node',
    'One item with its full text, breadcrumb, children (titles only), links and sources. depth 0..3 controls how many levels of children.',
    { id: uuid, depth: z.number().int().min(0).max(3).default(1) },
    async (a) => {
      const d = await svc.nodes.get(a.id, a.depth);
      return ok({
        node: {
          ...slimNode(d.node),
          bodyMd: d.node.bodyMd,
          priority: d.node.priority,
          dueAt: d.node.dueAt,
          updatedAt: d.node.updatedAt,
          createdBy: d.node.createdBy,
          deleted: !!d.node.deletedAt,
        },
        where: where(d.breadcrumb),
        address: d.place?.address ?? undefined,
        children: d.children.slice(0, 60).map((c) => ({ ...slimNode(c), updatedAt: c.updatedAt })),
        links: d.links.map((l) => linkView(l, a.id, d.refs)),
        sources: d.sources.map((s) => ({
          tool: s.tool,
          sessionId: s.sessionId,
          url: s.url,
          excerpt: s.excerpt.slice(0, 300),
          at: s.at,
        })),
      });
    },
    { readOnly: true },
  );

  def(
    'get_context',
    'Everything needed to pick a project/place up: goal, open tasks, recent notes and decisions, links, sources. Marks what is current vs historical. Pass an id or a project name.',
    { id: uuid.optional(), project: z.string().max(200).optional() },
    async (a) => ok(await svc.context.get(a)),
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
        return ok({ markdown: await readFile(path, 'utf8') });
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

  /* ------------------------------------------------------------------ write tools */

  def(
    'create_node',
    'Create a note, task, project, idea, decision or someday item (kind) under a parent (parentId; required except for areas). Use this for what the user asked you to add; propose anything you found on your own.',
    { ...createNodeInput.shape, ...reasonArgs },
    async ({ reason, source, ...node }) =>
      write({ op: 'create_node', node }, { reason, source }, async () => mutation(await svc.nodes.create(node, actor))),
  );

  def(
    'update_node',
    'Edit an item: title, bodyMd (full replacement text), status, priority 0-3, dueAt, revisitAt. Only the fields you pass change; the old text is kept as a revision.',
    {
      id: uuid,
      title: z.string().trim().min(1).max(300).optional(),
      bodyMd: z.string().max(200_000).optional(),
      status: nodeStatus.nullable().optional(),
      priority: z.number().int().min(0).max(3).optional(),
      dueAt: z.string().datetime({ offset: true }).nullable().optional(),
      revisitAt: z.string().datetime({ offset: true }).nullable().optional(),
      slot: z.string().max(64).nullable().optional(),
      ...reasonArgs,
    },
    async ({ id, reason, source, ...patch }) =>
      write({ op: 'update_node', id, patch }, { reason, source }, async () =>
        mutation(await svc.nodes.update(id, patch, actor)),
      ),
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
        const s = await svc.suggestions.propose({ op: { op: 'move_node', id, move }, reason: reason?.trim() || `Proposed by ${actor}`, sourceRef: source ?? null }, actor);
        return proposed(s);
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
      const r = await svc.nodes.purge(id, actor);
      return ok({ ok: true, purged: r.purged.length, activityId: r.activityId });
    },
    { destructive: true },
  );

  def(
    'bulk_apply',
    'Apply several operations in ONE transaction: all succeed or none do. ops use the same shapes as propose (create_node, update_node, move_node, link, unlink, merge, delete_node, restore_node). Give new nodes an id so later ops can refer to them. Propose-only tokens get one suggestion per op instead.',
    { ops: z.array(suggestionOp).min(1).max(100) },
    async ({ ops }) => {
      if (proposeOnly) {
        const made = [];
        for (const op of ops)
          made.push(await svc.suggestions.propose({ op, reason: `Proposed by ${actor} (batch of ${ops.length})` }, actor));
        return ok({
          proposed: true,
          suggestionIds: made.map((s) => s.id),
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
    'Suggest a change for the user to approve in the tray. Use this for everything you found on your own (links, merges, new tasks, moves, cleanups). op is one of create_node, update_node, move_node, link, unlink, merge, delete_node, restore_node; reason is shown to the user.',
    { op: suggestionOp, reason: z.string().trim().min(1).max(500), source: z.string().max(300).optional() },
    async ({ op, reason, source }) =>
      proposed(await svc.suggestions.propose({ op, reason, sourceRef: source ?? null }, actor)),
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

  return server;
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
