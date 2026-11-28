// Small messages at the bottom: what just happened (with Undo), and whether changes are waiting to sync.
import { dismissToast, useStore } from './store';

export function Toasts() {
  const s = useStore();
  const waiting = s.queued > 0;
  return (
    <div className="toasts" aria-live="polite">
      {(!s.online || waiting) && (
        <div className="glass-strong toast status" role="status" data-testid="sync-status">
          <span className={`dotm${s.online ? ' sync' : ''}`} />
          {s.online ? `Saving ${s.queued} ${s.queued === 1 ? 'change' : 'changes'}…` : waiting ? `Offline · ${s.queued} waiting to sync` : 'Offline'}
        </div>
      )}
      {s.toasts.map((t) => (
        <div key={t.id} className={`glass-strong toast${t.tone === 'error' ? ' err' : ''}`} role="status">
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
