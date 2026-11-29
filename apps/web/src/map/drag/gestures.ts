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
  readonly canvas: HTMLCanvasElement;
}

/** Panels whose plain-wheel scrolling belongs to them (they never zoom the map on a plain wheel). */
export const PANEL_SELECTOR = '.tray, .settings, .nsheet, .ui6-picker, .ui4-menu, .sdrop, .search, .qadd, .peek, .sheet, .zoom, .back, .toasts, .move-hint, .nogl';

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
export function wheelRoute(e: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'deltaX' | 'deltaY'>, target: Element | null, root: Element, canvas: Element): 'map' | 'native' | 'block' | 'canvas' {
  if (target === canvas) return 'canvas';
  if (e.ctrlKey) return 'map';
  const dominantY = Math.abs(e.deltaY) >= Math.abs(e.deltaX);
  if (canScroll(target, root, dominantY ? 0 : e.deltaX, dominantY ? e.deltaY : 0)) return 'native';
  if (target?.closest(PANEL_SELECTOR)) return 'block';
  return 'map';
}

/** Installs the root listeners. Returns a cleanup function. */
export function installZoomGestures(root: HTMLElement, getTarget: () => ZoomTarget | null): () => void {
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

  // two-finger touch pinch that starts on the overlay (labels, sheets): forward both fingers to the map
  const touches = new Map<number, PointerEvent>();
  let forwarding = false;
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') return;
    const t = getTarget();
    if (!t || e.target === t.canvas || (e.target as Element).closest?.(PANEL_SELECTOR)) return;
    touches.set(e.pointerId, e);
    if (touches.size === 2 && !forwarding) {
      forwarding = true;
      for (const p of touches.values()) t.forwardPointer('down', p);
    }
    if (forwarding) e.preventDefault();
  };
  const onMove = (e: PointerEvent) => {
    if (!forwarding || !touches.has(e.pointerId)) return;
    touches.set(e.pointerId, e);
    e.preventDefault();
    getTarget()?.forwardPointer('move', e);
  };
  const onUp = (e: PointerEvent) => {
    if (!touches.delete(e.pointerId)) return;
    if (forwarding) getTarget()?.forwardPointer('up', e);
    if (!touches.size) forwarding = false;
  };

  root.addEventListener('wheel', onWheel, { passive: false, capture: true });
  addEventListener('wheel', onWinWheel, { passive: false });
  for (const g of ['gesturestart', 'gesturechange', 'gestureend']) root.addEventListener(g, onGesture, { passive: false });
  root.addEventListener('pointerdown', onDown, { capture: true });
  root.addEventListener('pointermove', onMove, { capture: true, passive: false });
  root.addEventListener('pointerup', onUp, { capture: true });
  root.addEventListener('pointercancel', onUp, { capture: true });
  return () => {
    root.removeEventListener('wheel', onWheel, { capture: true });
    removeEventListener('wheel', onWinWheel);
    for (const g of ['gesturestart', 'gesturechange', 'gestureend']) root.removeEventListener(g, onGesture);
    root.removeEventListener('pointerdown', onDown, { capture: true });
    root.removeEventListener('pointermove', onMove, { capture: true });
    root.removeEventListener('pointerup', onUp, { capture: true });
    root.removeEventListener('pointercancel', onUp, { capture: true });
  };
}
