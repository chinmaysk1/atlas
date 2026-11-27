// Shared layout for the Spotter kart track scene (meters, scene-local frame).
import { splinePath, type P2 } from '../lib/geom';

export const TRACK_W = 7.5;
/** Centerline control points, clockwise from the start straight (heading east). */
export const TRACK_CTRL: P2[] = [
  [-40, -22],
  [10, -22],
  [38, -22],
  [53, -15],
  [57, -1],
  [50, 13],
  [34, 17],
  [22, 8],
  [8, 5],
  [-3, 15],
  [-14, 28],
  [-34, 31],
  [-50, 23],
  [-55, 6],
  [-51, -12],
];

export function trackPath(samples = 420) {
  return splinePath(TRACK_CTRL, samples, true);
}

/** Signed curvature per sample (positive = turning right / clockwise). */
export function curvature(path: P2[]) {
  const n = path.length;
  return path.map((p, i) => {
    const a = path[(i - 3 + n) % n]!,
      c = path[(i + 3) % n]!;
    const ux = p[0] - a[0],
      uz = p[1] - a[1],
      vx = c[0] - p[0],
      vz = c[1] - p[1];
    const cross = ux * vz - uz * vx;
    const la = Math.hypot(ux, uz),
      lc = Math.hypot(vx, vz);
    const ang = Math.asin(Math.max(-1, Math.min(1, cross / (la * lc))));
    return ang / ((la + lc) / 2);
  });
}

/** Position and heading (rotY so local +Z points along travel) at fraction t of the lap. */
export function along(path: P2[], t: number, offset = 0) {
  const n = path.length;
  const i = Math.floor((((t % 1) + 1) % 1) * n);
  const p = path[i]!,
    q = path[(i + 2) % n]!;
  const dx = q[0] - p[0],
    dz = q[1] - p[1];
  const l = Math.hypot(dx, dz) || 1;
  // outward normal for a clockwise path in x→z: (dz, -dx)
  const nx = dz / l,
    nz = -dx / l;
  return { x: p[0] + nx * offset, z: p[1] + nz * offset, rotY: Math.atan2(dx, dz), nx, nz };
}

export const GARAGE = { x: 16, z: -41 }; // pit garage origin (front faces +Z)
export const GRANDSTAND = { x: -32, z: -39 };
export const START_X = -6; // start/finish line on the main straight
