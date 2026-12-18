// SUGGESTION TUNING (S7): a rules proposal, the same block in the inbox and in Settings → Suggestion rules
// (approved mockup v2, section 8). Each change against the active rules (added green, removed struck through)
// with why and the decisions behind it; Show full list; the Propose thread ("You: …" / "Agent: …", with what
// each answer changed); "Agent is revising…" while the agent has it (Approve, Propose and Dismiss wait);
// Approve · Propose · Dismiss; Propose opens "Tell the agent what to change" with Send.
import { Fragment, useEffect, useRef, useState, type KeyboardEvent as RKE, type RefObject } from 'react';
import type { SuggestionMessage } from '@atlas/core/api';
import { ago } from '../../data/time';
import { Tap } from '../HapticTap';
import {
  approveRules,
  dismissRules,
  loadRules,
  proposeToRules,
  retryRulesRevision,
  useStore,
} from '../store';
import {
  KIND_WORD,
  appliesLabel,
  changeViews,
  isRevising,
  lastRevised,
  messagesLeft,
  revisedCount,
  revisionLine,
  type RulesSuggestion,
  type Seg,
} from './model';
import './rules.css';

/**
 * While a box is being typed in, it stays in the part of the screen the keyboard leaves free: its scrolling panel
 * scrolls it (and its buttons) between the top of the visible area and the keyboard, also when iOS pans.
 */
export function useKeepInView(ref: RefObject<HTMLElement | null>, on: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!on) return;
    const f = () => {
      const el = ref.current;
      if (el && el.contains(document.activeElement)) reveal(el);
    };
    const t = setTimeout(f, 50);
    vv?.addEventListener('resize', f);
    vv?.addEventListener('scroll', f);
    return () => {
      clearTimeout(t);
      vv?.removeEventListener('resize', f);
      vv?.removeEventListener('scroll', f);
    };
  }, [ref, on]);
}
function reveal(el: HTMLElement) {
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const bottom = vv ? vv.offsetTop + vv.height : innerHeight;
  for (let p = el.parentElement; p; p = p.parentElement) {
    if (!/(auto|scroll)/.test(getComputedStyle(p).overflowY) || p.scrollHeight <= p.clientHeight) continue;
    const pr = p.getBoundingClientRect();
    const lo = Math.max(pr.top, top) + 6;
    const hi = Math.min(pr.bottom, bottom) - 6;
    const r = el.getBoundingClientRect();
    // its top line first when it doesn't fit whole
    if (r.top < lo || r.height > hi - lo) p.scrollTop -= lo - r.top;
    else if (r.bottom > hi) p.scrollTop += r.bottom - hi;
    return;
  }
}

/** What's typed in the Propose box survives the row being re-drawn or replaced (one proposal waits at a time). */
let draftText = '';

export function Segs({ segs }: { segs: Seg[] }) {
  return (
    <>
      {segs.map((s, i) =>
        s.t === 'ins' ? (
          <ins key={i}>{s.s}</ins>
        ) : s.t === 'del' ? (
          <del key={i}>{s.s}</del>
        ) : (
          <Fragment key={i}>{s.s}</Fragment>
        ),
      )}
    </>
  );
}

/** Under an answer: what it changed against the draft before it. */
function AnswerDiff({ m, num }: { m: SuggestionMessage; num: (id: string) => string }) {
  if (!m.diff) return <span className="rp-dn">No change to the rules</span>;
  const { added, edited, removed } = m.diff;
  if (!added.length && !edited.length && !removed.length)
    return <span className="rp-dn">No change to the rules</span>;
  return (
    <span className="rp-dl">
      {added.map((id) => (
        <ins key={`a${id}`}>Added rule {num(id)}</ins>
      ))}
      {edited.map((id) => (
        <span key={`e${id}`} className="rp-ed">
          Changed rule {num(id)}
        </span>
      ))}
      {removed.map((r) => (
        <del key={`r${r.id}`} title={r.text}>
          {r.text}
        </del>
      ))}
    </span>
  );
}

export function RulesProposal({ s }: { s: RulesSuggestion }) {
  const st = useStore();
  const active = st.rules?.rules ?? null;
  const [full, setFull] = useState(false);
  const [box, setBox] = useState(false);
  const [draft, setDraftState] = useState(draftText);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const setDraft = (v: string) => {
    draftText = v;
    setDraftState(v);
  };
  useEffect(() => {
    if (!st.rules) void loadRules();
  }, [st.rules]);
  useEffect(() => {
    if (box) area.current?.focus({ preventScroll: false });
  }, [box]);
  useKeepInView(boxRef, box);

  const op = s.op;
  const rev = s.revision;
  const revising = isRevising(rev);
  const line = revisionLine(rev);
  const left = messagesLeft(rev);
  const times = revisedCount(s.thread);
  const views = changeViews(op, active, lastRevised(s.thread));
  const num = (id: string) => {
    const i = op.rules.findIndex((r) => r.id === id);
    return i >= 0 ? String(i + 1) : id;
  };
  const off = busy || revising;
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    await f();
    setBusy(false);
  };
  const send = () =>
    void run(async () => {
      const body = draft.trim();
      if (!body) return;
      if (await proposeToRules(s.id, body)) {
        setDraft('');
        setBox(false);
      }
    });
  const keys = (e: RKE<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape') {
      e.stopPropagation(); // only the box closes
      e.nativeEvent.stopImmediatePropagation();
      setBox(false);
    }
  };

  return (
    <div className="sg rp" data-rules={s.id} aria-label={s.title} role="group">
      <span className="av claude" aria-hidden="true">
        C
      </span>
      <div className="sx">
        <div className="st">{s.title}</div>
        <div className="smeta">
          Weekly tuner · {ago(s.createdAt)}
          {times > 0 && ` · revised ${times}×`}
        </div>
        <ul className="rp-chg" aria-label="Changes">
          {views.map((v) => (
            <li key={`${v.kind}${v.ruleId}`}>
              <div className="rp-h">
                <b>
                  {KIND_WORD[v.kind]} rule {v.n || v.ruleId}
                </b>
                {v.label && ` · ${v.label}`}
                {v.was && <span className="rp-was"> (was {v.was})</span>}
                {v.revised && <b className="rp-rev"> · revised</b>}
              </div>
              <p className="rp-t">
                <Segs segs={v.segs} />
              </p>
              <p className="rp-why">
                {v.why}
                {v.evidence && <span className="rp-ev"> · {v.evidence}</span>}
              </p>
            </li>
          ))}
        </ul>
        {full && (
          <ol className="rp-all" aria-label="The full list">
            {op.rules.map((r) => (
              <li key={r.id}>
                {r.text}
                <span>{appliesLabel(r.applies)}</span>
              </li>
            ))}
          </ol>
        )}
        {s.thread.length > 0 && (
          <div className="rp-thr" aria-label="Messages">
            {s.thread.map((m) => (
              <p key={m.id} className={m.author === 'you' ? 'you' : 'agent'}>
                <b>{m.author === 'you' ? 'You' : 'Agent'}:</b> {m.body}
                {m.author === 'tune' && <AnswerDiff m={m} num={num} />}
              </p>
            ))}
          </div>
        )}
        {line && (
          <div className={`rp-state${line.busy ? ' busy' : ' failed'}`} role="status">
            {line.busy && <i className="rp-spin" aria-hidden="true" />}
            <span>{line.text}</span>
            {!line.busy && (
              <Tap
                className="btn sm"
                disabled={busy}
                onClick={() => void run(() => retryRulesRevision(s.id))}
              >
                Try again
              </Tap>
            )}
          </div>
        )}
        <div className="sb rp-b">
          <Tap
            className="btn sm pri"
            disabled={off}
            onClick={() => void run(() => approveRules(s.id, op.version))}
          >
            Approve
          </Tap>
          <Tap
            className={`btn sm${box ? ' on' : ''}`}
            disabled={off || left === 0}
            title={
              left === 0
                ? 'Five messages is the most for one proposal'
                : 'Tell the agent what to change'
            }
            aria-expanded={box}
            onClick={() => setBox((b) => !b)}
          >
            Propose
          </Tap>
          <Tap className="btn sm" disabled={off} onClick={() => void run(() => dismissRules(s.id))}>
            Dismiss
          </Tap>
          <Tap className="btn sm" aria-expanded={full} onClick={() => setFull((f) => !f)}>
            {full ? 'Hide full list' : 'Show full list'}
          </Tap>
        </div>
        {box && !revising && (
          <div className="rp-box" ref={boxRef}>
            <textarea
              ref={area}
              rows={2}
              maxLength={2000}
              placeholder="Tell the agent what to change"
              aria-label="Tell the agent what to change"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={keys}
            />
            <div className="rp-send">
              <span className="smeta">
                {left === 1 ? 'Last message for this one' : `${left} messages left`}
              </span>
              <Tap className="btn sm" onClick={() => setBox(false)}>
                Cancel
              </Tap>
              <Tap className="btn sm pri" disabled={busy || !draft.trim()} onClick={send}>
                Send
              </Tap>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
