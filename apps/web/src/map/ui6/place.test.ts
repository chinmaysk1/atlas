import { describe, expect, it } from 'vitest';
import { dateToIso, dateValue, placeWithNote, type Rect } from './place';

const S = { l: 16, t: 112, r: 1370, b: 834 };
const cover = (r: number[], q: { x: number; y: number; r: number }) => {
  const nx = Math.min(Math.max(q.x, r[0]!), r[2]!), ny = Math.min(Math.max(q.y, r[1]!), r[3]!);
  return Math.hypot(nx - q.x, ny - q.y) < q.r;
};
const sheet = { w: 236, h: 260, r: 60 };

describe('placeWithNote', () => {
  it('keeps the sheet beside its place and puts the note flush on the side away from it (right first)', () => {
    const c = { ax: 500, ay: 400, ...sheet };
    const at = placeWithNote(c, { w: 340, h: 420 }, false, S, [], cover, undefined, []);
    expect(at.side).toBe('right');
    expect(at.join).toBe('r');
    expect(at.sheet.x).toBeGreaterThan(c.ax);
    expect(at.note.x).toBe(at.sheet.x + c.w); // shared edge
    expect(at.note.y).toBe(at.sheet.y);
  });

  it('flips to the left when there is no room on the right; the note stays on the outside', () => {
    const c = { ax: 1150, ay: 400, ...sheet };
    const at = placeWithNote(c, { w: 340, h: 420 }, false, S, [], cover, undefined, []);
    expect(at.side).toBe('left');
    expect(at.join).toBe('l');
    expect(at.note.x + 340).toBe(at.sheet.x);
    expect(at.sheet.x + c.w).toBeLessThan(c.ax);
  });

  it('keeps the side the sheet already had (the sheet stays put)', () => {
    const c = { ax: 700, ay: 400, ...sheet };
    expect(placeWithNote(c, { w: 340, h: 300 }, false, S, [], cover, 'left', []).side).toBe('left');
  });

  it('phone: the note takes the sheet’s spot, clear of the HUD buttons, and never leaves the screen', () => {
    const P = { l: 12, t: 116, r: 378, b: 832 };
    const hud: Rect[] = [[8, 770, 160, 836], [338, 680, 386, 836]];
    const c = { ax: 195, ay: 420, w: 236, h: 240, r: 40 };
    const at = placeWithNote(c, { w: 366, h: 300 }, true, P, [], cover, undefined, hud);
    expect(at.note).toEqual(at.sheet);
    expect(at.box[3]).toBeLessThanOrEqual(770);
    // too tall for any side: clamped on screen, above the buttons
    const tall = placeWithNote(c, { w: 366, h: 540 }, true, P, [], cover, undefined, hud);
    expect(tall.note.y).toBeGreaterThanOrEqual(P.t);
    expect(tall.note.y + 540).toBeLessThanOrEqual(680);
  });
});

describe('due dates', () => {
  it('round-trips a date field through ISO at local noon', () => {
    const iso = dateToIso('2026-12-03')!;
    expect(dateValue(iso)).toBe('2026-12-03');
    expect(dateToIso('')).toBeNull();
    expect(dateValue(null)).toBe('');
  });
});
