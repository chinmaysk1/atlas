import { describe, expect, it } from 'vitest';
import { hapticsEnabled, isHapticEcho, levelTicker } from './haptics';

describe('haptics', () => {
  it('are on by default (Reduce Motion does not turn them off)', () => {
    expect(hapticsEnabled()).toBe(true);
  });

  it('tick when the zoom crosses a level, never for the starting level or a repeat', () => {
    const tick = levelTicker();
    expect(tick('region')).toBe(false); // the start
    expect(tick('region')).toBe(false);
    expect(tick('district')).toBe(true);
    expect(tick('district')).toBe(false);
    expect(tick('place')).toBe(true);
    expect(tick('district')).toBe(true);
    expect(tick('region')).toBe(true);
  });

  it("know the hidden switch's echo click from the user's own click", () => {
    const ev = (target: unknown) => ({ target }) as unknown as Event;
    const input = { nodeName: 'INPUT', dataset: { hx: '' } };
    const label = { nodeName: 'LABEL', dataset: { haptic: '' } };
    const field = { nodeName: 'INPUT', dataset: {} };
    expect(isHapticEcho(ev(input))).toBe(true);
    expect(isHapticEcho(ev(label))).toBe(false);
    expect(isHapticEcho(ev(field))).toBe(false);
    expect(isHapticEcho(ev(null))).toBe(false);
  });
});
