// Island styles (UI4 item 10): the 3D world's colors, chosen separately from the site theme (UI only).
// A style is a preset id or Custom ({ base preset, colors }). The world applies one with
// `world.setIslandStyle(style)`; Settings shows `ISLAND_STYLES` (names + swatches) and previews colors
// live through `previewIslandStyle()` before they are saved.
import * as THREE from 'three';
import { PALETTES, type Palette } from './palettes';
import type { PaletteId } from './types';

export type IslandStyleId = 'day' | 'tropical' | 'golden' | 'dusk' | 'night' | 'midnight';

/** The colors Custom can change (live color pickers). sRGB hex. */
export interface IslandColors {
  /** Lowlands and meadows. */
  landLow: string;
  /** Hills and woods. */
  landHigh: string;
  /** Cliffs and rock. */
  rock: string;
  /** Beaches. */
  sand: string;
  /** Water near the shore (the deep sea is a darker shade of it). */
  water: string;
  /** Trees and other foliage. */
  foliage: string;
}

export type IslandStyle = IslandStyleId | { base: IslandStyleId; colors: Partial<IslandColors> };

export interface IslandStylePreset {
  id: IslandStyleId;
  name: string;
  /** Dark island: light labels, moonlit land, night glow. */
  dark: boolean;
  /** Swatch colors for the picker: land, hills, sand, water. */
  swatch: [string, string, string, string];
  /** CSS gradient of the swatch. */
  swatchCss: string;
  colors: IslandColors;
  palette: Palette;
}

/** A Palette plus the model material palette it uses. */
const pal = (base: PaletteId, p: Partial<Palette>): Palette => ({ ...PALETTES[base], ...p });

/** The new dark default: calm, but green land, warm sand and teal water instead of blue-gray. */
const NIGHT = pal('night', {
  name: 'Night',
  sky: '#0d171d',
  horizon: '#12212a',
  land: '#2b4634',
  veg: '#2c5638',
  vegDeep: '#1f432c',
  rock: '#4b4c45',
  beach: '#6f6243',
  shore: '#18597a',
  deep: '#0d3658',
  haze: '#111d24',
  hemi: ['#86a0c0', '#2b3526', 1.85],
  treeLeaf: '#2e6542',
  treeTrunk: '#3e3631',
});

const TROPICAL = pal('day', {
  name: 'Tropical',
  sky: '#e8f6f8',
  horizon: '#e3f2f4',
  land: '#c7e5a2',
  veg: '#95d077',
  vegDeep: '#69b457',
  rock: '#e4ddcc',
  beach: '#f7e8c0',
  shore: '#7cdbe8',
  deep: '#2bb0d4',
  haze: '#eef7f6',
  treeLeaf: '#8ed07a',
});

const presets: { id: IslandStyleId; models: PaletteId; p: Palette }[] = [
  { id: 'day', models: 'day', p: PALETTES.day },
  { id: 'tropical', models: 'day', p: TROPICAL },
  { id: 'golden', models: 'golden', p: PALETTES.golden },
  { id: 'dusk', models: 'dusk', p: PALETTES.dusk },
  { id: 'night', models: 'night', p: NIGHT },
  { id: 'midnight', models: 'night', p: { ...PALETTES.night, name: 'Midnight blue' } },
];

const colorsOf = (p: Palette): IslandColors => ({ landLow: p.land, landHigh: p.veg, rock: p.rock, sand: p.beach, water: p.shore, foliage: p.treeLeaf });

/** The presets, in picker order. */
export const ISLAND_STYLES: IslandStylePreset[] = presets.map(({ id, p }) => ({
  id,
  name: p.name,
  dark: p.dark,
  swatch: [p.land, p.veg, p.beach, p.shore],
  swatchCss: `linear-gradient(135deg, ${p.veg} 0 35%, ${p.land} 35% 60%, ${p.beach} 60% 70%, ${p.shore} 70%)`,
  colors: colorsOf(p),
  palette: p,
}));

/** The island style that goes with a site theme when none was picked. */
export const defaultIslandStyle = (dark: boolean): IslandStyleId => (dark ? 'night' : 'day');

/** An island style from the old single palette setting (day / golden / dusk / night). */
export const islandStyleFromPalette = (p: PaletteId | undefined | null): IslandStyleId => (p && ISLAND_STYLES.some((s) => s.id === p) ? (p as IslandStyleId) : 'day');

const shade = (hex: string, k: number) => `#${new THREE.Color(hex).multiplyScalar(k).getHexString()}`;

/** Resolves a style to the world palette, the model material palette and the material overrides. */
export function resolveIslandStyle(style: IslandStyle | null | undefined): { palette: Palette; models: PaletteId; overrides: Record<string, string>; dark: boolean; key: string } {
  const id = (typeof style === 'string' ? style : style?.base) ?? 'day';
  const preset = presets.find((p) => p.id === id) ?? presets[0]!;
  const c = typeof style === 'object' && style ? style.colors : {};
  const p: Palette = { ...preset.p };
  if (c.landLow) p.land = c.landLow;
  if (c.landHigh) {
    p.veg = c.landHigh;
    p.vegDeep = shade(c.landHigh, 0.82);
  }
  if (c.rock) p.rock = c.rock;
  if (c.sand) p.beach = c.sand;
  if (c.water) {
    p.shore = c.water;
    p.deep = shade(c.water, 0.62);
  }
  if (c.foliage) p.treeLeaf = c.foliage;
  // ground materials in scenes follow the island (lawns, leaves, sand, water)
  const overrides: Record<string, string> = { 'tree-leaf': p.treeLeaf };
  if (c.landLow) overrides.grass = c.landLow;
  if (c.sand) overrides.sand = c.sand;
  if (c.water) overrides.water = c.water;
  if (preset.id === 'tropical') Object.assign(overrides, { grass: '#9fd67e', water: '#62cfe2' });
  if (preset.id === 'night') Object.assign(overrides, { grass: '#2f5a3a', turf: '#2f6a3f' });
  return { palette: p, models: preset.models, overrides, dark: p.dark, key: JSON.stringify(style ?? 'day') };
}

// ---------- live preview (Settings' color pickers, before a style is saved) ----------
type PreviewFn = (s: IslandStyle | null) => void;
const previewers = new Set<PreviewFn>();
/** Shows a style on the map right away without saving it; null ends the preview (the saved style returns). */
export function previewIslandStyle(s: IslandStyle | null) {
  previewers.forEach((f) => f(s));
}
/** The map listens for previews (MapScreen). */
export function onIslandPreview(f: PreviewFn): () => void {
  previewers.add(f);
  return () => previewers.delete(f);
}
