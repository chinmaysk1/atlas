import { useEffect, useRef, useState } from 'react';
import { activity, suggestions } from '../fixtures';
import { Icon } from './icons';

const avatar = (w: string) => <span className={`av ${w.toLowerCase()}`}>{w === 'You' ? 'Y' : w[0]}</span>;

export function TrayButton() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', f);
    return () => document.removeEventListener('pointerdown', f);
  }, [open]);
  return (
    <div className={`tray${open ? ' open' : ''}`} ref={ref}>
      <button className="glass sq" aria-label="Suggestions and activity" title="Suggestions and activity" onClick={() => setOpen((o) => !o)}>
        <Icon.tray />
        <span className="badge">{suggestions.length}</span>
      </button>
      <div className="glass-strong panel" role="dialog" aria-label="Suggestions and activity" aria-hidden={!open}>
        <div className="seg two">
          <span className="thumb" style={{ transform: `translateX(${tab * 100}%)` }} />
          <button onClick={() => setTab(0)}>Suggestions</button>
          <button onClick={() => setTab(1)}>Activity</button>
        </div>
        <div className="rv-list">
          {tab === 0
            ? suggestions.map((s) => (
                <div className="sg" key={s.title}>
                  {avatar(s.who)}
                  <div className="sx">
                    <div className="st">{s.title}</div>
                    <div className="smeta">
                      {s.who} · {s.when}
                    </div>
                    <div className="sw2">{s.why}</div>
                    <div className="sb">
                      <button className="btn sm pri">Approve</button>
                      <button className="btn sm">Dismiss</button>
                    </div>
                  </div>
                </div>
              ))
            : activity.map((a) => (
                <div className="sg" key={a.text}>
                  {avatar(a.who)}
                  <div className="sx">
                    <div className="at">
                      <b>{a.who}</b> {a.text}
                    </div>
                    <div className="smeta">{a.when}</div>
                  </div>
                </div>
              ))}
        </div>
      </div>
    </div>
  );
}
