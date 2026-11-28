// Terrain bake: terrarium tiles (land + ocean depth) -> quadtree height chunks, tree candidates and a
// placement grid, written to apps/web/public/world/terrain/. Run fetch.mjs first.
//
// The bake stores the whole source island. What the user sees is decided at runtime: land shows only
// where the height is above a local sea level that each area lowers around itself (the island grows).
//
// Outputs
//   index.json          frame, quadtree layout, file descriptions
//   t/L-i-j.bin         gzip(Int16 row deltas) of a (CELLS+3)^2 grid of uint16 decimeter heights
//                       (one-sample border so normals match across chunks). World meters.
//   trees.bin           gzip of N records: int16 x, int16 z, uint16 h(dm, offset), uint8 size, uint8 kind
//   land.bin            gzip(Int16 decimeters) heights on a LAND_CELL grid over the island, for placement
//                       (flat land, water) and pad heights. Same numbers on the server and in the browser.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import pngjs from 'pngjs';
import {
  BASE_LEVELS,
  CELLS,
  FLOOR,
  H_OFFSET,
  LAND_CELL,
  M_PER_DEG_LAT,
  M_PER_DEG_LON,
  MAX_LEVEL,
  ORIGIN,
  ROOT,
  SCALE,
  SOURCE,
  VSCALE,
  toLatLon,
  toXZ,
} from './config.mjs';
import { CACHE, lat2ty, lon2tx } from './fetch.mjs';

const { PNG } = pngjs;
const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, '../../../apps/web/public/world/terrain');
const H = ROOT / 2;
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

// ---------- elevation mosaics (real meters) ----------
function mosaic(z) {
  const cache = new Map();
  const tile = (tx, ty) => {
    const k = `${tx}/${ty}`;
    if (cache.has(k)) return cache.get(k);
    const f = join(CACHE, 'terrarium', String(z), `${k}.png`);
    let data = null;
    if (existsSync(f)) {
      const png = PNG.sync.read(readFileSync(f));
      data = new Float32Array(256 * 256);
      for (let i = 0; i < 256 * 256; i++) {
        const r = png.data[i * 4], g = png.data[i * 4 + 1], b = png.data[i * 4 + 2];
        data[i] = r * 256 + g + b / 256 - 32768;
      }
    }
    cache.set(k, data);
    return data;
  };
  const px = (gx, gy) => {
    const tx = Math.floor(gx / 256), ty = Math.floor(gy / 256);
    const t = tile(tx, ty);
    if (!t) return NaN;
    return t[(gy - ty * 256) * 256 + (gx - tx * 256)];
  };
  return (lat, lon) => {
    const fx = lon2tx(lon, z) * 256 - 0.5, fy = lat2ty(lat, z) * 256 - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
    const a = px(ix, iy), b = px(ix + 1, iy), c = px(ix, iy + 1), d = px(ix + 1, iy + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
}
const e12 = mosaic(12);
const e13 = mosaic(13);
const inSource = (lat, lon) => lat > SOURCE.south && lat < SOURCE.north && lon > SOURCE.west && lon < SOURCE.east;

/** Real elevation at a world point, from the finest source available. */
function real(x, z) {
  const [lat, lon] = toLatLon(x, z);
  if (inSource(lat, lon)) {
    const v = e13(lat, lon);
    if (Number.isFinite(v)) return v;
  }
  const v = e12(lat, lon);
  return Number.isFinite(v) ? v : -2000;
}

/** World height (m): scaled, very deep water clamped, and a clean shoreline (no half-wet reef specks). */
function worldOf(r) {
  let h = r * VSCALE;
  // the DEM blurs reef flats to just above zero: push the 0..0.8 m band down so coasts read crisply
  if (h > 0 && h < 0.8) h = (h - 0.8) * 2;
  return Math.max(FLOOR, h);
}

/** Box-filtered world height for a quadtree level (coarse levels average the source). */
function height(x, z, level) {
  const cell = ROOT / 2 ** level / CELLS;
  const src = (17.8 * SCALE) * 1.2; // z13 pixel in world meters, with a little slack
  if (cell <= src * 1.5) return worldOf(real(x, z));
  const n = Math.min(6, Math.ceil(cell / src));
  let s = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) s += real(x + ((i + 0.5) / n - 0.5) * cell, z + ((j + 0.5) / n - 0.5) * cell);
  return worldOf(s / (n * n));
}

// ---------- quadtree nodes ----------
const G = CELLS + 3; // samples per side incl. border
function bakeNode(L, i, j) {
  const s = ROOT / 2 ** L, x0 = -H + i * s, z0 = -H + j * s, step = s / CELLS;
  const out = new Int16Array(G * G);
  let prev = 0, min = Infinity, max = -Infinity;
  for (let r = 0; r < G; r++) {
    prev = 0;
    for (let c = 0; c < G; c++) {
      const h = height(x0 + (c - 1) * step, z0 + (r - 1) * step, L);
      const q = Math.max(0, Math.min(65535, Math.round((h - H_OFFSET) * 10)));
      if (r > 0 && r < G - 1 && c > 0 && c < G - 1) { min = Math.min(min, h); max = Math.max(max, h); }
      out[r * G + c] = (q - prev) << 16 >> 16; // wraps; decoder reverses with uint16 math
      prev = q;
    }
  }
  return { buf: gzipSync(Buffer.from(out.buffer), { level: 9 }), min, max };
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 't'), { recursive: true });
const nodes = {};
let bytes = 0, peak = 0;
for (let L = 0; L <= MAX_LEVEL; L++) {
  const n = 2 ** L;
  let count = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (L > BASE_LEVELS) {
      // deeper levels only where the parent holds land or shallows
      const p = nodes[`${L - 1}-${i >> 1}-${j >> 1}`];
      if (!p || p[1] < -15) continue;
    }
    const { buf, min, max } = bakeNode(L, i, j);
    writeFileSync(join(OUT, 't', `${L}-${i}-${j}.bin`), buf);
    nodes[`${L}-${i}-${j}`] = [Math.round(min * 10) / 10, Math.round(max * 10) / 10];
    peak = Math.max(peak, max);
    bytes += buf.length; count++;
  }
  log(`level ${L}: ${count} nodes, total ${(bytes / 1e6).toFixed(1)} MB`);
}

// ---------- placement grid ----------
const [ix0, iz0] = toXZ(SOURCE.north, SOURCE.west), [ix1, iz1] = toXZ(SOURCE.south, SOURCE.east);
const land = {
  x0: Math.floor(ix0 / LAND_CELL) * LAND_CELL,
  z0: Math.floor(iz0 / LAND_CELL) * LAND_CELL,
  cell: LAND_CELL,
};
land.nx = Math.ceil((ix1 - land.x0) / LAND_CELL) + 1;
land.nz = Math.ceil((iz1 - land.z0) / LAND_CELL) + 1;
{
  const g = new Int16Array(land.nx * land.nz);
  for (let r = 0; r < land.nz; r++)
    for (let c = 0; c < land.nx; c++) g[r * land.nx + c] = Math.round(height(land.x0 + c * LAND_CELL, land.z0 + r * LAND_CELL, 4) * 10);
  const gz = gzipSync(Buffer.from(g.buffer), { level: 9 });
  writeFileSync(join(OUT, 'land.bin'), gz);
  log(`land.bin ${land.nx}x${land.nz}, ${(gz.length / 1e6).toFixed(2)} MB`);
}

// ---------- tree candidates ----------
function hash(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return (hash(ix, iy) * (1 - u) + hash(ix + 1, iy) * u) * (1 - v) + (hash(ix, iy + 1) * (1 - u) + hash(ix + 1, iy + 1) * u) * v;
}
let treeCount = 0;
{
  const recs = [];
  const SP = 30;
  const hAt = (x, z) => height(x, z, 5);
  for (let gz = Math.ceil(iz0 / SP); gz * SP < iz1; gz++) for (let gx = Math.ceil(ix0 / SP); gx * SP < ix1; gx++) {
    const r1 = hash(gx, gz), r2 = hash(gz + 9999, gx), r3 = hash(gx * 7 + 3, gz * 13 + 1);
    const x = (gx + r1 - 0.5) * SP, z = (gz + r2 - 0.5) * SP;
    const h = hAt(x, z);
    if (h < 3) continue;
    const d = 12, sx = (hAt(x + d, z) - hAt(x - d, z)) / (2 * d), sz = (hAt(x, z + d) - hAt(x, z - d)) / (2 * d);
    const slope = Math.hypot(sx, sz);
    // windward (north-east facing) slopes are the lush side; sz > 0 means the ground faces north
    const facing = Math.max(0, (sz - sx) / Math.SQRT2) / (slope + 1e-4);
    const R = 60, lap = (hAt(x + R, z) + hAt(x - R, z) + hAt(x, z + R) + hAt(x, z - R)) / 4 - h;
    const creek = smooth(1, 5, lap);
    const woodland = smooth(0.08, 0.3, slope) * (0.35 + 0.65 * smooth(0.2, 0.8, facing));
    const upland = smooth(120, 300, h) * 0.5;
    const clump = vnoise(x / 160, z / 160) * 0.6 + vnoise(x / 50, z / 50) * 0.4;
    const patchy = smooth(0.48, 0.7, clump);
    let p = Math.max(woodland * 0.75, creek * 0.8, upland) * patchy;
    if (slope > 0.9) p *= 0.3;
    if (r3 > p) continue;
    const size = Math.round(Math.min(255, (5 + hash(gx + 1, gz + 2) * 4.5) * 20)); // size in m*20
    recs.push([Math.round(x), Math.round(z), Math.round((h - H_OFFSET) * 10), size, Math.floor(hash(gz, gx + 5) * 3)]);
  }
  const buf = Buffer.alloc(recs.length * 8);
  recs.forEach(([x, z, h, s, k], n) => { buf.writeInt16LE(x, n * 8); buf.writeInt16LE(z, n * 8 + 2); buf.writeUInt16LE(h, n * 8 + 4); buf.writeUInt8(s, n * 8 + 6); buf.writeUInt8(k, n * 8 + 7); });
  const gz = gzipSync(buf, { level: 9 });
  writeFileSync(join(OUT, 'trees.bin'), gz);
  treeCount = recs.length;
  log(`trees: ${recs.length} candidates, ${(gz.length / 1e3).toFixed(0)} KB`);
}

const index = {
  version: 2,
  source: 'AWS Terrain Tiles (terrarium) z12 + z13, land elevation and ocean depth, scaled to map size',
  origin: ORIGIN,
  mPerDegLat: M_PER_DEG_LAT,
  mPerDegLon: M_PER_DEG_LON,
  root: ROOT,
  cells: CELLS,
  border: 1,
  baseLevels: BASE_LEVELS,
  maxLevel: MAX_LEVEL,
  hOffset: H_OFFSET,
  hScale: 0.1,
  peak: Math.round(peak * 10) / 10,
  nodes,
  trees: { file: 'trees.bin', count: treeCount, record: 'int16 x, int16 z, uint16 h dm (+hOffset), uint8 size*20, uint8 kind' },
  land: { file: 'land.bin', ...land, encoding: 'gzip Int16 decimeters, row-major (z rows of nx)' },
};
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index));
log(`done: ${Object.keys(nodes).length} nodes, peak ${peak.toFixed(0)} m`);
