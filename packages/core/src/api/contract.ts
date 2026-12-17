// The Atlas HTTP contract: zod schemas + inferred types for every entity, every route under /api, and
// the SSE event union. Written first by P2-api; P2-web builds against it. Changes must be backward
// compatible (add, never rename) and are logged in docs/P2-NOTES.md under "Contract changes".
//
// Conventions
// - All routes live under `/api` (paths below are relative to it) and use the session cookie.
//   Mutating routes (`csrf: true`) also need `Origin` = our own origin and `x-csrf-token` (from GET /me).
// - Dates are ISO 8601 strings. Ids are UUIDs. World coordinates x/z are meters (same frame as the
//   P1 layout); lat/lon are optional extras.
// - Errors are `{ error: <code>, message?: string, fields?: Record<string,string[]> }`.
// - Every successful node/link write returns `activityId` so the UI can offer "Undo".
import { z } from 'zod';
import { MAX_REMINDERS, MAX_REMINDER_MIN, isValidTimeZone } from '../due';
import { MAX_CHANGES, MAX_RULES, MAX_RULE_TEXT, RULE_ID_RE, RULE_JOBS, RULE_ORIGINS } from '../rules';
import { LOCATION_KINDS, LOCATION_LABEL_MAX, LOCATION_URL_MAX, MAX_LOCATIONS, checkLocation, guessLocationKind } from './locations';

export const API_VERSION = 1;

/* ------------------------------------------------------------------ primitives */

export const uuid = z.string().uuid();
export const isoDate = z.string().datetime({ offset: true });
/** REMINDERS: a due date as it is given: a time, or just a day ("2026-12-18"), which makes an all-day due. */
export const dueInput = z.union([isoDate, z.string().date()]).describe('ISO time with offset, or just YYYY-MM-DD when there is no time of day (an all-day due)');
/**
 * REMINDERS: minutes before the due time (0 = at the time, 60 = 1 hour, 1440 = 1 day), at most 2 per task
 * (Alert + Second Alert, as in iOS Calendar). The server stores them unique and ascending; an all-day due
 * only takes whole days (multiples of 1440). They fire from the server (web push, email as backup).
 */
export const reminderList = z.array(z.number().int().min(0).max(MAX_REMINDER_MIN)).max(MAX_REMINDERS * 2);
/** Who did it: `you` for the web app, later a token name (Claude, Codex, Importer...). */
export const actor = z.string().min(1).max(64);
export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const NODE_KINDS = ['area', 'district', 'place', 'project', 'idea', 'task', 'note', 'someday', 'decision'] as const;
export const nodeKind = z.enum(NODE_KINDS);
export const nodeStatus = z.enum(['open', 'done', 'archived']);
export const LINK_KINDS = ['related', 'supports', 'part_of', 'blocks', 'mentions'] as const;
export const linkKind = z.enum(LINK_KINDS);
export const linkState = z.enum(['approved', 'suggested', 'dismissed']);
export const suggestionState = z.enum(['pending', 'approved', 'dismissed']);
export const paletteId = z.enum(['day', 'golden', 'dusk', 'night']);
/** UI6b: the side-sheet mode is gone; always 'cards' (in-map sheets). Kept so old clients still parse. */
export const placeView = z.enum(['cards', 'sheet']);
/** UI4: the site's look (UI only), separate from the island style (the 3D world's colors). */
export const uiTheme = z.enum(['light', 'dark', 'system']);
export type UiTheme = z.infer<typeof uiTheme>;
/** UI4: custom island colors (the "Custom" island style). */
export const islandColors = z.object({
  landLow: hexColor,
  landHigh: hexColor,
  rock: hexColor,
  sand: hexColor,
  water: hexColor,
  foliage: hexColor,
});
export type IslandColors = z.infer<typeof islandColors>;
/** UI4: an island style preset id (the world's list), `auto` (follows the theme) or `custom`. */
export const islandStyleId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
/** Kinds that are places on the map (they have a `places` row with x/z). */
export const PLACE_KINDS = ['area', 'district', 'place'] as const;
export const placeKind = z.enum(PLACE_KINDS);
export type NodeKind = z.infer<typeof nodeKind>;
export type NodeStatus = z.infer<typeof nodeStatus>;
export type LinkKind = z.infer<typeof linkKind>;
export type LinkState = z.infer<typeof linkState>;
export type SuggestionState = z.infer<typeof suggestionState>;
export type PaletteId = z.infer<typeof paletteId>;
export type PlaceView = z.infer<typeof placeView>;
export type PlaceKind = z.infer<typeof placeKind>;

/* ------------------------------------------------------------------ locations (LOCATIONS) */

export const locationKind = z.enum(LOCATION_KINDS);
/**
 * Where something lives: a folder or file on the user's Windows PC (a drive path like
 * `C:\Users\me\Music\track1`; network paths are refused) or an http(s) link. Agents read these to
 * know where to start; the web app opens folders/files in File Explorer through the `atlas-open:` handler.
 */
export const location = z.object({
  id: uuid,
  kind: locationKind,
  value: z.string(),
  /** A short name shown instead of the last path segment. */
  label: z.string().nullable(),
});
export type Location = z.infer<typeof location>;
/** A new or replacement location. `kind` defaults to a guess from the value; the value is checked and normalized. */
export const locationInput = z
  .object({
    /** Keep an existing location's id when replacing the list (update_node). */
    id: uuid.optional(),
    kind: locationKind.optional(),
    value: z.string().max(LOCATION_URL_MAX + 10),
    label: z.string().trim().max(LOCATION_LABEL_MAX).nullish(),
  })
  .transform((v, ctx) => {
    const kind = v.kind ?? guessLocationKind(v.value);
    const c = checkLocation(kind, v.value);
    if (!c.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: c.error, path: ['value'] });
      return z.NEVER;
    }
    return { ...(v.id ? { id: v.id } : {}), kind, value: c.value, label: v.label?.trim() || null };
  });
export type LocationInput = z.input<typeof locationInput>;
export const locationList = z.array(locationInput).max(MAX_LOCATIONS);
/** Change one location: any of kind, value, label (null clears the label). */
export const locationPatch = z
  .object({
    kind: locationKind.optional(),
    value: z.string().max(LOCATION_URL_MAX + 10).optional(),
    label: z.string().trim().max(LOCATION_LABEL_MAX).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
export type LocationPatch = z.input<typeof locationPatch>;

/* ------------------------------------------------------------------ entities */

export const node = z.object({
  id: uuid,
  kind: nodeKind,
  title: z.string(),
  bodyMd: z.string(),
  status: nodeStatus.nullable(),
  /** 0 (none) .. 3 (high) */
  priority: z.number().int().min(0).max(3),
  dueAt: isoDate.nullable(),
  /** REMINDERS: the due has a date but no time of day (the date is its local day in the settings time zone). Optional so older fixtures type-check; the server always sends it. */
  dueAllDay: z.boolean().optional(),
  /** REMINDERS: minutes before the due time, ascending, at most 2. Optional so older fixtures type-check; the server always sends it. */
  reminders: z.array(z.number().int()).optional(),
  revisitAt: isoDate.nullable(),
  /** Containment tree. Null only for areas. */
  parentId: uuid.nullable(),
  sort: z.number(),
  /** Where its pin sits in the place scene (recipe slot name), if chosen. */
  slot: z.string().nullable(),
  /**
   * UI6: a short summary (at most ~150 words) of what this project/area/district/place holds, kept
   * fresh by the nightly agent job. Optional so older fixtures still type-check; the server always sends it.
   */
  summary: z.string().nullable().optional(),
  /** LOCATIONS: folders, files and links where this lives (0..20). Optional so older fixtures type-check; the server always sends it. */
  locations: z.array(location).optional(),
  createdBy: actor,
  createdAt: isoDate,
  updatedAt: isoDate,
  deletedAt: isoDate.nullable(),
});
export type Node = z.infer<typeof node>;

export const place = z.object({
  nodeId: uuid,
  x: z.number(),
  z: z.number(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  footprintM: z.number().nullable(),
  /** Stable slug, never reused (even after a delete). */
  address: z.string(),
  revealRadiusM: z.number().nullable(),
  /** Areas: how far (m) the island grows around the anchor. */
  growRadiusM: z.number().nullable(),
  /** Place scene recipe id (e.g. `spotter`). */
  scene: z.string().nullable(),
  /** Kit / landmark model of the place itself (e.g. `market-hall`). */
  kit: z.string().nullable(),
  /** Uniform scale of the scene / model. */
  scale: z.number().nullable(),
  /** Label anchor if it is not the place itself, and its lift above the ground (m). */
  labelX: z.number().nullable(),
  labelZ: z.number().nullable(),
  labelY: z.number().nullable(),
  /** A custom (generated) asset, once one exists. */
  assetId: uuid.nullable(),
  placedBy: actor,
});
export type Place = z.infer<typeof place>;

/** A step in a breadcrumb. */
export const crumb = z.object({ id: uuid, title: z.string(), kind: nodeKind });
export type Crumb = z.infer<typeof crumb>;

/** A small description of any node (used for link ends, search hits, suggestions). */
export const nodeRef = z.object({
  id: uuid,
  kind: nodeKind,
  title: z.string(),
  status: nodeStatus.nullable(),
  parentId: uuid.nullable(),
  deletedAt: isoDate.nullable(),
  /** Nearest ancestor-or-self that is a place/district/area: where it sits on the map. */
  placeId: uuid.nullable(),
  /** Ancestors, outermost first (not including the node itself). */
  breadcrumb: z.array(crumb),
});
export type NodeRef = z.infer<typeof nodeRef>;

export const link = z.object({
  id: uuid,
  src: uuid,
  dst: uuid,
  kind: linkKind,
  reason: z.string().nullable(),
  state: linkState,
  createdBy: actor,
  createdAt: isoDate,
  updatedAt: isoDate,
  deletedAt: isoDate.nullable(),
});
export type Link = z.infer<typeof link>;

export const source = z.object({
  id: uuid,
  nodeId: uuid,
  tool: z.enum(['codex', 'claude', 'canvas', 'manual']),
  sessionId: z.string().nullable(),
  path: z.string().nullable(),
  excerpt: z.string(),
  url: z.string().nullable(),
  at: isoDate,
});
export type Source = z.infer<typeof source>;

export const revision = z.object({
  id: uuid,
  nodeId: uuid,
  /** The node as it was after the change. */
  snapshot: node,
  /** What caused it: create | update | move | delete | restore | merge | revert | undo. */
  reason: z.string(),
  actor,
  at: isoDate,
});
export type Revision = z.infer<typeof revision>;

export const activity = z.object({
  id: uuid,
  seq: z.number().int(),
  actor,
  /** create | update | move | delete | restore | merge | link | unlink | revert | undo | approve | dismiss */
  action: z.string(),
  targetId: uuid.nullable(),
  targetKind: nodeKind.nullable(),
  targetTitle: z.string().nullable(),
  /** Plain sentence, e.g. `added a task “Buy eggs”`. */
  summary: z.string(),
  /** Breadcrumb text of where it happened, e.g. `Projects › Tech district › Spotter`. */
  where: z.string().nullable(),
  /** True if POST /activity/:id/undo would work now (one of the last 20 actions, not yet undone). */
  undoable: z.boolean(),
  undoneAt: isoDate.nullable(),
  at: isoDate,
});
export type Activity = z.infer<typeof activity>;

/* ------------------------------------------------------------------ attachments (UI6) */

/** 25 MB per file; video may be up to 200 MB. Enforced by the server (413 `too_large`); check on the client too. */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const ATTACHMENT_MAX_VIDEO_BYTES = 200 * 1024 * 1024;
/** Total size of all files above which Settings and the health endpoint show a warning. */
export const ATTACHMENT_STORAGE_WARN_BYTES = 5 * 1024 * 1024 * 1024;
/** The size limit that applies to a file of this mime type. */
export const attachmentLimitFor = (mime: string): number =>
  mime.toLowerCase().startsWith('video/') ? ATTACHMENT_MAX_VIDEO_BYTES : ATTACHMENT_MAX_BYTES;

/** What a viewer should do with it: `image`, `video`, `audio` and `pdf` have inline viewers, the rest download. */
export const attachmentKind = z.enum(['image', 'video', 'audio', 'pdf', 'document', 'text', 'other']);
export type AttachmentKind = z.infer<typeof attachmentKind>;
/**
 * `none`: not applicable (or nothing found); `pending`: queued; `done`; `failed`.
 * textStatus = text extracted on the server (PDF text layer, docx, txt/md/csv/json).
 * describeStatus = an agent wrote a description (images, videos, PDFs without a text layer).
 */
export const attachmentStatus = z.enum(['none', 'pending', 'done', 'failed']);
export type AttachmentStatus = z.infer<typeof attachmentStatus>;

export const attachment = z.object({
  id: uuid,
  /** The note/task/... it is attached to. */
  nodeId: uuid,
  filename: z.string(),
  mime: z.string(),
  size: z.number().int(),
  sha256: z.string(),
  kind: attachmentKind,
  textStatus: attachmentStatus,
  describeStatus: attachmentStatus,
  /** PDFs only (known once the text is extracted). */
  pageCount: z.number().int().nullable(),
  /** Short agent-written description (images, videos, scanned PDFs), once there is one. */
  description: z.string().nullable(),
  /** `/api/attachments/<id>/file`: use as `src` of an img/video/audio/iframe (session cookie). Add `?download=1` to force a download. */
  url: z.string(),
  createdBy: actor,
  createdAt: isoDate,
  /** Set while it is in the trash (Undo / restore bring it back). */
  deletedAt: isoDate.nullable(),
});
export type Attachment = z.infer<typeof attachment>;

export const attachmentResult = z.object({ attachment, activityId: uuid.nullable() });
export type AttachmentResult = z.infer<typeof attachmentResult>;
/** `created: false` means this node already had a file with the same content (sha256): the existing one is returned. */
export const uploadResult = z.object({ attachment, created: z.boolean(), activityId: uuid.nullable() });
export type UploadResult = z.infer<typeof uploadResult>;

/** Storage use of all attachment files (in the health response and for the Settings warning). */
export const storageInfo = z.object({
  bytes: z.number().int(),
  files: z.number().int(),
  warnBytes: z.number().int(),
  /** True when bytes > warnBytes (the 5 GB soft limit). */
  warn: z.boolean(),
});
export type StorageInfo = z.infer<typeof storageInfo>;

export const IMPORT_REQUEST_BYTES = 256 * 1024;
export const IMPORT_BATCH_LIMIT = 40;
const importId = z.string().regex(/^[0-9a-f]{64}$/);
const importText = (max: number) => z.string().max(max).refine((s) => !s.includes('\u0000'), 'Invalid text');
export const importExcerpt = z.object({
  id: importId,
  tool: z.enum(['codex', 'claude']),
  sessionId: z.string().regex(/^[\w-]{1,128}$/),
  at: isoDate,
  project: importText(200),
  role: z.enum(['user', 'assistant']),
  text: importText(2048).refine((s) => s.trim().length > 0 && new TextEncoder().encode(s).length <= 2048, 'Use 1–2048 bytes of text'),
}).strict();
export type ImportExcerpt = z.infer<typeof importExcerpt>;
export const importBatch = z.object({ excerpts: z.array(importExcerpt).min(1).max(IMPORT_BATCH_LIMIT) }).strict();
/**
 * LOCATIONS: a chat session's working folder (the main repo folder when the chat ran in a git worktree).
 * Sent by the importer on every run, separately from excerpts, so already-imported sessions get theirs too.
 */
export const importSession = z.object({
  tool: z.enum(['codex', 'claude']),
  sessionId: z.string().regex(/^[\w-]{1,128}$/),
  cwd: importText(400).refine((s) => s.trim().length > 0, 'Give the folder'),
  project: importText(200).optional(),
}).strict();
export type ImportSession = z.infer<typeof importSession>;
export const IMPORT_SESSION_LIMIT = 200;
export const importSessionBatch = z.object({ sessions: z.array(importSession).min(1).max(IMPORT_SESSION_LIMIT) }).strict();
export const importSessionReceipt = z.object({ stored: z.number().int().nonnegative() });
export const importReceipt = z.object({ accepted: z.number().int().nonnegative(), duplicates: z.number().int().nonnegative() });
export const importStatus = z.object({
  lastImportedAt: isoDate.nullable(),
  received: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  proposed: z.number().int().nonnegative(),
});
export type ImportStatus = z.infer<typeof importStatus>;

const importLevel = importText(300).transform((s) => s.trim().replace(/\s+/g, ' ')).refine(Boolean);
/** Where an imported item goes: area → district (a theme category) → place (its project). Missing levels are made on approval. */
export const importHome = z.object({ area: importLevel, district: importLevel.optional(), place: importLevel.optional() }).strict();
export type ImportHome = z.infer<typeof importHome>;
export const importCandidate = z.object({
  excerptId: importId,
  /**
   * Only big things: a project (becomes a place; body = short status + next step), the user's own to-do
   * (task) or a someday idea, each in its project's place. Never decisions or implementation chatter.
   */
  kind: z.enum(['project', 'task', 'idea']),
  /** An existing parent (a place for items; a district for projects). Null or absent: use `home`. */
  parentId: uuid.nullable().optional(),
  home: importHome.optional(),
  title: importText(300).transform((s) => s.trim()).refine(Boolean),
  bodyMd: importText(2000),
  reason: importText(500).transform((s) => s.trim()).refine(Boolean),
  /** LOCATIONS: a project's folder, copied from its session's `folder` in excerpts.json (only those are accepted). */
  folder: importText(400).optional(),
}).strict();
export type ImportCandidate = z.infer<typeof importCandidate>;
export const importCandidates = z.array(importCandidate).max(15);
export const importClaim = z.object({ limit: z.number().int().min(1).max(IMPORT_BATCH_LIMIT).default(IMPORT_BATCH_LIMIT) }).strict();
export const importLease = z.object({ claimId: uuid }).strict();
export const importAck = importLease.extend({ candidates: importCandidates });
const importTarget = z.object({ id: uuid, kind: z.string(), title: z.string(), parentId: uuid.nullable() });
/** LOCATIONS: the claimed sessions' project folders. `folder` is null for the home folder and tool folders (classify those chats by content). */
export const importSessionFolder = z.object({ tool: z.enum(['codex', 'claude']), sessionId: z.string(), folder: z.string().nullable() });
export type ImportSessionFolder = z.infer<typeof importSessionFolder>;
export const importClaimResult = z.object({ claimId: uuid.nullable(), excerpts: z.array(importExcerpt), targets: z.array(importTarget), sessions: z.array(importSessionFolder).optional() });
export type ImportClaimResult = z.infer<typeof importClaimResult>;

/** A search that found nothing (kept so meaning-based search can be judged from real misses). */
export const searchMiss = z.object({ id: uuid, query: z.string(), actor, at: isoDate });
export type SearchMiss = z.infer<typeof searchMiss>;

/* ------------------------------------------------------------------ inputs (declared before the suggestion op uses them) */

const title = z.string().trim().min(1).max(300);
const bodyMd = z.string().max(200_000);

/** Optional map placement for new area/district/place nodes (P2: defaults to the parent's spot). */
export const placeInput = z.object({
  x: z.number().optional(),
  z: z.number().optional(),
  address: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/)
    .max(80)
    .optional(),
  scene: z.string().max(64).nullish(),
  kit: z.string().max(64).nullish(),
  scale: z.number().positive().nullish(),
  growRadiusM: z.number().positive().nullish(),
  footprintM: z.number().positive().nullish(),
  /** P3: x/z is where the user clicked; the server checks it (land, flat, free) and moves it to the nearest good spot. */
  fit: z.boolean().optional(),
  /** P3: automatic placement prefers high ground (trails, viewpoints). */
  high: z.boolean().optional(),
});
export type PlaceInput = z.infer<typeof placeInput>;

/** P5: where a new item came from (a Canvas assignment, a chat session). Stored in `sources`. */
export const sourceInput = z.object({
  tool: z.enum(['codex', 'claude', 'canvas', 'manual']),
  /** The id in that tool: a session id, or e.g. `assignment:123` for Canvas. `<tool>:<sessionId>` is the ref that find_sources matches. */
  sessionId: z.string().trim().min(1).max(200).nullish(),
  path: z.string().max(500).nullish(),
  excerpt: z.string().max(2000).nullish(),
  url: z.string().max(1000).nullish(),
  at: isoDate.optional(),
});
export type SourceInput = z.input<typeof sourceInput>;

export const createNodeInput = z.object({
  /** Offline clients choose the id so later queued ops can refer to it. */
  id: uuid.optional(),
  kind: nodeKind,
  title,
  bodyMd: bodyMd.optional(),
  /** Defaults to `open` for tasks, null otherwise. */
  status: nodeStatus.nullish(),
  priority: z.number().int().min(0).max(3).optional(),
  dueAt: dueInput.nullish(),
  /** REMINDERS: a date with no time of day. Ignored without dueAt; always true when dueAt is just a day. */
  dueAllDay: z.boolean().optional(),
  /** REMINDERS (tasks only): minutes before the due time. Left out on a new due date = the settings' default reminders. */
  reminders: reminderList.optional(),
  revisitAt: isoDate.nullish(),
  /** Required for everything except areas. */
  parentId: uuid.nullish(),
  sort: z.number().optional(),
  slot: z.string().max(64).nullish(),
  place: placeInput.optional(),
  /**
   * P3: make a new home first and put this item in it, in the same transaction (suggest-home's
   * `create`). `parentId` is ignored when given.
   */
  home: z
    .object({
      kind: z.enum(['place', 'area']),
      title,
      /** The area or district it goes in (null for a new area). */
      parentId: uuid.nullish(),
      kit: z.string().max(64).nullish(),
      high: z.boolean().optional(),
      /**
       * Only with kind 'area': a home PATH. The item goes in a district of that name inside the area (area
       * "Academics" + district "Cal Poly") and, with `place`, in the place of that name inside it (the most
       * specific category, e.g. "CSC 4553 Operating Systems"). Every level is reused when it exists (same
       * normalized title); approving makes what is missing, once. Notes, tasks and decisions belong in a place.
       */
      district: title.optional(),
      /** Only with kind 'area': the place (title) the item goes in, inside `district` (or the area itself). */
      place: title.optional(),
    })
    .optional(),
  /** P5: source refs stored with the new item (agents' Canvas and chat-import proposals). */
  sources: z.array(sourceInput).max(10).optional(),
  /** LOCATIONS: where it lives (a project's folder, a song's file, a link). */
  locations: locationList.optional(),
});
export type CreateNodeInput = z.input<typeof createNodeInput>;

export const updateNodeInput = z
  .object({
    title: title.optional(),
    bodyMd: bodyMd.optional(),
    status: nodeStatus.nullable().optional(),
    priority: z.number().int().min(0).max(3).optional(),
    dueAt: dueInput.nullable().optional(),
    /** REMINDERS: a date with no time of day. Always true when dueAt is just a day. */
    dueAllDay: z.boolean().optional(),
    /** REMINDERS (tasks only): minutes before the due time ([] = none). Clearing the due date clears them. */
    reminders: reminderList.optional(),
    revisitAt: isoDate.nullable().optional(),
    sort: z.number().optional(),
    slot: z.string().max(64).nullable().optional(),
    /** UI6: a short summary (at most ~1200 characters / 150 words). Null clears it. */
    summary: z.string().max(1200).nullable().optional(),
    /** LOCATIONS: the whole new list (replaces the old one; [] clears it). Pass an existing entry's id to keep it. */
    locations: locationList.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
export type UpdateNodeInput = z.input<typeof updateNodeInput>;

export const moveNodeInput = z.object({
  /** New home. Null only for areas. */
  parentId: uuid.nullable(),
  sort: z.number().optional(),
  /** For places: where the user dropped it on the map. */
  x: z.number().optional(),
  z: z.number().optional(),
  /** P3 / FREE-PLACEMENT: check the drop spot (on the map, clear of other things) and use the nearest free spot. */
  fit: z.boolean().optional(),
});
export type MoveNodeInput = z.infer<typeof moveNodeInput>;

export const mergeNodesInput = z.object({ keep: uuid, merge: z.array(uuid).min(1).max(50) });
export type MergeNodesInput = z.infer<typeof mergeNodesInput>;

export const createLinkInput = z.object({
  id: uuid.optional(),
  src: uuid,
  dst: uuid,
  kind: linkKind.default('related'),
  reason: z.string().max(500).nullish(),
});
export type CreateLinkInput = z.input<typeof createLinkInput>;

/* ------------------------------------------------------------------ suggestions */

/* ---- suggestion rules (SUGGESTION TUNING): what the agents learned from the approvals, as one list ---- */

export const ruleApplies = z.enum(RULE_JOBS);
export const ruleOrigin = z.enum(RULE_ORIGINS);
/** One rule: plain text the agents add to their prompts, and which jobs read it. The id stays the same across versions. */
export const suggestionRule = z.object({
  id: z.string().regex(RULE_ID_RE),
  text: z.string().trim().min(1).max(MAX_RULE_TEXT),
  applies: z.array(ruleApplies).min(1).max(RULE_JOBS.length),
  origin: ruleOrigin,
});
export type SuggestionRule = z.infer<typeof suggestionRule>;
/** One change in a rules proposal, with why and the decisions that back it (the server recounts `counts`). */
export const ruleChange = z.object({
  ruleId: z.string().regex(RULE_ID_RE),
  kind: z.enum(['add', 'edit', 'remove']),
  why: z.string().trim().min(1).max(400),
  /** Approved or dismissed suggestions it rests on. */
  evidence: z.array(uuid).max(60).default([]),
  /** decisions: backed by the user's decisions; message: the user asked for it in a Propose message. */
  source: z.enum(['decisions', 'message']).default('decisions'),
  counts: z.object({ approved: z.number().int(), dismissed: z.number().int() }).optional(),
});
export type RuleChange = z.infer<typeof ruleChange>;
/** What the weekly tuner writes (proposal.json): the whole new list and the changes; the runner checks it, the server checks it again. */
export const tunerOutput = z.object({
  rules: z.array(suggestionRule).max(60),
  changes: z.array(ruleChange.omit({ counts: true })).max(60),
});
export type TunerOutput = z.infer<typeof tunerOutput>;
/** The set_rules operation: the whole new list, and the changes against the active version. Approving makes it the next version. */
export const setRulesOp = z.object({
  op: z.literal('set_rules'),
  /** The active version it was written against (0: no rules yet). Approving a stale one is refused. */
  baseVersion: z.number().int().min(0),
  /** The version it would become (the server sets it). */
  version: z.number().int().min(1).optional(),
  rules: z.array(suggestionRule).max(MAX_RULES),
  changes: z.array(ruleChange).min(1).max(MAX_CHANGES),
  /** The numbers behind it (approval rates by source); the tuner's own input, shown nowhere else. */
  stats: z.record(z.unknown()).optional(),
});
export type SetRulesOp = z.infer<typeof setRulesOp>;

/** The exact operation a suggestion applies when approved. */
const directOps = [
  z.object({ op: z.literal('create_node'), node: createNodeInput }),
  z.object({ op: z.literal('update_node'), id: uuid, patch: updateNodeInput }),
  z.object({ op: z.literal('move_node'), id: uuid, move: moveNodeInput }),
  z.object({ op: z.literal('link'), link: createLinkInput }),
  z.object({ op: z.literal('merge'), keep: uuid, merge: z.array(uuid).min(1) }),
  // added in P4 (agents can propose these too, and `bulk_apply` runs the same union)
  z.object({ op: z.literal('delete_node'), id: uuid }),
  z.object({ op: z.literal('restore_node'), id: uuid }),
  /** Remove a link by its id. */
  z.object({ op: z.literal('unlink'), id: uuid }),
] as const;
/** What `bulk_apply` may run: never a rules change (those only go through the review queue). */
export const directOp = z.discriminatedUnion('op', directOps);
export type DirectOp = z.input<typeof directOp>;
export const suggestionOp = z.discriminatedUnion('op', [...directOps, setRulesOp]);
export type SuggestionOp = z.input<typeof suggestionOp>;

/** What a revision (a reply to a Propose message) changed against the draft before it. */
export const ruleDiff = z.object({
  added: z.array(z.string()),
  edited: z.array(z.string()),
  removed: z.array(z.object({ id: z.string(), text: z.string() })),
});
export type RuleDiff = z.infer<typeof ruleDiff>;
export const suggestionMessage = z.object({
  id: uuid,
  author: z.enum(['you', 'tune']),
  body: z.string(),
  /** On a tuner reply: what it changed in the rules (null when it changed nothing). */
  diff: ruleDiff.nullable(),
  createdAt: isoDate,
});
export type SuggestionMessage = z.infer<typeof suggestionMessage>;
/** Where a rules proposal stands after a Propose message. */
export const suggestionRevision = z.object({
  /** none: no message waiting; queued: waiting for the runner; working: the agent is revising; failed: the last try failed. */
  state: z.enum(['none', 'queued', 'working', 'failed']),
  /** A plain line to show, e.g. "Out of Claude usage until 3:10 PM, will retry then" or "Could not revise". */
  note: z.string().nullable(),
  /** Queued but not before this time (the runner is waiting for Claude usage to come back). */
  until: isoDate.nullable(),
  /** Messages you have sent on this proposal, and the most it takes. */
  used: z.number().int(),
  max: z.number().int(),
});
export type SuggestionRevision = z.infer<typeof suggestionRevision>;

export const suggestion = z.object({
  id: uuid,
  op: suggestionOp,
  /** Plain one-line title of what it would do (what the tray shows). */
  title: z.string(),
  reason: z.string(),
  /** Where the idea came from (a session, a Canvas item...). */
  sourceRef: z.string().nullable(),
  createdBy: actor,
  state: suggestionState,
  createdAt: isoDate,
  resolvedAt: isoDate.nullable(),
  /** The nodes the op touches, so the map can preview it on hover. */
  refs: z.array(nodeRef),
  /** Rules proposals only (null on every other suggestion): the Propose state. */
  revision: suggestionRevision.nullable().default(null),
  /** Rules proposals only (empty otherwise): the Propose thread, oldest first. */
  thread: z.array(suggestionMessage).default([]),
});
export type Suggestion = z.infer<typeof suggestion>;

export const settings = z.object({
  palette: paletteId,
  primary: hexColor,
  secondary: hexColor,
  placeView,
  /** UI4 (added): site theme, island style, custom island colors. */
  theme: uiTheme,
  islandStyle: islandStyleId,
  islandCustom: islandColors.nullable(),
  /** REMINDERS: IANA zone the reminder times and all-day dues are read in (set from the device). */
  timeZone: z.string(),
  /** REMINDERS: HH:MM an all-day due's reminders fire at. */
  allDayReminderTime: z.string(),
  /** REMINDERS: applied to a task's new due date, ascending (minutes before). */
  defaultReminders: z.array(z.number().int()),
  /** REMINDERS: email when no device gets the push. */
  emailBackup: z.boolean(),
  updatedAt: isoDate,
});
export type Settings = z.infer<typeof settings>;
export const settingsPatch = z.object({
  palette: paletteId.optional(),
  primary: hexColor.optional(),
  secondary: hexColor.optional(),
  /** UI6b: accepted and ignored (the side-sheet mode was removed). */
  placeView: placeView.optional(),
  theme: uiTheme.optional(),
  islandStyle: islandStyleId.optional(),
  islandCustom: islandColors.nullable().optional(),
  timeZone: z.string().max(64).refine(isValidTimeZone, 'Unknown time zone').optional(),
  allDayReminderTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').optional(),
  defaultReminders: z.array(z.number().int().min(0).max(MAX_REMINDER_MIN)).max(MAX_REMINDERS * 2).optional(),
  emailBackup: z.boolean().optional(),
});
export type SettingsPatch = z.infer<typeof settingsPatch>;

/* ------------------------------------------------------------------ world */

export const worldSnippet = z.object({
  id: uuid,
  title: z.string(),
  /** First line of the body, plain text. */
  snippet: z.string(),
  type: z.enum(['note', 'task']),
  /** The place/district/area it sits in. */
  placeId: uuid,
  updatedAt: isoDate,
});
export type WorldSnippet = z.infer<typeof worldSnippet>;

export const worldPlace = z.object({
  id: uuid,
  kind: placeKind,
  name: z.string(),
  /** First line of the node's body (a short description). */
  subtitle: z.string(),
  parentId: uuid.nullable(),
  x: z.number(),
  z: z.number(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  address: z.string(),
  scene: z.string().nullable(),
  kit: z.string().nullable(),
  scale: z.number().nullable(),
  growRadiusM: z.number().nullable(),
  footprintM: z.number().nullable(),
  labelX: z.number().nullable(),
  labelZ: z.number().nullable(),
  labelY: z.number().nullable(),
  /** Notes and tasks directly in this place. */
  counts: z.object({ notes: z.number().int(), openTasks: z.number().int(), doneTasks: z.number().int() }),
  /** Same, for this place and everything under it (areas/districts). */
  subtree: z.object({ notes: z.number().int(), openTasks: z.number().int() }),
  /** Latest notes and tasks in the subtree, newest first, at most 3 (for hover snippets). */
  recent: z.array(worldSnippet),
  /** Nearest due date among this place's own open tasks (sheet priority); null when none. */
  nextDue: z.object({ at: z.string(), allDay: z.boolean() }).nullable().optional(),
  /** P3: no model yet; a placeholder marker shows until an agent builds one. */
  placeholder: z.boolean().optional(),
  /** P3: the custom model (glb) an agent built, once there is one. */
  assetUrl: z.string().nullable().optional(),
  /** LOCATIONS: the node's folders/files/links (empty list when none). */
  locations: z.array(location).optional(),
});
export type WorldPlace = z.infer<typeof worldPlace>;

export const worldLandmark = z.object({
  id: uuid,
  asset: z.string(),
  /** Clicking the model selects this node. */
  ownerId: uuid,
  x: z.number(),
  z: z.number(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  scale: z.number().nullable(),
  /** Radians (three.js rotY). */
  heading: z.number().nullable(),
});
export type WorldLandmark = z.infer<typeof worldLandmark>;

export const worldPin = z.object({
  /** The note/task node id. */
  id: uuid,
  placeId: uuid,
  slot: z.string().nullable(),
  title: z.string(),
  snippet: z.string(),
  type: z.enum(['note', 'task']),
  done: z.boolean(),
  updatedAt: isoDate,
});
export type WorldPin = z.infer<typeof worldPin>;

export const worldLink = z.object({
  /** Place-level ends (the nearest place/district/area of each end of the link). */
  from: uuid,
  to: uuid,
  /** How many links join the two. */
  count: z.number().int(),
  /** The first of them, for navigation. */
  linkId: uuid,
});
export type WorldLink = z.infer<typeof worldLink>;

export const worldData = z.object({
  places: z.array(worldPlace),
  landmarks: z.array(worldLandmark),
  pins: z.array(worldPin),
  links: z.array(worldLink),
  /** Area ids that have grown land, in the order they were added. */
  grown: z.array(uuid),
  counts: z.object({ places: z.number().int(), notes: z.number().int(), openTasks: z.number().int(), suggestions: z.number().int() }),
  /** Last SSE seq at the time of the snapshot: events after it are newer. */
  seq: z.number().int(),
  generatedAt: isoDate,
});
export type WorldData = z.infer<typeof worldData>;

/* ------------------------------------------------------------------ node routes: outputs */

export const mutationResult = z.object({
  node: node,
  place: place.nullable(),
  /** Ids of every node the write touched (descendants of a delete/restore, etc.), including `node`. */
  affected: z.array(uuid),
  /** The activity row this write made (use it for Undo). Null if nothing changed. */
  activityId: uuid.nullable(),
});
export type MutationResult = z.infer<typeof mutationResult>;

export const linkResult = z.object({
  link: link,
  /** False if an identical live link already existed (nothing was written). */
  created: z.boolean(),
  activityId: uuid.nullable(),
});
export type LinkResult = z.infer<typeof linkResult>;

export const mergeResult = z.object({
  node: node,
  merged: z.array(uuid),
  activityId: uuid.nullable(),
});
export type MergeResult = z.infer<typeof mergeResult>;

export const nodeDetail = z.object({
  node: node,
  place: place.nullable(),
  breadcrumb: z.array(crumb),
  /** Live descendants down to `depth` levels (flat; use parentId to nest). */
  children: z.array(node),
  /** Place rows of the node and of the returned children that are places. */
  places: z.array(place),
  /** Live links touching the node or any returned child. */
  links: z.array(link),
  /** Both ends of every link, by id (title, kind, breadcrumb, map place). */
  refs: z.record(nodeRef),
  sources: z.array(source),
  /** UI6: live attachments of the node itself (not of its children). */
  attachments: z.array(attachment).optional(),
  /** UI6: live attachment count per returned child (only those with at least one), for a paperclip on sheet rows. */
  attachmentCounts: z.record(z.number().int()).optional(),
});
export type NodeDetail = z.infer<typeof nodeDetail>;

export const nodeList = z.object({ nodes: z.array(node), nextCursor: z.string().nullable() });
/** REMINDERS S5: GET /tasks?view=todo. `doneSince`: tasks marked done after this are in the list too ("Show N done"). */
export const todoList = z.object({ tasks: z.array(node), doneSince: z.string() });
export type TodoList = z.infer<typeof todoList>;
export type NodeList = z.infer<typeof nodeList>;

/* ------------------------------------------------------------------ search + placement */

export const searchResult = z.object({
  id: uuid,
  kind: nodeKind,
  title: z.string(),
  /** A short excerpt around the match (plain text). */
  snippet: z.string(),
  status: nodeStatus.nullable(),
  score: z.number(),
  /** Why it is in the list: a text match, a fuzzy title match, or a link from a match. */
  via: z.enum(['text', 'title', 'link']),
  /** For `via: link`: the title of the match it is linked from. */
  viaTitle: z.string().nullable(),
  breadcrumb: z.array(crumb),
  /** The place/district/area to highlight on the map. */
  placeId: uuid.nullable(),
  updatedAt: isoDate,
  /**
   * UI6: `node` (default) or `attachment`. For an attachment hit, `id`, `kind`, `title`, `breadcrumb` and
   * `placeId` describe the node it is attached to (open that node's sheet), `snippet` is the matching
   * text, and `attachment` says which file and page.
   */
  hit: z.enum(['node', 'attachment']).optional(),
  attachment: z
    .object({
      id: uuid,
      filename: z.string(),
      mime: z.string(),
      /** 1-based PDF page of the match, or null (no pages / the description). */
      page: z.number().int().nullable(),
    })
    .nullable()
    .optional(),
});
export type SearchResult = z.infer<typeof searchResult>;

export const homeSuggestion = z.object({
  nodeId: uuid,
  title: z.string(),
  kind: nodeKind,
  breadcrumb: z.array(crumb),
  /** Plain reason, e.g. `Mentions “voice”; Spotter holds your voice work`. */
  reason: z.string(),
  /** 0..1 */
  score: z.number(),
});
export type HomeSuggestion = z.infer<typeof homeSuggestion>;

export const linkSuggestion = z.object({
  nodeId: uuid,
  title: z.string(),
  kind: nodeKind,
  breadcrumb: z.array(crumb),
  linkKind: linkKind,
  reason: z.string(),
  score: z.number(),
});
export type LinkSuggestion = z.infer<typeof linkSuggestion>;

export const suggestHomeInput = z.object({
  text: z.string().trim().min(1).max(2000),
  kind: z.enum(['note', 'task', 'idea', 'project', 'decision', 'someday']).default('note'),
});
export type SuggestHomeInput = z.input<typeof suggestHomeInput>;
export const suggestHomeResult = z.object({
  /** Null only if there are no places yet. */
  home: homeSuggestion.nullable(),
  /** Up to 2 other homes. */
  alternates: z.array(homeSuggestion).max(2),
  /** Up to 3 existing items worth linking. */
  links: z.array(linkSuggestion).max(3),
  /**
   * P3: a new home worth making ("New place: Groceries in Personal"), or null. Pass it as
   * `createNode.home` to make it and add the item in one go.
   */
  create: z
    .object({
      kind: z.enum(['place', 'area']),
      title: z.string(),
      /** Where it goes (null: a new area). */
      parentId: uuid.nullable(),
      /** Breadcrumb of where it goes. */
      breadcrumb: z.array(crumb),
      /** Kit piece it will show, or null (a placeholder until an agent builds a model). */
      kit: z.string().nullable(),
      high: z.boolean(),
      reason: z.string(),
    })
    .nullable()
    .optional(),
  /** P3: true when `create` is the best option (show it first). */
  createFirst: z.boolean().optional(),
});
export type SuggestHomeResult = z.infer<typeof suggestHomeResult>;

/* ------------------------------------------------------------------ sync (offline outbox) */

const opId = z.string().min(8).max(80);
export const syncOp = z.discriminatedUnion('op', [
  z.object({ opId, op: z.literal('create_node'), node: createNodeInput }),
  z.object({ opId, op: z.literal('update_node'), id: uuid, patch: updateNodeInput }),
  z.object({ opId, op: z.literal('move_node'), id: uuid, move: moveNodeInput }),
  z.object({ opId, op: z.literal('delete_node'), id: uuid }),
  z.object({ opId, op: z.literal('restore_node'), id: uuid }),
  z.object({ opId, op: z.literal('create_link'), link: createLinkInput }),
  z.object({ opId, op: z.literal('delete_link'), id: uuid }),
]);
export type SyncOp = z.input<typeof syncOp>;

export const syncBody = z.object({ ops: z.array(syncOp).min(1).max(200) });
export type SyncBody = z.input<typeof syncBody>;

export const syncOpResult = z.object({
  opId: z.string(),
  /** ok: applied now. duplicate: this opId was applied before (same result returned). error: not applied. */
  status: z.enum(['ok', 'duplicate', 'error']),
  result: z.union([mutationResult, linkResult]).nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
});
export type SyncOpResult = z.infer<typeof syncOpResult>;
export const syncResult = z.object({ results: z.array(syncOpResult), serverTime: isoDate });
export type SyncResult = z.infer<typeof syncResult>;

/* ------------------------------------------------------------------ activity, suggestions, account */

export const activityList = z.object({ activity: z.array(activity) });
export const undoResult = z.object({
  /** The action that was undone (now `undoneAt` is set). */
  undone: activity,
  /** The new activity row that records the undo. */
  activity: activity,
  affected: z.array(uuid),
});
export type UndoResult = z.infer<typeof undoResult>;

export const suggestionList = z.object({ suggestions: z.array(suggestion), pendingCount: z.number().int() });
export type SuggestionList = z.infer<typeof suggestionList>;
export const suggestionResult = z.object({
  suggestion,
  activityId: uuid.nullable(),
  /** UI4 (added): where to look after an approve: the place it touched and the item in it (null: a place itself). */
  focus: z.object({ placeId: uuid, itemId: uuid.nullable() }).nullable().optional(),
});
export type SuggestionResult = z.infer<typeof suggestionResult>;

/** SUGGESTION TUNING: one version in the rules history. */
export const rulesVersion = z.object({
  version: z.number().int(),
  state: z.enum(['active', 'retired', 'dismissed']),
  createdBy: z.enum(['seed', 'tune', 'you']),
  createdAt: isoDate,
  /** "2 changes", "Edited by you", "Reverted to v1" */
  summary: z.string(),
  ruleCount: z.number().int(),
  /** What changed against the version before it (with why, and the decisions behind it). */
  changes: z.array(ruleChange),
});
export type RulesVersion = z.infer<typeof rulesVersion>;
/** Settings → Suggestion rules: the active list, the history (newest first) and the proposal waiting, if any. */
export const rulesState = z.object({
  /** The active version (0: no rules yet). */
  version: z.number().int(),
  rules: z.array(suggestionRule),
  versions: z.array(rulesVersion),
  /** The pending rules proposal (its row in the tray), or null. */
  pendingSuggestionId: uuid.nullable(),
  bytes: z.number().int(),
  limits: z.object({ maxRules: z.number().int(), maxText: z.number().int(), maxBytes: z.number().int(), maxMessages: z.number().int() }),
});
export type RulesState = z.infer<typeof rulesState>;
/** A rule typed by hand. A new rule leaves `id` out. Rules you write or change are locked from the tuner. */
export const editRuleInput = z.object({
  id: z.string().regex(RULE_ID_RE).optional(),
  text: z.string().trim().min(1).max(MAX_RULE_TEXT),
  applies: z.array(ruleApplies).min(1).max(RULE_JOBS.length),
});
export const putRulesInput = z.object({ baseVersion: z.number().int().min(0), rules: z.array(editRuleInput).max(MAX_RULES) });
export type PutRulesInput = z.input<typeof putRulesInput>;
export const revertRulesInput = z.object({ version: z.number().int().min(1) });
export const rulesResult = z.object({ version: z.number().int(), activityId: uuid.nullable() });
export type RulesResult = z.infer<typeof rulesResult>;
export const suggestionMessageInput = z.object({ body: z.string().trim().min(1).max(2000) });
/** What the runner asks every minute: is a Propose message waiting? */
export const tuneQueue = z.object({ queued: z.number().int(), nextAt: isoDate.nullable() });
export type TuneQueue = z.infer<typeof tuneQueue>;

export const changePasswordInput = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(10, 'At least 10 characters').max(200),
});
export type ChangePasswordInput = z.infer<typeof changePasswordInput>;

export const sessionInfo = z.object({
  /** Opaque id (safe to show); pass it to DELETE /sessions/:id. */
  id: z.string(),
  userAgent: z.string().nullable(),
  createdAt: isoDate,
  lastSeenAt: isoDate,
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof sessionInfo>;

export const meResponse = z.object({
  setupRequired: z.boolean(),
  user: z.object({ id: uuid, username: z.string() }).nullable(),
  csrfToken: z.string().nullable(),
});
/* ------------------------------------------------------------------ web push (REMINDERS) */

/** What the browser's PushManager.subscribe() gives (`subscription.toJSON()`), https only. */
export const pushSubscriptionInput = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((u) => u.startsWith('https://'), 'The push endpoint must be https'),
  keys: z.object({ p256dh: z.string().min(1).max(256), auth: z.string().min(1).max(64) }),
  /** Shown in Settings ("iPhone", "Firefox on Windows"); the server guesses one from the browser when missing. */
  label: z.string().trim().max(60).optional(),
});
export type PushSubscriptionInput = z.input<typeof pushSubscriptionInput>;
export const pushSubscriptionInfo = z.object({
  id: uuid,
  /** The browser compares it with its own subscription to know which row is "this device". */
  endpoint: z.string(),
  label: z.string(),
  createdAt: isoDate,
  lastOkAt: isoDate.nullable(),
  lastError: z.string().nullable(),
  failCount: z.number().int(),
});
export type PushSubscriptionInfo = z.infer<typeof pushSubscriptionInfo>;
export const pushTestInput = z.object({
  /** Only this device (its subscription endpoint); every device when left out. */
  endpoint: z.string().max(2048).optional(),
});
export const pushTestResult = z.object({
  sent: z.number().int(),
  failed: z.number().int(),
  /** Subscriptions the push service said are gone (removed). */
  removed: z.number().int(),
  /** Why the first failure failed, in plain words. */
  error: z.string().nullable(),
});
export type PushTestResult = z.infer<typeof pushTestResult>;

export const okResponse = z.object({ ok: z.literal(true) });
export const errorResponse = z.object({
  error: z.string(),
  message: z.string().optional(),
  fields: z.record(z.array(z.string())).optional(),
  retryAfter: z.number().optional(),
});
export type ErrorResponse = z.infer<typeof errorResponse>;

/* ------------------------------------------------------------------ MCP tokens (P4) */

export const tokenScope = z.enum(['full', 'propose', 'import']);
export type TokenScope = z.infer<typeof tokenScope>;
export const tokenInfo = z.object({
  id: uuid,
  /** Also the actor name shown in activity and revisions for everything this token does. */
  name: actor,
  scope: tokenScope,
  lastUsedAt: isoDate.nullable(),
  revokedAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type TokenInfo = z.infer<typeof tokenInfo>;
export const createTokenInput = z.object({
  name: z.string().trim().min(1).max(64),
  scope: tokenScope.default('full'),
});
export type CreateTokenInput = z.input<typeof createTokenInput>;
export const createTokenResult = z.object({
  token: tokenInfo,
  /** The raw token. Shown ONCE; only its hash is stored. */
  secret: z.string(),
});
export type CreateTokenResult = z.infer<typeof createTokenResult>;
export const mcpSetup = z.object({
  /** The full MCP endpoint, e.g. https://host/mcp */
  url: z.string(),
  /** Shell command for Claude Code (replace <token>). */
  claudeCode: z.string(),
  /** Codex: the config.toml block and the shell line that sets the token variable. */
  codex: z.object({ config: z.string(), env: z.string() }),
});
export type McpSetup = z.infer<typeof mcpSetup>;

/* ------------------------------------------------------------------ SSE events */

const base = { seq: z.number().int(), at: isoDate, actor };
export const NODE_EVENT_OPS = ['created', 'updated', 'moved', 'deleted', 'restored', 'merged', 'reverted'] as const;

export const sseEvent = z.discriminatedUnion('type', [
  /** Sent first on every connection. `seq` is the newest event so far. */
  z.object({ ...base, type: z.literal('hello') }),
  /** A node changed. `node` is the full row after the change; `affected` lists cascaded ids. */
  z.object({
    ...base,
    type: z.literal('node'),
    op: z.enum(NODE_EVENT_OPS),
    node,
    place: place.nullable(),
    affected: z.array(uuid),
  }),
  /** A place row changed on its own (moved on the map, restyled). */
  z.object({ ...base, type: z.literal('place'), place, node }),
  z.object({ ...base, type: z.literal('link'), op: z.enum(['created', 'deleted', 'restored']), link }),
  z.object({ ...base, type: z.literal('suggestion'), op: z.enum(['created', 'approved', 'dismissed', 'updated']), suggestion }),
  z.object({ ...base, type: z.literal('activity'), activity }),
  z.object({ ...base, type: z.literal('settings'), settings }),
  /** The active suggestion rules changed (approved, edited, reverted or undone): refetch GET /rules. */
  z.object({ ...base, type: z.literal('rules'), version: z.number().int() }),
  /** UI6: an attachment was added, changed (text extracted, described), deleted, restored or purged (file gone). */
  z.object({
    ...base,
    type: z.literal('attachment'),
    op: z.enum(['created', 'updated', 'deleted', 'restored', 'purged']),
    attachment,
  }),
  /** The server cannot replay what you missed: refetch (GET /world, open cards). */
  z.object({ ...base, type: z.literal('resync') }),
]);
export type SseEvent = z.infer<typeof sseEvent>;
export type SseEventType = SseEvent['type'];
/** Events a service emits (the bus fills in seq, at and actor). */
export type NewSseEvent = SseEvent extends infer E ? (E extends unknown ? Omit<E, 'seq' | 'at' | 'actor'> : never) : never;

/* ------------------------------------------------------------------ AI mode (ask) */

/** Which CLI answered: Claude Code (Sonnet) normally, Codex when Claude is at its usage limit. */
export const askCli = z.enum(['claude', 'codex']);
export type AskCli = z.infer<typeof askCli>;
export const ASK_MESSAGE_MAX = 4000;
export const askSendInput = z.object({
  /** Leave out to start a new thread; follow-ups pass the thread id they got. */
  threadId: uuid.optional(),
  message: z.string().trim().min(1).max(ASK_MESSAGE_MAX),
});
export type AskSendInput = z.infer<typeof askSendInput>;
export const askSendResult = z.object({ threadId: uuid, runId: uuid });
export type AskSendResult = z.infer<typeof askSendResult>;

/** One step the agent took (a tool call), with a plain label ("Searching", "Adding a place"). */
export const askStep = z.object({ id: z.string(), tool: z.string(), label: z.string() });
export type AskStep = z.infer<typeof askStep>;
export const askMessage = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  /** assistant only: who answered, and the steps it took. */
  cli: askCli.optional(),
  steps: z.array(askStep).optional(),
  /** assistant only: still being written. */
  pending: z.boolean().optional(),
  /** assistant only: the run ended in an error (shown plainly in the chat). */
  error: z.object({ kind: z.string(), message: z.string(), resetAt: isoDate.nullish() }).optional(),
});
export type AskMessage = z.infer<typeof askMessage>;

const askBase = { seq: z.number().int(), runId: z.string() };
/**
 * GET /api/ask/:id/stream (Server-Sent Events). The first event is `snapshot` (the whole thread so far, the
 * open answer included); after that only changes. `Last-Event-ID` resumes; a gap too old to replay gets a
 * fresh snapshot.
 */
export const askEvent = z.discriminatedUnion('type', [
  z.object({ seq: z.number().int(), type: z.literal('snapshot'), messages: z.array(askMessage), running: z.boolean() }),
  /** A run started (the user's message is included so other tabs see it). */
  z.object({ ...askBase, type: z.literal('start'), user: askMessage, answerId: z.string() }),
  /** Which CLI is answering (sent again when it switches to Codex after a usage limit). */
  z.object({ ...askBase, type: z.literal('cli'), cli: askCli, note: z.string().optional() }),
  z.object({ ...askBase, type: z.literal('text'), delta: z.string() }),
  /** A tool call started, or its label got more precise (same id). */
  z.object({ ...askBase, type: z.literal('step'), step: askStep }),
  z.object({ ...askBase, type: z.literal('done'), text: z.string(), cli: askCli }),
  z.object({
    ...askBase,
    type: z.literal('error'),
    /** limit (usage limit, `resetAt` when known), busy, cancelled, failed, unavailable */
    kind: z.string(),
    message: z.string(),
    resetAt: isoDate.nullish(),
  }),
]);
export type AskEvent = z.infer<typeof askEvent>;

const ASK_LABELS: Record<string, string> = {
  search: 'Searching',
  get_node: 'Reading',
  get_context: 'Reading',
  get_links: 'Reading links',
  list_tasks: 'Reading tasks',
  get_activity: 'Reading activity',
  list_suggestions: 'Reading suggestions',
  get_world: 'Looking at the map',
  find_sources: 'Reading sources',
  read_attachment: 'Reading a file',
  update_node: 'Editing',
  move_node: 'Moving',
  set_status: 'Updating a task',
  link: 'Linking',
  unlink: 'Unlinking',
  merge_nodes: 'Merging',
  delete_node: 'Deleting',
  restore_node: 'Restoring',
  purge_node: 'Deleting for good',
  bulk_apply: 'Making changes',
  propose: 'Suggesting',
  withdraw_suggestion: 'Withdrawing a suggestion',
  resolve_suggestion: 'Reviewing a suggestion',
  set_summary: 'Writing a summary',
};
const KIND_WORD: Record<string, string> = {
  area: 'an area',
  district: 'a district',
  place: 'a place',
  project: 'a project',
  task: 'a task',
  note: 'a note',
  idea: 'an idea',
  someday: 'a someday idea',
  decision: 'a decision',
};

/** A plain label for a tool call (`mcp__atlas__create_node` + its input → "Adding a place"). */
export function askToolLabel(tool: string, input?: unknown): string {
  const name = tool.replace(/^mcp__atlas__/, '');
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (name === 'create_node') {
    const kind = typeof args.kind === 'string' ? args.kind : null;
    return kind && KIND_WORD[kind] ? `Adding ${KIND_WORD[kind]}` : 'Adding';
  }
  if (name === 'propose') {
    const op = (args.op && typeof args.op === 'object' ? args.op : {}) as Record<string, unknown>;
    const node = (op.node && typeof op.node === 'object' ? op.node : {}) as Record<string, unknown>;
    const kind = typeof node.kind === 'string' ? node.kind : null;
    return op.op === 'create_node' && kind && KIND_WORD[kind] ? `Suggesting ${KIND_WORD[kind]}` : 'Suggesting';
  }
  return ASK_LABELS[name] ?? 'Working';
}

/* ------------------------------------------------------------------ route registry */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export interface RouteDef {
  method: HttpMethod;
  /** Relative to /api. `:name` segments are filled from `params`. */
  path: string;
  /** Needs a signed-in session. */
  auth: boolean;
  /** Needs Origin + x-csrf-token. */
  csrf: boolean;
  params?: z.ZodTypeAny;
  query?: z.ZodTypeAny;
  body?: z.ZodTypeAny;
  res: z.ZodTypeAny;
  /** Server-sent events (the client uses `subscribe`, not `call`). */
  stream?: true;
  /** UI6: the request body is not JSON (multipart upload); use the dedicated client method, not `call`. */
  raw?: true;
}

const idParam = z.object({ id: uuid });
const csvOf = <T extends z.ZodTypeAny>(item: T) =>
  z
    .string()
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
    )
    .pipe(z.array(item));

export const routes = {
  /* existing auth routes (P0) */
  health: {
    method: 'GET',
    path: '/health',
    auth: false,
    csrf: false,
    /** UI6: `storage` is the attachment file total with the 5 GB warning flag. */
    res: z.object({ ok: z.boolean(), storage: storageInfo.optional() }),
  },
  me: { method: 'GET', path: '/me', auth: false, csrf: false, res: meResponse },
  setup: {
    method: 'POST',
    path: '/setup',
    auth: false,
    csrf: true,
    body: z.object({ setupCode: z.string(), username: z.string(), password: z.string() }),
    res: okResponse,
  },
  login: {
    method: 'POST',
    path: '/login',
    auth: false,
    csrf: true,
    body: z.object({ username: z.string(), password: z.string() }),
    res: okResponse,
  },
  logout: { method: 'POST', path: '/logout', auth: true, csrf: true, res: okResponse },

  /* world */
  world: { method: 'GET', path: '/world', auth: true, csrf: false, res: worldData },

  /* nodes */
  listNodes: {
    method: 'GET',
    path: '/nodes',
    auth: true,
    csrf: false,
    query: z.object({
      parentId: uuid.optional(),
      kinds: csvOf(nodeKind).optional(),
      status: nodeStatus.optional(),
      /** `1` returns only soft-deleted nodes (trash). */
      deleted: z.enum(['0', '1']).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      cursor: z.string().optional(),
    }),
    res: nodeList,
  },
  getNode: {
    method: 'GET',
    path: '/nodes/:id',
    auth: true,
    csrf: false,
    params: idParam,
    query: z.object({ depth: z.coerce.number().int().min(0).max(3).optional() }),
    res: nodeDetail,
  },
  createNode: { method: 'POST', path: '/nodes', auth: true, csrf: true, body: createNodeInput, res: mutationResult },
  mergeNodes: { method: 'POST', path: '/nodes/merge', auth: true, csrf: true, body: mergeNodesInput, res: mergeResult },
  patchNode: {
    method: 'PATCH',
    path: '/nodes/:id',
    auth: true,
    csrf: true,
    params: idParam,
    body: updateNodeInput,
    res: mutationResult,
  },
  moveNode: {
    method: 'POST',
    path: '/nodes/:id/move',
    auth: true,
    csrf: true,
    params: idParam,
    body: moveNodeInput,
    res: mutationResult,
  },
  deleteNode: { method: 'DELETE', path: '/nodes/:id', auth: true, csrf: true, params: idParam, res: mutationResult },
  /* LOCATIONS: one location at a time (a node update underneath: revision, activity, undo, SSE) */
  addLocation: { method: 'POST', path: '/nodes/:id/locations', auth: true, csrf: true, params: idParam, body: locationInput, res: mutationResult },
  updateLocation: {
    method: 'PATCH',
    path: '/nodes/:id/locations/:loc',
    auth: true,
    csrf: true,
    params: z.object({ id: uuid, loc: uuid }),
    body: locationPatch,
    res: mutationResult,
  },
  removeLocation: { method: 'DELETE', path: '/nodes/:id/locations/:loc', auth: true, csrf: true, params: z.object({ id: uuid, loc: uuid }), res: mutationResult },
  restoreNode: {
    method: 'POST',
    path: '/nodes/:id/restore',
    auth: true,
    csrf: true,
    params: idParam,
    res: mutationResult,
  },
  listRevisions: {
    method: 'GET',
    path: '/nodes/:id/revisions',
    auth: true,
    csrf: false,
    params: idParam,
    res: z.object({ revisions: z.array(revision) }),
  },
  restoreRevision: {
    method: 'POST',
    path: '/nodes/:id/revisions/:rev/restore',
    auth: true,
    csrf: true,
    params: z.object({ id: uuid, rev: uuid }),
    res: mutationResult,
  },

  /* links */
  createLink: { method: 'POST', path: '/links', auth: true, csrf: true, body: createLinkInput, res: linkResult },
  deleteLink: {
    method: 'DELETE',
    path: '/links/:id',
    auth: true,
    csrf: true,
    params: idParam,
    res: z.object({ link: link, activityId: uuid.nullable() }),
  },

  /* search + placement */
  search: {
    method: 'GET',
    path: '/search',
    auth: true,
    csrf: false,
    query: z.object({
      q: z.string().max(200),
      types: csvOf(nodeKind).optional(),
      under: uuid.optional(),
      limit: z.coerce.number().int().min(1).max(50).optional(),
      /** UI6: `0` leaves out attachment hits (default: they are included). */
      attachments: z.enum(['0', '1']).optional(),
    }),
    res: z.object({ results: z.array(searchResult) }),
  },
  /** UI6: searches that found nothing, newest first. */
  searchMisses: {
    method: 'GET',
    path: '/search/misses',
    auth: true,
    csrf: false,
    query: z.object({ limit: z.coerce.number().int().min(1).max(500).optional() }),
    res: z.object({ misses: z.array(searchMiss) }),
  },
  suggestHome: {
    method: 'POST',
    path: '/suggest-home',
    auth: true,
    csrf: true,
    body: suggestHomeInput,
    res: suggestHomeResult,
  },

  /* activity */
  activity: {
    method: 'GET',
    path: '/activity',
    auth: true,
    csrf: false,
    query: z.object({ since: isoDate.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }),
    res: activityList,
  },
  undo: { method: 'POST', path: '/activity/:id/undo', auth: true, csrf: true, params: idParam, res: undoResult },

  /* suggestions */
  /* REMINDERS S5: the To do list (every open task, and those marked done in the last 24 h) */
  listTodo: {
    method: 'GET',
    path: '/tasks',
    auth: true,
    csrf: false,
    query: z.object({ view: z.literal('todo').optional() }),
    res: todoList,
  },
  listSuggestions: {
    method: 'GET',
    path: '/suggestions',
    auth: true,
    csrf: false,
    query: z.object({ state: suggestionState.optional() }),
    res: suggestionList,
  },
  approveSuggestion: {
    method: 'POST',
    path: '/suggestions/:id/approve',
    auth: true,
    csrf: true,
    params: idParam,
    res: suggestionResult,
  },
  dismissSuggestion: {
    method: 'POST',
    path: '/suggestions/:id/dismiss',
    auth: true,
    csrf: true,
    params: idParam,
    res: suggestionResult,
  },
  /** LOCATIONS: edit the locations a pending create/update suggestion would set (e.g. a project's folder) before approving. */
  setSuggestionLocations: {
    method: 'PUT',
    path: '/suggestions/:id/locations',
    auth: true,
    csrf: true,
    params: idParam,
    body: z.object({ locations: locationList }),
    res: suggestion,
  },

  /* suggestion rules (SUGGESTION TUNING; docs/TUNING-NOTES.md) */
  getRules: { method: 'GET', path: '/rules', auth: true, csrf: false, res: rulesState },
  /** Edit the rules by hand: a new version (rules you write or change are locked from the tuner). */
  putRules: { method: 'PUT', path: '/rules', auth: true, csrf: true, body: putRulesInput, res: rulesResult },
  /** Make an older version's rules the next version (the history stays linear). */
  revertRules: { method: 'POST', path: '/rules/revert', auth: true, csrf: true, body: revertRulesInput, res: rulesResult },
  /** Propose: tell the tuner what to change in a rules proposal. It revises the proposal in place and answers in the thread. */
  sendSuggestionMessage: {
    method: 'POST',
    path: '/suggestions/:id/messages',
    auth: true,
    csrf: true,
    params: idParam,
    body: suggestionMessageInput,
    res: suggestion,
  },
  /** "Could not revise · Try again": queue the same message again. */
  retrySuggestionRevision: { method: 'POST', path: '/suggestions/:id/revision/retry', auth: true, csrf: true, params: idParam, res: suggestion },
  /** Runner only (Bearer propose/full token, no session): how many Propose messages wait for the tuner. */
  tuneQueue: { method: 'GET', path: '/tune/queue', auth: false, csrf: false, res: tuneQueue },

  /* settings */
  getSettings: { method: 'GET', path: '/settings', auth: true, csrf: false, res: settings },
  putSettings: { method: 'PUT', path: '/settings', auth: true, csrf: true, body: settingsPatch, res: settings },
  importStatus: { method: 'GET', path: '/import/status', auth: true, csrf: false, res: importStatus },
  /* Bearer-only importer and runner routes. They use their own scope guards. */
  importUpload: { method: 'POST', path: '/import', auth: false, csrf: false, body: importBatch, res: importReceipt },
  importClaim: { method: 'POST', path: '/import/claim', auth: false, csrf: false, body: importClaim, res: importClaimResult },
  importAck: { method: 'POST', path: '/import/ack', auth: false, csrf: false, body: importAck, res: z.object({ proposed: z.number().int().nonnegative() }) },
  importRelease: { method: 'POST', path: '/import/release', auth: false, csrf: false, body: importLease, res: z.object({ ok: z.boolean() }) },
  /** LOCATIONS: the importer's per-session working folders (import scope). */
  importSessions: { method: 'POST', path: '/import/sessions', auth: false, csrf: false, body: importSessionBatch, res: importSessionReceipt },

  /* web push (REMINDERS). The service worker's push handler always shows a notification. */
  getPushKey: { method: 'GET', path: '/push/key', auth: true, csrf: false, res: z.object({ publicKey: z.string() }) },
  listPushSubscriptions: { method: 'GET', path: '/push/subscriptions', auth: true, csrf: false, res: z.object({ subscriptions: z.array(pushSubscriptionInfo) }) },
  /** Saves (or refreshes) this browser's subscription; the same endpoint twice is one row. */
  savePushSubscription: { method: 'POST', path: '/push/subscriptions', auth: true, csrf: true, body: pushSubscriptionInput, res: pushSubscriptionInfo },
  deletePushSubscription: { method: 'DELETE', path: '/push/subscriptions/:id', auth: true, csrf: true, params: idParam, res: okResponse },
  /** The address the backup email goes to (read-only, from the server's environment). Null: email is not set up. */
  getBackupEmail: { method: 'GET', path: '/push/email', auth: true, csrf: false, res: z.object({ address: z.string().nullable() }) },
  /** Sends a real test notification to this device (or all of them). */
  pushTest: { method: 'POST', path: '/push/test', auth: true, csrf: true, body: pushTestInput, res: pushTestResult },

  /* account */
  changePassword: {
    method: 'POST',
    path: '/account/password',
    auth: true,
    csrf: true,
    body: changePasswordInput,
    res: okResponse,
  },
  listSessions: {
    method: 'GET',
    path: '/sessions',
    auth: true,
    csrf: false,
    res: z.object({ sessions: z.array(sessionInfo) }),
  },
  deleteSession: {
    method: 'DELETE',
    path: '/sessions/:id',
    auth: true,
    csrf: true,
    params: z.object({ id: z.string().min(1).max(128) }),
    res: okResponse,
  },

  /* attachments (UI6). The file bytes live at GET /api/attachments/:id/file (session cookie; not in this
     registry: it is binary, supports Range, `?download=1` forces a download). */
  listAttachments: {
    method: 'GET',
    path: '/nodes/:id/attachments',
    auth: true,
    csrf: false,
    params: idParam,
    query: z.object({ deleted: z.enum(['0', '1']).optional() }),
    res: z.object({ attachments: z.array(attachment) }),
  },
  /**
   * multipart/form-data with ONE `file` part (streamed to disk; 413 `too_large` over the limit, 400
   * `no_file`). Use `client.uploadAttachment`. 201 when new, 200 when the node already had the same bytes.
   */
  uploadAttachment: {
    method: 'POST',
    path: '/nodes/:id/attachments',
    auth: true,
    csrf: true,
    params: idParam,
    res: uploadResult,
    raw: true,
  },
  getAttachment: { method: 'GET', path: '/attachments/:id', auth: true, csrf: false, params: idParam, res: attachment },
  deleteAttachment: {
    method: 'DELETE',
    path: '/attachments/:id',
    auth: true,
    csrf: true,
    params: idParam,
    res: attachmentResult,
  },
  restoreAttachment: {
    method: 'POST',
    path: '/attachments/:id/restore',
    auth: true,
    csrf: true,
    params: idParam,
    res: attachmentResult,
  },
  /** Permanent: removes the file. Only for attachments that are in the trash. */
  purgeAttachment: { method: 'POST', path: '/attachments/:id/purge', auth: true, csrf: true, params: idParam, res: okResponse },

  /* MCP tokens + client setup (P4). The MCP endpoint itself is /mcp (not under /api), Bearer auth. */
  listTokens: { method: 'GET', path: '/tokens', auth: true, csrf: false, res: z.object({ tokens: z.array(tokenInfo) }) },
  createToken: { method: 'POST', path: '/tokens', auth: true, csrf: true, body: createTokenInput, res: createTokenResult },
  deleteToken: {
    method: 'DELETE',
    path: '/tokens/:id',
    auth: true,
    csrf: true,
    params: idParam,
    res: z.object({ token: tokenInfo }),
  },
  mcpSetup: { method: 'GET', path: '/mcp/setup', auth: true, csrf: false, res: mcpSetup },

  /* AI mode: a question goes to the user's Claude Code on the server; the answer streams on askStream */
  askSend: { method: 'POST', path: '/ask', auth: true, csrf: true, body: askSendInput, res: askSendResult },
  /** Stops the answer being written (kills the CLI); the thread stays for follow-ups. */
  askCancel: { method: 'POST', path: '/ask/:id/cancel', auth: true, csrf: true, params: idParam, res: okResponse },
  /** Ends the thread (closing AI mode): stops any answer and forgets the conversation. */
  askEnd: { method: 'DELETE', path: '/ask/:id', auth: true, csrf: true, params: idParam, res: okResponse },
  askStream: { method: 'GET', path: '/ask/:id/stream', auth: true, csrf: false, params: idParam, res: askEvent, stream: true },

  /* live + offline */
  events: { method: 'GET', path: '/events', auth: true, csrf: false, res: sseEvent, stream: true },
  sync: { method: 'POST', path: '/sync', auth: true, csrf: true, body: syncBody, res: syncResult },
} as const satisfies Record<string, RouteDef>;

export type Routes = typeof routes;
export type RouteName = keyof Routes;
type In<S> = S extends z.ZodTypeAny ? z.input<S> : undefined;
type Out<S> = S extends z.ZodTypeAny ? z.output<S> : undefined;
/** What a caller sends for a route (params, query, body). */
export type RouteRequest<K extends RouteName> = {
  params: In<Routes[K] extends { params: infer P } ? P : undefined>;
  query: In<Routes[K] extends { query: infer Q } ? Q : undefined>;
  body: In<Routes[K] extends { body: infer B } ? B : undefined>;
};
/** What the server parses (after transforms and defaults). */
export type RouteInput<K extends RouteName> = {
  params: Out<Routes[K] extends { params: infer P } ? P : undefined>;
  query: Out<Routes[K] extends { query: infer Q } ? Q : undefined>;
  body: Out<Routes[K] extends { body: infer B } ? B : undefined>;
};
export type RouteResponse<K extends RouteName> = z.output<Routes[K]['res']>;
