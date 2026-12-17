// REMINDERS S4: a task's due block, like the iPhone Calendar's event editor: Due (date and time buttons that open
// the system pickers), All-day, Alert, Second Alert, Remove due date, and a line to turn notifications on.
//
//   <DueEditor node={task} phone={phone} />   the whole block; it reads and writes the task through the store
//                                             (undoable), so any screen can show it (the note sheet, a To do row)
//   <AlertRows … />                           just the two alert rows (Settings → Default alerts)
//   <PickerPill … />                          one gray date or time button
//   <RowDue node={task} />                    a list row's "Today 5 PM" with its bell
import { useEffect, useState, type ReactNode } from 'react';
import { DEFAULT_ALL_DAY_TIME, DEFAULT_REMINDERS, fireAt } from '@atlas/core/due';
import type { Node } from '@atlas/core/api';
import { useHapticsOn } from '../../haptics';
import { notificationsHelp, thisDevice } from '../../notifications';
import { Icon } from '../icons';
import { Tap } from '../HapticTap';
import { setDue, toast, useStore } from '../store';
import { AlertMenu, CustomAlert } from './Popups';
import { NO_DUE, alertText, clockText, dateValue, dayText, dueOf, goodDate, goodTime, lastTime, momentText, rememberTime, rowDue, timeValue, toAllDay, toTimed, withAlert, withDate, withTime, type Due } from './model';
import { turnOnPush, usePush } from './push';

/** `switch` isn't in React's attribute list. */
const SWITCH = { switch: '' } as Record<string, string>;

const BellIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}>
    <path d="M4 11.4V7.3a4 4 0 0 1 8 0v4.1l1.2 1.3H2.8zM6.5 14.2a1.6 1.6 0 0 0 3 0" />
  </svg>
);
const UpDown = () => (
  <svg className="ud" viewBox="0 0 9 14" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}>
    <path d="M1.5 5L4.5 2l3 3M1.5 9l3 3 3-3" />
  </svg>
);

/* ------------------------------------------------------------------ small parts */

/**
 * A gray button with the date or time on it. The system's own field lies over it, so a tap opens the system picker
 * (on iPhone only a tap on the field itself does). With a mouse the field shows while it is being edited, so it can
 * also be typed into.
 */
export function PickerPill({ type, value, text, label, onPick, onClear }: { type: 'date' | 'time'; value: string; text: string; label: string; onPick: (v: string) => void; onClear?: () => void }) {
  // what is in the field while it is not a whole value yet (a year half typed); null: follow `value`
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [value]);
  return (
    <label className="due-pill">
      <span className="t" aria-hidden="true">
        {text}
      </span>
      <input
        type={type}
        value={draft ?? value}
        max={type === 'date' ? '2999-12-31' : undefined}
        aria-label={label}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (type === 'date' ? goodDate(v) : goodTime(v)) {
            if (v !== value) onPick(v);
          } else if (!v && !e.target.validity.badInput) onClear?.(); // the picker's own Clear, not a half-typed date
        }}
        onBlur={() => setDraft(null)}
        onClick={(e) => {
          if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return; // a finger's tap opens it by itself
          try {
            e.currentTarget.showPicker();
          } catch {
            /* this browser has no picker for it: typing works */
          }
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          e.currentTarget.blur();
        }}
      />
    </label>
  );
}

/** A small ⓘ that shows one line of help under its row. */
export function InfoLine({ tip, children }: { tip?: string; children: (button: ReactNode) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = tip ? (
    <Tap type="button" className="due-info" aria-label="More about this" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon.info />
    </Tap>
  ) : null;
  return (
    <>
      {children(button)}
      {tip && open && <p className="due-tip">{tip}</p>}
    </>
  );
}

/** Alert and Second Alert. Second Alert shows once Alert is set; the closer one is always Alert. */
export function AlertRows({ value, allDay, allDayTime, due, phone, onChange }: { value: number[]; allDay: boolean; allDayTime: string; due: Due | null; phone: boolean; onChange: (v: number[]) => void }) {
  const tz = useStore().settings?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [open, setOpen] = useState<{ slot: number; anchor: HTMLElement; custom: boolean } | null>(null);
  const arrives = (m: number) => (due?.dueAt ? fireAt(due.dueAt, allDay, m, tz, allDayTime) : null);
  const over = (m: number) => {
    const t = arrives(m);
    return !!t && t.getTime() <= Date.now();
  };
  const pick = (slot: number, m: number | null) => {
    setOpen(null);
    const next = withAlert(value, slot, m);
    if (next.join() !== value.join()) onChange(next);
  };
  const rows = ['Alert', ...(value.length ? ['Second Alert'] : [])];
  const cur = open ? (value[open.slot] ?? null) : null;
  return (
    <>
      {rows.map((label, slot) => (
        <Tap
          key={label}
          type="button"
          className={`due-row due-pick${open?.slot === slot ? ' open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={open?.slot === slot}
          onClick={(e) => setOpen({ slot, anchor: e.currentTarget, custom: false })}
        >
          <span className="l">{label}</span>
          <span className="v">
            <span>{alertText(value[slot], allDay, allDayTime)}</span>
            <UpDown />
          </span>
        </Tap>
      ))}
      {open && !open.custom && (
        <AlertMenu
          anchor={open.anchor}
          label={rows[open.slot] ?? 'Alert'}
          value={cur}
          allDay={allDay}
          allDayTime={allDayTime}
          passed={over}
          onPick={(m) => pick(open.slot, m)}
          onCustom={() => setOpen({ ...open, custom: true })}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.custom && (
        <CustomAlert
          anchor={open.anchor}
          phone={phone}
          allDay={allDay}
          value={cur}
          preview={(m) => {
            const t = arrives(m);
            if (!t) return { text: `${alertText(m, false, allDayTime)} the due time`, passed: false };
            return over(m) ? { text: 'That time has passed', passed: true } : { text: momentText(t), passed: false };
          }}
          onDone={(m) => pick(open.slot, m)}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** Under the alerts while this device would not show them: what is off, and the button that turns it on. */
export function PushHint() {
  const state = usePush();
  const [busy, setBusy] = useState(false);
  const device = thisDevice().replace('This', 'this');
  if (state === 'off')
    return (
      <p className="due-hint">
        Notifications are off on {device} ·{' '}
        <Tap
          type="button"
          className="due-link"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            // straight from the tap: iOS only asks for permission inside one
            turnOnPush()
              .then(
                (s) => s === 'on' && toast('Notifications on'),
                () => toast('Couldn’t turn on notifications. Try again', { tone: 'error' }),
              )
              .finally(() => setBusy(false));
          }}
        >
          Turn on
        </Tap>
      </p>
    );
  if (state === 'install' || state === 'blocked')
    return (
      <InfoLine tip={notificationsHelp(state)}>
        {(info) => (
          <p className="due-hint">
            {state === 'install' ? 'Add Atlas to your Home Screen to get notifications' : `Notifications are blocked on ${device}`}
            {info}
          </p>
        )}
      </InfoLine>
    );
  return null;
}

/** An open task's due in a list row: "Today 5 PM" and a bell when it has alerts (with how many: `count`), red once it is late. */
export function RowDue({ node, count = false }: { node: Node; count?: boolean }) {
  const due = node.kind === 'task' && node.status !== 'done' ? rowDue(node) : null;
  if (!due) return null;
  const alerts = node.reminders?.length ?? 0;
  return (
    <span className={`sh-due${due.late ? ' late' : ''}`} title={due.late ? 'Overdue' : undefined}>
      {due.text}
      {alerts > 0 && (
        <span role="img" aria-label={alerts === 1 ? '1 alert' : `${alerts} alerts`}>
          <BellIcon />
          {count && <b className="n">{alerts}</b>}
        </span>
      )}
    </span>
  );
}

/** Open / Done, as a small button. */
export function StatusPill({ node, onToggle }: { node: Node; onToggle: (next: 'open' | 'done') => void }) {
  const done = node.status === 'done';
  return (
    <Tap className={`ns-status${done ? ' done' : ''}`} aria-pressed={done} onClick={() => onToggle(done ? 'open' : 'done')} title={done ? 'Mark open' : 'Mark done'}>
      <span className="cb">{done && <Icon.check />}</span>
      {done ? 'Done' : 'Open'}
    </Tap>
  );
}

/* ------------------------------------------------------------------ the block */

export function DueEditor({ node, phone }: { node: Node; phone: boolean }) {
  const { settings } = useStore();
  const haptics = useHapticsOn();
  const due = dueOf(node);
  const allDayTime = settings?.allDayReminderTime ?? DEFAULT_ALL_DAY_TIME;
  const name = `“${node.title}”`;
  // a picker sends every value it passes through: those are one undo step
  const save = (next: Due, label: string, key?: string) => setDue(node.id, next, label, key);
  const clear = () => save(NO_DUE, `remove the due date of ${name}`);
  return (
    <div className="due" role="group" aria-label="Due date and alerts">
      <div className="due-row">
        <span className="l">Due</span>
        <span className="v">
          <PickerPill
            type="date"
            label="Due date"
            value={dateValue(due.dueAt)}
            text={due.dueAt ? dayText(due.dueAt) : 'Add date'}
            onPick={(v) => save(withDate(due, v, settings?.defaultReminders ?? DEFAULT_REMINDERS), `${due.dueAt ? 'change' : 'set'} the due date of ${name}`, 'date')}
            onClear={due.dueAt ? clear : undefined}
          />
          {due.dueAt && !due.dueAllDay && <PickerPill type="time" label="Due time" value={timeValue(due.dueAt)} text={clockText(timeValue(due.dueAt))} onPick={(v) => save(withTime(due, v), `change the due time of ${name}`, 'time')} />}
        </span>
      </div>
      {due.dueAt && (
        <>
          <label className="due-row">
            <span className="l">All-day</span>
            <input
              type="checkbox"
              role="switch"
              className="sw"
              {...(haptics ? SWITCH : {})}
              checked={due.dueAllDay}
              onChange={(e) => {
                if (!e.target.checked) return save(toTimed(due, lastTime(node.id)), `give ${name} a due time`);
                rememberTime(node.id, due);
                save(toAllDay(due), `make ${name} all-day`);
              }}
            />
          </label>
          <AlertRows value={due.reminders} allDay={due.dueAllDay} allDayTime={allDayTime} due={due} phone={phone} onChange={(reminders) => save({ ...due, reminders }, `change the alerts of ${name}`)} />
          <Tap type="button" className="due-row due-remove" onClick={clear}>
            Remove due date
          </Tap>
          {due.reminders.length > 0 && node.status !== 'done' && <PushHint />}
        </>
      )}
    </div>
  );
}
