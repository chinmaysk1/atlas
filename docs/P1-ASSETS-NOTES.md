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

## Could still improve
- Karts are simple; driver arms read blobby up close.
- Night in the viewer is fairly dark; the engine's night grading may want more fill.
- Cal Poly halls are generic stand-ins (no specific real buildings beyond the library feel).

## Next
- Hand off to the overseer; P1-world merges `p1-assets` and swaps placeholders.
