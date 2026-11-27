# P1-world progress log

Branch `p1-world` in `~/atlas`. Scope: terrain bake, World engine, map UI, fixtures (PLAN §2, §6, §10).

## How to resume
- Terrain bake: `node packages/world/terrain/fetch.mjs` (downloads to the gitignored `.cache/`), then `node packages/world/terrain/bake.mjs` → `apps/web/public/world/terrain/` (~10 MB: `index.json`, `t/L-i-j.bin` gzip height chunks, `water.png` distance field, `trees.bin`).
- Dev: `pnpm --filter @atlas/web dev`, open `http://localhost:5173/?dev` (dev-only auth bypass; `import.meta.env.DEV` only). `window.__atlas` is the World instance in dev.
- Shots + perf (real GPU via ANGLE D3D11): `node apps/web/scripts/shots.mjs [--only palettes,district,place,arcs,phone,ui] [--perf]` → `docs/private/p1-world/` (gitignored).
- Restart Vite after merging `p1-assets` (the kit is bundled with `import.meta.glob`, and new files outside the app root aren't picked up live).
- Checks: `pnpm lint`, `pnpm -r typecheck`, `pnpm -r test`, `pnpm --filter @atlas/web build && pnpm e2e`.

## Layout
- `packages/world/terrain/`: `config.mjs` (frame, sites, pads, z15 patches), `fetch.mjs`, `bake.mjs`.
- `apps/web/src/world/`: `World.ts` (API: `init`, `flyTo`, `select`, `setPalette`, `setAccents`, `reveal`, `setInsets`, `on('hover'|'select'|'zoomLevel'|'pin'|'ready')`), `terrain.ts` (quadtree LOD, 64-cell chunks, skirts, one shader: palette, hillshade, water SDF, pads, fog of war, haze), `camera.ts` (Apple-Maps-style input + fly-to + orbit), `assets.ts` (kit loader, material remap by name, merge by material, placeholders), `labels.ts`, `pins.ts`, `arcs.ts`, `trees.ts`, `fog.ts`, `palettes.ts`.
- `apps/web/src/map/`: React chrome (search, back chip, sheet with phone detents, zoom pill + compass, tray, settings with palette + accents + sign out). `apps/web/src/fixtures/`: fake data.

## Done
- Terrain bake (z13 base + z15 patches, OSM coastline/lakes, pads flattened in the bake, tree candidates).
- Engine with palettes, light fog, reveal animation, trees, labels with collision, hover, fly-in + orbit, pins, arcs, shadows on pads.
- Merged `p1-assets`; placeholders swapped for the real kit (glTF attributes are quantized, so they're dequantized before merging and draping).
- Map UI replaces the P0 signed-in screen; login e2e updated (account now in Settings) and green.

- Merged `main` (port 3002 infra) and the p1-assets tree/kart polish; final screenshots in `docs/private/p1-world/`.

## Perf (2026-11-27, Intel Iris Xe via ANGLE D3D11; rAF over 5 s while orbiting)
- Desktop 1440x900: region 52 fps (one 233 ms hitch while chunks stream), district 60 fps (104 calls, 841k tris), place 60 fps (44 calls, 328k tris).
- Phone 390x844 DPR 3 (pixel ratio capped at 2) + 4x CPU throttle: region 57 fps (91 calls, 338k tris), district 57 fps (62 calls, 454k tris), place 56 fps (34 calls, 224k tris). 5 textures.

## Overseer review round (2026-11-27)
- Trees: re-baked as clumps on north slopes and along drainages (51k candidates), 380 per clearing desktop / 220 phone, kit-like round canopy, hidden beyond 4.2 km.
- Region and district views are fitted to the areas / landmark boxes (`fitView`); fog mutes harder (50% desaturate, 30% haze), revealed land is richer.
- Cal Poly campus moved to 35.301,-120.6628 (pad re-baked), scaled 1.6x; P scaled 3.2x and the district faces it; labels sit on landmarks; course pins sit on campus buildings.
- Night: slate land with a moonlit lift on revealed land, deep-blue water, warm light pools at distance, lit windows.
- Arcs: SVG overlay. Projected 3D parabola when both ends are on screen; otherwise a curve to the screen edge toward the target with a glass chip, kept clear of the sheet and controls.
- Perf with `--force_high_performance_gpu` (RTX 3060): 60 fps in every view on desktop and phone emulation; phone district 66 calls / 468k tris.

## Known gaps / next
- Desktop district draws ~840k triangles (fine at 60 fps; lower `lodK` if needed).
- Clouds over fogged land from the prototype aren't ported.
- Night: revealed land is only slightly brighter than fog; could use a moonlit lift.
- Two copies of three in the workspace (web 0.181, packages/world 0.170); the web bundle only uses one because it imports glb/json from packages/world, not TS.
