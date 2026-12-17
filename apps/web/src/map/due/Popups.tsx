// The two small boxes an alert row opens: its pop-up menu (anchored to the row, like the iPhone's) and Custom…
// (two wheels: a bottom sheet on the phone, a small box under the row on desktop). Both live in `.map`, above
// everything, and lay themselves out inside the part of the screen the keyboard leaves free (visualViewport).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as RKE, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { haptic } from '../../haptics';
import { Icon } from '../icons';
import { Tap } from '../HapticTap';
import { UNIT_MIN, alertChoices, alertText, customMax, customStart, customUnits, type Unit } from './model';

/** env(safe-area-inset-*) in px. */
function inset(side: 'top' | 'bottom'): number {
  const p = document.createElement('div');
  p.style.cssText = `position:fixed;visibility:hidden;height:env(safe-area-inset-${side},0px)`;
  document.body.append(p);
  const h = p.offsetHeight;
  p.remove();
  return h;
}

/** The part of the screen that can be seen: below the status bar, above the keyboard or the home bar. */
export function room() {
  const vv = window.visualViewport;
  const top = vv?.offsetTop ?? 0, height = vv?.height ?? innerHeight, left = vv?.offsetLeft ?? 0, width = vv?.width ?? innerWidth;
  const under = Math.max(0, innerHeight - top - height);
  const lo = Math.max(top + 8, inset('top') + 4), hi = top + height;
  return { lo, hi, left: left + 8, right: left + width - 8, under, safe: under > 0 ? 0 : inset('bottom') };
}

/** Runs `place` now and whenever the visible part of the screen changes (keyboard, rotation). */
export function usePlaced(place: () => void, deps: unknown[]) {
  useLayoutEffect(() => {
    place();
    const vv = window.visualViewport;
    addEventListener('resize', place);
    vv?.addEventListener('resize', place);
    vv?.addEventListener('scroll', place);
    return () => {
      removeEventListener('resize', place);
      vv?.removeEventListener('resize', place);
      vv?.removeEventListener('scroll', place);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Under its row when it fits, above it when that fits, else as low as the screen allows; right edges line up. */
export function placeAt(el: HTMLElement, anchor: HTMLElement) {
  const v = room(), r = anchor.getBoundingClientRect(), bottom = v.hi - Math.max(8, v.safe);
  el.style.maxHeight = `${Math.round(bottom - v.lo)}px`;
  const w = el.offsetWidth, h = el.offsetHeight;
  const x = Math.max(v.left, Math.min(r.right - w, v.right - w));
  const y = r.bottom + 4 + h <= bottom ? r.bottom + 4 : r.top - 4 - h >= v.lo ? r.top - 4 - h : bottom - h;
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(Math.max(v.lo, y))}px`;
}

/** The layer behind a box: a tap outside closes just that box. Esc too. The keyboard goes away when it opens. */
function Layer({ onClose, veil, back, children }: { onClose: () => void; veil?: boolean; back: HTMLElement; children: ReactNode }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const a = document.activeElement as HTMLElement | null;
    if (a?.matches('textarea, input:not([type="checkbox"])') && !a.closest('.due-pop')) a.blur();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      close.current();
    };
    addEventListener('keydown', key, true);
    return () => {
      removeEventListener('keydown', key, true);
      if (back.isConnected && !document.querySelector('.due-pop')) back.focus({ preventScroll: true });
    };
  }, [back]);
  const host = document.querySelector('.map') ?? document.body;
  return createPortal(
    // a portal's React events still reach the sheet it came from: keep them here
    <div className="due-pop" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <div className={`due-catch${veil ? ' veil' : ''}`} onClick={() => close.current()} />
      {children}
    </div>,
    host,
  );
}

/* ------------------------------------------------------------------ the menu */

export interface AlertMenuProps {
  anchor: HTMLElement;
  /** "Alert" or "Second Alert". */
  label: string;
  value: number | null;
  allDay: boolean;
  allDayTime: string;
  /** This alert's time is already over: it can't be picked. */
  passed: (minutes: number) => boolean;
  onPick: (minutes: number | null) => void;
  onCustom: () => void;
  onClose: () => void;
}

export function AlertMenu({ anchor, label, value, allDay, allDayTime, passed, onPick, onCustom, onClose }: AlertMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  usePlaced(() => ref.current && placeAt(ref.current, anchor), [anchor]);
  useLayoutEffect(() => {
    const on = ref.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    on?.focus({ preventScroll: true });
    on?.scrollIntoView({ block: 'nearest' });
  }, []);
  const keys = (e: RKE) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.key === 'Tab') return onClose();
    if (!step) return;
    e.preventDefault();
    const all = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
  };
  const choices = alertChoices(allDay);
  const item = (minutes: number | null, gap = false) => {
    const on = minutes === value, over = !on && minutes !== null && passed(minutes);
    return (
      <Tap key={String(minutes)} role="menuitemradio" aria-checked={on} className={gap ? 'gap' : ''} disabled={over} onClick={() => onPick(minutes)}>
        <span className="ck">{on && <Icon.check />}</span>
        <span className="t">{alertText(minutes, allDay, allDayTime)}</span>
        {over && <small>Passed</small>}
      </Tap>
    );
  };
  return (
    <Layer onClose={onClose} back={anchor}>
      <div ref={ref} className="due-menu" role="menu" aria-label={label} onKeyDown={keys}>
        {item(null)}
        {choices.map((m, i) => item(m, i === 0))}
        {value !== null && !choices.includes(value) && item(value)}
        <Tap role="menuitem" className="gap" onClick={onCustom}>
          <span className="ck" />
          <span className="t">Custom…</span>
        </Tap>
      </div>
    </Layer>
  );
}

/* ------------------------------------------------------------------ Custom… */

/** One wheel: scroll it, tap a value, or use the arrow keys. The middle row is the value. */
function Wheel<T extends string | number>({ items, value, onChange, label, className }: { items: readonly T[]; value: T; onChange: (v: T) => void; label: string; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  /** The last change came from scrolling: leave the scroll position alone (a spinning wheel must not jump). */
  const spun = useRef(false);
  const rowH = () => ref.current?.querySelector<HTMLElement>('[role="option"]')?.offsetHeight || 34;
  const live = useRef({ items, value, onChange });
  live.current = { items, value, onChange };
  useLayoutEffect(() => {
    if (spun.current) return void (spun.current = false);
    const el = ref.current!, want = items.indexOf(value) * rowH();
    if (Math.abs(el.scrollTop - want) > 1) el.scrollTop = want;
  }, [items, value]);
  const step = useCallback((by: number) => {
    const { items: list, value: v, onChange: set } = live.current;
    const next = list[Math.max(0, Math.min(list.length - 1, list.indexOf(v) + by))]!;
    if (next !== v) set(next);
  }, []);
  // a mouse wheel turns it one value at a time (a notch would otherwise skip several)
  useEffect(() => {
    const el = ref.current!;
    let sum = 0;
    const f = (e: WheelEvent) => {
      e.preventDefault();
      sum += e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      if (Math.abs(sum) < 30) return;
      step(Math.sign(sum));
      sum = 0;
    };
    el.addEventListener('wheel', f, { passive: false });
    return () => el.removeEventListener('wheel', f);
  }, [step]);
  return (
    <div
      ref={ref}
      className={`due-wheel ${className}`}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      onScroll={(e) => {
        const { items: list, value: v, onChange: set } = live.current;
        const next = list[Math.max(0, Math.min(list.length - 1, Math.round(e.currentTarget.scrollTop / rowH())))]!;
        if (next === v) return;
        spun.current = true;
        haptic('select'); // Android; a scroll can't tick on iPhone
        set(next);
      }}
      onKeyDown={(e) => {
        const by = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10, Home: -1000, End: 1000 }[e.key];
        if (!by) return;
        e.preventDefault();
        step(by);
      }}
    >
      {items.map((v) => (
        <div key={v} role="option" aria-selected={v === value} onClick={() => onChange(v)}>
          {v}
        </div>
      ))}
    </div>
  );
}

export interface CustomAlertProps {
  anchor: HTMLElement;
  phone: boolean;
  allDay: boolean;
  value: number | null;
  /** When it would arrive, or that its time has passed (then it can't be saved). */
  preview: (minutes: number) => { text: string; passed: boolean };
  onDone: (minutes: number) => void;
  onClose: () => void;
}

export function CustomAlert({ anchor, phone, allDay, value, preview, onDone, onClose }: CustomAlertProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [{ n, unit }, set] = useState(() => customStart(value, allDay));
  const units = useMemo(() => customUnits(allDay), [allDay]);
  const max = customMax(unit);
  const nums = useMemo(() => Array.from({ length: max }, (_, i) => i + 1), [max]);
  usePlaced(() => {
    const el = ref.current;
    if (!el) return;
    if (!phone) return placeAt(el, anchor);
    const v = room();
    el.style.bottom = `${Math.round(v.under)}px`;
    el.style.paddingBottom = `${v.safe + 8}px`;
    el.style.maxHeight = `${Math.round(v.hi - v.lo)}px`;
  }, [phone, anchor]);
  useFocusFirst(ref);
  const minutes = n * UNIT_MIN[unit];
  const p = preview(minutes);
  return (
    <Layer onClose={onClose} veil={phone} back={anchor}>
      <div
        ref={ref}
        className={phone ? 'due-custom sheet' : 'due-custom'}
        role="dialog"
        aria-modal="true"
        aria-label="Custom alert"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !p.passed && !(e.target as Element).closest('button')) onDone(minutes);
        }}
      >
        <div className="due-custom-h">
          <Tap onClick={onClose}>Cancel</Tap>
          <b>Custom</b>
          <Tap className="done" disabled={p.passed} onClick={() => onDone(minutes)}>
            Done
          </Tap>
        </div>
        <div className="due-wheels">
          <Wheel className="n" label="How many" items={nums} value={n} onChange={(v) => set((c) => ({ ...c, n: v }))} />
          <Wheel className="u" label="Unit" items={units} value={unit} onChange={(u: Unit) => set((c) => ({ n: Math.min(c.n, customMax(u)), unit: u }))} />
        </div>
        <p className={p.passed ? 'due-when bad' : 'due-when'} role="status">
          {p.text}
        </p>
      </div>
    </Layer>
  );
}

function useFocusFirst(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => ref.current?.querySelector<HTMLElement>('[role="listbox"]')?.focus({ preventScroll: true }), [ref]);
}
