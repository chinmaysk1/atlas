// Shared terrain bake settings. The web engine reads the same numbers from the baked index.json.
//
// Atlas's island is shaped from a real island's elevation (chosen from renders in
// docs/private/p1-island/candidates/, see docs/P1-WORLD-NOTES.md), shrunk to map scale. The real
// island's name and place names are never shown anywhere in the app.

/** Source elevation box (real lat/lon). */
export const SOURCE = { south: 21.2, north: 21.76, west: -158.32, east: -157.6 };

/** World meters per real meter, horizontally and vertically (vertical is exaggerated vs horizontal). */
export const SCALE = 1 / 3;
export const VSCALE = 1 / 2;

/** Local frame origin. x = east, z = south (−Z = north), world meters. */
export const ORIGIN = { lat: 21.475, lon: -157.965 };

// WGS84 meters per degree at the origin latitude, in world meters.
const A = 6378137;
const E2 = 0.00669437999014;
const phi = (ORIGIN.lat * Math.PI) / 180;
const w = 1 - E2 * Math.sin(phi) ** 2;
export const M_PER_DEG_LAT = (Math.PI / 180) * ((A * (1 - E2)) / w ** 1.5) * SCALE;
export const M_PER_DEG_LON = (Math.PI / 180) * ((A * Math.cos(phi)) / Math.sqrt(w)) * SCALE;

export const toXZ = (lat, lon) => [(lon - ORIGIN.lon) * M_PER_DEG_LON, (ORIGIN.lat - lat) * M_PER_DEG_LAT];
export const toLatLon = (x, z) => [ORIGIN.lat - z / M_PER_DEG_LAT, ORIGIN.lon + x / M_PER_DEG_LON];

/** Quadtree: a square of ROOT world meters centered on the origin. Every node is a 128-cell grid. */
export const ROOT = 32768;
export const CELLS = 128;
export const BASE_LEVELS = 4; // levels 0..4 everywhere (L4 = 16 m)
export const MAX_LEVEL = 5; // level 5 (8 m, from z13 ≈ 6 m world) only over land and the shallows

/** Height encoding: uint16 decimeters, world meters = v / 10 + OFFSET. Depths are clamped at FLOOR. */
export const H_OFFSET = -1000;
export const FLOOR = -600;

/** Placement grid (land.bin): world-meter heights over the island at this spacing. */
export const LAND_CELL = 24;
