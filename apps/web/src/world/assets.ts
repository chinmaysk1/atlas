// Landmark and scene-piece models. Loads the P1-assets glTF kit when present; until then builds
// clean placeholder massing under the same names (see packages/world/CONTRACT.md).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { materialStyle, MATERIAL_NAMES } from './palettes';
import type { Accents, PaletteId } from './types';

// ---------- materials, remapped per palette by name ----------
export class MaterialLibrary {
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private pal: PaletteId = 'day';
  private acc: Accents = { primary: '#0a84ff', secondary: '#34c759' };

  get(name: string, opts: { vertexColors?: boolean; side?: THREE.Side } = {}): THREE.MeshStandardMaterial {
    const key = `${name}|${opts.vertexColors ? 1 : 0}|${opts.side ?? 0}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ name, vertexColors: !!opts.vertexColors, side: opts.side ?? THREE.FrontSide });
      this.mats.set(key, m);
      this.style(m);
    }
    return m;
  }

  /** Swaps glTF materials for library ones (same name), keeping vertex colors. */
  adopt(root: THREE.Object3D) {
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      const name = MATERIAL_NAMES.includes(src.name) ? src.name : 'white';
      mesh.material = this.get(name, { vertexColors: mesh.geometry.hasAttribute('color'), side: src.side });
    });
  }

  setPalette(p: PaletteId) {
    this.pal = p;
    for (const m of this.mats.values()) this.style(m);
  }

  /** Island-style colors that win over the palette for a few ground materials (grass, leaves, sand, water). */
  private over: Record<string, string> = {};
  setOverrides(o: Record<string, string>) {
    this.over = { ...o };
    for (const m of this.mats.values()) this.style(m);
  }

  setAccents(a: Accents) {
    this.acc = a;
    for (const m of this.mats.values()) this.style(m);
  }

  private style(m: THREE.MeshStandardMaterial) {
    const s = materialStyle(this.pal, m.name) ?? materialStyle(this.pal, 'white')!;
    const color = m.name === 'accent' ? this.acc.primary : m.name === 'secondary' ? this.acc.secondary : (this.over[m.name] ?? s.color);
    m.color.set(color);
    m.roughness = s.roughness;
    m.metalness = s.metalness;
    if (s.emissive) {
      m.emissive.set(m.name === 'accent' ? this.acc.primary : s.emissive[0]);
      m.emissiveIntensity = s.emissive[1];
    } else {
      m.emissive.set('#000000');
      m.emissiveIntensity = 0;
    }
    m.needsUpdate = false;
  }
}

// ---------- recipes ----------
export interface SceneRecipe {
  id: string;
  pad: { w: number; d: number; ground: string; radius?: number };
  items: { asset: string; pos: [number, number, number]; rotY?: number; scale?: number }[];
  pins: { slot: string; pos: [number, number, number] }[];
  camera: {
    flyIn: { pos: [number, number, number]; target: [number, number, number] };
    orbit: { radius: number; height: number; degPerSec: number };
  };
}

export interface AssetInfo {
  glb: string;
  kind: string;
  footprint: [number, number];
  height: number;
  drape?: boolean;
}

/** Placeholder Spotter recipe in the contract's shape (replaced by scenes/spotter.json). */
export const PLACEHOLDER_SPOTTER: SceneRecipe = {
  id: 'spotter',
  pad: { w: 230, d: 150, ground: 'grass' },
  items: [
    { asset: 'kart-track', pos: [0, 0, 0] },
    { asset: 'pit-garage', pos: [-42, 0, -60], rotY: 0.04 },
    { asset: 'grandstand', pos: [30, 0, -62], rotY: 0.04 },
  ],
  pins: [
    { slot: 'pit-garage', pos: [-42, 7, -60] },
    { slot: 'start-line', pos: [-80, 2, -14] },
    { slot: 'grandstand', pos: [30, 8, -64] },
    { slot: 'hairpin', pos: [86, 2, 6] },
    { slot: 'infield', pos: [-18, 2, 24] },
  ],
  camera: {
    flyIn: { pos: [40, 150, 210], target: [0, 0, -5] },
    orbit: { radius: 250, height: 150, degPerSec: 2 },
  },
};

// ---------- placeholder massing ----------
type Lib = MaterialLibrary;
const box = (lib: Lib, mat: string, w: number, h: number, d: number, x: number, y: number, z: number) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), lib.get(mat));
  m.position.set(x, y + h / 2, z);
  return m;
};

function building(lib: Lib, w: number, h: number, d: number, x: number, z: number, ry = 0) {
  const g = new THREE.Group();
  g.add(box(lib, 'white', w, h, d, 0, 0, 0));
  for (let y = 3.2; y < h - 2.5; y += 4.2) g.add(box(lib, 'glass', w + 0.3, 1.5, d + 0.3, 0, y, 0));
  g.add(box(lib, 'roof', w - 1.2, 0.6, d - 1.2, 0, h, 0));
  g.position.set(x, 0, z);
  g.rotation.y = ry;
  return g;
}

function ringCampus(lib: Lib) {
  const g = new THREE.Group();
  const s = new THREE.Shape();
  s.absarc(0, 0, 110, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 72, 0, Math.PI * 2, true);
  s.holes.push(hole);
  const ring = new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 17, bevelEnabled: true, bevelSize: 0.8, bevelThickness: 0.8, bevelSegments: 2, curveSegments: 96 }).rotateX(-Math.PI / 2), lib.get('white'));
  g.add(ring);
  for (const r of [110.6, 71.4]) {
    for (const y of [5, 11]) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 3.2, 96, 1, true), lib.get('glass'));
      b.position.y = y;
      g.add(b);
    }
  }
  const roof = new THREE.Mesh(new THREE.RingGeometry(74, 108, 96).rotateX(-Math.PI / 2), lib.get('roof'));
  roof.position.y = 17.9;
  g.add(roof);
  const lawn = new THREE.Mesh(new THREE.CircleGeometry(71, 64).rotateX(-Math.PI / 2), lib.get('grass'));
  lawn.position.y = 0.3;
  g.add(lawn);
  const pond = new THREE.Mesh(new THREE.CircleGeometry(16, 48).rotateX(-Math.PI / 2), lib.get('glass'));
  pond.position.set(18, 0.45, -10);
  g.add(pond);
  return g;
}

function calpolyCampus(lib: Lib) {
  const g = new THREE.Group();
  const q = new THREE.Group();
  q.rotation.y = 0.62;
  g.add(q);
  const lawn = new THREE.Mesh(new THREE.PlaneGeometry(104, 50).rotateX(-Math.PI / 2), lib.get('grass'));
  lawn.position.y = 0.3;
  q.add(lawn);
  q.add(building(lib, 118, 14, 22, 0, -42));
  q.add(building(lib, 70, 11, 20, -22, 42));
  q.add(building(lib, 22, 11, 20, 46, 42));
  q.add(building(lib, 24, 13, 52, -70, 0));
  q.add(building(lib, 46, 22, 40, 84, -4));
  q.add(building(lib, 34, 10, 26, -20, -98));
  q.add(building(lib, 54, 12, 22, 44, -96));
  q.add(building(lib, 26, 9, 26, 112, -70));
  q.add(building(lib, 30, 10, 34, -112, -54));
  q.add(building(lib, 40, 12, 24, 100, 76));
  return g;
}

function stadium(lib: Lib) {
  const g = new THREE.Group();
  const prof = [[50, 0], [50, 1.2], [69, 10], [72, 10], [72, 0]].map(([r, y]) => new THREE.Vector2(r, y));
  const bowl = new THREE.Mesh(new THREE.LatheGeometry(prof, 96), lib.get('white', { side: THREE.DoubleSide }));
  bowl.scale.set(1, 1, 0.7);
  g.add(bowl);
  const field = new THREE.Mesh(new THREE.PlaneGeometry(78, 42).rotateX(-Math.PI / 2), lib.get('turf'));
  field.position.y = 0.35;
  g.add(field);
  for (const x of [-20, 0, 20]) {
    const l = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 40).rotateX(-Math.PI / 2), lib.get('paint-white'));
    l.position.set(x, 0.42, 0);
    g.add(l);
  }
  g.rotation.y = 0.62;
  const outer = new THREE.Group();
  outer.add(g);
  return outer;
}

function pLetter(lib: Lib) {
  // Thin, subdivided slab in the shape of a P; the engine drapes it on the hill.
  const s = new THREE.Shape();
  s.moveTo(-22, 50);
  s.lineTo(-22, -50);
  s.lineTo(8, -50);
  s.absarc(8, -22, 28, -Math.PI / 2, Math.PI / 2, false);
  s.lineTo(0, 6);
  s.lineTo(0, 50);
  s.closePath();
  const hole = new THREE.Path();
  hole.moveTo(0, -32);
  hole.lineTo(8, -32);
  hole.absarc(8, -22, 10, -Math.PI / 2, Math.PI / 2, false);
  hole.lineTo(0, -12);
  hole.closePath();
  s.holes.push(hole);
  const geo = new THREE.ShapeGeometry(s, 24).rotateX(Math.PI / 2).toNonIndexed();
  geo.scale(0.75, 1, 0.75);
  // rotateX(+90deg) puts the bowl at -Z but flips the faces down; swap winding so they face up
  const a = geo.attributes.position!.array as Float32Array;
  for (let i = 0; i < a.length; i += 9) for (let k = 0; k < 3; k++) [a[i + 3 + k], a[i + 6 + k]] = [a[i + 6 + k]!, a[i + 3 + k]!];
  const m = new THREE.Mesh(tessellate(geo, 4), lib.get('paint-white'));
  m.userData.drape = true;
  const g = new THREE.Group();
  g.add(m);
  return g;
}

/** Subdivides long triangles so a draped mesh follows the terrain. */
function tessellate(g: THREE.BufferGeometry, maxEdge: number) {
  let geo = g.index ? g.toNonIndexed() : g;
  for (let pass = 0; pass < 6; pass++) {
    const p = geo.attributes.position!.array as Float32Array, out: number[] = [];
    let split = false;
    for (let i = 0; i < p.length; i += 9) {
      const a = new THREE.Vector3(p[i], p[i + 1], p[i + 2]), b = new THREE.Vector3(p[i + 3], p[i + 4], p[i + 5]), c = new THREE.Vector3(p[i + 6], p[i + 7], p[i + 8]);
      const ab = a.distanceTo(b), bc = b.distanceTo(c), ca = c.distanceTo(a), m = Math.max(ab, bc, ca);
      if (m <= maxEdge) { out.push(...a.toArray(), ...b.toArray(), ...c.toArray()); continue; }
      split = true;
      if (m === ab) { const d = a.clone().lerp(b, 0.5); out.push(...a.toArray(), ...d.toArray(), ...c.toArray(), ...d.toArray(), ...b.toArray(), ...c.toArray()); }
      else if (m === bc) { const d = b.clone().lerp(c, 0.5); out.push(...a.toArray(), ...b.toArray(), ...d.toArray(), ...a.toArray(), ...d.toArray(), ...c.toArray()); }
      else { const d = c.clone().lerp(a, 0.5); out.push(...a.toArray(), ...b.toArray(), ...d.toArray(), ...d.toArray(), ...b.toArray(), ...c.toArray()); }
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    if (!split) break;
  }
  geo.computeVertexNormals();
  return geo;
}

function marketHall(lib: Lib) {
  const g = new THREE.Group();
  g.add(box(lib, 'offwhite', 90, 12, 30, 0, 0, 0));
  g.add(box(lib, 'glass', 90.3, 1.8, 30.3, 0, 5.2, 0));
  const tri = new THREE.Shape();
  tri.moveTo(-16, 0);
  tri.lineTo(16, 0);
  tri.lineTo(0, 8);
  tri.closePath();
  const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(tri, { depth: 92, bevelEnabled: false }), lib.get('roof'));
  roof.rotation.y = Math.PI / 2;
  roof.position.set(-46, 12, 0);
  g.add(roof);
  g.add(box(lib, 'offwhite', 8, 30, 8, 49, 0, 0));
  const cap = new THREE.Mesh(new THREE.ConeGeometry(6.2, 7, 4), lib.get('roof'));
  cap.rotation.y = Math.PI / 4;
  cap.position.set(49, 33.5, 0);
  g.add(cap);
  for (let i = -3; i <= 3; i++) g.add(box(lib, 'accent', 8, 0.6, 3, i * 11, 4.2, 16.2));
  g.rotation.y = 0.62;
  const outer = new THREE.Group();
  outer.add(g);
  return outer;
}

/** Closed kart-track centerline (local meters). */
const TRACK = [[-95, -10], [-82, -44], [-45, -52], [-14, -32], [18, -47], [68, -50], [96, -22], [86, 18], [52, 30], [22, 14], [2, 38], [-30, 52], [-74, 46], [-97, 20]];

function kartTrack(lib: Lib) {
  const g = new THREE.Group();
  const curve = new THREE.CatmullRomCurve3(TRACK.map(([x, z]) => new THREE.Vector3(x, 0, z)), true, 'centripetal');
  const N = 480, sp = curve.getSpacedPoints(N);
  const ribbon = (inner: number, outer: number, y: number) => {
    const pos: number[] = [];
    for (let i = 0; i < N; i++) {
      const a = sp[i]!, b = sp[i + 1]!, c = sp[i + 2 > N ? 1 : i + 2]!;
      const tA = new THREE.Vector3().subVectors(b, a).normalize(), tB = new THREE.Vector3().subVectors(c, b).normalize();
      const nA = new THREE.Vector3(-tA.z, 0, tA.x), nB = new THREE.Vector3(-tB.z, 0, tB.x);
      const q = (p: THREE.Vector3, n: THREE.Vector3, o: number) => [p.x + n.x * o, y, p.z + n.z * o];
      const A0 = q(a, nA, inner), A1 = q(a, nA, outer), B0 = q(b, nB, inner), B1 = q(b, nB, outer);
      pos.push(...A0, ...A1, ...B0, ...A1, ...B1, ...B0);
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    gg.computeVertexNormals();
    return gg;
  };
  const asphalt = new THREE.Mesh(ribbon(-4.5, 4.5, 0.3), lib.get('asphalt', { side: THREE.DoubleSide }));
  g.add(asphalt);
  const red = lib.get('curb-red', { side: THREE.DoubleSide });
  const white = lib.get('paint-white', { side: THREE.DoubleSide });
  // alternating curb blocks as two meshes
  for (const [mat, odd] of [[red, 0], [white, 1]] as const) {
    const pos: number[] = [];
    for (const [a0, a1] of [[4.5, 5.9], [-5.9, -4.5]]) {
      for (let i = 0; i < N; i += 1) {
        if (Math.floor(i / 2) % 2 !== odd) continue;
        const a = sp[i]!, b = sp[i + 1]!, t = new THREE.Vector3().subVectors(b, a).normalize(), n = new THREE.Vector3(-t.z, 0, t.x);
        const P = (p: THREE.Vector3, o: number) => [p.x + n.x * o, 0.36, p.z + n.z * o];
        pos.push(...P(a, a0!), ...P(a, a1!), ...P(b, a0!), ...P(a, a1!), ...P(b, a1!), ...P(b, a0!));
      }
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    gg.computeVertexNormals();
    g.add(new THREE.Mesh(gg, mat));
  }
  // checkered start line
  const s0 = sp[30]!, s1 = sp[31]!;
  const ang = Math.atan2(s1.z - s0.z, s1.x - s0.x);
  const chk = new THREE.Group();
  for (let r = 0; r < 2; r++)
    for (let c = 0; c < 9; c++) {
      const t = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), (r + c) % 2 ? lib.get('rubber') : white);
      t.position.set(r - 0.5, 0.4, c - 4);
      chk.add(t);
    }
  chk.position.set(s0.x, 0, s0.z);
  chk.rotation.y = -ang;
  g.add(chk);
  // karts
  for (const [k, i] of [[0, 60], [1, 150], [2, 260], [3, 380]] as const) {
    const a = sp[i]!, b = sp[i + 1]!;
    const kart = new THREE.Group();
    kart.add(box(lib, k % 2 ? 'secondary' : 'accent', 2.2, 0.5, 1.3, 0, 0.3, 0));
    kart.add(box(lib, 'rubber', 0.5, 0.5, 1.6, -0.8, 0.05, 0));
    kart.add(box(lib, 'rubber', 0.5, 0.5, 1.6, 0.8, 0.05, 0));
    kart.add(box(lib, 'white', 0.5, 0.6, 0.5, -0.2, 0.8, 0));
    kart.position.set(a.x, 0.3, a.z);
    kart.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    g.add(kart);
  }
  // tire walls on the outside of two corners
  for (const i of [100, 330]) {
    for (let k = -6; k <= 6; k++) {
      const a = sp[(i + k + N) % N]!, b = sp[(i + k + 1 + N) % N]!, t = new THREE.Vector3().subVectors(b, a).normalize();
      const n = new THREE.Vector3(-t.z, 0, t.x);
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.1, 10), lib.get('rubber'));
      tire.position.set(a.x + n.x * 9, 0.55, a.z + n.z * 9);
      g.add(tire);
    }
  }
  return g;
}

function pitGarage(lib: Lib) {
  const g = new THREE.Group();
  g.add(box(lib, 'white', 34, 6.5, 12, 0, 0, 0));
  g.add(box(lib, 'roof', 36, 0.7, 14, 0, 6.5, 0.6));
  for (const x of [-11, 0, 11]) g.add(box(lib, 'concrete', 8.5, 4.6, 0.3, x, 0, 6.05));
  // one open bay with a sim rig and screens
  g.add(box(lib, 'rubber', 8.5, 4.6, 0.2, 11, 0, 5.9));
  g.add(box(lib, 'metal', 1.6, 0.9, 2.4, 11, 0, 4.4));
  g.add(box(lib, 'screen', 3.4, 1.2, 0.15, 11, 1.3, 2.6));
  g.add(box(lib, 'accent', 34.2, 0.8, 12.2, 0, 5.2, 0));
  return g;
}

function grandstand(lib: Lib) {
  const g = new THREE.Group();
  for (let r = 0; r < 4; r++) g.add(box(lib, r % 2 ? 'offwhite' : 'white', 30, 1 + r * 1.2, 2, 0, 0, -r * 2));
  g.add(box(lib, 'metal', 30.5, 0.4, 9, 0, 7.2, -3));
  for (const x of [-15, 15]) g.add(box(lib, 'metal', 0.4, 7.2, 0.4, x, 0, -7.5));
  return g;
}

const BUILDERS: Record<string, (lib: Lib) => THREE.Object3D> = {
  'ring-campus': ringCampus,
  'calpoly-campus': calpolyCampus,
  'stadium-bowl': stadium,
  'p-letter': pLetter,
  'market-hall': marketHall,
  'kart-track': kartTrack,
  'pit-garage': pitGarage,
  grandstand,
};

// ---------- the P1-assets kit (empty until packages/world/assets exists on this branch) ----------
const KIT_GLBS = import.meta.glob('../../../../packages/world/assets/*.glb', { query: '?url', import: 'default', eager: true }) as Record<string, string>;
const KIT_MANIFEST = Object.values(import.meta.glob('../../../../packages/world/assets/manifest.json', { import: 'default', eager: true }))[0] as Record<string, AssetInfo> | undefined;
const KIT_SCENES = import.meta.glob('../../../../packages/world/scenes/*.json', { import: 'default', eager: true }) as Record<string, SceneRecipe>;

/** Copies a geometry with plain Float32 attributes (meshopt files use quantized, normalized ints). */
export function toFloat(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(src.attributes)) {
    const attr = a as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const n = attr.count, size = attr.itemSize, out = new Float32Array(n * size);
    for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) out[i * size + k] = attr.getComponent(i, k);
    g.setAttribute(name, new THREE.BufferAttribute(out, size));
  }
  if (src.index) g.setIndex(src.index.clone());
  return g;
}

/** Merges every mesh under `root` by material (world transforms baked in) to keep draw calls low. */
export function mergeByMaterial(root: THREE.Object3D): THREE.Group {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const groups = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || Array.isArray(m.material) || m.userData.drape) return;
    let g = toFloat(m.geometry);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    if (g.index) g = g.toNonIndexed();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'color'].includes(k)) g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    const key = `${m.material.uuid}|${g.attributes.color ? 'c' : ''}`;
    let e = groups.get(key);
    if (!e) groups.set(key, (e = { mat: m.material, geos: [] }));
    e.geos.push(g);
  });
  const out = new THREE.Group();
  for (const { mat, geos } of groups.values()) {
    const merged = mergeGeometries(geos, false);
    if (merged) out.add(new THREE.Mesh(merged, mat));
  }
  return out;
}

// ---------- loading ----------
export class AssetLoader {
  private gltf = new GLTFLoader();
  private cache = new Map<string, Promise<THREE.Object3D>>();
  manifest: Record<string, AssetInfo> = {};
  /** asset name -> URL of its glb (empty until the P1-assets kit is merged). */
  urls: Record<string, string> = {};
  scenes: Record<string, SceneRecipe> = { spotter: PLACEHOLDER_SPOTTER };

  constructor(private lib: MaterialLibrary) {
    this.gltf.setMeshoptDecoder(MeshoptDecoder);
    for (const [path, url] of Object.entries(KIT_GLBS)) this.urls[path.split('/').pop()!.replace(/\.glb$/, '')] = url;
    if (KIT_MANIFEST) this.manifest = KIT_MANIFEST;
    for (const r of Object.values(KIT_SCENES)) if (r?.id) this.scenes[r.id] = r;
  }

  /** True once the real kit is bundled (otherwise placeholders are used). */
  get hasKit() {
    return Object.keys(this.urls).length > 0;
  }

  load(name: string): Promise<THREE.Object3D> {
    let p = this.cache.get(name);
    if (!p) {
      const url = this.urls[name];
      p = url
        ? this.gltf.loadAsync(url).then((g) => {
            this.lib.adopt(g.scene);
            if (this.manifest[name]?.drape) g.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.userData.drape = true; });
            return g.scene;
          })
        : Promise.resolve(this.placeholder(name));
      this.cache.set(name, p);
    }
    return p.then((o) => o.clone());
  }

  /** A custom glb by URL (an agent-built model served by the app). */
  loadUrl(url: string): Promise<THREE.Object3D> {
    let p = this.cache.get(url);
    if (!p) {
      p = this.gltf.loadAsync(url).then((g) => {
        this.lib.adopt(g.scene);
        return g.scene;
      });
      p.catch(() => this.cache.delete(url));
      this.cache.set(url, p);
    }
    return p.then((o) => o.clone());
  }

  private placeholder(name: string): THREE.Object3D {
    const b = BUILDERS[name];
    const o = b ? b(this.lib) : box(this.lib, 'white', 10, 8, 10, 0, 0, 0);
    o.name = name;
    return o;
  }
}
