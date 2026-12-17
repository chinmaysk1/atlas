// REMINDERS S5: the To do button (left of the inbox) and its list. Its badge counts the open tasks that are late or
// due today. The list opens By date (Overdue, Today, Tomorrow, Next 7 days, Later, No date); By place groups the
// tasks under their places, the place that would win room on the map first. A row: the checkbox marks it done
// (Undo in the toast and the Undo button), the title opens it on the map, the calendar button sets its due date and
// alerts (the same block as the note sheet). Keys: ↑ ↓ move, Space marks done, Enter opens, Esc closes.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as RKE } from 'react';
import { createPortal } from 'react-dom';
import type { Node } from '@atlas/core/api';
import { sheetScore, type NextDue } from '@atlas/core/due';
import { Icon } from '../icons';
import { Tap } from '../HapticTap';
import { CloseX } from '../ui4/CloseX';
import { usePresence } from '../ui4/presence';
import { DueEditor, PushHint, RowDue, StatusPill } from '../due/DueEditor';
import { placeAt, room, usePlaced } from '../due/Popups';
import { sheetFill } from '../sheetFill';
import { breadcrumb, checkTask, getState, placeName, useStore } from '../store';
import { badgeCount, byDate, byPlace, doneTasks, todoTasks, type Group, type Section } from './model';
import './todo.css';

/** The time, again every minute (sections and the badge move on as the day does). */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const t = setInterval(tick, 60_000);
    const back = () => document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
  return now;
}

/** How long a just-checked row stays (checked, struck through) before it leaves the list. */
const LEAVE_MS = 1300;

export function TodoButton({ phone, onOpen }: { phone: boolean; onOpen: (placeId: string, itemId: string) => void }) {
  const st = useStore();
  const now = useNow();
  const [open, setOpen] = useState(false);
  const shown = usePresence(open, 220).mounted;
  const [view, setView] = useState<'date' | 'place'>('date');
  const [showDone, setShowDone] = useState(false);
  const [leaving, setLeaving] = useState<Record<string, true>>({});
  const [due, setDue] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const tasks = useMemo(() => todoTasks(Object.values(st.nodes), (id) => !!st.places[id], now), [st.nodes, st.places, now]);
  const count = badgeCount(tasks, now);

  // a tap anywhere else closes it (not its own pop-ups, a toast's Undo or the Undo button); so does Esc
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest?.('.td-pop, .due-pop, .toasts, .undo-bar')) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.td-pop, .due-pop')) return;
      e.stopPropagation(); // not also "up a level" on the map
      setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      removeEventListener('keydown', key, true);
    };
  }, [open]);
  useEffect(() => {
    if (!open) setDue(null);
  }, [open]);

  const check = (t: Node) => {
    const done = t.status !== 'done';
    checkTask(t.id, done);
    setLeaving((m) => {
      const n = { ...m };
      delete n[t.id]; // checked again before it left: it stays, fully shown
      return done ? { ...n, [t.id]: true } : n;
    });
    if (!done) return;
    setTimeout(
      () =>
        setLeaving((m) => {
          const n = { ...m };
          delete n[t.id];
          return n;
        }),
      LEAVE_MS,
    );
  };
  const openTask = (t: Node) => {
    if (phone) setOpen(false); // the list covers the map on a phone
    onOpen(t.parentId!, t.id);
  };

  return (
    <div className={`todo${open ? ' open' : ''}`} ref={ref}>
      <Tap className="glass sq" aria-label="To do" title={count ? `To do: ${count} due today or late` : 'To do'} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon.list />
        {count > 0 && (
          <span className="badge" aria-hidden="true">
            {count}
          </span>
        )}
      </Tap>
      <div className="glass-strong panel" role="dialog" aria-label="To do" aria-hidden={!open}>
        {shown && (
          <TodoList
            tasks={tasks}
            now={now}
            ready={st.todoReady}
            phone={phone}
            view={view}
            setView={setView}
            showDone={showDone}
            setShowDone={setShowDone}
            leaving={leaving}
            onClose={() => setOpen(false)}
            onCheck={check}
            onOpen={openTask}
            onDue={(t, anchor) => setDue({ id: t.id, anchor })}
          />
        )}
      </div>
      {due && <DuePop id={due.id} anchor={due.anchor} phone={phone} onClose={() => setDue(null)} />}
    </div>
  );
}

interface ListProps {
  tasks: Node[];
  now: Date;
  ready: boolean;
  phone: boolean;
  view: 'date' | 'place';
  setView: (v: 'date' | 'place') => void;
  showDone: boolean;
  setShowDone: (v: boolean) => void;
  leaving: Record<string, true>;
  onClose: () => void;
  onCheck: (t: Node) => void;
  onOpen: (t: Node) => void;
  onDue: (t: Node, anchor: HTMLElement) => void;
}

function TodoList({ tasks, now, ready, phone, view, setView, showDone, setShowDone, leaving, onClose, onCheck, onOpen, onDue }: ListProps) {
  const ctx = { name: placeName, now };
  const tz = useStore().settings?.timeZone;
  // just-checked rows stay a moment where they were, then leave
  const live = tasks.filter((t) => t.status !== 'done' || leaving[t.id]);
  const asOpen = live.map((t) => (leaving[t.id] ? { ...t, status: 'open' as const } : t));
  const real = new Map(tasks.map((t) => [t.id, t]));
  const done = doneTasks(tasks).filter((t) => !leaving[t.id]);
  const anyAlerts = tasks.some((t) => t.status !== 'done' && t.dueAt && t.reminders?.length);
  const score = (placeId: string, open: Node[]) => {
    let next: NextDue | null = null;
    for (const t of open) if (t.dueAt && (!next || Date.parse(t.dueAt) < Date.parse(next.at as string))) next = { at: t.dueAt, allDay: !!t.dueAllDay };
    return sheetScore(sheetFill(getState(), placeId, now.getTime(), tz).total, next, now, tz);
  };
  const blocks: (Section | (Group & { key: string; title: string }))[] =
    view === 'date' ? byDate(asOpen, ctx) : byPlace(asOpen, ctx, score).map((g) => ({ ...g, key: g.placeId, title: placeName(g.placeId) }));

  const row = (t: Node, crumb: boolean) => <Row key={t.id} t={real.get(t.id) ?? t} crumb={crumb} phone={phone} leaving={!!leaving[t.id]} onCheck={onCheck} onOpen={onOpen} onDue={onDue} />;
  return (
    <>
      <div className="td-head">
        <h2>To do</h2>
        <CloseX onClick={onClose} />
      </div>
      <div className="seg two td-seg" role="tablist" aria-label="Order">
        <span className="thumb" style={{ transform: `translateX(${view === 'date' ? 0 : 100}%)` }} />
        <Tap role="tab" aria-selected={view === 'date'} onClick={() => setView('date')}>
          By date
        </Tap>
        <Tap role="tab" aria-selected={view === 'place'} onClick={() => setView('place')}>
          By place
        </Tap>
      </div>
      {anyAlerts && (
        <div className="td-hint">
          <PushHint />
        </div>
      )}
      <div className="td-list" onKeyDown={keys}>
        {!blocks.length && <p className="td-empty">{ready ? 'Nothing to do.' : 'Loading…'}</p>}
        {blocks.map((b) => (
          <section key={b.key} className="td-block" aria-label={b.title}>
            {'placeId' in b ? (
              <h3 className="td-sec">
                <b>{b.title}</b>
                {breadcrumb(b.placeId) && ` · ${breadcrumb(b.placeId)}`} · {b.tasks.length}
              </h3>
            ) : (
              <h3 className={`td-sec${b.key === 'late' ? ' late' : ''}`}>{b.title}</h3>
            )}
            <div role="list">{b.tasks.map((t) => row(t, view === 'date'))}</div>
          </section>
        ))}
        {showDone && done.length > 0 && (
          <section className="td-block" aria-label="Done">
            <h3 className="td-sec">Done</h3>
            <div role="list">{done.map((t) => row(t, true))}</div>
          </section>
        )}
        {done.length > 0 && (
          <Tap className="td-more" onClick={() => setShowDone(!showDone)}>
            {showDone ? 'Hide done' : `Show ${done.length} done`}
          </Tap>
        )}
      </div>
    </>
  );
}

/** ↑ ↓ move between rows, Space marks the focused one done (Enter opens it: the button's own click). */
function keys(e: RKE<HTMLDivElement>) {
  const el = e.target as HTMLElement;
  if (!el.classList.contains('td-open')) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('.td-open')];
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (step) {
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, all.indexOf(el) + step))]?.focus();
  } else if (e.key === ' ') {
    e.preventDefault();
    el.closest('.td-row')?.querySelector<HTMLElement>('.td-cb')?.click();
  }
}

function Row({ t, crumb, phone, leaving, onCheck, onOpen, onDue }: { t: Node; crumb: boolean; phone: boolean; leaving: boolean; onCheck: (t: Node) => void; onOpen: (t: Node) => void; onDue: (t: Node, anchor: HTMLElement) => void }) {
  const done = t.status === 'done';
  const place = crumb ? placeName(t.parentId!) : '';
  return (
    <div className={`td-row${done ? ' done' : ''}${leaving ? ' leaving' : ''}`} data-item={t.id} role="listitem">
      <Tap className="td-cb" aria-label={done ? `Mark “${t.title}” open` : `Mark “${t.title}” done`} onClick={() => onCheck(t)}>
        <span className="ring">{done && <Icon.check />}</span>
      </Tap>
      <Tap className="td-open" title={phone ? undefined : 'Open on the map (Enter) · Space marks it done'} onClick={() => onOpen(t)}>
        <span className="td-t">{t.title}</span>
        <span className="td-s">
          {place && <span className="td-pl">{place}</span>}
          {place && !done && t.dueAt && <span aria-hidden="true">·</span>}
          {!done && <RowDue node={t} count />}
          {!place && !t.dueAt && <span>No date</span>}
        </span>
      </Tap>
      {!done && (
        <Tap
          className="td-due"
          aria-label={t.dueAt ? `Due date and alerts of “${t.title}”` : `Add a due date to “${t.title}”`}
          title={t.dueAt ? 'Due date and alerts' : 'Add a due date'}
          onClick={(e) => onDue(t, e.currentTarget)}
        >
          <span className="ic">{t.dueAt ? <Icon.cal /> : <Icon.calPlus />}</span>
        </Tap>
      )}
    </div>
  );
}

/**
 * A row's due date and alerts: the same block as the note sheet, with Open / Done above it. A sheet from the bottom on
 * a phone, a small box at the row's calendar button on a computer. A tap outside, Done or Esc closes it.
 */
function DuePop({ id, anchor, phone, onClose }: { id: string; anchor: HTMLElement; phone: boolean; onClose: () => void }) {
  const node = useStore().nodes[id];
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const gone = !node || !!node.deletedAt;
  useEffect(() => {
    if (gone) close.current();
  }, [gone]);
  // in the part of the screen the keyboard leaves free (a date typed on a computer, iOS's pan), like the alert menus:
  // under the calendar button (or above it) on a computer, on the bottom edge on a phone; again when it grows
  const place = () => {
    const el = ref.current;
    if (!el) return;
    if (!phone) return placeAt(el, anchor);
    const v = room();
    el.style.bottom = `${Math.round(v.under)}px`;
    el.style.paddingBottom = `${v.safe + 12}px`;
    el.style.maxHeight = `${Math.round(v.hi - v.lo)}px`;
  };
  usePlaced(place, [phone, anchor]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || phone) return;
    const ro = new ResizeObserver(() => placeAt(el, anchor));
    ro.observe(el);
    return () => ro.disconnect();
  }, [phone, anchor]);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.due-pop')) return; // its own menu closes first
      const a = document.activeElement as HTMLElement | null;
      if (a?.matches('input') && ref.current?.contains(a)) return; // a date being typed: Esc leaves the field
      e.stopPropagation();
      close.current();
    };
    addEventListener('keydown', key, true);
    return () => {
      removeEventListener('keydown', key, true);
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
    };
  }, [anchor]);
  if (gone) return null;
  const host = document.querySelector('.map') ?? document.body;
  return createPortal(
    // a portal's React events still reach the list it came from (and the panel's tap-away): keep them here
    <div className="td-pop" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      <div className={`td-catch${phone ? ' veil' : ''}`} onClick={onClose} />
      <div ref={ref} className={phone ? 'td-box sheet' : 'td-box'} role="dialog" aria-label={`Due date and alerts of “${node.title}”`} tabIndex={-1}>
        {phone && <div className="td-grab" aria-hidden="true" />}
        <div className="td-due-h">
          <b>{node.title}</b>
          <Tap className="done" onClick={onClose}>
            Done
          </Tap>
        </div>
        <div className="td-st">
          <StatusPill node={node} onToggle={(s) => checkTask(node.id, s === 'done')} />
        </div>
        <DueEditor node={node} phone={phone} />
      </div>
    </div>,
    host,
  );
}
