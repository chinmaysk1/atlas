// Quick top-down hillshade renders of candidate islands (AWS Terrain Tiles, terrarium, incl. ocean
// depth), used once to pick the island Atlas's terrain comes from. Output goes to the gitignored
// docs/private/p1-island/candidates/. Real place names are never drawn.
//   node packages/world/terrain/candidates.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pngjs from 'pngjs';

const { PNG } = pngjs;
const here = dirname(fileURLToPath(import.meta.url));
const CACHE = join(here, '.cache', 'terrarium');
const OUT = join(here, '../../../docs/private/p1-island/candidates');
mkdirSync(OUT, { recursive: true });

const ISLANDS = [
  { id: 'oahu', z: 11, s: 21.2, n: 21.76, w: -158.32, e: -157.6 },
  { id: 'mallorca', z: 10, s: 39.22, n: 40.0, w: 2.28, e: 3.52 },
  { id: 'kauai', z: 11, s: 21.84, n: 22.27, w: -159.84, e: -159.26 },
];

const lon2tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const lat2ty = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

async function tile(z, x, y) {
  const f = join(CACHE, String(z), String(x), `${y}.png`);
  if (!existsSync(f)) {
    const r = await fetch(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`);
    if (!r.ok) throw new Error(`${r.status} ${z}/${x}/${y}`);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  const png = PNG.sync.read(readFileSync(f));
  const d = new Float32Array(256 * 256);
  for (let i = 0; i < d.length; i++) d[i] = png.data[i * 4] * 256 + png.data[i * 4 + 1] + png.data[i * 4 + 2] / 256 - 32768;
  return d;
}

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => c1.map((v, i) => lerp(v, c2[i], Math.max(0, Math.min(1, t))));

for (const isl of ISLANDS) {
  const { z } = isl;
  const px0 = Math.floor(lon2tx(isl.w, z) * 256), px1 = Math.ceil(lon2tx(isl.e, z) * 256);
  const py0 = Math.floor(lat2ty(isl.n, z) * 256), py1 = Math.ceil(lat2ty(isl.s, z) * 256);
  const W = px1 - px0, H = py1 - py0;
  const hm = new Float32Array(W * H);
  const tiles = new Map();
  for (let ty = Math.floor(py0 / 256); ty <= Math.floor((py1 - 1) / 256); ty++)
    for (let tx = Math.floor(px0 / 256); tx <= Math.floor((px1 - 1) / 256); tx++) tiles.set(`${tx}/${ty}`, await tile(z, tx, ty));
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const gx = px0 + x, gy = py0 + y, t = tiles.get(`${Math.floor(gx / 256)}/${Math.floor(gy / 256)}`);
      hm[y * W + x] = t[(gy % 256) * 256 + (gx % 256)];
    }
  // meters per pixel at the island's latitude
  const lat = (isl.s + isl.n) / 2;
  const mpp = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
  let max = 0, land = 0;
  for (const v of hm) {
    max = Math.max(max, v);
    if (v > 0) land++;
  }
  const png = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const h = hm[y * W + x];
      const hx = hm[y * W + Math.min(W - 1, x + 1)] - hm[y * W + Math.max(0, x - 1)];
      const hy = hm[Math.min(H - 1, y + 1) * W + x] - hm[Math.max(0, y - 1) * W + x];
      const nx = -hx / (2 * mpp), ny = -hy / (2 * mpp), l = Math.hypot(nx, ny, 1);
      const shade = Math.max(0, (nx * -0.6 + ny * 0.6 + 0.75) / l / 1.05);
      let c;
      if (h <= 0) c = mix([182, 223, 248], [70, 130, 190], Math.min(1, -h / 1500));
      else {
        const t = h / max;
        c = t < 0.04 ? mix([242, 234, 214], [211, 228, 188], t / 0.04) : t < 0.5 ? mix([211, 228, 188], [150, 190, 120], (t - 0.04) / 0.46) : mix([150, 190, 120], [230, 225, 215], (t - 0.5) / 0.5);
        c = c.map((v) => v * (0.55 + 0.6 * shade));
      }
      // contours every 200 m (sea levels the growth could stop at)
      if (h > 0 && Math.floor(h / 200) !== Math.floor(hm[y * W + Math.max(0, x - 1)] / 200)) c = c.map((v) => v * 0.8);
      const o = (y * W + x) * 4;
      png.data[o] = Math.min(255, c[0]);
      png.data[o + 1] = Math.min(255, c[1]);
      png.data[o + 2] = Math.min(255, c[2]);
      png.data[o + 3] = 255;
    }
  // 10 km scale bar, bottom-left
  const bar = Math.round(10000 / mpp);
  for (let y = H - 24; y < H - 18; y++) for (let x = 20; x < 20 + bar; x++) png.data.set([30, 30, 30, 255], (y * W + x) * 4);
  writeFileSync(join(OUT, `${isl.id}.png`), PNG.sync.write(png));
  console.log(`${isl.id}: ${W}x${H}px, ${mpp.toFixed(1)} m/px, ${((W * mpp) / 1000).toFixed(0)}x${((H * mpp) / 1000).toFixed(0)} km, peak ${max.toFixed(0)} m, land ${((land * mpp * mpp) / 1e6).toFixed(0)} km²`);
}
