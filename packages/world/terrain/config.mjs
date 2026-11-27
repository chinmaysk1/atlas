// Shared terrain bake settings. The web engine reads the same numbers from the baked index.json.

/** The agreed map bbox (PLAN §1). */
export const BBOX = { south: 35.22, north: 35.42, west: -120.9, east: -120.6 };

/** Local frame origin = bbox center. x = east, z = south (−Z = north), meters. */
export const ORIGIN = { lat: (BBOX.south + BBOX.north) / 2, lon: (BBOX.west + BBOX.east) / 2 };

// WGS84 meters per degree at the origin latitude.
const A = 6378137;
const E2 = 0.00669437999014;
const phi = (ORIGIN.lat * Math.PI) / 180;
const w = 1 - E2 * Math.sin(phi) ** 2;
export const M_PER_DEG_LAT = (Math.PI / 180) * ((A * (1 - E2)) / w ** 1.5);
export const M_PER_DEG_LON = (Math.PI / 180) * ((A * Math.cos(phi)) / Math.sqrt(w));

export const toXZ = (lat, lon) => [(lon - ORIGIN.lon) * M_PER_DEG_LON, (ORIGIN.lat - lat) * M_PER_DEG_LAT];
export const toLatLon = (x, z) => [ORIGIN.lat - z / M_PER_DEG_LAT, ORIGIN.lon + x / M_PER_DEG_LON];

/** Quadtree: a square of ROOT meters centered on the origin. Every node is a 128-cell grid. */
export const ROOT = 32768;
export const CELLS = 128;
export const BASE_LEVELS = 4; // levels 0..4 everywhere (L4 = 16 m, about z13)
export const MAX_LEVEL = 6; // levels 5..6 only inside detail patches (L6 = 4 m, about z15)

/** Height encoding: uint16 decimeters, meters = v / 10 + OFFSET. */
export const H_OFFSET = -100;

/**
 * Revealed places. `pad` flattens the terrain under a landmark (radius r, blend width). `patch` is
 * the half-size of the z15 detail square around the anchor.
 */
export const SITES = [
  { id: 'projects', lat: 35.3592, lon: -120.821, pad: { r: 190, blend: 140 }, patch: 1300 },
  { id: 'spotter', lat: 35.3592, lon: -120.8144, pad: { r: 120, blend: 110 }, patch: 0 },
  { id: 'academics', lat: 35.2995, lon: -120.6642, pad: { r: 230, blend: 170, strength: 0.85 }, patch: 1500 },
  { id: 'stadium', lat: 35.2984, lon: -120.665, pad: { r: 95, blend: 70 }, patch: 0 },
  { id: 'p-letter', lat: 35.3085, lon: -120.653, pad: null, patch: 500 },
  { id: 'personal', lat: 35.2797, lon: -120.6627, pad: { r: 80, blend: 80 }, patch: 1100 },
];

/** Faint real-geography labels (drawn by the engine). */
export const GEO = [
  { text: 'Morro Rock', lat: 35.3695, lon: -120.8684 },
  { text: 'Morro Bay', lat: 35.35, lon: -120.849, water: true },
  { text: 'Los Osos', lat: 35.3108, lon: -120.8325 },
  { text: 'Bishop Peak', lat: 35.3025, lon: -120.6965 },
  { text: 'Pacific Ocean', lat: 35.335, lon: -120.905, water: true },
];
