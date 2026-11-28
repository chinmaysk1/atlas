// Downloads the public inputs for the terrain bake into packages/world/terrain/.cache (gitignored):
// AWS Terrain Tiles (terrarium PNG, land elevation + ocean depth) at z12 for the whole quadtree and
// z13 over the source island. Re-running skips files already present.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, SOURCE, toLatLon } from './config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const CACHE = join(here, '.cache');
const UA = 'atlas-terrain-bake/1.0';

export const lon2tx = (lon, z) => ((lon + 180) / 360) * 2 ** z;
export const lat2ty = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};

/** Tile x/y ranges covering a lat/lon box. */
export function tileRange(z, { south, north, west, east }) {
  return {
    tx0: Math.floor(lon2tx(west, z)),
    tx1: Math.floor(lon2tx(east, z)),
    ty0: Math.floor(lat2ty(north, z)),
    ty1: Math.floor(lat2ty(south, z)),
  };
}

export function rootBox(pad = 600) {
  const H = ROOT / 2 + pad;
  const [north, west] = toLatLon(-H, -H);
  const [south, east] = toLatLon(H, H);
  return { south, north, west, east };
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

async function tiles(z, box) {
  const want = [];
  const { tx0, tx1, ty0, ty1 } = tileRange(z, box);
  for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++) want.push(`${x}/${y}`);
  const todo = want.filter((k) => !existsSync(join(CACHE, 'terrarium', String(z), `${k}.png`)));
  console.log(`z${z}: ${want.length} tiles, ${todo.length} to download`);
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await tiles(12, rootBox());
  await tiles(13, SOURCE);
}
