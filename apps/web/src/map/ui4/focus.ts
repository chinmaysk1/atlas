// UI round 4 (#11): after an approve, fly to where the change landed and pulse the new row in its sheet.
// World API (UI4-world): `world.focusItem(placeId, itemId)` flies to the place's district view at the
// current heading and emits `focusItem` on arrival; then the row pulses.
import { useSyncExternalStore } from 'react';
import type { World } from '../../world/World';
import { ensureLoaded } from '../store';

let pulse: { id: string; at: number } | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
let clear: ReturnType<typeof setTimeout> | undefined;

/** Pulses a sheet row (an item id) or a sheet (a place id). */
export function pulseItem(id: string) {
  pulse = { id, at: performance.now() };
  emit();
  clearTimeout(clear);
  clear = setTimeout(() => {
    pulse = null;
    emit();
  }, 4000);
  // bring the row into view inside its sheet's list (not scrollIntoView: it can scroll the map container)
  let tries = 0;
  const show = () => {
    const el = document.querySelector<HTMLElement>(`.sh-row[data-item="${id}"]`);
    const list = el?.closest<HTMLElement>('.sh-list');
    if (el && list) {
      const top = el.offsetTop - list.offsetTop;
      if (top < list.scrollTop || top + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTo({ top: Math.max(0, top - 8), behavior: 'smooth' });
    } else if (tries++ < 20) setTimeout(show, 150);
  };
  show();
}

/** The id pulsing right now (rows and sheets read it to add the pulse class). */
export const usePulse = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => pulse?.id ?? null,
  );

export function focusItem(world: World | null, placeId: string, itemId: string | null) {
  if (!world) return;
  void ensureLoaded(placeId, true);
  // pulse once the camera has arrived
  const off = world.on('focusItem', (f) => {
    if (f.placeId !== placeId) return;
    off();
    pulseItem(f.itemId ?? placeId);
  });
  setTimeout(off, 10_000); // a place the approve just created first has to arrive (World.focusItem waits up to 5 s)
  world.focusItem(placeId, itemId);
}
