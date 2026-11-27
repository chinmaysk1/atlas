// Terrain bake: terrarium tiles + OSM water -> quadtree height chunks, a water distance texture and
// tree candidates, written to apps/web/public/world/terrain/. Run fetch.mjs first.
//
// Outputs
//   index.json          frame, quadtree layout, site pads, geo labels
//   t/L-i-j.bin         gzip(Int16 row deltas) of a (CELLS+3)^2 grid of uint16 decimeter heights
//                       (one-sample border so normals match across chunks)
//   water.png           2048^2 RGB. R = 128 + signedDist/4 (m, + = water), G = water dist/10,
//                       B = land dist/10, A = 255
//   trees.bin           gzip of N records: int16 x, int16 z, uint16 h(dm), uint8 size, uint8 kind
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import pngjs from 'pngjs';
import {
  BASE_LEVELS,
  BBOX,
  CELLS,
  GEO,
  H_OFFSET,
  M_PER_DEG_LAT,
  M_PER_DEG_LON,
  MAX_LEVEL,
  ORIGIN,
  ROOT,
  SITES,
  toLatLon,
  toXZ,
} from './config.mjs';
import { CACHE, lat2ty, lon2tx, patchRects } from './fetch.mjs';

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

// ---------- elevation mosaics ----------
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
  // bilinear at lat/lon
  return (lat, lon) => {
    const fx = lon2tx(lon, z) * 256 - 0.5, fy = lat2ty(lat, z) * 256 - 0.5;
    const ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
    const a = px(ix, iy), b = px(ix + 1, iy), c = px(ix, iy + 1), d = px(ix + 1, iy + 1);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
}
const e13 = mosaic(13);
const e15 = mosaic(15);
const patches = patchRects();
const inPatch = (x, z, m = 0) => patches.some((p) => x >= p.x0 - m && x <= p.x1 + m && z >= p.z0 - m && z <= p.z1 + m);

// ---------- water mask (4 m) ----------
const MR = 8192, MS = ROOT / MR; // mask res, meters per px
const mask = new Uint8Array(MR * MR); // 0 land, 1 sea, 2 coast wall, 3 lake
const toM = (lat, lon) => {
  const [x, z] = toXZ(lat, lon);
  return [(x + H) / MS, (z + H) / MS];
};
const osm = JSON.parse(readFileSync(join(CACHE, 'osm-water.json'), 'utf8'));
function line(x0, y0, x1, y1, v) {
  // 4-connected so a flood fill cannot leak diagonally
  let x = Math.floor(x0), y = Math.floor(y0);
  const xe = Math.floor(x1), ye = Math.floor(y1);
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x1 > x0 ? 1 : -1, sy = y1 > y0 ? 1 : -1;
  let tMaxX = dx === 0 ? Infinity : ((sx > 0 ? x + 1 - x0 : x0 - x) / dx);
  let tMaxY = dy === 0 ? Infinity : ((sy > 0 ? y + 1 - y0 : y0 - y) / dy);
  const tdx = dx === 0 ? Infinity : 1 / dx, tdy = dy === 0 ? Infinity : 1 / dy;
  for (let n = 0; n < 100000; n++) {
    if (x >= 0 && y >= 0 && x < MR && y < MR) mask[y * MR + x] = v;
    if (x === xe && y === ye) break;
    if (tMaxX < tMaxY) { tMaxX += tdx; x += sx; } else { tMaxY += tdy; y += sy; }
  }
}
let coastSegs = 0;
for (const el of osm.elements) {
  if (el.type !== 'way' || el.tags?.natural !== 'coastline') continue;
  const g = el.geometry.map((p) => toM(p.lat, p.lon));
  for (let i = 1; i < g.length; i++) { line(g[i - 1][0], g[i - 1][1], g[i][0], g[i][1], 2); coastSegs++; }
}
log(`coastline: ${coastSegs} segments`);
{ // flood fill the ocean from the far west
  const [sx, sy] = toM(35.3, -120.95).map(Math.floor);
  const seed = [Math.max(0, sx), sy];
  const stack = new Int32Array(MR * MR);
  let sp = 0;
  stack[sp++] = seed[1] * MR + seed[0];
  mask[stack[0]] = 1;
  while (sp) {
    const k = stack[--sp], x = k % MR, y = (k - x) / MR;
    if (x > 0 && mask[k - 1] === 0) { mask[k - 1] = 1; stack[sp++] = k - 1; }
    if (x < MR - 1 && mask[k + 1] === 0) { mask[k + 1] = 1; stack[sp++] = k + 1; }
    if (y > 0 && mask[k - MR] === 0) { mask[k - MR] = 1; stack[sp++] = k - MR; }
    if (y < MR - 1 && mask[k + MR] === 0) { mask[k + MR] = 1; stack[sp++] = k + MR; }
  }
  let sea = 0;
  for (let k = 0; k < MR * MR; k++) { if (mask[k] === 2) mask[k] = 0; if (mask[k] === 1) sea++; }
  log(`sea: ${((sea / (MR * MR)) * 100).toFixed(1)}% of the square`);
}
{ // lakes and reservoirs (skip ponds under 2 ha and treatment basins)
  const rings = [];
  const area = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(a / 2) * MS * MS; };
  for (const el of osm.elements) {
    const t = el.tags || {};
    if (t.natural === 'coastline') continue;
    if (['wastewater', 'basin'].includes(t.water)) continue;
    const segs = el.type === 'way' ? [el.geometry] : (el.members || []).filter((m) => m.geometry).map((m) => m.geometry);
    const rs = segs.map((g) => g.map((p) => toM(p.lat, p.lon)));
    const outerArea = el.type === 'way' ? area(rs[0]) : rs.reduce((a, r) => a + area(r), 0);
    if (outerArea < 60000) continue;
    rings.push(rs);
  }
  let filled = 0;
  for (const rs of rings) { // even-odd scanline over all member segments
    let y0 = Infinity, y1 = -Infinity;
    for (const r of rs) for (const p of r) { y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(MR - 1, Math.ceil(y1)); y++) {
      const cy = y + 0.5, xs = [];
      for (const r of rs) for (let i = 1; i < r.length; i++) {
        const [ax, ay] = r[i - 1], [bx, by] = r[i];
        if ((ay <= cy) !== (by <= cy)) xs.push(ax + ((cy - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2)
        for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x <= Math.min(MR - 1, Math.floor(xs[i + 1] - 0.5)); x++)
          if (mask[y * MR + x] === 0) { mask[y * MR + x] = 3; filled++; }
    }
  }
  log(`lakes: ${rings.length} polygons, ${((filled * MS * MS) / 1e6).toFixed(2)} km²`);
}
/** Fraction of sea (0..1) and of any water, bilinear on the 4 m mask. */
function water(x, z) {
  const fx = (x + H) / MS - 0.5, fy = (z + H) / MS - 0.5;
  const ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
  let sea = 0, any = 0;
  for (const [dx, dy, w] of [[0, 0, (1 - u) * (1 - v)], [1, 0, u * (1 - v)], [0, 1, (1 - u) * v], [1, 1, u * v]]) {
    const cx = Math.min(MR - 1, Math.max(0, ix + dx)), cy = Math.min(MR - 1, Math.max(0, iy + dy));
    const m = mask[cy * MR + cx];
    if (m === 1) sea += w;
    if (m) any += w;
  }
  return [sea, any];
}

// ---------- signed distance texture ----------
function edt1(f, n, d, v, zz) { // Felzenszwalb 1D squared EDT
  let k = 0; v[0] = 0; zz[0] = -Infinity; zz[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= zz[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; zz[k] = s; zz[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (zz[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
}
function edt(bin, n) { // distance (px) from each pixel to the nearest pixel where bin = 1
  const g = new Float32Array(n * n), f = new Float32Array(n), d = new Float32Array(n), v = new Int32Array(n), zz = new Float32Array(n + 1);
  for (let k = 0; k < n * n; k++) g[k] = bin[k] ? 0 : 1e12;
  for (let x = 0; x < n; x++) { for (let y = 0; y < n; y++) f[y] = g[y * n + x]; edt1(f, n, d, v, zz); for (let y = 0; y < n; y++) g[y * n + x] = d[y]; }
  for (let y = 0; y < n; y++) { for (let x = 0; x < n; x++) f[x] = g[y * n + x]; edt1(f, n, d, v, zz); for (let x = 0; x < n; x++) g[y * n + x] = Math.sqrt(d[x]); }
  return g;
}
function waterTexture() {
  const N = 4096, S = MR / N, wet = new Uint8Array(N * N), dry = new Uint8Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let c = 0;
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) c += mask[(y * S + j) * MR + x * S + i] ? 1 : 0;
    const w = c / (S * S) >= 0.5 ? 1 : 0;
    wet[y * N + x] = w; dry[y * N + x] = 1 - w;
  }
  const toDry = edt(dry, N), toWet = edt(wet, N), px = ROOT / N;
  const O = 2048, png = new PNG({ width: O, height: O });
  for (let y = 0; y < O; y++) for (let x = 0; x < O; x++) {
    let sd = 0, dw = 0, dl = 0;
    for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const k = (y * 2 + j) * N + x * 2 + i;
      const s = wet[k] ? (toDry[k] - 0.5) * px : -(toWet[k] - 0.5) * px;
      sd += s / 4; dw += (wet[k] ? toDry[k] * px : 0) / 4; dl += (wet[k] ? 0 : toWet[k] * px) / 4;
    }
    const o = (y * O + x) * 4;
    png.data[o] = Math.max(0, Math.min(255, Math.round(128 + sd / 4)));
    png.data[o + 1] = Math.min(255, Math.round(dw / 10));
    png.data[o + 2] = Math.min(255, Math.round(dl / 10));
    png.data[o + 3] = 255;
  }
  return PNG.sync.write(png, { colorType: 6 });
}

// ---------- heights ----------
const padH = new Map();
for (const s of SITES) {
  if (!s.pad) continue;
  const [x, z] = toXZ(s.lat, s.lon);
  let sum = 0, n = 0;
  for (let a = 0; a < 24; a++) for (const rr of [0, 0.4, 0.8]) {
    const px = x + Math.cos(a / 3.82) * s.pad.r * rr, pz = z + Math.sin(a / 3.82) * s.pad.r * rr;
    const v = e15(...toLatLon(px, pz));
    const h = Number.isFinite(v) ? v : e13(...toLatLon(px, pz));
    sum += h; n++;
  }
  padH.set(s.id, { x, z, h: Math.max(3, sum / n), ...s.pad });
}
function rawHeight(x, z, level) {
  const [lat, lon] = toLatLon(x, z);
  if (level >= 5) { const v = e15(lat, lon); if (Number.isFinite(v)) return v; }
  const cell = ROOT / 2 ** level / CELLS, base = 15.6;
  if (cell <= base * 1.5) return e13(lat, lon);
  const n = Math.min(8, Math.ceil(cell / base)); // box filter for coarse levels
  let s = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const [la, lo] = toLatLon(x + ((i + 0.5) / n - 0.5) * cell, z + ((j + 0.5) / n - 0.5) * cell);
    s += e13(la, lo);
  }
  return s / (n * n);
}
function height(x, z, level) {
  let h = rawHeight(x, z, level);
  if (!Number.isFinite(h)) h = -2;
  const [sea, any] = water(x, z);
  if (sea > 0.5) h = Math.min(h, -2 - Math.min(18, Math.max(0, -h) * 0.15));
  else if (sea > 0) h = Math.max(h, 0.6) * (1 - smooth(0.2, 0.5, sea)) + -2 * smooth(0.2, 0.5, sea);
  else if (h < 0.6 && any < 0.5) h = 0.6; // land below sea level in the DEM (marsh, levees)
  for (const p of padH.values()) {
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.r + p.blend) h += (p.h - h) * (1 - smooth(p.r, p.r + p.blend, d)) * (p.strength ?? 1);
  }
  return h;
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
let bytes = 0;
for (let L = 0; L <= MAX_LEVEL; L++) {
  const n = 2 ** L, s = ROOT / n;
  let count = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (L > BASE_LEVELS) {
      const x0 = -H + i * s, z0 = -H + j * s;
      if (!patches.some((p) => x0 < p.x1 && x0 + s > p.x0 && z0 < p.z1 && z0 + s > p.z0)) continue;
    }
    const { buf, min, max } = bakeNode(L, i, j);
    writeFileSync(join(OUT, 't', `${L}-${i}-${j}.bin`), buf);
    nodes[`${L}-${i}-${j}`] = [Math.round(min * 10) / 10, Math.round(max * 10) / 10];
    bytes += buf.length; count++;
  }
  log(`level ${L}: ${count} nodes, total ${(bytes / 1e6).toFixed(1)} MB`);
}

// ---------- water texture ----------
const wpng = waterTexture();
writeFileSync(join(OUT, 'water.png'), wpng);
log(`water.png ${(wpng.length / 1e6).toFixed(2)} MB`);

// ---------- tree candidates ----------
function hash(x, y) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  return (hash(ix, iy) * (1 - u) + hash(ix + 1, iy) * u) * (1 - v) + (hash(ix, iy + 1) * (1 - u) + hash(ix + 1, iy + 1) * u) * v;
}
{
  const recs = [];
  const SP = 26;
  const [bx0, bz0] = toXZ(BBOX.north, BBOX.west), [bx1, bz1] = toXZ(BBOX.south, BBOX.east);
  const hAt = (x, z) => height(x, z, inPatch(x, z) ? 6 : 4);
  for (let gz = Math.ceil(bz0 / SP); gz * SP < bz1; gz++) for (let gx = Math.ceil(bx0 / SP); gx * SP < bx1; gx++) {
    const r1 = hash(gx, gz), r2 = hash(gz + 9999, gx), r3 = hash(gx * 7 + 3, gz * 13 + 1);
    const x = (gx + r1 - 0.5) * SP, z = (gz + r2 - 0.5) * SP;
    const [, wet] = water(x, z);
    if (wet > 0) continue;
    if ([...padH.values()].some((p) => Math.hypot(x - p.x, z - p.z) < p.r + 40)) continue;
    const h = hAt(x, z);
    if (h < 4) continue;
    const d = 12, sx = (hAt(x + d, z) - hAt(x - d, z)) / (2 * d), sz = (hAt(x, z + d) - hAt(x, z - d)) / (2 * d);
    const slope = Math.hypot(sx, sz), north = Math.max(0, sz) / (slope + 1e-4); // sz > 0: ground rises toward +z, so faces north
    // drainages: ground lower than its surroundings (concave), where oaks follow creeks
    const R = 70, lap = (hAt(x + R, z) + hAt(x - R, z) + hAt(x, z + R) + hAt(x, z - R)) / 4 - h;
    const creek = smooth(1.5, 7, lap);
    const woodland = smooth(0.1, 0.32, slope) * smooth(0.25, 0.85, north);
    // clumps with open gaps between them
    const clump = vnoise(x / 180, z / 180) * 0.6 + vnoise(x / 55, z / 55) * 0.4;
    const patchy = smooth(0.5, 0.72, clump);
    let p = Math.max(woodland * 0.75, creek * 0.85) * patchy;
    if (slope > 0.85) p *= 0.3;
    if (r3 > p) continue;
    const size = Math.round(Math.min(255, (5 + hash(gx + 1, gz + 2) * 4.5) * 20)); // size in m*20
    recs.push([Math.round(x), Math.round(z), Math.round((h - H_OFFSET) * 10), size, Math.floor(hash(gz, gx + 5) * 3)]);
  }
  const buf = Buffer.alloc(recs.length * 8);
  recs.forEach(([x, z, h, s, k], n) => { buf.writeInt16LE(x, n * 8); buf.writeInt16LE(z, n * 8 + 2); buf.writeUInt16LE(h, n * 8 + 4); buf.writeUInt8(s, n * 8 + 6); buf.writeUInt8(k, n * 8 + 7); });
  const gz = gzipSync(buf, { level: 9 });
  writeFileSync(join(OUT, 'trees.bin'), gz);
  log(`trees: ${recs.length} candidates, ${(gz.length / 1e3).toFixed(0)} KB`);
  nodes.__trees = recs.length;
}

const treeCount = nodes.__trees;
delete nodes.__trees;
const index = {
  version: 1,
  source: 'AWS Terrain Tiles (terrarium) z13 + z15 patches; water from OpenStreetMap (ODbL)',
  bbox: BBOX,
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
  nodes,
  water: { file: 'water.png', size: 2048, encoding: 'R=128+sd/4 (m, +water), G=waterDist/10, B=landDist/10' },
  trees: { file: 'trees.bin', count: treeCount, record: 'int16 x, int16 z, uint16 h dm, uint8 size*20, uint8 kind' },
  sites: SITES.map((s) => {
    const [x, z] = toXZ(s.lat, s.lon), p = padH.get(s.id);
    return { id: s.id, lat: s.lat, lon: s.lon, x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, padH: p ? Math.round(p.h * 100) / 100 : null, padR: p ? p.r : null };
  }),
  geo: GEO.map((g) => { const [x, z] = toXZ(g.lat, g.lon); return { ...g, x: Math.round(x), z: Math.round(z) }; }),
};
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index));
log(`done: ${Object.keys(nodes).length} nodes`);
