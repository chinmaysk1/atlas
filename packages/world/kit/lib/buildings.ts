// Reusable building massings in the house style. Each draws at (x, z) rotated
// by rotY (front = local +Z) into a MeshBuilder.
import * as THREE from 'three';
import { MeshBuilder, T, TR } from './builder';
import { box, hipRoof, gable, rng } from './geom';
import type { MatName } from './materials';

export interface BlockOpts {
  x: number;
  z: number;
  y?: number;
  w: number; // along local X
  d: number; // along local Z
  floors: number;
  floorH?: number;
  rotY?: number;
  seed?: number;
  litShare?: number; // share of bays that are lit offices (window-lit)
}

/** Flat roof: white parapet edge with a recessed roof membrane and a few service boxes. */
export function flatRoof(b: MeshBuilder, w: number, d: number, y: number, seed = 1, units = 2) {
  b.add('white', box(w, 0.7, d, 0.2, 2), T(0, y, 0));
  b.add('roof', box(w - 1.2, 0.08, d - 1.2), T(0, y + 0.7, 0), { ao: 'flat' });
  const r = rng(seed);
  for (let i = 0; i < units; i++) {
    const uw = 2.5 + r() * 3,
      ud = 2 + r() * 2;
    b.add('white', box(uw, 1.1 + r() * 0.6, ud, 0.3, 2), T((r() - 0.5) * (w - uw - 3), y + 0.75, (r() - 0.5) * (d - ud - 3)));
  }
}

/**
 * Modern block (Mapbox-landmark look): a light-blue glass core wrapped by thin
 * white floor bands and slim vertical fins.
 */
export function ribbonBlock(b: MeshBuilder, o: BlockOpts & { fin?: number; inset?: number; band?: number }) {
  const fh = o.floorH ?? 4,
    H = o.floors * fh,
    inset = o.inset ?? 0.6,
    band = o.band ?? 0.55;
  const fin = o.fin ?? 3.2;
  const r = rng(o.seed ?? 3);
  b.at(o.x, o.y ?? 0, o.z, o.rotY ?? 0, () => {
    b.add('glass', box(o.w - inset * 2, H, o.d - inset * 2), T(0, 0, 0));
    for (let f = 1; f < o.floors; f++) b.add('white', box(o.w, band, o.d, Math.min(0.2, band / 2 - 0.01), 2), T(0, f * fh - band / 2, 0));
    b.add('white', box(o.w + 0.02, 0.5, o.d + 0.02, 0.15, 1), T(0, 0, 0)); // plinth
    // fins on all four faces
    const faces: [number, number, number][] = [
      [o.w, o.d / 2 - inset + 0.15, 0],
      [o.w, -(o.d / 2 - inset + 0.15), 0],
      [o.d, o.w / 2 - inset + 0.15, Math.PI / 2],
      [o.d, -(o.w / 2 - inset + 0.15), Math.PI / 2],
    ];
    for (const [len, off, rot] of faces) {
      const n = Math.max(2, Math.round(len / fin));
      for (let i = 1; i < n; i++) {
        const t = -len / 2 + (len * i) / n;
        const px = rot ? off : t,
          pz = rot ? t : off;
        b.add('white', box(rot ? 0.5 : 0.22, H, rot ? 0.22 : 0.5), T(px, 0, pz));
      }
      // lit bays
      for (let f = 0; f < o.floors; f++)
        for (let i = 0; i < n; i++) {
          if (r() > (o.litShare ?? 0.18)) continue;
          const t = -len / 2 + (len * (i + 0.5)) / n;
          const bw = len / n - 0.4;
          const px = rot ? off + Math.sign(off) * 0.01 : t,
            pz = rot ? t : off + Math.sign(off) * 0.01;
          b.add('window-lit', box(rot ? 0.04 : bw, fh - band - 0.3, rot ? bw : 0.04), T(px - (rot ? Math.sign(off) * 0.16 : 0), f * fh + band / 2 + 0.15, pz - (rot ? 0 : Math.sign(off) * 0.16)));
        }
    }
    flatRoof(b, o.w + 0.3, o.d + 0.3, H, o.seed ?? 3, Math.max(1, Math.round((o.w * o.d) / 700)));
  });
}

/**
 * Stucco hall with punched windows and an optional clay-tile hip roof
 * (nod to Cal Poly's older halls). Optional ground-floor arcade on the front.
 */
export function stuccoHall(
  b: MeshBuilder,
  o: BlockOpts & { roof?: 'hip' | 'flat'; arcade?: boolean; wall?: MatName; winW?: number },
) {
  const fh = o.floorH ?? 3.8,
    H = o.floors * fh;
  const wall = o.wall ?? 'offwhite';
  const r = rng(o.seed ?? 5);
  b.at(o.x, 0, o.z, o.rotY ?? 0, () => {
    b.add(wall, box(o.w, H, o.d, 0.25, 2), T(0, 0, 0));
    b.add('white', box(o.w + 0.15, 0.6, o.d + 0.15, 0.15, 1), T(0, 0, 0)); // base course
    b.add('white', box(o.w + 0.25, 0.35, o.d + 0.25, 0.12, 1), T(0, H - 0.35, 0)); // cornice
    const winW = o.winW ?? 1.5,
      winH = fh * 0.5;
    const spacing = 3.6;
    const faces: [number, number, number][] = [
      [o.w, o.d / 2, 0],
      [o.w, o.d / 2, Math.PI],
      [o.d, o.w / 2, Math.PI / 2],
      [o.d, o.w / 2, -Math.PI / 2],
    ];
    for (const [len, off, rot] of faces) {
      const n = Math.floor((len - 2) / spacing);
      if (n < 1) continue;
      b.at(Math.sin(rot) * off, 0, Math.cos(rot) * off, rot, () => {
        for (let f = 0; f < o.floors; f++) {
          if (o.arcade && f === 0 && rot === 0) continue;
          for (let i = 0; i < n; i++) {
            const x = -((n - 1) * spacing) / 2 + i * spacing;
            const y = f * fh + fh * 0.28;
            const mat: MatName = r() < (o.litShare ?? 0.15) ? 'window-lit' : 'glass';
            b.add(mat, box(winW, winH, 0.12), T(x, y, 0.0));
            b.add('white', box(winW + 0.3, 0.14, 0.32, 0.04, 1), T(x, y - 0.14, 0.08)); // sill
          }
        }
      });
    }
    if (o.arcade) {
      // ground-floor arcade: slim piers + arched lintel band, shaded loggia behind
      const n = Math.floor((o.w - 4) / 4);
      const depth = 3;
      b.add('concrete', box(o.w - 1, 0.1, depth, 0, 1), T(0, 0.05, o.d / 2 + depth / 2 - 0.2), { ao: 'flat' });
      for (let i = 0; i <= n; i++) {
        const x = -(n * 4) / 2 + i * 4;
        b.add('white', box(0.7, fh - 0.4, 0.7, 0.12, 1), T(x, 0, o.d / 2 + depth - 0.5));
      }
      b.add(wall, box(o.w - 1, 0.8, depth + 0.2, 0.15, 2), T(0, fh - 0.6, o.d / 2 + depth / 2 - 0.3));
      // arches: shallow curved soffits between piers
      for (let i = 0; i < n; i++) {
        const x = -(n * 4) / 2 + i * 4 + 2;
        const arch = new THREE.TorusGeometry(1.65, 0.16, 6, 12, Math.PI);
        b.add('white', arch, T(x, fh - 2.25, o.d / 2 + depth - 0.5));
      }
      b.add('tile', hipRoof(o.w - 1, depth, 0.9, 0.3, 0.15), T(0, fh + 0.2, o.d / 2 + depth / 2 - 0.3));
    }
    if ((o.roof ?? 'hip') === 'hip') {
      b.add('tile', hipRoof(o.w, o.d, Math.min(o.w, o.d) * 0.28, 0.8, 0.3), T(0, H, 0));
    } else {
      flatRoof(b, o.w + 0.3, o.d + 0.3, H, o.seed ?? 5, 2);
    }
  });
}

/** Gabled pavilion roof helper for halls (eave at y=0, length along X). */
export function gableRoof(b: MeshBuilder, mat: MatName, len: number, span: number, rh: number, x: number, y: number, z: number, rotY = 0, overhang = 0.6) {
  b.add(mat, gable(len, span, rh, overhang), T(x, y, z, rotY));
}

export { TR };

/**
 * Facade wall with a row of round-arched openings (arcade). Length along X,
 * height up, thickness along Z (centered). Openings start at y = sill.
 */
export function archWall(len: number, h: number, thick: number, n: number, archW: number, archH: number, sill = 0.5) {
  const shape = new THREE.Shape();
  shape.moveTo(-len / 2, 0);
  shape.lineTo(len / 2, 0);
  shape.lineTo(len / 2, h);
  shape.lineTo(-len / 2, h);
  shape.lineTo(-len / 2, 0);
  const step = len / n;
  for (let i = 0; i < n; i++) {
    const cx = -len / 2 + step * (i + 0.5);
    const r = archW / 2;
    const hole = new THREE.Path();
    hole.moveTo(cx - r, sill);
    hole.lineTo(cx + r, sill);
    hole.lineTo(cx + r, archH - r);
    hole.absarc(cx, archH - r, r, 0, Math.PI, false);
    hole.lineTo(cx - r, sill);
    shape.holes.push(hole);
  }
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 10 });
  g.translate(0, 0, -thick / 2);
  return g;
}
