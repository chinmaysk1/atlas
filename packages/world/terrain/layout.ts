// Lays out the fixture areas and places on the island with the similarity placement engine, and
// writes apps/web/src/fixtures/layout.json. Optional --preview <dir> renders top-down growth stages.
//   pnpm exec tsx packages/world/terrain/layout.ts [--preview docs/private/p1-island/preview]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { gridLand, layout, type Spot } from '../../core/src/placement/index';
import { GROW_R, ITEMS, SAME_AS } from '../../../apps/web/src/fixtures/items';
import { seaLevel, type Growth } from '../../../apps/web/src/world/sea';
// @ts-expect-error plain JS module
import { toLatLon } from './config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const TERRAIN = join(here, '../../../apps/web/public/world/terrain');
const OUT = join(here, '../../../apps/web/src/fixtures/layout.json');

/** Where the first area goes: the coastal plain under the mountains, by the bays. */
const si = process.argv.indexOf('--start');
export const START: Spot = si > 0 ? { x: +process.argv[si + 1]!.split(',')[0]!, z: +process.argv[si + 1]!.split(',')[1]! } : { x: 2500, z: 3800 };

const index = JSON.parse(readFileSync(join(TERRAIN, 'index.json'), 'utf8'));
const L = index.land;
const raw = gunzipSync(readFileSync(join(TERRAIN, 'land.bin')));
const dm = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2);
const heights = Float32Array.from(dm, (v) => v / 10);
const land = gridLand({ ...L, heights });

const spots = layout(ITEMS, land, { start: START, areaGap: 2600, minHeight: 4 });
for (const [id, same] of Object.entries(SAME_AS)) if (spots[same]) spots[id] = spots[same]!;
const out: Record<string, { x: number; z: number; lat: number; lon: number }> = {};
for (const [id, s] of Object.entries(spots)) {
  const [lat, lon] = toLatLon(s.x, s.z) as [number, number];
  out[id] = { x: Math.round(s.x), z: Math.round(s.z), lat: +lat.toFixed(6), lon: +lon.toFixed(6) };
}
writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
for (const it of ITEMS) console.log(it.id.padEnd(10), out[it.id] ? `${out[it.id]!.x}, ${out[it.id]!.z}  h=${land.height(out[it.id]!.x, out[it.id]!.z).toFixed(0)}` : 'NOT PLACED');

const pi = process.argv.indexOf('--preview');
if (pi > 0) {
  const dir = process.argv[pi + 1]!;
  mkdirSync(dir, { recursive: true });
  const { PNG } = (await import('pngjs')).default;
  const areas = ITEMS.filter((i) => i.kind === 'area');
  const top = index.peak + 15;
  const S = 1;
  for (let n = 1; n <= areas.length; n++) {
    const list: Growth[] = areas.slice(0, n).map((a) => ({ x: out[a.id]!.x, z: out[a.id]!.z, r: GROW_R, p: 1 }));
    const W = Math.floor(L.nx / S), H = Math.floor(L.nz / S);
    const png = new PNG({ width: W, height: H });
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const wx = L.x0 + x * S * L.cell, wz = L.z0 + y * S * L.cell;
        const h = land.height(wx, wz), sea = seaLevel(wx, wz, list, top), rel = h - sea;
        let c: number[];
        if (rel <= 0) {
          const t = Math.min(1, -rel / 60);
          c = [182 - t * 60, 226 - t * 50, 246 - t * 20];
        } else {
          const hx = land.height(wx + L.cell, wz) - h, hz = land.height(wx, wz + L.cell) - h;
          const sh = Math.max(0.5, Math.min(1.3, 1 - hx * 0.03 + hz * 0.03));
          c = rel < 2 ? [242, 234, 214] : [211 * sh - rel * 0.05, 228 * sh - rel * 0.03, 188 * sh - rel * 0.06];
        }
        for (const a of areas.slice(0, n)) if (Math.hypot(wx - out[a.id]!.x, wz - out[a.id]!.z) < 60) c = [220, 40, 40];
        png.data.set([...c.map((v) => Math.max(0, Math.min(255, v))), 255], (y * W + x) * 4);
      }
    writeFileSync(join(dir, `stage-${n}.png`), PNG.sync.write(png));
  }
  console.log('preview written');
}
