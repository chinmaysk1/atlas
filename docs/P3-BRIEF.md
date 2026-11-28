# P3 Placement + growth: brief (overseer, 2026-11-27)

P1 (look), P2 (core loop) and P4's server side are on `main` and live. P3 makes new things land on the island. Read PLAN.md §1a (OVERRIDES §5 and the gazetteer: no real places, similarity layout, the island grows, no fog), §2 view 10, §5, §6, then `docs/P1-WORLD-NOTES.md` (growth engine: `grow()`, `setGrowth()`, sea level), `docs/P2-NOTES.md` (services, contract, web store), `packages/core/src/placement/` and `packages/world/CONTRACT.md` + `STYLE.md` (kit and landmarks).

**Gate.**
1. All fixtures below pass as unit tests.
2. The growth moment matches view 10 in the production build, signed in, at 1440×900 + 390×844:
   - add a thought whose best home is a NEW place → the land rises if needed (animation) → a kit model or a placeholder appears with its caption → the model swaps in later without a reload;
   - a second open client sees the same thing live (SSE), with no "Reload" toast.

## Interaction redesign (user feedback 2026-11-27, PLAN §1b). DO THIS FIRST, it is the priority
- Always-on in-map sheets per place at district zoom: all notes + tasks, checkboxes, scroll inside, "+ Add". They avoid each other and the HUD, with a compact phone variant. This replaces "click a pin to open a card" as the main way to read. The existing card can stay for editing one item in full.
- Click an area/place → inline Note/Task box at the click (Enter saves into that place's sheet). Click empty land → new top-level area (island zoom) or new place in the district (district zoom) at the click point (server validates land/flat/no overlap; uses the growth engine if needed).
- Labels visible at every zoom (declutter, never vanish).
- Remove the place-scene orbit and every automatic heading change (fly-ins and region view keep the current heading). Drag-to-link must work reliably.
- Remove the zoom-out landmark exaggeration (fixed size at all zooms). Content-based size: normal up to ~5 items, gentle steps to max ~2x at 50+ items. Size changes animate smoothly when items are added.
- Review: screenshots on a Lavish page like P1 v2 (the overseer builds it). Shoot district sheets (desktop + phone), quick add at a click, new category on empty land (both zooms), labels at close zoom, drag-to-link, landmark sizes with few vs many items.

## Agent P3-growth (Opus high). `~/atlas`, branch `p3-growth` from `main`
- **New places and areas on the server.**
  - `suggest-home` may now offer "New place: <name> in <area>" (and, when nothing fits, "New area: <name>"). Show it with a reason.
  - On Add, the service creates the place in one transaction. It runs `placeOne` against the existing positions: deterministic, seeded by id; flat land, not water, not overlapping, near similar/linked items.
  - It gives the place a stable `address` (a slug, never reused) and grows the island when the spot needs new land. Store the grown state on the server; `/world` returns it.
  - Existing places never move on their own.
- **Kit choice.** Map the place's kind/keywords to a kit piece (`packages/world` kit v1 + manifest), e.g. groceries → shop front, recipe/kitchen → kitchen set, trail/hike → trailhead sign, study → library.
  - If nothing fits, use a **placeholder** marker with the caption "Model coming on the next agent run" and queue an `asset_jobs` row (P5 builds it via the MCP asset tools).
  - When a job is submitted, an SSE event swaps the model in without a reload. Serve submitted glbs from the data volume, behind auth or as an unguessable path.
- **Web.**
  - Growth moment (view 10): land rise + model pop/placeholder with caption.
  - Live add/move of places from SSE (remove the "Reload" toast).
  - Drag to move a place (§1a: the user can drag; the server validates land/slope/overlap, keeps the address, logs activity with undo).
  - Agents can't move places directly. MCP `move_node` for places becomes a suggestion unless the token is `full` AND the user asked.
- **Fixtures** (Vitest, against the seeded world):
  - "Blind-test the new voice clips" → Spotter
  - "UI/UX quiz 4 Tuesday" → Cal Poly (Academics)
  - "Buy eggs and milk" → new Groceries place in Personal (shop front)
  - "Spicy miso ramen recipe" → new Kitchen in Personal (placeholder + asset job)
  - "Hike the ridge trail Saturday" → a new Outdoors area or trail place in the hills (the island grows; trailhead sign)
  - Re-running the same adds yields the same positions and addresses.
- **Small leftovers from P1/P2 review**, do them too:
  - At region zoom the enlarged P is clipped where it reaches the coast.
  - On phone the add card stacks over the docked place card and covers the tray badge. Hide or dim the place card while the add card is open.
  - The Settings panel scrolls under the search bar.
- `pnpm lint`, `pnpm -r typecheck`, all tests and `pnpm e2e` (add a growth e2e) must pass. Put screenshots of the growth moment at both sizes (before / mid-rise / after / model swap) in `docs/private/p3/` and look at them yourself. Write a "P3-growth" section in `docs/P3-NOTES.md`.

## Rules
- Small commits on `p3-growth` with the repo-local Gmail identity. NO co-author or session trailers. Don't push.
- Public repo: no IPs, hosts, secrets or `docs/private/`. Don't touch the VM.
- Default e2e ports. Never kill processes you didn't start, and stop yours before finishing.
- Keep the approved look and sizes. UI taste: flat, airy, plain words, brief text, info icons.
- If a usage limit hits, commit what works and note the resume point in `docs/P3-NOTES.md`.
- Final report ≤ 200 words.
