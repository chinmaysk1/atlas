// Compose a place recipe (scenes/<id>.json) into one group with one mesh per
// material: repeated items (karts, tires, trees) collapse into a few draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface SceneItem {
  asset: string;
  pos: [number, number, number];
  rotY?: number;
  scale?: number;
}
export interface SceneRecipe {
  id: string;
  pad: { w: number; d: number; ground: string; radius?: number };
  items: SceneItem[];
  pins: { slot: string; pos: [number, number, number] }[];
  camera: {
    flyIn: { pos: [number, number, number]; target: [number, number, number] };
    orbit: { radius: number; height: number; degPerSec: number };
  };
}

/** Copy an attribute to plain Float32 (handles quantized/normalized glTF data). */
function toFloat(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) {
  const n = attr.count,
    s = attr.itemSize;
  const out = new Float32Array(n * s);
  for (let i = 0; i < n; i++) {
    out[i * s] = attr.getX(i);
    if (s > 1) out[i * s + 1] = attr.getY(i);
    if (s > 2) out[i * s + 2] = attr.getZ(i);
    if (s > 3) out[i * s + 3] = attr.getW(i);
  }
  return new THREE.BufferAttribute(out, s);
}

function padGeometry(w: number, d: number, r: number) {
  const s = new THREE.Shape();
  const hw = w / 2,
    hd = d / 2;
  s.moveTo(-hw + r, -hd);
  s.lineTo(hw - r, -hd);
  s.quadraticCurveTo(hw, -hd, hw, -hd + r);
  s.lineTo(hw, hd - r);
  s.quadraticCurveTo(hw, hd, hw - r, hd);
  s.lineTo(-hw + r, hd);
  s.quadraticCurveTo(-hw, hd, -hw, hd - r);
  s.lineTo(-hw, -hd + r);
  s.quadraticCurveTo(-hw, -hd, -hw + r, -hd);
  const g = new THREE.ShapeGeometry(s, 10);
  g.rotateX(-Math.PI / 2);
  const n = g.attributes.position!.count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  return g;
}

/**
 * loadAsset(name) must resolve to the loaded glTF scene for that asset (cached by the caller is fine).
 * makeMaterial(name) lets the engine supply its palette materials (defaults to the asset's own).
 */
export async function composeScene(
  recipe: SceneRecipe,
  loadAsset: (name: string) => Promise<THREE.Object3D>,
  makeMaterial?: (name: string) => THREE.Material,
  opts: { pad?: boolean } = {},
) {
  const buckets = new Map<string, { geoms: THREE.BufferGeometry[]; mat: THREE.Material }>();
  const add = (name: string, g: THREE.BufferGeometry, mat: THREE.Material) => {
    let b = buckets.get(name);
    if (!b) buckets.set(name, (b = { geoms: [], mat: makeMaterial ? makeMaterial(name) : mat }));
    b.geoms.push(g);
  };
  const names = [...new Set(recipe.items.map((i) => i.asset))];
  const loaded = new Map<string, THREE.Object3D>();
  await Promise.all(names.map(async (n) => loaded.set(n, await loadAsset(n))));
  for (const item of recipe.items) {
    const src = loaded.get(item.asset)!;
    src.updateMatrixWorld(true);
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(...item.pos),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), item.rotY ?? 0),
      new THREE.Vector3().setScalar(item.scale ?? 1),
    );
    src.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const g = new THREE.BufferGeometry();
      const sg = mesh.geometry;
      g.setAttribute('position', toFloat(sg.attributes.position!));
      g.setAttribute('normal', toFloat(sg.attributes.normal!));
      g.setAttribute(
        'color',
        sg.attributes.color
          ? toFloat(sg.attributes.color)
          : new THREE.BufferAttribute(new Float32Array(sg.attributes.position!.count * 3).fill(1), 3),
      );
      if (g.attributes.color!.itemSize === 4) {
        const c4 = g.attributes.color!;
        const c3 = new Float32Array(c4.count * 3);
        for (let i = 0; i < c4.count; i++) {
          c3[i * 3] = c4.getX(i);
          c3[i * 3 + 1] = c4.getY(i);
          c3[i * 3 + 2] = c4.getZ(i);
        }
        g.setAttribute('color', new THREE.BufferAttribute(c3, 3));
      }
      g.setIndex(sg.index ? Array.from(sg.index.array) : [...Array(sg.attributes.position!.count).keys()]);
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(m, mesh.matrixWorld));
      const mat = mesh.material as THREE.Material;
      add(mat.name || 'white', g, mat);
    });
  }
  if (opts.pad !== false) {
    const pr = recipe.pad.radius ?? Math.min(recipe.pad.w, recipe.pad.d) * 0.12;
    const fallback = new THREE.MeshStandardMaterial({ name: recipe.pad.ground });
    add(recipe.pad.ground, padGeometry(recipe.pad.w, recipe.pad.d, pr), fallback);
  }
  const group = new THREE.Group();
  group.name = recipe.id;
  let tris = 0;
  for (const [name, b] of [...buckets].sort(([a], [c]) => a.localeCompare(c))) {
    const merged = mergeGeometries(b.geoms, false);
    if (!merged) throw new Error(`composeScene: merge failed for ${name}`);
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.name = `${recipe.id}:${name}`;
    mesh.receiveShadow = true;
    mesh.castShadow = !['grass', 'asphalt', 'sand', 'paint-white', 'turf', 'water'].includes(name);
    tris += merged.index!.count / 3;
    group.add(mesh);
  }
  return { group, stats: { tris: Math.round(tris), drawCalls: group.children.length } };
}
