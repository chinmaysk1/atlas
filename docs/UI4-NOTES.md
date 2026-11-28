# UI4 notes

## UI4-world
Branch `ui4-world` in `~/atlas` (from `main` at f05f4ef). Brief: `docs/UI4-BRIEF.md` (Agent UI4-world). Order: 4, 1, 2, 3, 6, 10, 11, then 7.

### Resume point
Items 4, 1, 2 committed. Next: item 3 (drag places to move).

### How to run
- Build: `pnpm --filter @atlas/web build`. Stack (separate ports, the panels agent uses 4173/4176):
  `ATLAS_E2E_PORT=4175 ATLAS_E2E_PG_PORT=54335 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui4w-data pnpm exec tsx e2e/start-stack.ts`
- Perf (headed, real GPU, Chromium + Firefox, median of 3 passes): `ATLAS_E2E_PORT=4175 ATLAS_E2E_DATA=... node apps/web/scripts/ui4-perf.mjs --label <name>` → `docs/private/ui4/world/perf.json`.
- e2e: `ATLAS_E2E_PORT=4180 ATLAS_E2E_PG_PORT=54340 ATLAS_E2E_DATA=$LOCALAPPDATA/Temp/atlas-ui4w-e2e ATLAS_E2E_GPU=1 npx playwright test e2e/ui4-world.spec.ts --project desktop --project firefox`.
- Firefox GPU: Playwright's Firefox ran on the Intel Iris Xe until its exe got a Windows "High performance" GPU preference (HKCU\Software\Microsoft\DirectX\UserGpuPreferences, test binary only). The user's own Firefox has no such entry, so it may run on the Intel GPU too (see perf).

### Progress
- 4 (zoom gestures): `map/drag/gestures.ts` (root non-passive capture wheel listener; ctrl+wheel always map; plain wheel over labels/sheets zooms unless the list can scroll that way; panels keep their scroll; overlay touch pinches forwarded to the camera; `html:has(.map){touch-action:pan-x pan-y}`). World: `wheel(e)`, `forwardPointer()`, `canvas`. Unit tests `gestures.test.ts`; e2e `ui4-world.spec.ts` (Chromium + Firefox).
- 1 (soft arcs): `world/softArcs.ts` draws every linked place pair (server pairs, weight = link count, 3 width buckets) as screen-space fat lines in WebGL (LineSegments2, depthTest off, ≤ 6 draw calls, no per-frame DOM). Faded at rest; the selected/hovered place (area/district: everything in it) and a hovered sheet (`world.setArcHover`, delegated in MapScreen) light up. The old SVG `arcs.ts` now only places the selected place's chips. `world.arcCount` for tests.

- 2 (drag-to-link): `map/drag/linkDrag.tsx` (`LinkDragLayer`, `dropTarget`, `useDragCancel`), wired into `Sheets.tsx` drag block only. While a row drag is live every other place without a visible sheet shows as a chip, at the place or on the screen edge toward it (chips avoid each other and visible sheets), no zoom change. Drop on chip / row / sheet name / label. Esc or right click cancels. Grip on row hover + `cursor: grab`, hint "Drop on a note, task, place or edge chip · Esc cancels". Gotcha: chips are positioned imperatively (`hidden`, `data-edge`, transform); never put layout state in React's className (a re-render wipes it) and the inline ref re-runs every render.
- e2e ports: the panels agent also uses 4176/4180; use 4191/54391 for e2e.

### Perf (1440x900, RTX 3060, median ms / p95 / worst)
- Before, Chromium: zoom 16.7/16.8/17.4, pan 16.7/16.8/49.3, fly 16.7/16.8/17.4.
- Before, Firefox (RTX): zoom 16.7/16.7/23.7, pan 16.7/16.7/133, fly 16.7/33.3/83.3 (2 frames > 50 ms in pan and fly).
- Before, Firefox on the Intel iGPU (first run, before the GPU preference): zoom 33/50/67, pan 50/67/83, fly 33/67/100.

## UI4-panels
Branch `ui4-panels` in `~/atlas-ui4-panels` (from `main` at f05f4ef). Brief: `docs/UI4-BRIEF.md` (Agent UI4-panels). Items 8, 9, 10, 11, then 7 (UI fluidity).

### Resume point
All five items done and verified (commits 0348a28 #8, 634d3d7 #9, 81a5b9c #10, 171918b #11, 229c5d4 #7, e2e spec); `ui4-world` merged twice (up to 902b3e5). Nothing half-done. Left for after ui4-world lands `setIslandStyle` / `focusItem` / its preset list: merge it again; `map/ui4/look.ts` and `map/ui4/focus.ts` pick the real calls up by feature check, then point `ISLAND_PRESETS` at the world's exported list (and drop the palette-based stub).

### How to run
- Stack: `bash docs/private/ui4/dbg/restart.sh` (fresh stack on 4176 / pg 54346, data `%TEMP%/atlas-p-data`; gitignored helper).
- Shots + webm: `ATLAS_E2E_PORT=4176 ATLAS_E2E_DATA=$TEMP/atlas-p-data node apps/web/scripts/ui4-panels-shots.mjs [--only x,edit,settings,approve,motion,phone] [--browser firefox]` → `docs/private/ui4/panels/`. `edit` and `approve` change data: restart the stack before re-running them.

### Progress
- 8 (✕ everywhere): `map/ui4/CloseX.tsx`, one ✕ style (`.ui4-x` in `map/ui4-panels.css`). Quick add / new place / new area, move hint, search bar (clear + close), add card, tray, settings; link-drag hints get a ✕ drop zone (drop there or Esc cancels; Esc handled in capture so the card stays open). Cards and the side sheet already had one.
- 9 (edit + delete): store block "UI4-panels" in `store.ts` (`underOf`, `renameNode` with Undo, `removeNode`: optimistic subtree removal, Undo restores the batch). Overlays in `map/ui4/overlay.ts` + `Overlays.tsx`: menu at the cursor, rename field that follows its anchor (a label or a title), the one-time delete question ("This area has 3 places and 9 notes and tasks. They go with it."). Sheet rows: hover Edit/Delete (F2 / Del with the row focused), inline title edit. Sheet header "…" (Rename, Move, Delete; always visible on phone). Card header "…". Right-click any label or sheet title → Rename/Delete. Side-sheet note view: Rename, Delete.
- 10 (Settings): contract `theme`, `islandStyle`, `islandCustom` (+ `uiTheme`, `islandColors`), migration `0003_ui4_settings.sql` (Night → Dark theme + Auto island, other palettes → Light theme + that island). `map/ui4/look.ts` resolves the look (UI dark from theme/System; island from Auto/preset/custom) and applies it (`applyIsland`); `map/ui4/Appearance.tsx` is the Settings section (Theme segmented, Island style swatches incl. Auto + Custom; custom pickers preview live on input, save when the picker closes). Old `palette` kept in step for presets that match a palette.
- 11 (approve → fly + pulse): `suggestionResult.focus {placeId, itemId}` (server walks up to the nearest place). Tray Approve → `focusItem` (adapter: world.focusItem when present, else flyTo the place's area); once the camera stops, the row pulses (`usePulse`, `.ui4-pulse`) and scrolls into view; phone closes the tray first.

- 7 (fluidity): `map/ui4/presence.ts` (`usePresence`, `useLast`) keeps cards, quick add, search results, the add card and toasts mounted while they fade/scale out (160 ms). Entry animations on elements with a per-frame inline transform (quick add, area peek, rename field) now use `translate`/`scale` (the old `pop` keyframe moved them to 0,0 for its length). Tray/Settings panels are `visibility: hidden` when closed (no glass compositing), warmed once 4 s after start (first open of Settings had a ~300-700 ms GPU raster hitch, now ≤ 83 ms); tray lists render only while shown; offscreen rows use `content-visibility: auto`; the sheet of a place whose card is open stays mounted. Reduced motion respected.
- Frame timing while opening/closing (headless Chromium, real GPU, district view, 1440x900, rAF gaps): median 16.7 ms for tray/settings/search/card open and close, no long tasks; worst single frame 33-50 ms, card close 117-133 ms (GPU side, not main thread). Firefox (headless, webrender): median 17-33 ms, no long tasks.
- Tests: `e2e/ui4-panels.spec.ts` (desktop + firefox projects; the firefox project now matches `ui4-(world|panels)`): ✕ cancels (quick add, move, search, add card, tray, settings), edit/delete a note with Undo, rename a place (More menu) and an area (right-click its label) with Undo, delete an area with its places (asks once) then Undo (checked after reload), theme + island style saved across reload, approve → camera moves > 200 m and the new row pulses. Core test: settings fields, approve `focus`.
- Shots + recordings: `docs/private/ui4/panels/` (desktop 1440x900, phone 390x844, `-firefox` variants for the ✕ set and motion): `menus-open-close.webm`, `edit-delete-undo.webm`, `settings-menu.webm`, `approve-fly-pulse.webm`.

### Known gaps
- Custom island colors don't show in the 3D view until `world.setIslandStyle` is merged (the stub runs the light or dark base preset).
- Closing a card still shows one ~120 ms frame (GPU raster when its sheet shows again), not main-thread work.
- The merged `apps/web/scripts/ui4-world-shots.mjs` (ui4-world's, in progress) has 3 lint errors; `pnpm lint` is clean otherwise.
- Phone: no right-click, so area/district rename/delete on phone only exists where a sheet shows (places, districts/areas holding items).
