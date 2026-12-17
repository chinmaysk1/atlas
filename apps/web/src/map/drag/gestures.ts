// The map gets every zoom gesture anywhere in the app (UI4 item 4), never the browser's page zoom:
// - ctrl+wheel (trackpad pinch in Firefox/Chrome) is ALWAYS the map, wherever the cursor is.
// - A plain wheel over a label, a pin, a chip or an in-map sheet zooms the map, unless the element under
//   the cursor (or one of its parents) can still scroll that way, in which case that list scrolls.
// - Over a panel (tray, settings, card, search results...) a plain wheel only ever scrolls the panel.
// - Safari's gesture events and two-finger touch pinches that start on the overlay go to the map too.
// One non-passive listener set at the app root; the canvas keeps its own listeners.

/** What the gestures drive (the World engine). */
export interface ZoomTarget {
  wheel(e: WheelEvent): void;
  forwardPointer(phase: 'down' | 'move' | 'up', e: PointerEvent): void;
  /** No finger is on the screen any more: forget every touch pointer (a lost pointerup must not linger). */
  endTouches?(): void;
  /** A place is being dragged (its finger's moves belong to the drag, not the camera). */
  readonly draggingPlace?: string | null;
  readonly canvas: HTMLCanvasElement;
}

/** Panels whose plain-wheel scrolling belongs to them (they never zoom the map on a plain wheel). */
export const PANEL_SELECTOR =
  '.tray, .settings, .nsheet, .due-pop, .ui6-picker, .ui4-menu, .sdrop, .search, .qadd, .peek, .sheet, .zoom, .back, .toasts, .move-hint, .nogl';

/** True if `el` (or a parent up to `root`) can still scroll in the wheel's direction. */
export function canScroll(el: Element | null, root: Element, dx: number, dy: number): boolean {
  for (let n = el; n && n !== root; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (dy !== 0 && /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 1) {
      if (dy < 0 ? n.scrollTop > 0 : n.scrollTop + n.clientHeight < n.scrollHeight - 1) return true;
    }
    if (dx !== 0 && /(auto|scroll)/.test(s.overflowX) && n.scrollWidth > n.clientWidth + 1) {
      if (dx < 0 ? n.scrollLeft > 0 : n.scrollLeft + n.clientWidth < n.scrollWidth - 1) return true;
    }
  }
  return false;
}

/** What a wheel event should do: 'map' (preventDefault + zoom the map), 'native' (let it scroll) or 'block' (preventDefault only). */
export function wheelRoute(
  e: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'deltaX' | 'deltaY'>,
  target: Element | null,
  root: Element,
  canvas: Element,
): 'map' | 'native' | 'block' | 'canvas' {
  if (target === canvas) return 'canvas';
  if (e.ctrlKey) return 'map';
  const dominantY = Math.abs(e.deltaY) >= Math.abs(e.deltaX);
  if (canScroll(target, root, dominantY ? 0 : e.deltaX, dominantY ? e.deltaY : 0)) return 'native';
  if (target?.closest(PANEL_SELECTOR)) return 'block';
  return 'map';
}

/** On the phone, a finger that lands on an in-map sheet (not a control, not a scrollable list) pans the map. */
export function sheetPans(el: Element | null): boolean {
  if (!el || !matchMedia('(max-width: 699px), (pointer: coarse)').matches) return false;
  const sheet = el.closest('.msheet');
  if (!sheet || el.closest('button, input, textarea, select, a, label, [contenteditable="true"], form, .sh-edit')) return false;
  const list = el.closest('.sh-list');
  return !(list && list.scrollHeight > list.clientHeight + 1);
}

let claimHook: ((pointerId: number) => void) | null = null;
/**
 * The UI takes a finger the map was following (PHONE: a held sheet row lifts): the camera lets go of it at
 * once and gets none of its later moves.
 */
export function claimTouch(pointerId: number) {
  claimHook?.(pointerId);
}

/** Installs the root listeners. Returns a cleanup function. */
export function installZoomGestures(
  root: HTMLElement,
  getTarget: () => ZoomTarget | null,
): () => void {
  const onWheel = (e: WheelEvent) => {
    const t = getTarget();
    if (!t) {
      if (e.ctrlKey) e.preventDefault();
      return;
    }
    const route = wheelRoute(e, e.target as Element | null, root, t.canvas);
    if (route === 'canvas' || route === 'native') return;
    e.preventDefault();
    if (route === 'map') t.wheel(e);
  };
  // Firefox can still page-zoom from a ctrl+wheel that lands outside the app root (e.g. the scrollbar
  // gutter or before the map mounts): stop it at the window too.
  const onWinWheel = (e: WheelEvent) => {
    if (e.ctrlKey && !root.contains(e.target as Node)) e.preventDefault();
  };
  const onGesture = (e: Event) => e.preventDefault();

  // Two-finger touch pinch: every finger on the screen counts, wherever it landed. Fingers on the canvas reach
  // the camera by themselves; fingers on the overlay (labels, sheets, panels) are forwarded once a second
  // finger is down, so a pinch with one finger on the map and one on a label still zooms the map.
  const touches = new Map<number, { e: PointerEvent; onCanvas: boolean; forwarded: boolean }>();
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    const t = getTarget();
    if (!t) return;
    touches.set(e.pointerId, { e, onCanvas: e.target === t.canvas, forwarded: false });
    // PHONE PASS: one finger dragged on an in-map sheet pans the map (like iOS Maps), unless it is on a
    // control or in a list that can scroll; a tap still taps, a long press on the name still lifts the place
    if (touches.size === 1 && sheetPans(e.target as Element | null)) {
      touches.get(e.pointerId)!.forwarded = true;
      t.forwardPointer('down', e);
      return;
    }
    if (touches.size < 2) return;
    for (const f of touches.values()) {
      if (f.onCanvas || f.forwarded) continue;
      f.forwarded = true;
      t.forwardPointer('down', f.e);
    }
    if (touches.get(e.pointerId)?.forwarded) e.preventDefault();
  };
  claimHook = (id) => {
    const f = touches.get(id);
    if (!f?.forwarded) return;
    f.forwarded = false;
    getTarget()?.forwardPointer('up', f.e);
  };
  const onMove = (e: PointerEvent) => {
    const f = touches.get(e.pointerId);
    if (!f) return;
    f.e = e;
    if (!f.forwarded) return;
    if (getTarget()?.draggingPlace) return; // the held place follows this finger now
    e.preventDefault();
    e.stopPropagation(); // a forwarded finger is the map's now (no sheet drag, no label hover)
    getTarget()?.forwardPointer('move', e);
  };
  const onUp = (e: PointerEvent) => {
    const f = touches.get(e.pointerId);
    if (!f) return;
    touches.delete(e.pointerId);
    if (f.forwarded) getTarget()?.forwardPointer('up', e);
  };
  // iOS drops the pointerup of a finger whose element was removed or re-rendered under it (tapping a label
  // re-renders it), which left a ghost finger: every later one-finger pan became a pinch. Touch events
  // always carry the true number of fingers on the screen, so trust them and drop the oldest ghosts.
  const reconcile = (e: TouchEvent) => {
    const live = e.touches.length;
    const t = getTarget();
    if (!live) t?.endTouches?.();
    if (touches.size <= live) return;
    for (const [id, f] of touches) {
      if (touches.size <= live) break;
      touches.delete(id);
      if (f.forwarded) t?.forwardPointer('up', f.e);
    }
  };
  // iOS: never let a pinch (or a double tap) zoom the page itself, wherever it starts
  const onDocGesture = (e: Event) => e.preventDefault();
  const onDocTouchMove = (e: TouchEvent) => {
    if (e.touches.length > 1) e.preventDefault();
  };
  document.addEventListener('gesturestart', onDocGesture, { passive: false });
  document.addEventListener('gesturechange', onDocGesture, { passive: false });
  document.addEventListener('touchmove', onDocTouchMove, { passive: false });
  for (const ev of ['touchstart', 'touchend', 'touchcancel'] as const)
    addEventListener(ev, reconcile, { capture: true, passive: true });

  root.addEventListener('wheel', onWheel, { passive: false, capture: true });
  addEventListener('wheel', onWinWheel, { passive: false });
  for (const g of ['gesturestart', 'gesturechange', 'gestureend'])
    root.addEventListener(g, onGesture, { passive: false });
  root.addEventListener('pointerdown', onDown, { capture: true });
  root.addEventListener('pointermove', onMove, { capture: true, passive: false });
  addEventListener('pointerup', onUp, { capture: true });
  addEventListener('pointercancel', onUp, { capture: true });
  return () => {
    claimHook = null;
    root.removeEventListener('wheel', onWheel, { capture: true });
    removeEventListener('wheel', onWinWheel);
    for (const g of ['gesturestart', 'gesturechange', 'gestureend'])
      root.removeEventListener(g, onGesture);
    root.removeEventListener('pointerdown', onDown, { capture: true });
    root.removeEventListener('pointermove', onMove, { capture: true });
    removeEventListener('pointerup', onUp, { capture: true });
    removeEventListener('pointercancel', onUp, { capture: true });
    document.removeEventListener('gesturestart', onDocGesture);
    document.removeEventListener('gesturechange', onDocGesture);
    document.removeEventListener('touchmove', onDocTouchMove);
    for (const ev of ['touchstart', 'touchend', 'touchcancel'] as const)
      removeEventListener(ev, reconcile, { capture: true });
  };
}
