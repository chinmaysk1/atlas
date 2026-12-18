# Atlas house style for 3D assets

Every model in Atlas (kit pieces, landmarks, and custom models the scheduled agent builds) follows this guide. Target: Apple Maps detailed 3D and Mapbox Standard landmarks (`docs/design/references/apple-maps-3d.jpg`, `mapbox-standard-landmarks.jpg`). Soft whites, light-blue glass, muted materials, gentle bevels, soft shadows. Never photoreal, never toy-like, never cluttered.

The file format and material names are fixed by `CONTRACT.md`. **The goal of every model is recognisability: a stranger looking at it from district zoom should guess what the place is.** The way we get there is one literal *signature element* in real, bold colors (section 0) on an otherwise clean white and glass building.

Build with the helpers in `kit/lib/` (`MeshBuilder`, `box`, `sweep`, `revolve`, `slab`, `ribbonBlock`, `stuccoHall`, trees and props). Look at `kit/landmarks/*.ts` for worked examples.

## 0. Signature element (the hero; read this first)
Every custom model has exactly ONE signature element: a big, literal, unmistakable object that names the place at a glance from district zoom (the 45° tilt, a few hundred meters away). The building or site around it stays white, off-white and glass in the Apple Maps look. This is "literal hero, bold colors": the hero is not abstract art, it is the thing people picture when they hear the name.

Rules:
- **One hero, literal.** A roulette wheel, not "a circular shape". A coffee cup, not "a warm tone". If you have to explain it, it is not literal enough.
- **Big.** The signature element is roughly a fifth or more of the model's visible bulk, and 8-35 % of the built surface area by the self-check (`atlas-asset check` fails below ~8 % and above ~35 %). Make it readable from district zoom: the smallest feature of the hero is at least ~1 m, a stripe or pocket on it at least 0.8 m wide. Put it where the camera sees it (on the roof, in front of the entrance, as the building's shape), never hidden behind the building.
- **Real colors from the signature set** (`sig-red`, `sig-black`, `sig-green`, `sig-gold`, `sig-blue`, `sig-orange`, `sig-pink`, `sig-purple`, `neon`, see section 1). A hero can use several of them if the real thing does (roulette: red + black + green + gold). Do not tint the hero with `accent`; do not add a second hero.
- **The rest stays clean.** Building and site: `white`, `offwhite`, `glass`, `roof` (plus `concrete`, `grass`, trees). No other bold color anywhere.
- **Simple, solid shapes.** Revolved rings and discs, big boxes, a few cylinders and spheres. Bevel it like everything else. No text, no textures: the colors and the silhouette do the job.
- `neon` is for signs and tube outlines (it glows at Night). One neon sign is a fine hero for a bar, casino or music venue; do not wrap the whole building in it.

Examples (hero in signature colors; everything else white and glass):

| Place | Hero |
|---|---|
| Casino | A giant roulette wheel on a plinth in front of a white hall: alternating `sig-red` / `sig-black` pockets, a `sig-green` zero, a `sig-gold` hub and rim. Optional: two big white dice with `sig-black` dots, or a `neon` sign on the roofline |
| Coffee shop | A giant `sig-orange` / `sig-red` coffee cup with a white lid and a `sig-black` sleeve on the roof or forecourt, steam as a white swirl |
| Music studio / venue | A huge `sig-purple` guitar or a `sig-black` vinyl record with a `sig-red` label standing against the facade, plus a `neon` sign |
| Gym | A big barbell (`sig-black` plates with a `sig-red` center, `metal` bar) on the roof or lawn, or a stack of `sig-black` / `sig-red` plates beside the entrance |
| Garden / greenhouse | A glass dome crowded with `sig-pink` and `sig-red` flower heads on `sig-green` stems, or a giant `sig-green` leaf canopy over the entrance |
| Car / racing | A giant checkered finish arch (`sig-black` and white squares) over a `sig-red` race car on a pad |
| Books / library / study | A tall stack of oversized books in `sig-red`, `sig-blue`, `sig-green` and `sig-gold` beside a white reading hall |
| Kitchen / ramen | A giant `sig-red` bowl with `sig-gold` noodles, a `sig-orange` egg half and a `neon` sign |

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

**Signature set** (section 0; the only bold colors, for the hero element; they never recolor with the user's accents):

| Name | Day | Use |
|---|---|---|
| `sig-red` | #d92d2a | Roulette red, cups, hearts |
| `sig-black` | #1f2227 | Roulette black, vinyl, tires, plates |
| `sig-green` | #1f9d55 | Felt, the zero pocket, leaves, stems |
| `sig-gold` | #f0b429 | Hubs, trophies, brass, noodles |
| `sig-blue` | #1f6fe0 | Mugs, pools, racing blue |
| `sig-orange` | #f57c1f | Coffee, cones, eggs |
| `sig-pink` | #f06aa8 | Donuts, flowers |
| `sig-purple` | #7a4fd6 | Music, nightlife |
| `neon` | #ff2e93 | Signs and tubes. Glows at Night |

Rules: 70 %+ of the building's surface (not counting ground, plants and the signature element) is `white`/`offwhite`/`glass`/`roof`; aim for 80 %. The signature element is 8-35 % of the built surface. Apart from the signature set, no saturated colors except one sparing `accent` (or `secondary`, `curb-red`). No textures (v1); depth comes from shape, bevels, shadows and the baked vertex AO.

## 2. Shape language
- **Bevel everything you can see.** Building masses 0.2–0.4 m radius, slabs 0.15–0.35 m, small props 0.05–0.15 m. Under 5 cm, skip the bevel (`box` does this for you). No razor-sharp large boxes.
- **Round where it helps.** Rings, drums, squircle bowls (`superellipsePath` n≈3.2), soft-cornered pads (`roundedRectPath`). Curves get enough segments to look smooth at the place close-up (ring ≥ 128, small drum ≥ 48).
- **Layer, don't carve.** Facades are built from a glass core + white floor bands + slim fins (`ribbonBlock`), or a wall + inset glass windows with sills (`stuccoHall`). Overhangs and setbacks make shadow lines; use them instead of more detail.
- **One hero, one clear silhouette.** The signature element (section 0) is the silhouette people read first; keep the building behind it simple so it never competes.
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
- Landmark ≤ 60k triangles, kit piece ≤ 5k, custom model ≤ 15k (and ≤ 18 materials). Place scene ≤ 150k and ≤ 40 draw calls after merging by material.
- One mesh per material (MeshBuilder does this). Expect 6–16 draw calls per asset (the signature element adds 2–5 materials).
- Detail goes where the place close-up camera looks (entrances, the hero feature, the sim rig), not on roofs behind.

## 7. Orientation and units
Meters, Y up, origin at the footprint center on the ground, front faces +Z, −Z is north (see CONTRACT.md).

**Build at the canonical scale, not at map scale.** Whatever the place or area covers on the map, you build every custom model at the same believable size: a pad of about 40-60 m, at most 64 m on a side, 3-40 m tall. The web world measures the model's bounds and scales it to the place's size on the map, so the model always fills its spot; do not build 200 m models. A single place is one building or one small group. An area landmark (the job says so) can be a small campus or ensemble of 2-4 buildings around one shared signature element, still within 64 m.

## 8. Self-check before submitting a model
Look at `preview.png` (district view left, close-up right; in the viewer: `?asset=<name>`, Day and Night) and check each line honestly. All twelve must be yes before you finish:
1. **A stranger would guess the place's name from the preview.** Cover the title: would someone say "casino", "coffee shop", "gym"? If not, the hero is not literal or big enough. It must be the RIGHT thing too: what the place is for, not a pun on its name.
2. **The signature element is explicit:** one literal hero object, in real colors from the signature set, roughly a fifth or more of the visible bulk, visible from the default camera, and nothing else in the model is a bold color.
3. Next to the reference images, does it read as Apple/Mapbox-style 3D, not a toy or a box?
4. Is the silhouette clear and recognizable at district distance (45° tilt)?
5. Are all visible edges softened? No faceted spheres or jagged curves?
6. Is the rest (building, site) mostly white/offwhite/glass/roof, with at most one sparing accent?
7. Does glass read as bands, with some lit bays at Night?
8. Are trees small, short-trunked and grouped (rows or clumps), not lollipops scattered evenly?
9. No z-fighting stripes on the ground, no floating or sunken parts, no inside-out faces (dark patches)?
10. Triangle and draw-call counts within budget (`atlas-asset check` prints them), built at the canonical size?
11. Front faces +Z, origin centered on the ground, material names only from the contract?
12. Apart from the hero, does it look calm? If in doubt, remove detail.
