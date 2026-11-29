# UI round 5: undo/redo + card overlap (brief)

The user approved UI round 4 on 2026-11-28 with two follow-ups. Branch `ui5-fixes` from `main`. Progress log: `docs/UI5-NOTES.md` (keep a "Resume point" at the top).

## 1. Ctrl+Z / Ctrl+Y undo stack
Today single actions have a toast "Undo" (`apps/web/src/map/store.ts`, `Toasts.tsx`). The user wants it to work like other apps:
- Ctrl+Z (Cmd+Z on Mac) undoes the last action, again undoes the one before it, and so on (a stack, at least 50 deep, for this session).
- Ctrl+Y and Ctrl+Shift+Z redo what was undone. A new action clears the redo stack.
- Covers every user edit: create (note/task/place/area), rename, edit body, status/done toggle, delete (incl. a subtree), move (drag-move), link/unlink (incl. drag-to-link), settings are NOT included.
- Not while typing in an input/textarea/contenteditable (the browser's own text undo wins there).
- Each undo/redo goes through the real API (it must stick after a reload and on other clients) and shows a short toast ("Undid: rename Cal Poly", "Redid: ..."). Toast Undo buttons use the same stack.
- Approving a suggestion counts as an action (undo = revert what it created/changed), if it fits cleanly; otherwise say so in the notes.
- Tests: unit tests for the stack; e2e: create → rename → delete, then Ctrl+Z x3 back to nothing, Ctrl+Y x3 forward again, checked after a reload; desktop + firefox projects.

## 2. Card overlaps (screenshot `docs/private/ui5/card-overflow.png`, Night style, district view, Cal Poly card open)
- World labels and item chips ("Academics", "3 more here", "Weekly Assignment...", "test" chips) draw ON TOP of the open place card and over its "Add a note" field. The open card must always be above every world label/chip (z-order), or labels under the card must hide.
- "3 more here" wraps into a narrow column ("3 / more / here"): it must stay on one line (`white-space: nowrap`), same for every label/chip; long titles truncate with an ellipsis, never overflow their box.
- Check every card/sheet/label at desktop 1440x900 and phone 390x844, all island styles, for overflowing or clipped text (long titles: use a 60-char title fixture). Fix what you find.

## Rules
- Run lint, typecheck, unit, and GPU e2e (desktop + firefox) before reporting. Verify against the PRODUCTION build behind the real server (CSP), not only Vite.
- Screens + short webm recordings in `docs/private/ui5/` (before/after for item 2, the undo/redo flow for item 1).
- Commit with the repo's git identity (Gmail); no co-author or session trailers. Do not push or deploy.
- Report in under 15 lines: commits, test numbers, gaps.
