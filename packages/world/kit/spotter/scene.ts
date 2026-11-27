// Generates scenes/spotter.json from the shared layout.
import type { SceneRecipe, SceneItem } from '../compose';
import { GARAGE, GRANDSTAND, START_X, TRACK_W, along, trackPath } from './layout';

const r1 = (v: number) => Math.round(v * 100) / 100;

export function buildSpotterRecipe(): SceneRecipe {
  const path = trackPath();
  const n = path.length;
  const items: SceneItem[] = [];
  const add = (asset: string, x: number, y: number, z: number, rotY = 0, scale = 1) =>
    items.push({ asset, pos: [r1(x), r1(y), r1(z)], rotY: r1(rotY), scale });

  add('kart-track', 0, 0, 0);
  add('pit-garage', GARAGE.x, 0, GARAGE.z);
  add('sim-rig', GARAGE.x + 0.4, 0.18, GARAGE.z + 3.4, 0, 1.4);
  add('grandstand', GRANDSTAND.x, 0, GRANDSTAND.z);
  add('start-gantry', START_X + 1, 0, -22);

  // karts: one on pole, two on track, one waiting on the apron in front of the open bay
  add('kart-accent', START_X - 6.4, 0, -23.9, Math.PI / 2, 1.25);
  const k2 = along(path, 0.22, -1.2);
  add('kart-secondary', k2.x, 0, k2.z, k2.rotY, 1.25);
  const k3 = along(path, 0.235, 1.6);
  add('kart-white', k3.x, 0, k3.z, k3.rotY, 1.25);
  add('kart-white', GARAGE.x + 2.2, 0, GARAGE.z + 9.6, -0.5, 1.25);

  // tire walls: continuous runs on the outside of the tighter corners
  const WALL = 3.96;
  const off = TRACK_W / 2 + 2.6;
  // hand-picked runs (fractions of the lap) on the outside of the three tight corners
  const RUNS: [number, number][] = [
    [0.29, 0.45],
    [0.672, 0.72],
    [0.795, 0.875],
  ];
  let wallIdx = 0;
  for (const [t0, t1] of RUNS) {
    const pts = [];
    for (let t = t0; t <= t1; t += 0.5 / n) pts.push(along(path, t, off));
    let acc = WALL / 2;
    for (let s = 1; s < pts.length; s++) {
      const a = pts[s - 1]!,
        c = pts[s]!;
      acc += Math.hypot(c.x - a.x, c.z - a.z);
      if (acc >= WALL) {
        acc -= WALL;
        add(wallIdx++ % 2 ? 'tire-wall' : 'tire-wall-red', c.x, 0, c.z, c.rotY - Math.PI / 2);
      }
    }
  }

  // trees: a few framing the pad, kept clear of the track
  const clear = (x: number, z: number, d: number) => path.every(([px, pz]) => Math.hypot(px - x, pz - z) > d);
  // rows and clumps the way Apple/Mapbox plant them: an allée on the west edge, clumps in the corners and infield
  const trees: [string, number, number, number][] = [
    ['tree-oak', -62, -40, 0.95],
    ['tree-round', -55, -44, 0.85],
    ['tree-round', -67, -45, 0.8],
    ['tree-cone', 44, -44, 1.0],
    ['tree-cone', 49, -42, 0.85],
    ['tree-cone', 54, -44, 0.95],
    ['tree-oak', 66, 22, 0.95],
    ['tree-round', 61, 30, 0.85],
    ['tree-round', 68, 33, 0.9],
    ['tree-oak', -66, 36, 0.9],
    ['tree-round', -26, 4, 0.95],
    ['tree-round', -32, 11, 0.85],
    ['tree-round', -30, -3, 0.8],
    ['tree-oak', 32, -4, 0.95],
    ['tree-round', 37, 2, 0.8],
    ['tree-round', 8, 40, 0.9],
    ['tree-round', 14, 43, 0.8],
    ['tree-oak', -20, 42, 0.9],
  ];
  for (let z = -28; z <= 26; z += 9) trees.push(['tree-round', -69, z, 0.85 + ((z + 28) % 3) * 0.05]);
  for (const [t, x, z, s] of trees) if (clear(x, z, TRACK_W / 2 + 5)) add(t, x, 0, z, (x * 13 + z * 7) % 6.28, s);
  for (const x of [-48, -14, 34]) add('lamp', x, 0, -35.5);
  add('race-control', -10, 0, -33.5);
  for (const [x, z, sc] of [
    [-20, 2, 1],
    [-17, 6, 0.8],
    [26, -2, 0.9],
    [30, 1, 0.7],
    [-60, -30, 1],
    [58, -30, 0.9],
  ] as [number, number, number][])
    add('bush', x, 0, z, x, sc);

  const target: [number, number, number] = [4, 0, -13];
  const dist = 165,
    az = (16 * Math.PI) / 180,
    el = (40 * Math.PI) / 180;
  return {
    id: 'spotter',
    pad: { w: 150, d: 100, ground: 'grass', radius: 14 },
    items,
    pins: [
      { slot: 'pit-garage', pos: [GARAGE.x + 4, 7.6, GARAGE.z] },
      { slot: 'start-line', pos: [START_X, 0.4, -22] },
      { slot: 'grandstand', pos: [GRANDSTAND.x, 8.4, GRANDSTAND.z - 1] },
      { slot: 'sim-rig', pos: [GARAGE.x + 0.4, 2.2, GARAGE.z + 3.4] },
    ],
    camera: {
      flyIn: {
        pos: [r1(target[0] + Math.sin(az) * Math.cos(el) * dist), r1(Math.sin(el) * dist), r1(target[2] + Math.cos(az) * Math.cos(el) * dist)],
        target,
      },
      orbit: { radius: 118, height: 78, degPerSec: 2 },
    },
  };
}
