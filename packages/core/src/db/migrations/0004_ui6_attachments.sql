-- UI round 6: attachments (files on the data volume), their searchable text chunks, node summaries,
-- and a log of searches that found nothing.

CREATE TABLE attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL REFERENCES nodes(id),
  filename text NOT NULL,
  mime text NOT NULL,
  size bigint NOT NULL,
  sha256 text NOT NULL,
  -- relative to the data dir, e.g. files/<id>
  storage_path text NOT NULL,
  -- none: nothing to extract / nothing found; pending: queued; done; failed
  text_status text NOT NULL DEFAULT 'none' CHECK (text_status IN ('none','pending','done','failed')),
  describe_status text NOT NULL DEFAULT 'none' CHECK (describe_status IN ('none','pending','done','failed')),
  page_count integer,
  description text,
  created_by text NOT NULL DEFAULT 'you',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX attachments_node_idx ON attachments (node_id, created_at DESC);
CREATE INDEX attachments_sha_idx ON attachments (node_id, sha256) WHERE deleted_at IS NULL;
CREATE INDEX attachments_text_pending_idx ON attachments (created_at) WHERE text_status = 'pending';
CREATE INDEX attachments_describe_pending_idx ON attachments (created_at) WHERE describe_status = 'pending';
CREATE INDEX attachments_filename_trgm_idx ON attachments USING gin (filename gin_trgm_ops);

CREATE TABLE attachment_chunks (
  attachment_id uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  -- 1-based PDF page, null when the source has no pages
  page integer,
  -- 'text' = extracted by the server, 'describe' = written by the describe job (replaced when it runs again)
  source text NOT NULL DEFAULT 'text' CHECK (source IN ('text','describe')),
  text text NOT NULL,
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
  PRIMARY KEY (attachment_id, ordinal)
);
CREATE INDEX attachment_chunks_search_idx ON attachment_chunks USING gin (search);

-- a short summary of projects/areas/districts/places, written by the nightly agent job
ALTER TABLE nodes ADD COLUMN summary text;
ALTER TABLE nodes ADD COLUMN summary_at timestamptz;

CREATE TABLE search_misses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  query text NOT NULL,
  actor text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX search_misses_at_idx ON search_misses (at DESC);
