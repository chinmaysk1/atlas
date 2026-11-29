# UI5 notes

Branch `ui5-fixes` (from `main` at 9823526). Brief: `docs/UI5-BRIEF.md`.

## Resume point
Item 1 (undo/redo stack) done: code, unit tests, e2e (desktop + firefox green). Next: item 2 (card above labels, no wrapping, overflow sweep), then shots/recordings in `docs/private/ui5/`, full suite, production check.

## How to run
- Build: `pnpm --filter @atlas/web build`.
- e2e (Playwright starts its own stack): `ATLAS_E2E_PORT=4191 ATLAS_E2E_PG_PORT=54391 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui5-e2e ATLAS_E2E_GPU=1 npx playwright test e2e/ui5.spec.ts --project desktop --project firefox`. `ATLAS_UI5_VIDEO=1` records webm into `test-results/`.

## 1. Undo / redo
- `apps/web/src/map/history.ts` (pure): `createHistory` (100 deep, redo cleared by a new action, steps run strictly in order, same-`key` entries within 3 s merge, `group()` makes one entry, `undoEntry()` for toast buttons, entries with `redo: null` clear the redo stack when undone), `historyKey` (Ctrl/Cmd+Z, Ctrl+Y, Ctrl/Cmd+Shift+Z), `isTyping`. Tests `history.test.ts`.
- `store.ts`: the writes are split into raw optimistic steps (`rawPatch`, `rawRename`, `rawDeleteItem`, `rawRestoreItem`, `rawDeletePlace` -> returns its restore step, `rawLink`, `rawUnlink`, `rawMove`) and the public actions that call them and `record()` an entry: `createItem`, `createItemWithLinks` (search add + picked links = one step), `patchItem` (rename / edit body / done toggle; body autosaves merge per item), `removeItem`, `restoreItem`, `connectPlaces/Nodes/Items` (incl. drag-to-link), `removeLink`, `createPlace`, `addWithHome` (new home + item + links = one step), `movePlace` (drag-move and Move mode), `renameNode`, `removeNode` (subtree), `restoreRevision`, `approveSuggestion`.
- Every step goes through the outbox (`/sync`) or the REST API, so it sticks after reload and reaches other clients via SSE. Re-linking after an unlink makes a new link id (the server refuses a reused id); the entry keeps the current id.
- Toasts: "Undid: rename Cal Poly" / "Redid: ...". Toast Undo buttons call `history.undoEntry` (the same stack; out of order if newer actions followed).
- Approve: undo = the server's activity undo (`POST /activity/:id/undo`) of that approve; it cannot be redone (re-approving isn't possible once the suggestion is resolved), so undoing it clears the redo stack. Limited to the server's last-20-actions window and refuses if the touched rows changed since (error toast).
- Settings are not recorded. Ctrl+Z in inputs/textareas/contenteditable is left to the browser (`MapScreen` keydown).
- e2e `e2e/ui5.spec.ts`: create -> rename -> delete in the Spotter sheet, Ctrl+Z x3 (server checked each step via `/api/nodes/:id`), Ctrl+Y / Ctrl+Shift+Z x3, middle state seen by a second page, end state after reload; Ctrl+Z inside the add field shows no "Undid". The firefox project now also matches `ui5.spec`.
