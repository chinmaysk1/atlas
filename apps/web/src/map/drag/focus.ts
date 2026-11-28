// Show an item on the map from anywhere in the UI (UI4 item 11): e.g. the tray's Approve calls
// `focusOnMap(placeId, newItemId)`. The map flies to the place (current heading kept) and, once there,
// its sheet row pulses (`onItemFocused` lets other UI react too).
type Req = (placeId: string, itemId: string) => void;
const reqs = new Set<Req>();
const focused = new Set<Req>();

/** Fly to a place and highlight one of its items in its sheet. */
export function focusOnMap(placeId: string, itemId: string) {
  reqs.forEach((f) => f(placeId, itemId));
}
/** The map serves focus requests (MapScreen). */
export function onFocusRequest(f: Req): () => void {
  reqs.add(f);
  return () => reqs.delete(f);
}
/** Called when the camera has arrived and the item is highlighted. */
export function onItemFocused(f: Req): () => void {
  focused.add(f);
  return () => focused.delete(f);
}
export function itemFocused(placeId: string, itemId: string) {
  focused.forEach((f) => f(placeId, itemId));
}

/** Pulses an item's sheet row (it may still be loading: retries for a moment). */
export function pulseRow(itemId: string, tries = 12) {
  const el = document.querySelector<HTMLElement>(`.sh-row[data-item="${CSS.escape(itemId)}"]`);
  if (!el || el.closest('.msheet')?.getAttribute('style')?.includes('hidden')) {
    if (tries > 0) setTimeout(() => pulseRow(itemId, tries - 1), 150);
    if (!el) return;
  }
  // bring the row into its sheet's list (never scrollIntoView: it can scroll the map container)
  const list = el.closest<HTMLElement>('.sh-list');
  if (list) {
    const top = el.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = Math.max(0, top - 8);
  }
  el.classList.remove('ui4-pulse');
  void el.offsetWidth; // restart the animation
  el.classList.add('ui4-pulse');
  setTimeout(() => el.classList.remove('ui4-pulse'), 2400);
}
