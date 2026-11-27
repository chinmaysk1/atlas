import materials from '../../../../packages/world/materials.json';
import type { PaletteId } from './types';

/** Terrain, light and sky settings for one palette preset. Colors are sRGB hex. */
export interface Palette {
  id: PaletteId;
  name: string;
  /** Swatch gradient for the picker. */
  swatch: string;
  dark: boolean;
  lightLabels: boolean;
  sky: string;
  horizon: string;
  land: string;
  veg: string;
  vegDeep: string;
  rock: string;
  beach: string;
  shore: string;
  deep: string;
  /** Fog-of-war haze tint and strength. */
  haze: string;
  fogAmt: number;
  /** Hillshade contrast (0..1). */
  shade: number;
  hemi: [string, string, number];
  sun: [string, number, number, number]; // color, intensity, elevation deg, azimuth deg
  envIntensity: number;
  /** Tone-mapping exposure for models (the terrain shader is not tone mapped). */
  exposure: number;
  treeLeaf: string;
  treeTrunk: string;
  shadow: number;
}

export const PALETTES: Record<PaletteId, Palette> = {
  day: {
    id: 'day',
    name: 'Day',
    swatch: 'linear-gradient(135deg,#dfe9cf,#9fd0f0)',
    dark: false,
    lightLabels: false,
    sky: '#eef3f7',
    horizon: '#e9eef2',
    land: '#dde8c9',
    veg: '#bdd69e',
    vegDeep: '#96bf7a',
    rock: '#e5e1d7',
    beach: '#f2ead6',
    shore: '#bfe2f7',
    deep: '#93cbf1',
    haze: '#f1f3f4',
    fogAmt: 0.9,
    shade: 0.8,
    hemi: ['#f2f6fb', '#d9d4c8', 1.0],
    sun: ['#fffaf2', 2.6, 55, -111],
    envIntensity: 0.5,
    exposure: 0.82,
    treeLeaf: '#b3d896',
    treeTrunk: '#9a8070',
    shadow: 1,
  },
  golden: {
    id: 'golden',
    name: 'Golden hour',
    swatch: 'linear-gradient(135deg,#f3d6a8,#e7a27a)',
    dark: false,
    lightLabels: false,
    sky: '#f4e8d8',
    horizon: '#f3e2cc',
    land: '#ece5cb',
    veg: '#d3d4a2',
    vegDeep: '#b7bf83',
    rock: '#ecdcc4',
    beach: '#f5e2c2',
    shore: '#d6e5e6',
    deep: '#a9cbe0',
    haze: '#f6ecdf',
    fogAmt: 0.8,
    shade: 0.85,
    hemi: ['#fff1dc', '#d8c8a8', 1.0],
    sun: ['#ffc58a', 2.7, 20, -104],
    envIntensity: 0.45,
    exposure: 0.85,
    treeLeaf: '#a4b867',
    treeTrunk: '#9c7a62',
    shadow: 2.4,
  },
  dusk: {
    id: 'dusk',
    name: 'Dusk',
    swatch: 'linear-gradient(135deg,#a8a6d6,#f0a6b0)',
    dark: false,
    lightLabels: false,
    sky: '#bdb9d3',
    horizon: '#cbbfd3',
    land: '#c4c6d3',
    veg: '#aab5bc',
    vegDeep: '#93a3ad',
    rock: '#cbc5d2',
    beach: '#ddd5d6',
    shore: '#b5c5e3',
    deep: '#8ea3cf',
    haze: '#c9c6dc',
    fogAmt: 0.78,
    shade: 0.8,
    hemi: ['#d6d4ff', '#9a98b8', 1.3],
    sun: ['#ffb0bf', 1.6, 14, -98],
    envIntensity: 0.4,
    exposure: 0.95,
    treeLeaf: '#7fa088',
    treeTrunk: '#7a6670',
    shadow: 2,
  },
  night: {
    id: 'night',
    name: 'Night',
    swatch: 'linear-gradient(135deg,#1d2529,#0d2033)',
    dark: true,
    lightLabels: true,
    sky: '#0e1418',
    horizon: '#111a20',
    land: '#2e3b45',
    veg: '#2a3c40',
    vegDeep: '#24363a',
    rock: '#36424c',
    beach: '#3a4246',
    shore: '#1d4266',
    deep: '#132f4d',
    haze: '#0b1014',
    fogAmt: 0.75,
    shade: 0.85,
    hemi: ['#6a7fa8', '#2a3240', 1.9],
    sun: ['#c9d6ff', 0.8, 40, -111],
    envIntensity: 0.3,
    exposure: 1.25,
    treeLeaf: '#2c4a3a',
    treeTrunk: '#3a3434',
    shadow: 0.6,
  },
};

export const PALETTE_ORDER: PaletteId[] = ['day', 'golden', 'dusk', 'night'];

type MatPalette = Record<string, string | Record<string, [string, number]>>;
const matPalettes = materials.palettes as unknown as Record<PaletteId, MatPalette>;
const matBase = materials.base as Record<string, { roughness: number; metalness: number }>;

/** Material color + emissive for an asset material name in a palette. */
export function materialStyle(
  pal: PaletteId,
  name: string,
): { color: string; emissive: [string, number] | null; roughness: number; metalness: number } | null {
  const p = matPalettes[pal];
  const color = p[name];
  if (typeof color !== 'string') return null;
  const em = (p.emissive as Record<string, [string, number]>)[name] ?? null;
  const base = matBase[name] ?? { roughness: 0.8, metalness: 0 };
  return { color, emissive: em, ...base };
}

export const MATERIAL_NAMES = Object.keys(matBase);
