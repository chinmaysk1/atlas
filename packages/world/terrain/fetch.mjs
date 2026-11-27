// Downloads the public inputs for the terrain bake into packages/world/terrain/.cache (gitignored):
// AWS Terrain Tiles (terrarium PNG) at z13 for the whole quadtree and z15 around detail patches,
// plus OSM coastline and water from Overpass. Re-running skips files already present.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, SITES, toLatLon, toXZ } from './config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const CACHE = join(here, '.cache');
const UA = 'atlas-terrain-bake/1.0';

export const lon2tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
export const lat2ty = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

/** Tile x/y ranges covering a local-frame rectangle. */
export function tileRange(z, x0, z0, x1, z1) {
  const [n, w] = toLatLon(x0, z0);
  const [s, e] = toLatLon(x1, z1);
  return {
    tx0: Math.floor(lon2tx(w, z)),
    tx1: Math.floor(lon2tx(e, z)),
    ty0: Math.floor(lat2ty(n, z)),
    ty1: Math.floor(lat2ty(s, z)),
  };
}

export function patchRects() {
  return SITES.filter((s) => s.patch > 0).map((s) => {
    const [x, z] = toXZ(s.lat, s.lon);
    return { id: s.id, x0: x - s.patch, z0: z - s.patch, x1: x + s.patch, z1: z + s.patch };
  });
}

async function get(url, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
  }
}

async function tiles(z, rects) {
  const want = new Set();
  for (const r of rects) {
    const { tx0, tx1, ty0, ty1 } = tileRange(z, r.x0, r.z0, r.x1, r.z1);
    for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++) want.add(`${x}/${y}`);
  }
  const todo = [...want].filter((k) => !existsSync(join(CACHE, 'terrarium', String(z), `${k}.png`)));
  console.log(`z${z}: ${want.size} tiles, ${todo.length} to download`);
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const k = todo[i++];
      const out = join(CACHE, 'terrarium', String(z), `${k}.png`);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, await get(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${k}.png`));
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
}

async function overpass() {
  const out = join(CACHE, 'osm-water.json');
  if (existsSync(out)) return console.log('osm: cached');
  const pad = 2500; // fetch beyond the quadtree so coastlines cross its edges
  const [n, w] = toLatLon(-ROOT / 2 - pad, -ROOT / 2 - pad);
  const [s, e] = toLatLon(ROOT / 2 + pad, ROOT / 2 + pad);
  const bb = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  const q = `[out:json][timeout:180];
(
  way["natural"="coastline"](${bb});
  way["natural"="water"](${bb});
  relation["natural"="water"](${bb});
  way["waterway"="riverbank"](${bb});
);
out geom;`;
  console.log('osm: querying Overpass');
  const body = new URLSearchParams({ data: q });
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']) {
    try {
      const r = await fetch(host, { method: 'POST', body, headers: { 'User-Agent': UA } });
      if (!r.ok) throw new Error(`${r.status}`);
      const txt = await r.text();
      JSON.parse(txt);
      mkdirSync(CACHE, { recursive: true });
      writeFileSync(out, txt);
      return console.log(`osm: saved ${(txt.length / 1e6).toFixed(1)} MB`);
    } catch (err) {
      console.warn(`osm: ${host} failed (${err.message})`);
    }
  }
  throw new Error('Overpass failed');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const H = ROOT / 2;
  await tiles(13, [{ x0: -H, z0: -H, x1: H, z1: H }]);
  await tiles(15, patchRects());
  await overpass();
}
