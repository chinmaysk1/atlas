// Sample custom model (the P5 gate's example: "Spicy miso ramen recipe" → a Kitchen place). Written the
// way the asset agent is asked to write one: kit helpers only, house style, ≤ 16k triangles, ONE literal
// signature element (a giant red ramen bowl with gold noodles) on a white and glass building. Used by the
// offline build + self-check test, and as a worked example in the assets prompt.
import { MeshBuilder, T, bench, box, cyl, gable, lamp, planterTree, revolve, sphere, treeRound } from '@atlas/world/kit';

export default function build() {
  const b = new MeshBuilder();
  const W = 18, D = 12, H1 = 4.4, H2 = 3.9;

  // pad: concrete forecourt with a lawn strip at the back
  b.add('concrete', box(44, 0.16, 36, 0.05, 1), T(0, 0, 3), { ao: 'flat' });
  b.add('grass', box(40, 0.06, 5, 0.3, 1), T(0, 0.16, -10), { ao: 'flat' });

  // ground floor: offwhite walls, a full-width glass shop front with slim white mullions
  b.add('offwhite', box(W, H1, D, 0.25, 2), T(0, 0.16, -1.5));
  b.add('glass', box(W - 2.4, 3.0, 0.14), T(-0.6, 0.6, D / 2 - 1.43));
  b.add('window-lit', box(3.2, 3.0, 0.16), T(5.4, 0.6, D / 2 - 1.42));
  for (let i = 0; i <= 6; i++) b.add('white', box(0.2, 3.1, 0.24), T(-W / 2 + 1.2 + (i * (W - 2.4)) / 6, 0.55, D / 2 - 1.38));
  b.add('offwhite', box(1.6, 2.6, 0.2, 0.05, 1), T(-6.6, 0.16, D / 2 - 1.3)); // door

  // upper floor set back, with a ribbon of glass between white bands
  b.add('white', box(W + 0.4, 0.5, D + 0.4, 0.15, 1), T(0, H1 + 0.16, -1.5));
  b.add('offwhite', box(W - 2, H2, D - 1.5, 0.25, 2), T(0, H1 + 0.66, -2.2));
  b.add('glass', box(W - 3.2, 1.5, 0.12), T(0, H1 + 1.7, D / 2 - 2.95));
  b.add('window-lit', box(3.0, 1.5, 0.14), T(-4.2, H1 + 1.7, D / 2 - 2.94));
  for (const x of [-6, -2, 2, 6]) b.add('white', box(0.2, 1.6, 0.2), T(x, H1 + 1.65, D / 2 - 2.9));

  // low gable roof over the upper floor, parapet band, a stainless kitchen vent
  b.add('white', box(W - 1.6, 0.45, D - 1.1, 0.12, 1), T(0, H1 + H2 + 0.66, -2.2));
  b.add('roof', gable(W - 2, D - 1.5, 1.8, 0.5), T(0, H1 + H2 + 1.1, -2.2));
  b.add('metal', cyl(0.45, 0.5, 2.6, 24), T(5.5, H1 + H2 + 0.9, -5.2));
  b.add('metal', cyl(0.75, 0.6, 0.35, 24), T(5.5, H1 + H2 + 3.5, -5.2));

  // the white awning over the counter, plus a sign band (no accent: the bowl is the only bold thing)
  b.add('white', box(W - 1.2, 0.14, 2.0, 0.05, 1).rotateX(-0.22), T(0, 3.55, D / 2 - 0.3));
  b.add('white', box(9, 0.9, 0.3, 0.08, 1), T(-1.5, 4.0, D / 2 - 1.25));

  // the signature element: a giant ramen bowl on the forecourt (red bowl, gold noodles, egg, scallions, chopsticks)
  const bx = 0, bz = 12.5;
  b.add('sig-red', revolve([[0, 0.2], [2.4, 0.16], [3.8, 0.9], [5.0, 2.4], [5.6, 3.8], [5.35, 3.95], [4.7, 3.2], [0, 3.2]], 64, { crease: 70 }), T(bx, 0, bz));
  b.add('white', cyl(2.8, 3.2, 0.3, 40), T(bx, 0, bz)); // saucer foot
  b.add('sig-gold', cyl(4.9, 4.5, 0.5, 48), T(bx, 3.0, bz)); // noodles
  for (const [a, r] of [[0.3, 2.9], [2.0, 3.1], [3.8, 2.7], [5.2, 3.0]] as const) b.add('sig-gold', sphere(1.15, 1), T(bx + Math.cos(a) * r, 3.7, bz + Math.sin(a) * r, 0, [1, 0.5, 1])); // noodle folds
  for (const [x, z] of [[-1.6, 0.8], [1.6, -0.6]] as const) {
    b.add('white', sphere(1.15, 2), T(bx + x, 3.75, bz + z, 0, [1.1, 0.7, 0.9]));
    b.add('sig-orange', sphere(0.62, 1), T(bx + x, 4.15, bz + z, 0, [1, 0.75, 1]));
  }
  for (let i = 0; i < 9; i++) b.add('sig-green', cyl(0.28, 0.28, 0.14, 8), T(bx + Math.cos(i * 1.4) * 1.1, 3.95, bz + Math.sin(i * 1.4) * 1.5));
  for (const dz of [-0.35, 0.35]) b.add('sig-black', box(9.2, 0.18, 0.18, 0.04, 1), T(bx + 0.6, 4.6 + dz * 0.5, bz - 2.4 + dz * 3, 0.5, 1)); // chopsticks

  // forecourt: two benches, lamps, planter trees, a row of street trees
  bench(b, -3, 7.6);
  bench(b, 3, 7.6);
  lamp(b, -12, 9);
  lamp(b, 12, 9);
  planterTree(b, -11, 4.8);
  planterTree(b, 11, 4.8);
  for (const [x, s] of [[-9, 1], [0, 2], [9, 3]] as const) treeRound(b, x, -10.2, { h: 5.6, detail: 1, seed: s });
  return b.build('ramen-kitchen');
}
