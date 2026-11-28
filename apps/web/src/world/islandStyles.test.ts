import { describe, expect, it } from 'vitest';
import { defaultIslandStyle, ISLAND_STYLES, islandStyleFromPalette, resolveIslandStyle } from './islandStyles';

describe('island styles', () => {
  it('has 4-6 named presets with swatches, a light and a dark default', () => {
    expect(ISLAND_STYLES.length).toBeGreaterThanOrEqual(4);
    expect(ISLAND_STYLES.length).toBeLessThanOrEqual(6);
    for (const s of ISLAND_STYLES) {
      expect(s.name).toBeTruthy();
      expect(s.swatch).toHaveLength(4);
    }
    expect(defaultIslandStyle(true)).toBe('night');
    expect(defaultIslandStyle(false)).toBe('day');
    expect(ISLAND_STYLES.find((s) => s.id === 'night')!.dark).toBe(true);
  });
  it('maps the old palettes to styles of the same name', () => {
    expect(islandStyleFromPalette('golden')).toBe('golden');
    expect(islandStyleFromPalette(null)).toBe('day');
  });
  it('custom colors override the preset (water also sets a darker deep sea)', () => {
    const r = resolveIslandStyle({ base: 'day', colors: { water: '#2080a0', foliage: '#336633' } });
    expect(r.palette.shore).toBe('#2080a0');
    expect(r.palette.deep).not.toBe(resolveIslandStyle('day').palette.deep);
    expect(r.overrides['tree-leaf']).toBe('#336633');
    expect(r.dark).toBe(false);
  });
});
