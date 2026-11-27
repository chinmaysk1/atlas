// The white "P" on the hill above Cal Poly, built from separate slab pieces
// with small gaps (like the real painted-rock panels). Lies flat in XZ; the top
// of the letter points to -Z. drape: the engine adds terrain height per vertex,
// so each slab is finely subdivided to follow the slope.
import * as THREE from 'three';
import { MeshBuilder } from '../lib/builder';
import { slab, type P2 } from '../lib/geom';

const GAP = 0.7;
const THICK = 0.7;

function rect(x0: number, z0: number, x1: number, z1: number): P2[] {
  const g = GAP / 2;
  return [
    [x0 + g, z0 + g],
    [x1 - g, z0 + g],
    [x1 - g, z1 - g],
    [x0 + g, z1 - g],
  ];
}

function sector(cx: number, cz: number, r0: number, r1: number, a0: number, a1: number, segs = 8): P2[] {
  const pts: P2[] = [];
  const ga = GAP / 2 / r1;
  for (let i = 0; i <= segs; i++) {
    const a = a0 + ga + ((a1 - a0 - 2 * ga) * i) / segs;
    pts.push([cx + Math.cos(a) * (r1 - GAP / 2), cz + Math.sin(a) * (r1 - GAP / 2)]);
  }
  for (let i = segs; i >= 0; i--) {
    const a = a0 + ga + ((a1 - a0 - 2 * ga) * i) / segs;
    pts.push([cx + Math.cos(a) * (r0 + GAP / 2), cz + Math.sin(a) * (r0 + GAP / 2)]);
  }
  return pts;
}

/** Split long triangle edges so draping follows the terrain within a slab. */
function subdivide(g: THREE.BufferGeometry, maxEdge = 2.5) {
  let geo = g.index ? g.toNonIndexed() : g;
  for (let pass = 0; pass < 6; pass++) {
    const p = geo.attributes.position!;
    const out: number[] = [];
    let split = false;
    const v = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i);
    for (let t = 0; t < p.count; t += 3) {
      const a = v(t),
        b = v(t + 1),
        c = v(t + 2);
      const lab = a.distanceTo(b),
        lbc = b.distanceTo(c),
        lca = c.distanceTo(a);
      const m = Math.max(lab, lbc, lca);
      if (m <= maxEdge) {
        out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        continue;
      }
      split = true;
      // split the longest edge
      let [A, B, C] = [a, b, c];
      if (m === lbc) [A, B, C] = [b, c, a];
      else if (m === lca) [A, B, C] = [c, a, b];
      const M = A.clone().add(B).multiplyScalar(0.5);
      out.push(A.x, A.y, A.z, M.x, M.y, M.z, C.x, C.y, C.z);
      out.push(M.x, M.y, M.z, B.x, B.y, B.z, C.x, C.y, C.z);
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    if (!split) break;
  }
  geo.computeVertexNormals();
  return geo;
}

export function buildPLetter() {
  const b = new MeshBuilder();
  b.ao = 'flat';
  // letter is 40 m tall (z from -20 top to +20 bottom), 26 m wide (x -13..13), stroke 7 m
  const pieces: P2[][] = [];
  // stem in four panels
  for (let i = 0; i < 4; i++) pieces.push(rect(-13, -20 + i * 10, -6, -10 + i * 10));
  // bowl: top and bottom bars, then a half ring in three sectors
  pieces.push(rect(-6, -20, 3, -13));
  pieces.push(rect(-6, -7, 3, 0));
  const cx = 3,
    cz = -10;
  for (let i = 0; i < 3; i++) {
    const a0 = -Math.PI / 2 + (i * Math.PI) / 3,
      a1 = -Math.PI / 2 + ((i + 1) * Math.PI) / 3;
    pieces.push(sector(cx, cz, 3, 10, a0, a1));
  }
  for (const pc of pieces) b.add('paint-white', subdivide(slab(pc, THICK, 0.18)));
  return b.build('p-letter');
}
