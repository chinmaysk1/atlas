// UI round 4 (#10): the site theme (menus and panels) and the island style (the 3D world's colors) are
// separate settings. This is the one adapter between the saved settings and the world engine.
//
// World API (UI4-world, docs/UI4-BRIEF.md): `world.setIslandStyle(id | IslandColors)` and an exported
// preset list. Until that lands on this branch the presets come from the old palettes and a custom
// style falls back to its base preset (no live custom colors in the 3D view yet).
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { IslandColors, Settings, UiTheme } from '@atlas/core/api';
import { PALETTES, PALETTE_ORDER } from '../../world/palettes';
import type { PaletteId } from '../../world/types';
import type { World } from '../../world/World';

export interface IslandPreset {
  id: string;
  name: string;
  /** Swatch colors for the picker: land, hills, sand, water. */
  swatch: [string, string, string, string];
  /** A dark sky (labels turn light). */
  dark: boolean;
  /** The engine palette it runs on (until the world takes island styles directly). */
  base: PaletteId;
  colors: IslandColors;
}

const fromPalette = (id: PaletteId): IslandPreset => {
  const p = PALETTES[id];
  return {
    id,
    name: p.name,
    swatch: [p.land, p.vegDeep, p.beach, p.deep],
    dark: p.dark,
    base: id,
    colors: { landLow: p.land, landHigh: p.veg, rock: p.rock, sand: p.beach, water: p.deep, foliage: p.treeLeaf },
  };
};

export const ISLAND_PRESETS: IslandPreset[] = PALETTE_ORDER.map(fromPalette);
export const AUTO_LIGHT = 'day';
export const AUTO_DARK = 'night';

export const ISLAND_COLOR_KEYS: [keyof IslandColors, string][] = [
  ['landLow', 'Land, low'],
  ['landHigh', 'Land, high'],
  ['rock', 'Cliffs and rock'],
  ['sand', 'Sand'],
  ['water', 'Water'],
  ['foliage', 'Trees'],
];

const preset = (id: string) => ISLAND_PRESETS.find((p) => p.id === id) ?? ISLAND_PRESETS[0]!;

/* ---------- live preview of custom colors (not saved until the picker closes) ---------- */
let preview: IslandColors | null = null;
const subs = new Set<() => void>();
export function previewIsland(c: IslandColors | null) {
  preview = c;
  subs.forEach((f) => f());
}
const usePreview = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => preview,
  );

/** Whether the OS asks for dark (for Theme: System). */
function useSystemDark() {
  const q = '(prefers-color-scheme: dark)';
  const [d, setD] = useState(() => matchMedia(q).matches);
  useEffect(() => {
    const m = matchMedia(q);
    const f = () => setD(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  return d;
}

const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};

export interface Look {
  /** The UI is dark (menus, panels). */
  dark: boolean;
  /** Labels over the world are light (a dark island). */
  lightLabels: boolean;
  /** The island style to show: a preset id, or custom colors on a base preset. */
  island: { id: string; custom: IslandColors | null };
  /** The engine palette under it. */
  base: PaletteId;
  sky: string;
}

export function themeOf(s: Settings | null): UiTheme {
  return s?.theme ?? (s?.palette === 'night' ? 'dark' : 'light');
}
export function islandOf(s: Settings | null): string {
  return s?.islandStyle ?? (s && s.palette !== 'night' ? s.palette : 'auto');
}

export function useLook(s: Settings | null): Look {
  const sys = useSystemDark();
  const pv = usePreview();
  const theme = themeOf(s);
  const style = islandOf(s);
  const custom = pv ?? (style === 'custom' ? (s?.islandCustom ?? null) : null);
  return useMemo(() => {
    const dark = theme === 'dark' || (theme === 'system' && sys);
    // custom colors sit on the light or the dark base, by how dark their land is
    const darkLand = !!custom && lum(custom.landLow) < 0.18;
    const id = custom ? (darkLand ? AUTO_DARK : AUTO_LIGHT) : style === 'auto' || style === 'custom' ? (dark ? AUTO_DARK : AUTO_LIGHT) : style;
    const p = preset(id);
    return { dark, lightLabels: p.dark, island: { id: p.id, custom }, base: p.base, sky: PALETTES[p.base].sky };
  }, [theme, sys, style, custom]);
}

type IslandWorld = World & { setIslandStyle?: (s: string | IslandColors) => void };

/** Shows an island style in the world (the world agent's API when present). */
export function applyIsland(world: World, look: Look) {
  const w = world as IslandWorld;
  if (typeof w.setIslandStyle === 'function') w.setIslandStyle(look.island.custom ?? look.island.id);
  else w.setPalette(look.base);
}

/** The colors a Custom style starts from: the shown preset's. */
export const colorsOf = (id: string): IslandColors => ({ ...preset(id).colors });
