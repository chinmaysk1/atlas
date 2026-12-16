-- REMINDERS (S3): due dates get an All-day flag and up to 2 reminders; the server sends them (apps/server/src/reminders).

-- nodes.reminders = minutes before the due time (0 = at time, 60 = 1 h, 1440 = 1 day), unique, ascending,
-- at most 2 (Alert + Second Alert, as in iOS Calendar). For an all-day due the values are whole days
-- (1440 per day) and fire at settings.all_day_reminder_time on (due day - N days).
ALTER TABLE nodes ADD COLUMN due_all_day boolean NOT NULL DEFAULT false;
ALTER TABLE nodes ADD COLUMN reminders integer[] NOT NULL DEFAULT '{}';
ALTER TABLE nodes ADD CONSTRAINT nodes_reminders_max2 CHECK (cardinality(reminders) <= 2);
-- the dates set in the note sheet's date-only field were saved as local noon: those are all-day dues
UPDATE nodes SET due_all_day = true
WHERE due_at IS NOT NULL AND (due_at AT TIME ZONE 'America/Los_Angeles')::time = '12:00';

ALTER TABLE settings ADD COLUMN time_zone text NOT NULL DEFAULT 'America/Los_Angeles';
ALTER TABLE settings ADD COLUMN all_day_reminder_time text NOT NULL DEFAULT '09:00';
ALTER TABLE settings ADD COLUMN default_reminders integer[] NOT NULL DEFAULT '{0,1440}';
ALTER TABLE settings ADD COLUMN email_backup boolean NOT NULL DEFAULT true;

-- One row per browser/phone that turned notifications on (Web Push).
CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz,
  last_error text,
  fail_count integer NOT NULL DEFAULT 0
);

-- The ledger that blocks duplicates: a reminder is sent only by whoever inserts its row.
CREATE TABLE reminder_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id uuid NOT NULL REFERENCES nodes (id) ON DELETE CASCADE,
  offset_min integer NOT NULL,
  due_at timestamptz NOT NULL,
  fire_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('sending', 'sent', 'failed', 'skipped')),
  channels jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 0,
  -- a 'sending' row is claimed again (retry, or after a crash) once this time has passed
  next_attempt_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (node_id, offset_min, due_at)
);
CREATE INDEX reminder_sends_open_idx ON reminder_sends (next_attempt_at) WHERE state = 'sending';
CREATE INDEX reminder_sends_created_idx ON reminder_sends (created_at);
