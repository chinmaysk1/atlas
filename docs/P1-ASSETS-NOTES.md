# P1-assets progress log

Branch `p1-assets`, worktree `~/atlas-p1-assets`. Contract: `packages/world/CONTRACT.md`. Style guide: `packages/world/STYLE.md`.

## How to resume
- `cd packages/world`
- Build glbs + manifest + `scenes/spotter.json`: `npx tsx scripts/export.ts [name...]` (prints tris/draw calls and the merged Spotter budget)
- Viewer: `npx vite --config viewer/vite.config.ts` → http://localhost:5190/viewer/?asset=ring-campus (or `?scene=spotter`, `&view=district|close|flyin`, `&pal=day|golden|dusk|night`)
- Screenshots (real GPU, ANGLE D3D11, headless Chromium): `npx tsx scripts/shots.ts [filter]` → `docs/private/p1-assets/` (gitignored). `PREVIEW=1 npx tsx scripts/shots.ts none` rewrites `previews/*.jpg`.
- Checks: `npx tsc -p tsconfig.json`, `npx eslint .` (both clean).
- Code: builders `kit/landmarks/*.ts`, `kit/spotter/*.ts`; helpers `kit/lib/` (builder, geom, buildings, props); registry `kit/index.ts`; engine helpers `kit/palette.ts`, `kit/compose.ts`.

## Done
- Contract + `materials.json` (Day, Golden, Dusk, Night) committed first.
- Landmarks: ring-campus (57.8k tris, 12 calls), calpoly-campus (41.4k, 13), stadium-bowl (16.2k, 11), p-letter (4.4k, 1, drape), market-hall (14.3k, 13).
- Spotter scene: 59 items, 96k tris, 18 draw calls after merge. Pieces: kart-track, pit-garage, sim-rig, grandstand, race-control, start-gantry, tire-wall(-red), 3 kart colors; kit trees, bush, bench, lamp.
- Viewer with palette switcher + district/close/fly-in cameras; shots script; 8 previews.

## Review log (what I changed after each look)
1. Ring v1: faceted icosphere trees → smooth UV spheres; uniform tree scatter → groves with meadow; contact-blob alpha bug fixed; VSM banding → PCF soft.
2. Ring v2: washed-out form → sun behind-left so camera-facing walls sit in soft shade, Neutral tone mapping, exposure 0.82; night too dark → stronger blue hemi; lit office bays.
3. Spotter v1: fly-in cropped → wider framing; karts tiny → 1.56× scale, track 7.5 m; tire walls read as scattered beads → only three hand-picked hairpins, continuous runs, belt-covered band, two colors alternating.
4. Spotter v2: garage interior empty → TV, desk, LED strip, light floor, bigger rig moved forward so the triple monitors read from the place camera. Tried a cantilever canopy: looked like a gas station, reverted; kept narrow skylights.
5. Cal Poly v1: lawn invisible (depth fighting at district range) → ground layers 0.08–0.32 m apart, dynamic near plane; clay roofs too orange → muted; generic library → podium + setback upper floors with thick bands.
6. Stadium v1: turf poked through the bowl → squircle turf; garish endzones and stripes removed; roof blade slimmed.
7. Market hall: arcade glass hidden inside the body → moved forward; arcade + clock faces glow at night.

## Polish pass (trees + karts)
- Trees: lollipops replaced by small, soft clustered canopies (`canopy()` in `kit/lib/props.ts`: low-poly sphere + smooth lobes), short mostly-hidden trunks, ~30–40 % smaller canopies, cooler leaf (#72ab78) with per-tree shade variation (`AddOpts.shade`). Variants: round street tree, two-clump park oak, slim rounded cypress/poplar, two-clump bush. Spotter now plants a west allée plus corner/infield clumps (73 items). Rules in STYLE.md §4.
- Karts: low flat chassis with tube rails, bumper and axle, side pods with pinstripe, nose fairing + number panel, slick tires with rims, round steering wheel on a column, seated driver (legs, torso, two-part arms to the wheel, collar, helmet with visor and stripe). Same `accent`/`secondary`/`white` variants.
- New tris: ring-campus 59.7k (close to the 60k cap: add trees there only by removing others), calpoly 40.7k, stadium 16.5k, market-hall 14.4k, kart 3.27k (was 3.09k), tree-round 406, tree-oak 802, tree-cone 262, bush 540; Spotter scene 95.7k / 18 calls.
- `shots.ts` takes `OUT=<dir>`; before/after sets in `docs/private/p1-assets/polish/{before,after}/` (same filenames).

## Could still improve
- Night in the viewer is fairly dark; the engine's night grading may want more fill.
- Cal Poly halls are generic stand-ins (no specific real buildings beyond the library feel).

## Next
- Hand off to the overseer; P1-world merges `p1-assets` and swaps placeholders.
