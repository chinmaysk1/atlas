# P1-UI log (iteration 2, branch `p1-ui`)

Scope: PLAN §1a UI items. HUD ~15% bigger, area hover snippets, place view B (in-map cards), option A (side sheet) kept behind a setting.

## Done
- HUD: desktop search 344×42 (14 px), back chip 30 px, square buttons, compass and zoom pill 38 px, badge 18 px. Phone: search 46 px (17 px), controls 42 px.
- Area hover snippet (`map/AreaPeek.tsx`): hover an area, district or place label (or its land) to see the name, the 3 latest notes (one line each) and the open-task count. On phone the first tap on a label shows it, and tapping the card zooms in.
- Place view B (`map/PlaceCard.tsx`): hover a pin for a one-line preview. Click it to open a glass card anchored to the pin (above it, else beside it, else below), kept inside a safe box clear of the HUD. The card is pin-focused: it expands that pin's note or task in full. Below it, one scrolling row ("N more here") holds a small chip for each other item at the place, and tapping a chip switches the card to that item. Also in the card: edit in place (light markdown via `map/md.tsx`, ⌘↩ saves, Esc cancels); an inline add field (Note/Task) that also drops a new pin; and a **Connect** handle. Drag it onto a place chip (chips appear for every place, pushed to the screen edge when off screen) or another pin. A place link draws a World arc; an item link draws a dotted curve between the pins. Esc or a click outside closes the card. On phone the card is compact above the pin or docked at the bottom, and "Connect…" opens a place picker.
- Settings → "Place view: In-map cards / Side sheet" (stored in `localStorage` `atlas.placeView`, default cards). Both views share one in-memory store (`map/store.ts`).
- e2e: env overrides `ATLAS_E2E_PORT`, `ATLAS_E2E_PG_PORT` and `ATLAS_E2E_DATA` (defaults unchanged). The e2e also checks the Place view setting.

## World.ts hooks (merge with p1-island)
One block at the end of the `World` class, "UI hooks (p1-ui)": `screenOf(id)`, `addLink(from, to)`, `addPin(pin)`, plus `WorldPin` added to the types import. In `pins.ts`, pin elements get `data-pin` and `data-place`.

## Screenshots
`node apps/web/scripts/ui-shots.mjs` (production build behind the real server, signed in, real GPU) → `docs/private/p1-ui/`. Start the stack first with the env overrides (see the script header).

## Known gaps
- World arc chips can overlap each other when two targets sit off the same screen edge (arcs.ts, world-owned).
- Fixture state only: edits are lost on reload.
