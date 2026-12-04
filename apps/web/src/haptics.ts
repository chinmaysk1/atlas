// Haptics for the phone (the main way Atlas is used). navigator.vibrate does nothing on iPhone Safari,
// so on iOS 18+ we use the system switch: a hidden <input type="checkbox" switch> inside a <label>;
// clicking the label toggles the switch and iOS plays its haptic tick. Android (and anything else with
// navigator.vibrate) gets a short vibration. Off in Settings ("Haptics"), and off by default when the
// device asks for reduced motion. Every call is logged on window.__atlasHaptics (tests read it).

export type HapticPattern = 'pickup' | 'drop' | 'snap' | 'invalid' | 'success' | 'select';

/** Android: vibration pattern (ms). */
const VIBRATE: Record<HapticPattern, number | number[]> = {
  pickup: 14,
  drop: 20,
  snap: 8,
  invalid: [18, 60, 18],
  success: [10, 50, 16],
  select: 8,
};
/** iOS: ticks (ms after the call) of the system switch haptic. */
const TICKS: Record<HapticPattern, number[]> = {
  pickup: [0],
  drop: [0],
  snap: [0],
  invalid: [0, 110],
  success: [0, 130],
  select: [0],
};

const KEY = 'atlas.haptics';
let el: HTMLLabelElement | null = null;

declare global {
  interface Window {
    __atlasHaptics?: { pattern: HapticPattern; at: number }[];
  }
}

/** Whether haptics are on (Settings), default on unless the device asks for reduced motion. */
export function hapticsEnabled(): boolean {
  let v: string | null = null;
  try {
    v = localStorage.getItem(KEY);
  } catch {
    /* storage blocked: use the default */
  }
  if (v === '1') return true;
  if (v === '0') return false;
  return !matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function setHapticsEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* storage blocked: lasts for this visit only */
  }
  if (on) haptic('select');
}

/** True for the hidden switch's own click (global click handlers ignore it). */
export function isHapticEvent(e: Event): boolean {
  return !!(e.target as Element | null)?.closest?.('[data-haptic]');
}

function iosSwitch(): HTMLLabelElement {
  if (el && el.isConnected) return el;
  el = document.createElement('label');
  el.dataset.haptic = '';
  el.setAttribute('aria-hidden', 'true');
  el.style.cssText = 'position:fixed;left:-100px;top:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.tabIndex = -1;
  el.append(input);
  document.body.append(el);
  return el;
}

const editing = () => {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable);
};

/** Plays a named haptic (no-op where the device has none, or when turned off). */
export function haptic(pattern: HapticPattern) {
  if (typeof window === 'undefined' || !hapticsEnabled()) return;
  (window.__atlasHaptics ??= []).push({ pattern, at: Math.round(performance.now()) });
  if (typeof navigator.vibrate === 'function') {
    try {
      if (navigator.vibrate(VIBRATE[pattern])) return;
    } catch {
      /* fall through to the iOS switch */
    }
  }
  // iOS: clicking a label would move focus out of a text field (and close the keyboard): skip then
  if (editing()) return;
  const sw = iosSwitch();
  for (const ms of TICKS[pattern]) {
    if (ms === 0) sw.click();
    else setTimeout(() => sw.click(), ms);
  }
}
