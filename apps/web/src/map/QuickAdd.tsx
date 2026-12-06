// Click to create (PLAN §1b): a small box right where you clicked.
//   on a place, district or area -> add a note or task to it (Enter saves, Esc cancels);
//   on open land -> a new area (island zoom) or a new place in that district (district zoom).
// The box follows its spot on the ground as the map moves.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { World } from '../world/World';
import { safeRect } from './scene';
import { createItem, createPlace, placeName, toast } from './store';
import { CloseX } from './ui4/CloseX';
import { Tap } from './HapticTap';
import { useDraft } from './drafts';

export type Quick =
  | { mode: 'item'; target: string; ground: { x: number; z: number } | null; x: number; y: number }
  | { mode: 'area' | 'place'; parent: string | null; ground: { x: number; z: number }; x: number; y: number };

export function QuickAdd({ q, world, phone, onClose, onMade, state = 'open' }: { q: Quick; world: World | null; phone: boolean; onClose: () => void; onMade?: (id: string) => void; state?: 'open' | 'closing' }) {
  const ref = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const dot = useRef<HTMLDivElement>(null);
  const isItem = q.mode === 'item';
  // PHONE PASS: what was typed stays as a draft when the box closes by a tap outside (Cancel clears it)
  const dkey = `quick:${q.mode}:${isItem ? q.target : (q.parent ?? '')}`;
  const [text, setText] = useDraft(dkey, '');
  const [kind, setKind] = useDraft<'note' | 'task'>(`${dkey}:kind`, 'note');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const cancel = () => {
    setText('');
    onClose();
  };

  useEffect(() => {
    setErr('');
    setBusy(false);
    if (ref.current) delete ref.current.dataset.focused;
  }, [q]);

  // follow the clicked spot on the ground
  useLayoutEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const me = ref.current;
      if (!me) return;
      const p = q.ground && world ? world.screenAt(q.ground.x, q.ground.z) : { x: q.x, y: q.y, front: true };
      const S = safeRect(phone);
      const w = me.offsetWidth, h = me.offsetHeight;
      let x = p.x + 12, y = p.y + 12;
      if (x + w > S.r) x = p.x - 12 - w;
      if (y + h > S.b) y = p.y - 12 - h;
      x = Math.min(Math.max(x, S.l), S.r - w);
      y = Math.min(Math.max(y, S.t), S.b - h);
      me.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
      me.style.visibility = p.front ? 'visible' : 'hidden';
      // focus once it can take focus (a hidden field can't)
      if (p.front && !me.dataset.focused) {
        me.dataset.focused = '1';
        input.current?.focus();
      }
      if (dot.current) dot.current.style.transform = `translate3d(${Math.round(p.x)}px,${Math.round(p.y)}px,0)`;
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [q, world, phone]);

  // a press outside (not on the map, which sends its own taps) closes it
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.('.qadd, .map-canvas')) onClose();
    };
    document.addEventListener('pointerdown', down, true);
    return () => document.removeEventListener('pointerdown', down, true);
  }, [onClose]);

  const where = isItem ? placeName(q.target) : q.parent ? placeName(q.parent) : '';
  const title = isItem ? `Add to ${where}` : q.mode === 'area' ? 'New area here' : `New place in ${where}`;

  const submit = async () => {
    const t = text.trim();
    if (!t || busy) return;
    if (q.mode === 'item') {
      createItem({ placeId: q.target, kind, title: t });
      setText('');
      if (world?.zoomLevel === 'region') toast(`Added to ${where}`);
      onClose();
      return;
    }
    setBusy(true);
    setErr('');
    const r = await createPlace({ kind: q.mode, title: t, parentId: q.mode === 'place' ? q.parent : null, x: q.ground.x, z: q.ground.z });
    setBusy(false);
    if (typeof r === 'string') return setErr(r);
    setText('');
    onMade?.(r.id);
    onClose();
  };

  return (
    <>
      <div ref={dot} className="qadd-dot" aria-hidden="true" data-state={state} />
      <form
        ref={ref}
        className={`qadd glass-strong${phone ? ' phone' : ''}`}
        data-state={state}
        style={{ visibility: 'hidden' }}
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="qa-top">
          <p className="qa-h">{title}</p>
          <CloseX label="Cancel" onClick={cancel} />
        </div>
        <div className="qa-row">
          <input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                cancel();
              }
            }}
            placeholder={isItem ? (kind === 'note' ? 'Write a note' : 'Write a task') : q.mode === 'area' ? 'Name, e.g. Garden' : 'Name, e.g. Groceries'}
            aria-label={isItem ? (kind === 'note' ? 'Note' : 'Task') : 'Name'}
            enterKeyHint="done"
            disabled={busy}
          />
          {isItem && (
            <div className="seg mini two" role="tablist" aria-label="Kind">
              <span className="thumb" style={{ transform: `translateX(${kind === 'note' ? 0 : 100}%)` }} />
              <Tap type="button" role="tab" aria-selected={kind === 'note'} onMouseDown={(e) => e.preventDefault()} onClick={() => setKind('note')}>
                Note
              </Tap>
              <Tap type="button" role="tab" aria-selected={kind === 'task'} onMouseDown={(e) => e.preventDefault()} onClick={() => setKind('task')}>
                Task
              </Tap>
            </div>
          )}
        </div>
        {(busy || err) && <p className={`qa-s${err ? ' err' : ''}`}>{err || 'Making room…'}</p>}
        {/* PHONE PASS: a visible Save (never keyboard-only) and Cancel */}
        <div className="qa-bar">
          <Tap type="button" className="qa-cancel" onMouseDown={(e) => e.preventDefault()} onClick={cancel}>
            Cancel
          </Tap>
          <Tap type="submit" className="qa-save" disabled={!text.trim() || busy} onMouseDown={(e) => e.preventDefault()}>
            {isItem ? 'Save' : q.mode === 'area' ? 'Make area' : 'Make place'}
          </Tap>
        </div>
      </form>
    </>
  );
}
