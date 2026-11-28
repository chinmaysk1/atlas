// Small messages at the bottom: what just happened (with Undo), and whether changes are waiting to sync.
import { useEffect, useRef, useState } from 'react';
import { dismissToast, useStore, type Toast } from './store';
import { OUT_MS } from './ui4/presence';

/** UI4 #7: toasts that just left stay a moment to fade out. */
function useLeaving(list: Toast[]): (Toast & { leaving?: boolean })[] {
  const prev = useRef<Toast[]>(list);
  const [leaving, setLeaving] = useState<Toast[]>([]);
  useEffect(() => {
    const gone = prev.current.filter((t) => !list.some((x) => x.id === t.id));
    prev.current = list;
    if (!gone.length) return;
    setLeaving((l) => [...l, ...gone]);
    setTimeout(() => setLeaving((l) => l.filter((x) => !gone.includes(x))), OUT_MS);
  }, [list]);
  const out: (Toast & { leaving?: boolean })[] = [...list];
  for (const t of leaving) {
    if (out.some((x) => x.id === t.id)) continue;
    // keep its old place in the stack
    const i = out.findIndex((x) => x.id > t.id);
    out.splice(i < 0 ? out.length : i, 0, { ...t, leaving: true });
  }
  return out;
}

export function Toasts() {
  const s = useStore();
  const list = useLeaving(s.toasts);
  const waiting = s.queued > 0;
  return (
    <div className="toasts" aria-live="polite">
      {(!s.online || waiting) && (
        <div className="glass-strong toast status" role="status" data-testid="sync-status">
          <span className={`dotm${s.online ? ' sync' : ''}`} />
          {s.online ? `Saving ${s.queued} ${s.queued === 1 ? 'change' : 'changes'}…` : waiting ? `Offline · ${s.queued} waiting to sync` : 'Offline'}
        </div>
      )}
      {list.map((t) => (
        <div key={t.id} className={`glass-strong toast${t.tone === 'error' ? ' err' : ''}`} role="status" data-state={t.leaving ? 'closing' : 'open'} aria-hidden={t.leaving || undefined}>
          <span>{t.text}</span>
          {t.action && (
            <button
              className="link"
              onClick={() => {
                t.action!.run();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
