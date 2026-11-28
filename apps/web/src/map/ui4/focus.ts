// UI round 4 (#11): after an approve, fly to where the change landed and pulse the new row in its sheet.
// World API (UI4-world): `world.focusItem(placeId, itemId)` flies to the place's district view at the
// current heading. Until it lands here, the place's area is flown to with `flyTo` (heading kept too).
import { useSyncExternalStore } from 'react';
import type { World } from '../../world/World';
import { ensureLoaded, getState } from '../store';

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
  // bring the row into view inside its sheet's list
  let tries = 0;
  const show = () => {
    const el = document.querySelector<HTMLElement>(`.sh-row[data-item="${id}"]`);
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    else if (tries++ < 20) setTimeout(show, 150);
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

type FocusWorld = World & { focusItem?: (placeId: string, itemId: string | null) => void };

export function focusItem(world: World | null, placeId: string, itemId: string | null) {
  if (!world) return;
  void ensureLoaded(placeId, true);
  const w = world as FocusWorld;
  if (typeof w.focusItem === 'function') w.focusItem(placeId, itemId);
  else {
    // stub: the place's area (its district view), heading kept
    const s = getState();
    let target = placeId;
    const p = s.places[placeId];
    if (p?.kind === 'place' && p.parentId) target = p.parentId;
    world.flyTo(target, 1400);
  }
  // pulse once the camera has arrived
  const t0 = performance.now();
  const wait = () => {
    if (world.rig.flying && performance.now() - t0 < 4000) return void requestAnimationFrame(wait);
    pulseItem(itemId ?? placeId);
  };
  requestAnimationFrame(() => requestAnimationFrame(wait));
}
