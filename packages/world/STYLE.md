# Atlas house style for 3D assets

Every model in Atlas (kit pieces, landmarks, and custom models the scheduled agent builds) follows this guide. Target: Apple Maps detailed 3D and Mapbox Standard landmarks (`docs/design/references/apple-maps-3d.jpg`, `mapbox-standard-landmarks.jpg`). Soft whites, light-blue glass, muted materials, gentle bevels, soft shadows. Never photoreal, never toy-like, never cluttered.

The file format and material names are fixed by `CONTRACT.md`. Build with the helpers in `kit/lib/` (`MeshBuilder`, `box`, `sweep`, `revolve`, `slab`, `ribbonBlock`, `stuccoHall`, trees and props). Look at `kit/landmarks/*.ts` for worked examples.

## 1. Palette (Day colors; the engine remaps per palette)

| Name | Day | Use |
|---|---|---|
| `white` | #f3f4f6 | Main building mass, slabs, fins, roof parapets |
| `offwhite` | #ece8e1 | Stucco/stone walls, doors, older buildings |
| `glass` | #a9d4ef | All glazing. Light blue, slightly reflective |
| `window-lit` | #cfe3f1 | Some glass bays (15–25 %), lamp heads, clock faces. Glows warm at Night |
| `roof` | #d5d9e0 | Roof membranes, slate roofs, rooftop panels |
| `tile` | #d8bdae | Muted clay tile roofs (Cal Poly halls only, use sparingly) |
| `concrete` | #d3d0ca | Plazas, aprons, stadium steps, planters |
| `asphalt` | #6b717a | Roads, track surface |
| `paint-white` | #fafaf7 | Road and field lines, the P, painted tires |
| `curb-red` | #e0524a | Curbs, barrier caps. The only strong red |
| `grass` | #b6d99e | Lawns, pads |
| `turf` | #7cc46a | Sports fields only |
| `water` | #8fcbe8 | Ponds, fountains |
| `tree-leaf` / `tree-trunk` | #72ab78 / #8e8078 | Trees and shrubs |
| `metal` | #b4b9c0 | Poles, frames, rails |
| `rubber` | #33373d | Tires, seats, bezels, small dark details |
| `wood` | #c49a6c | Benches, tables, tool boards |
| `sand` | #ede2c8 | Garden paths, market floors |
| `accent` | user Primary (#0a84ff) | One accent stripe or object per asset, never a whole facade |
| `secondary` | user Secondary (#34c759) | Rare; a second kart, a flag |
| `screen` | #25374a | Monitors and scoreboards. Glows blue at Night |

Rules: 80 %+ of a building's visible surface is `white`/`offwhite`/`glass`/`roof`. No orange, no saturated colors except `accent`, `secondary`, `curb-red`. No textures (v1); depth comes from shape, bevels, shadows and the baked vertex AO.

## 2. Shape language
- **Bevel everything you can see.** Building masses 0.2–0.4 m radius, slabs 0.15–0.35 m, small props 0.05–0.15 m. Under 5 cm, skip the bevel (`box` does this for you). No razor-sharp large boxes.
- **Round where it helps.** Rings, drums, squircle bowls (`superellipsePath` n≈3.2), soft-cornered pads (`roundedRectPath`). Curves get enough segments to look smooth at the place close-up (ring ≥ 128, small drum ≥ 48).
- **Layer, don't carve.** Facades are built from a glass core + white floor bands + slim fins (`ribbonBlock`), or a wall + inset glass windows with sills (`stuccoHall`). Overhangs and setbacks make shadow lines; use them instead of more detail.
- **Proportions:** floor height 4–4.5 m (offices), 3.8 m (halls); parapets 0.7 m; slab overhang 1.5–2.5 m on glass buildings. Landmarks are real-feel but simplified: one clear silhouette per building, one hero feature (clock tower, ring, floating roof).
- **Scale for readability:** small things people look for (karts, sim rig) may be 1.25–1.6× real size. Buildings stay true-ish.

## 3. Windows and glass
- District distance reads glass as **bands**, not holes. Use horizontal glass ribbons between white bands, or vertical recessed strips (towers).
- Mullions/fins: 0.18–0.3 m wide, every 2.5–3.5 m. Not on every window of small buildings.
- Mark 15–25 % of bays as `window-lit` in short random runs (clustered, not checkerboard) so Night has life.
- Glass is opaque; never use transparency.

## 4. Trees and planting
Target the small, calm trees of Apple Maps / Mapbox Standard, not "lollipops".
- **Small:** a street tree is 4.5–6.5 m tall with a canopy 3.5–5 m wide; park oaks 6.5–9 m; cypress/poplar 9–13 m. A 4-storey building must clearly dominate the trees next to it.
- **Short trunks:** the canopy starts at ~17–20 % of the height, so only a short stub of trunk shows. Trunks are thin, 5-sided, open-ended.
- **Soft clustered shapes:** canopies come from `canopy()` (a low-poly sphere pushed out by a few smooth lobes), never a perfect sphere, a faceted icosphere or a pointy cone.
- **Variants:** `treeRound` (round street tree, rows and allées), `treeOak` (clustered park tree, two clumps, for lawns and corners), `treeCone` (slim cypress/poplar with a rounded top, accents in twos and threes), `bush` (low two-clump shrub).
- **Color and shading:** `tree-leaf` is a calm, slightly cool green (#72ab78 Day). Each tree gets a per-tree `shade` (0.88–1.0) for subtle variation, plus the soft top-lit `ao: 'tree'` gradient. No strong toon darkening.
- **Placement:** rows along paths and edges, clumps of 2–5 with open lawn between them. Never a uniform random scatter. Leave the hero building unobstructed from the default camera.
- **Budgets:** `detail: 1` inside landmarks (≈150 tris per round tree, ≈290 per oak, ≈180 per cypress); `detail: 2` for kit/close-up trees (≈400 round, ≈800 oak). Trees are two materials (leaf + trunk), so they merge or instance cleanly.

## 5. Ground pieces
- Ground decals are separate flat layers spaced ≥ 0.08 m apart to avoid depth fighting at district distance: base hardscape 0.08, lawn/asphalt 0.1–0.16, paths on lawns 0.24, lines/markings 0.18–0.32. Ground pieces use `ao: 'flat'`.
- Keep pads tidy: rounded corners, one hardscape color, a few paths. The terrain shows around the asset; do not add a big ground disc.

## 6. Level of detail and budgets
- Landmark ≤ 60k triangles, kit piece ≤ 5k, custom model ≤ 15k. Place scene ≤ 150k and ≤ 40 draw calls after merging by material.
- One mesh per material (MeshBuilder does this). Expect 5–14 draw calls per asset.
- Detail goes where the place close-up camera looks (entrances, the hero feature, the sim rig), not on roofs behind.

## 7. Orientation and units
Meters, Y up, origin at the footprint center on the ground, front faces +Z, −Z is north (see CONTRACT.md).

## 8. Self-check before submitting a model
Render it in the viewer (`?asset=<name>`, district and close views, Day and Night) and check each line honestly:
1. Next to the reference images, does it read as Apple/Mapbox-style 3D, not a toy or a box?
2. Is the silhouette clear and recognizable at district distance (45° tilt)?
3. Are all visible edges softened? No faceted spheres or jagged curves?
4. Is it mostly white/offwhite/glass/roof, with at most one accent?
5. Does glass read as bands, with some lit bays at Night?
6. Are trees small, short-trunked and grouped (rows or clumps), not lollipops scattered evenly?
7. No z-fighting stripes on the ground, no floating or sunken parts, no inside-out faces (dark patches)?
8. Triangle and draw-call counts within budget (export prints them)?
9. Front faces +Z, origin centered on the ground, material names only from the contract?
10. Does it look calm? If in doubt, remove detail.
