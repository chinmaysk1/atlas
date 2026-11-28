// UI round 4: keeps a panel mounted while it animates out, so every menu opens AND closes smoothly.
import { useEffect, useState } from 'react';

/** Exit animation length (ms). Matches `--ui4-out` in ui4-panels.css. */
export const OUT_MS = 160;

/**
 * `mounted` stays true for OUT_MS after `open` turns false; `state` is 'open' or 'closing' for the
 * CSS (`data-state`). Reduced motion closes at once.
 */
export function usePresence(open: boolean, ms = OUT_MS): { mounted: boolean; state: 'open' | 'closing' } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = setTimeout(() => setMounted(false), reduce ? 0 : ms);
    return () => clearTimeout(t);
  }, [open, ms]);
  return { mounted: open || mounted, state: open ? 'open' : 'closing' };
}

/** Keeps the last non-null value while a panel animates out (its content must not vanish mid-fade). */
export function useLast<T>(v: T | null): T | null {
  const [last, setLast] = useState(v);
  useEffect(() => {
    if (v != null) setLast(v);
  }, [v]);
  return v ?? last;
}
