// P2: the brain tables (see migrations/0002_core.sql). Re-exported from schema.ts.
// The generated `search` tsvector column of `nodes` is not mapped: it is only used through raw SQL.
import { bigint, bigserial, boolean, doublePrecision, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const nodes = pgTable('nodes', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  bodyMd: text('body_md').notNull().default(''),
  status: text('status'),
  priority: integer('priority').notNull().default(0),
  dueAt: ts('due_at'),
  // REMINDERS (migration 0008): all-day due, and minutes before the due time (at most 2, unique, ascending)
  dueAllDay: boolean('due_all_day').notNull().default(false),
  reminders: integer('reminders').array().notNull().default([]),
  revisitAt: ts('revisit_at'),
  parentId: uuid('parent_id'),
  sort: doublePrecision('sort').notNull().default(0),
  slot: text('slot'),
  // UI6 (migration 0004): agent-written summary of what a project/area/district/place holds
  summary: text('summary'),
  summaryAt: ts('summary_at'),
  // LOCATIONS (migration 0007): [{id, kind, value, label}]
  locations: jsonb('locations').$type<{ id: string; kind: 'folder' | 'file' | 'url'; value: string; label: string | null }[]>().notNull().default([]),
  createdBy: text('created_by').notNull().default('you'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
});

export const assets = pgTable('assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  tags: text('tags').array().notNull().default([]),
  glbPath: text('glb_path'),
  previewPath: text('preview_path'),
  styleVersion: text('style_version'),
  status: text('status').notNull().default('queued'),
  specJson: jsonb('spec_json'),
  createdBy: text('created_by').notNull().default('you'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const assetJobs = pgTable('asset_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  nodeId: uuid('node_id'),
  spec: jsonb('spec').notNull().default({}),
  status: text('status').notNull().default('queued'),
  claimedBy: text('claimed_by'),
  attempts: integer('attempts').notNull().default(0),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const places = pgTable('places', {
  nodeId: uuid('node_id').primaryKey(),
  x: doublePrecision('x').notNull(),
  z: doublePrecision('z').notNull(),
  lat: doublePrecision('lat'),
  lon: doublePrecision('lon'),
  footprintM: doublePrecision('footprint_m'),
  address: text('address').notNull(),
  revealRadiusM: doublePrecision('reveal_radius_m'),
  growRadiusM: doublePrecision('grow_radius_m'),
  scene: text('scene'),
  kit: text('kit'),
  scale: doublePrecision('scale'),
  labelX: doublePrecision('label_x'),
  labelZ: doublePrecision('label_z'),
  labelY: doublePrecision('label_y'),
  assetId: uuid('asset_id'),
  placedBy: text('placed_by').notNull().default('you'),
});

export const landmarks = pgTable('landmarks', {
  id: uuid('id').primaryKey().defaultRandom(),
  ownerId: uuid('owner_id').notNull(),
  asset: text('asset').notNull(),
  x: doublePrecision('x').notNull(),
  z: doublePrecision('z').notNull(),
  lat: doublePrecision('lat'),
  lon: doublePrecision('lon'),
  scale: doublePrecision('scale'),
  heading: doublePrecision('heading'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const links = pgTable('links', {
  id: uuid('id').primaryKey().defaultRandom(),
  src: uuid('src').notNull(),
  dst: uuid('dst').notNull(),
  kind: text('kind').notNull().default('related'),
  reason: text('reason'),
  state: text('state').notNull().default('approved'),
  createdBy: text('created_by').notNull().default('you'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
});

export const suggestions = pgTable('suggestions', {
  id: uuid('id').primaryKey().defaultRandom(),
  opJson: jsonb('op_json').notNull(),
  title: text('title').notNull(),
  reason: text('reason').notNull().default(''),
  sourceRef: text('source_ref'),
  importExcerptId: text('import_excerpt_id'),
  createdBy: text('created_by').notNull(),
  state: text('state').notNull().default('pending'),
  createdAt: ts('created_at').notNull().defaultNow(),
  resolvedAt: ts('resolved_at'),
  // SUGGESTION TUNING (migration 0009): the "Propose" revision state of a rules proposal
  revision: text('revision').notNull().default('none'),
  revisionNote: text('revision_note'),
  revisionUntil: ts('revision_until'),
  revisionStartedAt: ts('revision_started_at'),
});

/** SUGGESTION TUNING (migration 0009): the learned rules, one row per version (see services/rules.ts). */
export const suggestionRules = pgTable('suggestion_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  version: integer('version').notNull().unique(),
  rulesJson: jsonb('rules_json').notNull(),
  changesJson: jsonb('changes_json').notNull().default([]),
  statsJson: jsonb('stats_json').notNull().default({}),
  summary: text('summary').notNull().default(''),
  createdBy: text('created_by').notNull(),
  state: text('state').notNull(),
  baseVersion: integer('base_version').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** SUGGESTION TUNING (migration 0009): the thread under a rules proposal (the user's messages and the tuner's replies). */
export const suggestionMessages = pgTable('suggestion_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  suggestionId: uuid('suggestion_id').notNull(),
  author: text('author').notNull(),
  body: text('body').notNull(),
  diff: jsonb('diff'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

/** SUGGESTION TUNING (migration 0009): proposals the server refused (already dismissed, or stale). */
export const suggestionDrops = pgTable('suggestion_drops', {
  id: uuid('id').primaryKey().defaultRandom(),
  reason: text('reason').notNull(),
  title: text('title').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const revisions = pgTable('revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  nodeId: uuid('node_id').notNull(),
  snapshotJson: jsonb('snapshot_json').notNull(),
  reason: text('reason').notNull().default('update'),
  actor: text('actor').notNull(),
  at: ts('at').notNull().defaultNow(),
});

export const activityLog = pgTable('activity', {
  id: uuid('id').primaryKey().defaultRandom(),
  seq: bigserial('seq', { mode: 'number' }).notNull(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  targetId: uuid('target_id'),
  targetKind: text('target_kind'),
  targetTitle: text('target_title'),
  summary: text('summary').notNull(),
  whereText: text('where_text'),
  undoJson: jsonb('undo_json'),
  undoneAt: ts('undone_at'),
  at: ts('at').notNull().defaultNow(),
});

export const sources = pgTable('sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  nodeId: uuid('node_id').notNull(),
  tool: text('tool').notNull(),
  sessionId: text('session_id'),
  path: text('path'),
  excerpt: text('excerpt').notNull().default(''),
  url: text('url'),
  at: ts('at').notNull().defaultNow(),
});

export const appSettings = pgTable('settings', {
  id: integer('id').primaryKey(),
  palette: text('palette').notNull().default('day'),
  primaryColor: text('primary_color').notNull().default('#0a84ff'),
  secondaryColor: text('secondary_color').notNull().default('#34c759'),
  placeView: text('place_view').notNull().default('cards'),
  // UI4 (migration 0003)
  theme: text('theme').notNull().default('system'),
  islandStyle: text('island_style').notNull().default('auto'),
  islandCustom: jsonb('island_custom'),
  // REMINDERS (migration 0008)
  timeZone: text('time_zone').notNull().default('America/Los_Angeles'),
  allDayReminderTime: text('all_day_reminder_time').notNull().default('09:00'),
  defaultReminders: integer('default_reminders').array().notNull().default([0, 1440]),
  emailBackup: boolean('email_backup').notNull().default(true),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** REMINDERS (migration 0008): a browser or phone that turned notifications on (Web Push). */
export const pushSubscriptions = pgTable('push_subscriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  label: text('label').notNull().default(''),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastOkAt: ts('last_ok_at'),
  lastError: text('last_error'),
  failCount: integer('fail_count').notNull().default(0),
});

/** REMINDERS (migration 0008): the ledger that blocks duplicate reminders (unique per node, offset and due time). */
export const reminderSends = pgTable('reminder_sends', {
  id: uuid('id').primaryKey().defaultRandom(),
  nodeId: uuid('node_id').notNull(),
  offsetMin: integer('offset_min').notNull(),
  dueAt: ts('due_at').notNull(),
  fireAt: ts('fire_at').notNull(),
  state: text('state').notNull(),
  channels: jsonb('channels').$type<Record<string, unknown>>().notNull().default({}),
  attempts: integer('attempts').notNull().default(0),
  nextAttemptAt: ts('next_attempt_at'),
  error: text('error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  sentAt: ts('sent_at'),
});

export const tokens = pgTable('tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  hash: text('hash').notNull(),
  scope: text('scope').notNull().default('full'),
  lastUsedAt: ts('last_used_at'),
  revokedAt: ts('revoked_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const importExcerpts = pgTable('import_excerpts', {
  id: text('id').primaryKey(),
  tool: text('tool').notNull(),
  sessionId: text('session_id').notNull(),
  at: ts('at').notNull(),
  project: text('project').notNull(),
  role: text('role').notNull(),
  text: text('text').notNull(),
  textHash: text('text_hash').notNull().unique(),
  receivedAt: ts('received_at').notNull().defaultNow(),
  claimId: uuid('claim_id'),
  claimedBy: uuid('claimed_by'),
  claimUntil: ts('claim_until'),
  processedAt: ts('processed_at'),
});

// LOCATIONS (migration 0007): each chat session's working folder, from the importer
export const importSessions = pgTable(
  'import_sessions',
  {
    tool: text('tool').notNull(),
    sessionId: text('session_id').notNull(),
    cwd: text('cwd').notNull(),
    project: text('project').notNull().default(''),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tool, t.sessionId] })],
);

export const syncOps = pgTable('sync_ops', {
  opId: text('op_id').primaryKey(),
  resultJson: jsonb('result_json').notNull(),
  at: ts('at').notNull().defaultNow(),
});

// UI6 (migration 0004). The chunks' generated `search` tsvector is not mapped (raw SQL only).
export const attachments = pgTable('attachments', {
  id: uuid('id').primaryKey().defaultRandom(),
  nodeId: uuid('node_id').notNull(),
  filename: text('filename').notNull(),
  mime: text('mime').notNull(),
  size: bigint('size', { mode: 'number' }).notNull(),
  sha256: text('sha256').notNull(),
  storagePath: text('storage_path').notNull(),
  textStatus: text('text_status').notNull().default('none'),
  describeStatus: text('describe_status').notNull().default('none'),
  pageCount: integer('page_count'),
  description: text('description'),
  createdBy: text('created_by').notNull().default('you'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  deletedAt: ts('deleted_at'),
});

export const attachmentChunks = pgTable(
  'attachment_chunks',
  {
    attachmentId: uuid('attachment_id').notNull(),
    ordinal: integer('ordinal').notNull(),
    page: integer('page'),
    source: text('source').notNull().default('text'),
    text: text('text').notNull(),
  },
  (t) => [primaryKey({ columns: [t.attachmentId, t.ordinal] })],
);

export const searchMisses = pgTable('search_misses', {
  id: uuid('id').primaryKey().defaultRandom(),
  query: text('query').notNull(),
  actor: text('actor').notNull(),
  at: ts('at').notNull().defaultNow(),
});
