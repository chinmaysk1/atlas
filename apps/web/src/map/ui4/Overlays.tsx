// UI round 4 (#9): menu at the cursor, rename field, delete question. Mounted once by the map screen.
// Right-click a label (area, district or place) or a sheet's title for Rename / Delete.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import { getState, removeNode, renameNode, useStore } from '../store';
import { CloseX } from './CloseX';
import { Icon4 } from './icons';
import { askDelete, closeConfirm, closeMenu, endRename, openMenu, renameAtLabel, useOverlay, type MenuItem } from './overlay';
import { useLast, usePresence } from './presence';

const KIND: Record<string, string> = { area: 'area', district: 'district', place: 'place' };

/** Rename / (Move) / Delete for a place, district or area. */
export function placeMenuItems(id: string, rename: () => void, move?: () => void): MenuItem[] {
  const items: MenuItem[] = [{ label: 'Rename', icon: <Icon4.pencil />, run: rename }];
  if (move) items.push({ label: 'Move', icon: <Icon.move />, run: move });
  items.push({ label: 'Delete', icon: <Icon.trash />, danger: true, run: () => askDelete(id) });
  return items;
}

function Menu() {
  const { menu } = useOverlay();
  const pres = usePresence(!!menu, 120);
  const m = useLast(menu);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !m) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = Math.min(m.x, innerWidth - w - 8), y = m.y + h > innerHeight - 8 ? m.y - h : m.y;
    el.style.transform = `translate3d(${Math.round(Math.max(8, x))}px,${Math.round(Math.max(8, y))}px,0)`;
  }, [m]);
  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && closeMenu();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeMenu();
    };
    const t = setTimeout(() => document.addEventListener('pointerdown', down, true));
    addEventListener('keydown', key, true);
    addEventListener('wheel', closeMenu, { passive: true });
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key, true);
      removeEventListener('wheel', closeMenu);
    };
  }, [menu]);
  if (!pres.mounted || !m) return null;
  return (
    <div ref={ref} className="ui4-menu glass-strong" role="menu" aria-label={m.title ?? 'Actions'} data-state={pres.state} onContextMenu={(e) => e.preventDefault()}>
      {m.title && <div className="ui4-menu-h">{m.title}</div>}
      {m.items.map((it) => (
        <button
          key={it.label}
          role="menuitem"
          className={it.danger ? 'danger' : ''}
          onClick={() => {
            closeMenu();
            it.run();
          }}
        >
          <span className="ic">{it.icon}</span>
          {it.label}
        </button>
      ))}
    </div>
  );
}

function RenameField() {
  const { rename } = useOverlay();
  return rename ? <RenameBox key={rename.id} rename={rename} /> : null;
}

function RenameBox({ rename }: { rename: { id: string; anchor: () => DOMRect | null } }) {
  const st = useStore();
  const ref = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = rename.id;
  const cur = st.places[id]?.name ?? st.nodes[id]?.title ?? '';
  const [text, setText] = useState(cur);
  const done = useRef(false);
  // follow the anchor (a label moves with the map)
  useLayoutEffect(() => {
    if (!rename) return;
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = ref.current;
      const r = rename.anchor();
      if (!el) return;
      if (!r) {
        el.style.visibility = 'hidden';
        return;
      }
      const w = el.offsetWidth, h = el.offsetHeight;
      const x = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8);
      const y = Math.min(Math.max(8, r.top + r.height / 2 - h / 2), innerHeight - h - 8);
      el.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
      el.style.visibility = 'visible';
      if (!el.dataset.focused) {
        el.dataset.focused = '1';
        input.current?.focus();
        input.current?.select();
      }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [rename]);
  const save = () => {
    if (done.current) return;
    done.current = true;
    renameNode(id, text);
    endRename();
  };
  const cancel = () => {
    done.current = true;
    endRename();
  };
  const kind = st.places[id]?.kind;
  return (
    <form
      ref={ref}
      className="ui4-rename glass-strong"
      style={{ visibility: 'hidden' }}
      aria-label={`Rename ${cur}`}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <input
        ref={input}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            e.preventDefault();
            cancel();
          }
        }}
        onBlur={save}
        aria-label={`New name for ${kind ? KIND[kind] : 'item'}`}
        maxLength={120}
        spellCheck={false}
        enterKeyHint="done"
      />
      <button type="submit" className="btn pri sm" onMouseDown={(e) => (e.preventDefault(), save())}>
        Save
      </button>
      <CloseX label="Cancel rename" onClick={cancel} />
    </form>
  );
}

function Confirm() {
  const { confirm } = useOverlay();
  const pres = usePresence(!!confirm);
  const c = useLast(confirm);
  const del = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!confirm) return;
    del.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      closeConfirm();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [confirm]);
  if (!pres.mounted || !c) return null;
  const parts = [c.places ? `${c.places} ${c.places === 1 ? 'place' : 'places'}` : '', c.items ? `${c.items} ${c.items === 1 ? 'note or task' : 'notes and tasks'}` : ''].filter(Boolean);
  const kind = KIND[getState().places[c.id]?.kind ?? 'place'] ?? 'place';
  return (
    <div className="ui4-scrim" data-state={pres.state} onPointerDown={(e) => e.target === e.currentTarget && closeConfirm()}>
      <div className="ui4-confirm glass-strong" role="alertdialog" aria-label={`Delete ${c.name}?`} data-state={pres.state}>
        <div className="ui4-confirm-top">
          <h3>Delete “{c.name}”?</h3>
          <CloseX label="Cancel" onClick={closeConfirm} />
        </div>
        <p>
          This {kind} has {parts.join(' and ')}. They go with it. You can undo this right after.
        </p>
        <div className="ui4-confirm-bar">
          <button className="btn" onClick={closeConfirm}>
            Cancel
          </button>
          <button
            ref={del}
            className="btn danger"
            onClick={() => {
              closeConfirm();
              removeNode(c.id);
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

/** Right-click on a label or a sheet's title: Rename / Delete. */
function useContextMenus() {
  useEffect(() => {
    const f = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      const lbl = t.closest?.<HTMLElement>('.lbl[data-id]');
      const head = t.closest?.<HTMLElement>('.msheet .sh-head');
      const id = lbl?.dataset.id ?? (head ? head.closest<HTMLElement>('.msheet')?.dataset.place : undefined);
      if (!id || !getState().places[id]) return;
      e.preventDefault();
      openMenu(e.clientX, e.clientY, placeMenuItems(id, () => renameAtLabel(id)), getState().places[id]!.name);
    };
    document.addEventListener('contextmenu', f);
    return () => document.removeEventListener('contextmenu', f);
  }, []);
}

/**
 * UI4 #7: closed panels are `visibility: hidden` (their glass isn't composited every frame), so the first
 * open would pay for rastering them. Warm them once, invisibly, a few seconds after start.
 */
function useWarmPanels() {
  useEffect(() => {
    const map = document.querySelector('.map');
    if (!map) return;
    let t2: ReturnType<typeof setTimeout> | undefined;
    const t = setTimeout(() => {
      map.classList.add('ui4-warm');
      t2 = setTimeout(() => map.classList.remove('ui4-warm'), 700);
    }, 4000);
    return () => {
      clearTimeout(t);
      clearTimeout(t2);
      map.classList.remove('ui4-warm');
    };
  }, []);
}

export function Ui4Overlays() {
  useContextMenus();
  useWarmPanels();
  return (
    <>
      <Menu />
      <RenameField />
      <Confirm />
    </>
  );
}
