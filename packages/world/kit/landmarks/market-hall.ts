// Market hall (Personal, downtown SLO): a long Ferry-Building-like hall with a
// ground-floor arcade, paired upper windows, a slate gable roof with a glass
// clerestory, end pavilions and a slim clock tower; a market plaza in front.
import { MeshBuilder, T, TR } from '../lib/builder';
import { box, cbox, cyl, flat, gable, hipRoof, roundedRectPath, type P2 } from '../lib/geom';
import { archWall } from '../lib/buildings';
import { bench, lamp, planterTree, stall, treeRound, umbrella } from '../lib/props';
import * as THREE from 'three';

export function buildMarketHall() {
  const b = new MeshBuilder();
  const L = 92,
    D = 24,
    H1 = 6.5, // arcade floor
    H = 12; // eave
  const zf = D / 2;

  // ---------- main hall body ----------
  b.add('offwhite', box(L, H, D - 1.2, 0.2, 2), T(0, 0, -0.6));
  // front arcade facade (arched openings) + glass recessed behind
  const nA = 15;
  b.add('offwhite', archWall(L, H1, 0.9, nA, 3.6, 5.2, 0.35), T(0, 0, zf - 0.45));
  b.add('glass', box(L - 1, 5.4, 0.1), T(0, 0.3, zf - 1.6));
  b.add('window-lit', box(L * 0.3, 2.6, 0.12), T(-L * 0.18, 0.4, zf - 1.55));
  b.add('concrete', box(L, 0.35, 2.2), T(0, 0, zf - 1.0), { ao: 'flat' });
  // arch keystones/trim: thin white band at springing + cornices
  b.add('white', box(L + 0.3, 0.45, 1.1, 0.12, 1), T(0, H1, zf - 0.45));
  b.add('white', box(L + 0.5, 0.5, D + 0.1, 0.15, 2), T(0, H - 0.5, -0.4));
  // upper floor: paired windows between pilasters
  const step = L / nA;
  for (let i = 0; i < nA; i++) {
    const x = -L / 2 + step * (i + 0.5);
    for (const dx of [-0.75, 0.75]) b.add(i % 4 === 1 ? 'window-lit' : 'glass', box(1.1, 2.6, 0.12), T(x + dx, H1 + 1.4, zf - 0.6));
    b.add('white', box(0.5, H - H1 - 1.0, 0.25), T(-L / 2 + step * i, H1 + 0.45, zf - 0.5));
  }
  // back face windows (simple band)
  b.add('glass', box(L - 6, 2.4, 0.12), T(0, H1 + 1.4, -zf + 0.55));

  // ---------- roof: slate gable + glass clerestory monitor ----------
  b.add('roof', gable(L, D, 5.5, 0.8), T(0, H, -0.6));
  const mon = 5;
  b.add('glass', box(L - 10, 1.6, mon), T(0, H + 5.5 * (1 - mon / D) - 0.6, -0.6));
  b.add('roof', gable(L - 9, mon + 0.2, 1.4, 0.5), T(0, H + 5.5 * (1 - mon / D) + 1.0, -0.6));

  // ---------- end pavilions ----------
  for (const s of [-1, 1]) {
    const x = s * (L / 2 + 4);
    b.add('offwhite', box(10, H + 2, D + 3, 0.25, 2), T(x, 0, 0));
    b.add('white', box(10.5, 0.5, D + 3.5, 0.15, 2), T(x, H + 1.5, 0));
    b.add('roof', hipRoof(10, D + 3, 4, 0.5, 0.3), T(x, H + 2, 0));
    b.add('offwhite', archWall(8, H1, 0.6, 1, 3.8, 5.6, 0.35), T(x, 0, zf + 1.6));
    b.add('glass', box(3.6, 5.2, 0.1), T(x, 0.35, zf + 1.0));
    for (const dx of [-2.2, 0, 2.2]) b.add('glass', box(1.2, 2.6, 0.12), T(x + dx, H1 + 1.6, zf + 1.55));
  }

  // ---------- clock tower (center front) ----------
  const TW = 8.5,
    TX = 0,
    TZ = zf - 2;
  b.add('offwhite', box(TW, 30, TW, 0.25, 2), T(TX, 0, TZ));
  // vertical recessed window strips on the shaft
  for (const [rx, rz, ry] of [
    [0, TW / 2, 0],
    [TW / 2, 0, Math.PI / 2],
    [-TW / 2, 0, -Math.PI / 2],
  ] as [number, number, number][]) {
    b.at(TX + rx, 0, TZ + rz, ry, () => {
      for (const dx of [-1.6, 0, 1.6]) b.add('glass', box(0.8, 9, 0.12), T(dx, H + 2.5, 0));
      b.add('white', box(TW + 0.3, 0.45, 0.4, 0.1, 1), T(0, H + 0.4, 0));
    });
  }
  // clock stage: slightly wider band with four faces
  b.add('white', box(TW + 1.2, 6, TW + 1.2, 0.3, 2), T(TX, 30, TZ));
  for (let k = 0; k < 4; k++) {
    const ry = (k * Math.PI) / 2;
    b.at(TX, 33, TZ, ry, () => {
      const zz = (TW + 1.2) / 2 + 0.05;
      b.add('paint-white', cyl(2.1, 2.1, 0.12, 32), TR(0, 0, zz, Math.PI / 2, 0, 0));
      b.add('metal', new THREE.TorusGeometry(2.15, 0.12, 6, 32), T(0, 0, zz + 0.06));
      b.add('rubber', cbox(0.16, 1.5, 0.06), TR(0.35, 0.55, zz + 0.12, 0, 0, -0.6));
      b.add('rubber', cbox(0.14, 1.0, 0.06), TR(-0.4, 0.2, zz + 0.12, 0, 0, 1.1));
    });
  }
  // belfry: open arches, then a slim pyramid cap + flagpole
  b.add('offwhite', box(TW - 1.6, 5, TW - 1.6, 0.2, 2), T(TX, 36, TZ));
  for (let k = 0; k < 4; k++) {
    const ry = (k * Math.PI) / 2;
    b.at(TX, 36, TZ, ry, () => b.add('glass', box(2.2, 3.2, 0.12), T(0, 0.8, (TW - 1.6) / 2)));
  }
  b.add('white', box(TW - 0.8, 0.5, TW - 0.8, 0.15, 2), T(TX, 41, TZ));
  const pyr = new THREE.ConeGeometry((TW - 1.2) * 0.72, 6, 4, 1);
  pyr.rotateY(Math.PI / 4);
  pyr.translate(0, 3, 0);
  b.add('roof', pyr, T(TX, 41.5, TZ));
  b.add('metal', cyl(0.07, 0.07, 4, 6), T(TX, 47.5, TZ));

  // ---------- plaza: paving, market stalls, trees, benches ----------
  b.ao = 'flat';
  b.add('concrete', flat(roundedRectPath(L + 30, 30, 6, 6).map(([x, z]) => [x, z + zf + 14] as P2), 0.08));
  b.add('sand', flat(roundedRectPath(L - 10, 14, 4, 4).map(([x, z]) => [x, z + zf + 13] as P2), 0.16));
  b.ao = 'height';
  for (let i = 0; i < 9; i++) stall(b, -36 + i * 9, zf + 12, 0, i % 3 === 1 ? 'offwhite' : 'white');
  for (let i = 0; i < 6; i++) umbrella(b, -30 + i * 12, zf + 20, 1.6, i % 2 ? 'white' : 'offwhite');
  for (let i = 0; i < 8; i++) planterTree(b, -49 + i * 14, zf + 25.5, 1);
  for (let i = 0; i < 5; i++) bench(b, -36 + i * 18, zf + 4, Math.PI);
  for (const x of [-56, -28, 0, 28, 56]) lamp(b, x, zf + 5, 4.5);
  for (const [x, z] of [
    [-64, -6],
    [-62, 8],
    [64, -6],
    [62, 8],
    [-40, -20],
    [-20, -21],
    [20, -21],
    [40, -20],
  ] as P2[])
    treeRound(b, x, z, { h: 8.5, detail: 1, seed: Math.round(x + z) });
  return b.build('market-hall');
}
