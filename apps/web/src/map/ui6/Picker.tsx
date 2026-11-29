// UI6: one searchable picker for "Connect to…" (a note, task or place) and "Move to…" (a place).
// Opened from the note sheet, the place ⋯ menus and the phone (where drag-to-link doesn't exist).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SearchResult } from '@atlas/core/api';
import { atlas } from '../../data/api';
import { Icon } from '../icons';
import { breadcrumb, connectNodes, isPlaceKind, moveItem, placeName, toast, useStore } from '../store';
import { CloseX } from '../ui4/CloseX';

export interface PickerReq {
  mode: 'connect' | 'move';
  /** The node being connected or moved. */
  from: string;
  /** Screen point to open near (below it). */
  x: number;
  y: number;
}
let cur: PickerReq | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const openPicker = (r: PickerReq) => {
  cur = r;
  emit();
};
export const closePicker = () => {
  if (!cur) return;
  cur = null;
  emit();
};
const usePicker = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => cur,
  );

interface Option {
  id: string;
  title: string;
  sub: string;
  kind: 'place' | 'note' | 'task';
  done: boolean;
}

export function Picker() {
  const req = usePicker();
  return req ? <PickerBox key={`${req.mode}:${req.from}`} req={req} /> : null;
}

function PickerBox({ req }: { req: PickerReq }) {
  const s = useStore();
  const ref = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [remote, setRemote] = useState<SearchResult[]>([]);
  const fromNode = s.nodes[req.from];
  const fromPlace = s.places[req.from];
  const fromName = fromNode?.title ?? fromPlace?.name ?? '';

  // linked already (shown with a check, not pickable)
  const linked = useMemo(() => {
    const out = new Set<string>();
    for (const l of Object.values(s.links)) if (!l.deletedAt && (l.src === req.from || l.dst === req.from)) out.add(l.src === req.from ? l.dst : l.src);
    for (const w of s.worldLinks) if (w.from === req.from || w.to === req.from) out.add(w.from === req.from ? w.to : w.from);
    return out;
  }, [s.links, s.worldLinks, req.from]);

  // server search for items not loaded yet (connect only)
  useEffect(() => {
    if (req.mode !== 'connect' || q.trim().length < 2) return setRemote([]);
    let alive = true;
    const t = setTimeout(() => {
      atlas.search(q.trim(), { limit: 12 }).then(
        (r) => alive && setRemote(r.filter((x) => !isPlaceKind(x.kind) && x.kind !== 'project')),
        () => undefined,
      );
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, req.mode]);

  const options: Option[] = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const match = (t: string) => !needle || t.toLowerCase().includes(needle);
    const places: Option[] = Object.values(s.places)
      .filter((p) => p.id !== req.from && match(p.name) && (req.mode === 'connect' || p.id !== fromNode?.parentId))
      .map((p) => ({ id: p.id, title: p.name, sub: [breadcrumb(p.id), p.kind].filter(Boolean).join(' · '), kind: 'place' as const, done: false }))
      .sort((a, b) => a.title.localeCompare(b.title));
    if (req.mode === 'move') return places;
    // items: the same place first, then everything else the app has loaded, then server hits
    const home = fromNode?.parentId ?? (fromPlace ? fromPlace.id : null);
    const seen = new Set<string>();
    const items: Option[] = [];
    const push = (id: string, title: string, kind: string, status: string | null, parent: string | null) => {
      if (seen.has(id) || id === req.from || !match(title)) return;
      seen.add(id);
      items.push({ id, title, sub: parent ? placeName(parent) : '', kind: kind === 'task' ? 'task' : 'note', done: status === 'done' });
    };
    const nodes = Object.values(s.nodes).filter((n) => !n.deletedAt && !isPlaceKind(n.kind) && n.kind !== 'project');
    for (const n of nodes) if (n.parentId === home) push(n.id, n.title, n.kind, n.status, n.parentId);
    for (const n of nodes) push(n.id, n.title, n.kind, n.status, n.parentId);
    for (const r of remote) push(r.id, r.title, r.kind, r.status, r.placeId);
    return [...items.slice(0, needle ? 40 : 12), ...places];
  }, [s.places, s.nodes, remote, q, req.from, req.mode, fromNode?.parentId, fromPlace]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = Math.min(Math.max(8, req.x - w / 2), innerWidth - w - 8);
    const y = req.y + h > innerHeight - 8 ? Math.max(8, innerHeight - h - 8) : req.y;
    el.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
  }, [req.x, req.y]);

  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && closePicker();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closePicker();
    };
    const t = setTimeout(() => document.addEventListener('pointerdown', down, true));
    addEventListener('keydown', key, true);
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key, true);
    };
  }, []);

  const pick = (o: Option) => {
    closePicker();
    if (req.mode === 'move') return moveItem(req.from, o.id);
    const a = fromName, b = o.title;
    // an item from search that isn't in the cache yet: links still work by id
    toast(connectNodes(req.from, o.id) ? `Linked “${a}” and “${b}”` : `“${a}” and “${b}” are already linked`);
  };

  const itemsList = options.filter((o) => o.kind !== 'place');
  const placesList = options.filter((o) => o.kind === 'place');
  const row = (o: Option) => {
    const on = req.mode === 'connect' && linked.has(o.id);
    return (
      <button key={o.id} className={`ui6-pk-row${o.done ? ' done' : ''}`} role="option" aria-selected={false} disabled={on} onClick={() => pick(o)} title={o.title}>
        <span className="ic">{o.kind === 'place' ? <span className="dot8" /> : o.kind === 'task' ? <Icon.task /> : <Icon.note />}</span>
        <span className="tx">
          <span className="tt">{o.title}</span>
          {o.sub && <span className="tc">{o.sub}</span>}
        </span>
        {on && <Icon.check />}
      </button>
    );
  };
  return (
    <div ref={ref} className="ui6-picker glass-strong" role="dialog" aria-label={req.mode === 'move' ? `Move “${fromName}” to` : `Connect “${fromName}” to`} onPointerDown={(e) => e.stopPropagation()}>
      <div className="ui6-pk-top">
        <span className="ui6-pk-title">{req.mode === 'move' ? 'Move to' : 'Connect to'}</span>
        <CloseX label="Close" onClick={closePicker} />
      </div>
      <input
        autoFocus
        className="ui6-pk-q"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={req.mode === 'move' ? 'Find a place' : 'Find a note, task or place'}
        aria-label={req.mode === 'move' ? 'Find a place' : 'Find a note, task or place'}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && options[0]) pick(options[0]);
        }}
      />
      <div className="ui6-pk-list" role="listbox">
        {itemsList.length > 0 && <div className="ui6-pk-h">Notes and tasks</div>}
        {itemsList.map(row)}
        {placesList.length > 0 && <div className="ui6-pk-h">Places</div>}
        {placesList.map(row)}
        {!options.length && <p className="ui6-pk-none">Nothing matches.</p>}
      </div>
    </div>
  );
}

/** Connect from anything (an item or a place), opened at an element. */
export function pickerAt(mode: PickerReq['mode'], from: string, el: Element | null) {
  const r = el?.getBoundingClientRect();
  openPicker({ mode, from, x: r ? r.left + r.width / 2 : innerWidth / 2, y: r ? r.bottom + 6 : innerHeight / 3 });
}

