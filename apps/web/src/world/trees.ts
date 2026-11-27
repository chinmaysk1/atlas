// Instanced stylized trees from baked candidates, shown only inside revealed land.
import * as THREE from 'three';
import { fogify, type Clearings } from './fog';
import { toY } from './terrain';

interface TreeRec {
  x: number;
  z: number;
  y: number;
  s: number;
  k: number;
  r: number;
}

function treeGeometry(): THREE.BufferGeometry {
  // smooth round canopy on a short trunk, like the kit's tree-round
  const canopy = new THREE.IcosahedronGeometry(0.42, 2);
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
  private mat = fogify(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
  private meshes: THREE.InstancedMesh[] = [];
  /** Max trees per clearing (lower on phones). */
  cap = 1400;

  async load(url: string) {
    const res = await fetch(url);
    const buf = await new Response(new Blob([await res.arrayBuffer()]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const dv = new DataView(buf);
    for (let o = 0; o + 8 <= buf.byteLength; o += 8) {
      const x = dv.getInt16(o, true), z = dv.getInt16(o + 2, true);
      const h = dv.getUint16(o + 4, true) / 10 - 100;
      this.recs.push({ x, z, y: toY(h), s: dv.getUint8(o + 6) / 20, k: dv.getUint8(o + 7), r: ((x * 73856093) ^ (z * 19349663)) >>> 0 });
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

  /** Rebuilds one instanced mesh per clearing from the revealed candidates. */
  rebuild(clearings: Clearings, exclude: { x: number; z: number; r: number }[]) {
    for (const m of this.meshes) {
      this.group.remove(m);
      m.dispose();
    }
    this.meshes = [];
    const used = new Set<TreeRec>();
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const col = new THREE.Color();
    for (const c of clearings.list) {
      const R = c.r * c.prog;
      if (R < 50) continue;
      const pick = this.recs.filter((t) => {
        if (used.has(t)) return false;
        const d = Math.hypot(t.x - c.x, t.z - c.z);
        if (d > R * 1.05) return false;
        if (exclude.some((e) => Math.hypot(t.x - e.x, t.z - e.z) < e.r)) return false;
        return clearings.revealAt(t.x, t.z) > 0.2;
      });
      // thin evenly to the cap, keeping a stable subset
      const keep = Math.min(1, this.cap / Math.max(1, pick.length));
      const list = pick.filter((t) => (t.r % 1000) / 1000 < keep);
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(this.geo, this.mat, list.length);
      list.forEach((t, i) => {
        used.add(t);
        const sz = t.s * 1.12;
        const wide = t.k === 2 ? 1.3 : t.k === 1 ? 0.78 : 1;
        s.set(sz * wide, sz * (t.k === 1 ? 1.35 : t.k === 2 ? 0.85 : 1), sz * wide);
        v.set(t.x, t.y - 0.3, t.z);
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
