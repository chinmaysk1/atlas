// Whether this device gets notifications, shared by the line under a task's alerts and Settings, so turning them
// on in one place shows in the other at once.
import { useEffect, useSyncExternalStore } from 'react';
import { disablePush, enablePush, pushState, type PushState } from '../../notifications';

let cur: PushState | null = null;
const subs = new Set<() => void>();
const put = (s: PushState) => {
  if (s !== cur) {
    cur = s;
    subs.forEach((f) => f());
  }
  return s;
};

/** Looks again (the user may have changed it in the phone's own settings). */
export const refreshPush = () =>
  pushState().then(put, () => {
    if (cur === null) put('off');
  });

/** Null until it is known. `on`: only look while it is shown. */
export function usePush(on = true): PushState | null {
  useEffect(() => {
    if (!on) return;
    void refreshPush();
    const back = () => document.visibilityState === 'visible' && void refreshPush();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [on]);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => cur,
  );
}

/** Call it straight from the tap: iOS only asks for permission inside one (enablePush asks before anything else). */
export const turnOnPush = () => enablePush().then(put);
export const turnOffPush = () => disablePush().then(put);
