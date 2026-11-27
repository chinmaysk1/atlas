import materials from '../../materials.json';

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
] as const;
export type MatName = (typeof MAT_NAMES)[number];

type Base = Record<string, { roughness: number; metalness: number }>;
type Pal = Record<string, string | Record<string, [string, number]>>;

const base = materials.base as Base;
const day = materials.palettes.day as unknown as Pal;

export const DAY = Object.fromEntries(
  MAT_NAMES.map((n) => [n, { color: day[n] as string, ...base[n]! }]),
) as Record<MatName, { color: string; roughness: number; metalness: number }>;
