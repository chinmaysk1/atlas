-- SUGGESTION TUNING (S7): the learned rules, the "Propose" thread on a rules proposal, and the proposal filters' log.

-- One list of rules, one version history. Exactly one row is `active` (none until the first rules are approved).
-- A proposal waits in the review queue (suggestions.op_json, op = set_rules); a row is written when it is
-- approved (`active`) or dismissed (`dismissed`, kept as evidence so the same change is not proposed again).
CREATE TABLE suggestion_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version integer NOT NULL UNIQUE CHECK (version > 0),
  rules_json jsonb NOT NULL,
  changes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  stats_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- a plain line for the history ("2 changes", "Edited by you", "Reverted to v1")
  summary text NOT NULL DEFAULT '',
  created_by text NOT NULL CHECK (created_by IN ('seed', 'tune', 'you')),
  state text NOT NULL CHECK (state IN ('active', 'retired', 'dismissed')),
  base_version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX suggestion_rules_one_active_idx ON suggestion_rules ((true)) WHERE state = 'active';

-- The message thread under a rules proposal: what the user asked ('you') and what the tuner answered ('tune').
CREATE TABLE suggestion_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suggestion_id uuid NOT NULL REFERENCES suggestions (id) ON DELETE CASCADE,
  author text NOT NULL CHECK (author IN ('you', 'tune')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  -- a 'tune' reply: which rules the revision added, edited or removed against the draft before it
  diff jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestion_messages_idx ON suggestion_messages (suggestion_id, created_at);

-- Revising state of a proposal. none: nothing asked; queued: waiting for the runner (revision_until: not before);
-- working: the runner has it; failed: the last try failed (revision_note says why).
ALTER TABLE suggestions ADD COLUMN revision text NOT NULL DEFAULT 'none' CHECK (revision IN ('none', 'queued', 'working', 'failed'));
ALTER TABLE suggestions ADD COLUMN revision_note text;
ALTER TABLE suggestions ADD COLUMN revision_until timestamptz;
ALTER TABLE suggestions ADD COLUMN revision_started_at timestamptz;
CREATE INDEX suggestions_revision_idx ON suggestions (revision) WHERE revision IN ('queued', 'working');

-- Proposals the server refused (already dismissed in the last 90 days, or built on a chat memory older than the
-- item's last edit). The runner counts them in its log.
CREATE TABLE suggestion_drops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reason text NOT NULL CHECK (reason IN ('dismissed_before', 'stale')),
  title text NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestion_drops_idx ON suggestion_drops (created_at);
