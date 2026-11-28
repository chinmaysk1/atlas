// Sample custom model (the P5 gate's example: "Spicy miso ramen recipe" → a Kitchen place). Written the
// way the asset agent is asked to write one: kit helpers only, house style, ≤ 15k triangles. Used by the
// offline build + self-check test, and as a worked example in the assets prompt.
import { MeshBuilder, T, bench, box, cyl, gable, lamp, planterTree, treeRound } from '@atlas/world/kit';

export default function build() {
  const b = new MeshBuilder();
  const W = 18, D = 12, H1 = 4.4, H2 = 3.9;

  // pad: concrete forecourt with a lawn strip at the back
  b.add('concrete', box(30, 0.16, 24, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('grass', box(28, 0.06, 5, 0.3, 1), T(0, 0.16, -9), { ao: 'flat' });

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

  // the one accent: a fabric awning over the counter, plus a sign band
  b.add('accent', box(W - 1.2, 0.14, 2.0, 0.05, 1).rotateX(-0.22), T(0, 3.55, D / 2 - 0.3));
  b.add('white', box(9, 0.9, 0.3, 0.08, 1), T(-1.5, 4.0, D / 2 - 1.25));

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
