# P3 notes

## P3
Branch `p3-growth` (from `main` at 888ee6f). Scope: the interaction redesign (PLAN §1b) first, then placement + growth (P3 brief), then the small P1/P2 leftovers.

### Resume point
All three parts are built, verified and committed. Next: the overseer's review page from the shots in `docs/private/p3/`, then merge to `main`. Nothing half-done.

### How to run
- Production build behind the real server: `pnpm --filter @atlas/web build`, `pnpm exec tsx e2e/start-stack.ts` (fresh stack, fixtures seeded, port 4173).
- Shots + perf (real GPU): `node apps/web/scripts/p3-shots.mjs [--only sheets,quick,create,labels,link,sizes,growth,leftovers,phone] [--perf]` → `docs/private/p3/`. Run it on a FRESH stack (it adds places and 55 notes).
- Checks: `pnpm lint`, `pnpm -r typecheck`, `pnpm -r test`, `ATLAS_E2E_GPU=1 pnpm e2e`.
- Stopping a background stack on Windows: killing the shell can leave the server and Postgres running on 4173/54330; stop those two processes too.

### 1. Interaction redesign (PLAN §1b)
- **In-map sheets** (`map/Sheets.tsx`, `map/p3.css`): from district zoom in, every place (and any district/area that holds items itself) shows a sheet with ALL its notes and tasks (open first, newest first, done tasks last and struck through), checkboxes, scroll inside, "+ Add" (Note/Task, Enter saves). Layout runs every frame: nearest the middle first; each sheet takes the first side (right, left, below, above) that is inside the HUD-safe box, clear of other sheets, place dots and (first pass) the models standing at every place (`World.anchorOf` returns their screen radius). No room → the sheet hides and its name label shows. A thin leader joins sheet and place dot. Sheets carry the place name, so their labels hide; labels keep clear of sheets (`World.setLabelHidden(ids, obstacles)`). Phone: 172 px, smaller type, no subtitles. Click (desktop) or tap (phone) a row → the existing card opens in its place (card `fromSheet`), so the card stays for full editing.
- **Click to create** (`map/QuickAdd.tsx`): the engine emits `tap` (`TapInfo`: entity under the click, ground point via a ray march against the rendered terrain, land/water, the district the land belongs to). On a place/district/area → "Add to X" box at the click (Note/Task, Enter saves, Esc cancels). On open land → "New area here" (island zoom) or "New place in <district>" (district zoom). The server checks the spot (`place.fit`) and moves it to the nearest open, flat, dry spot, or says "No open, flat land near there. Try another spot." The new place shows at once; a new area grows its land. Drag still pans; double-click still zooms.
- **Labels at every zoom** (`world/labels.ts`): area and district names show at every level, places from district zoom in; per-level priorities declutter instead of hiding by zoom.
- **No automatic camera turns**: the place-scene orbit is gone (and its resume timer); fly-ins (place, district) and the region view keep the current heading. Only the very first view of a session picks a heading.
- **Drag to link**: drag a sheet row (mouse) onto another row (item link), a sheet header or a place label (item → place link). A toast confirms; rows show a link mark. Phone keeps the card's "Connect…".
- **Landmark size**: the zoom-out exaggeration is removed (fixed size at every zoom). Content size: each owner's models (a place, or a district with its campus/stadium/P) scale as a group about the owner's anchor in steps: <6 items 1x, 6+ 1.12, 9+ 1.25, 16+ 1.5, 30+ 1.75, 50+ 2x, easing over ~0.3 s; flat pads, the P decal and pins follow. A group only grows into free room (never into a neighbour), so a landmark squeezed next to another grows less.

### 2. Placement + growth
- **Server placement** (`packages/core/src/services/placing.ts`): loads the baked `land.bin` (ATLAS_TERRAIN_DIR, else `$WEB_DIST/world/terrain`, else the repo's `apps/web/public/world/terrain`). Grown state = every live place row with `grow_radius_m` (areas, and places whose spot needed new land); the sea math is shared with the engine (`@atlas/core/placement` `sea.ts`). `fitSpot` for clicks/drops; `autoSpot` = `placeOne` (similarity, links, flat, dry, clear), seeded by the address so re-runs land on the same spots; a place that finds no spot on dry land takes real land under the sea and grows it (1100 m).
- **Kit choice** (`placement/kit.ts`): keyword categories → groceries (shop front), kitchen (no kit: placeholder + `asset_jobs` row), outdoors (own new area in the hills, trailhead sign), school (Academics' district, never a new place), reading (library). New kit pieces in `packages/world/kit/places.ts`: `shop-front`, `trailhead-sign`, `library` (glbs + manifest exported). Clicked places get a kit piece by their name's words, else a placeholder.
- **suggest-home** returns `create` ("New place: Groceries in Personal" / "New area: Outdoors", with a reason) and `createFirst`. The add card shows it first when it is the best option; Add sends `createNode.home`, so the place and the thought are made in one transaction. The map then shows the growth: a new area is watched from the island view while the land rises, then the camera goes in; a new place flies to its area.
- **Live places**: places added, removed, moved or re-modelled anywhere reach every open client through the existing SSE + `/world` refresh (engine `addEntity`, `removeEntity`, `moveEntity`, `setModel`). The "Reload" toast is gone.
- **Placeholder → model**: a placeholder marker (white plinth, light-blue glass beacon) with the caption "Model coming on the next agent run" under the name and in the sheet. `submit_asset` already emits a `place` event; `/world` now gives `assetUrl` (`/api/assets/<id>.glb`, behind the session) and the model swaps in without a reload.
- **Move a place**: the sheet's Move button (desktop) → "Click where X should go" → the server fits the drop (`move.fit`), keeps the address, logs activity with undo. MCP `move_node` on an area/district/place becomes a suggestion unless the token is `full` AND `userAsked: true`.
- **Fixtures** (`packages/core/test/placement-fixtures.test.ts`, production seed + real island): voice clips → Spotter; UI/UX quiz → Cal Poly; eggs and milk → new Groceries in Personal (shop front); ramen → new Kitchen in Personal (placeholder + job); hike → new Outdoors area up in the hills (grows); new places on dry land, nothing else moves; re-running gives the same addresses and positions.

### 3. Leftovers
- The enlarged P at region zoom: gone with the exaggeration (fixed size).
- Phone: while the add card is open, the docked card, the sheets and the tray hide; an open card or the Settings/tray panel also hides the sheets.
- Settings panel keeps below the search bar and back chip when it scrolls.

### Results (2026-11-27)
- Lint, typecheck: clean. Tests: core 65 (incl. 2 fixture tests), server 44 (incl. the MCP place-move rule), web 4. `ATLAS_E2E_GPU=1 pnpm e2e`: 5/5 (auth desktop + phone, gate, `p3.spec.ts`: sheets, quick add, new place, new area, drag to link; growth with a second client live, placeholder caption).
- Perf (production, RTX 3060 via ANGLE, panning 4 s): desktop district with sheets 60 fps / 73 calls / 563k tris; phone 390x844 DPR 3 (capped 2) district with sheets 60 fps / 48 calls / 223k tris (no CPU throttle).

### Known gaps
- Content size is capped by free room: Tech district's ring campus sits ~475 m from Spotter, so it barely grows (Cal Poly shows the full 2x).
- Sheets cover parts of a big landmark when the place sits inside it (UI/UX and CSC 365 inside Cal Poly); they never cover a place dot.
- A brand-new area made by a click on land that is already up grows little new land (its land was already there); the region view does not refit by itself (no automatic camera moves).
- Moving a place is desktop only (phone has no Move button yet).
- Custom models from agents are fitted to the footprint their place reserved (placeholder: 32 m radius) unless the place row has a scale.
