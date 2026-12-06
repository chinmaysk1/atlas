import { describe, expect, it } from 'vitest';
import { pickSnap, rubber, snapPoints } from './BottomSheet';

describe('bottom sheet rest heights', () => {
  it('peek, half and full on an iPhone 13 (844 px tall, sheet up to 776 px)', () => {
    expect(snapPoints(844, 776, 150)).toEqual({ peek: 150, half: 422, full: 776 });
  });
  it('stay in order and apart on a short screen', () => {
    const s = snapPoints(400, 330, 200);
    expect(s.peek).toBeLessThan(s.half);
    expect(s.half).toBeLessThan(s.full);
  });
});

describe('where a released sheet goes', () => {
  const s = { peek: 150, half: 422, full: 776 };
  it('let go slowly: the nearest rest height', () => {
    expect(pickSnap(300, 0, s, 'half')).toBe('half');
    expect(pickSnap(640, 0, s, 'half')).toBe('full');
    expect(pickSnap(200, 0, s, 'half')).toBe('peek');
  });
  it('a flick carries it further (momentum)', () => {
    expect(pickSnap(450, -2400, s, 'half')).toBe('full'); // flick up
    expect(pickSnap(420, 1800, s, 'half')).toBe('peek'); // flick down
  });
  it('a swipe down from peek closes it; a flick down from higher up stops at peek', () => {
    expect(pickSnap(120, 900, s, 'peek')).toBe('close');
    expect(pickSnap(300, 4000, s, 'full')).toBe('peek');
  });
  it('dragged well below peek closes, whatever it started at', () => {
    expect(pickSnap(90, 0, s, 'half')).toBe('close');
  });
});

describe('rubber band past full', () => {
  it('free up to full, resisting after it', () => {
    expect(rubber(500, 776)).toBe(500);
    expect(rubber(876, 776)).toBeLessThan(876);
    expect(rubber(876, 776)).toBeGreaterThan(776);
    expect(rubber(2000, 776)).toBeLessThan(776 + 60);
  });
});
