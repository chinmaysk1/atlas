// SUGGESTION TUNING (S7): Settings → Suggestion rules. One list of every rule with where it applies; the proposal
// waiting (the same block as in the inbox: Approve · Propose · Dismiss); a rule's pencil edits its text by hand
// (it is then yours: the weekly review leaves it alone); the version history with Revert.
import { useEffect, useRef, useState, type KeyboardEvent as RKE } from 'react';
import type { SuggestionRule } from '@atlas/core/api';
import { Icon } from '../icons';
import { Tap } from '../HapticTap';
import { Icon4 } from '../ui4/icons';
import { InfoLine } from '../due/DueEditor';
import { editRuleText, loadRules, revertRules, useStore } from '../store';
import { RulesProposal, useKeepInView } from './RulesProposal';
import {
  appliesLabel,
  isRules,
  isYours,
  revisedCount,
  versionLine,
  type RulesSuggestion,
} from './model';
import './rules.css';

const ABOUT =
  'Agents follow these when they suggest things. Each Thursday at 4:15 AM a review on your Claude subscription proposes changes from what you approved and dismissed. Nothing changes until you approve. Propose replies take about 1–2 minutes.';

/** The proposal waiting, if any (from the inbox's list, so it follows a replacement live). */
export function usePendingRules(): RulesSuggestion | null {
  const st = useStore();
  return (st.suggestions.find(isRules) as RulesSuggestion | undefined) ?? null;
}

/** The row in Settings that opens the page. */
export function RulesEntry({ onOpen }: { onOpen: () => void }) {
  const st = useStore();
  const pending = usePendingRules();
  useEffect(() => {
    if (!st.rules) void loadRules();
  }, [st.rules]);
  const v = st.rules?.version ?? 0;
  const sub = [
    v ? `v${v} · ${st.rules!.rules.length} rules` : st.rules ? 'No rules yet' : null,
    pending ? '1 waiting for you' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Tap className="nt-row rs-entry" aria-label="Suggestion rules" onClick={onOpen}>
      <span className="t">
        Suggestion rules
        {sub && <small>{sub}</small>}
      </span>
      <span className="rs-chev" aria-hidden="true">
        <Icon.chev />
      </span>
    </Tap>
  );
}

function RuleRow({ n, r }: { n: number; r: SuggestionRule }) {
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(r.text);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (edit) {
      setText(r.text);
      area.current?.focus();
    }
  }, [edit, r.text]);
  useKeepInView(boxRef, edit);
  const save = async () => {
    const t = text.trim();
    if (!t || t === r.text) return setEdit(false);
    setBusy(true);
    const ok = await editRuleText(r.id, t);
    setBusy(false);
    if (ok) setEdit(false);
  };
  const keys = (e: RKE<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void save();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      setEdit(false);
    }
  };
  return (
    <li className={`rs-rule${edit ? ' editing' : ''}`}>
      {edit ? (
        <div className="rs-edit" ref={boxRef}>
          <textarea
            ref={area}
            rows={3}
            maxLength={600}
            aria-label={`Rule ${n}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={keys}
          />
          <p className="rs-note">Rules you edit are yours: the weekly review won’t change them.</p>
          <div className="rs-btns">
            <Tap className="btn sm" onClick={() => setEdit(false)}>
              Cancel
            </Tap>
            <Tap className="btn sm pri" disabled={busy || !text.trim()} onClick={() => void save()}>
              Save
            </Tap>
          </div>
        </div>
      ) : (
        <>
          <div className="rs-tx">
            <p>
              {n}. {r.text}
            </p>
            <InfoLine
              tip={
                isYours(r)
                  ? r.origin === 'you'
                    ? 'You wrote or edited this rule. The weekly review won’t change it.'
                    : 'You asked for this rule. The weekly review won’t change it.'
                  : undefined
              }
            >
              {(info) => (
                <span className="rs-lb">
                  {appliesLabel(r.applies)}
                  {isYours(r) && <b className="rs-yours"> · Yours</b>}
                  {info}
                </span>
              )}
            </InfoLine>
          </div>
          <Tap
            className="ib rs-pen"
            aria-label={`Edit rule ${n}`}
            title={`Edit rule ${n}`}
            onClick={() => setEdit(true)}
          >
            <Icon4.pencil />
          </Tap>
        </>
      )}
    </li>
  );
}

export function RulesPage() {
  const st = useStore();
  const pending = usePendingRules();
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    void loadRules();
  }, []);
  const r = st.rules;
  const revert = async (v: number) => {
    setBusy(v);
    await revertRules(v);
    setBusy(null);
  };
  return (
    <section className="rs" aria-label="Suggestion rules">
      <InfoLine tip={ABOUT}>
        {(info) => (
          <p className="rs-about">
            One list the agents follow, learned from what you approve and dismiss.{info}
          </p>
        )}
      </InfoLine>
      <div className="pp-h">Waiting for you</div>
      {pending ? <RulesProposal s={pending} /> : <p className="nt-none">Nothing waiting</p>}
      <div className="pp-sep" />
      <div className="pp-h">
        {r ? (r.version ? `All rules · v${r.version} active` : 'All rules') : 'All rules'}
      </div>
      {!r ? (
        <p className="nt-none">Loading…</p>
      ) : r.rules.length ? (
        <ol className="rs-list" aria-label="All rules">
          {r.rules.map((x, i) => (
            <RuleRow key={x.id} n={i + 1} r={x} />
          ))}
        </ol>
      ) : (
        <p className="nt-none">No rules yet. The first ones arrive in the inbox to approve.</p>
      )}
      <div className="pp-sep" />
      <div className="pp-h">Version history</div>
      <ul className="rs-hist" aria-label="Version history">
        {pending && (
          <li className="nt-row">
            <span className="t">
              v{pending.op.version ?? (r?.version ?? 0) + 1}
              <small>
                Waiting · {pending.op.changes.length}{' '}
                {pending.op.changes.length === 1 ? 'change' : 'changes'}
                {revisedCount(pending.thread) > 0 && ` · revised ${revisedCount(pending.thread)}×`}
              </small>
            </span>
            <span className="nt-v">Waiting for you</span>
          </li>
        )}
        {r?.versions.map((v) => (
          <li className="nt-row" key={v.version}>
            <span className="t">
              v{v.version}
              <small>{versionLine(v)}</small>
            </span>
            {v.state === 'active' ? (
              <span className="rs-act">Active</span>
            ) : v.state === 'dismissed' ? null : (
              <Tap
                className="btn sm"
                aria-label={`Revert to v${v.version}`}
                disabled={busy !== null}
                onClick={() => void revert(v.version)}
              >
                Revert
              </Tap>
            )}
          </li>
        ))}
        {r && !r.versions.length && !pending && <li className="nt-none">None yet</li>}
      </ul>
    </section>
  );
}
