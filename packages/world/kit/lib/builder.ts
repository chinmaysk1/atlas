// MeshBuilder: collects geometry per material name, bakes a soft vertex-AO
// term, then merges everything into one mesh per material (few draw calls).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { DAY, type MatName } from './materials';

export type AoMode =
  | 'height' // darken toward the ground (y=0) + undersides: buildings, stands, props
  | 'tree' // canopy: darker at the bottom of the blob, lighter on top
  | 'flat' // ground decals: no darkening
  | { base: number; range: number; min?: number }; // custom: darken near y=base

export interface AddOpts {
  ao?: AoMode;
  /** Extra brightness multiplier baked into the AO term (per-tree variation). */
  shade?: number;
}

const tmpN = new THREE.Vector3();

function smooth(e0: number, e1: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function prep(geom: THREE.BufferGeometry, m: THREE.Matrix4 | null, ao: AoMode, shade = 1) {
  let g = geom.index ? geom : geom; // keep as-is; index handled below
  g = g.clone();
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (m) g.applyMatrix4(m);
  if (!g.index) {
    const n = g.attributes.position!.count;
    const idx = new (n > 65535 ? Uint32Array : Uint16Array)(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  const pos = g.attributes.position!;
  const nor = g.attributes.normal!;
  const col = new Float32Array(pos.count * 3);
  let minY = Infinity,
    maxY = -Infinity;
  if (ao === 'tree') {
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    tmpN.fromBufferAttribute(nor, i);
    let a = 1;
    if (ao === 'height') {
      a = 0.7 + 0.3 * smooth(0, 3.5, y);
      if (tmpN.y < -0.5) a *= 0.82;
    } else if (ao === 'tree') {
      const t = (y - minY) / Math.max(0.001, maxY - minY);
      a = 0.74 + 0.26 * smooth(0.0, 0.9, t);
      a *= 0.9 + 0.1 * Math.max(0, tmpN.y);
    } else if (typeof ao === 'object') {
      const min = ao.min ?? 0.72;
      a = min + (1 - min) * smooth(ao.base, ao.base + ao.range, y);
      if (tmpN.y < -0.5) a *= 0.85;
    }
    a = Math.min(1, a * shade);
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = a;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class MeshBuilder {
  private parts = new Map<MatName, THREE.BufferGeometry[]>();
  /** Default AO mode for subsequent adds. */
  ao: AoMode = 'height';
  /** Transform stack, so sub-builders can work in local space. */
  private stack: THREE.Matrix4[] = [];

  push(m: THREE.Matrix4) {
    const top = this.stack[this.stack.length - 1];
    this.stack.push(top ? top.clone().multiply(m) : m.clone());
    return this;
  }
  pop() {
    this.stack.pop();
    return this;
  }
  /** Run fn with a local transform (translate, rotY, scale). */
  at(x: number, y: number, z: number, rotY: number, fn: () => void, scale = 1) {
    this.push(T(x, y, z, rotY, scale));
    try {
      fn();
    } finally {
      this.pop();
    }
  }

  add(mat: MatName, geom: THREE.BufferGeometry, m?: THREE.Matrix4 | null, opts: AddOpts | null = {}) {
    opts = opts ?? {};
    const top = this.stack[this.stack.length - 1];
    let mm: THREE.Matrix4 | null = m ?? null;
    if (top) mm = mm ? top.clone().multiply(mm) : top;
    const g = prep(geom, mm, opts.ao ?? this.ao, opts.shade ?? 1);
    let list = this.parts.get(mat);
    if (!list) this.parts.set(mat, (list = []));
    list.push(g);
    return this;
  }

  /** Merge another builder's parts into this one (applying the current transform). */
  include(other: MeshBuilder, m?: THREE.Matrix4) {
    const top = this.stack[this.stack.length - 1];
    let mm: THREE.Matrix4 | null = m ?? null;
    if (top) mm = mm ? top.clone().multiply(mm) : top;
    for (const [mat, list] of other.parts) {
      let dst = this.parts.get(mat);
      if (!dst) this.parts.set(mat, (dst = []));
      for (const g of list) {
        const c = g.clone();
        if (mm) c.applyMatrix4(mm);
        dst.push(c);
      }
    }
    return this;
  }

  build(name: string): THREE.Group {
    const group = new THREE.Group();
    group.name = name;
    const order = [...this.parts.keys()].sort();
    for (const mat of order) {
      const list = this.parts.get(mat)!;
      const merged = mergeGeometries(list, false);
      if (!merged) throw new Error(`merge failed for ${name}/${mat}`);
      merged.computeBoundingBox();
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, makeMaterial(mat));
      mesh.name = `${name}:${mat}`;
      mesh.castShadow = !['grass', 'asphalt', 'sand', 'paint-white', 'turf', 'water'].includes(mat);
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }
}

export function makeMaterial(mat: MatName): THREE.MeshStandardMaterial {
  const d = DAY[mat];
  const m = new THREE.MeshStandardMaterial({
    color: new THREE.Color(d.color),
    roughness: d.roughness,
    metalness: d.metalness,
    vertexColors: true,
  });
  m.name = mat;
  return m;
}

/** Translate + rotate about Y + uniform scale. */
export function T(x = 0, y = 0, z = 0, rotY = 0, s: number | [number, number, number] = 1) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
  const sc = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
  m.compose(new THREE.Vector3(x, y, z), q, sc);
  return m;
}

/** Full transform with Euler rotation. */
export function TR(x: number, y: number, z: number, rx: number, ry: number, rz: number, s: number | [number, number, number] = 1) {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ'));
  const sc = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
  m.compose(new THREE.Vector3(x, y, z), q, sc);
  return m;
}

export function countTris(obj: THREE.Object3D) {
  let tris = 0,
    calls = 0;
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      calls++;
      const g = m.geometry;
      tris += (g.index ? g.index.count : g.attributes.position!.count) / 3;
    }
  });
  return { tris: Math.round(tris), calls };
}
