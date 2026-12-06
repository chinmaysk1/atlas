// AI mode's chat panel, under the search bar: the user's messages, the answers streaming in (with the steps
// the agent took and a "Codex" tag when Codex answered), a working status with Stop, and the follow-up box.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { Md } from '../md';
import { Tap } from '../HapticTap';
import { clearAskError, sendAsk, stopAsk, useAsk, type AskMsg } from './store';

const P = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export const AskIcon = {
  sparkle: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.5}>
      <path d="M8 1.6l1.35 3.55a2 2 0 0 0 1.15 1.15L14 7.65l-3.5 1.35a2 2 0 0 0-1.15 1.15L8 13.7l-1.35-3.55A2 2 0 0 0 5.5 9L2 7.65 5.5 6.3a2 2 0 0 0 1.15-1.15z" />
      <path d="M13 1.5v2.6M11.7 2.8h2.6" strokeWidth={1.3} />
    </svg>
  ),
  send: () => (
    <svg viewBox="0 0 16 16" {...P} strokeWidth={1.8}>
      <path d="M8 13V3.2M3.6 7.4L8 3l4.4 4.4" />
    </svg>
  ),
  stop: () => (
    <svg viewBox="0 0 16 16">
      <rect x="4" y="4" width="8" height="8" rx="1.6" fill="currentColor" />
    </svg>
  ),
  check: () => (
    <svg viewBox="0 0 12 12" {...P} strokeWidth={1.6}>
      <path d="M2.5 6.3l2.3 2.3 4.7-5" />
    </svg>
  ),
};

const localTime = (iso: string) => {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
};

/** Steps in order, consecutive repeats folded ("Searching ×2"). */
function foldSteps(m: AskMsg): { label: string; n: number }[] {
  const out: { label: string; n: number }[] = [];
  for (const s of m.steps ?? []) {
    const last = out[out.length - 1];
    if (last && last.label === s.label) last.n++;
    else out.push({ label: s.label, n: 1 });
  }
  return out;
}

function Answer({ m, status }: { m: AskMsg; status: string | null }) {
  const steps = foldSteps(m);
  return (
    <div className={`ask-msg ask-a${m.pending ? ' pending' : ''}`} data-cli={m.cli}>
      {(m.cli === 'codex' || m.note) && (
        <div className="ask-meta">
          {m.cli === 'codex' && (
            <span className="ask-tag" title="Claude was at its usage limit, so Codex answered">
              Codex
            </span>
          )}
          {m.note && <span className="ask-note">{m.note}</span>}
        </div>
      )}
      {m.text ? (
        <div className="ask-text">
          <Md text={m.text} empty="" />
          {m.pending && <span className="ask-caret" aria-hidden="true" />}
        </div>
      ) : m.pending ? (
        <div className="ask-working" role="status">
          <span className="ask-spin" aria-hidden="true" />
          <span>{status ? `${status}…` : 'Working…'}</span>
        </div>
      ) : null}
      {m.pending && m.text && status && (
        <div className="ask-working small" role="status">
          <span className="ask-spin" aria-hidden="true" />
          <span>{status}…</span>
        </div>
      )}
      {!m.pending && steps.length > 0 && (
        <div className="ask-steps" aria-label="What it did">
          {steps.map((s, i) => (
            <span key={i} className="ask-step">
              <AskIcon.check />
              {s.label}
              {s.n > 1 ? ` ×${s.n}` : ''}
            </span>
          ))}
        </div>
      )}
      {m.error && (
        <div className={`ask-err k-${m.error.kind}`} role="alert">
          {m.error.message}
          {m.error.kind === 'limit' && m.error.resetAt ? ` Try again after ${localTime(m.error.resetAt)}.` : ''}
        </div>
      )}
    </div>
  );
}

export function AskPanel() {
  const a = useAsk();
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const busy = a.running || a.sending;

  // follow the answer as it streams, unless the user scrolled up to read
  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [a.messages, a.status]);

  // the box grows with what is typed (up to 4 lines)
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 4 * 22 + 16)}px`;
  }, [text]);

  // phone: keep the panel above the on-screen keyboard (visualViewport shrinks, the layout viewport does not)
  const [vvh, setVvh] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const f = () => setVvh(vv.height + vv.offsetTop);
    f();
    vv.addEventListener('resize', f);
    vv.addEventListener('scroll', f);
    return () => {
      vv.removeEventListener('resize', f);
      vv.removeEventListener('scroll', f);
    };
  }, []);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    stick.current = true;
    void sendAsk(text);
    setText('');
  };
  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      // only leaves the box (the map's Esc would zoom out); the ✕ closes AI mode
      e.stopPropagation();
      input.current?.blur();
    }
  };

  // desktop: the follow-up box is ready to type in (on a phone the keyboard stays down so the answer has room)
  useEffect(() => {
    if (matchMedia('(hover: hover) and (pointer: fine)').matches) input.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      className="glass-strong ask-panel"
      role="dialog"
      aria-label="Ask Atlas"
      style={vvh ? ({ '--ask-vvh': `${vvh}px` } as CSSProperties) : undefined}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        ref={log}
        className="ask-log"
        role="log"
        aria-live="polite"
        aria-busy={busy}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {a.messages.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="ask-msg ask-u">
              {m.text}
            </div>
          ) : (
            <Answer key={m.id} m={m} status={m.pending ? a.status : null} />
          ),
        )}
        {a.error && (
          <div className="ask-err k-send" role="alert">
            {a.error}
            <button type="button" className="link" onClick={clearAskError}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      <form className="ask-form" onSubmit={submit}>
        <textarea
          ref={input}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={key}
          placeholder={busy ? 'Answering…' : 'Ask a follow-up…'}
          aria-label="Ask a follow-up"
          enterKeyHint="send"
          autoComplete="off"
          spellCheck
        />
        {a.running ? (
          <Tap type="button" className="ask-btn stop" aria-label="Stop the answer" title="Stop" onClick={stopAsk}>
            <AskIcon.stop />
          </Tap>
        ) : (
          <Tap type="submit" className="ask-btn send" aria-label="Send" title="Send (Enter)" disabled={!text.trim() || busy}>
            <AskIcon.send />
          </Tap>
        )}
      </form>
    </div>
  );
}
