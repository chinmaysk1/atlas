// The iPhone keyboard, modelled for tests: in the home-screen app the page shrinks to the room above the keyboard
// (page.setViewportSize) and iOS may pan the visible area down over the page (visualViewport.offsetTop).
import type { Page } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

/** Every box must sit fully inside the visible screen: below the status bar and above the keyboard. */
export async function inView(page: Page, sel: string) {
  return page.evaluate((q) => {
    const vv = visualViewport!;
    const top = vv.offsetTop, bottom = vv.offsetTop + vv.height;
    return [...document.querySelectorAll<HTMLElement>(q)].map((el) => {
      const r = el.getBoundingClientRect();
      // a multi-line box may be taller than the room above the keyboard: its top lines must show
      const tall = el.nodeName === 'TEXTAREA';
      const ok = r.height > 0 && r.top >= top && (tall ? r.top + Math.min(60, r.height) <= bottom : r.bottom <= bottom);
      return { sel: q, top: Math.round(r.top), bottom: Math.round(r.bottom), vvTop: Math.round(top), vvBottom: Math.round(bottom), ok };
    });
  }, sel);
}

export async function pan(page: Page, by: number, h: number, sticky = false) {
  // a stand-in for iOS's keyboard pan: visualViewport.offsetTop = by. A real iPhone undoes the pan when the
  // page scrolls back to the top (window.scrollTo(0, 0)); `sticky` models a pan that stays anyway.
  await page.evaluate(({ by, h, sticky }) => {
    const w = window as A;
    const real = w.__realVV ?? (w.__realVV = window.visualViewport!);
    w.__pan = by;
    w.__panH = h;
    const fake = new Proxy(real, {
      get(t, k) {
        if (k === 'offsetTop' || k === 'pageTop') return w.__pan;
        if (k === 'height') return w.__panH - w.__pan;
        const v = Reflect.get(t, k, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fake });
    w.__realScrollTo ??= window.scrollTo.bind(window);
    window.scrollTo = ((x: number, y: number) => {
      if (!sticky && y === 0 && w.__pan > 0) {
        w.__pan = 0;
        real.dispatchEvent(new Event('scroll'));
      }
      w.__realScrollTo(x, y);
    }) as typeof window.scrollTo;
    real.dispatchEvent(new Event('scroll'));
    real.dispatchEvent(new Event('resize'));
  }, { by, h, sticky });
  await page.waitForTimeout(600);
}
