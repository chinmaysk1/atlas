// Asset registry: every exported asset, its kind and its builder.
import type * as THREE from 'three';
import { buildRingCampus } from './landmarks/ring-campus';

export type AssetKind = 'landmark' | 'kit' | 'scene-piece';
export interface AssetDef {
  kind: AssetKind;
  build: () => THREE.Group;
  drape?: boolean;
}

export const ASSETS: Record<string, AssetDef> = {
  'ring-campus': { kind: 'landmark', build: buildRingCampus },
};
