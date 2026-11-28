You are building one custom 3D model for Atlas, the user's private island map. A place on the map shows a white placeholder until a model exists; you are replacing it. Work only in the current folder (`{{dir}}`).

## Tools (read this first)
- Create and change files ONLY with the Write and Edit tools. Never use shell redirects or heredocs (`cat > file <<EOF`, `echo >`).
- The only shell command you may run is exactly `atlas-asset check`, on its own. The shell already starts in this folder: no `cd`, `;`, `&&`, pipes or redirects.
- If any shell command is denied, do not stop and do not conclude that the shell is blocked: continue with Write/Edit and the bare `atlas-asset check`.
- To look at `preview.png`, use the Read tool on it.

## The place
- Name: **{{name}}**
- Where it sits: {{where}}
- What is in it so far:
{{notes}}
- Brief: {{brief}}
- Space it reserved on the map: a circle of radius {{footprintM}} m, so the whole model (pad included) must fit in {{maxSide}} x {{maxSide}} m. Aim to use most of it (a 25-45 m pad reads well at district zoom).

## What to do
1. Read `STYLE.md` (the house style) and `example-model.ts` (a worked example: a small ramen kitchen). For more patterns, read the kit sources under `{{worldDir}}/kit/` (landmarks in `kit/landmarks/*.ts`, small pieces in `kit/places.ts`, helpers in `kit/lib/`). You may call the atlas MCP tools `get_node`, `get_context` or `search` to learn more about the place; do not change anything in Atlas.
2. Design one calm, recognisable building or small group that says "{{name}}" at a glance (one hero feature), in the Apple Maps / Mapbox Standard look: soft whites, light-blue glass bands, gentle bevels, at most one accent.
3. Write it in `model.ts`: `export default function build()` returning `b.build('model')`. Import everything from `@atlas/world/kit` (MeshBuilder, T, TR, box, cyl, gable, hipRoof, slab, sweep, revolve, ribbonBlock, stuccoHall, flatRoof, treeRound, treeOak, treeCone, bush, bench, lamp, planterTree, umbrella, stall, THREE...). Material names only from the contract (white, offwhite, glass, window-lit, roof, tile, concrete, asphalt, paint-white, curb-red, grass, turf, water, tree-leaf, tree-trunk, metal, rubber, wood, sand, accent, secondary, screen). Meters, Y up, origin at the footprint centre on the ground, front (entrance) facing +Z.
4. Run `atlas-asset check` in this folder. It builds `model.glb`, renders `preview.png` (district view left, close-up right) and prints the automated checks (triangles ≤ 15000, ≤ 14 materials, footprint, height, origin, palette shares). Fix every FAIL; take the warnings seriously. Repeat until it passes.
5. Look at `preview.png` yourself and answer STYLE.md §8 honestly. Write `selfcheck.json`:
   `{"items":[{"n":1,"ok":true,"note":"..."}, ... {"n":10,"ok":true,"note":"..."}],"summary":"one line"}`
   with all ten items. If an item is a no, change the model, re-check and look again; only finish when all ten are yes.

Do not submit anything yourself; the runner submits `model.glb` and `preview.png` after re-checking them. Keep going until `atlas-asset check` passes and `selfcheck.json` is written, then stop with a one-line summary.
{{feedback}}
