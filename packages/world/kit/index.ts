// Asset registry: every exported asset, its kind and its builder.
import type * as THREE from 'three';
import { MeshBuilder } from './lib/builder';
import { bench, bush, lamp, treeCone, treeOak, treeRound } from './lib/props';
import { buildRingCampus } from './landmarks/ring-campus';
import { buildCalPolyCampus } from './landmarks/calpoly-campus';
import { buildStadiumBowl } from './landmarks/stadium-bowl';
import { buildPLetter } from './landmarks/p-letter';
import { buildMarketHall } from './landmarks/market-hall';
import { buildLibrary, buildShopFront, buildTrailheadSign } from './places';
import { buildKartTrack } from './spotter/track';
import { buildGrandstand, buildKart, buildPitGarage, buildSimRig, buildRaceControl, buildStartGantry, buildTireWall } from './spotter/pieces';

export type AssetKind = 'landmark' | 'kit' | 'scene-piece';
export interface AssetDef {
  kind: AssetKind;
  build: () => THREE.Group;
  drape?: boolean;
}

const single = (name: string, fn: (b: MeshBuilder) => void) => () => {
  const b = new MeshBuilder();
  fn(b);
  return b.build(name);
};

export const ASSETS: Record<string, AssetDef> = {
  'ring-campus': { kind: 'landmark', build: buildRingCampus },
  'calpoly-campus': { kind: 'landmark', build: buildCalPolyCampus },
  'stadium-bowl': { kind: 'landmark', build: buildStadiumBowl },
  'p-letter': { kind: 'landmark', build: buildPLetter, drape: true },
  'market-hall': { kind: 'landmark', build: buildMarketHall },
  // kit pieces for new places (P3)
  'shop-front': { kind: 'kit', build: buildShopFront },
  'trailhead-sign': { kind: 'kit', build: buildTrailheadSign },
  library: { kind: 'kit', build: buildLibrary },
  // Spotter scene pieces
  'kart-track': { kind: 'scene-piece', build: buildKartTrack },
  'pit-garage': { kind: 'kit', build: buildPitGarage },
  'sim-rig': { kind: 'kit', build: buildSimRig },
  grandstand: { kind: 'kit', build: buildGrandstand },
  'tire-wall': { kind: 'kit', build: () => buildTireWall('tire-wall', 'paint-white') },
  'tire-wall-red': { kind: 'kit', build: () => buildTireWall('tire-wall-red', 'curb-red') },
  'race-control': { kind: 'kit', build: buildRaceControl },
  'start-gantry': { kind: 'kit', build: buildStartGantry },
  'kart-accent': { kind: 'kit', build: () => buildKart('kart-accent', 'accent') },
  'kart-secondary': { kind: 'kit', build: () => buildKart('kart-secondary', 'secondary') },
  'kart-white': { kind: 'kit', build: () => buildKart('kart-white', 'white', 'accent') },
  // shared kit (close-up detail)
  'tree-round': { kind: 'kit', build: single('tree-round', (b) => treeRound(b, 0, 0, { h: 5.4, detail: 2, seed: 3 })) },
  'tree-oak': { kind: 'kit', build: single('tree-oak', (b) => treeOak(b, 0, 0, { h: 6.8, detail: 2, seed: 2 })) },
  'tree-cone': { kind: 'kit', build: single('tree-cone', (b) => treeCone(b, 0, 0, { h: 9, detail: 2, seed: 4 })) },
  bush: { kind: 'kit', build: single('bush', (b) => bush(b, 0, 0)) },
  bench: { kind: 'kit', build: single('bench', (b) => bench(b, 0, 0)) },
  lamp: { kind: 'kit', build: single('lamp', (b) => lamp(b, 0, 0)) },
};
