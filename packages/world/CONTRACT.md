# Asset contract (P1-assets ↔ P1-world)

Written by P1-assets. The engine (`apps/web/src/world/`) codes against this file. Changes are logged at the bottom.

## Coordinates and units
- Meters. Y up. Origin = footprint center on the ground (y = 0).
- −Z = north, +X = east. An asset's "front" (main entrance, grandstand view side) faces **+Z (south)** unless the manifest says otherwise. The engine rotates with `rotY` (radians, counter-clockwise seen from above, three.js convention).
- Landmarks are built at a believable stylized scale; P1-world places them at their geo anchors.

## Files
- `packages/world/assets/<name>.glb`: one file per asset. meshopt-compressed (gltf-transform `meshopt`, needs `MeshoptDecoder` on the GLTFLoader). Geometry merged by material, so draw calls ≈ number of materials. No textures, lights or cameras in v1. The root node is named `<name>`.
- `packages/world/assets/manifest.json`:
  ```json
  { "<name>": { "glb": "assets/<name>.glb", "kind": "landmark" | "kit" | "scene-piece",
                "footprint": [w, d], "height": h, "tris": n, "drawCalls": n,
                "preview": "previews/<name>.jpg", "drape": false } }
  ```
  Paths are relative to `packages/world/`. `footprint` is `[x-size, z-size]` in meters. `drawCalls` = mesh primitives in the file. `preview` is a JPEG (≤ 1600 px) or `null` until a shot exists.
- `drape: true` (only `p-letter` so far): the mesh is a thin, finely subdivided slab meant to lie on a hillside. The engine adds the terrain height to every vertex (`y += terrainHeight(worldX, worldZ)`) after placing it. The P reads upright when seen from +Z looking toward −Z (the letter's top points to −Z), so rotate it so −Z points uphill.

## Materials
Every material is a `MeshStandardMaterial`-style glTF PBR material whose **name is from this set**, with the Day color baked in as `baseColorFactor`. The engine remaps by name for each palette using `packages/world/materials.json` (Day, Golden hour, Dusk, Night; colors, roughness, metalness, emissive).

`white`, `offwhite`, `glass`, `roof`, `concrete`, `asphalt`, `paint-white`, `curb-red`, `grass`, `turf`, `tree-leaf`, `tree-trunk`, `metal`, `rubber`, `wood`, `sand`, `accent` (user's Primary color), `secondary` (user's Secondary color), `screen` and `window-lit` (both emissive at Night), `tile`, `water`, plus the **signature set** below.

Added by P1-assets beyond the brief: `secondary` (karts and flags can use the user's Secondary accent), `tile` (muted clay roof tiles for the older Cal Poly halls) and `water` (ponds and fountains inside landmarks).

### Signature materials
Nine bold, real-world colors for the ONE hero element of a model (a roulette wheel, a coffee cup, a guitar; see STYLE.md §0). They never recolor with the user's accents. `kit/lib/materials.ts` exports them as `SIGNATURE_NAMES`.

| Name | Day | Meaning |
|---|---|---|
| `sig-red` | #d92d2a | Roulette red, cups, hearts, brakes |
| `sig-black` | #1f2227 | Roulette black, vinyl, tires, chalkboards |
| `sig-green` | #1f9d55 | Felt, the zero pocket, plants, dumbbell racks |
| `sig-gold` | #f0b429 | Trophies, coins, brass, instruments, noodles |
| `sig-blue` | #1f6fe0 | Mugs, pool, racing blue |
| `sig-orange` | #f57c1f | Traffic cones, coffee, sunsets |
| `sig-pink` | #f06aa8 | Donuts, flowers, blossoms |
| `sig-purple` | #7a4fd6 | Music, nightlife, grapes |
| `neon` | #ff2e93 | Signs and tubes; **emissive at Night** (and a little at Dusk) |

Palette rule for every island style: the island style picks one of the four model palettes (Day, Golden hour, Dusk, Night) and each palette defines all nine, keeping the same hue (Golden warms slightly, Dusk deepens, Night deepens and darkens; `neon` stays hot pink and glows). Island overrides (grass, leaves, sand, water) never touch them. The agent self-check requires signature surface of at least ~8 % of the built surface and allows at most ~35 % (`apps/agent-runner/src/asset/check.ts`).

- `accent` / `secondary`: the engine replaces the color with the user's Primary / Secondary.
- Vertex colors: meshes may carry `COLOR_0` as a grayscale ambient-occlusion multiplier (1 = no darkening). GLTFLoader turns on `vertexColors` automatically; keep it on when you swap materials (`material.vertexColors = mesh.geometry.hasAttribute('color')`).
- Glass is opaque (no transmission) and relies on an environment map for its sheen. Use a `PMREMGenerator` + `RoomEnvironment` (or the engine's sky) as `scene.environment`.

## Place recipes
`packages/world/scenes/<id>.json`:
```json
{
  "id": "spotter",
  "pad": { "w": 150, "d": 110, "ground": "grass" },
  "items": [{ "asset": "kart-track", "pos": [0, 0, 0], "rotY": 0, "scale": 1 }],
  "pins": [{ "slot": "pit-garage", "pos": [x, y, z] }],
  "camera": {
    "flyIn": { "pos": [x, y, z], "target": [x, y, z] },
    "orbit": { "radius": 120, "height": 70, "degPerSec": 2 }
  }
}
```
- All positions are in the recipe's local frame (same axes as assets; origin = pad center on the ground). The engine applies the place's anchor + heading.
- `pad.ground` is a material name. The pad is a flat rounded rectangle the engine (or `kit/compose.ts`) draws under the items; it blends into the terrain at its edges.
- `pins[].pos` is the anchor point for a glass hotspot card (the card floats above it).
- Repeated items (karts, tire walls, trees) should be merged per material or instanced when loaded. The scene budget (≤ 40 draw calls) is counted after merging by material. `packages/world/kit/compose.ts` exports `composeScene(recipe, loadAsset)` that does this; the engine may use it or do the same itself.

## Rendering notes for the engine
- `kit/palette.ts` exports `applyPalette(root, palette, { primary, secondary })` and `setPalette()`; it swaps every mesh material for one shared `MeshStandardMaterial` per name (fewer programs, instant palette switch).
- The viewer's look (match it for the P1 screenshots): `NeutralToneMapping`, exposure ≈ 0.82 (Day), `HemisphereLight` (sky #f2f6fb, ground #d9d4c8, 1.0) + one `DirectionalLight` (2.6) from behind-left of the default camera (direction ≈ (−0.65, 1, −0.25)) with soft PCF shadows, `RoomEnvironment` at intensity 0.5. Night: hemisphere #6a7fa8 at 1.9, moon 0.8, exposure 1.25.
- Ground decals inside assets sit 0.08–0.32 m above y = 0 (see STYLE.md §5). Keep the camera near plane at ≥ 0.4 % of the camera distance (or use a logarithmic depth buffer) or flat layers will fight.

## Budgets
- Landmark ≤ 60k triangles. Whole Spotter scene ≤ 150k triangles and ≤ 40 draw calls after merge. No texture over 512 px (v1 uses none).

## Change log
- 2026-11-27: first version (P1-assets).
- 2026-11-28: signature materials (`sig-red`, `sig-black`, `sig-green`, `sig-gold`, `sig-blue`, `sig-orange`, `sig-pink`, `sig-purple`, `neon`) in all four palettes; `neon` emissive at Dusk/Night. Custom models are built at a canonical size (pad 40-60 m, at most 64 m a side); the web world scales them to the level footprint from their bounds.
- 2026-11-27: added `tile`, `water`, `drawCalls`, `drape`; previews are .jpg; rendering notes.
