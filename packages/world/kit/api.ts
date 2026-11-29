// Everything a custom model needs, in one import (used by agent-built models, see STYLE.md):
//   import { MeshBuilder, T, box, ribbonBlock, treeRound } from '@atlas/world/kit';
//   export default function build() { const b = new MeshBuilder(); ...; return b.build('model'); }
export * as THREE from 'three';
export { MeshBuilder, T, TR, countTris, makeMaterial, type AoMode, type AddOpts } from './lib/builder';
export * from './lib/geom';
export * from './lib/buildings';
export * from './lib/props';
export { MAT_NAMES, SIGNATURE_NAMES, DAY, type MatName } from './lib/materials';
