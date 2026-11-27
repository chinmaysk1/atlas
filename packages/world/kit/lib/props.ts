// Shared kit pieces: trees, benches, lamps, planters, umbrellas.
// Each takes a builder and draws at the builder's current transform.
import * as THREE from 'three';
import { MeshBuilder, T } from './builder';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { box, cyl, revolve, rng, type P2 } from './geom';

export interface TreeOpts {
  h?: number; // total height
  r?: number; // canopy radius
  detail?: number; // 1 = district (~130 tris per canopy), 2 = close-up (~300)
  seed?: number;
}

/**
 * Soft clustered canopy: a low-poly sphere pushed out by a few smooth lobes so the
 * silhouette reads as a clump of leaf masses, not one perfect ball. Unit-ish size,
 * scaled by rx (width) and ry (height). Smooth normals, no facets.
 */
export function canopy(rx: number, ry: number, seed: number, detail = 1, lobes = 5, amp = detail >= 2 ? 0.3 : 0.2) {
  const src = detail >= 2 ? new THREE.SphereGeometry(1, 18, 12) : new THREE.SphereGeometry(1, 12, 7);
  src.deleteAttribute('uv');
  src.deleteAttribute('normal');
  const g = mergeVertices(src, 1e-4);
  const rand = rng(seed * 7919 + 17);
  const dirs: THREE.Vector3[] = [];
  const a0 = rand() * Math.PI * 2;
  for (let i = 0; i < lobes; i++) {
    const a = a0 + (i / lobes) * Math.PI * 2 + (rand() - 0.5) * 0.9;
    const y = i === 0 ? 0.85 : -0.15 + rand() * 0.75; // one lobe on top, the rest around the sides
    const c = Math.sqrt(1 - y * y);
    dirs.push(new THREE.Vector3(Math.cos(a) * c, y, Math.sin(a) * c));
  }
  const pos = g.attributes.position!;
  const v = new THREE.Vector3();
  const pw = detail >= 2 ? 4 : 3; // close-up canopies can show more distinct leaf clumps
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    let bump = 0;
    for (const d of dirs) bump += Math.pow(Math.max(0, v.dot(d)), pw);
    let r = 1 - amp * 0.5 + amp * Math.min(1.1, bump);
    if (v.y < 0) r *= 1 + v.y * 0.05; // slightly fuller top, softer underside
    pos.setXYZ(i, v.x * r * rx, v.y * r * ry, v.z * r * rx);
  }
  g.computeVertexNormals();
  return g;
}

const shadeOf = (seed: number) => 0.88 + ((Math.abs(seed) * 37) % 13) / 100; // 0.88..1.0, per-tree variation

/** Short trunk, mostly hidden by the canopy. Open-ended (no caps) to save tris. */
function trunk(b: MeshBuilder, x: number, z: number, top: number, r: number) {
  b.add('tree-trunk', cyl(r * 0.7, r, top, 5, true), T(x, 0, z), { ao: { base: 0, range: 1.2, min: 0.8 } });
}

/** Round street tree: one soft clustered canopy on a short trunk (Apple Maps style). */
export function treeRound(b: MeshBuilder, x: number, z: number, o: TreeOpts = {}) {
  const h = o.h ?? 5.6,
    r = o.r ?? h * 0.38,
    det = o.detail ?? 1,
    seed = o.seed ?? 0;
  const bottom = h * 0.17; // only a short stub of trunk shows
  const ry = (h - bottom) / 2,
    cy = bottom + ry;
  trunk(b, x, z, cy, Math.max(0.12, r * 0.08));
  b.add('tree-leaf', canopy(r, ry, seed, det), T(x, cy, z, seed * 0.7), { ao: 'tree', shade: shadeOf(seed) });
}

/** Clustered park tree: a broad main canopy with a smaller side clump, reads as an oak. */
export function treeOak(b: MeshBuilder, x: number, z: number, o: TreeOpts = {}) {
  const h = o.h ?? 7,
    r = o.r ?? h * 0.46,
    det = o.detail ?? 1,
    seed = o.seed ?? 1;
  const bottom = h * 0.2;
  const ry = (h - bottom) / 2,
    cy = bottom + ry;
  const rot = seed * 1.3;
  const sx = Math.cos(rot) * r * 0.72,
    sz = Math.sin(rot) * r * 0.72;
  trunk(b, x, z, cy, Math.max(0.14, r * 0.08));
  const shade = shadeOf(seed);
  b.add('tree-leaf', canopy(r, ry, seed, det, 6, 0.24), T(x - sx * 0.25, cy, z - sz * 0.25, rot), { ao: 'tree', shade });
  b.add('tree-leaf', canopy(r * 0.66, ry * 0.68, seed + 11, det, 4), T(x + sx, bottom + ry * 0.72, z + sz, -rot), { ao: 'tree', shade: shade * 0.97 });
}

/** Slim cypress / poplar: a soft column with a rounded top (never a pointy cone). */
export function treeCone(b: MeshBuilder, x: number, z: number, o: TreeOpts = {}) {
  const h = o.h ?? 9,
    r = o.r ?? h * 0.14,
    seed = o.seed ?? Math.round(x * 3 + z * 7);
  const segs = (o.detail ?? 1) >= 2 ? 14 : 9;
  trunk(b, x, z, h * 0.2, Math.max(0.1, r * 0.12));
  const prof: P2[] = [];
  const y0 = h * 0.08;
  const n = 8;
  for (let i = 0; i <= n; i++) {
    const t = i / n; // 0 bottom .. 1 top
    // fat lower third, gentle taper, rounded cap
    const rr = r * Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.94)), 0.55) * (1 - t * 0.3);
    prof.push([Math.max(0, i === n ? 0 : rr), y0 + Math.pow(t, 0.92) * (h - y0)]);
  }
  prof.unshift([0, y0]);
  b.add('tree-leaf', revolve(prof, segs, { crease: 80 }), T(x, 0, z, seed), { ao: 'tree', shade: shadeOf(seed) });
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
  treeRound(b, x, z, { h: 4.4, detail, seed: Math.round(x * 3 + z) });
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

/** Low shrub clump: two soft clustered blobs. */
export function bush(b: MeshBuilder, x: number, z: number, detail = 2) {
  const seed = Math.round(x * 5 + z * 3);
  b.add('tree-leaf', canopy(1.3, 0.85, seed, detail, 5, 0.3), T(x, 0.7, z), { ao: 'tree', shade: shadeOf(seed) });
  b.add('tree-leaf', canopy(0.9, 0.6, seed + 3, 1, 4, 0.3), T(x + 1.2, 0.5, z + 0.4), { ao: 'tree', shade: shadeOf(seed) * 0.96 });
}
