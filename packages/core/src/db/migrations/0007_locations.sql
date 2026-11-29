-- LOCATIONS: where a node lives (folders/files on the user's PC, links), 0..20 per node, as
-- [{id, kind: folder|file|url, value, label}]. Part of the node row, so revisions, undo and SSE carry it.
ALTER TABLE nodes ADD COLUMN locations jsonb NOT NULL DEFAULT '[]'::jsonb;

-- The importer's chat sessions and their working folders (the main repo folder for git worktrees).
CREATE TABLE import_sessions (
  tool text NOT NULL CHECK (tool IN ('codex', 'claude')),
  session_id text NOT NULL,
  cwd text NOT NULL,
  project text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tool, session_id)
);
