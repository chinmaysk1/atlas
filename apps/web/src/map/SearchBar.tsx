import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { searchIndex, type SearchItem } from '../fixtures';
import { Icon } from './icons';

const RECENT = ['spotter', 't6', 'n7'];

function score(it: SearchItem, q: string) {
  const t = it.title.toLowerCase();
  if (t.startsWith(q)) return 4;
  if (new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(t)) return 3;
  if (t.includes(q)) return 2;
  const words = q.split(/\s+/).filter((w) => w.length > 2);
  return words.length && words.some((w) => t.includes(w)) ? 1 : 0;
}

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

export function SearchBar({ onPick }: { onPick: (id: string, kind: SearchItem['kind'], placeId: string) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [act, setAct] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const qq = q.trim();
  const results = useMemo(() => {
    if (!qq) return RECENT.map((id) => searchIndex.find((s) => s.id === id)!).filter(Boolean);
    const ql = qq.toLowerCase();
    return searchIndex
      .map((it) => [score(it, ql) + (it.kind === 'place' ? 0.3 : 0), it] as const)
      .filter(([s]) => s > 0.3)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 6)
      .map(([, it]) => it);
  }, [qq]);
  const n = results.length + (qq ? 1 : 0);

  const choose = (i: number) => {
    const r = results[i];
    if (r) onPick(r.id, r.kind, r.placeId);
    setQ('');
    setOpen(false);
    input.current?.blur();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      setAct((a) => (a + 1) % Math.max(1, n));
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      setAct((a) => (a + n - 1) % Math.max(1, n));
      e.preventDefault();
    } else if (e.key === 'Enter') choose(act);
    else if (e.key === 'Escape') {
      setOpen(false);
      input.current?.blur();
    }
  };

  return (
    <>
      <div className={`glass search${open ? ' focus' : ''}`}>
        <Icon.search />
        <input
          ref={input}
          value={q}
          placeholder="Search or add a thought"
          aria-label="Search or add a thought"
          onChange={(e) => {
            setQ(e.target.value);
            setAct(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={key}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      {open && (
        <div className="glass-strong sdrop" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {!qq && <div className="sd-h">Recent</div>}
          {results.map((r, i) => (
            <div key={r.kind + r.id} className={`sr${i === act ? ' act' : ''}`} role="option" aria-selected={i === act} onMouseEnter={() => setAct(i)} onClick={() => choose(i)}>
              <span className={`ti k-${r.kind}`}>{r.kind === 'place' ? <Icon.pin /> : r.kind === 'note' ? <Icon.note /> : <Icon.task />}</span>
              <span className="tx">
                <span className="tt">
                  <Mark text={r.title} q={qq} />
                </span>
                <span className="tc">{r.crumb}</span>
              </span>
            </div>
          ))}
          {qq && (
            <>
              {results.length > 0 && <div className="sdiv" />}
              <div className={`sr add${act === results.length ? ' act' : ''}`} role="option" aria-selected={act === results.length} onMouseEnter={() => setAct(results.length)} onClick={() => choose(results.length)}>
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
    </>
  );
}
