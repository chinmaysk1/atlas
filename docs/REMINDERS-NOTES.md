# Reminders: web push, the reminder scheduler (S2 + S3) and the reminders UI (S4)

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

## The reminders UI (S4)
Approved design: `~/.lavish/atlas-reminders/atlas-reminders-review.html` (v2), sections 1, 2 and 4. Code: `apps/web/src/map/due/`.
- `model.ts`: the rules as pure functions (dates, All-day, the two alerts, all wording, Custom limits). Change behavior here first; `model.test.ts` covers it.
- `DueEditor.tsx`: **`<DueEditor node={task} phone={phone} />` is the whole block and needs nothing else**: it reads and writes the task in the store. S5 opens it from a To do row (put `StatusPill` above it and a title + Done around it, as in mockup section 6). Also here: `RowDue` (a list row's "Today 5 PM" + bell, red when late), `PushHint` (the "Turn on" line), `AlertRows`, `PickerPill`, `InfoLine`.
- `Popups.tsx`: the alert menu and the Custom wheels. They are portals in `.map`, so they work inside any panel, and they lay themselves out in the part of the screen the keyboard leaves free.
- `push.ts`: one shared "does this device get notifications" state for the line and Settings.
- Writes go through `setDue()` in `store.ts`, which always sends date + All-day flag + alerts together and records one undo step. `patchItem` can no longer write a due date.
- The date and time buttons are the system's own fields, invisible over a gray button (iOS opens its picker only for a tap on the field itself). With a mouse the field shows while it has focus, so it can be typed into (Firefox has no time picker).
- The time a due had before All-day was turned on is kept per device (`localStorage` `atlas.dueTimes`, last 100 tasks).
- The time zone setting follows the device on start and when the app comes back to the front.
- `GET /api/push/email` gives the backup address for Settings (read-only; null = not set up on the server).

### A date with no time is all-day, everywhere
- Web: the first date picked is all-day (noon of that day + the flag); turning All-day off gives 9:00 AM or the last time.
- REST, MCP (`create_node`, `update_node`, `propose`, `bulk_apply`) and approved suggestions: `dueAt` also takes just a day, `"2026-12-18"`, which is always all-day (noon in the settings' time zone). An ISO time stays timed, even at noon.
- Restoring a revision or undoing an activity from before migration 0008 (no flag stored) uses the migration's rule: noon in Los Angeles = all-day. Undoing such a step also crashed before (no `reminders` in the stored row); fixed.
- Existing rows: migration 0008 turns every due at exactly 12:00 PM Los Angeles time into an all-day due. It cannot know about: a date picked while the device was in another time zone (stays timed, at noon of that zone), or a real 12:00 PM deadline (becomes all-day). Existing dues get no alerts; only new due dates get the defaults.
- A page left open from before the deploy still runs the old date field: a date set there before a reload is saved as 12:00 PM, timed.

### How each action is found (every one is a visible control)
| Action | Control |
|---|---|
| Set or change the due date | "Add date", then the date button in the Due row |
| Set or change the time | All-day off, then the time button in the Due row |
| Keep just the date | All-day switch |
| Clear the due date | "Remove due date" (red) |
| Set, change or remove an alert | Alert row, then Second Alert row; None removes it |
| Custom alert | "Custom…" at the bottom of the menu |
| Turn on notifications | "Turn on" under the alerts, or Settings → Notifications |
| Take it back | Undo button (or Ctrl+Z) |
| See what is due | The day and time in a sheet's row; a bell when it has alerts; red when late |
| Defaults, all-day time, backup email, other devices | Settings → Notifications |

### Can't be tested here
Playwright's WebKit has no date or time field (it falls back to text) and no push. On the real iPhone check: a tap on the date and time buttons opens the iPhone's pickers, and "Turn on" shows the permission prompt.

## Environment variables (names only; values live in the server's `infra/.env`, never in the repo)
- `ALERT_SMTP_HOST`, `ALERT_SMTP_PORT` (587), `ALERT_SMTP_USER`, `ALERT_SMTP_PASSWORD`, `ALERT_FROM`, `ALERT_TO`: backup email. All of host, user, password and `ALERT_TO` are needed, else email stays off.
- `VAPID_SUBJECT`: optional mailto: or https URL for the push `sub` claim (default: the site address). Use a mailto if Apple rejects the https one.
- `REMINDERS_DISABLE=true` stops the scheduler. `REMINDER_TICK_SECONDS` (20).
- `ATLAS_PUSH_DRIVER=fake`: tests and e2e only; pushes go to `<data dir>/fake-push.jsonl`.

## Tests
- S4: `apps/web/src/map/due/model.test.ts`; e2e checks live once in `e2e/due.ts` and run from `due-iphone.spec.ts` (desktop, phone, iphone) and `due-webkit-iphone.spec.ts` (WebKit config, plus the keyboard and haptic checks). `e2e/keyboard.ts` is the shared iPhone keyboard model.
- core: `due.test.ts`, `reminders.test.ts`; server: `reminders.test.ts` (scheduler with a fake clock, fake push and fake mail), `push.test.ts`; web: `sw.test.ts`; e2e: `notifications.spec.ts`, `notifications-iphone.spec.ts`.
- e2e runs on throwaway ports, e.g. `ATLAS_E2E_PORT=4573 ATLAS_E2E_PG_PORT=54530 ATLAS_E2E_ASK_PORT=4583 ATLAS_E2E_DATA=<temp dir>`.

## Still needs the real iPhone or a deploy
- Permission prompt, subscription and a real lock-screen test push on the Home-Screen app; whether Apple accepts the VAPID `sub`; whether banner buttons show.
- A real send through Apple's push service, and the tap opening the task.
- Real Gmail SMTP send with the six values on the VM; the 90-day ledger and the restart behaviour on the live database.
