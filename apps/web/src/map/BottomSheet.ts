// Phone: the note view as an Apple Maps–style bottom sheet. Three rest heights (peek: the title and the
// first line; half; full), dragged by the grabber or the header (and by the content until it is at full),
// released with momentum to the nearest height, swiped down from peek to close. Only the sheet's transform
// moves (60 fps); the bottom HUD (zoom, settings, undo) rides on its top edge and fades out above half.
// At full the content scrolls; pulling down from its top drags the sheet again. Typing goes to full and the
// sheet sits on the keyboard. The map stays live above the sheet: in-map sheets keep clear of it (sheetTop).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export type Snap = 'peek' | 'half' | 'full';
export interface Snaps {
  peek: number;
  half: number;
  full: number;
}

/** Rest heights (visible px) for a sheet `full` px tall at most, on a `viewH` px tall screen. */
export function snapPoints(viewH: number, full: number, peek: number): Snaps {
  const f = Math.max(160, Math.round(full));
  const p = Math.min(Math.max(96, Math.round(peek)), f - 40);
  const h = Math.min(Math.max(Math.round(viewH * 0.5), p + 60), f - 40);
  return { peek: p, half: h, full: f };
}

/** Where a released sheet goes: the rest height nearest its momentum-projected height, or closed. */
export function pickSnap(visible: number, velocity: number, snaps: Snaps, from: Snap): Snap | 'close' {
  // velocity: px/s, positive = the finger going down (the sheet getting shorter)
  const projected = visible - velocity * 0.16;
  if (projected < snaps.peek - 36) return from === 'peek' || visible < snaps.peek - 24 ? 'close' : 'peek';
  let best: Snap = 'peek';
  for (const k of ['half', 'full'] as const) if (Math.abs(snaps[k] - projected) < Math.abs(snaps[best] - projected)) best = k;
  return best;
}

/** Past the full height the sheet resists (a rubber band). */
export function rubber(visible: number, full: number): number {
  if (visible <= full) return visible;
  const over = visible - full;
  return full + over / (1 + over / 60);
}

// ---- where the sheet's top edge is (screen y), for the in-map sheets' layout; Infinity when closed ----
let top = Infinity;
export const sheetTop = () => top;
/** How far the bottom HUD rides up with the sheet (px), or null when it is faded out. */
let hud: number | null = 0;
export const hudLift = () => hud;

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const MS = 340;
const HUD = ['.map.phone .zoom', '.map.phone .settings', '.map.phone .undo-bar'];

interface Opts {
  open: boolean;
  onClose: () => void;
  /** Start height. */
  initial?: Snap;
}

/**
 * Runs the bottom sheet on `ref` (a fixed element as tall as the full height). Returns the rest height it is
 * at (for CSS: content scrolls only at full) and `snapTo`.
 */
export function useBottomSheet(ref: RefObject<HTMLElement | null>, { open, onClose, initial = 'half' }: Opts) {
  const [snap, setSnap] = useState<Snap>(initial);
  const st = useRef({ snaps: { peek: 140, half: 400, full: 700 } as Snaps, y: 0, snap: initial as Snap, kb: 0, editing: false, before: initial as Snap });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // write the sheet's height (and the HUD's ride) for a visible height y
  const write = (y: number, animate: boolean) => {
    const el = ref.current;
    if (!el) return;
    const s = st.current;
    s.y = y;
    const tr = animate ? `transform ${MS}ms ${EASE}` : 'none';
    if (el.style.transition !== tr) el.style.transition = tr;
    el.style.transform = `translate3d(0,${Math.round(s.snaps.full - y)}px,0)`;
    const vv = window.visualViewport;
    const bottom = vv ? vv.offsetTop + vv.height : innerHeight;
    top = bottom - Math.min(y, s.snaps.full);
    // the HUD rides on the sheet's top edge up to half, then fades out
    const lift = Math.min(y, s.snaps.half) - (s.kb ? 0 : safeBottom());
    const hide = y > s.snaps.half + 24 || s.kb > 0;
    hud = hide ? null : Math.max(0, Math.round(lift));
    for (const sel of HUD) {
      const h = document.querySelector<HTMLElement>(sel);
      if (!h) continue;
      h.style.transition = animate ? `translate ${MS}ms ${EASE}, opacity 0.2s` : 'opacity 0.2s';
      h.style.translate = `0 ${-Math.max(0, Math.round(lift))}px`;
      h.style.opacity = hide ? '0' : '';
      h.style.pointerEvents = hide ? 'none' : '';
    }
  };
  const go = (k: Snap | 'close', animate = true) => {
    const s = st.current;
    if (k === 'close') {
      write(0, true);
      setTimeout(() => closeRef.current(), MS * 0.6);
      return;
    }
    s.snap = k;
    setSnap(k);
    write(s.snaps[k], animate);
  };
  const goRef = useRef(go);
  goRef.current = go;

  // measure the rest heights (on open, rotation, keyboard)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const s = st.current;
    const measure = () => {
      const vv = window.visualViewport;
      const viewH = vv ? vv.height : innerHeight;
      s.kb = vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;
      el.style.setProperty('--kb', `${s.kb}px`);
      const scroll = el.querySelector<HTMLElement>('.ns-scroll');
      // a task peeks with its whole Due row, a note with its first line
      const dueRow = scroll?.querySelector<HTMLElement>('.due-row');
      const peek = (scroll ? scroll.offsetTop : 110) + (dueRow ? dueRow.offsetHeight + 8 : 30) + (s.kb ? 0 : safeBottom());
      s.snaps = snapPoints(viewH, el.offsetHeight, peek);
    };
    measure();
    // slide up from the bottom edge
    write(0, false);
    void el.offsetHeight;
    goRef.current(s.snap);
    const onResize = () => {
      measure();
      // typing: full height, on the keyboard; done typing: back where it was
      if (s.kb > 0 && s.snap !== 'full') {
        s.before = s.snap;
        goRef.current('full');
      } else goRef.current(s.snap);
    };
    const vv = window.visualViewport;
    addEventListener('resize', onResize);
    vv?.addEventListener('resize', onResize);
    vv?.addEventListener('scroll', onResize);
    return () => {
      removeEventListener('resize', onResize);
      vv?.removeEventListener('resize', onResize);
      vv?.removeEventListener('scroll', onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // closed: the HUD goes back down, the map gets its room back
  useEffect(() => {
    if (!open) return;
    return () => {
      top = Infinity;
      hud = 0;
      for (const sel of HUD) {
        const h = document.querySelector<HTMLElement>(sel);
        if (!h) continue;
        h.style.transition = `translate ${MS}ms ${EASE}, opacity 0.2s`;
        h.style.translate = '';
        h.style.opacity = '';
        h.style.pointerEvents = '';
      }
    };
  }, [open]);

  // editing (a text field in the sheet has focus) opens it to full; leaving the field goes back
  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const s = st.current;
    const typing = (t: EventTarget | null) => !!t && t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !['checkbox', 'date', 'time'].includes((t as HTMLInputElement).type)));
    const fin = (e: FocusEvent) => {
      if (!typing(e.target) || s.editing) return;
      s.editing = true;
      if (s.snap !== 'full') {
        s.before = s.snap;
        goRef.current('full');
      }
    };
    const fout = (e: FocusEvent) => {
      if (!typing(e.target) || el.contains(e.relatedTarget as Node | null)) return;
      s.editing = false;
      setTimeout(() => {
        if (!s.editing && s.before !== 'full') goRef.current(s.before);
      }, 60);
    };
    el.addEventListener('focusin', fin);
    el.addEventListener('focusout', fout);
    return () => {
      el.removeEventListener('focusin', fin);
      el.removeEventListener('focusout', fout);
    };
  }, [open, ref]);

  // dragging: the grabber and header (pointer events), the content (touch events, so a scroll can hand over)
  useEffect(() => {
    const el = ref.current;
    if (!el || !open) return;
    const s = st.current;
    let drag: { id: number; y0: number; v0: number; from: Snap; live: boolean; samples: { y: number; t: number }[] } | null = null;
    const begin = (id: number, y: number) => {
      drag = { id, y0: y, v0: s.y, from: s.snap, live: false, samples: [{ y, t: performance.now() }] };
    };
    const follow = (y: number): boolean => {
      if (!drag) return false;
      if (!drag.live) {
        if (Math.abs(y - drag.y0) < 6) return false;
        drag.live = true;
        drag.y0 = y;
        el.dataset.dragging = '1';
      }
      const now = performance.now();
      drag.samples.push({ y, t: now });
      while (drag.samples.length > 2 && now - drag.samples[0]!.t > 100) drag.samples.shift();
      write(Math.max(0, rubber(drag.v0 - (y - drag.y0), s.snaps.full)), false);
      return true;
    };
    const finish = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      delete el.dataset.dragging;
      if (!d.live) return;
      const a = d.samples[0]!, b = d.samples[d.samples.length - 1]!;
      const v = b.t > a.t ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0;
      goRef.current(pickSnap(s.y, v, s.snaps, d.from));
      // the click that ends a drag must not tap what is under the finger
      const swallow = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      addEventListener('click', swallow, true);
      setTimeout(() => removeEventListener('click', swallow, true), 0);
    };

    // grabber + header
    const handle = (t: EventTarget | null) => {
      const e = t as HTMLElement | null;
      return !!e?.closest?.('.bs-grab') || (!!e?.closest?.('.ns-head') && !e.closest('button, .hx'));
    };
    const pdown = (e: PointerEvent) => {
      if (!e.isPrimary || e.button > 0 || !handle(e.target)) return;
      begin(e.pointerId, e.clientY);
    };
    const pmove = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (follow(e.clientY)) {
        e.preventDefault();
        if (!el.hasPointerCapture(e.pointerId)) el.setPointerCapture(e.pointerId);
        // a drag that started on the title field is a drag, not a tap into it
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
    };
    const pup = (e: PointerEvent) => {
      if (drag && drag.id === e.pointerId) finish();
    };

    // content: drags the sheet below full; at full it scrolls, and a pull down from its top drags the sheet
    let tc: { id: number; y0: number; decided: boolean; mine: boolean } | null = null;
    const tstart = (e: TouchEvent) => {
      const t = e.changedTouches[0];
      if (!t || e.touches.length > 1 || !(e.target as HTMLElement).closest?.('.ns-scroll')) {
        tc = null;
        return;
      }
      tc = { id: t.identifier, y0: t.clientY, decided: false, mine: false };
    };
    const tmove = (e: TouchEvent) => {
      if (!tc) return;
      const t = [...e.changedTouches].find((x) => x.identifier === tc!.id);
      if (!t) return;
      if (!tc.decided) {
        const dy = t.clientY - tc.y0;
        if (Math.abs(dy) < 6) return;
        tc.decided = true;
        const sc = el.querySelector<HTMLElement>('.ns-scroll');
        tc.mine = s.snap !== 'full' || ((sc?.scrollTop ?? 0) <= 0 && dy > 0);
        if (!tc.mine) return;
        begin(-1, tc.y0);
      }
      if (!tc.mine) return;
      e.preventDefault();
      follow(t.clientY);
    };
    const tend = () => {
      if (tc?.mine) finish();
      tc = null;
    };

    el.addEventListener('pointerdown', pdown);
    el.addEventListener('pointermove', pmove, { passive: false });
    el.addEventListener('pointerup', pup);
    el.addEventListener('pointercancel', pup);
    el.addEventListener('touchstart', tstart, { passive: true });
    el.addEventListener('touchmove', tmove, { passive: false });
    el.addEventListener('touchend', tend);
    el.addEventListener('touchcancel', tend);
    return () => {
      el.removeEventListener('pointerdown', pdown);
      el.removeEventListener('pointermove', pmove);
      el.removeEventListener('pointerup', pup);
      el.removeEventListener('pointercancel', pup);
      el.removeEventListener('touchstart', tstart);
      el.removeEventListener('touchmove', tmove);
      el.removeEventListener('touchend', tend);
      el.removeEventListener('touchcancel', tend);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  return { snap, snapTo: (k: Snap | 'close') => goRef.current(k) };
}

/** env(safe-area-inset-bottom) in px (read once). */
let sab: number | null = null;
function safeBottom(): number {
  if (sab !== null) return sab;
  const p = document.createElement('div');
  p.style.cssText = 'position:fixed;bottom:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none';
  document.body.append(p);
  sab = p.offsetHeight;
  p.remove();
  return sab;
}
