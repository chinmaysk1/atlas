// Place view B: no side sheet. Hover a scene pin for a one-line preview; click it to open a glass card
// anchored to the pin, where you read, add and edit notes and tasks and connect them to other places.
// Edits save by themselves a moment after you stop typing, and every note keeps a History.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKE, type PointerEvent as RPE } from 'react';
import type { Node, Revision } from '@atlas/core/api';
import { atlas } from '../data/api';
import { ago, due } from '../data/time';
import type { World } from '../world/World';
import { Icon } from './icons';
import { Md } from './md';
import { Icon4 } from './ui4/icons';
import { openMenu, renameAtSheet, startRename } from './ui4/overlay';
import { placeMenuItems } from './ui4/Overlays';
import {
  breadcrumb,
  connectItems,
  connectPlaces,
  connectedOf,
  createItem,
  ensureLoaded,
  getState,
  itemLinks,
  itemsOf,
  patchItem,
  pinLinks,
  placeName,
  removeItem,
  removeLink,
  restoreRevision,
  saving,
  snippet,
  useStore,
} from './store';

export interface CardTarget {
  placeId: string;
  /** Item to expand (a note or task id), if any. */
  itemId: string | null;
  /** Opened from an in-map sheet (any zoom from district in), not from a scene pin. */
  fromSheet?: boolean;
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
  const node = s.nodes[pin];
  const p = s.pins[pin];
  if (!p) return null;
  const line = p.type === 'note' ? snippet(node?.bodyMd ?? p.snippet) || 'No details yet' : p.done ? 'Done' : node?.dueAt ? `Open · due ${due(node.dueAt)}` : 'Open';
  return (
    <div ref={ref} className="pin-peek glass-strong" style={{ opacity: 0 }} aria-hidden="true">
      {line}
    </div>
  );
}

// ---------- one note or task: read, edit with autosave, history, delete ----------
const SAVE_MS = 700;

function ItemRow({ node, flash, onDone }: { node: Node; flash: boolean; onDone?: () => void }) {
  const s = useStore();
  const isTask = node.kind === 'task';
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(node.title);
  const [body, setBody] = useState(node.bodyMd);
  const [hist, setHist] = useState<Revision[] | null | 'error'>(null);
  const [showHist, setShowHist] = useState(false);
  const last = useRef({ title: node.title, body: node.bodyMd });
  const live = useRef({ title, body, editing, dropped: false });
  live.current = { title, body, editing, dropped: live.current.dropped };

  // new item: start from its text
  useEffect(() => {
    if (!live.current.editing) {
      setTitle(node.title);
      setBody(node.bodyMd);
      last.current = { title: node.title, body: node.bodyMd };
    }
  }, [node.id, node.title, node.bodyMd]);

  const commit = useCallback(() => {
    const l = live.current;
    if (l.dropped) return;
    const patch: { title?: string; bodyMd?: string } = {};
    const t = l.title.trim() || last.current.title;
    if (t !== last.current.title) patch.title = t;
    if (!isTask && l.body.replace(/\s+$/, '') !== last.current.body) patch.bodyMd = l.body.replace(/\s+$/, '');
    if (!Object.keys(patch).length) return;
    last.current = { title: patch.title ?? last.current.title, body: patch.bodyMd ?? last.current.body };
    patchItem(node.id, patch);
  }, [node.id, isTask]);

  // autosave: a moment after the last keystroke
  useEffect(() => {
    if (!editing) return;
    const t = setTimeout(commit, SAVE_MS);
    return () => clearTimeout(t);
  }, [title, body, editing, commit]);
  // closing the card (or another item taking over) saves what is typed
  useEffect(() => () => commit(), [commit]);

  const dirty = editing && (title.trim() !== last.current.title || (!isTask && body.replace(/\s+$/, '') !== last.current.body));
  const hint = dirty || saving(s, node.id) ? 'Saving…' : 'Saved';

  const finish = () => {
    commit();
    setEditing(false);
    onDone?.();
  };
  const keys = (e: RKE) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      finish();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (e.target as HTMLElement).tagName === 'INPUT')) {
      e.preventDefault();
      finish();
    }
  };

  const openHistory = async () => {
    if (showHist) return setShowHist(false);
    commit();
    setShowHist(true);
    setHist(null);
    try {
      setHist(await atlas.listRevisions(node.id));
    } catch {
      setHist('error');
    }
  };
  const restore = async (r: Revision) => {
    const res = await restoreRevision(node.id, r.id);
    if (res) {
      last.current = { title: res.node.title, body: res.node.bodyMd };
      setTitle(res.node.title);
      setBody(res.node.bodyMd);
      setShowHist(false);
    }
  };

  const done = node.status === 'done';
  const meta = isTask ? (done ? '' : due(node.dueAt)) : ago(node.updatedAt);
  const links = itemLinks(s, node.id);
  const remove = () => {
    live.current.dropped = true;
    removeItem(node.id);
  };

  return (
    <div className={`pc-row open${isTask && done ? ' done' : ''}${flash ? ' flash' : ''}`} data-item={node.id}>
      <div className="pc-line">
        {isTask ? (
          <button className="cb" aria-label={done ? 'Mark open' : 'Mark done'} onClick={() => patchItem(node.id, { status: done ? 'open' : 'done' })}>
            {done && <Icon.check />}
          </button>
        ) : (
          <span className="pc-ic">
            <Icon.note />
          </span>
        )}
        {editing ? (
          <input className="pc-title-in" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={keys} aria-label="Title" />
        ) : (
          <button className="pc-t" onClick={() => setEditing(true)}>
            {node.title}
          </button>
        )}
        {!editing && <span className="meta">{meta}</span>}
      </div>
      {!isTask && (
        <div className="pc-body">
          {editing ? (
            <div className="pc-edit">
              <textarea value={body} rows={Math.min(8, Math.max(3, body.split('\n').length + 1))} onChange={(e) => setBody(e.target.value)} onKeyDown={keys} aria-label="Note" placeholder="Write here. **bold**, *italic*, - lists" />
            </div>
          ) : (
            <button className="pc-read" onClick={() => setEditing(true)} title="Click to edit">
              <Md text={node.bodyMd} />
            </button>
          )}
        </div>
      )}
      {links.length > 0 && (
        <div className="pc-ilinks">
          <Icon.link />
          <span className="pc-il-list">
            {links.map((l) => (
              <span key={l.linkId} className="pc-il">
                {l.title}
                <button aria-label={`Remove link to ${l.title}`} title="Remove link" onClick={() => removeLink(l.linkId)}>
                  <Icon.x />
                </button>
              </span>
            ))}
          </span>
        </div>
      )}
      <div className="pc-acts">
        {editing ? (
          <>
            <span className="hint" aria-live="polite" data-saving={hint === 'Saving…' ? '1' : '0'}>
              {hint}
            </span>
            <button className="btn pri" onClick={finish}>
              Done
            </button>
          </>
        ) : (
          <>
            <span className="hint" aria-live="polite" data-saving={hint === 'Saving…' ? '1' : '0'}>
              {saving(s, node.id) ? 'Saving…' : ''}
            </span>
            <button className={`ib${showHist ? ' on' : ''}`} aria-label="History" title="History" onClick={() => void openHistory()}>
              <Icon.history />
            </button>
            <button className="ib" aria-label="Delete" title="Delete" onClick={remove}>
              <Icon.trash />
            </button>
          </>
        )}
      </div>
      {showHist && (
        <div className="pc-hist" aria-label="History">
          {hist === null && <p className="why">Loading…</p>}
          {hist === 'error' && <p className="why">History needs a connection.</p>}
          {Array.isArray(hist) && hist.length === 0 && <p className="why">No earlier versions.</p>}
          {Array.isArray(hist) &&
            hist.map((r, i) => (
              <div className="pc-rev" key={r.id}>
                <span className="tx">
                  <span className="tt">{r.snapshot.title}</span>
                  <span className="tc">
                    {ago(r.at)} · {r.actor === 'you' ? 'You' : r.actor} · {r.reason}
                    {snippet(r.snapshot.bodyMd) ? ` · ${snippet(r.snapshot.bodyMd).slice(0, 48)}` : ''}
                  </span>
                </span>
                {i === 0 ? <span className="cur">Current</span> : (
                  <button className="btn sm" onClick={() => void restore(r)}>
                    Restore
                  </button>
                )}
              </div>
            ))}
        </div>
      )}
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
  /** UI4 #7: 'closing' while it animates out. */
  state?: 'open' | 'closing';
}

export function PlaceCard({ target, world, phone, onClose, onFocus, state = 'open' }: CardProps) {
  const s = useStore();
  const place = s.places[target.placeId];
  const ref = useRef<HTMLElement>(null);
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<'note' | 'task'>('note');
  const [picker, setPicker] = useState(false);
  const [drag, setDrag] = useState<null | { x: number; y: number; over: string | null }>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const focus = target.itemId;
  // UI4 #8: Esc cancels a connect drag (the card stays open)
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
  const items = itemsOf(s, target.placeId);
  // the card is about one item: the pin's (or the newest one at the place)
  const cur = items.find((x) => x.id === focus) ?? items[0];
  const curId = cur?.id ?? null;
  const rest = items.filter((x) => x.id !== curId);
  const anchorPin = curId && s.pins[curId] ? curId : (items.find((x) => s.pins[x.id])?.id ?? null);
  const hRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    void ensureLoaded(target.placeId);
  }, [target.placeId]);
  useEffect(() => {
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
  }, [anchorPin, s.pins]);

  // follow the anchor every frame
  useLayoutEffect(() => {
    let raf = 0;
    let last = { x: innerWidth / 2, y: innerHeight / 2 };
    const tick = () => {
      const me = ref.current;
      if (me) {
        const el = pinEl(anchorPin);
        if (pinShown(el)) last = dotXY(el!);
        else {
          const p = world?.anchorOf(target.placeId);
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
      down = { x: e.clientX, y: e.clientY, inside: !!t.closest?.('.pcard, .pin, .ct-layer, .arc-chip, .settings, .tray, .search, .sdrop, .zoom, .back, .toasts, .msheet') };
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

  if (!place) return null;

  const add = () => {
    const title = draft.trim();
    if (!title) return;
    const id = createItem({ placeId: target.placeId, kind, title });
    setDraft('');
    onFocus(id);
  };
  const connect = (to: string) => {
    if (to.startsWith('item:')) {
      const other = to.slice(5);
      if (curId && connectItems(curId, other)) setFlash(other);
    } else if (connectPlaces(target.placeId, to)) setFlash(to);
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

  const others = Object.values(s.places).filter((e) => e.kind === 'place' && e.id !== target.placeId);
  const connected = connectedOf(s, target.placeId);
  const linked = new Set(connected.map((c) => c.to));
  const itemLinked = curId ? new Set(itemLinks(s, curId).map((l) => l.other)) : new Set<string>();

  return (
    <>
      <section ref={ref} className={`pcard glass-strong${phone ? ' phone' : ''}`} data-state={state} style={{ visibility: 'hidden' }} aria-label={place.name} onPointerDown={(e) => e.stopPropagation()}>
        <header className="pc-head">
          <div className="pc-titles">
            <h3 title={place.name}>{place.name}</h3>
            <p title={place.subtitle || undefined}>{place.subtitle}</p>
          </div>
          <button
            className="pc-menu"
            aria-label={`More for ${place.name}`}
            title="Rename, delete"
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const h3 = ref.current?.querySelector('.pc-titles h3');
              openMenu(r.left, r.bottom + 4, placeMenuItems(target.placeId, () => (h3 ? startRename(target.placeId, () => h3.getBoundingClientRect()) : renameAtSheet(target.placeId))), place.name);
            }}
          >
            <Icon4.more />
          </button>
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
              {curId && rest.length > 0 && <div className="pc-sub">Here</div>}
              {curId &&
                rest.map((x) => (
                  <button key={x.id} className="pc-prow" disabled={itemLinked.has(x.id)} onClick={() => (connect(`item:${x.id}`), setPicker(false))}>
                    <span className="pc-ic sm">{x.kind === 'task' ? <Icon.task /> : <Icon.note />}</span>
                    <span className="tx">
                      <span className="tt">{x.title}</span>
                    </span>
                    {itemLinked.has(x.id) && <Icon.check />}
                  </button>
                ))}
            </div>
          </div>
        ) : (
          <>
            <div className="pc-list">{cur ? <ItemRow key={cur.id} node={cur} flash={flash === cur.id} /> : <p className="pc-empty">{s.loaded[target.placeId] ? 'Nothing here yet.' : 'Loading…'}</p>}</div>
            {rest.length > 0 && (
              <div className="pc-more">
                <span className="pc-more-h">{rest.length} more here</span>
                <div className="pc-more-list">
                  {rest.map((x) => (
                    <button key={x.id} className={`pc-mini k-${x.kind === 'task' ? 'task' : 'note'}${x.status === 'done' ? ' done' : ''}`} onClick={() => onFocus(x.id)} title={x.title}>
                      {x.kind === 'task' ? <Icon.task /> : <Icon.note />}
                      <span>{x.title}</span>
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
                {connected.length === 0 && <span className="none">No links yet</span>}
                {connected.map((c) => (
                  <span key={c.to} className={`pc-chip${flash === c.to ? ' flash' : ''}`} title={c.label}>
                    <i />
                    <span className="pc-chip-t">{c.label}</span>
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
  let best: string | null = null, bd = 28;
  for (const el of document.querySelectorAll<HTMLElement>('.pin:not(.off):not(.open)')) {
    const item = el.dataset.pin;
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
  const s = useStore();
  const others = Object.values(s.places).filter((e) => e.kind === 'place' && e.id !== placeId);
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
    const els = [...document.querySelectorAll<HTMLElement>('.pin')].filter((el) => el.dataset.pin && el.dataset.pin !== curId && !el.classList.contains('open'));
    els.forEach((el) => el.classList.add('ct-cand'));
    return () => {
      map?.classList.remove('connecting');
      els.forEach((el) => el.classList.remove('ct-cand', 'ct-over'));
    };
  }, [curId]);
  useEffect(() => {
    document.querySelectorAll('.pin.ct-over').forEach((el) => el.classList.remove('ct-over'));
    if (to.over?.startsWith('item:')) pinEl(to.over.slice(5))?.classList.add('ct-over');
  }, [to.over]);

  // snap the end onto the target
  let ex = to.x, ey = to.y;
  if (to.over) {
    const el = to.over.startsWith('item:') ? pinEl(to.over.slice(5)) : chips.current.get(to.over);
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
          {placeName(e.id)}
          {linked.has(e.id) && <Icon.check />}
        </div>
      ))}
      <div className="ct-hint glass-strong">
        {to.over ? 'Release to connect' : 'Drop on a place or pin'}
        <span className="ui4-x ui4-x-drop" role="img" aria-label="Drop here to cancel" title="Drop here to cancel (Esc)">
          <Icon.x />
        </span>
      </div>
    </div>
  );
}

/** Links between items in one place, drawn between their pins. */
export function PinLinks() {
  const s = useStore();
  const list = pinLinks(s);
  const ref = useRef<SVGSVGElement>(null);
  const key = list.map((l) => l.id).join('|');
  useEffect(() => {
    if (!list.length) return;
    let raf = 0;
    const tick = () => {
      const svg = ref.current;
      if (svg) {
        const cur = pinLinks(getState());
        svg.querySelectorAll('path').forEach((p, i) => {
          const l = cur[i];
          if (!l) return p.setAttribute('d', '');
          const a = pinEl(l.a), b = pinEl(l.b);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!list.length) return null;
  return (
    <svg ref={ref} className="pin-links">
      {list.map((l) => (
        <path key={l.id} />
      ))}
    </svg>
  );
}
