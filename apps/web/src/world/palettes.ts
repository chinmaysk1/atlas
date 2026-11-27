import materials from './materials.json';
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
    hemi: ['#ffffff', '#b9c4ad', 1.35],
    sun: ['#fffaf2', 2.1, 42, -135],
    envIntensity: 0.28,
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
    hemi: ['#fff1dc', '#c2b394', 1.45],
    sun: ['#ffc58a', 2.4, 16, -105],
    envIntensity: 0.26,
    treeLeaf: '#a4b867',
    treeTrunk: '#9c7a62',
    shadow: 2.4,
  },
  dusk: {
    id: 'dusk',
    name: 'Dusk',
    swatch: 'linear-gradient(135deg,#a8a6d6,#f0a6b0)',
    dark: false,
    lightLabels: true,
    sky: '#c7c5dc',
    horizon: '#d6c9da',
    land: '#cfd3d6',
    veg: '#b4c2bd',
    vegDeep: '#9db1aa',
    rock: '#d4cfd8',
    beach: '#ddd5d6',
    shore: '#b5c5e3',
    deep: '#8ea3cf',
    haze: '#d2d0e4',
    fogAmt: 0.78,
    shade: 0.8,
    hemi: ['#d6d4ff', '#8e8cae', 1.55],
    sun: ['#ffa3b4', 1.2, 10, -95],
    envIntensity: 0.22,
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
    land: '#243038',
    veg: '#20302f',
    vegDeep: '#1b2b2b',
    rock: '#2c343a',
    beach: '#2e3436',
    shore: '#1a3a5a',
    deep: '#102a44',
    haze: '#0b1014',
    fogAmt: 0.7,
    shade: 0.85,
    hemi: ['#a9bddc', '#3a444e', 1.5],
    sun: ['#c9d6ff', 1.6, 34, -135],
    envIntensity: 0.25,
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
