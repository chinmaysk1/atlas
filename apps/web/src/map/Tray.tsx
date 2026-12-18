// The tray: Suggestions (approve or dismiss; hovering one lights up the place it touches) and Activity
// (who did what, where, when; Restore on deletes, Undo for the last 20 actions). The badge counts pending suggestions.
import { useEffect, useRef, useState } from 'react';
import type { Activity, Suggestion } from '@atlas/core/api';
import { ago } from '../data/time';
import { Icon } from './icons';
import { Tap } from './HapticTap';
import { CloseX } from './ui4/CloseX';
import { usePresence } from './ui4/presence';
import { approveSuggestion, dismissSuggestion, loadActivity, loadSuggestions, restoreFromActivity, setSuggestionLocations, undoActivity, useStore } from './store';
import { guessLocationKind, locationName } from '@atlas/core/api';
import { Icon4 } from './ui4/icons';
import { KindIcon, LocationForm } from './ui6/Locations';
import { RulesProposal } from './rules/RulesProposal';
import { isRules } from './rules/model';

const who = (a: string) => (a === 'you' ? 'You' : a);
/** A plain verb for what an agent's suggestion would do (the server also fills the title). */
const VERB: Record<string, string> = {
  create_node: 'Add',
  update_node: 'Edit',
  move_node: 'Move',
  link: 'Link',
  unlink: 'Unlink',
  merge: 'Merge',
  delete_node: 'Delete',
  restore_node: 'Restore',
};
const avatar =(a: string) => <span className={`av ${who(a).toLowerCase()}`}>{who(a)[0]}</span>;

type Focus = { placeId: string; itemId: string | null };

function SuggestionRow({ s, onHover, onFocus }: { s: Suggestion; onHover: (placeId: string | null) => void; onFocus?: (f: Focus) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (f: (id: string) => Promise<unknown>) => {
    setBusy(true);
    await f(s.id);
    setBusy(false);
    onHover(null);
  };
  // UI4 #11: approve, then fly to where it landed (the new row pulses)
  const approve = async () => {
    setBusy(true);
    const focus = await approveSuggestion(s.id);
    setBusy(false);
    onHover(null);
    if (focus) onFocus?.(focus);
  };
  return (
    <div className="sg" onMouseEnter={() => onHover(s.refs.find((r) => r.placeId)?.placeId ?? null)} onMouseLeave={() => onHover(null)}>
      {avatar(s.createdBy)}
      <div className="sx">
        <div className="st">{s.title}</div>
        <div className="smeta">
          <b className={`verb v-${s.op.op}`}>{VERB[s.op.op] ?? 'Change'}</b> · {who(s.createdBy)} · {ago(s.createdAt)}
          {s.sourceRef ? ` · ${s.sourceRef}` : ''}
        </div>
        <div className="sw2">{s.reason}</div>
        <SuggestionLocations s={s} />
        <div className="sb">
          <Tap className="btn sm pri" disabled={busy} onClick={() => void approve()}>
            Approve
          </Tap>
          <Tap className="btn sm" disabled={busy} onClick={() => void run(dismissSuggestion)}>
            Dismiss
          </Tap>
        </div>
      </div>
    </div>
  );
}

/** LOCATIONS: the folder (or file/link) a suggestion would set, editable before approving. */
function SuggestionLocations({ s }: { s: Suggestion }) {
  const [editing, setEditing] = useState<number | null>(null);
  const raw = s.op.op === 'create_node' ? s.op.node.locations : s.op.op === 'update_node' ? s.op.patch.locations : undefined;
  if (!raw?.length) return null;
  const list = raw.map((l) => ({ kind: l.kind ?? guessLocationKind(l.value), value: l.value, label: l.label ?? null }));
  const save = (next: typeof list) => void setSuggestionLocations(s.id, next).then((ok) => ok && setEditing(null));
  return (
    <div className="sg-locs" aria-label="Location">
      {list.map((l, i) =>
        editing === i ? (
          <LocationForm key={i} initial={l} onCancel={() => setEditing(null)} onSave={(v) => save(list.map((x, j) => (j === i ? v : x)))} />
        ) : (
          <div key={i} className="loc-row" data-kind={l.kind}>
            <span className="ic" aria-hidden="true">
              <KindIcon kind={l.kind} />
            </span>
            <span className="tx">
              <span className="tt" title={l.value}>
                {locationName(l)}
              </span>
              <span className="tc path">{l.value}</span>
            </span>
            <button className="ib" aria-label={`Edit location ${locationName(l)}`} title="Edit before approving" onClick={() => setEditing(i)}>
              <Icon4.pencil />
            </button>
            <button className="ib" aria-label={`Remove location ${locationName(l)}`} title="Leave it out" onClick={() => save(list.filter((_, j) => j !== i))}>
              <Icon.trash />
            </button>
          </div>
        ),
      )}
    </div>
  );
}

function ActivityRow({ a }: { a: Activity }) {
  const st = useStore();
  const [busy, setBusy] = useState(false);
  const deleted = a.action === 'delete' && !!a.targetId && !a.undoneAt && st.nodes[a.targetId]?.deletedAt !== null;
  return (
    <div className="sg">
      {avatar(a.actor)}
      <div className="sx">
        <div className="at">
          <b>{who(a.actor)}</b> {a.summary}
        </div>
        <div className="smeta">
          {a.where ? `${a.where} · ` : ''}
          {ago(a.at)}
        </div>
        {(deleted || (a.undoable && a.action !== 'delete')) && (
          <div className="sb">
            {deleted ? (
              <button className="btn sm pri" onClick={() => void restoreFromActivity(a)}>
                Restore
              </button>
            ) : (
              <button
                className="btn sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await undoActivity(a.id);
                  setBusy(false);
                }}
              >
                <Icon.undo />
                Undo
              </button>
            )}
          </div>
        )}
        {a.undoneAt && <div className="smeta">Undone</div>}
      </div>
    </div>
  );
}

export function TrayButton({ onHighlight, onFocus }: { onHighlight: (placeId: string | null) => void; onFocus?: (f: Focus) => void }) {
  const [open, setOpen] = useState(false);
  // UI4 #7: the lists only render while the panel shows (or fades out), so a closed tray costs nothing
  const shown = usePresence(open, 220).mounted;
  const [tab, setTab] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const st = useStore();
  useEffect(() => {
    if (!open) return;
    void loadSuggestions();
    void loadActivity();
    const f = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', f);
    return () => document.removeEventListener('pointerdown', f);
  }, [open]);
  useEffect(() => {
    if (!open) onHighlight(null);
  }, [open, onHighlight]);
  return (
    <div className={`tray${open ? ' open' : ''}`} ref={ref}>
      <Tap className="glass sq" aria-label="Suggestions and activity" title="Suggestions and activity" onClick={() => setOpen((o) => !o)}>
        <Icon.tray />
        {st.pendingCount > 0 && <span className="badge">{st.pendingCount}</span>}
      </Tap>
      <div className="glass-strong panel" role="dialog" aria-label="Suggestions and activity" aria-hidden={!open}>
        <div className="ui4-ptop">
          <div className="seg two">
            <span className="thumb" style={{ transform: `translateX(${tab * 100}%)` }} />
            <Tap onClick={() => setTab(0)}>Suggestions</Tap>
            <Tap onClick={() => setTab(1)}>Activity</Tap>
          </div>
          <CloseX onClick={() => setOpen(false)} />
        </div>
        <div className="rv-list">
          {!shown ? null : tab === 0 ? (
            st.suggestions.length ? (
              st.suggestions.map((s) =>
                // SUGGESTION TUNING: a rules proposal has its own row (changes, Approve · Propose · Dismiss, the thread)
                isRules(s) ? (
                  <RulesProposal key={s.id} s={s} />
                ) : (
                <SuggestionRow
                  key={s.id}
                  s={s}
                  onHover={onHighlight}
                  onFocus={(f) => {
                    // on a phone the tray covers the map: close it to show the change
                    if (matchMedia('(max-width: 699px)').matches) setOpen(false);
                    onFocus?.(f);
                  }}
                />
                ),
              )
            ) : (
              <p className="why tray-empty">Nothing to review.</p>
            )
          ) : st.activity.length ? (
            st.activity.map((a) => <ActivityRow key={a.id} a={a} />)
          ) : (
            <p className="why tray-empty">No activity yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
