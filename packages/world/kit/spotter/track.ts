// Kart track ground piece: asphalt ribbon, white edge lines, red/white curbs on
// the corners, checkered start line, grid slots, paddock apron and pit wall.
import { MeshBuilder, T } from '../lib/builder';
import { box, flat, ribbon, roundedRectPath, sweep, type P2 } from '../lib/geom';
import { START_X, TRACK_W, curvature, trackPath } from './layout';

function curbRuns(path: P2[], k: number[], thresh: number, side: 'inside' | 'outside') {
  const n = path.length;
  const runs: { from: number; to: number; sign: number }[] = [];
  let i = 0;
  // start scanning at a straight sample so runs don't wrap
  let start = 0;
  while (Math.abs(k[start]!) > thresh * 0.5 && start < n) start++;
  while (i < n) {
    const idx = (start + i) % n;
    if (Math.abs(k[idx]!) > thresh) {
      const sign = Math.sign(k[idx]!);
      let j = i;
      while (j < n && Math.abs(k[(start + j) % n]!) > thresh * 0.7 && Math.sign(k[(start + j) % n]!) === sign) j++;
      if (j - i > 6) runs.push({ from: start + i - 3, to: start + j + 3, sign: side === 'inside' ? -sign : sign });
      i = j;
    } else i++;
  }
  return runs;
}

export function buildKartTrack() {
  const b = new MeshBuilder();
  b.ao = 'flat';
  const path = trackPath();
  const n = path.length;
  const k = curvature(path);
  const W = TRACK_W;

  // asphalt + crisp white edge lines
  b.add('asphalt', ribbon(path, W, 0.04, true));
  b.add('paint-white', ribbon(path, 0.28, 0.055, true, W / 2 - 0.3));
  b.add('paint-white', ribbon(path, 0.28, 0.055, true, -(W / 2 - 0.3)));

  // curbs: alternating red/white blocks with a soft raised profile
  const pieceLen = 1.7;
  for (const [thresh, side] of [
    [1 / 30, 'inside'],
    [1 / 17, 'outside'],
  ] as [number, 'inside' | 'outside'][]) {
    for (const run of curbRuns(path, k, thresh, side)) {
      const o = run.sign * (W / 2 + 0.55);
      const prof: P2[] = [
        [o + 0.6, 0.03],
        [o + 0.45, 0.15],
        [o - 0.45, 0.15],
        [o - 0.6, 0.03],
      ];
      // walk the run, cutting pieces by arc length
      let acc = 0,
        piece: P2[] = [path[((run.from % n) + n) % n]!],
        color = 0;
      for (let s = run.from + 1; s <= run.to; s++) {
        const p = path[((s % n) + n) % n]!,
          q = piece[piece.length - 1]!;
        acc += Math.hypot(p[0] - q[0], p[1] - q[1]);
        piece.push(p);
        if (acc >= pieceLen || s === run.to) {
          if (piece.length >= 2) b.add(color % 2 ? 'paint-white' : 'curb-red', sweep(prof, piece, { closed: false, crease: 30 }), null, { ao: 'flat' });
          color++;
          piece = [p];
          acc = 0;
        }
      }
    }
  }

  // start/finish: two rows of checker squares across the straight
  const sq = 1;
  for (let r = 0; r < 2; r++)
    for (let c = 0; c < W; c++) {
      const mat = (r + c) % 2 ? 'rubber' : 'paint-white';
      b.add(mat, box(sq, 0.02, sq), T(START_X + r * sq, 0.045, -22 - W / 2 + 0.5 + c * sq));
    }
  // grid slots behind the line (karts travel east)
  for (let g = 0; g < 4; g++) {
    const x = START_X - 5 - g * 6;
    const z = -22 + (g % 2 ? 1.9 : -1.9);
    b.add('paint-white', box(0.2, 0.02, 2.4), T(x, 0.045, z));
    b.add('paint-white', box(1.6, 0.02, 0.2), T(x - 0.7, 0.045, z - 1.1));
    b.add('paint-white', box(1.6, 0.02, 0.2), T(x - 0.7, 0.045, z + 1.1));
  }

  // paddock apron in front of the garage and grandstand
  const apron = roundedRectPath(104, 9, 3, 6).map(([x, z]) => [x - 4, z - 31.5] as P2);
  b.add('concrete', flat(apron, 0.03));
  // pit lane line
  b.add('paint-white', box(80, 0.02, 0.22), T(-2, 0.04, -28.4));
  // pit wall: low white barrier with a red cap band
  b.ao = 'height';
  b.add('white', box(70, 0.9, 0.5, 0.15, 2), T(4, 0, -27.3));
  b.add('curb-red', box(70.02, 0.18, 0.52, 0.06, 1), T(4, 0.72, -27.3));
  return b.build('kart-track');
}
