import { useLayoutEffect, useRef, useState, type PointerEvent as RPE } from 'react';
import { Icon } from './icons';
import { patchItem, removeItem, type PlaceInfo } from './store';
import { Icon4 } from './ui4/icons';
import { startRename } from './ui4/overlay';

export type Tab = 'notes' | 'tasks' | 'connected';
export type Detent = 'peek' | 'half' | 'full';
const TABS: Tab[] = ['notes', 'tasks', 'connected'];
const LABEL: Record<Tab, string> = { notes: 'Notes', tasks: 'Tasks', connected: 'Connected' };

function detentPx(d: Detent) {
  const h = innerHeight;
  return d === 'peek' ? 148 : d === 'half' ? Math.round(h * 0.46) : Math.round(h - 64);
}

interface Props {
  info: PlaceInfo;
  title: string;
  tab: Tab;
  setTab: (t: Tab) => void;
  noteId: string | null;
  setNoteId: (id: string | null) => void;
  onClose: () => void;
  onOpen: (id: string) => void;
  phone: boolean;
  detent: Detent;
  setDetent: (d: Detent) => void;
  onHeight: (h: number) => void;
}

export function Sheet(p: Props) {
  const { info, tab } = p;
  const [drag, setDrag] = useState<number | null>(null);
  const start = useRef<{ y: number; h: number; t: number } | null>(null);
  const note = p.noteId ? info.notes.find((n) => n.id === p.noteId) : null;
  const height = drag ?? detentPx(p.detent);

  useLayoutEffect(() => {
    if (p.phone) p.onHeight(height);
  });

  const down = (e: RPE) => {
    if (!p.phone) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    start.current = { y: e.clientY, h: height, t: performance.now() };
  };
  const move = (e: RPE) => {
    if (!start.current) return;
    setDrag(Math.max(96, Math.min(innerHeight - 40, start.current.h - (e.clientY - start.current.y))));
  };
  const up = (e: RPE) => {
    if (!start.current) return;
    const s = start.current, v = (s.y - e.clientY) / Math.max(1, performance.now() - s.t); // px/ms up
    const h = drag ?? s.h;
    start.current = null;
    setDrag(null);
    if (Math.abs(e.clientY - s.y) < 4) return; // a tap
    const projected = h + v * 220;
    const ds: Detent[] = ['peek', 'half', 'full'];
    if (projected < 110) return p.onClose();
    let best: Detent = 'half', bd = Infinity;
    for (const d of ds) {
      const dd = Math.abs(detentPx(d) - projected);
      if (dd < bd) {
        bd = dd;
        best = d;
      }
    }
    p.setDetent(best);
  };

  const idx = TABS.indexOf(tab);
  let body;
  if (note) {
    body = (
      <>
        <div className="nbar">
          <button className="link" onClick={() => p.setNoteId(null)}>
            <Icon.back />
            Notes
          </button>
          <span className="when">{note.updated}</span>
          {/* UI4 #9: rename and delete here too */}
          <span className="ui4-nacts">
            <button aria-label="Rename note" title="Rename" onClick={(e) => {
                const h3 = e.currentTarget.closest('.sheet')?.querySelector<HTMLElement>('.note h3');
                startRename(note.id, () => h3?.getBoundingClientRect() ?? null);
              }}
            >
              <Icon4.pencil />
            </button>
            <button
              aria-label="Delete note"
              title="Delete"
              onClick={() => {
                removeItem(note.id);
                p.setNoteId(null);
              }}
            >
              <Icon.trash />
            </button>
          </span>
        </div>
        <article className="note">
          <h3>{note.title}</h3>
          <p>{note.body}</p>
        </article>
      </>
    );
  } else if (tab === 'notes') {
    body = info.notes.length ? (
      <div className="rows">
        {info.notes.map((n) => (
          <button className="row" key={n.id} onClick={() => p.setNoteId(n.id)}>
            <span className="t">{n.title}</span>
            <span className="meta">{n.updated}</span>
            <Icon.chev />
          </button>
        ))}
      </div>
    ) : (
      <p className="why">No notes yet.</p>
    );
  } else if (tab === 'tasks') {
    body = info.tasks.length ? (
      <div className="rows">
        {info.tasks.map((t) => {
          const d = t.done;
          return (
            <button className={`row${d ? ' done' : ''}`} key={t.id} onClick={() => patchItem(t.id, { status: d ? 'open' : 'done' })}>
              <span className="cb">{d && <Icon.check />}</span>
              <span className="t">{t.title}</span>
              {t.due && !d && <span className="meta">{t.due}</span>}
            </button>
          );
        })}
      </div>
    ) : (
      <p className="why">No tasks yet.</p>
    );
  } else {
    body = info.connected.length ? (
      <>
        <div className="rows">
          {info.connected.map((c) => (
            <button className="row" key={c.to} onClick={() => p.onOpen(c.to)}>
              <span className="dot8" />
              <span className="t">{c.label}</span>
              <Icon.chev />
            </button>
          ))}
        </div>
        <p className="why">{info.connected[0]!.why}</p>
      </>
    ) : (
      <p className="why">No connections yet.</p>
    );
  }

  return (
    <section
      className={`sheet glass-strong${drag != null ? ' dragging' : ''}`}
      style={p.phone ? { height } : undefined}
      aria-label={p.title}
    >
      <div className="sh-drag" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="grab" />
        <header className="sh-head">
          <h2>{p.title}</h2>
          <p>{info.subtitle}</p>
          <button className="x" aria-label="Close" onClick={p.onClose} onPointerDown={(e) => e.stopPropagation()}>
            <Icon.x />
          </button>
        </header>
      </div>
      {!note && (
        <div className="seg" role="tablist">
          <span className="thumb" style={{ transform: `translateX(${idx * 100}%)` }} />
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={t === tab} onClick={() => p.setTab(t)}>
              {LABEL[t]}
            </button>
          ))}
        </div>
      )}
      <div className="sh-body">{body}</div>
    </section>
  );
}
