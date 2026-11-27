// Geometry helpers. All return BufferGeometry in meters, Y up.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export type P2 = [number, number];

/** Rounded box with its base on y=0, centered in x/z. */
export function box(w: number, h: number, d: number, r = 0, seg = 2) {
  let g: THREE.BufferGeometry;
  const rr = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3);
  // bevels under 5 cm are invisible at map scale: use a plain box (12 tris)
  if (rr >= 0.05) g = new RoundedBoxGeometry(w, h, d, seg, rr);
  else g = new THREE.BoxGeometry(w, h, d);
  g.translate(0, h / 2, 0);
  return g;
}

/** Box centered at origin (not base-aligned). */
export function cbox(w: number, h: number, d: number, r = 0, seg = 2) {
  const g = box(w, h, d, r, seg);
  g.translate(0, -h / 2, 0);
  return g;
}

export function cyl(rTop: number, rBot: number, h: number, seg = 16, open = false) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open);
  g.translate(0, h / 2, 0);
  return g;
}

/** Smooth UV sphere. detail 1 = about 170 tris (district), 2 = about 400 (close-up). */
export function sphere(r: number, detail = 1) {
  return detail >= 2 ? new THREE.SphereGeometry(r, 20, 12) : new THREE.SphereGeometry(r, 10, 7);
}

// ---------- 2D paths in the XZ plane ----------

export function circlePath(r: number, segs: number, a0 = 0, a1 = Math.PI * 2): P2[] {
  const pts: P2[] = [];
  const closed = Math.abs(a1 - a0 - Math.PI * 2) < 1e-6;
  const n = closed ? segs : segs + 1;
  for (let i = 0; i < n; i++) {
    const a = a0 + ((a1 - a0) * i) / segs;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

/** Superellipse |x/a|^n + |z/b|^n = 1 (n=2 ellipse, n≈4 squircle). */
export function superellipsePath(a: number, b: number, n: number, segs: number): P2[] {
  const pts: P2[] = [];
  for (let i = 0; i < segs; i++) {
    const t = (i / segs) * Math.PI * 2;
    const c = Math.cos(t),
      s = Math.sin(t);
    pts.push([a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n), b * Math.sign(s) * Math.pow(Math.abs(s), 2 / n)]);
  }
  return pts;
}

/** Rounded rectangle, counter-clockwise in x→z order (outward normals). */
export function roundedRectPath(w: number, d: number, r: number, seg = 6): P2[] {
  const pts: P2[] = [];
  const hw = w / 2 - r,
    hd = d / 2 - r;
  const corners: [number, number, number][] = [
    [hw, hd, 0],
    [-hw, hd, Math.PI / 2],
    [-hw, -hd, Math.PI],
    [hw, -hd, (3 * Math.PI) / 2],
  ];
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (Math.PI / 2) * (i / seg);
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
  }
  return pts;
}

/** Smooth closed/open curve through control points (Catmull-Rom, centripetal). */
export function splinePath(ctrl: P2[], samples: number, closed = true): P2[] {
  const curve = new THREE.CatmullRomCurve3(
    ctrl.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    closed,
    'centripetal',
  );
  const pts = curve.getSpacedPoints(samples);
  if (closed) pts.pop();
  return pts.map((p) => [p.x, p.z]);
}

export function pathLength(path: P2[], closed: boolean) {
  let L = 0;
  const n = path.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const a = path[i]!,
      b = path[(i + 1) % n]!;
    L += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return L;
}

// ---------- Sweep: extrude a 2D profile along a 2D path ----------

export interface SweepOpts {
  closed?: boolean;
  /** Profile corners sharper than this (degrees) stay crisp. */
  crease?: number;
  /** Miter offsets at path corners (keeps width constant). */
  miter?: boolean;
  /** Per path point scale for profile heights (v) and offsets (u). */
  scaleV?: (i: number) => number;
  scaleU?: (i: number) => number;
}

/**
 * profile: [u, v] points, u = offset along the path's outward normal, v = height.
 * Trace the outer wall bottom→top, roofs outer→inner, inner walls top→bottom.
 * path: points in XZ; outward normal is (tz, -tx) for a path running x→z (CCW from above in three's frame).
 */
export function sweep(profile: P2[], path: P2[], opts: SweepOpts = {}) {
  const closed = opts.closed ?? true;
  const crease = ((opts.crease ?? 35) * Math.PI) / 180;
  const n = path.length;
  // per path point: position, outward normal (with miter scale)
  const pn: { x: number; z: number; nx: number; nz: number; s: number }[] = [];
  for (let i = 0; i < n; i++) {
    const p = path[i]!;
    const prev = path[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!;
    const next = path[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
    let t1x = p[0] - prev[0],
      t1z = p[1] - prev[1];
    let t2x = next[0] - p[0],
      t2z = next[1] - p[1];
    const l1 = Math.hypot(t1x, t1z) || 1,
      l2 = Math.hypot(t2x, t2z) || 1;
    t1x /= l1;
    t1z /= l1;
    t2x /= l2;
    t2z /= l2;
    if (i === 0 && !closed) {
      t1x = t2x;
      t1z = t2z;
    }
    if (i === n - 1 && !closed) {
      t2x = t1x;
      t2z = t1z;
    }
    const n1x = t1z,
      n1z = -t1x,
      n2x = t2z,
      n2z = -t2x;
    let nx = n1x + n2x,
      nz = n1z + n2z;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const s = opts.miter === false ? 1 : 1 / Math.max(0.3, nx * n1x + nz * n1z);
    pn.push({ x: p[0], z: p[1], nx, nz, s });
  }
  // profile segment normals in (u, v)
  const segs = profile.length - 1;
  const sn: P2[] = [];
  for (let k = 0; k < segs; k++) {
    const a = profile[k]!,
      b = profile[k + 1]!;
    const du = b[0] - a[0],
      dv = b[1] - a[1];
    const l = Math.hypot(du, dv) || 1;
    sn.push([dv / l, -du / l]);
  }
  const endNormal = (k: number, end: 0 | 1): P2 => {
    const me = sn[k]!;
    const nb = end === 0 ? sn[k - 1] : sn[k + 1];
    if (!nb) return me;
    const ang = Math.acos(Math.max(-1, Math.min(1, me[0] * nb[0] + me[1] * nb[1])));
    if (ang > crease) return me;
    const x = me[0] + nb[0],
      y = me[1] + nb[1];
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const ringCount = closed ? n + 1 : n;
  for (let k = 0; k < segs; k++) {
    const ends = [profile[k]!, profile[k + 1]!];
    const ens = [endNormal(k, 0), endNormal(k, 1)];
    const base = pos.length / 3;
    for (let i = 0; i < ringCount; i++) {
      const q = pn[i % n]!;
      for (let e = 0; e < 2; e++) {
        const [u0, v0] = ends[e]!;
        const sv = opts.scaleV ? opts.scaleV(i % n) : 1;
        const su = opts.scaleU ? opts.scaleU(i % n) : 1;
        const u = u0 * su,
          v = v0 * sv;
        let [nu, nv] = ens[e]!;
        if (sv !== 1 || su !== 1) {
          // non-uniform scale: transform the normal by the inverse scale
          nu /= su;
          nv /= sv;
          const l = Math.hypot(nu, nv) || 1;
          nu /= l;
          nv /= l;
        }
        pos.push(q.x + q.nx * u * q.s, v, q.z + q.nz * u * q.s);
        nor.push(q.nx * nu, nv, q.nz * nu);
      }
    }
    for (let i = 0; i < ringCount - 1; i++) {
      const a = base + i * 2,
        b = a + 1,
        c = a + 2,
        d = a + 3;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  fixWinding(g);
  return g;
}

/** Revolve a profile ([r, y]) around the Y axis. */
export function revolve(profile: P2[], segs = 96, opts: Omit<SweepOpts, 'closed'> = {}, a0 = 0, a1 = Math.PI * 2) {
  const full = Math.abs(a1 - a0 - Math.PI * 2) < 1e-6;
  const path = circlePath(1, segs, a0, a1);
  // radius lives in the profile (u = r - 1 offset from unit circle would distort); scale per point instead
  const g = sweep(
    profile.map(([r, y]) => [r - 1, y] as P2),
    path,
    { ...opts, closed: full, miter: false },
  );
  return g;
}

/** Flip triangles whose face normal disagrees with their vertex normals. */
export function fixWinding(g: THREE.BufferGeometry) {
  const p = g.attributes.position!;
  const nm = g.attributes.normal!;
  const ix = g.index!;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    n = new THREE.Vector3(),
    f = new THREE.Vector3();
  for (let t = 0; t < ix.count; t += 3) {
    const i0 = ix.getX(t),
      i1 = ix.getX(t + 1),
      i2 = ix.getX(t + 2);
    a.fromBufferAttribute(p, i0);
    b.fromBufferAttribute(p, i1).sub(a);
    c.fromBufferAttribute(p, i2).sub(a);
    f.crossVectors(b, c);
    n.fromBufferAttribute(nm, i0)
      .add(new THREE.Vector3().fromBufferAttribute(nm, i1))
      .add(new THREE.Vector3().fromBufferAttribute(nm, i2));
    if (f.dot(n) < 0) {
      ix.setX(t + 1, i2);
      ix.setX(t + 2, i1);
    }
  }
  ix.needsUpdate = true;
}

/** Flat ribbon along a path (roads, paths, lines), at height y. */
export function ribbon(path: P2[], width: number, y = 0.03, closed = false, offset = 0) {
  return sweep(
    [
      [offset + width / 2, y],
      [offset - width / 2, y],
    ],
    path,
    { closed },
  );
}

/** Flat polygon in XZ at height y (with optional holes). Points are [x, z]. */
export function flat(outline: P2[], y = 0.02, holes: P2[][] = [], curveSegs = 12) {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  for (const h of holes) shape.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, -z))));
  const g = new THREE.ShapeGeometry(shape, curveSegs);
  g.rotateX(-Math.PI / 2);
  g.translate(0, y, 0);
  // ShapeGeometry normals may face -Y depending on winding; force +Y and fix tris
  const nrm = g.attributes.normal!;
  for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
  if (!g.index) {
    const n = g.attributes.position!.count;
    g.setIndex([...Array(n).keys()]);
  }
  fixWinding(g);
  return g;
}

/** Extruded slab from an XZ outline, bottom at y0, thickness h, with a small bevel. */
export function slab(outline: P2[], h: number, bevel = 0.15, holes: P2[][] = [], y0 = 0, curveSegs = 12) {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  for (const hh of holes) shape.holes.push(new THREE.Path(hh.map(([x, z]) => new THREE.Vector2(x, z))));
  const b = Math.min(bevel, h / 2 - 1e-3);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.001, h - 2 * b),
    bevelEnabled: b > 0.001,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: -b,
    bevelSegments: 2,
    curveSegments: curveSegs,
  });
  // extrude goes along +Z: map shape (x, y) → (x, z), depth → y
  g.rotateX(Math.PI / 2); // (x,y,z) -> (x, -z?, y)
  // after rotateX(+90°): y' = -z, z' = y. depth runs along -y'. Fix: flip so depth is +y.
  g.scale(1, -1, 1);
  g.translate(0, y0 + (b > 0.001 ? b : 0), 0);
  g.computeVertexNormals();
  fixWindingFromCentroid(g);
  return g;
}

/** For closed convex-ish solids: make faces point away from the local centroid of each face's normal (uses computed normals). */
function fixWindingFromCentroid(g: THREE.BufferGeometry) {
  // ExtrudeGeometry is non-indexed; after a mirror scale its winding is inverted. Flip all triangles.
  const p = g.attributes.position!;
  if (g.index) return;
  for (let i = 0; i < p.count; i += 3) {
    for (let c = 0; c < 3; c++) {
      const t = p.getComponent(i + 1, c);
      p.setComponent(i + 1, c, p.getComponent(i + 2, c));
      p.setComponent(i + 2, c, t);
    }
  }
  g.computeVertexNormals();
}

/** Gable prism: length along X, span along Z, eave at y=0, ridge height rh. */
export function gable(len: number, span: number, rh: number, overhang = 0.4) {
  const L = len + overhang * 2,
    S = span / 2 + overhang;
  const sl = rh / (span / 2);
  const eaveDrop = overhang * sl;
  const shape: P2[] = [
    [-S, -eaveDrop],
    [S, -eaveDrop],
    [0, rh],
  ];
  // build as a prism: profile triangle in (z, y), extruded along x
  const pos: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  const x0 = -L / 2,
    x1 = L / 2;
  const [p0, p1, p2] = shape as [P2, P2, P2];
  const v = (x: number, p: P2) => [x, p[1], p[0]];
  quad(v(x0, p1), v(x1, p1), v(x1, p2), v(x0, p2)); // south slope (+z)
  quad(v(x0, p2), v(x1, p2), v(x1, p0), v(x0, p0)); // north slope
  pos.push(...v(x0, p0), ...v(x0, p1), ...v(x0, p2)); // west gable
  pos.push(...v(x1, p0), ...v(x1, p2), ...v(x1, p1)); // east gable
  quad(v(x0, p0), v(x1, p0), v(x1, p1), v(x0, p1)); // soffit
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  orientOutward(g);
  return g;
}

/** Hip roof over a w×d rectangle (eave at y=0), height h, with overhang. */
export function hipRoof(w: number, d: number, h: number, overhang = 0.6, thick = 0.25) {
  const W = w / 2 + overhang,
    D = d / 2 + overhang;
  const long = W >= D;
  const r = long ? W - D : D - W; // half ridge length
  const top: [number, number, number][] = long
    ? [
        [-r, h, 0],
        [r, h, 0],
      ]
    : [
        [0, h, -r],
        [0, h, r],
      ].map((v) => v as [number, number, number]);
  const c = [
    [-W, 0, -D],
    [W, 0, -D],
    [W, 0, D],
    [-W, 0, D],
  ] as [number, number, number][];
  const pos: number[] = [];
  const tri = (a: number[], b: number[], cc: number[]) => pos.push(...a, ...b, ...cc);
  const [t0, t1] = top as [[number, number, number], [number, number, number]];
  if (long) {
    tri(c[3]!, c[2]!, t1);
    tri(c[3]!, t1, t0); // south
    tri(c[1]!, c[0]!, t0);
    tri(c[1]!, t0, t1); // north
    tri(c[2]!, c[1]!, t1); // east
    tri(c[0]!, c[3]!, t0); // west
  } else {
    tri(c[2]!, c[1]!, t0);
    tri(c[2]!, t0, t1);
    tri(c[0]!, c[3]!, t1);
    tri(c[0]!, t1, t0);
    tri(c[3]!, c[2]!, t1);
    tri(c[1]!, c[0]!, t0);
  }
  // fascia band
  for (let i = 0; i < 4; i++) {
    const a = c[i]!,
      b = c[(i + 1) % 4]!;
    const a2 = [a[0], -thick, a[2]],
      b2 = [b[0], -thick, b[2]];
    tri(a2, b2, b);
    tri(a2, b, a);
  }
  tri(
    [c[0]![0], -thick, c[0]![2]],
    [c[2]![0], -thick, c[2]![2]],
    [c[1]![0], -thick, c[1]![2]],
  );
  tri(
    [c[0]![0], -thick, c[0]![2]],
    [c[3]![0], -thick, c[3]![2]],
    [c[2]![0], -thick, c[2]![2]],
  );
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.translate(0, thick, 0);
  g.computeVertexNormals();
  orientOutward(g);
  return g;
}

/** For convex non-indexed solids: flip any triangle facing toward the solid's center. */
export function orientOutward(g: THREE.BufferGeometry) {
  g.computeBoundingBox();
  const ctr = new THREE.Vector3();
  g.boundingBox!.getCenter(ctr);
  const p = g.attributes.position!;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    f = new THREE.Vector3(),
    m = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1);
    c.fromBufferAttribute(p, i + 2);
    m.copy(a).add(b).add(c).multiplyScalar(1 / 3);
    f.crossVectors(b.clone().sub(a), c.clone().sub(a));
    if (f.dot(m.sub(ctr)) < 0) {
      for (let k = 0; k < 3; k++) {
        const t = p.getComponent(i + 1, k);
        p.setComponent(i + 1, k, p.getComponent(i + 2, k));
        p.setComponent(i + 2, k, t);
      }
    }
  }
  g.computeVertexNormals();
  return g;
}

/** Deterministic PRNG. */
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}
