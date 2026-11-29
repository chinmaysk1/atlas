# UI6b notes

Branch `ui6b` (from `main`). Brief: overseer message (A: PDF preview + maximize, B: seed once, C: `wipe-world`, D: remove the side-sheet place view, plus a blank island that explains itself).

## Resume point
**All of A, B, C, D and the blank island are built and committed; lint, typecheck, unit and the GPU e2e are green (see Tests).** Not pushed, not merged, not deployed. Nothing was run against the live server. Next: overseer review; after the deploy, the user may run `wipe-world` on the server (below).

## A. PDF preview + maximize (`apps/web/src/map/ui6/Viewer.tsx`, `ui6/pdf.ts`, `ui6/Attachments.tsx`, `ui6.css` "UI6b")
- In the note sheet a PDF shows a **compact preview**: page 1 (or the page a search hit points to) drawn by pdf.js at the sheet's width, cropped to 168 px with a fade, a "2 pages" / "Page 2 of 5" chip and a visible **Maximize** button. Clicking the preview maximizes too. The eye button still hides/shows the preview.
- Each PDF and image row has a **Maximize** icon button; the file name opens the viewer as well. Images: clicking the inline picture opens the same viewer (lightbox). Video/audio keep their native controls (video has its own fullscreen).
- **Maximize viewer**: rendered into the `.map` root (above every sheet), near full screen on desktop (24 px margin, max 1200 px wide, dimmed backdrop: a click on it closes), full screen on phone (two-row toolbar). Toolbar: file name, page ‹ n / N › (PDF), zoom − % + and Fit (0.5x-4x of real size; Fit = page width, never above 160 %), Download, Open in new tab (the browser's own viewer, for printing), ✕. Every button has a tooltip naming its key.
- Keys while it is open (capture listener on window, so they never reach the map): Esc closes only the viewer, ←/→ PgUp/PgDn Home/End pages, + / − / 0 zoom. Every other key is swallowed except Tab (Ctrl+Z, Del, F2 do nothing on the map meanwhile; e2e checks Ctrl+Z does not undo the attach). Focus moves to ✕ and back on close.
- **pdf.js** (`pdfjs-dist` 6.5.438, same version the server's extractor uses) is a separate lazy chunk (`assets/pdf-*.js`, ~150 kB gzip) plus a module worker (`assets/pdf.worker.min-*.mjs`), loaded only when a PDF is shown (e2e checks nothing pdf.js loads before). Main bundle unchanged. Its CMaps / standard fonts / wasm decoders / ICC profile are copied to `dist/pdfjs/` by a build-only vite plugin and served from node_modules in dev (`vite.config.ts`); ~4.5 MB on disk, fetched only on demand. `useSystemFonts: false` so the bundled fonts give the same look in every browser (Firefox's system substitute had wrong widths).
- **CSP / real server**: no CSP change was needed (worker from `'self'`, wasm under the existing `'wasm-unsafe-eval'`, fetches same-origin, canvas only). The server's static handler now serves `.mjs` as `text/javascript` (a module worker served as octet-stream is refused) and `.wasm` as `application/wasm` (`apps/server/src/static.ts`). e2e fails on page errors and on any console "Content-Security-Policy"/"Refused to" message.
- This closes the UI6 gap "Android Chrome shows no PDF in an iframe": no iframe is used any more (not tested on a real Android phone; the same canvas path runs in headless Chromium with `isMobile`).
- The UI6 e2e (`ui6.spec.ts`) now checks the preview (drawn, `data-pages=2`) and that a page-2 search hit opens the preview at page 2 (`data-page=2`) instead of the iframe `#page=2`.

## B. Seed once, never again
- Migration `0006_world_seeded.sql`: `settings.world_seeded boolean NOT NULL DEFAULT false`, set true when any node exists (so the live server, which has nodes, never seeds again). Not in the drizzle schema / API (raw SQL only).
- `seedDatabase` (packages/core/src/seed/index.ts) runs only when `world_seeded` is false AND nodes is empty, then sets the flag (`markWorldSeeded`). Fresh dev/e2e databases still seed as before (fixtures with `ATLAS_SEED_FIXTURES=true`). Tests that truncate and re-seed pass `again: true` (ignores the flag; test-only).

## C. `wipe-world` (apps/server/src/cli.ts + `src/wipe.ts`)
Run inside the server container, like `create-token`:
```
docker compose -p atlas exec server node_modules/.bin/tsx src/cli.ts wipe-world          # dry run: counts only
docker compose -p atlas exec server node_modules/.bin/tsx src/cli.ts wipe-world --yes    # deletes
docker compose -p atlas restart server                                                   # then restart
```
- Dry run prints rows per table and files/MB per data folder it would delete. `--yes` does one transaction: `TRUNCATE nodes, places, landmarks, links, revisions, sources, attachments, attachment_chunks, suggestions, activity, sync_ops, assets, asset_jobs, search_misses, import_excerpts RESTART IDENTITY` (no CASCADE: a future table referencing these that is not listed makes Postgres refuse, nothing is deleted) and sets `world_seeded = true`; after the commit it empties `<DATA_DIR>/assets` (custom glb/png) and `<DATA_DIR>/files` (attachments). Kept: users, sessions, auth_throttle, tokens, settings (theme, island style, colours), schema_migrations, the setup-code file.
- Checked every table in migrations 0001-0006: the 15 above are all world data; users/sessions/auth_throttle/tokens/settings are kept.
- Restart the server after a wipe (the running process holds SSE clients and the extractor queue). The island then stays blank: the seed never runs again.
- Tests: `apps/server/test/cli.test.ts` (real test Postgres): fresh DB seeds with fixtures and sets the flag; + attachment (row, chunk, file) + custom asset (row, glb/png) + import excerpt + search miss + user/session/throttle/token; dry run deletes nothing; `--yes` empties all 15 tables and both folders, keeps auth rows, the token still authenticates, settings keep theme/style, `seedDatabase` does not re-seed, the world API answers with no places. Also: migration 0006 marks an existing world seeded. Also exercised by hand on an e2e stack: wipe, then a real server restart with `ATLAS_SEED_FIXTURES=true` left 0 nodes.

## D. Side-sheet place view removed (user decision)
- Why: on the live site the user's settings had `place_view='sheet'`; in that mode a click on a note/task row did nothing (only drag-to-link worked). One way to open notes now: click → note sheet beside the district sheet (desktop) / in its spot (phone).
- Removed: the Settings "Place view: In-map sheets / Side sheet" switch, the docked side `Sheet.tsx` panel and its CSS (`.sheet`, `.sh-drag`, `.sh-body`, `.nbar`, `.ui4-nacts`, `.map.sheet-open` / `.card-open` rules), every `view`/`placeView` branch in `MapScreen.tsx` (pin clicks, search results, Esc, PinPreview), `placeInfo`/`PlaceInfo` in the store.
- Server/contract: `placeView` stays in the contract so old clients parse; the settings service always returns `'cards'` and ignores a `placeView` patch. Migration 0006 sets `place_view = 'cards'`.
- e2e `ui6b.spec.ts`: a click on a task row and on a note row of a district sheet opens the note sheet; Settings has no place-view switch. (`auth.spec` no longer expects the switch.)

## Blank island (no areas at all)
- Before: the camera framed 2 km of empty sea at district zoom (an "All areas" button showed), and clicks did nothing (no land above the sea).
- Now (`World.ts` `blank`, `START_BOX`; `MapScreen.tsx`): a blank world frames the home part of the real island at island zoom; a centered hint says "Your island is empty. Click anywhere on the map to raise your first area, or type a thought in the search bar."; a click anywhere opens "New area here" (the server moves a new area to the nearest real land under the sea and grows it). Shots show the first area "Garden" rising.

## How to run
- Build: `pnpm --filter @atlas/web build`. e2e: `ATLAS_E2E_PORT=4198 ATLAS_E2E_PG_PORT=54398 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui6b-e2e ATLAS_E2E_GPU=1 npx playwright test --project desktop --project firefox --project gate`.
- Shots: start a stack (`pnpm exec tsx e2e/start-stack.ts` with the same env), then `node apps/web/scripts/ui6b-shots.mjs [--only pdf,phone-pdf] [--browser firefox] [--video]`. Blank shots: `DATABASE_URL=postgres://atlas:atlas@localhost:54398/atlas_e2e DATA_DIR=<ATLAS_E2E_DATA> apps/server/node_modules/.bin/tsx apps/server/src/cli.ts wipe-world --yes`, then `--only phone-blank` (each blank run raises an area, so wipe again before `--only blank`).

## Shots (`docs/private/ui6b/`, gitignored)
Production build behind the real server, desktop 1440x900, phone 390x844 @3x; Chromium and Firefox (`*-firefox.png`). `pdf-1-preview`, `pdf-2-maximized`, `pdf-3-page2`, `pdf-4-zoomed`, `pdf-5-closed`, `image-1-lightbox`, `image-2-zoomed`, the same with `phone-`; `blank-1-island` (hint), `blank-2-click-land` ("New area here"), `blank-3-first-area`, and `phone-blank-*`. Video: `pdf-maximize.webm` (Chromium desktop). No page errors or CSP messages in any run (`errors*.json`). The Chromium PDF shots were taken before `useSystemFonts: false` (system Arial; the Firefox ones show the bundled fonts).

## Tests
- Lint clean; typecheck clean (all packages); unit: importer 5, core 68, server 80 (incl. `cli.test.ts` 3: tokens, migration 0006, seed once + wipe-world), web 32, agent-runner 51; all pass.
- GPU e2e on the production build behind the real server (port 4198 / pg 54398, fresh data dir, `--project desktop --project firefox --project gate`): full run 41 passed / 3 failed, then the 3 re-run green (8/8 with the ui6b specs again): `auth.spec` still expected the removed place-view switch (fixed in the spec), firefox `ui4-world` edge-chip drag (the known UI6 flake; passed on the re-run), and `gate` never started (the stack was stopped by the machine's low-memory reaper at the very end). New `ui6b.spec.ts` (desktop + firefox, 4 runs): row clicks open the note sheet; PDF preview drawn (non-blank canvas, 2 pages, < 200 px tall) -> Maximize -> page 2 -> zoom/fit -> Ctrl+Z swallowed -> Esc closes only the viewer -> row Maximize + ✕ -> image lightbox + zoom + Esc; no page errors, no CSP messages, pdf.js not requested before a PDF shows.

## Known gaps
- Not tested on a real Android phone or iPhone (headless Chromium mobile emulation and Firefox only).
- The viewer shows one page at a time (no continuous scroll, no text selection / search inside the PDF, no pinch-zoom; zoom is by buttons/keys). "Open in new tab" gives the browser's full viewer for those.
- Map buttons behind the viewer stay in the accessibility tree (the dialog has `aria-modal`, but the rest is not marked `inert`).
- The blank world shows only sea until the first area rises (by design of the growing island); the hint is the only cue.
