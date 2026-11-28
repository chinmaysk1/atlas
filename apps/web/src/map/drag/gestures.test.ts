import { beforeAll, describe, expect, it } from 'vitest';
import { wheelRoute } from './gestures';

// tiny DOM stand-ins: enough for closest(), parentElement, scroll metrics and computed overflow
interface Fake {
  cls: string[];
  parentElement: Fake | null;
  style: { overflowY: string; overflowX: string };
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
  closest(sel: string): Fake | null;
}
function el(cls: string, parent: Fake | null, scroll?: { top: number; height: number; client: number }): Fake {
  const f: Fake = {
    cls: [cls],
    parentElement: parent,
    style: { overflowY: scroll ? 'auto' : 'visible', overflowX: 'visible' },
    scrollTop: scroll?.top ?? 0,
    scrollHeight: scroll?.height ?? 0,
    clientHeight: scroll?.client ?? 0,
    scrollLeft: 0,
    scrollWidth: 0,
    clientWidth: 0,
    closest(sel) {
      const names = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
      for (let n: Fake | null = f; n; n = n.parentElement) if (n.cls.some((c) => names.includes(c))) return n;
      return null;
    },
  };
  return f;
}

beforeAll(() => {
  (globalThis as unknown as { getComputedStyle: (n: Fake) => Fake['style'] }).getComputedStyle = (n) => n.style;
});

const root = el('map', null);
const canvas = el('map-canvas', root);
const wheel = (dy: number, ctrl = false) => ({ ctrlKey: ctrl, metaKey: false, deltaX: 0, deltaY: dy });
const R = (e: ReturnType<typeof wheel>, t: Fake) => wheelRoute(e, t as unknown as Element, root as unknown as Element, canvas as unknown as Element);

describe('wheel routing (the map gets every zoom gesture)', () => {
  it('ctrl+wheel (trackpad pinch) is always the map, even over a scrollable sheet or a panel', () => {
    const list = el('sh-list', el('msheet', root), { top: 40, height: 400, client: 200 });
    expect(R(wheel(-10, true), list)).toBe('map');
    expect(R(wheel(10, true), el('tray', root))).toBe('map');
  });
  it('a plain wheel over a label zooms the map', () => {
    expect(R(wheel(30), el('lbl', el('labels', root)))).toBe('map');
  });
  it('over a sheet: scrolls the list while it can, else zooms the map', () => {
    const top = el('sh-row', el('sh-list', el('msheet', root), { top: 0, height: 400, client: 200 }));
    expect(R(wheel(30), top)).toBe('native'); // can scroll down
    expect(R(wheel(-30), top)).toBe('map'); // already at the top
    const bottom = el('sh-list', el('msheet', root), { top: 200, height: 400, client: 200 });
    expect(R(wheel(30), bottom)).toBe('map');
    expect(R(wheel(-30), bottom)).toBe('native');
    const short = el('sh-list', el('msheet', root), { top: 0, height: 120, client: 120 });
    expect(R(wheel(30), short)).toBe('map');
  });
  it('a panel keeps its plain wheel (never zooms the map)', () => {
    expect(R(wheel(30), el('row', el('tray', root)))).toBe('block');
  });
  it('the canvas handles its own events', () => {
    expect(R(wheel(30, true), canvas)).toBe('canvas');
  });
});
