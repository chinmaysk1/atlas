// UI6 #4: one place menu everywhere. The label ⋯ icon, the sheet header ⋯ and the right-click menu all
// list the same actions (add, location, rename, move, connect, delete); MapScreen supplies the ones that need
// the map (move, add at a spot).
import { createElement } from 'react';
import { Icon } from '../icons';
import { getState, locationsOf } from '../store';
import { Icon4 } from '../ui4/icons';
import { askDelete, renameAtLabel, type MenuItem } from '../ui4/overlay';
import { pickerAt } from './Picker';
import { Icon6 } from './icons';
import { locationsAt } from './Locations';

/** (Add note) / Rename / (Move) / (Connect) / Delete for a place, district or area. Every ⋯ menu and right-click menu uses this. */
export function placeMenuItems(id: string, o: { rename: () => void; move?: () => void; add?: () => void; connect?: () => void; el?: Element | null }): MenuItem[] {
  const items: MenuItem[] = [];
  if (o.add) items.push({ label: 'Add note or task', icon: createElement(Icon.plus), run: o.add });
  // LOCATIONS: the folder, file or link where it lives
  const n = locationsOf(getState(), id).length;
  items.push({ label: n ? `Locations (${n})` : 'Add location', icon: createElement(Icon6.folder), run: () => locationsAt(id, o.el ?? null, n === 0) });
  items.push({ label: 'Rename', icon: createElement(Icon4.pencil), run: o.rename });
  if (o.move) items.push({ label: 'Move', icon: createElement(Icon.move), run: o.move });
  if (o.connect) items.push({ label: 'Connect to…', icon: createElement(Icon.link), run: o.connect });
  items.push({ label: 'Delete', icon: createElement(Icon.trash), danger: true, run: () => askDelete(id) });
  return items;
}



interface PlaceActions {
  /** Start moving a place, district or area (the "click where it should go" mode). Null on phone. */
  move: ((id: string) => void) | null;
  /** Add a note or task to it, from a screen point (the quick-add box). */
  add: (id: string, x: number, y: number) => void;
}
let impl: PlaceActions = { move: null, add: () => {} };
export const setPlaceActions = (a: PlaceActions) => {
  impl = a;
};

/** The full menu for a place/district/area opened at a screen point (el: what it was opened from). */
export function placeMenuAt(id: string, x: number, y: number, el: Element | null, rename?: () => void): MenuItem[] {
  return placeMenuItems(id, {
    add: () => impl.add(id, x, y),
    rename: rename ?? (() => renameAtLabel(id)),
    move: impl.move ? () => impl.move?.(id) : undefined,
    connect: () => pickerAt('connect', id, el),
    el,
  });
}

export const placeTitle = (id: string) => getState().places[id]?.name ?? '';
