-- P2: the brain. Nodes, links, places, assets, suggestions, revisions, activity, sources, settings, tokens.
-- (No gazetteer / real_place: the island is our own, PLAN 1a.)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE nodes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('area','district','place','project','idea','task','note','someday','decision')),
  title text NOT NULL,
  body_md text NOT NULL DEFAULT '',
  status text CHECK (status IN ('open','done','archived')),
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 3),
  due_at timestamptz,
  revisit_at timestamptz,
  parent_id uuid REFERENCES nodes(id),
  sort double precision NOT NULL DEFAULT 0,
  slot text,
  created_by text NOT NULL DEFAULT 'you',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body_md, '')), 'B')
  ) STORED
);
CREATE INDEX nodes_parent_idx ON nodes (parent_id);
CREATE INDEX nodes_kind_idx ON nodes (kind) WHERE deleted_at IS NULL;
CREATE INDEX nodes_updated_idx ON nodes (updated_at DESC);
CREATE INDEX nodes_search_idx ON nodes USING gin (search);
CREATE INDEX nodes_title_trgm_idx ON nodes USING gin (title gin_trgm_ops);

CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('kit','custom','placeholder')),
  name text NOT NULL,
  tags text[] NOT NULL DEFAULT '{}',
  glb_path text,
  preview_path text,
  style_version text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','building','ready','failed')),
  spec_json jsonb,
  created_by text NOT NULL DEFAULT 'you',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE asset_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid REFERENCES nodes(id),
  spec jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','claimed','done','failed')),
  claimed_by text,
  attempts integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Map position of area / district / place nodes. x, z are meters in the island frame.
CREATE TABLE places (
  node_id uuid PRIMARY KEY REFERENCES nodes(id),
  x double precision NOT NULL,
  z double precision NOT NULL,
  lat double precision,
  lon double precision,
  footprint_m double precision,
  address text NOT NULL,
  reveal_radius_m double precision,
  grow_radius_m double precision,
  scene text,
  kit text,
  scale double precision,
  label_x double precision,
  label_z double precision,
  label_y double precision,
  asset_id uuid REFERENCES assets(id),
  placed_by text NOT NULL DEFAULT 'you'
);
-- Addresses are never reused, not even after a delete: no partial index.
CREATE UNIQUE INDEX places_address_idx ON places (address);

-- Extra landmark models on the map (a stadium, a hillside letter...). Clicking one selects its owner.
CREATE TABLE landmarks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES nodes(id),
  asset text NOT NULL,
  x double precision NOT NULL,
  z double precision NOT NULL,
  lat double precision,
  lon double precision,
  scale double precision,
  heading double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  src uuid NOT NULL REFERENCES nodes(id),
  dst uuid NOT NULL REFERENCES nodes(id),
  kind text NOT NULL DEFAULT 'related' CHECK (kind IN ('related','supports','part_of','blocks','mentions')),
  reason text,
  state text NOT NULL DEFAULT 'approved' CHECK (state IN ('approved','suggested','dismissed')),
  created_by text NOT NULL DEFAULT 'you',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CHECK (src <> dst)
);
CREATE UNIQUE INDEX links_live_idx ON links (src, dst, kind) WHERE deleted_at IS NULL;
CREATE INDEX links_src_idx ON links (src);
CREATE INDEX links_dst_idx ON links (dst);

CREATE TABLE suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  op_json jsonb NOT NULL,
  title text NOT NULL,
  reason text NOT NULL DEFAULT '',
  source_ref text,
  created_by text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX suggestions_state_idx ON suggestions (state, created_at DESC);

CREATE TABLE revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL,
  snapshot_json jsonb NOT NULL,
  reason text NOT NULL DEFAULT 'update',
  actor text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX revisions_node_idx ON revisions (node_id, at DESC);

CREATE TABLE activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  target_id uuid,
  target_kind text,
  target_title text,
  summary text NOT NULL,
  where_text text,
  undo_json jsonb,
  undone_at timestamptz,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX activity_seq_idx ON activity (seq);
CREATE INDEX activity_at_idx ON activity (at DESC);

CREATE TABLE sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL REFERENCES nodes(id),
  tool text NOT NULL CHECK (tool IN ('codex','claude','canvas','manual')),
  session_id text,
  path text,
  excerpt text NOT NULL DEFAULT '' CHECK (length(excerpt) <= 2048),
  url text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sources_node_idx ON sources (node_id);

-- One row, id = 1.
CREATE TABLE settings (
  id integer PRIMARY KEY CHECK (id = 1),
  palette text NOT NULL DEFAULT 'day' CHECK (palette IN ('day','golden','dusk','night')),
  primary_color text NOT NULL DEFAULT '#0a84ff',
  secondary_color text NOT NULL DEFAULT '#34c759',
  place_view text NOT NULL DEFAULT 'cards' CHECK (place_view IN ('cards','sheet')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings (id) VALUES (1);

-- MCP tokens (used from P4).
CREATE TABLE tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  hash text NOT NULL UNIQUE,
  scope text NOT NULL DEFAULT 'full' CHECK (scope IN ('full','propose')),
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Offline outbox replays: each client op id is applied at most once.
CREATE TABLE sync_ops (
  op_id text PRIMARY KEY,
  result_json jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
