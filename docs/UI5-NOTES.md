# UI5 notes

Branch `ui5-fixes` (from `main` at 9823526). Brief: `docs/UI5-BRIEF.md`.

## Resume point
DONE. Items 1 and 2 committed; shots + recordings in `docs/private/ui5/`. Full suite green on the production build behind the real server: lint clean, typecheck (5 packages), unit core 65 / web 27 / server 47 / runner 40, GPU e2e desktop + firefox 31 passed. Not pushed, not deployed. Next (overseer): review, merge, deploy.

## How to run
- Build: `pnpm --filter @atlas/web build`.
- e2e (Playwright starts its own stack): `ATLAS_E2E_PORT=4191 ATLAS_E2E_PG_PORT=54391 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui5-e2e ATLAS_E2E_GPU=1 npx playwright test e2e/ui5.spec.ts --project desktop --project firefox`. `ATLAS_UI5_VIDEO=1` records webm into `test-results/`.

- Shots/audit: start a stack (`ATLAS_E2E_PORT=4192 ATLAS_E2E_PG_PORT=54392 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui5-shots pnpm exec tsx e2e/start-stack.ts`), then `ATLAS_E2E_PORT=4192 ATLAS_E2E_DATA=... node apps/web/scripts/ui5-shots.mjs --only card|undo [--styles night,day] [--tag before|after] [--browser firefox]`. `card` prints and saves (`audit-<tag>.json`) every point of the open card covered by something else, text that wraps/spills, chips squeezed, and anything off-screen.

## 1. Undo / redo
- `apps/web/src/map/history.ts` (pure): `createHistory` (100 deep, redo cleared by a new action, steps run strictly in order, same-`key` entries within 3 s merge, `group()` makes one entry, `undoEntry()` for toast buttons, entries with `redo: null` clear the redo stack when undone), `historyKey` (Ctrl/Cmd+Z, Ctrl+Y, Ctrl/Cmd+Shift+Z), `isTyping`. Tests `history.test.ts`.
- `store.ts`: the writes are split into raw optimistic steps (`rawPatch`, `rawRename`, `rawDeleteItem`, `rawRestoreItem`, `rawDeletePlace` -> returns its restore step, `rawLink`, `rawUnlink`, `rawMove`) and the public actions that call them and `record()` an entry: `createItem`, `createItemWithLinks` (search add + picked links = one step), `patchItem` (rename / edit body / done toggle; body autosaves merge per item), `removeItem`, `restoreItem`, `connectPlaces/Nodes/Items` (incl. drag-to-link), `removeLink`, `createPlace`, `addWithHome` (new home + item + links = one step), `movePlace` (drag-move and Move mode), `renameNode`, `removeNode` (subtree), `restoreRevision`, `approveSuggestion`.
- Every step goes through the outbox (`/sync`) or the REST API, so it sticks after reload and reaches other clients via SSE. Re-linking after an unlink makes a new link id (the server refuses a reused id); the entry keeps the current id.
- Toasts: "Undid: rename Cal Poly" / "Redid: ...". Toast Undo buttons call `history.undoEntry` (the same stack; out of order if newer actions followed).
- Approve: undo = the server's activity undo (`POST /activity/:id/undo`) of that approve; it cannot be redone (re-approving isn't possible once the suggestion is resolved), so undoing it clears the redo stack. Limited to the server's last-20-actions window and refuses if the touched rows changed since (error toast).
- Settings are not recorded. Ctrl+Z in inputs/textareas/contenteditable is left to the browser (`MapScreen` keydown).
- e2e `e2e/ui5.spec.ts`: create -> rename -> delete in the Spotter sheet, Ctrl+Z x3 (server checked each step via `/api/nodes/:id`), Ctrl+Y / Ctrl+Shift+Z x3, middle state seen by a second page, end state after reload; Ctrl+Z inside the add field shows no "Undid". The firefox project now also matches `ui5.spec`.

## 2. Card overlaps / overflow
- Root cause of the screenshot: UI4-panels gave the card header's "…" button the class `pc-more`, which the card's "N more here" section already used. The button style (`all: unset; width: 24px; display: grid`) squeezed the whole section into a 24 px column, so "3 more here" wrapped to three lines and its chips spilled out of the card over the add field. The header button is now `pc-menu`.
- z-order was already right (labels 10, sheets 12, pin peek 23, card 24; search/tray/settings/toasts/connect layer/menus above): the audit and the e2e sample the open card and find nothing on top of it in any style. Not raised (raising it would cover the connect layer and toasts).
- `map/ui5.css`: chips in the card row keep `flex: none` (cards.css's `all: unset` had wiped it, so chips shrank to a letter once the row had a real width), one line, max 180 px with ellipsis; "N more here" one line; card title max 2 lines with ellipsis (+ tooltip), subtitle one line; link chips in the footer truncate; world labels one line with max width 260 px (areas 300, phone 200) and an ellipsis on the name (`world/labels.ts` puts the name in a `span.lt`, tooltip for names > 24 chars) and on a placeholder's caption.
- Sweep: 6 island styles x desktop 1440x900 + phone 390x844, district view with a 60-char note title and a 60-char place name (card, label, sheet): 36 Chromium shots, 0 covered, 0 overflow after the fix (before, Night: "7 more here" 3 lines, chips 2 lines on phone, card title 3 lines; label running off the phone screen). Firefox Night + Day the same. Files: `card-<style>-<vp>-after.png`, `long-*.png`, `*-before.png`, `audit-after.json`.
- e2e: `ui5.spec.ts` "the open card is above every label and chip": samples the card with elementFromPoint, checks "N more here" is one line, the chip row stays inside the card, no chip squeezed, no label taller than one line or wider than its max.

## Recordings
- `docs/private/ui5/undo-redo-flow.webm` (+ `-firefox`), stills `undo-flow-undo-1..3.png`, `undo-flow-redo-1..3.png`.

## Known gaps
- Approve: undo only (no redo); bound by the server's 20-action undo window. Undoing an approve is not covered by an e2e test (only by code; the approve e2e still passes).
- History is per tab/session; a reload empties it (as specified).
- Phone: an in-map sheet near the bottom can sit under the settings button (chrome above sheets by design; panning moves it). Sheet header captions on phone may take 2 lines (not a label/chip).
