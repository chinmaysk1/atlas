# UI4 notes

## UI4-world
Branch `ui4-world` in `~/atlas` (from `main` at f05f4ef). Brief: `docs/UI4-BRIEF.md` (Agent UI4-world). Order: 4, 1, 2, 3, 6, 10, 11, then 7.

### Resume point
Items 4, 1, 2, 3, 6, 10 committed. Next: item 11 (`world.focusItem` + highlight event), then 7 (perf).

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
- 3 (drag-move): press-and-drag a place's model (camera `claim` hook: the press doesn't pan), its label (`Labels.onPress`) or its sheet name (delegated in MapScreen -> `world.pressPlaceFromUI`). Live preview moves the models, label and arcs (`dragEntityTo`); the drop does a full `moveEntity` and emits `placeDrag` end -> MapScreen `movePlace` (server fit; error -> back). Water -> "Pick a spot on land." Esc / right click cancels. Touch: long press (450 ms) then drag (`rig.release`). Hint "Drop to move X · Esc cancels" (red when not over land). Cursor `grab` on place hover.
- 6 (sizes): `LEVEL_FOOTPRINT = { area: 260, place: 80 }` (radius m) in `packages/core/src/placement/kit.ts`. Engine: each owner's models form a size group scaled about its anchor; `n` = level base / the ensemble's natural radius (about its middle, from model bounds; the P decal moves/scales with its group), times the content steps (room-capped as before). Seeded landmarks are always the area level (dev fixtures give some to places). Agent/custom models and placeholders are normalized the same way. Server: spacing in `loadMap` and new places/areas use the level footprint; new asset jobs carry it in `spec.footprintM` (80 for places, 260 for areas). The runner's fallback (`apps/agent-runner/src/asset/build.ts`, 32 m when a job has none) is not mine; jobs always carry it now. `world.footprintOf(id)` for tests.
- 10 (island styles, world side): `world/islandStyles.ts`: `ISLAND_STYLES` (Day, Tropical, Golden hour, Dusk, Night = the new greener dark default, Midnight blue = the old gray-blue night; each with `name`, `dark`, `swatch` [land, hills, sand, water], `swatchCss`, `colors`), `IslandStyle = id | { base, colors: { landLow, landHigh, rock, sand, water, foliage } }`, `resolveIslandStyle`, `defaultIslandStyle(dark)`, `islandStyleFromPalette(old)`, and the live preview API `previewIslandStyle(style | null)` (MapScreen listens via `onIslandPreview`; null ends the preview). World: `setIslandStyle(style)` (old `setPalette(id)` maps to it), `islandPalette`, event `islandStyle`. Material overrides for grass/leaves/sand/water (`MaterialLibrary.setOverrides`).
  - **For UI4-panels / the overseer (Settings):** MapScreen reads two new settings fields loosely, so nothing breaks before they exist: `theme: 'light' | 'dark' | 'system'` (UI only: the `.map.dark` class) and `islandStyle: IslandStyle` (world colors; label colors follow the island's darkness). Without them both follow the old `palette` (night → dark theme + the new Night island). Add both to `settingsSchema` in `packages/core/src/api/contract.ts` (+ server settings service) and save them from Settings; call `previewIslandStyle()` while a picker is open.
- e2e ports: the panels agent also uses 4176/4180; use 4191/54391 for e2e.

### Perf (1440x900, RTX 3060, median ms / p95 / worst)
- Before, Chromium: zoom 16.7/16.8/17.4, pan 16.7/16.8/49.3, fly 16.7/16.8/17.4.
- Before, Firefox (RTX): zoom 16.7/16.7/23.7, pan 16.7/16.7/133, fly 16.7/33.3/83.3 (2 frames > 50 ms in pan and fly).
- Before, Firefox on the Intel iGPU (first run, before the GPU preference): zoom 33/50/67, pan 50/67/83, fly 33/67/100.
