// Cal Poly campus core: a long quad lawn with crossing paths and a fountain,
// a big banded library on the north side, arcaded clay-roof halls east and
// west, a glassy student union south, and tree-lined walks.
import { MeshBuilder, T } from '../lib/builder';
import { box, circlePath, cyl, flat, revolve, ribbon, rng, roundedRectPath, type P2 } from '../lib/geom';
import { ribbonBlock, stuccoHall } from '../lib/buildings';
import { bench, lamp, treeCone, treeOak, treeRound, umbrella } from '../lib/props';

export function buildCalPolyCampus() {
  const b = new MeshBuilder();
  const LW = 104,
    LD = 58; // quad lawn

  // ---------- ground: hardscape, lawn, paths ----------
  b.ao = 'flat';
  b.add('concrete', flat(roundedRectPath(LW + 22, LD + 22, 10, 6), 0.08));
  b.add('grass', flat(roundedRectPath(LW, LD, 6, 6), 0.16));
  // diagonal walks + center plaza with fountain
  const diag = (a: P2, c: P2) => b.add('concrete', ribbon([a, c], 4, 0.24, false));
  diag([-LW / 2 + 3, -LD / 2 + 3], [LW / 2 - 3, LD / 2 - 3]);
  diag([-LW / 2 + 3, LD / 2 - 3], [LW / 2 - 3, -LD / 2 + 3]);
  b.add('concrete', ribbon([[-LW / 2 + 1, 0], [LW / 2 - 1, 0]], 3.5, 0.24, false));
  b.add('concrete', flat(circlePath(11, 48), 0.26));
  b.add('water', flat(circlePath(5.2, 40), 0.42));
  // walks to the library, union and side buildings
  b.add('concrete', flat(roundedRectPath(34, 26, 3, 4).map(([x, z]) => [x, z - 46] as P2), 0.12));
  b.add('concrete', flat(roundedRectPath(44, 20, 3, 4).map(([x, z]) => [x, z + 47] as P2), 0.12));
  b.add('concrete', ribbon([[-LW / 2 - 11, -60], [-LW / 2 - 11, 60]], 5, 0.14, false));
  b.add('concrete', ribbon([[LW / 2 + 11, -60], [LW / 2 + 11, 60]], 5, 0.14, false));
  b.ao = 'height';
  // fountain rim
  b.add('white', revolve([[5.2, 0], [6, 0], [6, 0.55], [5.6, 0.6], [5.2, 0.5]], 40, { crease: 40 }));
  b.add('white', cyl(0.5, 0.7, 1.6, 16), T(0, 0, 0));

  // ---------- buildings ----------
  // Library (north): long, five floors of white bands and glass, with a glass entry hall
  ribbonBlock(b, { x: 0, z: -72, w: 88, d: 34, floors: 2, floorH: 4.6, seed: 11, fin: 3.4, band: 1.0 });
  ribbonBlock(b, { x: 0, y: 9.9, z: -76, w: 70, d: 24, floors: 3, floorH: 4.1, seed: 12, fin: 3.0, band: 1.0, litShare: 0.25 });
  b.add('glass', box(22, 7.5, 7, 0.1, 1), T(0, 0, -51.5));
  b.add('white', box(25, 0.6, 9, 0.2, 2), T(0, 7.5, -51.5));
  for (const sx of [-11, -5.5, 0, 5.5, 11]) b.add('white', box(0.35, 7.5, 0.35), T(sx, 0, -48.2));
  // West hall: three floors, arcade facing the lawn, clay hip roof
  stuccoHall(b, { x: -84, z: 0, w: 70, d: 17, floors: 3, rotY: Math.PI / 2, arcade: true, seed: 21 });
  // East hall: two floors, arcade, clay roof
  stuccoHall(b, { x: 84, z: 2, w: 66, d: 16, floors: 2, rotY: -Math.PI / 2, arcade: true, seed: 22, floorH: 4.2 });
  // Student union (south): glassy, three floors, terrace
  ribbonBlock(b, { x: 0, z: 74, w: 58, d: 24, floors: 3, floorH: 4.4, rotY: Math.PI, seed: 31, fin: 2.8, band: 0.7, litShare: 0.25 });
  // Science center (north-east): four floors
  ribbonBlock(b, { x: 92, z: -76, w: 36, d: 26, floors: 4, seed: 41, fin: 3, band: 0.6 });
  // Older hall (north-west), clay roof
  stuccoHall(b, { x: -92, z: -74, w: 34, d: 18, floors: 2, seed: 51 });
  // Lab hall (south-west)
  ribbonBlock(b, { x: -90, z: 74, w: 32, d: 22, floors: 3, seed: 61, fin: 2.6 });
  // Small hall (south-east), clay roof
  stuccoHall(b, { x: 92, z: 76, w: 30, d: 18, floors: 2, seed: 71, rotY: Math.PI });

  // union terrace umbrellas + benches around the lawn
  for (let i = 0; i < 5; i++) umbrella(b, -16 + i * 8, 51, 1.7, 'white');
  for (const [x, z, r] of [
    [-30, -LD / 2 - 3, 0],
    [30, -LD / 2 - 3, 0],
    [-30, LD / 2 + 3, Math.PI],
    [30, LD / 2 + 3, Math.PI],
  ] as [number, number, number][])
    bench(b, x, z, r);

  // ---------- trees ----------
  const rand = rng(5);
  // allées along the long sides of the lawn
  for (let z = -LD / 2 + 2; z <= LD / 2 - 2; z += 9.5) {
    treeRound(b, -LW / 2 - 4.5, z, { h: 5.6 + rand() * 0.8, detail: 1, seed: Math.round(z) + 50 });
    treeRound(b, LW / 2 + 4.5, z, { h: 5.6 + rand() * 0.8, detail: 1, seed: Math.round(z) + 90 });
  }
  // shade oaks on the lawn corners
  for (const [x, z] of [
    [-36, -18],
    [36, -18],
    [-36, 18],
    [36, 18],
    [-14, 16],
    [16, -16],
  ] as P2[])
    treeOak(b, x, z, { h: 7.5 + rand() * 1.5, detail: 1, seed: Math.round(x * z) });
  // tall eucalyptus/cypress accents around the library and halls
  for (const [x, z] of [
    [-50, -56],
    [-46, -60],
    [50, -56],
    [55, -60],
    [-60, 62],
    [62, 60],
    [-112, -40],
    [-112, 30],
    [114, -38],
    [114, 34],
  ] as P2[])
    treeCone(b, x, z, { h: 10 + rand() * 3, detail: 1 });
  // loose perimeter trees
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2;
    const x = Math.cos(a) * 128,
      z = Math.sin(a) * 104;
    if (Math.abs(x) < 70 && Math.abs(z) > 80) continue;
    treeRound(b, x + (rand() - 0.5) * 6, z + (rand() - 0.5) * 6, { h: 5 + rand() * 1.8, detail: 1, seed: i + 200 });
  }
  for (const [x, z] of [
    [-20, -40],
    [20, -40],
    [-24, 40],
    [24, 40],
  ] as P2[])
    lamp(b, x, z, 4.5);
  return b.build('calpoly-campus');
}
