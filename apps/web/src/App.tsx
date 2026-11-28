import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, getMe, login, logout, setup, type MeResponse } from './api';
import { MapScreen } from './map/MapScreen';
import { boot, shutdown, useStore } from './map/store';
import { createClient } from '@atlas/core/api';
import { setClient } from './data/api';

function Logo() {
  return (
    <div className="logo" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <path d="M19 5 4.5 11.2l5.6 2.7 2.7 5.6z" fill="currentColor" />
      </svg>
    </div>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <main className="stage">
      <section className="glass card">
        <Logo />
        <h1>{title}</h1>
        {subtitle && <p className="sub">{subtitle}</p>}
        {children}
      </section>
    </main>
  );
}

function Field(props: {
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  autoFocus?: boolean;
  error?: string;
  autoCapitalize?: string;
}) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <input
        type={props.type ?? 'text'}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete={props.autoComplete}
        autoFocus={props.autoFocus}
        autoCapitalize={props.autoCapitalize ?? 'none'}
        autoCorrect="off"
        spellCheck={false}
        aria-invalid={props.error ? true : undefined}
        required
      />
      {props.error && <em>{props.error}</em>}
    </label>
  );
}

function minutes(seconds?: number) {
  const m = Math.max(1, Math.ceil((seconds ?? 900) / 60));
  return `${m} minute${m === 1 ? '' : 's'}`;
}

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'invalid_credentials') return 'Incorrect username or password.';
    if (err.code === 'invalid_code') return 'That setup code is not right.';
    if (err.code === 'setup_closed') return 'This Atlas already has an account.';
    if (err.code === 'locked' || err.code === 'rate_limited')
      return `Too many attempts. Try again in ${minutes(err.retryAfter)}.`;
  }
  return 'Something went wrong. Try again.';
}

function Setup({ onDone }: { onDone: () => void }) {
  const [code, setCode] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setFieldErrors({});
    if (password !== confirm) {
      setFieldErrors({ confirm: 'Passwords do not match.' });
      return;
    }
    setBusy(true);
    try {
      await setup({ setupCode: code, username, password });
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid' && err.fields) {
        const next: Record<string, string> = {};
        for (const [k, v] of Object.entries(err.fields)) if (v?.[0]) next[k] = v[0];
        setFieldErrors(next);
      } else setError(message(err));
      setBusy(false);
    }
  };

  return (
    <Card title="Create your account" subtitle="Use your setup code to get started.">
      <form onSubmit={submit} noValidate>
        <Field
          label="Setup code"
          value={code}
          onChange={setCode}
          autoFocus
          autoCapitalize="characters"
          error={fieldErrors.setupCode}
        />
        <Field
          label="Username"
          value={username}
          onChange={setUsername}
          autoComplete="username"
          error={fieldErrors.username}
        />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          error={fieldErrors.password}
        />
        <Field
          label="Confirm password"
          type="password"
          value={confirm}
          onChange={setConfirm}
          autoComplete="new-password"
          error={fieldErrors.confirm}
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create account'}
        </button>
      </form>
    </Card>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await login({ username, password });
      onDone();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  };

  return (
    <Card title="Atlas" subtitle="Sign in to continue.">
      <form onSubmit={submit}>
        <Field
          label="Username"
          value={username}
          onChange={setUsername}
          autoComplete="username"
          autoFocus
        />
        <Field
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </Card>
  );
}

function Home({ username, onSignedOut, signOut }: { username: string; onSignedOut: () => void; signOut: () => Promise<void> }) {
  const st = useStore();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    void boot();
  }, [attempt]);
  useEffect(() => {
    if (st.signedOut) {
      shutdown();
      onSignedOut();
    }
  }, [st.signedOut, onSignedOut]);
  const out = async () => {
    try {
      await signOut();
    } finally {
      shutdown();
      onSignedOut();
    }
  };
  if (st.status === 'error')
    return (
      <Card title="Can’t load your map" subtitle="Check your connection and try again.">
        <button
          className="secondary"
          onClick={() => {
            shutdown();
            setAttempt((a) => a + 1);
          }}
        >
          Retry
        </button>
      </Card>
    );
  if (st.status !== 'ready') return <main className="stage" />;
  return <MapScreen username={username} onSignOut={() => void out()} />;
}

/** Dev-only: `?dev` opens the map on an in-memory fake server, for local work. Not in production builds. */
const devBypass = import.meta.env.DEV && new URLSearchParams(location.search).has('dev');

export function App() {
  const [ready, setReady] = useState(!devBypass);
  useEffect(() => {
    if (!devBypass) return;
    void import('./data/fake').then((m) => {
      setClient(createClient(m.createFakeFetch()));
      setReady(true);
    });
  }, []);
  if (!ready) return <main className="stage" />;
  if (devBypass) return <Home username="dev" onSignedOut={() => location.assign('/')} signOut={async () => undefined} />;
  return <AuthedApp />;
}

function AuthedApp() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setMe(await getMe());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (failed)
    return (
      <Card title="Can’t reach Atlas" subtitle="Check your connection and try again.">
        <button className="secondary" onClick={() => void refresh()}>
          Retry
        </button>
      </Card>
    );
  if (!me) return <main className="stage" />;
  if (me.user) return <Home username={me.user.username} onSignedOut={() => void refresh()} signOut={() => logout().then(() => undefined)} />;
  if (me.setupRequired) return <Setup onDone={() => void refresh()} />;
  return <Login onDone={() => void refresh()} />;
}
