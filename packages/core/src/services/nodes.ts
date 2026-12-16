// Node writes and reads. Each write: validate -> write -> revision -> activity(+undo) -> events, in one
// transaction (see `transact`). The `*Tx` functions compose inside a larger transaction (sync, approve).
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { assetJobs, attachments, landmarks, links, nodes, places, revisions, sources } from '../db/schema';
import { attachmentCounts, attachmentOut, listAttachments, removeFiles } from './attachments';
import { KIT, inBounds, kitFor } from '../placement';
import { MAX_LOCATIONS } from '../api/locations';
import { AREA_GROW_R, autoSpot, fitSpot, loadMap, loadTerrain, newPlaceRadius, type Terrain } from './placing';
import { groupIds, shiftGroup } from './groupMove';
import { applyKnownLandmarksTx } from './known';
import {
  createNodeInput,
  locationInput,
  locationPatch,
  moveNodeInput,
  updateNodeInput,
  mergeNodesInput,
  type MergeResult,
  type MutationResult,
  type NodeDetail,
  type NodeList,
  type Revision,
  type Source,
  type Node,
} from '../api/contract';
import {
  KIND_LABEL,
  KIND_NOUN,
  badRequest,
  conflict,
  idList,
  isPlaceKind,
  linkOut,
  nodeOut,
  notFound,
  parseInput,
  placeOut,
  quote,
  slugify,
  toJson,
  transact,
  type Ctx,
  type Exec,
  type NodeRow,
  type PlaceRow,
  type TxCtx,
} from './core';
import { purgeNodeTx } from './purge';
import { resolveDue, skipPassedTx } from './reminders';
import { crumbsFor, isWithin, loadNodes, refsFor, subtree, whereText } from './tree';
import { emitLink, emitNode, recordActivity, revise, type UndoStep } from './writes';

const asDate = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);

async function getRow(x: Exec, id: string): Promise<NodeRow | undefined> {
  const [r] = await x.select().from(nodes).where(eq(nodes.id, id));
  return r;
}
async function mustLive(x: Exec, id: string, what = 'Item'): Promise<NodeRow> {
  const r = await getRow(x, id);
  if (!r) throw notFound(`${what} not found`);
  if (r.deletedAt) throw conflict('deleted', `${what} is deleted. Restore it first.`);
  return r;
}
async function getPlace(x: Exec, id: string): Promise<PlaceRow | undefined> {
  const [r] = await x.select().from(places).where(eq(places.nodeId, id));
  return r;
}

async function result(x: Exec, row: NodeRow, affected: string[], activityId: string | null): Promise<MutationResult> {
  const p = await getPlace(x, row.id);
  return { node: nodeOut(row), place: p ? placeOut(p) : null, affected: affected.length ? affected : [row.id], activityId };
}

/** Parent rules: areas are roots; districts sit in areas; places in areas/districts/places; items anywhere. */
async function checkParent(x: Exec, kind: string, parentId: string | null | undefined): Promise<NodeRow | null> {
  if (kind === 'area') {
    if (parentId) throw badRequest('invalid_parent', 'An area has no parent');
    return null;
  }
  if (!parentId) throw badRequest('parent_required', 'Choose where it goes');
  const parent = await mustLive(x, parentId, 'Parent');
  if (kind === 'district' && parent.kind !== 'area') throw badRequest('invalid_parent', 'A district goes in an area');
  if (kind === 'place' && !isPlaceKind(parent.kind)) throw badRequest('invalid_parent', 'A place goes in an area or district');
  return parent;
}

async function nextSort(x: Exec, parentId: string | null): Promise<number> {
  const rows = await x.execute<{ s: number }>(
    sql`SELECT coalesce(max(sort), 0) + 1 AS s FROM nodes WHERE parent_id IS NOT DISTINCT FROM ${parentId}`,
  );
  return Number(rows[0]?.s ?? 1);
}

async function uniqueAddress(x: Exec, wanted: string): Promise<string> {
  for (let i = 1; ; i++) {
    const cand = i === 1 ? wanted : `${wanted}-${i}`;
    const hit = await x.execute(sql`SELECT 1 FROM places WHERE address = ${cand} LIMIT 1`);
    if (!hit.length) return cand;
  }
}

/* ------------------------------------------------------------------ home paths (area → district → place) */

/** Titles match after trimming, collapsing whitespace and lower-casing (the wanted title is NFKC-normalized in JS too). */
export const normalizedTitleSql = (value: SQL) => sql`lower(btrim(regexp_replace(${value}, '[[:space:]]+', ' ', 'g')))`;
export const normalizeTitle = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** The live area/district/place of that (normalized) title under `parentId` (null: a top-level area), oldest first. */
export async function findLevel(x: Exec, kind: 'area' | 'district' | 'place', parentId: string | null, title: string) {
  const [row] = await x.select({ id: nodes.id, title: nodes.title }).from(nodes).where(and(
    eq(nodes.kind, kind), parentId ? eq(nodes.parentId, parentId) : isNull(nodes.parentId), isNull(nodes.deletedAt),
    sql`${normalizedTitleSql(sql`${nodes.title}`)} = ${normalizeTitle(title)}::text`,
  )).orderBy(nodes.createdAt, nodes.id).limit(1);
  return row;
}

export interface HomePath {
  title: string;
  district?: string;
  place?: string;
}

export type PathLevel = { kind: 'area' | 'district' | 'place'; title: string; id: string | null };

/** Which levels of a home path exist right now (ids), top-down; a missing level makes every deeper one missing too. */
export async function lookupHomePath(x: Exec, home: HomePath): Promise<PathLevel[]> {
  const want: { kind: PathLevel['kind']; title: string }[] = [{ kind: 'area', title: home.title }];
  if (home.district) want.push({ kind: 'district', title: home.district });
  if (home.place) want.push({ kind: 'place', title: home.place });
  const out: PathLevel[] = [];
  let parent: string | null = null;
  let missing = false;
  for (const w of want) {
    const hit: { id: string } | undefined = missing ? undefined : await findLevel(x, w.kind, parent, w.title);
    if (!hit) missing = true;
    out.push({ ...w, id: hit?.id ?? null });
    parent = hit?.id ?? null;
  }
  return out;
}

export const HOME_LOCK = 7266007;

/**
 * Area → district → place: reuse each level by normalized title, create what is missing (new places get
 * auto-placed in their parent like any created place), under one advisory lock so two approvals for the
 * same path never make a level twice. Returns the deepest level's id.
 */
export async function resolveHomePathTx(t: TxCtx, home: HomePath): Promise<string> {
  await t.tx.execute(sql`SELECT pg_advisory_xact_lock(${HOME_LOCK})`);
  let id = (await findLevel(t.tx, 'area', null, home.title))?.id;
  id ??= (await createNodeTx(t, { kind: 'area', title: home.title.trim() })).node.id;
  for (const [kind, title] of [['district', home.district], ['place', home.place]] as const) {
    if (!title) continue;
    const hit = await findLevel(t.tx, kind, id, title);
    id = hit?.id ?? (await createNodeTx(t, { kind, title: title.trim(), parentId: id })).node.id;
  }
  return id;
}

/* ------------------------------------------------------------------ create */

export async function createNodeTx(t: TxCtx, raw: unknown): Promise<MutationResult> {
  const input = parseInput(createNodeInput, raw);
  if (input.home?.kind === 'area' && (input.home.district || input.home.place)) {
    // a home path (area → district → place): reuse what exists, make what is missing, then the item in the deepest level
    const h = input.home;
    input.parentId = await resolveHomePathTx(t, { title: h.title, district: h.district, place: isPlaceKind(input.kind) ? undefined : h.place });
  } else if (input.home && !isPlaceKind(input.kind)) {
    // a new home first (same transaction), then the item in it
    const h = input.home;
    const made = await createNodeTx(t, { kind: h.kind, title: h.title, parentId: h.kind === 'area' ? null : h.parentId, place: { ...(h.kit ? { kit: h.kit } : {}), high: h.high } });
    input.parentId = made.node.id;
  }
  const parent = await checkParent(t.tx, input.kind, input.parentId);
  const id = input.id ?? randomUUID();
  if (await getRow(t.tx, id)) throw conflict('exists', 'An item with that id already exists');

  const status = input.status !== undefined ? input.status : input.kind === 'task' ? 'open' : null;
  const due = await resolveDue(t, input.kind, null, { dueAt: input.dueAt === undefined ? undefined : asDate(input.dueAt), dueAllDay: input.dueAllDay, reminders: input.reminders });
  const [row] = await t.tx
    .insert(nodes)
    .values({
      id,
      kind: input.kind,
      title: input.title,
      bodyMd: input.bodyMd ?? '',
      status,
      priority: input.priority ?? 0,
      dueAt: due.dueAt,
      dueAllDay: due.dueAllDay,
      reminders: due.reminders,
      revisitAt: asDate(input.revisitAt),
      parentId: parent?.id ?? null,
      sort: input.sort ?? (await nextSort(t.tx, parent?.id ?? null)),
      slot: input.slot ?? null,
      locations: withLocationIds(input.locations ?? []),
      createdBy: t.actor,
      createdAt: t.now,
      updatedAt: t.now,
    })
    .returning();
  const node = row!;

  if (isPlaceKind(input.kind)) {
    const pp = input.place ?? {};
    const parentPlace = parent ? await getPlace(t.tx, parent.id) : undefined;
    let address = pp.address;
    if (address) {
      if ((await uniqueAddress(t.tx, address)) !== address) throw conflict('address_taken', 'That address is already used');
    } else address = await uniqueAddress(t.tx, slugify(input.title));
    // what it looks like: a scene, a kit piece (by its name's words), or a placeholder until an agent builds one
    const modelled = input.kind !== 'district' && !pp.scene;
    const kit = pp.kit !== undefined ? pp.kit : modelled ? kitFor(input.title) : null;
    const placeholder = modelled && !kit && pp.kit === undefined;
    const radius = pp.footprintM ?? (modelled ? newPlaceRadius(input.kind === 'area' ? 'area' : 'place') : undefined);
    let x = pp.x;
    let z = pp.z;
    let growRadiusM = pp.growRadiusM ?? (input.kind === 'area' ? AREA_GROW_R : null);
    const terrain = input.kind === 'district' ? null : loadTerrain();
    if (terrain && (x === undefined || pp.fit)) {
      const map = await loadMap(t.tx);
      const kind = input.kind === 'area' ? 'area' : 'place';
      if (x !== undefined && z !== undefined) {
        // a spot the user clicked: anywhere on the map (the land adapts), nudged clear of other things
        const s = fitSpot(terrain, map, kind, { x, z }, radius ?? 40, parent?.id);
        if (!s) throw noSpot(terrain, x, z);
        x = s.x;
        z = s.z;
      } else if (x === undefined && z === undefined) {
        const s = autoSpot(terrain, map, { kind, title: input.title, words: input.bodyMd ? [input.bodyMd.slice(0, 200)] : [], parent: parent?.id, radius: radius ?? 40, high: pp.high ?? false }, address);
        if (s) {
          x = s.x;
          z = s.z;
          growRadiusM ??= s.growRadiusM;
        }
      }
    }
    x ??= parentPlace?.x;
    z ??= parentPlace?.z;
    if (x === undefined || z === undefined) throw badRequest('needs_position', 'Give the new area a position (x, z)');
    await t.tx.insert(places).values({
      nodeId: id,
      x,
      z,
      address,
      scene: pp.scene ?? null,
      kit,
      scale: pp.scale ?? (kit && KIT[kit] ? KIT[kit].scale : null),
      growRadiusM,
      footprintM: radius ?? null,
      placedBy: t.actor,
    });
    if (placeholder) {
      await t.tx.insert(assetJobs).values({
        nodeId: id,
        spec: { name: input.title, kind: input.kind, address, footprintM: radius ?? null, brief: `A small landmark for “${input.title}” in the house style (packages/world/STYLE.md).`, styleVersion: '1' },
        createdAt: t.now,
        updatedAt: t.now,
      });
    }
    // APPROVE-SIZE: a known district (Cal Poly) gets its built-in landmark set; its area then needs no AI model
    if (input.kind === 'district') await applyKnownLandmarksTx(t, id);
  }

  if (input.sources?.length) {
    await t.tx.insert(sources).values(
      input.sources.map((s) => ({
        nodeId: id,
        tool: s.tool,
        sessionId: s.sessionId ?? null,
        path: s.path ?? null,
        excerpt: s.excerpt ?? '',
        url: s.url ?? null,
        at: s.at ? new Date(s.at) : t.now,
      })),
    );
  }

  await skipPassedTx(t, node); // a due date already in the past never fires at once
  await revise(t, node, 'create');
  const crumbs = (await crumbsFor(t.tx, [id])).get(id) ?? [];
  const act = await recordActivity(t, {
    action: 'create',
    target: node,
    summary: `added ${KIND_LABEL[node.kind] ?? 'an item'} ${quote(node.title)}`,
    where: whereText(crumbs),
    undo: [{ t: 'soft_delete_node', id }],
  });
  await emitNode(t, 'created', node);
  return result(t.tx, node, [id], act.id);
}

/* ------------------------------------------------------------------ locations */

type LocationRow = NodeRow['locations'][number];
type NewLocation = { id?: string; kind: LocationRow['kind']; value: string; label: string | null };

/** Gives every location an id (keeping the ids of ones that already exist) and drops exact duplicates. */
function withLocationIds(list: NewLocation[]): LocationRow[] {
  const seen = new Set<string>();
  const out: LocationRow[] = [];
  for (const l of list) {
    // paths are case-insensitive on Windows
    const key = `${l.kind === 'url' ? 'url' : 'path'}|${l.kind === 'url' ? l.value : l.value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id = l.id && !out.some((o) => o.id === l.id) ? l.id : randomUUID();
    out.push({ id, kind: l.kind, value: l.value, label: l.label ?? null });
  }
  return out;
}
const sameLocations = (a: LocationRow[], b: LocationRow[]) =>
  a.length === b.length && a.every((l, i) => l.id === b[i]!.id && l.kind === b[i]!.kind && l.value === b[i]!.value && (l.label ?? null) === (b[i]!.label ?? null));
const LOCATION_NOUN: Record<string, string> = { folder: 'a folder', file: 'a file', url: 'a link' };

/** What a change of the location list did, for the activity line. */
function locationSummary(before: LocationRow[], after: LocationRow[], title: string): string {
  const added = after.filter((l) => !before.some((b) => b.id === l.id));
  const removed = before.filter((l) => !after.some((a) => a.id === l.id));
  if (added.length === 1 && !removed.length) return `added ${LOCATION_NOUN[added[0]!.kind]} location to ${quote(title)}`;
  if (removed.length === 1 && !added.length) return `removed ${LOCATION_NOUN[removed[0]!.kind]} location from ${quote(title)}`;
  return `changed the locations of ${quote(title)}`;
}

export async function addLocationTx(t: TxCtx, id: string, raw: unknown): Promise<MutationResult> {
  const loc = parseInput(locationInput, raw);
  const row = await mustLive(t.tx, id);
  if (row.locations.length >= MAX_LOCATIONS) throw badRequest('too_many', `At most ${MAX_LOCATIONS} locations per item`);
  return applyPatch(t, row, { locations: [...row.locations, { ...loc, id: undefined }] }, { action: 'update', reason: 'update' });
}

export async function updateLocationTx(t: TxCtx, id: string, locId: string, raw: unknown): Promise<MutationResult> {
  const p = parseInput(locationPatch, raw);
  const row = await mustLive(t.tx, id);
  const cur = row.locations.find((l) => l.id === locId);
  if (!cur) throw notFound('Location not found');
  const next = parseInput(locationInput, { kind: p.kind ?? cur.kind, value: p.value ?? cur.value, label: p.label === undefined ? cur.label : p.label });
  return applyPatch(t, row, { locations: row.locations.map((l) => (l.id === locId ? { ...next, id: locId } : l)) }, { action: 'update', reason: 'update', summary: (_b, a) => `edited a location of ${quote(a.title)}` });
}

export async function removeLocationTx(t: TxCtx, id: string, locId: string): Promise<MutationResult> {
  const row = await mustLive(t.tx, id);
  if (!row.locations.some((l) => l.id === locId)) throw notFound('Location not found');
  return applyPatch(t, row, { locations: row.locations.filter((l) => l.id !== locId) }, { action: 'update', reason: 'update' });
}

/* ------------------------------------------------------------------ update */

interface Patch {
  title?: string;
  bodyMd?: string;
  status?: string | null;
  priority?: number;
  dueAt?: string | null;
  dueAllDay?: boolean;
  reminders?: number[];
  revisitAt?: string | null;
  sort?: number;
  slot?: string | null;
  summary?: string | null;
  locations?: NewLocation[];
}

async function applyPatch(
  t: TxCtx,
  row: NodeRow,
  patch: Patch,
  how: { action: string; reason: string; summary?: (before: NodeRow, after: NodeRow) => string },
): Promise<MutationResult> {
  const set: Partial<typeof nodes.$inferInsert> = {};
  const same = (a: Date | null, b: string | null | undefined) => (a ? a.toISOString() : null) === (b ?? null);
  if (patch.title !== undefined && patch.title !== row.title) set.title = patch.title;
  if (patch.bodyMd !== undefined && patch.bodyMd !== row.bodyMd) set.bodyMd = patch.bodyMd;
  if (patch.status !== undefined && patch.status !== row.status) set.status = patch.status;
  if (patch.priority !== undefined && patch.priority !== row.priority) set.priority = patch.priority;
  if (patch.dueAt !== undefined || patch.dueAllDay !== undefined || patch.reminders !== undefined) {
    // REMINDERS: the due date, All-day flag and reminders move together (defaults on a new due, none without a due)
    const due = await resolveDue(t, row.kind, { dueAt: row.dueAt, dueAllDay: row.dueAllDay, reminders: row.reminders }, { dueAt: patch.dueAt === undefined ? undefined : asDate(patch.dueAt), dueAllDay: patch.dueAllDay, reminders: patch.reminders });
    if ((due.dueAt?.getTime() ?? null) !== (row.dueAt?.getTime() ?? null)) set.dueAt = due.dueAt;
    if (due.dueAllDay !== row.dueAllDay) set.dueAllDay = due.dueAllDay;
    if (due.reminders.join() !== row.reminders.join()) set.reminders = due.reminders;
  }
  if (patch.revisitAt !== undefined && !same(row.revisitAt, patch.revisitAt)) set.revisitAt = asDate(patch.revisitAt);
  if (patch.sort !== undefined && patch.sort !== row.sort) set.sort = patch.sort;
  if (patch.slot !== undefined && patch.slot !== row.slot) set.slot = patch.slot;
  if (patch.summary !== undefined && patch.summary !== row.summary) {
    set.summary = patch.summary;
    set.summaryAt = patch.summary === null ? null : t.now;
  }
  if (patch.locations !== undefined) {
    const next = withLocationIds(patch.locations);
    if (next.length > MAX_LOCATIONS) throw badRequest('too_many', `At most ${MAX_LOCATIONS} locations per item`);
    if (!sameLocations(next, row.locations)) set.locations = next;
  }
  if (!Object.keys(set).length) return result(t.tx, row, [row.id], null); // nothing changed: no write

  const [after] = await t.tx
    .update(nodes)
    .set({ ...set, updatedAt: t.now })
    .where(eq(nodes.id, row.id))
    .returning();
  // REMINDERS: a changed due, reminders or a reopened task must not fire a time that has already passed
  if (set.dueAt !== undefined || set.dueAllDay !== undefined || set.reminders !== undefined || (set.status === 'open' && row.status !== 'open')) await skipPassedTx(t, after!);
  await revise(t, after!, how.reason);
  const crumbs = (await crumbsFor(t.tx, [row.id])).get(row.id) ?? [];
  const noun = KIND_NOUN[after!.kind] ?? 'item';
  let summary: string;
  if (how.summary) summary = how.summary(row, after!);
  else if (set.locations !== undefined && Object.keys(set).length === 1) summary = locationSummary(row.locations, after!.locations, after!.title);
  else if (set.status === 'done') summary = `completed ${quote(after!.title)}`;
  else if (set.status === 'open' && row.status === 'done') summary = `reopened ${quote(after!.title)}`;
  else if (set.title !== undefined) summary = `renamed ${noun} ${quote(row.title)} to ${quote(after!.title)}`;
  else summary = `edited ${noun} ${quote(after!.title)}`;
  const act = await recordActivity(t, {
    action: how.action,
    target: after!,
    summary,
    where: whereText(crumbs),
    undo: [{ t: 'node_state', row: toJson(row) }],
  });
  await emitNode(t, how.action === 'revert' ? 'reverted' : 'updated', after!);
  return result(t.tx, after!, [row.id], act.id);
}

export async function updateNodeTx(t: TxCtx, id: string, raw: unknown): Promise<MutationResult> {
  const patch = parseInput(updateNodeInput, raw);
  const row = await mustLive(t.tx, id);
  return applyPatch(t, row, patch, { action: 'update', reason: 'update' });
}

export async function revertNodeTx(t: TxCtx, id: string, revisionId: string): Promise<MutationResult> {
  const row = await mustLive(t.tx, id);
  const [rev] = await t.tx
    .select()
    .from(revisions)
    .where(and(eq(revisions.id, revisionId), eq(revisions.nodeId, id)));
  if (!rev) throw notFound('Version not found');
  const snap = rev.snapshotJson as Node;
  return applyPatch(
    t,
    row,
    {
      title: snap.title,
      bodyMd: snap.bodyMd,
      status: snap.status,
      priority: snap.priority,
      dueAt: snap.dueAt,
      // REMINDERS: revisions from before them have no such fields: leave the current ones alone
      ...(snap.dueAllDay !== undefined ? { dueAllDay: snap.dueAllDay } : {}),
      ...(snap.reminders !== undefined ? { reminders: snap.reminders } : {}),
      revisitAt: snap.revisitAt,
      slot: snap.slot,
      // revisions from before LOCATIONS have no list: leave the current one alone
      ...(snap.locations ? { locations: snap.locations } : {}),
    },
    { action: 'revert', reason: 'revert', summary: (_b, a) => `restored an earlier version of ${quote(a.title)}` },
  );
}

/* ------------------------------------------------------------------ move */

/** Why a clicked or dropped spot was refused: off the map, or (rarely) nothing free near it. */
function noSpot(t: Terrain, x: number, z: number) {
  return inBounds(t.half, x, z) ? conflict('no_room', 'That spot is full. Drop it a little further away.') : conflict('off_map', 'That’s off the map. Drop it closer to the island.');
}

export async function moveNodeTx(t: TxCtx, id: string, raw: unknown): Promise<MutationResult> {
  const input = parseInput(moveNodeInput, raw);
  const row = await mustLive(t.tx, id);
  const parent = await checkParent(t.tx, row.kind, input.parentId);
  if (parent && (await isWithin(t.tx, id, parent.id))) throw badRequest('cycle', 'Cannot move something into itself');
  if ((input.x === undefined) !== (input.z === undefined)) throw badRequest('invalid', 'Give both x and z');
  const prevPlace = await getPlace(t.tx, id);
  if (input.fit && prevPlace && input.x !== undefined && input.z !== undefined) {
    // a drop on the map: anywhere on it (sea: an island rises; a slope: a terrace), nudged clear of
    // everything but itself and what's in it
    const terrain = loadTerrain();
    if (terrain) {
      const map = await loadMap(t.tx);
      const me = map.byId.get(id);
      const mine = row.kind === 'place' ? new Set([id]) : await groupIds(t, id); // UI6: an area/district moves with everything in it
      const others = { ...map, items: map.items.filter((i) => !mine.has(i.id) && i.parent !== id) };
      const s = fitSpot(terrain, others, row.kind === 'area' ? 'area' : 'place', { x: input.x, z: input.z }, me?.radius ?? 40, row.parentId ?? undefined);
      // a district that finds no free spot of its full size still goes where it was dropped
      if (!s && !(row.kind === 'district' && inBounds(terrain.half, input.x, input.z))) throw noSpot(terrain, input.x, input.z);
      if (s) {
        input.x = s.x;
        input.z = s.z;
      }
    }
  }
  const movesOnMap = input.x !== undefined && input.z !== undefined && !!prevPlace;
  const newParent = parent?.id ?? null;
  const parentChanged = newParent !== row.parentId;
  const sortChanged = input.sort !== undefined && input.sort !== row.sort;
  const mapChanged = movesOnMap && (prevPlace!.x !== input.x || prevPlace!.z !== input.z);
  if (!parentChanged && !sortChanged && !mapChanged) return result(t.tx, row, [id], null);

  const [after] = await t.tx
    .update(nodes)
    .set({
      parentId: newParent,
      sort: input.sort ?? (parentChanged ? await nextSort(t.tx, newParent) : row.sort),
      updatedAt: t.now,
    })
    .where(eq(nodes.id, id))
    .returning();
  const undo: UndoStep[] = [{ t: 'node_state', row: toJson(row) }];
  if (mapChanged) {
    undo.push({ t: 'place_state', row: prevPlace! });
    await t.tx.update(places).set({ x: input.x!, z: input.z!, lat: null, lon: null }).where(eq(places.nodeId, id));
    // UI6 #3: an area or district takes its places, landmarks and label anchors along
    if (row.kind === 'area' || row.kind === 'district') await shiftGroup(t, id, input.x! - prevPlace!.x, input.z! - prevPlace!.z, undo);
  }
  await revise(t, after!, 'move');
  const crumbs = (await crumbsFor(t.tx, [id])).get(id) ?? [];
  const summary = parentChanged
    ? `moved ${quote(after!.title)} to ${quote(parent?.title ?? 'the top level')}`
    : mapChanged
      ? `moved ${quote(after!.title)} on the map`
      : `reordered ${quote(after!.title)}`;
  const act = await recordActivity(t, { action: 'move', target: after!, summary, where: whereText(crumbs), undo });
  await emitNode(t, 'moved', after!);
  if (mapChanged) {
    const p = (await getPlace(t.tx, id))!;
    t.events.push({ type: 'place', place: placeOut(p), node: nodeOut(after!) });
  }
  return result(t.tx, after!, [id], act.id);
}

/* ------------------------------------------------------------------ delete / restore */

export async function deleteNodeTx(t: TxCtx, id: string): Promise<MutationResult> {
  const row = await getRow(t.tx, id);
  if (!row) throw notFound();
  if (row.deletedAt) return result(t.tx, row, [id], null); // already deleted: replays are harmless
  const ids = (await subtree(t.tx, id, { liveOnly: true })).map((s) => s.id);
  const before = await loadNodes(t.tx, ids);
  const after = await t.tx
    .update(nodes)
    .set({ deletedAt: t.now, updatedAt: t.now })
    .where(inArray(nodes.id, ids))
    .returning();
  for (const r of after) await revise(t, r, 'delete');
  const crumbs = (await crumbsFor(t.tx, [id])).get(id) ?? [];
  const root = after.find((r) => r.id === id)!;
  const extra = ids.length - 1;
  const act = await recordActivity(t, {
    action: 'delete',
    target: root,
    summary: `deleted ${KIND_NOUN[root.kind] ?? 'item'} ${quote(root.title)}${extra ? ` and ${extra} ${extra === 1 ? 'item' : 'items'} under it` : ''}`,
    where: whereText(crumbs),
    undo: before.map((r) => ({ t: 'node_state' as const, row: toJson(r) })),
  });
  for (const r of [root, ...after.filter((r) => r.id !== id)]) await emitNode(t, 'deleted', r, ids);
  return result(t.tx, root, ids, act.id);
}

export async function restoreNodeTx(t: TxCtx, id: string): Promise<MutationResult> {
  const row = await getRow(t.tx, id);
  if (!row) throw notFound();
  if (!row.deletedAt) return result(t.tx, row, [id], null);
  if (row.parentId) {
    const parent = await getRow(t.tx, row.parentId);
    if (parent?.deletedAt) throw conflict('parent_deleted', 'Its parent is deleted too. Restore that first.');
  }
  const ids = (await subtree(t.tx, id, { deletedAt: row.deletedAt })).map((s) => s.id);
  const before = await loadNodes(t.tx, ids);
  const after = await t.tx
    .update(nodes)
    .set({ deletedAt: null, updatedAt: t.now })
    .where(inArray(nodes.id, ids))
    .returning();
  for (const r of after) {
    await skipPassedTx(t, r); // REMINDERS: a restored task does not fire what it missed while deleted
    await revise(t, r, 'restore');
  }
  const crumbs = (await crumbsFor(t.tx, [id])).get(id) ?? [];
  const root = after.find((r) => r.id === id)!;
  const extra = ids.length - 1;
  const act = await recordActivity(t, {
    action: 'restore',
    target: root,
    summary: `restored ${KIND_NOUN[root.kind] ?? 'item'} ${quote(root.title)}${extra ? ` and ${extra} ${extra === 1 ? 'item' : 'items'} under it` : ''}`,
    where: whereText(crumbs),
    undo: before.map((r) => ({ t: 'node_state' as const, row: toJson(r) })),
  });
  for (const r of [root, ...after.filter((r) => r.id !== id)]) await emitNode(t, 'restored', r, ids);
  return result(t.tx, root, ids, act.id);
}

/* ------------------------------------------------------------------ merge */

export async function mergeNodesTx(t: TxCtx, raw: unknown): Promise<MergeResult> {
  const input = parseInput(mergeNodesInput, raw);
  const mergeIds = [...new Set(input.merge)];
  if (mergeIds.includes(input.keep)) throw badRequest('invalid_merge', 'Cannot merge an item into itself');
  const keep = await mustLive(t.tx, input.keep, 'Item to keep');
  const merging: NodeRow[] = [];
  for (const id of mergeIds) merging.push(await mustLive(t.tx, id, 'Item to merge'));
  for (const m of merging) {
    if (isPlaceKind(m.kind) !== isPlaceKind(keep.kind)) throw badRequest('invalid_merge', 'Places only merge with places');
    if (await isWithin(t.tx, m.id, keep.id)) throw badRequest('invalid_merge', 'Cannot merge a parent into its own child');
  }

  const undo: UndoStep[] = [{ t: 'node_state', row: toJson(keep) }];
  const moved: NodeRow[] = [];
  const changedLinks: (typeof links.$inferSelect)[] = [];
  const events: (() => Promise<void>)[] = [];

  for (const m of merging) {
    // children move to the kept item
    const kids = await t.tx
      .select()
      .from(nodes)
      .where(and(eq(nodes.parentId, m.id), isNull(nodes.deletedAt)));
    for (const k of kids) {
      undo.push({ t: 'node_state', row: toJson(k) });
      const [u] = await t.tx
        .update(nodes)
        .set({ parentId: keep.id, updatedAt: t.now })
        .where(eq(nodes.id, k.id))
        .returning();
      await revise(t, u!, 'move');
      moved.push(u!);
    }
    // links re-point to the kept item (self-links and duplicates are dropped)
    const mine = await t.tx
      .select()
      .from(links)
      .where(and(isNull(links.deletedAt), sql`(${links.src} = ${m.id} OR ${links.dst} = ${m.id})`));
    for (const l of mine) {
      undo.push({ t: 'link_state', row: toJson(l) });
      const src = l.src === m.id ? keep.id : l.src;
      const dst = l.dst === m.id ? keep.id : l.dst;
      const dupe =
        src === dst ||
        (
          await t.tx
            .select({ id: links.id })
            .from(links)
            .where(
              and(
                isNull(links.deletedAt),
                eq(links.kind, l.kind),
                l.kind === 'related'
                  ? or(and(eq(links.src, src), eq(links.dst, dst)), and(eq(links.src, dst), eq(links.dst, src)))
                  : and(eq(links.src, src), eq(links.dst, dst)),
              ),
            )
        ).length > 0;
      const [u] = await t.tx
        .update(links)
        .set(dupe ? { deletedAt: t.now, updatedAt: t.now } : { src, dst, updatedAt: t.now })
        .where(eq(links.id, l.id))
        .returning();
      changedLinks.push(u!);
    }
    // sources and landmarks follow
    for (const s of await t.tx.select().from(sources).where(eq(sources.nodeId, m.id))) {
      undo.push({ t: 'source_owner', id: s.id, nodeId: m.id });
      await t.tx.update(sources).set({ nodeId: keep.id }).where(eq(sources.id, s.id));
    }
    for (const lm of await t.tx.select().from(landmarks).where(eq(landmarks.ownerId, m.id))) {
      undo.push({ t: 'landmark_owner', id: lm.id, ownerId: m.id });
      await t.tx.update(landmarks).set({ ownerId: keep.id }).where(eq(landmarks.id, lm.id));
    }
    // attachments follow
    for (const a of await t.tx.select().from(attachments).where(eq(attachments.nodeId, m.id))) {
      undo.push({ t: 'attachment_owner', id: a.id, nodeId: m.id });
      const [u] = await t.tx.update(attachments).set({ nodeId: keep.id, updatedAt: t.now }).where(eq(attachments.id, a.id)).returning();
      t.events.push({ type: 'attachment', op: 'updated', attachment: attachmentOut(u!) });
    }
    // the merged item goes to the trash
    undo.push({ t: 'node_state', row: toJson(m) });
    const [gone] = await t.tx
      .update(nodes)
      .set({ deletedAt: t.now, updatedAt: t.now })
      .where(eq(nodes.id, m.id))
      .returning();
    await revise(t, gone!, 'merge');
    events.push(() => emitNode(t, 'merged', gone!));
  }
  const [keptAfter] = await t.tx.update(nodes).set({ updatedAt: t.now }).where(eq(nodes.id, keep.id)).returning();
  await revise(t, keptAfter!, 'merge');

  const crumbs = (await crumbsFor(t.tx, [keep.id])).get(keep.id) ?? [];
  const act = await recordActivity(t, {
    action: 'merge',
    target: keptAfter!,
    summary: `merged ${merging.length} ${merging.length === 1 ? 'item' : 'items'} into ${quote(keep.title)}`,
    where: whereText(crumbs),
    undo,
  });
  for (const e of events) await e();
  for (const k of moved) await emitNode(t, 'moved', k);
  for (const l of changedLinks) emitLink(t, l.deletedAt ? 'deleted' : 'created', l);
  await emitNode(t, 'updated', keptAfter!);
  return { node: nodeOut(keptAfter!), merged: mergeIds, activityId: act.id };
}

/* ------------------------------------------------------------------ reads */

export async function getNodeDetail(x: Exec, id: string, depth = 1): Promise<NodeDetail> {
  const row = await getRow(x, id);
  if (!row) throw notFound();
  const sub = depth > 0 ? await subtree(x, id, { liveOnly: true, maxDepth: depth }) : [{ id, depth: 0 }];
  const ids = sub.map((s) => s.id);
  const rows = await loadNodes(x, ids);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const children = ids
    .filter((i) => i !== id)
    .map((i) => byId.get(i)!)
    .sort((a, b) => a.sort - b.sort || a.createdAt.getTime() - b.createdAt.getTime());

  const placeIds = rows.filter((r) => isPlaceKind(r.kind)).map((r) => r.id);
  const placeRows = placeIds.length ? await x.select().from(places).where(inArray(places.nodeId, placeIds)) : [];

  const linkRows = await x
    .select()
    .from(links)
    .where(and(isNull(links.deletedAt), sql`(${links.src} IN ${idList(ids)} OR ${links.dst} IN ${idList(ids)})`));
  const refs = await refsFor(x, [id, ...linkRows.flatMap((l) => [l.src, l.dst])]);
  const liveLinks = linkRows.filter((l) => !refs[l.src]?.deletedAt && !refs[l.dst]?.deletedAt);
  const srcRows = await x.select().from(sources).where(eq(sources.nodeId, id)).orderBy(desc(sources.at));
  const crumbs = (await crumbsFor(x, [id])).get(id) ?? [];
  const counts = await attachmentCounts(x, children.map((c) => c.id));
  return {
    node: nodeOut(row),
    place: placeRows.find((p) => p.nodeId === id) ? placeOut(placeRows.find((p) => p.nodeId === id)!) : null,
    breadcrumb: crumbs,
    children: children.map(nodeOut),
    places: placeRows.map(placeOut),
    links: liveLinks.map(linkOut),
    refs,
    sources: srcRows.map(
      (s): Source => ({
        id: s.id,
        nodeId: s.nodeId,
        tool: s.tool as Source['tool'],
        sessionId: s.sessionId,
        path: s.path,
        excerpt: s.excerpt,
        url: s.url,
        at: s.at.toISOString(),
      }),
    ),
    attachments: await listAttachments(x, id),
    attachmentCounts: counts,
  };
}

export async function listNodes(
  x: Exec,
  q: { parentId?: string; kinds?: string[]; status?: string; deleted?: string; limit?: number; cursor?: string },
): Promise<NodeList> {
  const limit = q.limit ?? 100;
  const conds = [q.deleted === '1' ? isNotNull(nodes.deletedAt) : isNull(nodes.deletedAt)];
  if (q.parentId) conds.push(eq(nodes.parentId, q.parentId));
  if (q.kinds?.length) conds.push(inArray(nodes.kind, q.kinds));
  if (q.status) conds.push(eq(nodes.status, q.status));
  if (q.cursor) {
    const [ts, cid] = Buffer.from(q.cursor, 'base64url').toString().split('|');
    if (!ts || !cid) throw badRequest('invalid', 'Bad cursor');
    conds.push(sql`(${nodes.updatedAt}, ${nodes.id}) < (${ts}::timestamptz, ${cid}::uuid)`);
  }
  const rows = await x
    .select()
    .from(nodes)
    .where(and(...conds))
    .orderBy(desc(nodes.updatedAt), desc(nodes.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    nodes: page.map(nodeOut),
    nextCursor: rows.length > limit && last ? Buffer.from(`${last.updatedAt.toISOString()}|${last.id}`).toString('base64url') : null,
  };
}

export async function listRevisions(x: Exec, id: string): Promise<Revision[]> {
  if (!(await getRow(x, id))) throw notFound();
  const rows = await x
    .select()
    .from(revisions)
    .where(eq(revisions.nodeId, id))
    .orderBy(desc(revisions.at), desc(revisions.id))
    .limit(200);
  return rows.map((r) => ({
    id: r.id,
    nodeId: r.nodeId,
    snapshot: r.snapshotJson as Node,
    reason: r.reason,
    actor: r.actor,
    at: r.at.toISOString(),
  }));
}

/** Public, transactional entry points. */
export function nodeService(ctx: Ctx) {
  return {
    create: (input: unknown, actor = 'you') => transact(ctx, actor, (t) => createNodeTx(t, input)),
    update: (id: string, patch: unknown, actor = 'you') => transact(ctx, actor, (t) => updateNodeTx(t, id, patch)),
    move: (id: string, input: unknown, actor = 'you') => transact(ctx, actor, (t) => moveNodeTx(t, id, input)),
    delete: (id: string, actor = 'you') => transact(ctx, actor, (t) => deleteNodeTx(t, id)),
    restore: (id: string, actor = 'you') => transact(ctx, actor, (t) => restoreNodeTx(t, id)),
    merge: (input: unknown, actor = 'you') => transact(ctx, actor, (t) => mergeNodesTx(t, input)),
    purge: async (id: string, actor = 'you') => {
      const r = await transact(ctx, actor, (t) => purgeNodeTx(t, id));
      await removeFiles(ctx.dataDir, r.files);
      return r;
    },
    revert: (id: string, revisionId: string, actor = 'you') => transact(ctx, actor, (t) => revertNodeTx(t, id, revisionId)),
    addLocation: (id: string, input: unknown, actor = 'you') => transact(ctx, actor, (t) => addLocationTx(t, id, input)),
    updateLocation: (id: string, locId: string, patch: unknown, actor = 'you') => transact(ctx, actor, (t) => updateLocationTx(t, id, locId, patch)),
    removeLocation: (id: string, locId: string, actor = 'you') => transact(ctx, actor, (t) => removeLocationTx(t, id, locId)),
    /**
     * UI6: the nightly job's short summary of a project/area/district/place. Written directly (not a
     * suggestion): it is derived text, so it leaves no activity row or revision and keeps `updatedAt`
     * (so it never counts as "changed since the last run"). The open map still gets a node event.
     */
    setSummary: (id: string, summary: string | null, actor = 'runner') =>
      transact(ctx, actor, async (t) => {
        const row = await mustLive(t.tx, id);
        const clean = summary === null ? null : summary.trim().slice(0, 1200) || null;
        const [after] = await t.tx.update(nodes).set({ summary: clean, summaryAt: clean === null ? null : t.now }).where(eq(nodes.id, row.id)).returning();
        await emitNode(t, 'updated', after!);
        return { id: row.id, summary: after!.summary, summaryAt: after!.summaryAt ? after!.summaryAt.toISOString() : null };
      }),
    get: (id: string, depth = 1) => getNodeDetail(ctx.db, id, depth),
    list: (q: Parameters<typeof listNodes>[1]) => listNodes(ctx.db, q),
    revisions: (id: string) => listRevisions(ctx.db, id),
  };
}

