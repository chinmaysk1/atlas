import materials from '../../materials.json';

/** Signature materials (CONTRACT.md): bold real colors for the ONE hero element of a model. */
export const SIGNATURE_NAMES = [
  'sig-red',
  'sig-black',
  'sig-green',
  'sig-gold',
  'sig-blue',
  'sig-orange',
  'sig-pink',
  'sig-purple',
  'neon',
] as const;

export const MAT_NAMES = [
  'white',
  'offwhite',
  'glass',
  'roof',
  'tile',
  'concrete',
  'asphalt',
  'paint-white',
  'curb-red',
  'grass',
  'turf',
  'water',
  'tree-leaf',
  'tree-trunk',
  'metal',
  'rubber',
  'wood',
  'sand',
  'accent',
  'secondary',
  'screen',
  'window-lit',
  ...SIGNATURE_NAMES,
] as const;
export type MatName = (typeof MAT_NAMES)[number];

type Base = Record<string, { roughness: number; metalness: number }>;
type Pal = Record<string, string | Record<string, [string, number]>>;

const base = materials.base as Base;
const day = materials.palettes.day as unknown as Pal;

export const DAY = Object.fromEntries(
  MAT_NAMES.map((n) => [n, { color: day[n] as string, ...base[n]! }]),
) as Record<MatName, { color: string; roughness: number; metalness: number }>;
