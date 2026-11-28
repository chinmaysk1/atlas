// Kit v1 pieces for new places (P3): a shop front, a trailhead sign and a small library. House style
// (STYLE.md): soft whites, light-blue glass, muted materials, gentle bevels; each sits on its own pad.
import * as THREE from 'three';
import { MeshBuilder, T } from './lib/builder';
import { box, cyl, gable, hipRoof } from './lib/geom';
import { bench, bush, lamp, planterTree, treeCone, treeOak, treeRound, umbrella } from './lib/props';

/** Shop front (groceries, shops): a corner grocery with an awning, glass front, crates and a sign band. ~22 x 16 m. */
export function buildShopFront() {
  const b = new MeshBuilder();
  const W = 16, D = 10, H = 6.2;
  b.add('concrete', box(22, 0.18, 16, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('offwhite', box(W, H, D, 0.2, 2), T(0, 0.18, -1.5));
  // glass shop front with mullions, door
  b.add('window-lit', box(W - 2.2, 3.2, 0.12), T(0, 0.6, D / 2 - 1.42));
  for (let i = 0; i <= 5; i++) b.add('white', box(0.18, 3.3, 0.22), T(-W / 2 + 1.1 + (i * (W - 2.2)) / 5, 0.55, D / 2 - 1.38));
  b.add('white', box(W - 1.8, 0.3, 0.3, 0.06, 1), T(0, 3.8, D / 2 - 1.4));
  // sign band and awning (accent stripes)
  b.add('white', box(W + 0.2, 1.1, 0.35, 0.08, 1), T(0, 4.3, D / 2 - 1.3));
  b.add('accent', box(6, 0.5, 0.06), T(0, 4.6, D / 2 - 1.1));
  const aw = new THREE.BoxGeometry(W - 1, 0.12, 2.2);
  aw.rotateX(-0.28);
  for (let i = 0; i < 6; i++) b.add(i % 2 ? 'white' : 'accent', new THREE.BoxGeometry((W - 1) / 6, 0.12, 2.2).rotateX(-0.28), T(-W / 2 + 0.5 + ((W - 1) / 6) * (i + 0.5), 3.55, D / 2 - 0.25));
  aw.dispose();
  // flat roof with parapet and a rooftop unit
  b.add('white', box(W + 0.3, 0.5, D + 0.3, 0.1, 1), T(0, H + 0.18, -1.5));
  b.add('metal', box(2.4, 1.1, 1.6, 0.15, 1), T(3.5, H + 0.68, -3));
  // produce crates out front
  for (let i = 0; i < 4; i++) {
    const x = -5.5 + i * 1.6;
    b.add('wood', box(1.3, 0.7, 0.9, 0.05, 1), T(x, 0.18, D / 2 + 0.6));
    b.add(i % 2 ? 'tree-leaf' : 'curb-red', box(1.1, 0.25, 0.7, 0.12, 1), T(x, 0.88, D / 2 + 0.6));
  }
  umbrella(b, 5.5, 5.8, 1.5, 'white');
  bench(b, 4.6, 6.8);
  planterTree(b, -9.2, 5.6);
  planterTree(b, 9.2, 5.6);
  lamp(b, -7.4, 7.2);
  return b.build('shop-front');
}

/** Trailhead sign (outdoors): a timber sign frame with a map board, a bench and pines. ~14 x 10 m. */
export function buildTrailheadSign() {
  const b = new MeshBuilder();
  b.add('sand', box(10, 0.12, 6, 0.6, 2), T(0, 0, 0), { ao: 'flat' });
  // two posts and a gable-roofed sign
  for (const x of [-1.9, 1.9]) b.add('wood', box(0.32, 3.1, 0.32, 0.06, 1), T(x, 0.12, 0));
  b.add('white', box(3.4, 1.9, 0.14, 0.06, 1), T(0, 1.05, 0));
  b.add('accent', box(3.0, 0.32, 0.16), T(0, 2.55, 0.01));
  b.add('grass', box(1.4, 1.0, 0.16, 0.04, 1), T(-0.7, 1.3, 0.02));
  b.add('water', box(0.9, 0.5, 0.16, 0.04, 1), T(0.9, 1.6, 0.02));
  b.add('roof', gable(4.4, 1.2, 0.6, 0.3), T(0, 3.2, 0));
  bench(b, 3.2, 1.6, -0.4);
  // a few boulders and pines around
  for (const [x, z, r] of [
    [-3.8, 1.4, 0.55],
    [-4.4, -0.8, 0.4],
    [4.3, -1.2, 0.5],
  ] as const)
    b.add('concrete', new THREE.IcosahedronGeometry(r, 0).scale(1.2, 0.8, 1), T(x, r * 0.5, z));
  treeCone(b, -5.6, -2.4, { h: 7.5, detail: 1, seed: 7 });
  treeCone(b, 5.4, -3.0, { h: 8.5, detail: 1, seed: 9 });
  treeCone(b, -6.2, 2.6, { h: 6.2, detail: 1, seed: 11 });
  bush(b, 2.6, -2.4, 1);
  return b.build('trailhead-sign');
}

/** Library (reading): a small civic library with a colonnade, hip roof and a lawn. ~30 x 22 m. */
export function buildLibrary() {
  const b = new MeshBuilder();
  const W = 22, D = 13, H = 7.5;
  b.add('concrete', box(30, 0.2, 22, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('grass', box(26, 0.06, 6, 0.3, 1), T(0, 0.2, 7.2), { ao: 'flat' });
  b.add('offwhite', box(W, H, D, 0.2, 2), T(0, 0.2, -2));
  // tall windows between pilasters, front and back
  for (let i = 0; i < 7; i++) {
    const x = -W / 2 + 1.6 + (i * (W - 3.2)) / 6;
    b.add(i === 3 ? 'window-lit' : 'glass', box(1.5, 4.4, 0.12), T(x, 1.4, D / 2 - 2.04));
    b.add('glass', box(1.5, 4.4, 0.12), T(x, 1.4, -D / 2 - 1.96));
  }
  // portico: steps, columns, pediment
  b.add('white', box(9, 0.3, 3.2, 0.05, 1), T(0, 0.2, D / 2 - 0.4));
  b.add('white', box(8, 0.3, 2.6, 0.05, 1), T(0, 0.5, D / 2 - 0.6));
  for (let i = 0; i < 4; i++) b.add('white', cyl(0.32, 0.36, 5.6, 14), T(-3 + i * 2, 0.8, D / 2 + 0.3));
  b.add('white', box(8.6, 0.7, 3.4, 0.1, 1), T(0, 6.4, D / 2 - 0.4));
  b.add('white', gable(3.4, 8.6, 1.4, 0.2), T(0, 7.1, D / 2 - 0.4, Math.PI / 2));
  b.add('white', box(W + 0.4, 0.5, D + 0.4, 0.12, 1), T(0, H + 0.2, -2));
  b.add('roof', hipRoof(W, D, 3.2, 0.6, 0.3), T(0, H + 0.7, -2));
  treeOak(b, -12, 6.5, { h: 7, detail: 1, seed: 5 });
  treeRound(b, 12, 6.8, { h: 6, detail: 1, seed: 6 });
  bench(b, -5.5, 8.6);
  bench(b, 5.5, 8.6);
  lamp(b, -8.5, 9.2);
  lamp(b, 8.5, 9.2);
  return b.build('library');
}
