// Ring campus (Projects): an Apple-Park-like ring of glass bands and thin white
// floor slabs, a landscaped courtyard with a pond and orchards, and a round
// glass pavilion with a floating disc roof at the front.
import { MeshBuilder, T } from '../lib/builder';
import { box, circlePath, cyl, flat, revolve, ribbon, rng, splinePath, type P2 } from '../lib/geom';
import { bench, lamp, treeRound } from '../lib/props';

const R_OUT = 104; // outer glass line
const R_IN = 78; // inner (courtyard) glass line
const FLOORS = 4;
const FLOOR_H = 4.3;
const OVER = 2.4; // slab overhang past the glass
const SEGS = 144;

/** Annular slab with softly rounded edges (cross-section is a rounded rectangle). */
function ringSlab(rIn: number, rOut: number, y0: number, t: number, segs: number) {
  const r = Math.min(t * 0.45, 0.35);
  const prof: P2[] = [];
  const arc = (cx: number, cy: number, a0: number, a1: number) => {
    for (let i = 0; i <= 2; i++) {
      const a = a0 + ((a1 - a0) * i) / 2;
      prof.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  };
  // outer edge bottom → top, top surface outer → inner, inner edge top → bottom, underside inner → outer
  arc(rOut - r, y0 + r, -Math.PI / 2, 0);
  arc(rOut - r, y0 + t - r, 0, Math.PI / 2);
  arc(rIn + r, y0 + t - r, Math.PI / 2, Math.PI);
  arc(rIn + r, y0 + r, Math.PI, (3 * Math.PI) / 2);
  prof.push(prof[0]!);
  return revolve(prof, segs, { crease: 60 });
}

export function buildRingCampus() {
  const b = new MeshBuilder();
  const H = FLOORS * FLOOR_H;

  // --- the ring ---
  for (let f = 0; f <= FLOORS; f++) {
    const y = f * FLOOR_H;
    const roof = f === FLOORS;
    const t = roof ? 1.2 : 0.85;
    b.add('white', ringSlab(R_IN - OVER, R_OUT + OVER, y - (roof ? 0.2 : 0.42), t, SEGS));
  }
  // glass bands set back under the slabs, split into bays; ~1 in 4 bays is a
  // lit office (window-lit: same pale blue by day, warm glow at night)
  const lit = rng(99);
  for (const [r, n, dir] of [
    [R_OUT, 60, 1],
    [R_IN, 46, -1],
  ] as [number, number, number][]) {
    for (let f = 0; f < FLOORS; f++) {
      const y0 = f * FLOOR_H,
        y1 = y0 + FLOOR_H;
      let run = 0;
      for (let i = 0; i < n; i++) {
        if (run <= 0 && lit() < 0.22) run = 1 + Math.floor(lit() * 3);
        const mat = run-- > 0 ? 'window-lit' : 'glass';
        const prof: P2[] = dir > 0 ? [[r, y0], [r, y1]] : [[r, y1], [r, y0]];
        b.add(mat, revolve(prof, 3, {}, (i / n) * Math.PI * 2, ((i + 1) / n) * Math.PI * 2));
      }
    }
  }
  // slim vertical mullions on both faces
  for (let f = 0; f < FLOORS; f++) {
    const y = f * FLOOR_H + 0.43;
    const h = FLOOR_H - 0.86;
    const nOut = 120,
      nIn = 92;
    for (let i = 0; i < nOut; i++) {
      const a = (i / nOut) * Math.PI * 2;
      b.add('white', box(0.18, h, 0.5), T(Math.cos(a) * (R_OUT + 0.2), y, Math.sin(a) * (R_OUT + 0.2), -a + Math.PI / 2));
    }
    for (let i = 0; i < nIn; i++) {
      const a = ((i + 0.5) / nIn) * Math.PI * 2;
      b.add('white', box(0.18, h, 0.5), T(Math.cos(a) * (R_IN - 0.2), y, Math.sin(a) * (R_IN - 0.2), -a + Math.PI / 2));
    }
  }
  // roof: a broad band of panels with gaps, plus a slim parapet ring on each edge
  const yr = H + 0.9;
  const nPanels = 56;
  for (let i = 0; i < nPanels; i++) {
    const a0 = (i / nPanels) * Math.PI * 2 + 0.006;
    const a1 = ((i + 1) / nPanels) * Math.PI * 2 - 0.006;
    b.add(
      'roof',
      revolve(
        [
          [R_OUT - 3.0, yr],
          [R_OUT - 3.0, yr + 0.22],
          [R_IN + 3.0, yr + 0.22],
          [R_IN + 3.0, yr],
        ],
        4,
        { crease: 30 },
        a0,
        a1,
      ),
    );
  }
  // a few low rooftop service boxes for scale
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    const rr = (R_OUT + R_IN) / 2;
    b.add('white', box(5, 1.3, 3, 0.4), T(Math.cos(a) * rr, yr + 0.22, Math.sin(a) * rr, -a));
  }

  // --- courtyard ---
  b.ao = 'flat';
  b.add('grass', flat(circlePath(R_IN - 0.5, 96), 0.12));
  // pond: soft organic shape
  const pond = splinePath(
    [
      [-34, 6],
      [-20, -6],
      [0, -10],
      [16, -4],
      [22, 8],
      [8, 14],
      [-14, 16],
    ],
    64,
  );
  b.add('water', flat(pond, 0.2));
  b.add('concrete', ribbon(pond, 1.2, 0.26, true, 0.6));
  // loop path + four spokes to the ring
  const loop = splinePath(
    [
      [-46, 0],
      [-30, -30],
      [0, -44],
      [32, -30],
      [46, 2],
      [30, 32],
      [0, 42],
      [-32, 30],
    ],
    120,
  );
  b.add('sand', ribbon(loop, 3.2, 0.24, true));
  for (const a of [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4]) {
    const r0 = 52,
      r1 = R_IN + 0.5;
    const mid = (r0 + r1) / 2;
    const bend = 0.12;
    const p = splinePath(
      [
        [Math.cos(a) * r0 * 0.88, Math.sin(a) * r0 * 0.88],
        [Math.cos(a + bend) * mid, Math.sin(a + bend) * mid],
        [Math.cos(a) * r1, Math.sin(a) * r1],
      ],
      24,
      false,
    );
    b.add('sand', ribbon(p, 3, 0.25, false));
  }
  b.ao = 'height';
  // orchard trees in loose rings, skipping paths and the pond
  const rand = rng(7);
  const onPath = (x: number, z: number) => {
    const r = Math.hypot(x, z);
    const loopR = 44; // approx loop radius
    if (Math.abs(r - loopR) < 4) return true;
    const a = Math.atan2(z, x);
    for (const s of [Math.PI / 4, (3 * Math.PI) / 4, -Math.PI / 4, (-3 * Math.PI) / 4]) {
      const d = Math.abs(Math.atan2(Math.sin(a - s), Math.cos(a - s)));
      if (r > 44 && d * r < 4.5) return true;
    }
    return false;
  };
  const inPond = (x: number, z: number) => x > -40 && x < 28 && z > -15 && z < 21;
  // trees grouped in groves (orchard feel) with open meadow between them
  const groves: [number, number, number, number][] = [
    // angle, radius, spread, count
    [0.35, 60, 14, 12],
    [1.25, 58, 13, 11],
    [2.2, 62, 14, 12],
    [3.05, 57, 12, 9],
    [3.9, 61, 14, 12],
    [4.75, 59, 13, 11],
    [5.6, 62, 12, 10],
    [2.6, 28, 10, 5],
    [5.2, 30, 9, 4],
  ];
  const placed: P2[] = [];
  for (const [ga, gr, spread, count] of groves) {
    const cx = Math.cos(ga) * gr,
      cz = Math.sin(ga) * gr;
    let n = 0,
      tries = 0;
    while (n < count && tries < 400) {
      tries++;
      const a = rand() * Math.PI * 2,
        r = Math.sqrt(rand()) * spread;
      const x = cx + Math.cos(a) * r,
        z = cz + Math.sin(a) * r;
      if (Math.hypot(x, z) > R_IN - 6 || onPath(x, z) || inPond(x, z)) continue;
      if (placed.some(([px, pz]) => Math.hypot(px - x, pz - z) < 4.8)) continue;
      placed.push([x, z]);
      n++;
      treeRound(b, x, z, { h: 4.6 + rand() * 1.8, detail: 1, seed: placed.length });
    }
  }
  for (const [x, z, ry] of [
    [-8, 20, 0],
    [12, 18, -0.3],
    [-26, -12, 2.6],
  ] as [number, number, number][])
    bench(b, x, z, ry);

  // --- outside: perimeter path, plaza and the pavilion ---
  b.ao = 'flat';
  b.add('concrete', ribbon(circlePath(R_OUT + 9, 128), 6, 0.1, true));
  const PX = 96,
    PZ = 118; // pavilion center (front, south-east)
  b.add('concrete', flat(circlePath(26, 64).map(([x, z]) => [x + PX, z + PZ] as P2), 0.1));
  const walk = splinePath(
    [
      [Math.cos(0.9) * (R_OUT + 11), Math.sin(0.9) * (R_OUT + 11)],
      [PX - 22, PZ - 16],
    ],
    8,
    false,
  );
  b.add('concrete', ribbon(walk, 5, 0.12, false));
  b.ao = 'height';
  // pavilion: glass drum + floating white disc roof on a slim edge
  b.add('glass', revolve([[15, 0], [15, 7]], 72), T(PX, 0, PZ));
  b.add('white', ringSlab(0.01, 17.5, 7, 0.75, 72), T(PX, 0, PZ));
  b.add('white', cyl(2.2, 2.2, 7, 24), T(PX, 0, PZ)); // core
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    treeRound(b, PX + Math.cos(a) * 22.5, PZ + Math.sin(a) * 22.5, { h: 5, detail: 1, seed: i + 300 });
  }
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    lamp(b, PX + Math.cos(a) * 19, PZ + Math.sin(a) * 19, 4);
  }
  // trees around the outer ring path, in a loose double row
  const rand2 = rng(21);
  for (let i = 0; i < 52; i++) {
    const a = (i / 52) * Math.PI * 2 + rand2() * 0.04;
    const rr = R_OUT + 18 + rand2() * 5;
    const x = Math.cos(a) * rr,
      z = Math.sin(a) * rr;
    if (Math.hypot(x - PX, z - PZ) < 34) continue;
    if (Math.abs(a - 0.9) < 0.06) continue;
    treeRound(b, x, z, { h: 4.8 + rand2() * 1.4, detail: 1, seed: i + 100 });
  }
  return b.build('ring-campus');
}
