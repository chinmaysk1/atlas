// Build every asset with the procedural kit, write meshopt-compressed .glb files
// and assets/manifest.json. Run: pnpm --filter @atlas/world build:assets [names...]
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { ASSETS } from '../kit/index';
import { countTris } from '../kit/lib/builder';
import { composeScene } from '../kit/compose';
import { buildSpotterRecipe } from '../kit/spotter/scene';
import { toGlb } from '../kit/glb';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'assets');
mkdirSync(outDir, { recursive: true });

type ManifestEntry = {
  glb: string;
  kind: string;
  footprint: [number, number];
  height: number;
  tris: number;
  drawCalls: number;
  preview: string | null;
  drape: boolean;
};

async function main() {
  const only = process.argv.slice(2);
  const manifestPath = join(outDir, 'manifest.json');
  const manifest: Record<string, ManifestEntry> = existsSync(manifestPath)
    ? JSON.parse(readFileSync(manifestPath, 'utf8'))
    : {};
  for (const [name, def] of Object.entries(ASSETS)) {
    if (only.length && !only.includes(name)) continue;
    const t0 = Date.now();
    const group = def.build();
    const { tris, calls } = countTris(group);
    const bb = new THREE.Box3().setFromObject(group);
    const bin = await toGlb(group);
    writeFileSync(join(outDir, `${name}.glb`), bin);
    const ALIAS: Record<string, string> = { 'kart-track': 'spotter', 'pit-garage': 'spotter-garage', 'sim-rig': 'spotter-garage' };
    const prevPath = `previews/${ALIAS[name] ?? name}.jpg`;
    manifest[name] = {
      glb: `assets/${name}.glb`,
      kind: def.kind,
      footprint: [+(bb.max.x - bb.min.x).toFixed(1), +(bb.max.z - bb.min.z).toFixed(1)],
      height: +bb.max.y.toFixed(1),
      tris,
      drawCalls: calls,
      preview: existsSync(join(root, prevPath)) ? prevPath : null,
      drape: !!def.drape,
    };
    console.log(
      `${name.padEnd(16)} ${String(tris).padStart(7)} tris  ${String(calls).padStart(3)} calls  ${(bin.byteLength / 1024).toFixed(0).padStart(5)} KB  ${Date.now() - t0} ms`,
    );
  }
  // place recipes + merged budget check
  mkdirSync(join(root, 'scenes'), { recursive: true });
  const recipe = buildSpotterRecipe();
  writeFileSync(join(root, 'scenes', 'spotter.json'), JSON.stringify(recipe, null, 2) + '\n');
  const built = new Map<string, THREE.Group>();
  const { stats } = await composeScene(recipe, async (n) => {
    if (!built.has(n)) built.set(n, ASSETS[n]!.build());
    return built.get(n)!;
  });
  console.log(`scene spotter: ${stats.tris} tris, ${stats.drawCalls} draw calls (merged), ${recipe.items.length} items`);
  if (stats.tris > 150000 || stats.drawCalls > 40) console.warn('  OVER BUDGET (150k tris / 40 calls)');
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(manifestPath, JSON.stringify(sorted, null, 2) + '\n');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
