// One bar to search or add: results come from the search API as you type (the last row adds your text as a
// new thought), hover or arrow keys light up the place on the map, and adding opens a card where you pick
// the type, the home and the links before it drops a pin.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { HomeSuggestion, LinkSuggestion, NodeKind, SearchResult, SuggestHomeResult } from '@atlas/core/api';
import { atlas } from '../data/api';
import { Icon } from './icons';
import { addWithHome, breadcrumb, createItemWithLinks, getState, isPlaceKind, useStore } from './store';
import { CloseX } from './ui4/CloseX';
import { useLast, usePresence } from './ui4/presence';
import { Icon6 } from './ui6/icons';
import { useDismiss } from './drafts';
import { AskIcon, AskPanel } from './ask/AskPanel';
import { endAsk, sendAsk, setAskOn, useAsk } from './ask/store';
import { haptic } from '../haptics';
import { Tap } from './HapticTap';
import './ask/ask.css';

const RECENT_KEY = 'atlas.recent.v1';
type Recent = Pick<SearchResult, 'id' | 'kind' | 'title' | 'placeId' | 'breadcrumb'>;

function loadRecent(): Recent[] {
  try {
    const r = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as Recent[];
    return Array.isArray(r) ? r.slice(0, 5) : [];
  } catch {
    return [];
  }
}
function pushRecent(r: Recent) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([r, ...loadRecent().filter((x) => x.id !== r.id)].slice(0, 5)));
  } catch {
    /* storage can be unavailable */
  }
}

const crumbText = (c: { title: string }[]) => c.map((x) => x.title).join(' › ');

function Mark({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <b>{text.slice(i, i + q.length)}</b>
      {text.slice(i + q.length)}
    </>
  );
}

/** What search can still do without a connection: titles in what is already loaded. */
function localSearch(q: string): SearchResult[] {
  const s = getState();
  const ql = q.toLowerCase();
  const out: SearchResult[] = [];
  const crumb = (id: string | null) => {
    const names: { id: string; title: string; kind: NodeKind }[] = [];
    for (let p = id ? s.places[id]?.parentId : null; p; p = s.places[p]?.parentId) names.unshift({ id: p, title: s.places[p]?.name ?? '', kind: s.places[p]?.kind ?? 'place' });
    return names;
  };
  for (const p of Object.values(s.places)) {
    if (p.name.toLowerCase().includes(ql)) out.push({ id: p.id, kind: p.kind, title: p.name, snippet: '', status: null, score: 3, via: 'title', viaTitle: null, breadcrumb: crumb(p.id), placeId: p.id, updatedAt: '' });
  }
  for (const n of Object.values(s.nodes)) {
    if (n.deletedAt || isPlaceKind(n.kind) || !n.parentId) continue;
    if (n.title.toLowerCase().includes(ql)) {
      out.push({ id: n.id, kind: n.kind, title: n.title, snippet: '', status: n.status, score: 2, via: 'title', viaTitle: null, breadcrumb: [...crumb(n.parentId), { id: n.parentId, title: s.places[n.parentId]?.name ?? '', kind: 'place' }], placeId: n.parentId, updatedAt: n.updatedAt });
    }
  }
  return out.slice(0, 8);
}

export interface Added {
  nodeId: string;
  placeId: string;
  /** A new home was made for it (the land may be rising): show the growth, not the card. */
  grew?: boolean;
}

export function SearchBar({
  onPick,
  onAdded,
  onHighlight,
}: {
  onPick: (r: Pick<SearchResult, 'id' | 'kind' | 'placeId' | 'attachment'>) => void;
  onAdded: (a: Added) => void;
  onHighlight: (placeId: string | null) => void;
}) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [act, setAct] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [recent, setRecent] = useState<Recent[]>(loadRecent);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // AI mode: the bar asks Atlas (the user's Claude Code on the server) instead of searching
  const ai = useAsk();
  const aiOn = ai.on;
  const thread = aiOn && (ai.messages.length > 0 || !!ai.error);
  const qq = aiOn ? '' : q.trim();
  // UI4 #7: results and the add card animate out too
  const dropP = usePresence(open && !aiOn);
  const addP = usePresence(adding !== null);
  const lastAdding = useLast(adding);

  // live results (a short pause after typing; the latest answer wins)
  useEffect(() => {
    if (!qq) {
      setResults([]);
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    const t = setTimeout(async () => {
      let r: SearchResult[];
      try {
        r = await atlas.search(qq, { limit: 8 });
      } catch {
        r = localSearch(qq);
      }
      if (!cancelled) {
        setResults(r);
        setBusy(false);
        setAct(0);
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [qq]);

  const rows: (Recent | SearchResult)[] = useMemo(() => (qq ? results : recent), [qq, results, recent]);
  const n = rows.length + (qq ? 1 : 0);

  // light up the place of the active row on the map
  useEffect(() => {
    const r = open && !adding && !aiOn ? rows[act] : null;
    onHighlight(r?.placeId ?? null);
  }, [open, act, rows, adding, aiOn, onHighlight]);
  useEffect(() => () => onHighlight(null), [onHighlight]);

  // PHONE PASS: a tap outside closes the list or the add card; the typed text stays in the bar
  useDismiss(() => {
    setOpen(false);
    setAdding(null);
    input.current?.blur();
  });
  const close = () => {
    setQ('');
    setOpen(false);
    setAdding(null);
    input.current?.blur();
  };
  const choose = (i: number) => {
    const r = rows[i];
    if (r && i < rows.length) {
      if (r.placeId) {
        const rec: Recent = { id: r.id, kind: r.kind, title: r.title, placeId: r.placeId, breadcrumb: r.breadcrumb };
        pushRecent(rec);
        setRecent(loadRecent());
        onPick({ id: r.id, kind: r.kind, placeId: r.placeId, attachment: 'attachment' in r ? r.attachment : undefined });
      }
      return close();
    }
    if (qq) {
      setAdding(qq);
      setOpen(false);
    }
  };
  const toggleAi = () => {
    haptic('select'); // Android; on iPhone the button's hidden switch ticks
    if (aiOn) {
      endAsk();
      input.current?.blur();
      return;
    }
    setOpen(false);
    setAdding(null);
    setAskOn(true);
    input.current?.focus();
  };
  const key = (e: KeyboardEvent) => {
    if (aiOn) {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        if (!q.trim()) return;
        void sendAsk(q);
        setQ('');
        input.current?.blur();
      } else if (e.key === 'Escape') {
        input.current?.blur();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      setAct((a) => (a + 1) % Math.max(1, n));
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      setAct((a) => (a + n - 1) % Math.max(1, n));
      e.preventDefault();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(act);
    } else if (e.key === 'Escape') {
      setOpen(false);
      input.current?.blur();
    }
  };

  return (
    <>
      <div className={`glass search${open && !aiOn ? ' focus' : ''}${aiOn ? ' ai' : ''}${thread ? ' ai-thread' : ''}${ai.running ? ' ai-busy' : ''}`} data-ai={aiOn ? '1' : undefined}>
        {aiOn ? (
          <span className="ai-lead">
            <AskIcon.sparkle />
          </span>
        ) : (
          <Icon.search />
        )}
        {thread ? (
          // the conversation has its own box at the bottom of the panel; the bar is its header
          <span className="ai-title">{ai.running ? (ai.status ? `${ai.status}…` : ai.messages[ai.messages.length - 1]?.text ? 'Writing…' : 'Working…') : 'Ask Atlas'}</span>
        ) : (
          <input
            ref={input}
            value={q}
            placeholder={aiOn ? 'Ask Atlas…' : 'Search or add a thought'}
            aria-label={aiOn ? 'Ask Atlas' : 'Search or add a thought'}
            onChange={(e) => {
              setQ(e.target.value);
              if (aiOn) return;
              setAct(0);
              setOpen(true);
              setAdding(null);
            }}
            onFocus={() => !aiOn && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onKeyDown={key}
            autoComplete="off"
            spellCheck={aiOn}
            enterKeyHint={aiOn ? 'send' : 'search'}
            role={aiOn ? undefined : 'combobox'}
            aria-expanded={aiOn ? undefined : open}
            aria-controls={aiOn ? undefined : 'search-list'}
          />
        )}
        {!aiOn && (open || q) && <CloseX label={q ? 'Clear search' : 'Close search'} onClick={close} className="ui4-x-search" />}
        {thread && <CloseX label="Close AI mode" onClick={toggleAi} className="ui4-x-search ai-x" />}
        <Tap
          type="button"
          className={`ai-toggle${aiOn ? ' on' : ''}`}
          aria-pressed={aiOn}
          aria-label={aiOn ? 'AI mode on: tap to turn it off' : 'AI mode: ask Atlas'}
          title={aiOn ? 'Turn off AI mode (ends the conversation)' : 'AI mode: ask Atlas to answer or make changes'}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggleAi}
        >
          <AskIcon.sparkle />
        </Tap>
      </div>
      {thread && <AskPanel />}
      {dropP.mounted && (
        <div id="search-list" className="glass-strong sdrop" data-state={dropP.state} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {!qq && rows.length > 0 && <div className="sd-h">Recent</div>}
          {!qq && rows.length === 0 && <div className="sd-h">Type to search, or add a thought</div>}
          {qq && busy && rows.length === 0 && <div className="sd-h">Searching…</div>}
          {rows.map((r, i) => {
            // UI6: a hit inside a file shows the file, its page and the matching text
            const att = 'attachment' in r ? r.attachment : null;
            return (
              <div key={att ? `${r.id}:${att.id}` : r.id} className={`sr${i === act ? ' act' : ''}${att ? ' att' : ''}`} role="option" aria-selected={i === act} onMouseEnter={() => setAct(i)} onClick={() => choose(i)}>
                <span className={`ti k-${att ? 'file' : isPlaceKind(r.kind) ? 'place' : r.kind === 'task' ? 'task' : 'note'}`}>{att ? <Icon6.clip /> : isPlaceKind(r.kind) ? <Icon.pin /> : r.kind === 'task' ? <Icon.task /> : <Icon.note />}</span>
                <span className="tx">
                  <span className="tt">
                    <Mark text={att ? att.filename : r.title} q={qq} />
                    {att?.page ? <span className="pg"> · page {att.page}</span> : null}
                  </span>
                  {att && 'snippet' in r && r.snippet && (
                    <span className="sn">
                      <Mark text={r.snippet} q={qq} />
                    </span>
                  )}
                  <span className="tc">{att ? `In “${r.title}” · ${crumbText(r.breadcrumb)}` : crumbText(r.breadcrumb) || 'Area'}</span>
                </span>
              </div>
            );
          })}
          {qq && (
            <>
              {rows.length > 0 && <div className="sdiv" />}
              <div className={`sr add${act === rows.length ? ' act' : ''}`} role="option" aria-selected={act === rows.length} onMouseEnter={() => setAct(rows.length)} onClick={() => choose(rows.length)}>
                <span className="ti k-add">
                  <Icon.add />
                </span>
                <span className="tx">
                  <span className="tt">Add “{qq}” as a new thought</span>
                </span>
                <span className="kbd">↩</span>
              </div>
            </>
          )}
        </div>
      )}
      {addP.mounted && lastAdding !== null && (
        <AddCard
          key={lastAdding}
          state={addP.state}
          text={lastAdding}
          onCancel={() => {
            setAdding(null);
            input.current?.focus();
          }}
          onAdded={(a) => {
            close();
            onAdded(a);
          }}
        />
      )}
    </>
  );
}

const KINDS: { id: Extract<NodeKind, 'note' | 'task' | 'idea' | 'decision' | 'someday'>; label: string }[] = [
  { id: 'note', label: 'Note' },
  { id: 'task', label: 'Task' },
  { id: 'idea', label: 'Idea' },
  { id: 'decision', label: 'Decision' },
  { id: 'someday', label: 'Someday' },
];

/** Home choice meaning "make the suggested new place". */
const NEW = '__new';

/** "New place: Groceries in Personal" (or "New area: Outdoors"), with its reason. */
function NewHomeRow({ c, on, best, onPick }: { c: NonNullable<SuggestHomeResult['create']>; on: boolean; best?: boolean; onPick: () => void }) {
  const where = c.breadcrumb.length ? c.breadcrumb[0]!.title : '';
  return (
    <button className={`ac-row new${on ? ' on' : ''}`} role="radio" aria-checked={on} onClick={onPick}>
      <span className="radio" />
      <span className="tx">
        <span className="tt">
          {c.kind === 'area' ? `New area: ${c.title}` : `New place: ${c.title}${where ? ` in ${where}` : ''}`}
          {best && <em>Best match</em>}
        </span>
        <span className="tc">{c.reason}</span>
      </span>
    </button>
  );
}

/** The card after "Add": type, home (best + 2 alternates), suggested links with reasons, then Add. */
function AddCard({ text, onCancel, onAdded, state = 'open' }: { text: string; onCancel: () => void; onAdded: (a: Added) => void; state?: 'open' | 'closing' }) {
  const st = useStore();
  const [title, setTitle] = useState(text);
  const [kind, setKind] = useState<(typeof KINDS)[number]['id']>('note');
  const [sug, setSug] = useState<SuggestHomeResult | null>(null);
  const [failed, setFailed] = useState(false);
  const [home, setHome] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [more, setMore] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // ask for homes and links whenever the text or the type changes (after a short pause)
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    const t = setTimeout(async () => {
      try {
        const r = await atlas.suggestHome(title.trim() || text, kind === 'task' ? 'task' : kind);
        if (cancelled) return;
        setSug(r);
        setHome((h) => {
          if (h === NEW) return r.create ? NEW : (r.home?.nodeId ?? null);
          if (h && [r.home, ...r.alternates].some((x) => x?.nodeId === h)) return h;
          return r.createFirst && r.create ? NEW : (r.home?.nodeId ?? null);
        });
        setPicked((p) => Object.fromEntries(r.links.map((l) => [l.nodeId, p[l.nodeId] ?? true])));
      } catch {
        if (!cancelled) setFailed(true);
      }
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [title, kind, text]);

  useEffect(() => {
    const k = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onCancel();
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onCancel]);

  // homes to offer: what the server suggested, plus everything for "somewhere else" (and offline)
  const homes: HomeSuggestion[] = sug ? ([sug.home, ...sug.alternates].filter(Boolean) as HomeSuggestion[]) : [];
  const all = Object.values(st.places)
    .filter((p) => p.kind !== 'area')
    .map((p) => ({ id: p.id, name: p.name, crumb: breadcrumb(p.id) }));
  const create = sug?.create ?? null;
  const homeOk = (home === NEW && !!create) || (!!home && !!st.places[home]);
  const [busy, setBusy] = useState('');
  const add = async () => {
    const t = title.trim();
    if (!t || !home) return;
    const linkIds = (sug?.links ?? []).filter((l) => picked[l.nodeId]).map((l) => l.nodeId);
    if (home === NEW && create) {
      // a new place (or area) and the thought in it, in one go (online: the server finds the spot)
      setBusy('Making room…');
      const r = await addWithHome({ kind, title: t, home: { kind: create.kind, title: create.title, parentId: create.parentId, kit: create.kit, high: create.high } }, linkIds);
      if (typeof r === 'string') return setBusy(r);
      onAdded({ ...r, grew: true });
      return;
    }
    const id = createItemWithLinks({ placeId: home, kind, title: t }, linkIds);
    onAdded({ nodeId: id, placeId: home });
  };

  return (
    <div ref={ref} className="glass-strong addcard" data-state={state} role="dialog" aria-label="Add a thought" onMouseDown={(e) => e.stopPropagation()}>
      <div className="ac-title">
        <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Thought" spellCheck={false} onKeyDown={(e) => e.key === 'Enter' && homeOk && void add()} />
        <CloseX label="Cancel" onClick={onCancel} />
      </div>
      <div className="ac-chips" role="radiogroup" aria-label="Type">
        {KINDS.map((k) => (
          <button key={k.id} className={`chip${kind === k.id ? ' on' : ''}`} role="radio" aria-checked={kind === k.id} onClick={() => setKind(k.id)}>
            {k.label}
          </button>
        ))}
      </div>
      <div className="ac-h">
        Home
        <span className="info" tabIndex={0} aria-label="Why these homes" title="Best match first, then two others. Based on the words in your thought and what each place already holds.">
          <Icon.info />
        </span>
      </div>
      <div className="ac-list" role="radiogroup" aria-label="Home">
        {!sug && !failed && <p className="why">Finding a home…</p>}
        {failed && <p className="why">Offline, so pick a home yourself.</p>}
        {create && sug?.createFirst && <NewHomeRow c={create} on={home === NEW} best onPick={() => setHome(NEW)} />}
        {homes.map((h, i) => (
          <button key={h.nodeId} className={`ac-row${home === h.nodeId ? ' on' : ''}`} role="radio" aria-checked={home === h.nodeId} onClick={() => setHome(h.nodeId)}>
            <span className="radio" />
            <span className="tx">
              <span className="tt">
                {h.title}
                {i === 0 && !sug?.createFirst && <em>Best match</em>}
              </span>
              <span className="tc">{h.reason}</span>
            </span>
          </button>
        ))}
        {create && !sug?.createFirst && <NewHomeRow c={create} on={home === NEW} onPick={() => setHome(NEW)} />}
        {(more || failed || (sug && homes.length === 0)) && (
          <select className="ac-select" aria-label="Choose another home" value={homeOk ? home! : ''} onChange={(e) => setHome(e.target.value || null)}>
            <option value="">Choose a place…</option>
            {all.map((p) => (
              <option key={p.id} value={p.id}>
                {p.crumb ? `${p.crumb} › ${p.name}` : p.name}
              </option>
            ))}
          </select>
        )}
        {!more && !failed && homes.length > 0 && (
          <button className="link ac-more" onClick={() => setMore(true)}>
            Somewhere else…
          </button>
        )}
      </div>
      {sug && sug.links.length > 0 && (
        <>
          <div className="ac-h">Links</div>
          <div className="ac-list">
            {sug.links.map((l: LinkSuggestion) => (
              <button key={l.nodeId} className={`ac-row${picked[l.nodeId] ? ' on' : ''}`} role="checkbox" aria-checked={!!picked[l.nodeId]} onClick={() => setPicked((p) => ({ ...p, [l.nodeId]: !p[l.nodeId] }))}>
                <span className="check">{picked[l.nodeId] && <Icon.check />}</span>
                <span className="tx">
                  <span className="tt">{l.title}</span>
                  <span className="tc">{l.reason}</span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="ac-bar">
        {busy && <span className="ac-busy">{busy}</span>}
        <Tap className="btn" onClick={onCancel}>
          Cancel
        </Tap>
        <Tap className="btn pri" disabled={!title.trim() || !homeOk || busy === 'Making room…'} onClick={() => void add()}>
          Add
        </Tap>
      </div>
    </div>
  );
}
