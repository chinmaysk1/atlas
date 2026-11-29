// Test model for the signature-element check (UI4 models): "Casino runs" the way an agent should now build it.
// ONE literal hero, a giant red / black / green roulette wheel with a gold rim, tilted toward the camera on a
// plinth; the casino hall behind it stays white, off-white and glass. Used by the offline build + self-check
// tests and as the worked example for the assets prompt.
import { MeshBuilder, T, TR, bench, box, cyl, lamp, planterTree, sphere, treeRound } from '@atlas/world/kit';

// European wheel, clockwise from the zero (the real order is not needed; the colors alternate)
const POCKETS = 37;

export default function build() {
  const b = new MeshBuilder();

  // pad: concrete plaza, a lawn strip behind the hall
  b.add('concrete', box(58, 0.16, 46, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('grass', box(54, 0.06, 6, 0.3, 1), T(0, 0.16, -19), { ao: 'flat' });

  // the casino hall: a wide white block with glass bands, a lit entrance and a white canopy
  const W = 30, D = 12;
  b.add('white', box(W, 0.9, D, 0.25, 2), T(0, 0.16, -10));
  b.add('glass', box(W - 2, 2.6, D + 0.1), T(0, 1.1, -10));
  b.add('white', box(W, 0.7, D, 0.25, 2), T(0, 3.8, -10));
  b.add('glass', box(W - 2, 2.2, D + 0.1), T(0, 4.5, -10));
  b.add('white', box(W, 0.7, D, 0.25, 2), T(0, 6.8, -10));
  b.add('offwhite', box(W - 6, 1.6, D - 3, 0.25, 2), T(0, 7.5, -10));
  for (let i = 0; i <= 10; i++) b.add('white', box(0.22, 2.7, 0.3, 0.05, 1), T(-W / 2 + 1 + (i * (W - 2)) / 10, 1.05, -10 + D / 2 + 0.05));
  for (let i = 0; i < 4; i++) b.add('window-lit', box(3.4, 2.2, 0.16), T(-9 + i * 6, 4.5, -10 + D / 2 + 0.07));
  b.add('window-lit', box(5, 2.5, 0.2), T(0, 1.1, -10 + D / 2 + 0.12));
  b.add('white', box(9, 0.3, 4, 0.1, 1), T(0, 3.4, -10 + D / 2 + 1.7));
  for (const sx of [-4, 4]) b.add('white', box(0.4, 3.3, 0.4, 0.1, 1), T(sx, 0.16, -10 + D / 2 + 3.4));

  // the hero: a giant roulette wheel on a plinth, tilted toward the camera (front = +Z)
  const R = 9.4; // outer radius of the gold rim
  b.add('offwhite', cyl(3.4, 4.2, 2.4, 40), T(0, 0.16, 8));
  b.add('white', cyl(4.6, 4.8, 0.4, 40), T(0, 0.16, 8));
  b.push(TR(0, 5.4, 8, 0.55, 0, 0));
  b.add('sig-gold', cyl(R, R, 0.6, 96), T(0, 0, 0));
  b.add('sig-black', cyl(R - 0.9, R - 0.9, 0.9, 96), T(0, 0, 0));
  const rMid = 7.2;
  for (let i = 0; i < POCKETS; i++) {
    const a = (i / POCKETS) * Math.PI * 2;
    const mat = i === 0 ? 'sig-green' : i % 2 ? 'sig-red' : 'sig-black';
    b.add(mat, box(1.22, 0.5, 3.0, 0.08, 1), T(Math.sin(a) * rMid, 0.9, Math.cos(a) * rMid, a));
  }
  b.add('sig-black', cyl(4.9, 5.1, 1.1, 64), T(0, 0.5, 0));
  b.add('sig-gold', cyl(4.4, 4.6, 0.25, 64), T(0, 1.55, 0));
  b.add('sig-red', cyl(3.4, 3.7, 0.3, 64), T(0, 1.7, 0));
  b.add('sig-gold', cyl(1.5, 2.0, 1.1, 32), T(0, 1.9, 0));
  b.add('sig-gold', sphere(0.9, 2), T(0, 3.1, 0));
  for (let k = 0; k < 4; k++) b.add('sig-gold', box(0.5, 0.35, 3.4, 0.1, 1), T(Math.sin((k * Math.PI) / 2) * 3.3, 1.95, Math.cos((k * Math.PI) / 2) * 3.3, (k * Math.PI) / 2));
  b.add('white', sphere(0.5, 2), T(Math.sin(2.1) * rMid, 1.4, Math.cos(2.1) * rMid));
  b.pop();

  // forecourt: benches, lamps, planters, a row of small trees at the back
  bench(b, -19, 4, Math.PI / 2);
  bench(b, 19, 4, -Math.PI / 2);
  lamp(b, -14, 14);
  lamp(b, 14, 14);
  planterTree(b, -22, -2);
  planterTree(b, 22, -2);
  for (const [x, s] of [[-18, 1], [-9, 2], [0, 3], [9, 4], [18, 5]] as const) treeRound(b, x, -19, { h: 5.6, detail: 1, seed: s });
  return b.build('casino');
}

