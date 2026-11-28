// Instanced stylized trees from baked candidates, shown only on land that has grown.
import * as THREE from 'three';
import { seaLevel, type Growth } from './sea';
import { toY } from './terrain';

interface TreeRec {
  x: number;
  z: number;
  /** Raw height (m). */
  h: number;
  s: number;
  k: number;
  r: number;
}

function treeGeometry(): THREE.BufferGeometry {
  // smooth round canopy on a short trunk, like the kit's tree-round
  const canopy = new THREE.IcosahedronGeometry(0.42, 1);
  canopy.scale(1, 0.9, 1);
  canopy.translate(0, 0.58, 0);
  const trunk = new THREE.CylinderGeometry(0.045, 0.06, 0.24, 6, 1, true);
  trunk.translate(0, 0.12, 0);
  const parts = [canopy.toNonIndexed(), trunk.toNonIndexed()];
  const pos: number[] = [], nor: number[] = [], part: number[] = [];
  parts.forEach((g, pi) => {
    pos.push(...(g.attributes.position!.array as Float32Array));
    nor.push(...(g.attributes.normal!.array as Float32Array));
    for (let i = 0; i < g.attributes.position!.count; i++) part.push(pi);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
  g.userData.part = part;
  return g;
}

export class Trees {
  readonly group = new THREE.Group();
  private recs: TreeRec[] = [];
  private geo = treeGeometry();
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  private meshes: THREE.InstancedMesh[] = [];
  /** Max trees per clearing (lower on phones). */
  cap = 1400;

  async load(url: string, hOffset = -100) {
    const res = await fetch(url);
    const buf = await new Response(new Blob([await res.arrayBuffer()]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const dv = new DataView(buf);
    for (let o = 0; o + 8 <= buf.byteLength; o += 8) {
      const x = dv.getInt16(o, true), z = dv.getInt16(o + 2, true);
      const h = dv.getUint16(o + 4, true) / 10 + hOffset;
      this.recs.push({ x, z, h, s: dv.getUint8(o + 6) / 20, k: dv.getUint8(o + 7), r: ((x * 73856093) ^ (z * 19349663)) >>> 0 });
    }
  }

  setColors(leaf: string, trunk: string) {
    const c = this.geo.attributes.color!, part = this.geo.userData.part as number[];
    const L = new THREE.Color(leaf), T = new THREE.Color(trunk);
    for (let i = 0; i < c.count; i++) {
      const col = part[i] ? T : L;
      c.setXYZ(i, col.r, col.g, col.b);
    }
    c.needsUpdate = true;
  }

  /** Rebuilds one instanced mesh per grown area from the candidates that are on dry land. */
  rebuild(growth: readonly Growth[], top: number, exclude: { x: number; z: number; r: number }[]) {
    for (const m of this.meshes) {
      this.group.remove(m);
      m.dispose();
    }
    this.meshes = [];
    const used = new Set<TreeRec>();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    for (const g of growth) {
      if (g.p < 0.98) continue;
      const pick: { t: TreeRec; rel: number; d: number }[] = [];
      for (const t of this.recs) {
        const d = Math.hypot(t.x - g.x, t.z - g.z);
        if (used.has(t) || d > g.r * 0.75) continue;
        if (exclude.some((e) => Math.hypot(t.x - e.x, t.z - e.z) < e.r)) continue;
        const rel = t.h - seaLevel(t.x, t.z, growth, top);
        if (rel > 2.5) pick.push({ t, rel, d });
      }
      // densest near the area's heart, thinning outward; a stable subset up to the cap
      const w = (q: { t: TreeRec; d: number }) => ((q.t.r % 1000) / 1000) * (0.35 + q.d / (g.r * 0.75));
      const list = pick.sort((a, b) => w(a) - w(b)).slice(0, this.cap);
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(this.geo, this.mat, list.length);
      list.forEach(({ t, rel }, i) => {
        used.add(t);
        const sz = t.s * 2.1; // exaggerated like the landmarks so woods read at district zoom
        const wide = t.k === 2 ? 1.3 : t.k === 1 ? 0.78 : 1;
        s.set(sz * wide, sz * (t.k === 1 ? 1.35 : t.k === 2 ? 0.85 : 1), sz * wide);
        v.set(t.x, toY(rel) - 0.3, t.z);
        m4.compose(v, q.setFromAxisAngle(up, (t.r % 628) / 100), s);
        mesh.setMatrixAt(i, m4);
        const b = 0.88 + ((t.r >> 10) % 100) / 100 * 0.22;
        mesh.setColorAt(i, col.setRGB(b, b * (0.98 + ((t.r >> 4) % 10) / 250), b));
      });
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      this.meshes.push(mesh);
    }
  }

  get count() {
    return this.meshes.reduce((a, m) => a + m.count, 0);
  }
}
