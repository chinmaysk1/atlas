// UI round 4 (#9): the small overlays every panel can open: a menu at the cursor, a rename field over a
// label or a title, and the one-time "delete with everything in it?" question.
import { useSyncExternalStore, type ReactNode } from 'react';
import { getState, removeNode, underOf } from '../store';
import { haptic } from '../../haptics';

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  run: () => void;
}
interface O {
  menu: { x: number; y: number; title?: string; items: MenuItem[] } | null;
  rename: { id: string; anchor: () => DOMRect | null } | null;
  confirm: { id: string; name: string; places: number; items: number } | null;
}
let o: O = { menu: null, rename: null, confirm: null };
const subs = new Set<() => void>();
const set = (p: Partial<O>) => {
  o = { ...o, ...p };
  subs.forEach((f) => f());
};
export const useOverlay = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => o,
  );

export const openMenu = (x: number, y: number, items: MenuItem[], title?: string) => {
  if (matchMedia('(pointer: coarse)').matches) haptic('select');
  set({ menu: { x, y, items, title } });
};
export const closeMenu = () => o.menu && set({ menu: null });

/** Opens a rename field over whatever `anchor` returns (followed every frame, so it can be a moving label). */
export const startRename = (id: string, anchor: () => DOMRect | null) => set({ menu: null, rename: { id, anchor } });
export const endRename = () => o.rename && set({ rename: null });
export const renameAtLabel = (id: string) => startRename(id, () => document.querySelector<HTMLElement>(`.lbl[data-id="${id}"]:not(.hide)`)?.getBoundingClientRect() ?? document.querySelector<HTMLElement>(`.msheet[data-place="${id}"] .sh-t`)?.getBoundingClientRect() ?? null);
export const renameAtSheet = (id: string) => startRename(id, () => document.querySelector<HTMLElement>(`.msheet[data-place="${id}"] .sh-t`)?.getBoundingClientRect() ?? document.querySelector<HTMLElement>(`.lbl[data-id="${id}"]:not(.hide)`)?.getBoundingClientRect() ?? null);

/** Deletes a node; a place/district/area that holds anything asks once first, saying what goes with it. */
export function askDelete(id: string) {
  set({ menu: null });
  const p = getState().places[id];
  if (!p) return removeNode(id);
  const u = underOf(id);
  if (!u.places && !u.items) return removeNode(id);
  set({ confirm: { id, name: p.name, ...u } });
}
export const closeConfirm = () => o.confirm && set({ confirm: null });
