import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, type ImportStatus, type SessionInfo } from '@atlas/core/api';
import { Tokens } from './Tokens';
import { atlas } from '../data/api';
import { ago } from '../data/time';
import type { Accents, PaletteId } from '../world/types';
import { Icon } from './icons';
import { CloseX } from './ui4/CloseX';
import { Appearance } from './ui4/Appearance';
import { hapticsEnabled, setHapticsEnabled } from '../haptics';
import { Tap } from './HapticTap';
import { thisDevice, disablePush, enablePush, pushState, sendTest, type PushState } from '../notifications';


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
  blocked: 'Blocked. Allow it in your phone’s Settings → Notifications → Atlas',
  install: 'Add Atlas to your Home Screen first. In Safari: Share → Add to Home Screen, then open Atlas from there',
  unsupported: 'Not available in this browser',
};

/** Notifications on this device (REMINDERS): a switch, and a real test. */
function NotificationsRow({ open }: { open: boolean }) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    pushState().then(
      (s) => alive && setState(s),
      () => alive && setState('off'),
    );
    return () => {
      alive = false;
    };
  }, [open]);
  const toggle = (on: boolean) => {
    setBusy(true);
    setResult(null);
    // straight from the tap: enablePush asks for permission before anything else
    (on ? enablePush() : disablePush())
      .then(setState, () => setResult({ ok: false, message: 'Could not change that. Try again' }))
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
  return (
    <section aria-label="Notifications">
      <div className="pp-h">Notifications</div>
      <label className="pp-account pp-switch">
        <span className="t">
          {name}
          <small data-testid="push-state">{state ? PUSH_TEXT[state] : 'Checking…'}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          {...(state === 'on' ? {} : SWITCH)}
          checked={state === 'on'}
          disabled={busy || !usable}
          aria-label={`Notifications on ${name.toLowerCase()}`}
          onChange={(e) => toggle(e.target.checked)}
        />
      </label>
      <div className="pp-account">
        <button className="btn" disabled={busy || state !== 'on'} onClick={test}>
          Send a test
        </button>
        <span className="t" role="status" aria-live="polite" data-testid="push-result">
          {result && <small>{result.message}</small>}
        </span>
      </div>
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
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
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
      <div className="glass-strong panel" role="dialog" aria-label="Settings" aria-hidden={!open}>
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
        <NotificationsRow open={open} />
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
      </div>
      <Tap className="glass sq" aria-label="Settings" title="Settings" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon.gear />
      </Tap>
    </div>
  );
}
