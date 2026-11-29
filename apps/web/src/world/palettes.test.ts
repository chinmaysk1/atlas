import { describe, expect, it } from 'vitest';
import { SIGNATURE_NAMES } from '../../../../packages/world/kit/lib/materials';
import { ISLAND_STYLES, resolveIslandStyle } from './islandStyles';
import { MATERIAL_NAMES, materialStyle, PALETTE_ORDER } from './palettes';

const hue = (hex: string) => {
  const r = parseInt(hex.slice(1, 3), 16) / 255, g = parseInt(hex.slice(3, 5), 16) / 255, b = parseInt(hex.slice(5, 7), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (!d) return 0;
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const sat = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const mx = Math.max(...c), mn = Math.min(...c);
  return mx ? (mx - mn) / mx : 0;
};
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

describe('signature materials in the world palettes', () => {
  it('every palette and every island style defines all nine, bold and not remapped by island overrides', () => {
    expect(SIGNATURE_NAMES).toHaveLength(9);
    for (const n of SIGNATURE_NAMES) expect(MATERIAL_NAMES).toContain(n);
    for (const style of ISLAND_STYLES) {
      const r = resolveIslandStyle(style.id);
      for (const n of SIGNATURE_NAMES) {
        const m = materialStyle(r.models, n);
        expect(m, `${style.id} ${n}`).not.toBeNull();
        expect(sat(m!.color), `${style.id} ${n} saturation`).toBeGreaterThan(n === 'sig-black' ? 0 : 0.5);
        expect(r.overrides[n]).toBeUndefined();
      }
    }
  });

  it('keeps each signature color recognisably the same hue in every palette', () => {
    for (const n of SIGNATURE_NAMES) {
      if (n === 'sig-black') continue;
      const day = hue(materialStyle('day', n)!.color);
      for (const p of PALETTE_ORDER) expect(hueGap(hue(materialStyle(p, n)!.color), day), `${p} ${n}`).toBeLessThan(14);
    }
  });

  it('neon glows at Night (and not at Day); the other signature colors never glow', () => {
    expect(materialStyle('day', 'neon')!.emissive).toBeNull();
    const night = materialStyle('night', 'neon')!.emissive;
    expect(night?.[1]).toBeGreaterThan(1.5);
    for (const n of SIGNATURE_NAMES) if (n !== 'neon') expect(materialStyle('night', n)!.emissive).toBeNull();
  });

  it('Night deepens the signature colors (darker than Day) without losing the hue', () => {
    const lum = (hex: string) => [1, 3, 5].reduce((s, i, k) => s + parseInt(hex.slice(i, i + 2), 16) * [0.2126, 0.7152, 0.0722][k]!, 0);
    for (const n of SIGNATURE_NAMES) if (n !== 'neon') expect(lum(materialStyle('night', n)!.color)).toBeLessThan(lum(materialStyle('day', n)!.color));
  });
});
