// Always-on in-map sheets (PLAN §1b): from district zoom in, every place shows a small sheet beside it
// with ALL its notes and tasks (newest first, checkboxes, scroll inside, "+ Add"). Sheets keep clear of
// each other and the HUD; a sheet that has no room hides and its name label shows instead. Drag a row
// onto another row, a sheet's name or a place label to link them. Click a row to open it in the note
// sheet (UI6), which sits flush against the sheet's free side and follows it.
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as RPE,
  type RefObject,
} from 'react';
import type { Node } from '@atlas/core/api';
import { BellIcon } from './due/DueEditor';
import { rowDue } from './due/model';
import { sheetFill } from './sheetFill';
import type { World } from '../world/World';
import type { ZoomLevel } from '../world/types';
import { Icon } from './icons';
import { Tap } from './HapticTap';
import { hudLift, sheetTop } from './BottomSheet';
import { safeRect } from './scene';
import { useDismiss, useDraft } from './drafts';
import { NoteSheet } from './NoteSheet';
import type { AttachFocus } from './ui6/Attachments';
import { placeWithNote, type Rect } from './ui6/place';
import {
  connectNodes,
  createItem,
  ensureLoaded,
  getState,
  orderedItems,
  patchItem,
  placeName,
  removeItem,
  reorderItem,
  snippet,
  toast,
  useStore,
} from './store';
import { Icon4 } from './ui4/icons';
import { openMenu, renameAtSheet } from './ui4/overlay';
import { placeMenuItems } from './ui6/actions';
import { pickerAt } from './ui6/Picker';
import { Icon6 } from './ui6/icons';
import { Locations } from './ui6/Locations';
import { usePulse } from './ui4/focus';
// ---- ui4-world: drag-to-link (edge chips, Esc cancels) lives in map/drag/linkDrag.tsx
import { dropTarget, LinkDragLayer, reorderSort, reorderTarget, useDragCancel, type LinkDrag as Drag } from './drag/linkDrag';
import { claimTouch } from './drag/gestures';
import { edgeScroll } from './drag/reorder';
import { haptic } from '../haptics';

import { SIDES, type Side } from './ui6/place';

interface SheetsProps {
  world: World | null;
  level: ZoomLevel;
  phone: boolean;
  ready: boolean;
  /** UI6: the note open in the note sheet, if any. */
  note: { placeId: string; itemId: string; att?: AttachFocus | null } | null;
  onOpen: (placeId: string, itemId: string) => void;
  onCloseNote: () => void;
  onMove: (placeId: string) => void;
  onAdd?: (placeId: string) => void;
}

/** Which places get a sheet: every place, plus districts and areas that hold items themselves. */
function sheetIds(places: ReturnType<typeof getState>['places']): string[] {
  return Object.values(places)
    .filter(
      (p) => p.kind === 'place' || p.counts.notes + p.counts.openTasks + p.counts.doneTasks > 0,
    )
    .map((p) => p.id);
}

export function Sheets({
  world,
  level,
  phone,
  ready,
  note,
  onOpen,
  onCloseNote,
  onMove,
  onAdd,
}: SheetsProps) {
  const s = useStore();
  const on = ready && level !== 'region';
  // UI4 #7: the sheet of the place whose card is open stays mounted (hidden), so closing the card doesn't rebuild it
  const ids = useMemo(() => (on ? sheetIds(s.places) : []), [on, s.places]);
  const noteRef = useRef(note);
  noteRef.current = note;
  const closeRef = useRef(onCloseNote);
  closeRef.current = onCloseNote;
  const noteEl = useRef<HTMLElement | null>(null);
  // the note closes when its place leaves the screen, but only once it has been shown (a search result flies there first)
  const noteSeen = useRef<string | null>(null);
  const els = useRef(new Map<string, HTMLElement>());
  // ---- ui4-world perf: sheet sizes come from a ResizeObserver (no layout read per frame) and the
  // per-frame writes skip unchanged values
  const sizes = useRef(new Map<HTMLElement, { w: number; h: number }>());
  const ro = useMemo(
    () =>
      new ResizeObserver((es) => {
        for (const e of es) {
          const el = e.target as HTMLElement;
          sizes.current.set(el, { w: el.offsetWidth, h: el.offsetHeight });
        }
      }),
    [],
  );
  useLayoutEffect(() => () => ro.disconnect(), [ro]);
  const lines = useRef<SVGSVGElement>(null);
  const sides = useRef(new Map<string, Side>());
  // one stable ref callback per sheet (PlaceSheet is memoized)
  const binds = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const bindOf = (id: string) => {
    let f = binds.current.get(id);
    if (!f)
      binds.current.set(
        id,
        (f = (el) => {
          const old = els.current.get(id);
          if (old && old !== el) {
            ro.unobserve(old);
            sizes.current.delete(old);
          }
          if (el) {
            if (old !== el) ro.observe(el);
            els.current.set(id, el);
          } else els.current.delete(id);
        }),
      );
    return f;
  };
  const [drag, setDrag] = useState<Drag | null>(null);
  const cancelDrag = useCallback(() => setDrag(null), []);
  useDragCancel(!!drag?.live, cancelDrag);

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
      // PHONE: the note is a bottom sheet; in-map sheets keep to the map above it
      const bsTop = phone && noteRef.current ? sheetTop() : Infinity;
      if (bsTop < S.b + 12) S.b = Math.max(S.t, bsTop - 12);
      const cx = (S.l + S.r) / 2,
        cy = (S.t + S.b) / 2;
      // read: anchors and sizes
      const cand: {
        id: string;
        el: HTMLElement;
        ax: number;
        ay: number;
        r: number;
        w: number;
        h: number;
      }[] = [];
      // PHONE PASS: a sheet you are typing in (its add box or a row edit is open) is never hidden
      const busy = (el: HTMLElement) => !!el.querySelector('form.sh-add, .sh-edit');
      for (const id of ids) {
        const el = els.current.get(id);
        if (!el) continue;
        const a = world.anchorOf(id);
        const onScreen =
          !!a && a.front && a.shown && a.x > S.l - 20 && a.x < S.r + 20 && a.y > S.t - 10 && a.y < S.b + 10;
        // ...not even when the keyboard shrinks the page and its place ends up below the visible area: it
        // stays, with its place's point held at the edge of the screen
        const keep = !onScreen && !!a && busy(el);
        if (onScreen || keep) {
          let z = sizes.current.get(el);
          if (!z) sizes.current.set(el, (z = { w: el.offsetWidth, h: el.offsetHeight }));
          const ax = Math.min(Math.max(a!.x, S.l), S.r),
            ay = Math.min(Math.max(a!.y, S.t), S.b);
          cand.push({ id, el, ax, ay, r: Math.min(a!.r, 170), w: z.w, h: z.h });
        } else setVis(el, 'hidden');
      }
      const nt = noteRef.current;
      const ne = noteEl.current;
      // the place with the open note goes first: it needs room for both sheets; then a sheet in use; then
      // the higher score (items + how soon its nearest open task is due; no dues = the fuller sheet); a tie
      // goes to more open tasks; then nearest the middle
      const st = getState();
      const now = Date.now(); // read once per tick
      const tz = st.settings?.timeZone;
      const fill = new Map(cand.map((c) => [c.id, sheetFill(st, c.id, now, tz)]));
      cand.sort((a, b) => {
        if (a.id === nt?.placeId) return -1;
        if (b.id === nt?.placeId) return 1;
        const fa = fill.get(a.id)!,
          fb = fill.get(b.id)!;
        return (
          Number(busy(b.el)) - Number(busy(a.el)) ||
          fb.score - fa.score ||
          fb.tasks - fa.tasks ||
          Math.hypot(a.ax - cx, a.ay - cy) - Math.hypot(b.ax - cx, b.ay - cy)
        );
      });
      // place: nearest the middle first; each takes the first side with room
      const hud0 = hudNow(phone);
      const rects: [number, number, number, number][] = [...hud0];
      const shown: string[] = [];
      const paths: string[] = [];
      // what stands at each place (its models), as screen circles a sheet keeps clear of
      const rings = cand.map((c) => ({ x: c.ax, y: c.ay, r: Math.max(8, c.r * 0.85) }));
      const cover = (r: number[], q: { x: number; y: number; r: number }) => {
        const nx = Math.min(Math.max(q.x, r[0]!), r[2]!),
          ny = Math.min(Math.max(q.y, r[1]!), r[3]!);
        return Math.hypot(nx - q.x, ny - q.y) < q.r;
      };
      let notePlaced = false;
      for (const c of cand) {
        if (nt && ne && c.id === nt.placeId && !phone) {
          const nz = sizes.current.get(ne) ?? { w: ne.offsetWidth, h: ne.offsetHeight };
          const at = placeWithNote(c, nz, phone, S, rings, cover, sides.current.get(c.id), rects);
          if (at) {
            notePlaced = true;
            // shown at rest only: during a flight (a search result, a fresh add) the place can cross the
            // edge of the screen for a frame, and that must not close the note it is flying to
            if (!world.rig.flying) noteSeen.current = nt.itemId;
            sides.current.set(c.id, at.side);
            rects.push(at.box);
            shown.push(c.id);
            writeTf(c.el, at.sheet.x, at.sheet.y);
            writeTf(ne, at.note.x, at.note.y);
            setData(c.el, 'join', phone ? null : at.join);
            setData(c.el, 'aside', phone ? '1' : null);
            setData(ne, 'join', phone ? null : at.join === 'r' ? 'l' : 'r');
            setVis(c.el, 'visible');
            setVis(ne, 'visible');
            // leader to the sheet that stays (phone: to the note in its spot)
            const tx = phone ? at.note.x : at.sheet.x,
              ty = phone ? at.note.y : at.sheet.y,
              tw = phone ? nz.w : c.w,
              th = phone ? nz.h : c.h;
            const px = Math.min(Math.max(c.ax, tx + 10), tx + tw - 10),
              py = Math.min(Math.max(c.ay, ty + 12), ty + th - 12);
            paths.push(
              `M${c.ax.toFixed(1)} ${c.ay.toFixed(1)}L${px.toFixed(1)} ${py.toFixed(1)}`,
              `M${c.ax.toFixed(1)} ${c.ay.toFixed(1)}m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0`,
            );
            if (!getState().loaded[c.id]) void ensureLoaded(c.id);
            continue;
          }
        }
        setData(c.el, 'join', null);
        setData(c.el, 'aside', null);
        const prev = sides.current.get(c.id);
        const order = prev ? [prev, ...SIDES.filter((x) => x !== prev)] : SIDES;
        let hit: { x: number; y: number; side: Side } | null = null;
        // first beside the model, clear of every model; then right next to the dot
        for (const pass of [0, 1]) {
          const off = pass === 0 ? c.r * 0.85 + 14 : 14;
          for (const side of order) {
            let x =
              side === 'right' ? c.ax + off : side === 'left' ? c.ax - off - c.w : c.ax - c.w / 2;
            let y = side === 'below' ? c.ay + off : side === 'above' ? c.ay - off - c.h : c.ay - 18;
            if (side === 'right' || side === 'left') y = Math.min(Math.max(y, S.t), S.b - c.h);
            else x = Math.min(Math.max(x, S.l), S.r - c.w);
            if (x < S.l || x + c.w > S.r || y < S.t || y + c.h > S.b) continue;
            const r: [number, number, number, number] = [x - 6, y - 6, x + c.w + 6, y + c.h + 6];
            if (rects.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]))
              continue;
            // never cover a place dot; on the first pass, no model either
            if (rings.some((q) => (pass === 0 ? cover(r, q) : cover(r, { ...q, r: 6 })))) continue;
            hit = { x, y, side };
            break;
          }
          if (hit) break;
        }
        if (!hit && busy(c.el)) {
          // no free room: it stays on screen near its place anyway (over other sheets, never under the buttons)
          const hud = hud0;
          const cx2 = (x: number) => Math.min(Math.max(x, S.l), S.r - c.w);
          const cy2 = (y: number) => Math.min(Math.max(y, S.t), S.b - c.h);
          const tries = [
            [cx2(c.ax - c.w / 2), cy2(c.ay + 14)],
            [cx2(c.ax - c.w / 2), cy2(c.ay - 14 - c.h)],
            [S.l, cy2(c.ay - c.h / 2)],
            [S.l, S.t],
          ] as const;
          const free = tries.find(([x, y]) => !hud.some((q) => x - 6 < q[2] && x + c.w + 6 > q[0] && y - 6 < q[3] && y + c.h + 6 > q[1]));
          const [x, y] = free ?? tries[0];
          hit = { x, y, side: 'below' };
        }
        if (!hit) {
          setVis(c.el, 'hidden');
          continue;
        }
        sides.current.set(c.id, hit.side);
        rects.push([hit.x - 6, hit.y - 6, hit.x + c.w + 6, hit.y + c.h + 6]);
        shown.push(c.id);
        writeTf(c.el, hit.x, hit.y);
        setVis(c.el, 'visible');
        // leader: from the place dot to the nearest point of the sheet
        const px = Math.min(Math.max(c.ax, hit.x + 10), hit.x + c.w - 10),
          py = Math.min(Math.max(c.ay, hit.y + 12), hit.y + c.h - 12);
        paths.push(
          `M${c.ax.toFixed(1)} ${c.ay.toFixed(1)}L${px.toFixed(1)} ${py.toFixed(1)}`,
          `M${c.ax.toFixed(1)} ${c.ay.toFixed(1)}m-3.5 0a3.5 3.5 0 1 0 7 0a3.5 3.5 0 1 0-7 0`,
        );
        if (!getState().loaded[c.id]) void ensureLoaded(c.id);
      }
      if (ne && phone) setVis(ne, 'visible'); // the bottom sheet stays, wherever the map goes
      else if (ne && !notePlaced) {
        setVis(ne, 'hidden');
        // its place left the screen (or has no room at all): the note closes
        if (nt && noteSeen.current === nt.itemId && !world.rig.flying) {
          noteSeen.current = null;
          closeRef.current();
        }
      }
      world.setLabelHidden(shown, rects.slice(hud0.length));
      const svg = lines.current;
      if (svg) {
        const ps = svg.querySelectorAll('path');
        const d0 = paths.filter((_, i) => i % 2 === 0).join(''),
          d1 = paths.filter((_, i) => i % 2 === 1).join('');
        if (ps[0] && ps[0].getAttribute('d') !== d0) ps[0].setAttribute('d', d0);
        if (ps[1] && ps[1].getAttribute('d') !== d1) ps[1].setAttribute('d', d1);
      }
    };
    tick();
    return () => {
      cancelAnimationFrame(raf);
      world.setLabelHidden([]);
    };
  }, [world, ids, phone]);

  if (!ids.length) return null;
  const bindNote = (el: HTMLElement | null) => {
    const old = noteEl.current;
    if (old && old !== el) {
      ro.unobserve(old);
      sizes.current.delete(old);
    }
    if (el && old !== el) ro.observe(el);
    noteEl.current = el;
  };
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
          bind={bindOf(id)}
          onOpen={onOpen}
          onMove={onMove}
          onAdd={onAdd}
          openItem={note?.placeId === id ? note.itemId : null}
          // a drag re-renders only the sheets it touches (the one it started in, the one it is over)
          drag={drag && (drag.place === id || drag.over === id || (!!drag.over && s.nodes[drag.over]?.parentId === id)) ? drag : null}
          setDrag={setDrag}
        />
      ))}
      {note && ids.includes(note.placeId) && (
        <NoteSheet
          key={note.placeId}
          placeId={note.placeId}
          itemId={note.itemId}
          phone={phone}
          onClose={onCloseNote}
          bind={bindNote}
          focus={note.att ?? null}
        />
      )}
      {drag?.live && <LinkDragLayer drag={drag} world={world} phone={phone} />}
    </div>
  );
}

// ---------- one sheet ----------
/** PHONE: how long a finger holds a row still before it lifts. */
const HOLD_MS = 350;
const isDoneTask = (n: Node) => n.kind === 'task' && n.status === 'done';
const ordered = (items: Node[]) => [
  ...items.filter((n) => !(n.kind === 'task' && n.status === 'done')),
  ...items.filter((n) => n.kind === 'task' && n.status === 'done'),
];

const PlaceSheet = memo(function PlaceSheet({
  id,
  phone,
  bind,
  onOpen,
  onMove,
  onAdd,
  openItem,
  drag,
  setDrag,
}: {
  id: string;
  phone: boolean;
  bind: (el: HTMLElement | null) => void;
  onOpen: SheetsProps['onOpen'];
  onMove: SheetsProps['onMove'];
  onAdd?: SheetsProps['onAdd'];
  openItem: string | null;
  drag: Drag | null;
  setDrag: (d: Drag | null) => void;
}) {
  const s = useStore();
  const p = s.places[id];
  const items = ordered(orderedItems(s, id));
  // PHONE PASS: the add box and its text outlive remounts (zoom, live data) and taps outside (drafts.ts)
  const [adding, setAdding] = useDraft(`sheet-add:${id}`, false);
  const [draft, setDraft] = useDraft(`sheet-text:${id}`, '');
  const [kind, setKind] = useDraft<'note' | 'task'>(`sheet-kind:${id}`, 'note');
  useDismiss(() => setAdding(false), adding);
  // PHONE PASS: a list that can scroll keeps its own one-finger scroll; otherwise a drag on the sheet pans the map
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.classList.toggle('can-scroll', el.scrollHeight > el.clientHeight + 1));
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  });
  // UI4 #9: edit a row's title in place
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const pulse = usePulse(); // UI4 #11: the row an approve just added
  // done tasks leave the list (a just-checked one fades out first); "Show done" brings them back
  const [showDone, setShowDone] = useState(false);
  const [leaving, setLeaving] = useState<Record<string, true>>({});
  const check = (nid: string, done: boolean) => {
    patchItem(nid, { status: done ? 'open' : 'done' });
    if (done) return;
    setLeaving((m) => ({ ...m, [nid]: true }));
    setTimeout(
      () =>
        setLeaving((m) => {
          const n = { ...m };
          delete n[nid];
          return n;
        }),
      1300,
    );
  };
  const touch = useRef(false);
  // PHONE: press and hold a row (still, ~350 ms) lifts it; then drag to reorder it in this list, or onto
  // another row, a sheet or a place to link them. A tap still opens it; a swipe still scrolls or pans.
  const hold = useRef<{ id: number; timer: ReturnType<typeof setTimeout>; off: () => void } | null>(null);
  const lifted = useRef(false); // the click that ends a lift must not open the row
  const unblock = useRef<(() => void) | null>(null);
  const clearHold = () => {
    const h = hold.current;
    hold.current = null;
    if (!h) return;
    clearTimeout(h.timer);
    h.off();
  };
  const endDrag = useCallback(() => {
    unblock.current?.();
    unblock.current = null;
    setDrag(null);
  }, [setDrag]);
  // a dragged row near (or past) its list's top or bottom edge scrolls the list
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const dragging = !!drag && drag.place === id && drag.live;
  useEffect(() => {
    if (!dragging) return;
    let raf = 0;
    const step = () => {
      raf = requestAnimationFrame(step);
      const d = dragRef.current, el = listRef.current, sec = el?.closest('.msheet');
      // not before the row has moved (a row lifted near the edge doesn't scroll away under the finger)
      if (!d || !el || !sec || Math.hypot(d.x - d.x0, d.y - d.y0) < 14) return;
      const b = sec.getBoundingClientRect();
      if (d.x < b.left || d.x > b.right || d.y < b.top || d.y > b.bottom + 30) return;
      const r = el.getBoundingClientRect();
      const v = edgeScroll(d.y, r.top, r.bottom);
      if (!v) return;
      const before = el.scrollTop;
      el.scrollTop += v;
      if (el.scrollTop === before) return;
      const gap = reorderTarget(d.x, d.y, d.item, id);
      setDrag({ ...d, gap, over: gap ? null : d.over });
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [dragging, id, setDrag]);
  useEffect(
    () => () => {
      if (hold.current) {
        clearTimeout(hold.current.timer);
        hold.current.off();
      }
      unblock.current?.();
    },
    [],
  );
  const linkCount = (nid: string) =>
    Object.values(s.links).filter((l) => !l.deletedAt && (l.src === nid || l.dst === nid)).length;
  if (!p) return null;
  const isDone = isDoneTask;
  const doneCount = items.filter(isDone).length;
  const shown = items.filter((n) => !isDone(n) || showDone || leaving[n.id] || openItem === n.id);
  const open = items.filter((n) => n.kind === 'task' && n.status !== 'done').length;
  const notes = items.filter((n) => n.kind !== 'task').length;
  const meta = [
    open ? `${open} ${open === 1 ? 'task' : 'tasks'}` : '',
    notes ? `${notes} ${notes === 1 ? 'note' : 'notes'}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const save = () => {
    const t = draft.trim();
    if (!t) return setAdding(false);
    createItem({ placeId: id, kind, title: t });
    setDraft('');
  };

  const lift = (pid: number, item: string, row: HTMLElement, x: number, y: number) => {
    hold.current?.off();
    hold.current = null;
    claimTouch(pid); // the map lets go of this finger
    try {
      row.setPointerCapture(pid);
    } catch {
      /* the finger is already gone */
    }
    // nothing scrolls while a row is lifted (the list, the page)
    const block = (ev: TouchEvent) => ev.cancelable && ev.preventDefault();
    document.addEventListener('touchmove', block, { passive: false });
    unblock.current = () => document.removeEventListener('touchmove', block);
    lifted.current = true;
    haptic('pickup'); // Android; on iPhone code can't tick (a platform limit)
    setDrag({ item, place: id, x0: x, y0: y, x, y, live: true, over: null, gap: null, touch: true });
  };

  // a row: click opens it in the note sheet; a drag (mouse) or a press and hold (finger) moves or links it
  const down = (e: RPE, item: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button.cb, input, .sh-acts, .sh-edit')) return;
    touch.current = e.pointerType === 'touch';
    lifted.current = false;
    if (touch.current) {
      if (!e.isPrimary || editing === item) return;
      clearHold();
      const row = e.currentTarget as HTMLElement;
      const { pointerId, clientX, clientY } = e;
      // watched from the window (capture): the map may be following this finger, and then the row gets no moves
      const watch = (ev: PointerEvent) => {
        // a second finger anywhere: it's a pinch, not a hold (the map keeps both fingers)
        if (ev.type === 'pointerdown') return ev.pointerId !== pointerId && clearHold();
        if (ev.pointerId !== pointerId) return;
        if (ev.type !== 'pointermove' || Math.hypot(ev.clientX - clientX, ev.clientY - clientY) > 8) clearHold();
      };
      const kinds = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'];
      for (const t of kinds) addEventListener(t, watch as EventListener, true);
      const off = () => {
        for (const t of kinds) removeEventListener(t, watch as EventListener, true);
      };
      hold.current = { id: pointerId, off, timer: setTimeout(() => lift(pointerId, item, row, clientX, clientY), HOLD_MS) };
      return;
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({
      item,
      place: id,
      x0: e.clientX,
      y0: e.clientY,
      x: e.clientX,
      y: e.clientY,
      live: false,
      over: null,
    });
  };
  const move = (e: RPE) => {
    if (!drag || drag.place !== id) return;
    const live = drag.live || Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) > 6;
    const gap = live ? reorderTarget(e.clientX, e.clientY, drag.item, id) : null;
    setDrag({
      ...drag,
      x: e.clientX,
      y: e.clientY,
      live,
      gap,
      over: live && !gap ? dropTarget(e.clientX, e.clientY, drag.item) : null,
    });
  };
  const up = (e: RPE, item: string) => {
    if (hold.current?.id === e.pointerId) clearHold();
    if (!drag || drag.place !== id) return;
    if (!drag.live) {
      if (!(e.target as HTMLElement).closest('button.cb, .sh-acts')) onOpen(id, item);
    } else if (drag.gap) {
      const list = items.filter((n) => !isDone(n)).map((n) => ({ id: n.id, sort: n.sort }));
      const sort = reorderSort(list, drag.item, drag.gap.before);
      if (sort !== null) reorderItem(drag.item, sort);
    } else if (drag.over) {
      const a = getState().nodes[drag.item]?.title ?? '';
      const b = getState().nodes[drag.over]?.title ?? placeName(drag.over);
      toast(
        connectNodes(drag.item, drag.over)
          ? `Linked “${a}” and “${b}”`
          : `“${a}” and “${b}” are already linked`,
      );
    }
    endDrag();
  };

  return (
    <section
      ref={bind}
      className={`msheet${drag?.over === id ? ' over' : ''}${pulse === id ? ' ui4-pulse' : ''}`}
      data-place={id}
      aria-label={p.name}
      style={{ visibility: 'hidden' }}
    >
      <header className="sh-head" data-target={id}>
        <span className="sh-t">{p.name}</span>
        <span className="sh-m">{meta}</span>
        {!phone && (
          <Tap
            className="sh-ib"
            aria-label={`Move ${p.name}`}
            title={
              p.kind === 'place'
                ? 'Move (or drag the name)'
                : `Move the whole ${p.kind} (or drag the name)`
            }
            onClick={() => onMove(id)}
          >
            <Icon.move />
          </Tap>
        )}
        <Tap
          className="sh-ib"
          aria-label={`More for ${p.name}`}
          title="Add, location, rename, move, connect, delete"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const el = e.currentTarget;
            openMenu(
              r.left,
              r.bottom + 4,
              placeMenuItems(id, {
                rename: () => renameAtSheet(id),
                move: () => onMove(id),
                add: () => (onAdd ? onAdd(id) : setAdding(true)),
                connect: () => pickerAt('connect', id, el),
                el,
              }),
              p.name,
            );
          }}
        >
          <Icon4.more />
        </Tap>
      </header>
      {p.placeholder && <p className="sh-cap">Model coming on the next agent run</p>}
      <Locations nodeId={id} compact />
      <div className="sh-list" ref={listRef}>
        {shown.length === 0 && !doneCount && !adding && (
          <p className="sh-empty">{s.loaded[id] ? 'Nothing here yet.' : 'Loading…'}</p>
        )}
        {shown.map((n) => {
          const task = n.kind === 'task',
            done = n.status === 'done';
          const sub = task ? '' : snippet(n.bodyMd);
          const due = task && !done ? rowDue(n) : null;
          const lc = linkCount(n.id);
          return (
            <div
              key={n.id}
              className={`sh-row${task ? ' task' : ''}${done ? ' done' : ''}${openItem === n.id ? ' cur' : ''}${drag?.over === n.id ? ' over' : ''}${drag?.item === n.id && drag.live ? (drag.touch ? ' from lifted' : ' from') : ''}${pulse === n.id ? ' ui4-pulse' : ''}${done && leaving[n.id] && !showDone ? ' leaving' : ''}`}
              data-item={n.id}
              onPointerDown={(e) => down(e, n.id)}
              onPointerMove={move}
              onPointerUp={(e) => up(e, n.id)}
              onPointerCancel={() => {
                clearHold();
                if (drag?.place === id) endDrag();
              }}
              onClick={(e) => {
                if (lifted.current) return void (lifted.current = false);
                if (touch.current && !(e.target as HTMLElement).closest('button.cb, .sh-acts')) onOpen(id, n.id);
              }}
              onContextMenu={(e) => touch.current && e.preventDefault()}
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
              aria-current={openItem === n.id ? 'true' : undefined}
              title={
                phone
                  ? n.title
                  : `${n.title}\nClick to open · drag to reorder or link · F2 rename · Del delete`
              }
            >
              {task ? (
                <Tap
                  className="cb"
                  aria-label={done ? `Mark “${n.title}” open` : `Mark “${n.title}” done`}
                  onClick={() => check(n.id, done)}
                >
                  {done && <Icon.check />}
                </Tap>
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
                    if (save && editText.trim() && editText.trim() !== n.title)
                      patchItem(n.id, { title: editText.trim() });
                    setEditing(null);
                  }}
                />
              ) : (
                <span className="sh-tx">
                  <span className="sh-tt">{n.title}</span>
                  {sub && <span className="sh-sub">{sub}</span>}
                </span>
              )}
              {due && editing !== n.id && (
                <span className={`sh-due${due.late ? ' late' : ''}`} title={due.late ? 'Overdue' : undefined}>
                  {due.text}
                  {!!n.reminders?.length && (
                    <span role="img" aria-label={n.reminders.length === 1 ? '1 alert' : `${n.reminders.length} alerts`}>
                      <BellIcon />
                    </span>
                  )}
                </span>
              )}
              {!phone && editing !== n.id && (
                <span className="sh-acts">
                  <Tap
                    aria-label={`Edit “${n.title}”`}
                    title="Rename (F2)"
                    onClick={() => {
                      setEditing(n.id);
                      setEditText(n.title);
                    }}
                  >
                    <Icon4.pencil />
                  </Tap>
                  <Tap
                    aria-label={`Delete “${n.title}”`}
                    title="Delete (Del)"
                    onClick={() => removeItem(n.id)}
                  >
                    <Icon.trash />
                  </Tap>
                </span>
              )}
              {(s.attachCounts[n.id] ?? 0) > 0 && (
                <span
                  className="sh-clip"
                  title={`${s.attachCounts[n.id]} ${s.attachCounts[n.id] === 1 ? 'file' : 'files'} attached`}
                >
                  <Icon6.clip />
                  {s.attachCounts[n.id]! > 1 ? s.attachCounts[n.id] : ''}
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
        {drag?.place === id && drag.gap && <GapLine list={listRef} y={drag.gap.y} />}
        {doneCount > 0 && (
          <Tap className="sh-done" onClick={() => setShowDone(!showDone)}>
            {showDone ? 'Hide done' : `Show ${doneCount} done`}
          </Tap>
        )}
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
          <div className="sh-add-bar">
            <div className="seg mini two" role="tablist" aria-label="Kind">
              <span
                className="thumb"
                style={{ transform: `translateX(${kind === 'note' ? 0 : 100}%)` }}
              />
              <Tap
                type="button"
                role="tab"
                aria-selected={kind === 'note'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setKind('note')}
              >
                Note
              </Tap>
              <Tap
                type="button"
                role="tab"
                aria-selected={kind === 'task'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setKind('task')}
              >
                Task
              </Tap>
            </div>
            <Tap
              type="button"
              className="sh-add-cancel"
              aria-label="Cancel"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setAdding(false);
                setDraft('');
              }}
            >
              Cancel
            </Tap>
            <Tap
              type="submit"
              className="sh-add-save"
              disabled={!draft.trim()}
              onMouseDown={(e) => e.preventDefault()}
            >
              Save
            </Tap>
          </div>
        </form>
      ) : (
        <Tap className="sh-add" onClick={() => setAdding(true)}>
          <Icon.plus />
          Add
          {draft.trim() && <span className="sh-draft">Draft</span>}
        </Tap>
      )}
    </section>
  );
});

/** Where a dragged row would land in its list (a line between two rows). */
function GapLine({ list, y }: { list: RefObject<HTMLDivElement | null>; y: number }) {
  const el = list.current;
  const top = el ? y - el.getBoundingClientRect().top + el.scrollTop : 0;
  return <div className="sh-gap" aria-hidden="true" style={{ transform: `translate3d(0,${Math.round(top - 1)}px,0)` }} />;
}

/** UI4 #9: a row's title, edited in place. Enter or a click away saves, Esc or ✕ cancels. */
function RowEdit({
  value,
  onChange,
  label,
  onDone,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  onDone: (save: boolean) => void;
}) {
  const finished = useRef(false);
  const done = (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    onDone(save);
  };
  return (
    <span
      className="sh-edit"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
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
        enterKeyHint="done"
      />
      <Tap
        className="sh-edit-ok"
        aria-label="Save edit"
        title="Save (Enter)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => done(true)}
      >
        <Icon.check />
      </Tap>
      <Tap
        className="sh-edit-x"
        aria-label="Cancel edit"
        title="Cancel (Esc)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => done(false)}
      >
        <Icon.x />
      </Tap>
    </span>
  );
}

/** Writes a sheet's visibility only when it changes (ui4-world perf). */
function setVis(el: HTMLElement, v: 'hidden' | 'visible') {
  if (el.style.visibility !== v) el.style.visibility = v;
}

// ---------- UI6: placement helpers ----------

/** HUD buttons in-map sheets keep clear of (phone: settings bottom-left, zoom bottom-right). Read once per resize. */
let hudCache: { key: string; rects: Rect[] } | null = null;
function hudRects(phone: boolean): Rect[] {
  const key = `${phone}|${innerWidth}x${innerHeight}`;
  if (hudCache?.key === key) return hudCache.rects;
  const rects: Rect[] = [];
  if (phone) {
    // where they rest (measured without the lift they may have from an open bottom sheet)
    const lift = hudLift() ?? 0;
    for (const sel of ['.settings > .sq', '.zoom', '.compass', '.undo-bar']) {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      if (r && r.width) rects.push([r.left - 8, r.top - 8 + lift, r.right + 8, r.bottom + 8 + lift]);
    }
  }
  // only cache once the HUD is laid out
  if (!phone || rects.length) hudCache = { key, rects };
  return rects;
}

/** The HUD rects right now: riding up with the phone's bottom sheet, or none while it hides them. */
function hudNow(phone: boolean): Rect[] {
  const rest = hudRects(phone);
  if (!phone) return rest;
  const lift = hudLift();
  if (lift === null) return [];
  return lift ? rest.map(([l, t, r, b]) => [l, t - lift, r, b - lift] as Rect) : rest;
}

function writeTf(el: HTMLElement, x: number, y: number) {
  const tf = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
  if (el.dataset.tf !== tf) {
    el.dataset.tf = tf;
    el.style.transform = tf;
  }
}
/** Layout state lives in data attributes written per frame (never in React's className). */
function setData(el: HTMLElement, k: string, v: string | null) {
  if (v === null) {
    if (k in el.dataset) delete el.dataset[k];
  } else if (el.dataset[k] !== v) el.dataset[k] = v;
}
