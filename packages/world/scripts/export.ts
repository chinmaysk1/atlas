// Build every asset with the procedural kit, write meshopt-compressed .glb files
// and assets/manifest.json. Run: pnpm --filter @atlas/world build:assets [names...]
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { meshopt, quantize, reorder } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';
import { ASSETS } from '../kit/index';
import { countTris } from '../kit/lib/builder';
import { composeScene } from '../kit/compose';
import { buildSpotterRecipe } from '../kit/spotter/scene';
import { Logger } from '@gltf-transform/core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'assets');
mkdirSync(outDir, { recursive: true });

function toDocument(group: THREE.Group): Document {
  const doc = new Document();
  doc.setLogger(new Logger(Logger.Verbosity.WARN));
  const buffer = doc.createBuffer();
  const scene = doc.createScene(group.name);
  const rootNode = doc.createNode(group.name);
  scene.addChild(rootNode);
  group.updateMatrixWorld(true);
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    const mat = m.material as THREE.MeshStandardMaterial;
    const pos = g.attributes.position!.array as Float32Array;
    const nor = g.attributes.normal!.array as Float32Array;
    const col = g.attributes.color?.array as Float32Array | undefined;
    const idx = g.index!.array;
    const prim = doc
      .createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buffer))
      .setIndices(
        doc
          .createAccessor()
          .setType('SCALAR')
          .setArray(pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx))
          .setBuffer(buffer),
      );
    if (col) {
      prim.setAttribute('COLOR_0', doc.createAccessor().setType('VEC3').setArray(new Float32Array(col)).setBuffer(buffer));
    }
    const c = mat.color; // linear (three converts hex sRGB → linear)
    const gm = doc
      .createMaterial(mat.name)
      .setBaseColorFactor([c.r, c.g, c.b, 1])
      .setRoughnessFactor(mat.roughness)
      .setMetallicFactor(mat.metalness);
    prim.setMaterial(gm);
    const mesh = doc.createMesh(m.name).addPrimitive(prim);
    rootNode.addChild(doc.createNode(m.name).setMesh(mesh));
  });
  return doc;
}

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
  await MeshoptEncoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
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
    const doc = toDocument(group);
    await doc.transform(reorder({ encoder: MeshoptEncoder }), quantize(), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
    const bin = await io.writeBinary(doc);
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
