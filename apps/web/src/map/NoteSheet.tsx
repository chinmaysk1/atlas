// UI6 #2: the note sheet. Clicking a note/task row in a district sheet opens this second sheet flush
// against that sheet's free side (Sheets.tsx places both every frame). The note is the focus: title,
// type + status (checkbox, due date), the whole body (markdown, autosave, history), links (Connect…),
// attachments, and a ⋯ menu (rename, move, connect, delete). Phone: a bottom sheet (BottomSheet.ts).
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as RKE } from 'react';
import type { Node, Revision } from '@atlas/core/api';
import { atlas } from '../data/api';
import { ago } from '../data/time';
import { Icon } from './icons';
import { Tap } from './HapticTap';
import { useBottomSheet } from './BottomSheet';
import { Md } from './md';
import { itemLinks, kindLabel, patchItem, placeName, removeItem, removeLink, restoreRevision, saving, snippet, useStore } from './store';
import { CloseX } from './ui4/CloseX';
import { Icon4 } from './ui4/icons';
import { openMenu, type MenuItem } from './ui4/overlay';
import { pickerAt } from './ui6/Picker';
import { Attachments, useFileDrop, type AttachFocus } from './ui6/Attachments';
import { Locations } from './ui6/Locations';
import { dateToIso, dateValue } from './ui6/place';
import { Icon6 } from './ui6/icons';

const SAVE_MS = 700;

export interface NoteSheetProps {
  placeId: string;
  itemId: string;
  phone: boolean;
  onClose: () => void;
  bind: (el: HTMLElement | null) => void;
  /** A search hit inside one of its files: open that file (at its page). */
  focus?: AttachFocus | null;
}

export function NoteSheet({ placeId, itemId, phone, onClose, bind, focus }: NoteSheetProps) {
  const s = useStore();
  const node = s.nodes[itemId];
  const drop = useFileDrop(node && !node.deletedAt ? itemId : null);
  // the item went away (deleted here or elsewhere, or moved to another place): close
  const gone = !node || !!node.deletedAt || node.parentId !== placeId;
  useEffect(() => {
    if (gone && s.loaded[placeId]) onClose();
  }, [gone, s.loaded, placeId, onClose]);
  // PHONE: an Apple Maps–style bottom sheet (BottomSheet.ts); desktop: beside its place's sheet
  const el = useRef<HTMLElement | null>(null);
  const bs = useBottomSheet(el, { open: phone, onClose });
  const ref = useCallback(
    (e: HTMLElement | null) => {
      el.current = e;
      bind(e);
    },
    [bind],
  );
  return (
    <section ref={ref} className={`nsheet${phone ? ' phone bsheet' : ''}${drop.over ? ' drop' : ''}`} data-item={itemId} data-place={placeId} data-snap={phone ? bs.snap : undefined} aria-label={node ? `${kindLabel(node)}: ${node.title}` : 'Note'} style={{ visibility: 'hidden' }} onPointerDown={(e) => e.stopPropagation()} {...drop.handlers}>
      {phone && (
        <Tap
          className="bs-grab"
          aria-label={bs.snap === 'full' ? 'Make the note smaller' : 'Make the note bigger'}
          title="Drag to resize"
          onClick={() => bs.snapTo(bs.snap === 'peek' ? 'half' : bs.snap === 'half' ? 'full' : 'half')}
        >
          <span />
        </Tap>
      )}
      {node && !gone ? <NoteBody key={node.id} node={node} phone={phone} onClose={onClose} focus={focus} /> : <p className="ns-empty">Loading…</p>}
      {drop.over && (
        <div className="ns-drop" aria-hidden="true">
          Drop to attach
        </div>
      )}
    </section>
  );
}

function NoteBody({ node, phone, onClose, focus }: { node: Node; phone: boolean; onClose: () => void; focus?: AttachFocus | null }) {
  const s = useStore();
  const isTask = node.kind === 'task';
  const done = node.status === 'done';
  const [title, setTitle] = useState(node.title);
  const [body, setBody] = useState(node.bodyMd);
  const [editing, setEditing] = useState(false);
  const [hist, setHist] = useState<Revision[] | null | 'error'>(null);
  const [showHist, setShowHist] = useState(false);
  const [addingLoc, setAddingLoc] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const last = useRef({ title: node.title, body: node.bodyMd });
  const live = useRef({ title, body, dropped: false });
  live.current = { title, body, dropped: live.current.dropped };
  const titleFocus = useRef(false);

  // someone else changed it (another tab, an agent): follow, unless we're typing in that field
  useEffect(() => {
    if (!titleFocus.current && node.title !== last.current.title) {
      setTitle(node.title);
      last.current.title = node.title;
    }
    if (!editing && node.bodyMd !== last.current.body) {
      setBody(node.bodyMd);
      last.current.body = node.bodyMd;
    }
  }, [node.title, node.bodyMd, editing]);

  const commit = useCallback(() => {
    const l = live.current;
    if (l.dropped) return;
    const patch: { title?: string; bodyMd?: string } = {};
    const t = l.title.trim() || last.current.title;
    if (t !== last.current.title) patch.title = t;
    const b = l.body.replace(/\s+$/, '');
    if (b !== last.current.body) patch.bodyMd = b;
    if (!Object.keys(patch).length) return;
    last.current = { title: patch.title ?? last.current.title, body: patch.bodyMd ?? last.current.body };
    patchItem(node.id, patch);
  }, [node.id]);

  // autosave a moment after the last keystroke; closing or swapping saves what's typed
  useEffect(() => {
    const t = setTimeout(commit, SAVE_MS);
    return () => clearTimeout(t);
  }, [title, body, commit]);
  useEffect(() => () => commit(), [commit]);

  const dirty = title.trim() !== last.current.title || body.replace(/\s+$/, '') !== last.current.body;
  const hint = dirty || saving(s, node.id) ? 'Saving…' : 'Saved';

  const openHistory = async () => {
    if (showHist) return setShowHist(false);
    commit();
    setShowHist(true);
    setHist(null);
    try {
      setHist(await atlas.listRevisions(node.id));
    } catch {
      setHist('error');
    }
  };
  const restore = async (r: Revision) => {
    const res = await restoreRevision(node.id, r.id);
    if (res) {
      last.current = { title: res.node.title, body: res.node.bodyMd };
      setTitle(res.node.title);
      setBody(res.node.bodyMd);
      setShowHist(false);
    }
  };
  const remove = () => {
    live.current.dropped = true;
    removeItem(node.id);
    onClose();
  };
  const rename = () => {
    titleRef.current?.focus();
    titleRef.current?.select();
  };
  const menuItems = (el: Element | null): MenuItem[] => [
    { label: 'Rename', icon: <Icon4.pencil />, run: rename },
    { label: 'Move to…', icon: <Icon.move />, run: () => pickerAt('move', node.id, el) },
    { label: 'Connect to…', icon: <Icon.link />, run: () => pickerAt('connect', node.id, el) },
    { label: 'Add location', icon: <Icon6.folder />, run: () => setAddingLoc(true) },
    { label: 'History', icon: <Icon.history />, run: () => void openHistory() },
    { label: 'Delete', icon: <Icon.trash />, danger: true, run: remove },
  ];
  const keys = (e: RKE) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      commit();
      setEditing(false);
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      commit();
      setEditing(false);
    }
  };
  const links = itemLinks(s, node.id);
  const placeLinks = Object.values(s.links)
    .filter((l) => !l.deletedAt && (l.src === node.id || l.dst === node.id))
    .map((l) => ({ linkId: l.id, other: l.src === node.id ? l.dst : l.src }))
    .filter((x) => s.places[x.other]);

  return (
    <>
      <header className="ns-head">
        {phone ? (
          <Tap className="ns-ib ns-back" aria-label={`Back to ${placeName(node.parentId ?? '')}`} title="Back" onClick={onClose}>
            <Icon.back />
          </Tap>
        ) : (
          <span className={`ns-kind k-${isTask ? 'task' : 'note'}`} aria-hidden="true">
            {isTask ? <Icon.task /> : <Icon.note />}
          </span>
        )}
        <input
          ref={titleRef}
          className="ns-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={() => (titleFocus.current = true)}
          onBlur={() => {
            titleFocus.current = false;
            commit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              setTitle(last.current.title);
              (e.target as HTMLInputElement).blur();
            }
          }}
          aria-label="Title"
          title="Click to rename (F2)"
          maxLength={300}
          spellCheck={false}
        />
        <Tap
          className="ns-ib"
          aria-label={`More for “${node.title}”`}
          title="Rename, move, connect, add location, history, delete"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(r.left, r.bottom + 4, menuItems(e.currentTarget), node.title);
          }}
        >
          <Icon4.more />
        </Tap>
        {!phone && <CloseX label="Close note" onClick={onClose} />}
      </header>
      <div className="ns-meta">
        {isTask ? (
          <>
            <Tap className={`ns-status${done ? ' done' : ''}`} aria-pressed={done} onClick={() => patchItem(node.id, { status: done ? 'open' : 'done' })} title={done ? 'Mark open' : 'Mark done'}>
              <span className="cb">{done && <Icon.check />}</span>
              {done ? 'Done' : 'Open'}
            </Tap>
            <label className="ns-due" title="Due date">
              <span>Due</span>
              <input type="date" value={dateValue(node.dueAt)} onChange={(e) => patchItem(node.id, { dueAt: dateToIso(e.target.value) })} aria-label="Due date" />
            </label>
            {node.dueAt && (
              <Tap className="ns-clear" aria-label="Clear due date" title="Clear due date" onClick={() => patchItem(node.id, { dueAt: null })}>
                <Icon.x />
              </Tap>
            )}
          </>
        ) : (
          <span className="ns-type">{kindLabel(node)}</span>
        )}
        <span className="ns-when">{ago(node.updatedAt)}</span>
        <span className="ns-hint" aria-live="polite" data-saving={hint === 'Saving…' ? '1' : '0'}>
          {hint}
        </span>
      </div>
      <div className="ns-scroll">
        <div className="ns-body">
          {editing ? (
            <textarea
              autoFocus
              value={body}
              onChange={(e) => setBody(e.target.value)}
              onKeyDown={keys}
              onBlur={() => {
                commit();
                setEditing(false);
              }}
              aria-label={isTask ? 'Task details' : 'Note'}
              placeholder="Write here. **bold**, *italic*, - lists"
            />
          ) : null}
          {editing ? (
            // PHONE PASS: typing saves by itself; a visible Done ends editing (never keyboard-only)
            <div className="ns-editbar">
              <span>{hint === 'Saving…' ? 'Saving…' : 'Saved as you type'}</span>
              <Tap
                type="button"
                className="ns-done"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  commit();
                  setEditing(false);
                }}
              >
                Done
              </Tap>
            </div>
          ) : (
            <button className="ns-read" onClick={() => setEditing(true)} title="Click to edit">
              <Md text={node.bodyMd} empty={isTask ? 'Add details' : 'Write something'} />
              <span className="ns-edit-ic" aria-hidden="true">
                <Icon4.pencil />
              </span>
            </button>
          )}
        </div>
        <div className="ns-sec">
          <div className="ns-sec-h">
            <span>Links</span>
            <Tap className="ns-btn" onClick={(e) => pickerAt('connect', node.id, e.currentTarget)} title="Link this to a note, task or place">
              <Icon.link />
              Connect…
            </Tap>
          </div>
          {links.length + placeLinks.length === 0 ? (
            <p className="ns-none">No links yet.</p>
          ) : (
            <div className="ns-links">
              {[...links.map((l) => ({ linkId: l.linkId, title: l.title, place: false })), ...placeLinks.map((l) => ({ linkId: l.linkId, title: placeName(l.other), place: true }))].map((l) => (
                <span key={l.linkId} className={`ns-chip${l.place ? ' place' : ''}`} title={l.title}>
                  {l.place ? <i /> : <Icon.link />}
                  <span className="t">{l.title}</span>
                  <button aria-label={`Remove link to ${l.title}`} title="Remove link" onClick={() => removeLink(l.linkId)}>
                    <Icon.x />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        <Locations key={'loc:' + node.id} nodeId={node.id} adding={addingLoc} onFormClosed={() => setAddingLoc(false)} />
        <Attachments nodeId={node.id} focus={focus} />
        <div className="ns-sec">
          <div className="ns-sec-h">
            <span>History</span>
            <Tap className={`ns-btn${showHist ? ' on' : ''}`} onClick={() => void openHistory()} aria-expanded={showHist}>
              <Icon.history />
              {showHist ? 'Hide' : 'Show'}
            </Tap>
          </div>
          {showHist && (
            <div className="ns-hist" aria-label="History">
              {hist === null && <p className="ns-none">Loading…</p>}
              {hist === 'error' && <p className="ns-none">History needs a connection.</p>}
              {Array.isArray(hist) && hist.length === 0 && <p className="ns-none">No earlier versions.</p>}
              {Array.isArray(hist) &&
                hist.map((r, i) => (
                  <div className="ns-rev" key={r.id}>
                    <span className="tx">
                      <span className="tt">{r.snapshot.title}</span>
                      <span className="tc">
                        {ago(r.at)} · {r.actor === 'you' ? 'You' : r.actor} · {r.reason}
                        {snippet(r.snapshot.bodyMd) ? ` · ${snippet(r.snapshot.bodyMd).slice(0, 48)}` : ''}
                      </span>
                    </span>
                    {i === 0 ? (
                      <span className="cur">Current</span>
                    ) : (
                      <button className="btn sm" onClick={() => void restore(r)}>
                        Restore
                      </button>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
