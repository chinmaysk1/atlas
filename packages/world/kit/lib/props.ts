// Shared kit pieces: trees, benches, lamps, planters, umbrellas.
// Each takes a builder and draws at the builder's current transform.
import * as THREE from 'three';
import { MeshBuilder, T } from './builder';
import { box, cyl, revolve, sphere, type P2 } from './geom';

export interface TreeOpts {
  h?: number; // total height
  r?: number; // canopy radius
  detail?: number; // icosphere detail (1 district, 2 close-up)
  seed?: number;
}

/** Round "lollipop" tree (Apple Maps style). */
export function treeRound(b: MeshBuilder, x: number, z: number, o: TreeOpts = {}) {
  const h = o.h ?? 9,
    r = o.r ?? h * 0.36,
    det = o.detail ?? 1;
  const trunkH = h - r * 1.7;
  b.add('tree-trunk', cyl(r * 0.09, r * 0.13, trunkH + r * 0.4, 6), T(x, 0, z));
  const s = sphere(1, det);
  const sq = 0.92 + ((o.seed ?? 0) % 7) * 0.012;
  b.add('tree-leaf', s, T(x, trunkH + r * 0.95, z, (o.seed ?? 0) * 0.7, [r, r * sq, r]), { ao: 'tree' });
}

/** Cluster tree: three soft blobs, reads as a broad oak. */
export function treeOak(b: MeshBuilder, x: number, z: number, o: TreeOpts = {}) {
  const h = o.h ?? 10,
    r = o.r ?? h * 0.42,
    det = o.detail ?? 1;
  const seed = o.seed ?? 1;
  const trunkH = h - r * 1.5;
  b.add('tree-trunk', cyl(r * 0.08, r * 0.12, trunkH + r * 0.5, 6), T(x, 0, z));
  const blobs: [number, number, number, number][] = [
    [0, trunkH + r * 0.85, 0, 1],
    [r * 0.55, trunkH + r * 0.6, r * 0.2, 0.72],
    [-r * 0.45, trunkH + r * 0.65, -r * 0.3, 0.7],
  ];
  const rot = seed * 1.3;
  const c = Math.cos(rot),
    sn = Math.sin(rot);
  for (const [bx, by, bz, k] of blobs) {
    const px = bx * c - bz * sn,
      pz = bx * sn + bz * c;
    b.add('tree-leaf', sphere(1, det), T(x + px, by, z + pz, 0, [r * k, r * k * 0.86, r * k]), { ao: 'tree' });
  }
}

/** Columnar cypress / Italian pine silhouette. */
export function treeCone(b: MeshBuilder, x: number, z: number, o: TreeOpts = {}) {
  const h = o.h ?? 12,
    r = o.r ?? h * 0.17;
  const segs = (o.detail ?? 1) >= 2 ? 14 : 10;
  b.add('tree-trunk', cyl(r * 0.15, r * 0.2, h * 0.2, 6), T(x, 0, z));
  const prof: P2[] = [];
  const n = 9;
  for (let i = 0; i <= n; i++) {
    const t = i / n; // 0 bottom .. 1 top
    const y = h * 0.12 + t * h * 0.88;
    const rr = r * Math.pow(Math.sin(Math.PI * Math.min(1, 0.12 + t * 0.95)), 0.8) * (1 - t * 0.35);
    prof.push([Math.max(0.0, rr), y]);
  }
  prof.unshift([0, h * 0.12]);
  b.add('tree-leaf', revolve(prof, segs, { crease: 80 }), T(x, 0, z), { ao: 'tree' });
}

/** Park bench, 1.8 m, facing +Z. */
export function bench(b: MeshBuilder, x: number, z: number, rotY = 0) {
  b.at(x, 0, z, rotY, () => {
    b.add('wood', box(1.8, 0.08, 0.45, 0.03, 1), T(0, 0.42, 0));
    b.add('wood', box(1.8, 0.35, 0.07, 0.03, 1), T(0, 0.55, -0.24, 0), {});
    for (const sx of [-0.75, 0.75]) b.add('metal', box(0.06, 0.45, 0.45, 0.02, 1), T(sx, 0, 0));
  });
}

/** Street lamp, slim pole with a soft head. */
export function lamp(b: MeshBuilder, x: number, z: number, h = 4.5) {
  b.add('metal', cyl(0.05, 0.07, h, 8), T(x, 0, z));
  b.add('metal', cyl(0.22, 0.12, 0.18, 12), T(x, h, z));
  b.add('window-lit', cyl(0.12, 0.2, 0.08, 12), T(x, h - 0.08, z));
}

/** Round concrete planter with a small tree. */
export function planterTree(b: MeshBuilder, x: number, z: number, detail = 1) {
  b.add('concrete', cyl(1.1, 1.0, 0.5, 18), T(x, 0, z));
  b.add('grass', cyl(1.0, 1.0, 0.04, 18), T(x, 0.5, z), { ao: 'flat' });
  treeRound(b, x, z, { h: 5.5, r: 1.6, detail });
}

/** Market umbrella / parasol. */
export function umbrella(b: MeshBuilder, x: number, z: number, r = 1.6, mat: 'offwhite' | 'white' | 'accent' = 'offwhite') {
  b.add('metal', cyl(0.04, 0.04, 2.5, 6), T(x, 0, z));
  b.add(
    mat,
    revolve(
      [
        [r, 2.15],
        [r * 0.55, 2.42],
        [0.0, 2.6],
      ],
      16,
      { crease: 50 },
    ),
    T(x, 0, z),
  );
}

/** Market stall tent: square canopy on four poles. */
export function stall(b: MeshBuilder, x: number, z: number, rotY = 0, mat: 'offwhite' | 'white' = 'white') {
  b.at(x, 0, z, rotY, () => {
    const s = 3;
    for (const [px, pz] of [
      [-1.4, -1.4],
      [1.4, -1.4],
      [1.4, 1.4],
      [-1.4, 1.4],
    ] as P2[])
      b.add('metal', cyl(0.04, 0.04, 2.3, 6), T(px, 0, pz));
    // pyramid canopy
    const pyr = new THREE.ConeGeometry(s * 0.72, 0.9, 4, 1);
    pyr.rotateY(Math.PI / 4);
    b.add(mat, pyr, T(0, 2.75, 0));
    b.add(mat, box(s, 0.25, s, 0.04, 1), T(0, 2.2, 0));
    b.add('wood', box(2.4, 0.08, 0.9, 0.02, 1), T(0, 0.85, 0.7));
    b.add('wood', box(2.3, 0.85, 0.06, 0, 1), T(0, 0, 1.1));
  });
}

/** Low shrub cluster (three squashed blobs). */
export function bush(b: MeshBuilder, x: number, z: number, detail = 2) {
  for (const [dx, dz, r] of [
    [0, 0, 1.3],
    [1.2, 0.4, 0.95],
    [-1.0, 0.6, 0.85],
  ] as [number, number, number][])
    b.add('tree-leaf', sphere(1, detail), T(x + dx, r * 0.55, z + dz, 0, [r, r * 0.75, r]), { ao: 'tree' });
}
