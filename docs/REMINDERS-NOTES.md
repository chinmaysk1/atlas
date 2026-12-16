# Reminders: web push and the reminder scheduler (S2 + S3)

Branch `feat/reminders` (worktree `~/atlas-reminders`). Local only; nothing deployed. Plan: `~/.lavish/atlas-reminders/PLAN-DRAFT.md` (§1, S2, S3).

## What is built
- **Data (migration `0008_reminders.sql`)**
  - `nodes.due_all_day`, `nodes.reminders` (minutes before the due time; unique, ascending, at most 2; all-day dues take whole days).
  - `settings.time_zone`, `all_day_reminder_time`, `default_reminders` (`{0,1440}` = at the time + 1 day before), `email_backup`.
  - `push_subscriptions`, and `reminder_sends`: the ledger, UNIQUE(node_id, offset_min, due_at).
  - Dates saved by the old date-only field (local noon in Los Angeles) are backfilled as all-day.
- **Rules** (`packages/core/src/services/reminders.ts`, used by create, update, revert, restore and undo)
  - A task's due date going from none to set, with no reminders given, gets the default reminders (UI, REST, MCP and approved Canvas suggestions alike).
  - No due date = no reminders and no all-day flag. Only tasks have reminders.
  - A reminder whose time had already passed when it was set (or when a task is reopened, restored or undone) is written as `skipped`, so it never fires at once.
  - A new due date makes new ledger keys (its reminders re-arm); going back to an old due date does not re-send what was sent.
- **Time math** (`packages/core/src/due.ts`): `fireAt`, `dueInstant`, `urgency`, `sheetScore`, DST-exact with Intl only.
- **Scheduler** (`apps/server/src/reminders/`): inside the server process, every 20 s and when a node changes.
  - Postgres advisory lock (one tick at a time across containers) and the ledger insert decide who sends.
  - More than 6 h late = `skipped`. Retries at +1, +5, +15 min. A crashed half-send is picked up after a 2 min lease.
  - Push to every subscription (404/410 deletes it). Email (nodemailer) only when push reaches no device.
  - `/api/health` has `reminders: { lastTickAt, due24h, failed24h }`.
- **Push (S2)**: VAPID keys in `<data dir>/vapid.json` (made on first boot, mode 600); routes `GET /api/push/key`, `GET|POST /api/push/subscriptions`, `DELETE /api/push/subscriptions/:id`, `POST /api/push/test`.
- **Web**: `sw.js` push (always shows a notification), notificationclick (focus + `atlas-open` message, else open `/?item=<id>`), pushsubscriptionchange; Settings → Notifications (This iPhone switch + Send a test); `/?item=<id>` and the worker message open the task's note sheet.
- **MCP / contract**: `dueAllDay` and `reminders` on nodes (create_node, update_node, get_node, list_tasks); settings fields.

## Environment variables (names only; values live in the server's `infra/.env`, never in the repo)
- `ALERT_SMTP_HOST`, `ALERT_SMTP_PORT` (587), `ALERT_SMTP_USER`, `ALERT_SMTP_PASSWORD`, `ALERT_FROM`, `ALERT_TO`: backup email. All of host, user, password and `ALERT_TO` are needed, else email stays off.
- `VAPID_SUBJECT`: optional mailto: or https URL for the push `sub` claim (default: the site address). Use a mailto if Apple rejects the https one.
- `REMINDERS_DISABLE=true` stops the scheduler. `REMINDER_TICK_SECONDS` (20).
- `ATLAS_PUSH_DRIVER=fake`: tests and e2e only; pushes go to `<data dir>/fake-push.jsonl`.

## Tests
- core: `due.test.ts`, `reminders.test.ts`; server: `reminders.test.ts` (scheduler with a fake clock, fake push and fake mail), `push.test.ts`; web: `sw.test.ts`; e2e: `notifications.spec.ts`, `notifications-iphone.spec.ts`.
- e2e runs on throwaway ports, e.g. `ATLAS_E2E_PORT=4573 ATLAS_E2E_PG_PORT=54530 ATLAS_E2E_ASK_PORT=4583 ATLAS_E2E_DATA=<temp dir>`.

## Still needs the real iPhone or a deploy
- Permission prompt, subscription and a real lock-screen test push on the Home-Screen app; whether Apple accepts the VAPID `sub`; whether banner buttons show.
- A real send through Apple's push service, and the tap opening the task.
- Real Gmail SMTP send with the six values on the VM; the 90-day ledger and the restart behaviour on the live database.
- Reminder dates still come from the old date-only field until S4: it saves local noon without the all-day flag, so new dates set there fire "at the time" at 12:00 PM.
