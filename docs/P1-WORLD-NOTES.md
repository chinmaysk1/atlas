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

## Iteration 2: the growing island (branch `p1-island`, 2026-11-27)
After the P1 review ("Not yet"): the world is the user's own island that grows, not SLO (PLAN §1a).

### The island
- Candidates (top-down hillshades from AWS terrarium, incl. ocean depth) in `docs/private/p1-island/candidates/`: Oahu, Mallorca, Kauai. Script: `packages/world/terrain/candidates.mjs`.
- **Picked Oahu.** Two mountain ranges with a wide plain between them, flat coastal land for a town, many bays and a shallow reef shelf for nice shallows. Mallorca is mostly plain at this scale with one range; Kauai is one radial dome with steep canyons and little flat land.
- Shrunk to map scale: 1:3 horizontally, 1:2 vertically (`config.mjs` SCALE/VSCALE), then EX 1.12 in the engine. The whole island is about 21 x 16 km in world meters; peak 616 m. No real place names anywhere.

### How to resume
- Bake: `node packages/world/terrain/fetch.mjs` then `node packages/world/terrain/bake.mjs` (~50 s, 8 MB: chunks L0-4 everywhere, L5 over land and shallows, `trees.bin`, `land.bin` placement grid). No OSM, no water texture: the coast is a contour of the DEM.
- Layout: `pnpm exec tsx packages/world/terrain/layout.ts [--preview dir]` runs the placement engine on `apps/web/src/fixtures/items.ts` and writes `fixtures/layout.json` (lat/lon + x/z). `--start x,z` tries another first-area spot (default 2500,3800: the south coastal plain under the mountains, by the bays).
- Shots + perf against the **production build behind the real server**: `pnpm --filter @atlas/web build`, `pnpm exec tsx e2e/start-stack.ts` (port 4173), then `node apps/web/scripts/island-shots.mjs [--only growth,anim,districts,place,night,phone,hover] [--perf]`. It signs in (creating the account on a fresh stack) and drives the engine via `?atlasdebug` (sets `window.__atlas` in any build). `--url http://localhost:5173/?dev` works against Vite.

### Growth (core)
- `world/sea.ts` (+ the same GLSL): a local sea level. Far from every area it sits above the highest peak; around each area's anchor it is lowered with a smooth falloff (core 32% of the radius, fbm-warped edge, rise exponent 2.2). The vertex shader lifts only `height - seaLevel` above the water, so coasts are real terrain contours and land literally rises during growth; water is flat at y=0, colored by depth (real bathymetry gives the shallows). Default growth radius 3.4 km.
- Engine API (added, nothing removed): `grow(areaId, ms=2200)`, `setGrowth(ids)`, `grownAreas`, `growthOf(id)`, event `grown`. `reveal(id)` now grows. `WorldData.grown` sets the start state (default: all areas). Models ride the ground and pop in when their land rises; labels show only for grown land.
- Fog of war removed (`fog.ts` gone). Palettes kept; Night tuned (shallows a lighter blue instead of white, stronger relief, light pools are now ground decals: the old sprites cut into hills as hard rectangles).

### Placement (`packages/core/src/placement/`, 13 vitest tests)
- `similarity(a, b)`: links 55%, shared word stems 30%, category 15%. `placeOne` / `layout`: areas go next to the most similar area (pulled harder toward similar ones, gently pushed from unlike ones), at least `areaGap` (2.6 km) apart, with room for districts; children go near their parent and linked items, on flat land (slope < 0.14), not water, not overlapping; `terrain: 'hillside'` finds a slope above the parent (the P); `inside` keeps courses on the campus. Seeded by id; an item only sees items placed before it, so existing spots never move. `gridLand()` samples the baked `land.bin`.
- Fixture result: Projects (ring campus + Spotter's track) on the south plain; Academics (Cal Poly, stadium, P on the hill above) next to it (linked); Personal (market hall) across the bays to the west.

### Scale, camera, labels, hover
- Landmarks 2.1-2.6x (P 6x), Spotter scene 1.5x, terrain trees 2.1x, plus Apple-Maps-style exaggeration up to 1.7x as you zoom out to region. Flat pads are computed at runtime from footprints (shader + CPU mirror).
- Place fly-in fits the whole scene (pad + tallest piece), respecting the sheet inset. District views never closer than 1.3 km. Region view fits the grown land; heading puts the camera over the real coast looking inland; on portrait screens it turns so the island runs up the screen.
- Labels larger via `world/world.css` (`.labels .lbl.*`; overrides map.css, UI agent's file untouched).
- Hover: new event `hoverInfo: { id, kind, x, y, pointer? } | null` (canvas CSS px of the label anchor; re-sent when it moves). `hover` unchanged.

### Perf (production, RTX 3060 via ANGLE D3D11, orbiting 5 s)
- Desktop 1440x900: region 60 fps / 130 calls / 684k tris; district 60 / 82 / 680k; place 59 / 45 / 438k; growth animation 60 fps.
- Phone 390x844 DPR 3 (capped 2) + 4x CPU throttle: region 56 / 95 / 379k; district 55 / 46 / 201k; place 56 / 40 / 375k; growth animation 36 fps (one ~170 ms hitch when trees rebuild at the end).
- e2e (production, signed in): 2/2 pass, no page errors. Lint, typecheck, tests green.

### Known gaps
- Desktop region/district exceed 500k triangles (phone is under); trees are the bulk.
- The Personal district (market hall on the flat plain) is plain-looking; no roads or town fill yet (PLAN: only user things exist).
- Tree rebuild at the end of a growth causes a short hitch on slow CPUs.
- No invented geography labels yet (the `geo` list is empty).
- `world/world.css` and the UI agent's `map.css` both style `.lbl`; check at merge.

## Pre-review fixes (2026-11-27)
- **The P**: drawn by the terrain shader as a painted decal (`Terrain.setDecal`, a canvas mask of one solid block P), so it follows the rendered ground exactly at every LOD: no tiles, no gaps, never buried or floating. The kit mesh stays as an invisible pick/bounds target. Placement now scores hillside spots by plane-fit bumpiness (`bumpiness()` in `place.ts`), so the letter picks one even slope; layout re-run (the P moved west of the campus, above the stadium). Its heading uses the mean gradient over the footprint.
- **Arcs**: start from a hub above the place (pad center, 0.3 x pad span above the tallest piece) with a small dot, and leave it vertically (cubic), so they fan out overhead instead of meeting in a V on the ground through the pins. Phone arc chips stay below the back chip.
- **Zoom-out exaggeration** up to 2.8x (was 1.7x). Each area's models scale as one group about the area anchor (`exagXZ`), so they never run into each other; zoomed out, a model sits on the highest ground under it so hills don't poke through. The ramp is keyed to the region distance, so district zoom is true scale. Views, pins and arc anchors use true-scale boxes (`trueBox`).
- **Region framing**: `fitView` takes a HUD band and re-centers the island's screen box between the top HUD and the bottom controls (phone: 14% / 16%; desktop 7% / 3%); the coast outline is sampled denser (32 rays) and farther (1.6 r).
- Perf (production, RTX 3060, orbiting 5 s): desktop region 60 fps / 124 calls / 636k tris, district 60 / 70 / 580k, place 60 / 42 / 441k, growth 60. Phone (DPR 2, 4x CPU throttle): region 58 / 96 / 392k, district 57 / 48 / 223k, place 57 / 50 / 445k, growth 45.
- `island-shots.mjs` reads the setup code from `ATLAS_E2E_DATA` when set (side-port stacks).
