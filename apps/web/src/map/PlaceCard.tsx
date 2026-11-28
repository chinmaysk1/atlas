// Place view B: no side sheet. Hover a scene pin for a one-line preview; click it to open a glass card
// anchored to the pin, where you read, add and edit notes and tasks and connect them to other places.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKE, type PointerEvent as RPE } from 'react';
import { breadcrumb, entityName, world as worldData } from '../fixtures';
import type { World } from '../world/World';
import { Icon } from './icons';
import { Md } from './md';
import { addItem, bindPin, editNote, editTask, findItem, getState, linkItems, linkPlaces, pinOf, snippet, useStore } from './store';

export interface CardTarget {
  placeId: string;
  /** Item to expand (a note or task id), if any. */
  itemId: string | null;
}

/** Screen box cards must stay inside: clear of search, back chip, tray, zoom and settings. */
export function safeRect(phone: boolean) {
  const w = innerWidth, h = innerHeight;
  return phone ? { l: 12, t: 116, r: w - 12, b: h - 12 } : { l: 16, t: 112, r: w - 70, b: h - 66 };
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const pinEl = (pinId: string | null) => (pinId ? document.querySelector<HTMLElement>(`.pin[data-pin="${pinId}"]`) : null);
const pinShown = (el: HTMLElement | null) => !!el && !el.classList.contains('off');
const dotXY = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top };
};

// ---------- hover preview ----------
export function PinPreview({ enabled }: { enabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pin, setPin] = useState<string | null>(null);
  const s = useStore();
  useEffect(() => {
    if (!enabled) return setPin(null);
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = (e.target as HTMLElement).closest?.('.pin') as HTMLElement | null;
      setPin(el && !el.classList.contains('open') ? (el.dataset.pin ?? null) : null);
    };
    document.addEventListener('pointerover', over);
    return () => document.removeEventListener('pointerover', over);
  }, [enabled]);
  useEffect(() => {
    if (!pin) return;
    let raf = 0;
    const tick = () => {
      const el = pinEl(pin), me = ref.current;
      if (el && me) {
        if (!pinShown(el) || el.classList.contains('open')) me.style.opacity = '0';
        else {
          const { x, y } = dotXY(el);
          const chip = el.querySelector('.pin-card') as HTMLElement;
          const top = (el.classList.contains('dot') ? y - 14 : chip.getBoundingClientRect().top - 6) - me.offsetHeight;
          me.style.opacity = '1';
          me.style.transform = `translate3d(${Math.round(clamp(x - me.offsetWidth / 2, 12, innerWidth - me.offsetWidth - 12))}px,${Math.round(top)}px,0)`;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [pin]);
  if (!pin) return null;
  const pdef = worldData.pins.find((p) => p.id === pin);
  const itemId = s.pinItem[pin];
  const placeId = pdef?.placeId ?? document.querySelector<HTMLElement>(`.pin[data-pin="${pin}"]`)?.dataset.place;
  const f = placeId && itemId ? findItem(placeId, itemId) : null;
  if (!f) return null;
  const line = f.kind === 'note' ? snippet(f.it.body) || 'No details yet' : f.it.done ? 'Done' : f.it.due ? `Open · due ${f.it.due}` : 'Open';
  return (
    <div ref={ref} className="pin-peek glass-strong" style={{ opacity: 0 }} aria-hidden="true">
      {line}
    </div>
  );
}

// ---------- the card ----------
interface CardProps {
  target: CardTarget;
  world: World | null;
  phone: boolean;
  onClose: () => void;
  onFocus: (itemId: string | null) => void;
}

type Edit = { id: string; title: string; body: string } | null;

export function PlaceCard({ target, world, phone, onClose, onFocus }: CardProps) {
  const s = useStore();
  const info = s.places[target.placeId];
  const ref = useRef<HTMLElement>(null);
  const [edit, setEdit] = useState<Edit>(null);
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<'note' | 'task'>('note');
  const [picker, setPicker] = useState(false);
  const [drag, setDrag] = useState<null | { x: number; y: number; over: string | null }>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const focus = target.itemId;
  const anchorPin = pinOf(focus ?? info?.notes[0]?.id ?? info?.tasks[0]?.id ?? '');
  const hRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setEdit(null);
    setPicker(false);
  }, [target.placeId, focus]);
  // reading shouldn't chase a slowly orbiting camera
  useEffect(() => {
    if (world) world.rig.orbit = null;
  }, [world, target.placeId]);

  // mark the anchor pin open (its chip hides under the card)
  useEffect(() => {
    const el = pinEl(anchorPin);
    el?.classList.add('open');
    return () => el?.classList.remove('open');
  }, [anchorPin]);

  // follow the anchor every frame
  useLayoutEffect(() => {
    let raf = 0;
    let last = { x: innerWidth / 2, y: innerHeight / 2 };
    const tick = () => {
      const me = ref.current;
      if (me) {
        const el = pinEl(anchorPin);
        if (pinShown(el)) last = dotXY(el!);
        else if (!el) {
          const p = world?.screenOf(target.placeId);
          if (p?.front) last = p;
        }
        const S = safeRect(phone);
        const w = me.offsetWidth, h = me.offsetHeight;
        let x: number, y: number;
        if (phone) {
          const above = last.y - 30 - h >= S.t;
          me.classList.toggle('docked', !above);
          x = clamp(last.x - w / 2, S.l, S.r - w);
          y = above ? last.y - 30 - h : S.b - h;
        } else {
          x = clamp(last.x - w / 2, S.l, S.r - w);
          y = last.y - 30 - h;
          if (y < S.t) {
            // no room above: sit beside the pin (right, else left), else hang below it
            y = clamp(last.y - h * 0.35, S.t, S.b - h);
            if (last.x + 28 + w <= S.r) x = last.x + 28;
            else if (last.x - 28 - w >= S.l) x = last.x - 28 - w;
            else y = clamp(last.y + 18, S.t, S.b - h);
          }
        }
        me.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
        me.style.visibility = 'visible';
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [anchorPin, phone, world, target.placeId]);

  // click outside closes (Esc is handled by the map screen; an edit swallows its own Esc)
  useEffect(() => {
    let down: { x: number; y: number; inside: boolean } | null = null;
    const pd = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      down = { x: e.clientX, y: e.clientY, inside: !!t.closest?.('.pcard, .pin, .ct-layer, .arc-chip, .settings, .tray, .search, .sdrop, .zoom, .back') };
    };
    const pu = (e: PointerEvent) => {
      if (down && !down.inside && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) onClose();
      down = null;
    };
    document.addEventListener('pointerdown', pd, true);
    document.addEventListener('pointerup', pu, true);
    return () => {
      document.removeEventListener('pointerdown', pd, true);
      document.removeEventListener('pointerup', pu, true);
    };
  }, [onClose]);

  if (!info) return null;
  const items = [...info.notes.map((n) => ({ kind: 'note' as const, n })), ...info.tasks.map((t) => ({ kind: 'task' as const, t }))];
  const idOf = (x: (typeof items)[number]) => (x.kind === 'note' ? x.n.id : x.t.id);
  // the card is about one item: the pin's (or the first one at the place)
  const cur = items.find((x) => idOf(x) === focus) ?? items[0];
  const curId = cur ? idOf(cur) : null;
  const rest = items.filter((x) => idOf(x) !== curId);

  const saveEdit = () => {
    if (!edit) return;
    const f = findItem(target.placeId, edit.id);
    const title = edit.title.trim() || (f?.it.title ?? '');
    if (f?.kind === 'note') editNote(target.placeId, edit.id, { title, body: edit.body.replace(/\s+$/, '') });
    else if (f) editTask(target.placeId, edit.id, { title });
    const pid = pinOf(edit.id);
    const t = pid && document.querySelector(`.pin[data-pin="${pid}"] .pin-t`);
    if (t) t.textContent = title;
    setEdit(null);
  };
  const editKeys = (e: RKE) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setEdit(null);
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (e.target as HTMLElement).tagName === 'INPUT')) {
      e.preventDefault();
      saveEdit();
    }
  };
  const add = () => {
    const title = draft.trim();
    if (!title) return;
    const id = addItem(target.placeId, kind, title);
    const pinId = `pin-${id}`;
    bindPin(pinId, id);
    world?.addPin({ id: pinId, placeId: target.placeId, title, type: kind });
    setDraft('');
    onFocus(id);
  };
  const connect = (to: string) => {
    if (to.startsWith('item:')) {
      const other = to.slice(5);
      if (curId && linkItems(curId, other)) setFlash(other);
    } else if (linkPlaces(target.placeId, to)) {
      world?.addLink(target.placeId, to);
      setFlash(to);
    }
    setTimeout(() => setFlash(null), 1600);
  };

  // ---------- connect by dragging (desktop) ----------
  const dragDown = (e: RPE) => {
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    hRef.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    setDrag({ x: e.clientX, y: e.clientY, over: null });
  };
  const dragMove = (e: RPE) => {
    if (!drag) return;
    setDrag({ x: e.clientX, y: e.clientY, over: targetAt(e.clientX, e.clientY, curId) });
  };
  const dragUp = () => {
    if (drag?.over) connect(drag.over);
    setDrag(null);
  };

  const others = worldData.entities.filter((e) => e.kind === 'place' && e.id !== target.placeId);
  const linked = new Set(info.connected.map((c) => c.to));
  const itemLinks = curId ? s.pinLinks.filter((l) => l.a === curId || l.b === curId).map((l) => (l.a === curId ? l.b : l.a)) : [];

  const row = (x: (typeof items)[number]) => {
    const id = x.kind === 'note' ? x.n.id : x.t.id;
    const open = true;
    const title = x.kind === 'note' ? x.n.title : x.t.title;
    const editing = edit?.id === id;
    return (
      <div key={id} className={`pc-row${open ? ' open' : ''}${x.kind === 'task' && x.t.done ? ' done' : ''}${flash === id ? ' flash' : ''}`} data-item={id}>
        <div className="pc-line">
          {x.kind === 'task' ? (
            <button className="cb" aria-label={x.t.done ? 'Mark open' : 'Mark done'} onClick={() => editTask(target.placeId, id, { done: !x.t.done })}>
              {x.t.done && <Icon.check />}
            </button>
          ) : (
            <span className="pc-ic">
              <Icon.note />
            </span>
          )}
          {editing ? (
            <input className="pc-title-in" autoFocus value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} onKeyDown={editKeys} aria-label="Title" />
          ) : (
            <button className="pc-t" onClick={() => (open ? setEdit({ id, title, body: x.kind === 'note' ? x.n.body : '' }) : onFocus(id))}>
              {title}
            </button>
          )}
          {!editing && <span className="meta">{x.kind === 'note' ? x.n.updated : x.t.done ? '' : (x.t.due ?? '')}</span>}
        </div>
        {open && x.kind === 'note' && (
          <div className="pc-body">
            {editing ? (
              <div className="pc-edit">
                <textarea value={edit.body} rows={Math.min(8, Math.max(3, edit.body.split('\n').length + 1))} onChange={(e) => setEdit({ ...edit, body: e.target.value })} onKeyDown={editKeys} aria-label="Note" placeholder="Write here. **bold**, *italic*, - lists" />
                <div className="pc-edit-bar">
                  <span className="hint">⌘↩ save · Esc cancel</span>
                  <button className="btn" onClick={() => setEdit(null)}>
                    Cancel
                  </button>
                  <button className="btn pri" onClick={saveEdit}>
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <button className="pc-read" onClick={() => setEdit({ id, title, body: x.n.body })} title="Click to edit">
                <Md text={x.n.body} />
              </button>
            )}
          </div>
        )}
        {open && x.kind === 'task' && editing && (
          <div className="pc-edit-bar task">
            <button className="btn" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button className="btn pri" onClick={saveEdit}>
              Save
            </button>
          </div>
        )}
        {open && itemLinks.length > 0 && (
          <div className="pc-ilinks">
            <Icon.link />
            {itemLinks.map((o) => findItem(target.placeId, o)?.it.title).filter(Boolean).join(', ')}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <section ref={ref} className={`pcard glass-strong${phone ? ' phone' : ''}`} style={{ visibility: 'hidden' }} aria-label={entityName(target.placeId)} onPointerDown={(e) => e.stopPropagation()}>
        <header className="pc-head">
          <div className="pc-titles">
            <h3>{entityName(target.placeId)}</h3>
            <p>{info.subtitle}</p>
          </div>
          <button className="x" aria-label="Close" onClick={onClose}>
            <Icon.x />
          </button>
        </header>
        {picker ? (
          <div className="pc-pick">
            <div className="pc-pick-h">
              <button className="link" onClick={() => setPicker(false)}>
                <Icon.back />
                Back
              </button>
              <span>Connect to</span>
            </div>
            <div className="pc-list">
              {others.map((e) => (
                <button key={e.id} className="pc-prow" disabled={linked.has(e.id)} onClick={() => (connect(e.id), setPicker(false))}>
                  <span className="dot8" />
                  <span className="tx">
                    <span className="tt">{e.name}</span>
                    <span className="tc">{breadcrumb(e.id)}</span>
                  </span>
                  {linked.has(e.id) && <Icon.check />}
                </button>
              ))}
              {curId && items.length > 1 && <div className="pc-sub">Here</div>}
              {curId &&
                items
                  .filter((x) => (x.kind === 'note' ? x.n.id : x.t.id) !== curId)
                  .map((x) => {
                    const id = x.kind === 'note' ? x.n.id : x.t.id;
                    const done = itemLinks.includes(id);
                    return (
                      <button key={id} className="pc-prow" disabled={done} onClick={() => (connect(`item:${id}`), setPicker(false))}>
                        <span className="pc-ic sm">{x.kind === 'note' ? <Icon.note /> : <Icon.task />}</span>
                        <span className="tx">
                          <span className="tt">{x.kind === 'note' ? x.n.title : x.t.title}</span>
                        </span>
                        {done && <Icon.check />}
                      </button>
                    );
                  })}
            </div>
          </div>
        ) : (
          <>
            <div className="pc-list">{cur ? row(cur) : <p className="pc-empty">Nothing here yet.</p>}</div>
            {rest.length > 0 && (
              <div className="pc-more">
                <span className="pc-more-h">{rest.length} more here</span>
                <div className="pc-more-list">
                  {rest.map((x) => (
                    <button key={idOf(x)} className={`pc-mini k-${x.kind}${x.kind === 'task' && x.t.done ? ' done' : ''}`} onClick={() => onFocus(idOf(x))} title={x.kind === 'note' ? x.n.title : x.t.title}>
                      {x.kind === 'note' ? <Icon.note /> : <Icon.task />}
                      <span>{x.kind === 'note' ? x.n.title : x.t.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <form
              className="pc-add"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <Icon.add />
              <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={kind === 'note' ? 'Add a note' : 'Add a task'} aria-label={kind === 'note' ? 'Add a note' : 'Add a task'} enterKeyHint="done" />
              <div className="seg mini two" role="tablist" aria-label="Kind">
                <span className="thumb" style={{ transform: `translateX(${kind === 'note' ? 0 : 100}%)` }} />
                <button type="button" role="tab" aria-selected={kind === 'note'} onClick={() => setKind('note')}>
                  Note
                </button>
                <button type="button" role="tab" aria-selected={kind === 'task'} onClick={() => setKind('task')}>
                  Task
                </button>
              </div>
            </form>
            <footer className="pc-foot">
              <div className="pc-links">
                {info.connected.length === 0 && <span className="none">No links yet</span>}
                {info.connected.map((c) => (
                  <span key={c.to} className={`pc-chip${flash === c.to ? ' flash' : ''}`}>
                    <i />
                    {c.label}
                  </span>
                ))}
              </div>
              {phone ? (
                <button className="btn pc-connect" onClick={() => setPicker(true)}>
                  Connect…
                </button>
              ) : (
                <button className={`pc-handle${drag ? ' on' : ''}`} title="Drag to a place or pin to connect" aria-label="Connect: drag to a place or pin" onPointerDown={dragDown} onPointerMove={dragMove} onPointerUp={dragUp} onPointerCancel={() => setDrag(null)}>
                  <Icon.link />
                  <span>Connect</span>
                </button>
              )}
            </footer>
          </>
        )}
      </section>
      {drag && hRef.current && <ConnectLayer from={hRef.current} to={drag} world={world} placeId={target.placeId} curId={curId} linked={linked} />}
    </>
  );
}

/** What the pointer is over while dragging a connection: a place chip or another pin. */
function targetAt(x: number, y: number, curId: string | null): string | null {
  for (const el of document.querySelectorAll<HTMLElement>('.ct-chip:not(.linked)')) {
    const r = el.getBoundingClientRect();
    if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) return el.dataset.target!;
  }
  const st = getState();
  let best: string | null = null, bd = 28;
  for (const el of document.querySelectorAll<HTMLElement>('.pin:not(.off):not(.open)')) {
    const item = st.pinItem[el.dataset.pin!];
    if (!item || item === curId) continue;
    const d = dotXY(el);
    const chip = (el.querySelector('.pin-card') as HTMLElement).getBoundingClientRect();
    const inChip = !el.classList.contains('dot') && x >= chip.left && x <= chip.right && y >= chip.top && y <= chip.bottom;
    const dd = Math.hypot(d.x - x, d.y - y);
    if (inChip) return `item:${item}`;
    if (dd < bd) {
      bd = dd;
      best = `item:${item}`;
    }
  }
  return best;
}

/** While dragging: the line from the handle and a chip for every other place (at the screen edge if off screen). */
function ConnectLayer({ from, to, world, placeId, curId, linked }: { from: { x: number; y: number }; to: { x: number; y: number; over: string | null }; world: World | null; placeId: string; curId: string | null; linked: Set<string> }) {
  const chips = useRef<Map<string, HTMLDivElement>>(new Map());
  const others = worldData.entities.filter((e) => e.kind === 'place' && e.id !== placeId);
  useLayoutEffect(() => {
    let raf = 0;
    const tick = () => {
      const S = { l: 24, t: 120, r: innerWidth - 84, b: innerHeight - 80 };
      const cx = innerWidth / 2, cy = innerHeight / 2;
      const boxes: { el: HTMLDivElement; x: number; y: number; w: number; edge: boolean }[] = [];
      for (const e of others) {
        const el = chips.current.get(e.id);
        const p = world?.screenOf(e.id);
        if (!el || !p) continue;
        let x = p.x, y = p.y;
        if (!p.front) {
          x = 2 * cx - x;
          y = 2 * cy - y;
        }
        const inside = p.front && x > S.l && x < S.r && y > S.t && y < S.b;
        if (!inside) {
          // push to the screen edge along the direction from the center
          const dx = x - cx, dy = y - cy;
          const t = Math.min(dx ? Math.abs((dx > 0 ? S.r - cx : cx - S.l) / dx) : Infinity, dy ? Math.abs((dy > 0 ? S.b - cy : cy - S.t) / dy) : Infinity);
          x = cx + dx * t;
          y = cy + dy * t;
        }
        el.classList.toggle('edge', !inside);
        boxes.push({ el, x, y, w: el.offsetWidth, edge: !inside });
      }
      // keep chips from piling up (several places often share one screen edge)
      boxes.sort((a, b) => a.y - b.y);
      const placed: { x: number; y: number; w: number }[] = [];
      for (const b of boxes) {
        b.x = clamp(b.x, S.l + b.w / 2, S.r - b.w / 2);
        for (let i = 0; i < 12 && placed.some((p) => Math.abs(p.x - b.x) < (p.w + b.w) / 2 + 6 && Math.abs(p.y - b.y) < 34); i++) b.y += b.y > S.b - 40 ? -34 : 34;
        placed.push(b);
        b.el.style.transform = `translate3d(${Math.round(b.x)}px,${Math.round(b.y)}px,0) translate(-50%,-50%)`;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  });
  // highlight candidate pins; hide the arc chips while connecting
  useEffect(() => {
    const map = document.querySelector('.map');
    map?.classList.add('connecting');
    const st = getState();
    const els = [...document.querySelectorAll<HTMLElement>('.pin')].filter((el) => st.pinItem[el.dataset.pin!] && st.pinItem[el.dataset.pin!] !== curId && !el.classList.contains('open'));
    els.forEach((el) => el.classList.add('ct-cand'));
    return () => {
      map?.classList.remove('connecting');
      els.forEach((el) => el.classList.remove('ct-cand', 'ct-over'));
    };
  }, [curId]);
  useEffect(() => {
    document.querySelectorAll('.pin.ct-over').forEach((el) => el.classList.remove('ct-over'));
    if (to.over?.startsWith('item:')) {
      const pid = pinOf(to.over.slice(5));
      pinEl(pid)?.classList.add('ct-over');
    }
  }, [to.over]);

  // snap the end onto the target
  let ex = to.x, ey = to.y;
  if (to.over) {
    const el = to.over.startsWith('item:') ? pinEl(pinOf(to.over.slice(5))) : chips.current.get(to.over);
    if (el) {
      const r = el.getBoundingClientRect();
      if (to.over.startsWith('item:')) {
        ex = r.left;
        ey = r.top;
      } else {
        ex = r.left + r.width / 2;
        ey = r.top + r.height / 2;
      }
    }
  }
  const mx = (from.x + ex) / 2, my = Math.min(from.y, ey) - Math.max(30, Math.abs(ex - from.x) * 0.18);
  const d = `M${from.x} ${from.y} Q${mx} ${my} ${ex} ${ey}`;
  return (
    <div className="ct-layer">
      <svg>
        <path className="ct-glow" d={d} />
        <path className={`ct-line${to.over ? ' on' : ''}`} d={d} />
        <circle className="ct-end" cx={ex} cy={ey} r={to.over ? 6 : 4.5} />
      </svg>
      {others.map((e) => (
        <div
          key={e.id}
          ref={(el) => {
            if (el) chips.current.set(e.id, el);
            else chips.current.delete(e.id);
          }}
          className={`ct-chip${to.over === e.id ? ' over' : ''}${linked.has(e.id) ? ' linked' : ''}`}
          data-target={e.id}
        >
          <i />
          {e.name}
          {linked.has(e.id) && <Icon.check />}
        </div>
      ))}
      <div className="ct-hint glass-strong">{to.over ? 'Release to connect' : 'Drop on a place or pin'}</div>
    </div>
  );
}

/** Links between items in one place, drawn between their pins. */
export function PinLinks() {
  const s = useStore();
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!s.pinLinks.length) return;
    let raf = 0;
    const tick = () => {
      const svg = ref.current;
      if (svg) {
        svg.querySelectorAll('path').forEach((p, i) => {
          const l = s.pinLinks[i]!;
          const a = pinEl(pinOf(l.a)), b = pinEl(pinOf(l.b));
          if (!pinShown(a) || !pinShown(b)) return p.setAttribute('d', '');
          const A = dotXY(a!), B = dotXY(b!);
          const lift = Math.max(24, Math.hypot(A.x - B.x, A.y - B.y) * 0.22);
          p.setAttribute('d', `M${A.x} ${A.y} Q${(A.x + B.x) / 2} ${Math.min(A.y, B.y) - lift} ${B.x} ${B.y}`);
        });
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [s.pinLinks]);
  if (!s.pinLinks.length) return null;
  return (
    <svg ref={ref} className="pin-links">
      {s.pinLinks.map((l) => (
        <path key={l.a + l.b} />
      ))}
    </svg>
  );
}
