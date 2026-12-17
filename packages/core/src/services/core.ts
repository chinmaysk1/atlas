// Shared plumbing for the services: errors, the event bus, the one-transaction write pipeline and the
// row <-> API mappers. Every write goes through `transact`: validate -> write -> revision -> activity
// (with undo) -> events, all in ONE transaction; events are emitted only after it commits.
import { sql, type SQL } from 'drizzle-orm';
import type { z, ZodTypeAny } from 'zod';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type * as schemaNs from '../db/schema';
import type { places, nodes, links } from '../db/schema';
import type { Link, NewSseEvent, Node, NodeKind, Place, SseEvent } from '../api/contract';

export type Db = PostgresJsDatabase<typeof schemaNs>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Either the database or an open transaction. */
export type Exec = Db | Tx;

export type NodeRow = typeof nodes.$inferSelect;
export type LinkRow = typeof links.$inferSelect;
export type PlaceRow = typeof places.$inferSelect;

export class AtlasError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
    readonly fields?: Record<string, string[]>,
  ) {
    super(message ?? code);
    this.name = 'AtlasError';
  }
}
export const notFound = (what = 'Not found') => new AtlasError('not_found', 404, what);
export const badRequest = (code: string, message: string) => new AtlasError(code, 400, message);
export const conflict = (code: string, message: string) => new AtlasError(code, 409, message);
export const forbidden = (message: string) => new AtlasError('forbidden', 403, message);

/* ------------------------------------------------------------------ event bus */

export interface EventBus {
  /** Stamps and publishes an event; returns it. */
  emit(event: NewSseEvent, actor: string, at?: Date): SseEvent;
  subscribe(fn: (e: SseEvent) => void): () => void;
  /** Newest seq so far. */
  readonly seq: number;
  /** Events after `seq`, or null if the buffer no longer reaches back that far (send `resync`). */
  since(seq: number): SseEvent[] | null;
}

/** `startSeq` defaults to the clock so a restarted server never reuses an old run's numbers. */
export function createEventBus(bufferSize = 500, startSeq = Date.now()): EventBus {
  let seq = startSeq;
  const buf: SseEvent[] = [];
  const subs = new Set<(e: SseEvent) => void>();
  return {
    emit(event, actor, at = new Date()) {
      const e = { ...event, seq: ++seq, at: at.toISOString(), actor } as SseEvent;
      buf.push(e);
      if (buf.length > bufferSize) buf.shift();
      for (const fn of subs) {
        try {
          fn(e);
        } catch {
          /* a broken listener must not break a write */
        }
      }
      return e;
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    get seq() {
      return seq;
    },
    since(n) {
      if (n > seq) return null; // from an earlier server run
      if (n === seq) return [];
      const oldest = buf[0]?.seq;
      if (oldest === undefined || oldest > n + 1) return null;
      return buf.filter((e) => e.seq > n);
    },
  };
}

/* ------------------------------------------------------------------ transactions */

export interface Ctx {
  db: Db;
  bus: EventBus;
  /** The data volume (attachment files live under `<dataDir>/files`). The server sets it; unit tests may leave it out. */
  dataDir?: string;
  /** SUGGESTION TUNING: the server sets this to send a web push ("Rules proposal revised"). Called after the write committed; never throws. */
  notify?: (n: { title: string; body: string; tag: string; url: string }) => void;
}

export interface TxCtx {
  tx: Tx;
  bus: EventBus;
  actor: string;
  /** One timestamp for the whole write (ms precision, so equality checks round-trip through JSON). */
  now: Date;
  events: NewSseEvent[];
}

export async function transact<T>(ctx: Ctx, actor: string, fn: (t: TxCtx) => Promise<T>): Promise<T> {
  const events: NewSseEvent[] = [];
  const now = new Date();
  const result = await ctx.db.transaction(async (tx) => fn({ tx, bus: ctx.bus, actor, now, events }));
  for (const e of events) ctx.bus.emit(e, actor, now);
  return result;
}

/* ------------------------------------------------------------------ mappers */

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const isoReq = (d: Date): string => d.toISOString();

export function nodeOut(r: NodeRow): Node {
  return {
    id: r.id,
    kind: r.kind as NodeKind,
    title: r.title,
    bodyMd: r.bodyMd,
    status: r.status as Node['status'],
    priority: r.priority,
    dueAt: iso(r.dueAt),
    dueAllDay: r.dueAllDay,
    reminders: [...r.reminders],
    revisitAt: iso(r.revisitAt),
    parentId: r.parentId,
    sort: r.sort,
    slot: r.slot,
    summary: r.summary,
    locations: (r.locations ?? []).map((l) => ({ id: l.id, kind: l.kind, value: l.value, label: l.label ?? null })),
    createdBy: r.createdBy,
    createdAt: isoReq(r.createdAt),
    updatedAt: isoReq(r.updatedAt),
    deletedAt: iso(r.deletedAt),
  };
}

export function placeOut(r: PlaceRow): Place {
  return {
    nodeId: r.nodeId,
    x: r.x,
    z: r.z,
    lat: r.lat,
    lon: r.lon,
    footprintM: r.footprintM,
    address: r.address,
    revealRadiusM: r.revealRadiusM,
    growRadiusM: r.growRadiusM,
    scene: r.scene,
    kit: r.kit,
    scale: r.scale,
    labelX: r.labelX,
    labelZ: r.labelZ,
    labelY: r.labelY,
    assetId: r.assetId,
    placedBy: r.placedBy,
  };
}

export function linkOut(r: LinkRow): Link {
  return {
    id: r.id,
    src: r.src,
    dst: r.dst,
    kind: r.kind as Link['kind'],
    reason: r.reason,
    state: r.state as Link['state'],
    createdBy: r.createdBy,
    createdAt: isoReq(r.createdAt),
    updatedAt: isoReq(r.updatedAt),
    deletedAt: iso(r.deletedAt),
  };
}

/** Rows as plain JSON (for undo steps and revisions): dates become ISO strings. */
export type Json<T> = { [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K] };
export function toJson<T extends Record<string, unknown>>(row: T): Json<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out as Json<T>;
}
/** Inverse of toJson for the named date columns. */
export function fromJson<T>(json: Record<string, unknown>, dateCols: string[]): T {
  const out: Record<string, unknown> = { ...json };
  for (const c of dateCols) if (typeof out[c] === 'string') out[c] = new Date(out[c] as string);
  return out as T;
}
export const NODE_DATES = ['dueAt', 'revisitAt', 'createdAt', 'updatedAt', 'deletedAt', 'summaryAt'];
export const LINK_DATES = ['createdAt', 'updatedAt', 'deletedAt'];
export const SOURCE_DATES = ['at'];

/* ------------------------------------------------------------------ small helpers */

export const PLACE_KIND_SET = new Set<string>(['area', 'district', 'place']);
export const isPlaceKind = (k: string) => PLACE_KIND_SET.has(k);

/** `IN (...)` list of uuids/strings from a JS array (drizzle cannot spread arrays in raw sql). */
export function idList(ids: string[]): SQL {
  if (!ids.length) return sql`(NULL)`;
  return sql`(${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`;
}

/** First non-empty line of markdown, plain, trimmed to a snippet. */
export function snippetOf(md: string, max = 140): string {
  const line = (md.split('\n').find((l) => l.trim()) ?? '')
    .replace(/^\s*(#{1,6}|[-*+]|\d+\.|>)\s+/, '')
    .replace(/[*_`~]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return s || 'place';
}

export const KIND_LABEL: Record<string, string> = {
  area: 'an area',
  district: 'a district',
  place: 'a place',
  project: 'a project',
  idea: 'an idea',
  task: 'a task',
  note: 'a note',
  someday: 'a someday item',
  decision: 'a decision',
};
export const KIND_NOUN: Record<string, string> = {
  area: 'area',
  district: 'district',
  place: 'place',
  project: 'project',
  idea: 'idea',
  task: 'task',
  note: 'note',
  someday: 'someday item',
  decision: 'decision',
};

export const quote = (s: string) => `“${s.length > 60 ? `${s.slice(0, 59)}…` : s}”`;

/** Validates service input with its zod schema; failures become a 400 `invalid` error. */
export function parseInput<S extends ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw new AtlasError('invalid', 400, r.error.issues[0]?.message ?? 'Invalid input', r.error.flatten().fieldErrors as Record<string, string[]>);
}
