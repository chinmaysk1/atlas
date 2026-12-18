import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type ImportStatus, type PushSubscriptionInfo, type SessionInfo } from '@atlas/core/api';
import { Tokens } from './Tokens';
import { atlas } from '../data/api';
import { ago } from '../data/time';
import type { Accents, PaletteId } from '../world/types';
import { Icon } from './icons';
import { CloseX } from './ui4/CloseX';
import { Appearance } from './ui4/Appearance';
import { hapticsEnabled, setHapticsEnabled, useHapticsOn } from '../haptics';
import { Tap } from './HapticTap';
import { notificationsHelp, otherDevices, sendTest, thisDevice, type PushState } from '../notifications';
import { AlertRows, InfoLine, PickerPill } from './due/DueEditor';
import { clockText, zoneText } from './due/model';
import { turnOffPush, turnOnPush, usePush } from './due/push';
import { toast, updateSettings, useStore } from './store';
import { RulesEntry, RulesPage } from './rules/RulesSettings';

const PRIMARY = ['#0a84ff', '#5e5ce6', '#30b0c7', '#ff375f', '#8e8e93'];
const SECONDARY = ['#34c759', '#00c7be', '#bf5af2', '#ff2d55', '#636366'];

function Swatches({ value, list, onChange, label }: { value: string; list: string[]; onChange: (c: string) => void; label: string }) {
  const custom = !list.includes(value.toLowerCase());
  return (
    <div className="sw-row" role="radiogroup" aria-label={label}>
      {list.map((c) => (
        <Tap key={c} className={`sw-dot${c === value.toLowerCase() ? ' on' : ''}`} style={{ background: c }} role="radio" aria-checked={c === value.toLowerCase()} aria-label={c} onClick={() => onChange(c)} />
      ))}
      <label className={`sw-dot custom${custom ? ' on' : ''}`} style={custom ? { background: value } : undefined} title="Custom">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} aria-label={`Custom ${label.toLowerCase()}`} />
      </label>
    </div>
  );
}

/** "Chrome on Windows" from a user-agent string. */
function deviceName(ua: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function Devices({ open }: { open: boolean }) {
  const [list, setList] = useState<SessionInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    atlas.listSessions().then(
      (r) => alive && (setList(r), setFailed(false)),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  const out = async (id: string) => {
    setList((l) => l && l.filter((x) => x.id !== id));
    try {
      await atlas.deleteSession(id);
    } catch {
      setFailed(true);
    }
  };
  return (
    <>
      <div className="pp-h">Signed-in devices</div>
      <div className="pp-devices">
        {failed && !list && <p className="why">Needs a connection.</p>}
        {list?.map((d) => (
          <div className="pp-dev" key={d.id}>
            <span className="tx">
              <span className="tt">{deviceName(d.userAgent)}</span>
              <span className="tc">{d.current ? 'This device' : `Last seen ${ago(d.lastSeenAt)}`}</span>
            </span>
            {!d.current && (
              <button className="btn sm" onClick={() => void out(d.id)}>
                Sign out
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function Password() {
  const [show, setShow] = useState(false);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== again) return setMsg({ ok: false, text: 'The new passwords don’t match.' });
    setBusy(true);
    setMsg(null);
    try {
      await atlas.changePassword({ currentPassword: cur, newPassword: next });
      setMsg({ ok: true, text: 'Password changed.' });
      setCur('');
      setNext('');
      setAgain('');
      setShow(false);
    } catch (err) {
      const e2 = err instanceof ApiError ? err : null;
      const text =
        e2?.code === 'invalid_credentials' || e2?.code === 'wrong_password'
          ? 'That current password isn’t right.'
          : (e2?.fields?.newPassword?.[0] ?? (e2?.isNetwork ? 'You’re offline.' : 'Couldn’t change it.'));
      setMsg({ ok: false, text });
    }
    setBusy(false);
  };
  return (
    <div className="pp-pw">
      {!show ? (
        <button className="btn" onClick={() => (setShow(true), setMsg(null))}>
          Change password
        </button>
      ) : (
        <form onSubmit={(e) => void submit(e)}>
          <input type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={cur} onChange={(e) => setCur(e.target.value)} required />
          <input type="password" autoComplete="new-password" placeholder="New password" aria-label="New password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={10} />
          <input type="password" autoComplete="new-password" placeholder="New password again" aria-label="New password again" value={again} onChange={(e) => setAgain(e.target.value)} required />
          <div className="row">
            <button type="button" className="btn" onClick={() => setShow(false)}>
              Cancel
            </button>
            <button className="btn pri" disabled={busy}>
              Save
            </button>
          </div>
        </form>
      )}
      {msg && (
        <p className={`pp-msg${msg.ok ? ' ok' : ''}`} role="status">
          {msg.text}
        </p>
      )}
    </div>
  );
}

/** UI6 #4: every shortcut, listed (each also has a visible button or menu item). */
const KEYS: [string, string, string][] = [
  ['Undo', 'Ctrl+Z', 'or the ↶ button'],
  ['Redo', 'Ctrl+Y · Ctrl+Shift+Z', 'or the ↷ button'],
  ['Rename the focused row', 'F2', 'or its pencil'],
  ['Delete the focused row', 'Del', 'or its trash can'],
  ['Open the focused row', 'Enter', 'or click it'],
  ['Close, cancel, go back', 'Esc', 'or ✕'],
  ['Zoom', 'Ctrl+scroll · pinch', 'or + / −'],
];
function Shortcuts() {
  return (
    <>
      <div className="pp-h keys-h">Shortcuts</div>
      <dl className="ui6-keys" aria-label="Keyboard shortcuts">
        {KEYS.map(([what, keys, alt]) => (
          <div key={what} className="ui6-key" title={alt}>
            <dt>{what}</dt>
            <dd>
              {keys.split(' · ').map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function ImportRow({ open }: { open: boolean }) {
  const [status, setStatus] = useState<ImportStatus>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    setFailed(false);
    atlas.importStatus().then((result) => {
      if (current) setStatus(result);
    }).catch(() => {
      if (current) setFailed(true);
    });
    return () => { current = false; };
  }, [open]);
  return (
    <section aria-label="Import">
      <div className="pp-h">Import</div>
      <div className="pp-account">
        <span className="t">{failed ? 'Import status unavailable' : status
          ? status.lastImportedAt ? `Last import ${ago(status.lastImportedAt)}` : 'No imports yet'
          : 'Loading import status…'}</span>
      </div>
      {status && !failed && <div className="pp-account">
        <span className="t">{status.received} {status.received === 1 ? 'chat memory' : 'chat memories'} received · {status.pending} waiting · {status.proposed} suggested</span>
      </div>}
    </section>
  );
}

/** `switch` isn't in React's attribute list. */
const SWITCH = { switch: '' } as Record<string, string>;

/** Haptics on this device (FREE-PLACEMENT phone feel): a switch, saved per device. */
function HapticsRow() {
  const [on, setOn] = useState(hapticsEnabled);
  return (
    <label className="pp-account pp-switch">
      <span className="t">
        Haptics
        <small>Little taps when you pick up, drop, add or finish things (on phones)</small>
      </span>
      {/* a real switch: on iPhone the finger's tap on this row ticks (only while turning haptics on) */}
      <input
        type="checkbox"
        role="switch"
        {...(on ? {} : SWITCH)}
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked);
          setHapticsEnabled(e.target.checked);
        }}
      />
    </label>
  );
}

const PUSH_TEXT: Record<PushState, string> = {
  on: 'On',
  off: 'Off',
  blocked: 'Blocked',
  install: 'Add to Home Screen first',
  unsupported: 'Not available in this browser',
};

/** The other phones and browsers that get notifications, each with Remove. */
function OtherDevices({ open, push }: { open: boolean; push: PushState | null }) {
  const [list, setList] = useState<PushSubscriptionInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || push === null) return;
    let alive = true;
    otherDevices().then(
      (l) => alive && (setList(l), setFailed(false)),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [open, push]);
  const remove = async (d: PushSubscriptionInfo) => {
    try {
      await atlas.deletePushSubscription(d.id);
      setList((l) => l && l.filter((x) => x.id !== d.id));
      toast(`Removed ${d.label}`);
    } catch {
      toast(`Couldn’t remove ${d.label}. Try again`, { tone: 'error' });
    }
  };
  return (
    <>
      <div className="pp-h">Other devices</div>
      {failed && !list && <p className="nt-none">Needs a connection</p>}
      {list?.length === 0 && <p className="nt-none">None</p>}
      {list?.map((d) => (
        <div className="nt-row" key={d.id}>
          <span className="t">{d.label}</span>
          <Tap className="btn" aria-label={`Remove ${d.label}`} onClick={() => void remove(d)}>
            Remove
          </Tap>
        </div>
      ))}
    </>
  );
}

/** Notifications (REMINDERS): this device, the others, the backup email, and what a new due date starts with. */
function Notifications({ open }: { open: boolean }) {
  const { settings } = useStore();
  const haptics = useHapticsOn();
  const state = usePush(open);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    atlas.backupEmail().then((a) => alive && setEmail(a), () => undefined);
    return () => {
      alive = false;
    };
  }, [open]);
  const toggle = (on: boolean) => {
    setBusy(true);
    setResult(null);
    // straight from the tap: turnOnPush asks for permission before anything else
    (on ? turnOnPush() : turnOffPush())
      .catch(() => setResult({ ok: false, message: 'Could not change that. Try again' }))
      .finally(() => setBusy(false));
  };
  const test = () => {
    setBusy(true);
    setResult(null);
    sendTest()
      .then(setResult)
      .finally(() => setBusy(false));
  };
  const name = thisDevice();
  const usable = state === 'on' || state === 'off';
  const tick = haptics ? SWITCH : {};
  return (
    <section aria-label="Notifications" className="nt">
      <div className="pp-h">Notifications</div>
      <InfoLine tip={state === 'install' || state === 'blocked' ? notificationsHelp(state) : undefined}>
        {(info) => (
          <div className="nt-row">
            <span className="t">
              {name}
              <small>
                <span data-testid="push-state">{state ? PUSH_TEXT[state] : 'Checking…'}</span>
                {info}
              </small>
            </span>
            <input type="checkbox" role="switch" className="sw" {...tick} checked={state === 'on'} disabled={busy || !usable} aria-label={`Notifications on ${name.replace('This', 'this')}`} onChange={(e) => toggle(e.target.checked)} />
          </div>
        )}
      </InfoLine>
      <div className="nt-row">
        <Tap className="btn" disabled={busy || state !== 'on'} onClick={test}>
          Send a test
        </Tap>
        <span className="t" role="status" aria-live="polite" data-testid="push-result">
          {result && <small>{result.message}</small>}
        </span>
      </div>
      <div className="pp-sep" />
      <OtherDevices open={open} push={state} />
      <div className="pp-sep" />
      <InfoLine tip={email ? 'Only when no device gets the notification.' : undefined}>
        {(info) => (
          <div className="nt-row">
            <span className="t">
              Email as backup
              {email !== undefined && (
                <small>
                  <span className="cut">{email ?? 'Not set up on the server'}</span>
                  {info}
                </small>
              )}
            </span>
            <input type="checkbox" role="switch" className="sw" {...tick} checked={!!email && !!settings?.emailBackup} disabled={!email || !settings} aria-label="Email as backup" onChange={(e) => updateSettings({ emailBackup: e.target.checked })} />
          </div>
        )}
      </InfoLine>
      {settings && (
        <>
          <div className="pp-sep" />
          <div className="pp-h">Default alerts</div>
          <div className="due" role="group" aria-label="Default alerts">
            <AlertRows value={settings.defaultReminders} allDay={false} allDayTime={settings.allDayReminderTime} due={null} phone={matchMedia('(max-width: 699px), (pointer: coarse)').matches} onChange={(defaultReminders) => updateSettings({ defaultReminders })} />
          </div>
          <div className="nt-row">
            <span className="t">All-day reminders at</span>
            <PickerPill type="time" label="All-day reminders at" value={settings.allDayReminderTime} text={clockText(settings.allDayReminderTime)} onPick={(v) => updateSettings({ allDayReminderTime: v.slice(0, 5) })} />
          </div>
          <InfoLine tip="Set from this device. Reminder times use it.">
            {(info) => (
              <div className="nt-row">
                <span className="t">
                  Time zone
                  <small>From this device{info}</small>
                </span>
                <span className="nt-v">{zoneText(settings.timeZone)}</span>
              </div>
            )}
          </InfoLine>
        </>
      )}
    </section>
  );
}

export function SettingsButton(props: {
  style: { palette: PaletteId; accents: Accents };
  /** Unused since UI4 (Theme and Island style live in ui4/Appearance.tsx). */
  setPalette?: (p: PaletteId) => void;
  setAccents: (a: Accents) => void;
  username: string;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  // SUGGESTION TUNING: Settings → Suggestion rules is a page inside the panel (‹ goes back; so does Esc)
  const [page, setPage] = useState<'main' | 'rules'>('main');
  const pageRef = useRef(page);
  pageRef.current = page;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (pageRef.current === 'rules') setPage('main');
      else setOpen(false);
    };
    document.addEventListener('pointerdown', f);
    addEventListener('keydown', k);
    return () => {
      document.removeEventListener('pointerdown', f);
      removeEventListener('keydown', k);
    };
  }, [open]);
  const { accents } = props.style;
  return (
    <div className={`settings${open ? ' open' : ''}`} ref={ref}>
      <div className={`glass-strong panel${page === 'rules' ? ' rs-panel' : ''}`} role="dialog" aria-label={page === 'rules' ? 'Suggestion rules' : 'Settings'} aria-hidden={!open}>
        {page === 'rules' ? (
          <>
            <div className="ui4-ptop pp-top rs-top">
              <Tap className="ib rs-back" aria-label="Back to Settings" title="Back to Settings (Esc)" onClick={() => setPage('main')}>
                <Icon.back />
              </Tap>
              <span className="ui4-ptitle">Suggestion rules</span>
              <CloseX onClick={() => setOpen(false)} />
            </div>
            <RulesPage />
          </>
        ) : (
          <>
        <div className="ui4-ptop pp-top">
          <span className="ui4-ptitle">Settings</span>
          <CloseX onClick={() => setOpen(false)} />
        </div>
        <Appearance />
        <div className="pp-h">Accents</div>
        <div className="pp-acc">
          <span className="t">Primary</span>
          <Swatches label="Primary" value={accents.primary} list={PRIMARY} onChange={(primary) => props.setAccents({ ...accents, primary })} />
          <span className="t">Secondary</span>
          <Swatches label="Secondary" value={accents.secondary} list={SECONDARY} onChange={(secondary) => props.setAccents({ ...accents, secondary })} />
        </div>
        <div className="pp-h">Feel</div>
        <HapticsRow />
        <Notifications open={open} />
        <div className="pp-sep" />
        <RulesEntry onOpen={() => setPage('rules')} />
        <Shortcuts />
        <div className="pp-sep" />
        <div className="pp-account">
          <span className="t">Signed in as {props.username}</span>
          <button className="btn" onClick={props.onSignOut}>
            Sign out
          </button>
        </div>
        <Password />
        <Devices open={open} />
        <ImportRow open={open} />
        <Tokens open={open} />
          </>
        )}
      </div>
      <Tap
        className="glass sq"
        aria-label="Settings"
        title="Settings"
        aria-expanded={open}
        onClick={() => {
          if (!open) setPage('main');
          setOpen((o) => !o);
        }}
      >
        <Icon.gear />
      </Tap>
    </div>
  );
}
