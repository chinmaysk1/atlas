// TEMP: records what each tap does on the user's iPhone (pointer/touch/click/change, the element path, whether
// the hidden haptic switch toggled, whether anything cancelled the event) and posts it to the server log.
// Remove after the iPhone haptics / bottom sheet bugs are found.
import { postTaps } from './api';

type Rec = Record<string, unknown>;
const buf: Rec[] = [];
const t0 = performance.now();

function desc(el: EventTarget | null): string {
  const out: string[] = [];
  let e = el as Element | null;
  for (let i = 0; e && i < 5; i++, e = e.parentElement) {
    const cls = typeof e.className === 'string' ? e.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.') : '';
    const lab = e.getAttribute?.('aria-label');
    out.push(`${e.nodeName.toLowerCase()}${cls ? '.' + cls : ''}${lab ? `[${lab.slice(0, 20)}]` : ''}`);
  }
  return out.join(' < ');
}

if (typeof window !== 'undefined' && (matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window)) {
  const rec = (e: Event) => {
    const r: Rec = { t: Math.round(performance.now() - t0), type: e.type, target: desc(e.target) };
    if (e.type === 'change' || e.type === 'click') {
      const i = e.target as HTMLInputElement;
      if (i.nodeName === 'INPUT') r.switch = { checked: i.checked, hx: i.dataset.hx !== undefined };
    }
    if (e.type === 'touchend' || e.type === 'click' || e.type === 'pointerup') {
      // after every handler ran: was it cancelled?
      setTimeout(() => {
        r.prevented = e.defaultPrevented;
      }, 0);
    }
    buf.push(r);
  };
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'touchcancel', 'click', 'change'])
    window.addEventListener(type, rec, { capture: true, passive: true });
  // the note view / bottom sheet as it appears
  const snap = () => {
    const ns = document.querySelector('.nsheet') as HTMLElement | null;
    if (!ns) return null;
    const r = ns.getBoundingClientRect();
    return { cls: ns.className, snap: ns.dataset.snap ?? null, vis: getComputedStyle(ns).visibility, top: Math.round(r.top), h: Math.round(r.height), iw: innerWidth, ih: innerHeight };
  };
  // the keyboard: page height, visible area, pan (logged when it changes, and again a frame after our reset)
  const vvState = () => {
    const v = window.visualViewport;
    const a = document.activeElement as HTMLElement | null;
    const r = a && a !== document.body ? a.getBoundingClientRect() : null;
    return { ih: innerHeight, vvH: v ? Math.round(v.height) : null, vvTop: v ? Math.round(v.offsetTop) : null, sy: Math.round(scrollY), focus: a && a !== document.body ? desc(a).slice(0, 80) : null, fTop: r ? Math.round(r.top) : null, fBot: r ? Math.round(r.bottom) : null };
  };
  let lastVv = '';
  const logVv = () => {
    const s = JSON.stringify(vvState());
    if (s === lastVv) return;
    lastVv = s;
    buf.push({ t: Math.round(performance.now() - t0), type: 'viewport', state: s });
  };
  window.visualViewport?.addEventListener('resize', () => { logVv(); setTimeout(logVv, 120); });
  window.visualViewport?.addEventListener('scroll', () => { logVv(); setTimeout(logVv, 120); });
  window.addEventListener('focusin', () => setTimeout(logVv, 400));
  let lastNs = '';
  setInterval(() => {
    const s = JSON.stringify(snap());
    if (s !== lastNs) {
      lastNs = s;
      buf.push({ t: Math.round(performance.now() - t0), type: 'nsheet', state: s });
    }
    if (!buf.length) return;
    const batch = buf.splice(0, buf.length);
    void postTaps([{ ua: navigator.userAgent, w: innerWidth, h: innerHeight }, ...batch]).catch(() => {});
  }, 3000);
}
