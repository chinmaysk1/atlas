// PHONE PASS: typing is never lost silently. Every add box keeps its text in a draft that outlives the
// component (a sheet remounts when the map zooms or the data refreshes), and a tap outside an action in
// progress only closes it: the text stays as a draft and comes back when the box opens again. Only an
// explicit Cancel (or Esc) throws it away.
import { useCallback, useEffect, useRef, useState } from 'react';

const drafts = new Map<string, unknown>();

/** State kept under `key` across remounts (until cleared). */
export function useDraft<T>(key: string, init: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => (drafts.has(key) ? (drafts.get(key) as T) : init));
  const keyRef = useRef(key);
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    setV(drafts.has(key) ? (drafts.get(key) as T) : init);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = useCallback(
    (next: T) => {
      if (next === init) drafts.delete(key);
      else drafts.set(key, next);
      setV(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [v, set];
}

/** True when a draft with text is waiting under `key`. */
export const hasDraft = (key: string) => typeof drafts.get(key) === 'string' && !!(drafts.get(key) as string).trim();

const DISMISS = 'atlas:dismiss';

/** A tap outside an action in progress: every open box closes (keeping its draft), menus close, the keyboard goes. */
export function dismissActions() {
  const a = document.activeElement as HTMLElement | null;
  if (a && a !== document.body) a.blur();
  dispatchEvent(new Event(DISMISS));
}

/** Runs `fn` when the user taps outside to dismiss what is in progress. */
export function useDismiss(fn: () => void, on = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!on) return;
    const f = () => ref.current();
    addEventListener(DISMISS, f);
    return () => removeEventListener(DISMISS, f);
  }, [on]);
}

/** Something is in progress (typing, search results, an add box, a menu): a map tap then only dismisses it. */
export function actionInProgress(): boolean {
  const a = document.activeElement as HTMLElement | null;
  if (a && a !== document.body && a.matches('input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select, [contenteditable="true"]')) return true;
  return !!document.querySelector('.search.focus, .sdrop:not([data-state="closing"]), .addcard:not([data-state="closing"]), form.sh-add, .qadd:not([data-state="closing"]), .ui4-menu, .ui6-picker, .ui4-rename, .sh-edit');
}
