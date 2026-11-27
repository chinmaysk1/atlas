// Stadium bowl (Spanos-like): a squircle bowl of raked stands that is tall on
// the sides and low behind the end zones, a striped turf field, a main west
// grandstand with a glass press box under a floating roof, light towers and a
// scoreboard. Long axis = Z (north-south, like Spanos). Main stand = west (-X).
import { MeshBuilder, T, TR } from '../lib/builder';
import { box, cbox, cyl, flat, ribbon, roundedRectPath, superellipsePath, sweep, type P2 } from '../lib/geom';
import { treeRound } from '../lib/props';

export function buildStadiumBowl() {
  const b = new MeshBuilder();
  const FW = 64,
    FL = 118; // turf area (x, z)

  // ---------- field ----------
  b.ao = 'flat';
  b.add('turf', flat(superellipsePath(FW / 2 + 7.6, FL / 2 + 8.6, 3.2, 120), 0.1));
  const yd = 0.9144;
  // sidelines, end lines, yard lines
  const L = 100 * yd,
    EZ = 10 * yd,
    W = 53.3 * yd;
  const line = (x: number, z: number, w: number, d: number) => b.add('paint-white', box(w, 0.02, d), T(x, 0.22, z));
  line(-W / 2, 0, 0.25, L + 2 * EZ);
  line(W / 2, 0, 0.25, L + 2 * EZ);
  for (const s of [-1, 1]) {
    line(0, s * (L / 2 + EZ), W, 0.25);
    line(0, s * (L / 2), W, 0.25);
  }
  for (let i = -4; i <= 4; i++) line(0, i * 10 * yd, W, 0.15);
  // goal posts
  b.ao = 'height';
  for (const s of [-1, 1]) {
    const z = s * (L / 2 + EZ + 0.5);
    b.add('paint-white', cyl(0.12, 0.12, 3, 8), T(0, 0, z));
    b.add('paint-white', cbox(5.6, 0.18, 0.18), T(0, 3, z));
    for (const sx of [-2.8, 2.8]) b.add('paint-white', cyl(0.08, 0.08, 9, 8), T(sx, 3, z));
  }

  // ---------- bowl ----------
  const path = superellipsePath(FW / 2 + 8, FL / 2 + 9, 3.2, 160);
  const steps = 12,
    run = 1.5,
    rise = 0.75;
  const prof: P2[] = [[0, 0]];
  prof.push([0, 1.3]); // field wall
  for (let i = 0; i < steps; i++) {
    const u = i * run,
      v = 1.3 + i * rise;
    prof.push([u + 0.0, v + rise]);
    prof.push([u + run, v + rise]);
  }
  const top = 1.3 + steps * rise;
  const outer = steps * run;
  prof.push([outer + 0.6, top + 0.9]);
  // height profile: sides tall, ends low (cos^2 on angle around the bowl)
  const n = path.length;
  const scale = (i: number) => {
    const a = (i / n) * Math.PI * 2;
    const side = Math.abs(Math.cos(a)); // 1 on east/west sides
    return 0.42 + 0.58 * Math.pow(side, 1.6);
  };
  b.add('concrete', sweep(prof, path, { closed: true, crease: 30, scaleV: scale }));
  // outer shell: white facade wall + soft top lip
  const shell: P2[] = [
    [outer + 0.6, 0],
    [outer + 0.6, top + 0.9],
    [outer - 0.2, top + 1.3],
    [outer - 0.6, top + 0.9],
  ];
  b.add('white', sweep(shell, path, { closed: true, crease: 40, scaleV: scale }));
  // vomitory openings hint: a dark band around the concourse level
  b.add('rubber', sweep([[outer + 0.62, 2.2], [outer + 0.62, 3.0]], path, { closed: true }));

  // ---------- main west grandstand: upper deck, press box, floating roof ----------
  const PX = -(FW / 2 + 8) - outer - 2;
  b.at(PX, 0, 0, 0, () => {
    b.add('white', box(9, 14, 74, 0.4, 2), T(-3, 0, 0));
    b.add('glass', box(4.2, 5.2, 70), T(1.6, 14, 0));
    b.add('window-lit', box(4.25, 1.5, 30), T(1.6, 15.5, -12));
    b.add('white', box(8, 0.6, 72, 0.2, 2), T(-1, 14, 0));
    for (let i = -6; i <= 6; i++) b.add('white', box(0.3, 5.2, 0.3), T(3.7, 14, i * 5.6));
    // floating roof: thin white blade cantilevered toward the field
    b.add('white', box(13, 0.7, 76, 0.3, 2), T(4.5, 20.4, 0));
    for (const z of [-30, -10, 10, 30]) b.add('metal', box(0.5, 6.2, 0.5), T(-1.5, 14.3, z));
  });

  // ---------- light towers + scoreboard ----------
  const LT: P2[] = [
    [-(FW / 2 + 30), -(FL / 2 + 18)],
    [FW / 2 + 30, -(FL / 2 + 18)],
    [-(FW / 2 + 30), FL / 2 + 18],
    [FW / 2 + 30, FL / 2 + 18],
  ];
  for (const [x, z] of LT) {
    b.add('metal', cyl(0.45, 0.8, 32, 10), T(x, 0, z));
    const ry = Math.atan2(-x, -z);
    b.at(x, 32, z, ry, () => {
      b.add('white', box(6, 3.2, 0.8, 0.2, 1), T(0, 0, 0));
      b.add('window-lit', box(5.4, 2.6, 0.1), T(0, 0.3, 0.42));
    });
  }
  b.at(0, 0, FL / 2 + 24, Math.PI, () => {
    for (const sx of [-6, 6]) b.add('metal', box(0.8, 9, 0.8), T(sx, 0, 0));
    b.add('white', box(18, 7, 1.4, 0.3, 2), T(0, 8, 0));
    b.add('screen', box(16.4, 5.6, 0.1), T(0, 8.7, 0.72));
  });

  // ---------- concourse + trees ----------
  b.ao = 'flat';
  const conc = superellipsePath(FW / 2 + 8 + outer + 6, FL / 2 + 9 + outer + 6, 3.2, 120);
  b.add('concrete', ribbon(conc, 9, 0.08, true));
  b.ao = 'height';
  for (let i = 0; i < 28; i++) {
    const p = conc[Math.floor((i / 28) * conc.length)]!;
    const len = Math.hypot(p[0], p[1]);
    const x = p[0] + (p[0] / len) * 9,
      z = p[1] + (p[1] / len) * 9;
    if (x < -(FW / 2 + 20) && Math.abs(z) < 44) continue; // main stand side
    treeRound(b, x, z, { h: 8 + (i % 3), detail: 1, seed: i });
  }
  void TR;
  return b.build('stadium-bowl');
}
