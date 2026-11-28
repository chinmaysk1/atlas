// Always-on in-map sheets (PLAN §1b): from district zoom in, every place shows a small sheet beside it
// with ALL its notes and tasks (newest first, checkboxes, scroll inside, "+ Add"). Sheets keep clear of
// each other and the HUD; a sheet that has no room hides and its name label shows instead. Drag a row
// onto another row, a sheet's name or a place label to link them. Click a row to open it in the card.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPE } from 'react';
import type { Node } from '@atlas/core/api';
import { due } from '../data/time';
import type { World } from '../world/World';
import type { ZoomLevel } from '../world/types';
import { Icon } from './icons';
import { safeRect } from './PlaceCard';
import { connectNodes, createItem, ensureLoaded, getState, itemsOf, patchItem, placeName, removeItem, snippet, toast, useStore } from './store';
import { Icon4 } from './ui4/icons';
import { openMenu, renameAtSheet } from './ui4/overlay';
import { placeMenuItems } from './ui4/Overlays';
import { usePulse } from './ui4/focus';

type Side = 'right' | 'left' | 'below' | 'above';
const SIDES: Side[] = ['right', 'left', 'below', 'above'];

interface SheetsProps {
  world: World | null;
  level: ZoomLevel;
  phone: boolean;
  ready: boolean;
  /** A place whose card is open (its sheet steps aside). */
  skip: string | null;
  onOpen: (placeId: string, itemId: string) => void;
  onMove: (placeId: string) => void;
}

/** Which places get a sheet: every place, plus districts and areas that hold items themselves. */
function sheetIds(places: ReturnType<typeof getState>['places']): string[] {
  return Object.values(places)
    .filter((p) => p.kind === 'place' || p.counts.notes + p.counts.openTasks + p.counts.doneTasks > 0)
    .map((p) => p.id);
}

export function Sheets({ world, level, phone, ready, skip, onOpen, onMove }: SheetsProps) {
  const s = useStore();
  const on = ready && level !== 'region';
  // UI4 #7: the sheet of the place whose card is open stays mounted (hidden), so closing the card doesn't rebuild it
  const ids = useMemo(() => (on ? sheetIds(s.places) : []), [on, s.places]);
  const skipRef = useRef(skip);
  skipRef.current = skip;
  const els = useRef(new Map<string, HTMLElement>());
  const lines = useRef<SVGSVGElement>(null);
  const sides = useRef(new Map<string, Side>());
  const [drag, setDrag] = useState<Drag | null>(null);
  // UI4 #8: Esc cancels a link drag (before the map's own Esc handling)
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setDrag(null);
    };
    addEventListener('keydown', k, true);
    return () => removeEventListener('keydown', k, true);
  }, [dragging]);

  useLayoutEffect(() => {
    if (!world) return;
    if (!ids.length) {
      world.setLabelHidden([]);
      return;
    }
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const S = safeRect(phone);
      const cx = (S.l + S.r) / 2, cy = (S.t + S.b) / 2;
      // read: anchors and sizes
      const cand: { id: string; el: HTMLElement; ax: number; ay: number; r: number; w: number; h: number }[] = [];
      for (const id of ids) {
        const el = els.current.get(id);
        if (!el) continue;
        if (id === skipRef.current) {
          el.style.visibility = 'hidden';
          continue;
        }
        const a = world.anchorOf(id);
        if (a && a.front && a.shown && a.x > S.l - 20 && a.x < S.r + 20 && a.y > S.t - 10 && a.y < S.b + 10) cand.push({ id, el, ax: a.x, ay: a.y, r: Math.min(a.r, 170), w: el.offsetWidth, h: el.offsetHeight });
        else el.style.visibility = 'hidden';
      }
      cand.sort((a, b) => Math.hypot(a.ax - cx, a.ay - cy) - Math.hypot(b.ax - cx, b.ay - cy));
      // place: nearest the middle first; each takes the first side with room
      const rects: [number, number, number, number][] = [];
      const shown: string[] = [];
      const paths: string[] = [];
      // what stands at each place (its models), as screen circles a sheet keeps clear of
      const rings = cand.map((c) => ({ x: c.ax, y: c.ay, r: Math.max(8, c.r * 0.85) }));
      const cover = (r: number[], q: { x: number; y: number; r: number }) => {
        const nx = Math.min(Math.max(q.x, r[0]!), r[2]!), ny = Math.min(Math.max(q.y, r[1]!), r[3]!);
        return Math.hypot(nx - q.x, ny - q.y) < q.r;
      };
      for (const c of cand) {
        const prev = sides.current.get(c.id);
        const order = prev ? [prev, ...SIDES.filter((x) => x !== prev)] : SIDES;
        let hit: { x: number; y: number; side: Side } | null = null;
        // first beside the model, clear of every model; then right next to the dot
        for (const pass of [0, 1]) {
          const off = pass === 0 ? c.r * 0.85 + 14 : 14;
          for (const side of order) {
            let x = side === 'right' ? c.ax + off : side === 'left' ? c.ax - off - c.w : c.ax - c.w / 2;
            let y = side === 'below' ? c.ay + off : side === 'above' ? c.ay - off - c.h : c.ay - 18;
            if (side === 'right' || side === 'left') y = Math.min(Math.max(y, S.t), S.b - c.h);
            else x = Math.min(Math.max(x, S.l), S.r - c.w);
            if (x < S.l || x + c.w > S.r || y < S.t || y + c.h > S.b) continue;
            const r: [number, number, number, number] = [x - 6, y - 6, x + c.w + 6, y + c.h + 6];
            if (rects.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])) continue;
            // never cover a place dot; on the first pass, no model either
            if (rings.some((q) => (pass === 0 ? cover(r, q) : cover(r, { ...q, r: 6 })))) continue;
            hit = { x, y, side };
            break;
          }
          if (hit) break;
        }
        if (!hit) {
          c.el.style.visibility = 'hidden';
          continue;
        }
        sides.current.set(c.id, hit.side);
        rects.push([hit.x - 6, hit.y - 6, hit.x + c.w + 6, hit.y + c.h + 6]);
        shown.push(c.id);
        c.el.style.transform = `translate3d(${Math.round(hit.x)}px,${Math.round(hit.y)}px,0)`;
        c.el.style.visibility = 'visible';
        // leader: from the place dot to the nearest point of the sheet
        const px = Math.min(Math.max(c.ax, hit.x + 10), hit.x + c.w - 10), py = Math.min(Math.max(c.ay, hit.y + 12), hit.y + c.h - 12);
        paths.push(`M${c.ax.toFixed(1)} ${c.ay.toFixed(1)}L${px.toFixed(1)} ${py.toFixed(1)}`, `M${c.ax.toFixed(1)} ${c.ay.toFixed(1)}m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0`);
        if (!getState().loaded[c.id]) void ensureLoaded(c.id);
      }
      world.setLabelHidden(shown, rects);
      const svg = lines.current;
      if (svg) {
        const ps = svg.querySelectorAll('path');
        ps[0]?.setAttribute('d', paths.filter((_, i) => i % 2 === 0).join(''));
        ps[1]?.setAttribute('d', paths.filter((_, i) => i % 2 === 1).join(''));
      }
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      world.setLabelHidden([]);
    };
  }, [world, ids, phone]);

  if (!ids.length) return null;
  return (
    <div className={`sheets${phone ? ' phone' : ''}${drag ? ' linking' : ''}`}>
      <svg ref={lines} className="sh-lines" aria-hidden="true">
        <path className="sh-leader" />
        <path className="sh-dot" />
      </svg>
      {ids.map((id) => (
        <PlaceSheet
          key={id}
          id={id}
          phone={phone}
          bind={(el) => {
            if (el) els.current.set(id, el);
            else els.current.delete(id);
          }}
          onOpen={onOpen}
          onMove={onMove}
          drag={drag}
          setDrag={setDrag}
        />
      ))}
      {drag?.live && <LinkLine drag={drag} />}
    </div>
  );
}

// ---------- one sheet ----------
interface Drag {
  item: string;
  place: string;
  x0: number;
  y0: number;
  x: number;
  y: number;
  /** Past the drag threshold. */
  live: boolean;
  /** What it would link to: an item id or a place id. */
  over: string | null;
}

const ordered = (items: Node[]) => [...items.filter((n) => !(n.kind === 'task' && n.status === 'done')), ...items.filter((n) => n.kind === 'task' && n.status === 'done')];

function PlaceSheet({ id, phone, bind, onOpen, onMove, drag, setDrag }: { id: string; phone: boolean; bind: (el: HTMLElement | null) => void; onOpen: SheetsProps['onOpen']; onMove: SheetsProps['onMove']; drag: Drag | null; setDrag: (d: Drag | null) => void }) {
  const s = useStore();
  const p = s.places[id];
  const items = ordered(itemsOf(s, id));
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<'note' | 'task'>('note');
  // UI4 #9: edit a row's title in place
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const pulse = usePulse(); // UI4 #11: the row an approve just added
  const touch = useRef(false);
  const linkCount = (nid: string) => Object.values(s.links).filter((l) => !l.deletedAt && (l.src === nid || l.dst === nid)).length;
  if (!p) return null;
  const open = items.filter((n) => n.kind === 'task' && n.status !== 'done').length;
  const notes = items.filter((n) => n.kind !== 'task').length;
  const meta = [open ? `${open} ${open === 1 ? 'task' : 'tasks'}` : '', notes ? `${notes} ${notes === 1 ? 'note' : 'notes'}` : ''].filter(Boolean).join(' · ');

  const save = () => {
    const t = draft.trim();
    if (!t) return setAdding(false);
    createItem({ placeId: id, kind, title: t });
    setDraft('');
  };

  // a row: click opens it in the card; a drag (mouse) links it
  const down = (e: RPE, item: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button.cb, input, .sh-acts')) return;
    touch.current = e.pointerType === 'touch';
    if (touch.current) return; // touch scrolls the list (a tap opens the row); links on phone go through the card's Connect…
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ item, place: id, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, live: false, over: null });
  };
  const move = (e: RPE) => {
    if (!drag || drag.place !== id) return;
    const live = drag.live || Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6;
    setDrag({ ...drag, x: e.clientX, y: e.clientY, live, over: live ? dropTarget(e.clientX, e.clientY, drag.item) : null });
  };
  const up = (e: RPE, item: string) => {
    if (!drag || drag.place !== id) return;
    if (!drag.live) {
      if (!(e.target as HTMLElement).closest('button.cb, .sh-acts')) onOpen(id, item);
    } else if (drag.over) {
      const a = getState().nodes[drag.item]?.title ?? '';
      const b = getState().nodes[drag.over]?.title ?? placeName(drag.over);
      toast(connectNodes(drag.item, drag.over) ? `Linked “${a}” and “${b}”` : `“${a}” and “${b}” are already linked`);
    }
    setDrag(null);
  };

  return (
    <section ref={bind} className={`msheet${drag?.over === id ? ' over' : ''}${pulse === id ? ' ui4-pulse' : ''}`} data-place={id} aria-label={p.name} style={{ visibility: 'hidden' }}>
      <header className="sh-head" data-target={id}>
        <span className="sh-t">{p.name}</span>
        <span className="sh-m">{meta}</span>
        {!phone && p.kind === 'place' && (
          <button className="sh-ib" aria-label={`Move ${p.name}`} title="Move" onClick={() => onMove(id)}>
            <Icon.move />
          </button>
        )}
        <button
          className="sh-ib"
          aria-label={`More for ${p.name}`}
          title="Rename, delete"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            openMenu(r.left, r.bottom + 4, placeMenuItems(id, () => renameAtSheet(id), !phone && p.kind === 'place' ? () => onMove(id) : undefined), p.name);
          }}
        >
          <Icon4.more />
        </button>
      </header>
      {p.placeholder && <p className="sh-cap">Model coming on the next agent run</p>}
      <div className="sh-list">
        {items.length === 0 && !adding && <p className="sh-empty">{s.loaded[id] ? 'Nothing here yet.' : 'Loading…'}</p>}
        {items.map((n) => {
          const task = n.kind === 'task', done = n.status === 'done';
          const sub = task ? (done ? '' : due(n.dueAt)) : snippet(n.bodyMd);
          const lc = linkCount(n.id);
          return (
            <div
              key={n.id}
              className={`sh-row${task ? ' task' : ''}${done ? ' done' : ''}${drag?.over === n.id ? ' over' : ''}${drag?.item === n.id && drag.live ? ' from' : ''}${pulse === n.id ? ' ui4-pulse' : ''}`}
              data-item={n.id}
              onPointerDown={(e) => down(e, n.id)}
              onPointerMove={move}
              onPointerUp={(e) => up(e, n.id)}
              onPointerCancel={() => setDrag(null)}
              onClick={(e) => touch.current && !(e.target as HTMLElement).closest('button.cb, .sh-acts') && onOpen(id, n.id)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter') onOpen(id, n.id);
                else if (e.key === 'F2') {
                  setEditing(n.id);
                  setEditText(n.title);
                } else if (e.key === 'Delete') removeItem(n.id);
              }}
              tabIndex={0}
              role="button"
              title={n.title}
            >
              {task ? (
                <button className="cb" aria-label={done ? `Mark “${n.title}” open` : `Mark “${n.title}” done`} onClick={() => patchItem(n.id, { status: done ? 'open' : 'done' })}>
                  {done && <Icon.check />}
                </button>
              ) : (
                <span className="sh-ic">
                  <Icon.note />
                </span>
              )}
              {editing === n.id ? (
                <RowEdit
                  value={editText}
                  onChange={setEditText}
                  label={task ? 'Task' : 'Note'}
                  onDone={(save) => {
                    if (save && editText.trim() && editText.trim() !== n.title) patchItem(n.id, { title: editText.trim() });
                    setEditing(null);
                  }}
                />
              ) : (
                <span className="sh-tx">
                  <span className="sh-tt">{n.title}</span>
                  {sub && <span className="sh-sub">{sub}</span>}
                </span>
              )}
              {!phone && editing !== n.id && (
                <span className="sh-acts">
                  <button
                    aria-label={`Edit “${n.title}”`}
                    title="Edit"
                    onClick={() => {
                      setEditing(n.id);
                      setEditText(n.title);
                    }}
                  >
                    <Icon4.pencil />
                  </button>
                  <button aria-label={`Delete “${n.title}”`} title="Delete" onClick={() => removeItem(n.id)}>
                    <Icon.trash />
                  </button>
                </span>
              )}
              {lc > 0 && (
                <span className="sh-lk" title={`${lc} ${lc === 1 ? 'link' : 'links'}`}>
                  <Icon.link />
                  {lc > 1 ? lc : ''}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {adding ? (
        <form
          className="sh-add on"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setAdding(false);
                setDraft('');
              }
            }}
            onBlur={() => !draft.trim() && setAdding(false)}
            placeholder={kind === 'note' ? 'New note' : 'New task'}
            aria-label={`Add to ${p.name}`}
            enterKeyHint="done"
          />
          <div className="seg mini two" role="tablist" aria-label="Kind">
            <span className="thumb" style={{ transform: `translateX(${kind === 'note' ? 0 : 100}%)` }} />
            <button type="button" role="tab" aria-selected={kind === 'note'} onMouseDown={(e) => e.preventDefault()} onClick={() => setKind('note')}>
              Note
            </button>
            <button type="button" role="tab" aria-selected={kind === 'task'} onMouseDown={(e) => e.preventDefault()} onClick={() => setKind('task')}>
              Task
            </button>
          </div>
        </form>
      ) : (
        <button className="sh-add" onClick={() => setAdding(true)}>
          <Icon.plus />
          Add
        </button>
      )}
    </section>
  );
}

/** UI4 #9: a row's title, edited in place. Enter or a click away saves, Esc or ✕ cancels. */
function RowEdit({ value, onChange, label, onDone }: { value: string; onChange: (v: string) => void; label: string; onDone: (save: boolean) => void }) {
  const finished = useRef(false);
  const done = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    onDone(save);
  };
  return (
    <span className="sh-edit" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <input
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') done(true);
          else if (e.key === 'Escape') done(false);
        }}
        onBlur={() => done(true)}
        aria-label={`Edit ${label.toLowerCase()}`}
        maxLength={300}
      />
      <button className="sh-edit-x" aria-label="Cancel edit" title="Cancel (Esc)" onMouseDown={(e) => e.preventDefault()} onClick={() => done(false)}>
        <Icon.x />
      </button>
    </span>
  );
}

/** What a dragged row is over: another row (item link), a sheet's name or a place label (link to the place). */
function dropTarget(x: number, y: number, from: string): string | null {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const row = el.closest<HTMLElement>('[data-item]');
  if (row?.dataset.item && row.dataset.item !== from) return row.dataset.item;
  const head = el.closest<HTMLElement>('.msheet');
  if (head?.dataset.place && !row) return head.dataset.place;
  const lbl = el.closest<HTMLElement>('.lbl[data-id]');
  if (lbl?.dataset.id && getState().places[lbl.dataset.id]) return lbl.dataset.id;
  return null;
}

/** The line from the dragged row to the pointer. */
function LinkLine({ drag }: { drag: Drag }) {
  const [from, setFrom] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const el = document.querySelector<HTMLElement>(`.sh-row[data-item="${drag.item}"]`);
    if (el) {
      const r = el.getBoundingClientRect();
      setFrom({ x: r.left + 10, y: r.top + r.height / 2 });
    }
  }, [drag.item]);
  if (!from) return null;
  let ex = drag.x, ey = drag.y;
  if (drag.over) {
    const t = document.querySelector<HTMLElement>(`.sh-row[data-item="${drag.over}"]`) ?? document.querySelector<HTMLElement>(`.msheet[data-place="${drag.over}"] .sh-head`) ?? document.querySelector<HTMLElement>(`.lbl[data-id="${drag.over}"]`);
    if (t) {
      const r = t.getBoundingClientRect();
      ex = r.left + 10;
      ey = r.top + r.height / 2;
    }
  }
  const mx = (from.x + ex) / 2, my = Math.min(from.y, ey) - Math.max(30, Math.abs(ex - from.x) * 0.2);
  const d = `M${from.x} ${from.y} Q${mx} ${my} ${ex} ${ey}`;
  return (
    <div className="ct-layer">
      <svg>
        <path className="ct-glow" d={d} />
        <path className={`ct-line${drag.over ? ' on' : ''}`} d={d} />
        <circle className="ct-end" cx={ex} cy={ey} r={drag.over ? 6 : 4.5} />
      </svg>
      <div className="ct-hint glass-strong">
        {drag.over ? 'Release to link' : 'Drop on a note, task or place'}
        {/* UI4 #8: dropping on the ✕ (or anywhere empty, or Esc) cancels */}
        <span className="ui4-x ui4-x-drop" role="img" aria-label="Drop here to cancel" title="Drop here to cancel (Esc)">
          <Icon.x />
        </span>
      </div>
    </div>
  );
}
