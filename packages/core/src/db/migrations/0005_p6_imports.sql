ALTER TABLE tokens DROP CONSTRAINT tokens_scope_check;
ALTER TABLE tokens ADD CONSTRAINT tokens_scope_check CHECK (scope IN ('full', 'propose', 'import'));

CREATE TABLE import_excerpts (
  id text PRIMARY KEY,
  tool text NOT NULL CHECK (tool IN ('codex', 'claude')),
  session_id text NOT NULL,
  at timestamptz NOT NULL,
  project text NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  text text NOT NULL CHECK (octet_length(text) BETWEEN 1 AND 2048),
  text_hash text NOT NULL UNIQUE,
  received_at timestamptz NOT NULL DEFAULT now(),
  claim_id uuid,
  claimed_by uuid,
  claim_until timestamptz,
  processed_at timestamptz
);
CREATE INDEX import_excerpts_pending_idx ON import_excerpts (received_at, at, id) WHERE processed_at IS NULL;
CREATE INDEX import_excerpts_claim_idx ON import_excerpts (claim_id) WHERE claim_id IS NOT NULL;

ALTER TABLE suggestions ADD COLUMN import_excerpt_id text REFERENCES import_excerpts(id);
CREATE INDEX import_suggestions_idx ON suggestions (import_excerpt_id) WHERE import_excerpt_id IS NOT NULL;
