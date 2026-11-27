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

## Next
- Merge `p1-assets` again after its tree/kart polish, and merge `main` before the final screenshots.
- Final screenshot set + perf numbers.
