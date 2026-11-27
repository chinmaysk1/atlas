// Spotter scene pieces: kart, pit garage, sim rig, tire wall, grandstand, start gantry.
// All face +Z (front) unless noted.
import * as THREE from 'three';
import { MeshBuilder, T, TR } from '../lib/builder';
import { box, cbox, cyl, revolve, sphere, sweep, type P2 } from '../lib/geom';
import type { MatName } from '../lib/materials';

const HALF_PI = Math.PI / 2;

// ---------------- kart ----------------
/** Slick racing tire: rounded shoulders, flat tread, recessed rim. Axis along X. */
function slick(b: MeshBuilder, x: number, z: number, r: number, w: number, side: number) {
  const hw = w / 2,
    sh = Math.min(0.06, r * 0.22);
  const prof: P2[] = [
    [r * 0.62, -hw],
    [r - sh, -hw],
    [r, -hw + sh],
    [r, hw - sh],
    [r - sh, hw],
    [r * 0.62, hw],
  ];
  // revolve builds around Y; tip it onto X
  b.add('rubber', revolve(prof, 16, { crease: 50 }), TR(x, r, z, 0, 0, HALF_PI));
  // rim fills the hub, set slightly back from both faces
  const rl = w * 0.86;
  void side;
  b.add('metal', cyl(r * 0.62, r * 0.62, rl, 14), TR(x + rl / 2, r, z, 0, 0, HALF_PI));
}

/** Kart, ~1.25x real size so it reads from the place camera. Travels toward +Z.
 *  Low flat chassis, side pods, nose fairing, slick tires, visible steering wheel,
 *  seated driver with a helmet. `body` = bodywork color, `trim` = helmet + number plate. */
export function buildKart(name: string, body: MatName, trim: MatName = 'white') {
  const b = new MeshBuilder();
  b.ao = { base: 0, range: 0.6, min: 0.78 };
  const FLOOR = 0.1;
  // chassis: thin floor tray, side rails, rear axle and bumper tube
  b.add('metal', box(0.8, 0.035, 1.75), T(0, FLOOR, -0.05));
  for (const sx of [-0.42, 0.42]) b.add('metal', limb([sx, FLOOR + 0.03, -0.95], [sx, FLOOR + 0.03, 0.95], 0.025, false));
  b.add('metal', limb([-0.72, 0.25, -0.78], [0.72, 0.25, -0.78], 0.025, false)); // rear axle
  b.add('metal', limb([-0.58, 0.2, -1.18], [0.58, 0.2, -1.18], 0.028, false)); // rear bumper
  for (const sx of [-0.42, 0.42]) b.add('metal', limb([sx, FLOOR + 0.03, -0.9], [sx * 1.3, 0.2, -1.18], 0.028, false));
  // slick tires: wide rears, narrower fronts
  slick(b, -0.7, -0.78, 0.25, 0.32, -1);
  slick(b, 0.7, -0.78, 0.25, 0.32, 1);
  slick(b, -0.64, 0.78, 0.2, 0.2, -1);
  slick(b, 0.64, 0.78, 0.2, 0.2, 1);
  // nose fairing: low wedge across the front, with a front panel (number plate) above the driver's feet
  b.add(body, box(1.16, 0.12, 0.34, 0.05, 1), T(0, 0.08, 1.12));
  b.add(body, box(0.5, 0.1, 0.5, 0.04, 1), TR(0, 0.12, 0.85, -0.12, 0, 0));
  b.add(body, box(0.52, 0.3, 0.05, 0.02, 1), TR(0, 0.18, 0.62, -0.45, 0, 0));
  b.add(trim, box(0.32, 0.18, 0.02), TR(0, 0.24, 0.66, -0.45, 0, 0)); // number disc
  // side pods: low flat panels between the wheels
  for (const sx of [-1, 1]) {
    b.add(body, box(0.2, 0.13, 0.82, 0.05, 1), T(sx * 0.6, 0.08, 0.0));
    b.add(trim, box(0.205, 0.035, 0.6), T(sx * 0.6, 0.15, 0.0)); // pinstripe
  }
  // seat: low bucket behind the center
  b.add('rubber', box(0.42, 0.12, 0.42, 0.05, 1), T(0, FLOOR + 0.03, -0.32));
  b.add('rubber', box(0.44, 0.42, 0.08, 0.04, 1), TR(0, FLOOR + 0.08, -0.55, -0.32, 0, 0));
  // engine on the left rear with exhaust
  b.add('metal', box(0.26, 0.26, 0.3, 0.05, 1), T(0.36, FLOOR + 0.03, -0.82));
  b.add('metal', limb([0.36, 0.36, -0.86], [0.36, 0.4, -1.08], 0.045, false));
  // steering column + round wheel facing the driver
  b.add('metal', limb([0, FLOOR + 0.04, 0.52], [0, 0.6, 0.2], 0.02, false));
  const wheel = new THREE.TorusGeometry(0.15, 0.025, 5, 16);
  b.add('rubber', wheel, TR(0, 0.6, 0.18, -0.55, 0, 0));
  b.add('rubber', box(0.24, 0.03, 0.03), TR(0, 0.585, 0.18, -0.55, 0, 0));
  // driver: legs forward to the pedals, torso leaning back, arms reaching the wheel, helmet with visor
  const suit: MatName = 'rubber';
  for (const sx of [-0.11, 0.11]) b.add(suit, limb([sx, 0.26, -0.22], [sx, 0.2, 0.5], 0.065));
  b.add(suit, limb([0, 0.3, -0.3], [0, 0.66, -0.42], 0.165)); // torso
  for (const sx of [-1, 1]) {
    // upper arm from the shoulder down to the elbow, forearm up to the wheel rim
    const sh: V3 = [sx * 0.2, 0.7, -0.4],
      el: V3 = [sx * 0.22, 0.53, -0.12],
      hand: V3 = [sx * 0.13, 0.62, 0.15];
    b.add(suit, limb(sh, el, 0.052));
    b.add(suit, limb(el, hand, 0.045));
  }
  b.add(body, cyl(0.13, 0.15, 0.08, 14), T(0, 0.74, -0.42)); // collar / neck brace in team color
  b.add(trim, new THREE.SphereGeometry(0.17, 14, 10), T(0, 0.95, -0.42));
  b.add('rubber', helmetVisor(), T(0, 0.95, -0.42));
  b.add(body, new THREE.TorusGeometry(0.17, 0.02, 4, 14, Math.PI), TR(0, 0.95, -0.42, 0, HALF_PI, 0)); // helmet stripe
  return b.build(name);
}

type V3 = [number, number, number];
/** Capsule (or plain rod) running from a to b. */
function limb(a: V3, c: V3, r: number, round = true) {
  const va = new THREE.Vector3(...a),
    vc = new THREE.Vector3(...c);
  const dir = vc.clone().sub(va);
  const len = dir.length();
  const g = round ? new THREE.CapsuleGeometry(r, Math.max(0.001, len), 2, 7) : new THREE.CylinderGeometry(r, r, len, 6, 1);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
  g.translate((a[0] + c[0]) / 2, (a[1] + c[1]) / 2, (a[2] + c[2]) / 2);
  return g;
}

/** Visor band on the front of a 0.17 m helmet: a thin spherical strip facing +Z. */
function helmetVisor() {
  const g = new THREE.SphereGeometry(0.172, 14, 4, Math.PI * 0.12, Math.PI * 0.76, Math.PI * 0.4, Math.PI * 0.17);
  return g;
}

// ---------------- sim rig ----------------
/** Sim racing rig with triple monitors. Driver faces -Z; screens face +Z. ~1.2x real size. */
export function buildSimRig() {
  const b = new MeshBuilder();
  b.ao = { base: 0, range: 1.0, min: 0.72 };
  const s = 1.2;
  b.at(0, 0, 0, 0, () => {
    // aluminium profile frame
    b.add('metal', box(0.08, 0.08, 1.55), T(-0.3, 0, 0.0));
    b.add('metal', box(0.08, 0.08, 1.55), T(0.3, 0, 0.0));
    b.add('metal', box(0.68, 0.08, 0.08), T(0, 0, -0.75));
    b.add('metal', box(0.68, 0.08, 0.08), T(0, 0, 0.75));
    for (const sx of [-0.3, 0.3]) b.add('metal', box(0.07, 0.75, 0.07), T(sx, 0.08, -0.55));
    b.add('metal', box(0.68, 0.07, 0.07), T(0, 0.8, -0.55));
    // wheel deck, wheel base and rim
    b.add('rubber', box(0.22, 0.18, 0.2, 0.04, 1), T(0, 0.82, -0.5));
    b.add('rubber', revolve([[0.15, -0.02], [0.17, 0], [0.15, 0.02], [0.13, 0]], 20, { crease: 80 }), TR(0, 0.98, -0.38, HALF_PI - 0.35, 0, 0));
    // pedals
    b.add('metal', box(0.42, 0.06, 0.18, 0.02, 1), TR(0, 0.08, -0.68, 0.5, 0, 0));
    // bucket seat: cushion + reclined back with side bolsters
    b.add('rubber', box(0.5, 0.18, 0.5, 0.08, 2), T(0, 0.1, 0.35));
    b.add('rubber', box(0.52, 0.75, 0.16, 0.08, 2), TR(0, 0.18, 0.66, -0.35, 0, 0));
    for (const sx of [-0.25, 0.25]) b.add('rubber', box(0.08, 0.5, 0.42, 0.04, 1), TR(sx, 0.2, 0.5, -0.2, 0, 0));
    b.add('accent', box(0.3, 0.06, 0.14, 0.03, 1), TR(0, 0.86, 0.79, -0.35, 0, 0)); // headrest stripe
    // triple monitor stand
    b.add('metal', cyl(0.035, 0.035, 1.3, 8), T(0, 0, -1.2));
    b.add('metal', box(0.6, 0.04, 0.4, 0.02, 1), T(0, 0, -1.2));
    const monW = 0.98,
      monH = 0.58;
    const mon = (x: number, ry: number) => {
      b.at(x, 1.05, -1.2, ry, () => {
        b.add('rubber', cbox(monW, monH, 0.05, 0.015, 1), T(0, 0, 0));
        b.add('screen', cbox(monW - 0.05, monH - 0.05, 0.012), T(0, 0, 0.03));
      });
    };
    mon(0, 0);
    mon(-monW * 0.98, 0.55);
    mon(monW * 0.98, -0.55);
  }, s);
  return b.build('sim-rig');
}

// ---------------- pit garage ----------------
/** Three-bay pit garage, 26 m wide, center bay open (sim rig goes inside), office annex east. Front faces +Z. */
export function buildPitGarage() {
  const b = new MeshBuilder();
  const W = 26,
    D = 12,
    H = 6.6,
    OPEN_H = 4.6;
  const zf = D / 2; // front face
  b.add('concrete', box(W + 0.6, 0.16, D + 0.6, 0.06, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('offwhite', box(7.9, 0.02, D - 1.2), T(0, 0.16, 0), { ao: 'flat' }); // light epoxy floor in the open bay
  // shell
  b.add('white', box(W, H, 0.4, 0.12, 1), T(0, 0, -zf + 0.2));
  for (const sx of [-1, 1]) b.add('white', box(0.5, H, D, 0.15, 2), T(sx * (W / 2 - 0.25), 0, 0));
  // interior bay dividers (offwhite)
  for (const sx of [-4.3, 4.3]) b.add('offwhite', box(0.3, H - 0.5, D - 0.8), T(sx, 0.16, 0));
  // front piers and header with accent band
  for (const sx of [-12.2, -4.3, 4.3, 12.2]) b.add('white', box(1.6, OPEN_H, 0.7, 0.12, 1), T(sx, 0, zf - 0.35));
  b.add('white', box(W, H - OPEN_H, 0.8, 0.14, 2), T(0, OPEN_H, zf - 0.4));
  b.add('accent', box(W + 0.04, 0.36, 0.82, 0.08, 1), T(0, OPEN_H + 0.55, zf - 0.39));
  // roof slab with soft edges, slight overhang
  // roof slab with soft edges and a slight overhang; narrow skylight strips break up the plane
  b.add('white', box(W + 1.2, 0.5, D + 1.2, 0.2, 2), T(0, H, 0));
  b.add('roof', box(W - 1, 0.08, D - 1), T(0, H + 0.5, 0), { ao: 'flat' });
  for (const sx of [-8.6, 0, 8.6]) b.add('glass', box(1.4, 0.3, D - 4.5, 0.08, 1), T(sx, H + 0.5, -0.3));
  b.add('white', box(2.6, 1.0, 2.0, 0.3, 2), T(12, H + 0.5, -4));
  // closed bays: ribbed roll-up doors
  for (const bx of [-8.25, 8.25]) {
    b.add('offwhite', box(6.8, OPEN_H, 0.12), T(bx, 0, zf - 0.55));
    for (let i = 1; i < 9; i++) b.add('white', box(6.8, 0.06, 0.06), T(bx, i * (OPEN_H / 9), zf - 0.47));
  }
  // open bay: rolled door drum, ceiling light strip, interior fit-out
  b.add('metal', cyl(0.32, 0.32, 6.8, 16), TR(0, OPEN_H - 0.25, zf - 0.85, 0, 0, HALF_PI));
  b.add('window-lit', box(6, 0.12, 0.5), T(0, H - 0.25, 0), { ao: 'flat' });
  b.add('window-lit', box(6, 0.12, 0.5), T(0, H - 0.25, -3), { ao: 'flat' });
  b.add('window-lit', box(8.2, H - 0.4, 0.1), T(0, 0.16, -zf + 0.46)); // bright inner back wall (glows at night)
  b.add('wood', box(3.2, 1.6, 0.06, 0.02, 1), T(-1.6, 1.6, -zf + 0.54)); // tool board
  for (let i = 0; i < 3; i++) b.add('metal', box(1.8, 0.05, 0.5), T(2.4, 0.6 + i * 0.75, -zf + 0.8)); // shelving
  for (const sx of [1.55, 3.25]) b.add('metal', box(0.05, 2.2, 0.5), T(sx, 0.16, -zf + 0.8));
  for (let i = 0; i < 3; i++) b.add('rubber', cyl(0.3, 0.3, 0.26, 14), TR(2.4, 0.95 + i * 0.75, -zf + 0.8, 0, 0, HALF_PI)); // spare tires
  b.add('accent', box(1.0, 1.0, 0.6, 0.06, 1), T(-3.0, 0.16, -zf + 1.0)); // tool chest
  b.add('metal', box(1.0, 0.08, 0.62), T(-3.0, 1.16, -zf + 1.0));
  // wall TV with telemetry, desk + laptop, accent LED strip along the back wall
  b.add('rubber', box(2.6, 1.5, 0.08, 0.03, 1), T(0.6, 2.2, -zf + 0.55));
  b.add('screen', box(2.48, 1.38, 0.02), T(0.6, 2.26, -zf + 0.6));
  b.add('accent', box(7.8, 0.08, 0.04), T(0, 4.0, -zf + 0.53));
  b.add('wood', box(2.2, 0.06, 0.8, 0.02, 1), T(-3.0, 0.95, -zf + 2.6));
  for (const sx of [-4, -2]) b.add('metal', box(0.06, 0.8, 0.7), T(sx, 0.16, -zf + 2.6));
  b.add('metal', box(0.5, 0.03, 0.35, 0.01, 1), T(-3.2, 1.01, -zf + 2.6));
  b.add('screen', box(0.48, 0.32, 0.02), TR(-3.2, 1.03, -zf + 2.42, 0.25, 0, 0));
  // floor stripe at the door line
  b.add('accent', box(7.6, 0.01, 0.18), T(0, 0.165, zf - 1.4), { ao: 'flat' });
  // office annex (east): glass front, lit inside
  b.at(W / 2 + 4.2, 0, -0.5, 0, () => {
    b.add('white', box(8, 4.4, 10.5, 0.2, 2), T(0, 0, -0.4));
    b.add('glass', box(7.0, 3.0, 0.1), T(0, 0.6, 4.86));
    b.add('window-lit', box(3.0, 3.0, 0.1), T(-1.6, 0.6, 4.85));
    for (const sx of [-2.4, -0.8, 0.8, 2.4]) b.add('white', box(0.14, 3.0, 0.2), T(sx, 0.6, 4.9));
    b.add('white', box(8.8, 0.4, 11.3, 0.15, 2), T(0, 4.4, -0.2));
  });
  return b.build('pit-garage');
}

// ---------------- tire wall ----------------
/** Straight tire barrier: 6 tires long (4 m), 2 high, painted top row. Long axis = X. */
export function buildTireWall(name = 'tire-wall', top: MatName = 'paint-white') {
  const b = new MeshBuilder();
  b.ao = { base: 0, range: 0.9, min: 0.7 };
  const r = 0.32,
    ri = 0.17,
    h = 0.27;
  const tire = revolve(
    [
      [ri, h],
      [ri, 0],
      [r - 0.05, 0],
      [r, 0.05],
      [r, h - 0.05],
      [r - 0.05, h],
      [ri, h],
    ] as P2[],
    12,
    { crease: 50 },
  );
  const n = 6;
  for (let row = 0; row < 2; row++)
    for (let i = 0; i < n; i++) {
      const x = (i - (n - 1) / 2) * (2 * r + 0.02);
      const mat: MatName = row === 0 ? 'rubber' : top;
      b.add(mat, tire, T(x, row * h, 0));
    }
  // conveyor-belt cover on the track side keeps the barrier reading as one clean band
  const len = n * (2 * r + 0.02);
  b.add(top, box(len, h * 1.6, 0.06, 0.02, 1), T(0, 0.04, r + 0.03));
  return b.build(name);
}

// ---------------- grandstand ----------------
/** Small covered grandstand, 18 m wide, seven rows, faces +Z. */
export function buildGrandstand() {
  const b = new MeshBuilder();
  const L = 18,
    rows = 7,
    rise = 0.48,
    run = 0.9;
  const front = 3.2; // z of first row front edge
  for (let i = 0; i < rows; i++) {
    const z = front - i * run;
    b.add('white', box(L, rise * (i + 1), run, 0.06, 1), T(0, 0, z - run / 2));
    // seat bench on each step
    b.add('accent', box(L - 1.2, 0.22, 0.38, 0.08, 1), T(0, rise * (i + 1), z - run * 0.62));
  }
  // side walls (stepped silhouette) as solid white cheeks
  const back = front - rows * run;
  for (const sx of [-1, 1]) {
    for (let i = 0; i < rows; i++) {
      const z = front - i * run;
      b.add('white', box(0.35, rise * (i + 1) + 0.9, run, 0.08, 1), T(sx * (L / 2 + 0.17), 0, z - run / 2));
    }
  }
  // back wall + stairs rail
  b.add('white', box(L + 0.7, rise * rows + 1.1, 0.3, 0.1, 1), T(0, 0, back - 0.15));
  // roof canopy: thin curved sheet cantilevered from the back on slim columns
  const prof: P2[] = [];
  const N = 10;
  const span = rows * run + 3.4;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    prof.push([-(-0.6 + t * span), 7.2 + Math.sin(t * Math.PI) * 0.7 - t * 0.8]);
  }
  for (let i = N; i >= 0; i--) {
    const t = i / N;
    prof.push([-(-0.6 + t * span), 7.0 + Math.sin(t * Math.PI) * 0.7 - t * 0.8]);
  }
  prof.push(prof[0]!);
  // straight path along X: outward normal is -Z, so profile u = -(z offset)
  const path: P2[] = [
    [-L / 2 - 0.6, back],
    [L / 2 + 0.6, back],
  ];
  b.add('white', sweep(prof, path, { closed: false, crease: 40 }));
  for (const sx of [-L / 2 + 0.6, -L / 6, L / 6, L / 2 - 0.6]) b.add('metal', cyl(0.14, 0.14, 7.3, 10), T(sx, 0, back - 0.5));
  return b.build('grandstand');
}

// ---------------- start gantry ----------------
/** Start/finish gantry spanning a 10 m wide track, long axis = Z (spans across an east-west straight). */
export function buildStartGantry() {
  const b = new MeshBuilder();
  const span = 11;
  for (const sz of [-span / 2, span / 2]) {
    b.add('metal', box(0.35, 5.6, 0.35, 0.08, 1), T(0, 0, sz));
    b.add('concrete', box(0.8, 0.3, 0.8, 0.1, 1), T(0, 0, sz));
  }
  b.add('white', box(0.9, 1.0, span + 0.6, 0.2, 2), T(0, 5.2, 0));
  b.add('accent', box(0.92, 0.28, span + 0.62, 0.08, 1), T(0, 5.55, 0));
  for (let i = 0; i < 5; i++) {
    const z = (i - 2) * 0.9;
    for (const sx of [-0.47, 0.47]) b.add('rubber', box(0.04, 0.5, 0.5, 0.02, 1), T(sx, 5.25, z));
    for (const sx of [-0.5, 0.5]) b.add('curb-red', cyl(0.16, 0.16, 0.05, 12), TR(sx, 5.5, z, 0, 0, HALF_PI));
  }
  return b.build('start-gantry');
}

// ---------------- race control ----------------
/** Small race-control tower: white base, glass cab with a thin roof, faces +Z. */
export function buildRaceControl() {
  const b = new MeshBuilder();
  b.add('white', box(3.2, 4.2, 3.2, 0.25, 2), T(0, 0, 0));
  b.add('white', box(5.2, 0.4, 5.2, 0.15, 2), T(0, 4.2, 0));
  b.add('glass', box(4.6, 2.4, 4.6, 0.1, 1), T(0, 4.6, 0));
  b.add('window-lit', box(4.62, 0.9, 4.62, 0.05, 1), T(0, 4.7, 0));
  for (const [x, z] of [
    [-2.2, -2.2],
    [2.2, -2.2],
    [2.2, 2.2],
    [-2.2, 2.2],
  ])
    b.add('white', box(0.18, 2.4, 0.18), T(x, 4.6, z));
  b.add('white', box(5.8, 0.45, 5.8, 0.18, 2), T(0, 7.0, 0));
  b.add('accent', box(5.82, 0.16, 5.82, 0.06, 1), T(0, 7.15, 0));
  b.add('metal', cyl(0.05, 0.05, 3, 6), T(1.8, 7.45, -1.8));
  b.add('white', box(0.04, 0.7, 1.1), T(1.8, 9.6, -1.25)); // flag
  return b.build('race-control');
}
