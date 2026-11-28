// UI round 4 (#10): the site theme (menus and panels) and the island style (the 3D world's colors) are
// separate settings. This is the one adapter between the saved settings and the world engine.
//
// World API (UI4-world): `world.setIslandStyle(id | { base, colors })` and the presets in
// world/islandStyles.ts (`ISLAND_STYLES`: names, swatches, colors). Custom colors preview live.
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { IslandColors, Settings, UiTheme } from '@atlas/core/api';
import { ISLAND_STYLES, resolveIslandStyle, type IslandStyle, type IslandStyleId } from '../../world/islandStyles';
import type { World } from '../../world/World';

export interface IslandPreset {
  id: string;
  name: string;
  /** Swatch colors for the picker: land, hills, sand, water. */
  swatch: [string, string, string, string];
  /** A dark sky (labels turn light). */
  dark: boolean;
  colors: IslandColors;
}

/** The world's island style presets (Day, Tropical, Golden hour, Dusk, Night, Midnight blue). */
export const ISLAND_PRESETS: IslandPreset[] = ISLAND_STYLES.map((p) => ({ id: p.id, name: p.name, swatch: p.swatch, dark: p.dark, colors: { ...p.colors } }));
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
  /** The same, as the world takes it. */
  style: IslandStyle;
  /** The preset id under it (data-palette). */
  base: string;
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
    const st: IslandStyle = custom ? { base: p.id as IslandStyleId, colors: custom } : (p.id as IslandStyleId);
    const r = resolveIslandStyle(st);
    return { dark, lightLabels: r.dark, island: { id: p.id, custom }, style: st, base: p.id, sky: r.palette.sky };
  }, [theme, sys, style, custom]);
}

/** Shows an island style in the world. */
export function applyIsland(world: World, look: Look) {
  world.setIslandStyle(look.style);
}

/** The colors a Custom style starts from: the shown preset's. */
export const colorsOf = (id: string): IslandColors => ({ ...preset(id).colors });
