// Haptics for the phone (the main way Atlas is used).
//
// iPhone: Safari has no vibration API. The only haptic a web page gets is the system switch's tick, and iOS
// plays it ONLY when the user's own tap toggles an <input type="checkbox" switch> (directly or through its
// <label>). A switch clicked from code (input.click(), label.click(), in a tap handler or not) stays silent:
// tested on the user's iPhone. So every tappable control that should tick carries a hidden switch inside a
// <label> that covers its tap target (map/HapticTap.tsx: <Tap> and <Hx>); the finger's tap toggles it.
// Code-driven moments (a press-and-hold pickup, a drop after a drag, a pinch crossing a zoom level) cannot
// tick on iPhone: a platform limit, left silent on purpose.
//
// Android (and anything else with navigator.vibrate): haptic() vibrates. On by default (Reduce Motion
// doesn't turn it off: haptics are not motion); Settings → Haptics turns it off, which also removes every
// hidden switch. Every haptic() call is logged on window.__atlasHaptics (tests read it).
import { useSyncExternalStore } from 'react';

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

const KEY = 'atlas.haptics';

declare global {
  interface Window {
    __atlasHaptics?: { pattern: HapticPattern; at: number }[];
    /** How many hidden switches a tap has toggled (tests read it). */
    __atlasHx?: number;
  }
}

const subs = new Set<() => void>();
let cached: boolean | null = null;

/** Whether haptics are on (Settings). Default on. */
export function hapticsEnabled(): boolean {
  if (cached !== null) return cached;
  let v: string | null = null;
  try {
    v = localStorage.getItem(KEY);
  } catch {
    /* storage blocked: use the default */
  }
  return (cached = v !== '0');
}

/** Calls `f` whenever Haptics is turned on or off in Settings (for non-React DOM, like the map labels). */
export function onHapticsChange(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}

export function setHapticsEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* storage blocked: lasts for this visit only */
  }
  cached = on;
  subs.forEach((f) => f());
  if (on) haptic('select');
}

/** React: whether haptics are on (re-renders when Settings changes it). */
export function useHapticsOn(): boolean {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    hapticsEnabled,
    () => true,
  );
}

/** Plays a named haptic where the device lets code do it (Android). No-op on iPhone and when turned off. */
export function haptic(pattern: HapticPattern) {
  if (typeof window === 'undefined' || !hapticsEnabled()) return;
  (window.__atlasHaptics ??= []).push({ pattern, at: Math.round(performance.now()) });
  if (typeof navigator.vibrate !== 'function') return; // iPhone: only a real tap on a switch can tick
  try {
    navigator.vibrate(VIBRATE[pattern]);
  } catch {
    /* not allowed right now (no user activation yet) */
  }
}

/**
 * The echo of a tap on a hidden switch: tapping a <label> makes the browser send a second click (and
 * input/change) to the switch inside it. Only the first click is the user's action.
 */
export function isHapticEcho(e: Event): boolean {
  const t = e.target as Element | null;
  return !!t && t.nodeName === 'INPUT' && (t as HTMLElement).dataset?.hx !== undefined;
}

// The echo never reaches the app: stopped at the very start of its trip (window, capture phase), so every
// button's onClick, outside-click check and document listener sees one click per tap. Stopping propagation
// does not stop the switch toggling (that is its default action), so the haptic still plays.
if (typeof window !== 'undefined') {
  const stop = (e: Event) => {
    if (!isHapticEcho(e)) return;
    e.stopImmediatePropagation();
    if (e.type === 'click') window.__atlasHx = (window.__atlasHx ?? 0) + 1;
  };
  for (const type of ['click', 'input', 'change']) window.addEventListener(type, stop, true);
}

/**
 * A tick each time the zoom crosses a level (island, district, place, and back). Returns a listener for the
 * world's zoomLevel event; the first level it hears is the start, not a crossing. On iPhone a pinch can't
 * tick (it isn't a tap); the +/- buttons tick through their own hidden switches.
 */
export function levelTicker(): (level: string) => boolean {
  let prev: string | null = null;
  return (level) => {
    const crossed = prev !== null && level !== prev;
    prev = level;
    if (crossed) haptic('select');
    return crossed;
  };
}
