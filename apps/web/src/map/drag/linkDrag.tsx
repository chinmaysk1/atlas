// Drag a sheet row to link it (UI4 item 2). While the drag is live, every other place that has no sheet
// on screen shows as a chip: at the place when it is on screen, else on the screen edge in its direction,
// so linking never needs a zoom change. Drop on a row, a sheet's name, a label or a chip. Esc or a right
// click cancels. Used by Sheets.tsx (its drag/drop block); the row content stays there.
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { World } from '../../world/World';
import { Icon } from '../icons';
import { safeRect } from '../scene';
import { getState, placeName, useStore } from '../store';
import { gapAt } from './reorder';
export { gapAt, reorderSort, type RowBox } from './reorder';

export interface LinkDrag {
  item: string;
  place: string;
  x0: number;
  y0: number;
  x: number;
  y: number;
  /** Past the drag threshold. */
  live: boolean;
  /** What it would link to: an item id or a place id. */
  over: string | null;
  /** Reordering: over its own list, the open row it would go before (null: after the last open row). */
  gap?: { before: string | null; y: number } | null;
  /** PHONE: lifted by a press and hold (a finger), not a mouse drag. */
  touch?: boolean;
}

/**
 * Over the dragged row's own sheet: where it would go in the list (rows count as far as the list shows them;
 * above the list is its top, below it the bottom of what shows), or null: outside its sheet, or over the
 * middle of another row (a link).
 */
export function reorderTarget(x: number, y: number, from: string, place: string): { before: string | null; y: number } | null {
  const sheet = document.querySelector<HTMLElement>(`.msheet[data-place="${place}"]`);
  const list = sheet?.querySelector<HTMLElement>('.sh-list');
  if (!sheet || !list) return null;
  const s = sheet.getBoundingClientRect();
  if (x < s.left || x > s.right || y < s.top || y > s.bottom) return null;
  const r = list.getBoundingClientRect();
  const rows = [...list.querySelectorAll<HTMLElement>('.sh-row[data-item]:not(.done)')]
    .map((el) => {
      const b = el.getBoundingClientRect();
      return { id: el.dataset.item!, top: Math.max(b.top, r.top), bottom: Math.min(b.bottom, r.bottom) };
    })
    .filter((b) => b.bottom - b.top > 4);
  const g = gapAt(rows, Math.min(Math.max(y, r.top), r.bottom), from);
  return g === 'link' ? null : g;
}

/** Places a dragged item can link to with a chip: every place, plus districts and areas that hold items. */
export function chipTargets(places: ReturnType<typeof getState>['places'], from: string): string[] {
  return Object.values(places)
    .filter((p) => p.id !== from && (p.kind === 'place' || p.counts.notes + p.counts.openTasks + p.counts.doneTasks > 0))
    .map((p) => p.id);
}

/** What a dragged row is over: a chip, another row (item link), a sheet's name or a place label (link to the place). */
export function dropTarget(x: number, y: number, from: string): string | null {
  for (const c of document.querySelectorAll<HTMLElement>('.ct-chip.lk[data-target]:not([hidden])')) {
    const r = c.getBoundingClientRect();
    if (x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6) return c.dataset.target!;
  }
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  const row = el.closest<HTMLElement>('[data-item]');
  if (row?.dataset.item && row.dataset.item !== from) return row.dataset.item;
  const head = el.closest<HTMLElement>('.msheet');
  if (head?.dataset.place && !row) return head.dataset.place;
  const lbl = el.closest<HTMLElement>('.lbl[data-id]');
  if (lbl?.dataset.id && getState().places[lbl.dataset.id]) return lbl.dataset.id;
  return null;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Esc or a right click cancels a live drag. */
export function useDragCancel(active: boolean, cancel: () => void) {
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      cancel();
    };
    const ctx = (e: MouseEvent) => {
      e.preventDefault();
      cancel();
    };
    addEventListener('keydown', key, true);
    addEventListener('contextmenu', ctx, true);
    return () => {
      removeEventListener('keydown', key, true);
      removeEventListener('contextmenu', ctx, true);
    };
  }, [active, cancel]);
}

/** The line from the dragged row to the pointer, the chips and the hint. */
export function LinkDragLayer({ drag, world, phone }: { drag: LinkDrag; world: World | null; phone: boolean }) {
  const s = useStore();
  const targets = chipTargets(s.places, drag.place);
  const chips = useRef(new Map<string, HTMLDivElement>());
  const from = useRef<{ x: number; y: number } | null>(null);
  if (!from.current) {
    const el = document.querySelector<HTMLElement>(`.sh-row[data-item="${drag.item}"]`);
    const r = el?.getBoundingClientRect();
    from.current = r ? { x: r.left + 10, y: r.top + r.height / 2 } : { x: drag.x0, y: drag.y0 };
  }
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const svg = useRef<SVGSVGElement>(null);
  const linked = new Set(Object.values(s.links).filter((l) => !l.deletedAt && (l.src === drag.item || l.dst === drag.item)).map((l) => (l.src === drag.item ? l.dst : l.src)));

  // chips follow the map every frame (the map can still move under a drag: inertia, live data)
  useLayoutEffect(() => {
    let raf = 0;
    const widths = new Map<string, number>();
    // the line from the row to the pointer, its end snapped onto the target (after the chips moved)
    const drawLine = () => {
      const dr = dragRef.current, f = from.current!, g = svg.current;
      if (!g) return;
      let ex = dr.x, ey = dr.y;
      if (dr.over) {
        const c = chips.current.get(dr.over);
        const t = c && !c.hidden ? c : (document.querySelector<HTMLElement>(`.sh-row[data-item="${dr.over}"]`) ?? document.querySelector<HTMLElement>(`.msheet[data-place="${dr.over}"] .sh-head`) ?? document.querySelector<HTMLElement>(`.lbl[data-id="${dr.over}"]`));
        if (t) {
          const r = t.getBoundingClientRect();
          ex = t === c ? r.left + r.width / 2 : r.left + 10;
          ey = r.top + r.height / 2;
        }
      }
      const mx = (f.x + ex) / 2, my = Math.min(f.y, ey) - Math.max(30, Math.abs(ex - f.x) * 0.2);
      const d = `M${f.x} ${f.y} Q${mx} ${my} ${ex} ${ey}`;
      const [glow, line, end] = g.children as unknown as [SVGPathElement, SVGPathElement, SVGCircleElement];
      glow.setAttribute('d', d);
      line.setAttribute('d', d);
      line.classList.toggle('on', !!dr.over);
      g.style.visibility = dr.gap ? 'hidden' : '';
      end.setAttribute('cx', String(ex));
      end.setAttribute('cy', String(ey));
      end.setAttribute('r', dr.over ? '6' : '4.5');
    };
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const S = safeRect(phone);
      const cx = (S.l + S.r) / 2, cy = (S.t + S.b) / 2;
      const boxes: { el: HTMLDivElement; x: number; y: number; w: number }[] = [];
      for (const id of targets) {
        const el = chips.current.get(id);
        if (!el) continue;
        // a place whose sheet is on screen is a drop target already (its name)
        const sheet = document.querySelector<HTMLElement>(`.msheet[data-place="${id}"]`);
        const a = world?.anchorOf(id);
        if ((sheet && sheet.style.visibility === 'visible') || !a || !a.shown) {
          el.hidden = true;
          continue;
        }
        el.hidden = false;
        let x = a.x, y = a.y;
        if (!a.front) {
          x = 2 * cx - x;
          y = 2 * cy - y;
        }
        const inside = a.front && x > S.l && x < S.r && y > S.t && y < S.b;
        if (!inside) {
          const dx = x - cx, dy = y - cy;
          const t = Math.min(dx ? Math.abs((dx > 0 ? S.r - cx : cx - S.l) / dx) : Infinity, dy ? Math.abs((dy > 0 ? S.b - cy : cy - S.t) / dy) : Infinity);
          x = cx + dx * t;
          y = cy + dy * t;
        }
        // (classes are React's; the layout writes only `hidden`, `data-edge` and the transform)
        if (el.dataset.edge !== (inside ? '0' : '1')) el.dataset.edge = inside ? '0' : '1';
        let w = widths.get(id);
        if (w === undefined) widths.set(id, (w = el.offsetWidth));
        boxes.push({ el, x, y, w });
      }
      // several places often share one screen edge: keep chips from piling up
      boxes.sort((a, b) => a.y - b.y);
      const placed: { x: number; y: number; w: number }[] = [];
      // ...and off the sheets on screen (their names are drop targets too)
      const sheets = [...document.querySelectorAll<HTMLElement>('.msheet')].filter((el) => el.style.visibility === 'visible').map((el) => el.getBoundingClientRect());
      const hit = (b: { x: number; y: number; w: number }) =>
        placed.some((p) => Math.abs(p.x - b.x) < (p.w + b.w) / 2 + 6 && Math.abs(p.y - b.y) < 32) || sheets.some((r) => b.x + b.w / 2 > r.left - 6 && b.x - b.w / 2 < r.right + 6 && b.y + 14 > r.top - 6 && b.y - 14 < r.bottom + 6);
      for (const b of boxes) {
        b.x = clamp(b.x, S.l + b.w / 2, S.r - b.w / 2);
        b.y = clamp(b.y, S.t + 14, S.b - 14);
        const y0 = b.y;
        // try along the edge, nearest first: down/up alternating
        for (let i = 1; i < 30 && hit(b); i++) b.y = clamp(y0 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 32, S.t + 14, S.b - 14);
        placed.push(b);
        // `translate`, not `transform`: the hover `scale` (cards.css) would scale a transform's offset too, and the chip
        // would jump away from the pointer that just reached it
        b.el.style.translate = `${Math.round(b.x)}px ${Math.round(b.y)}px`;
      }
      drawLine();
    };
    tick();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targets.join('|'), world, phone]);

  return (
    <div className="ct-layer lk-layer">
      <svg ref={svg}>
        <path className="ct-glow" />
        <path className="ct-line" />
        <circle className="ct-end" r={4.5} />
      </svg>
      {targets.map((id) => (
        <div
          key={id}
          ref={(el) => {
            if (el) {
              // the ref re-runs on every render: hide a chip only the first time (the layout shows it)
              if (!el.dataset.init) {
                el.dataset.init = '1';
                el.hidden = true;
              }
              chips.current.set(id, el);
            }
            else chips.current.delete(id);
          }}
          className={`ct-chip lk${drag.over === id ? ' over' : ''}${linked.has(id) ? ' linked' : ''}`}
          data-target={id}
        >
          <i />
          {placeName(id)}
          {linked.has(id) && <Icon.check />}
        </div>
      ))}
      {drag.touch && (
        <div className="lk-ghost glass-strong" style={{ transform: `translate3d(${Math.round(drag.x)}px,${Math.round(drag.y)}px,0) translate(-50%,-130%)` }} aria-hidden="true">
          {s.nodes[drag.item]?.title}
        </div>
      )}
      <div className="ct-hint glass-strong" role="status">
        {drag.gap ? (phone ? 'Release to move' : 'Release to move it here') : drag.over ? 'Release to link' : phone ? 'Drag to move or link' : 'Drop on a note, task, place or edge chip'}
        {!phone && <span className="lk-esc">Esc cancels</span>}
        {/* UI4-panels #8: a visible âœ•; dropping on it (nothing to link there) cancels */}
        <span className="ui4-x ui4-x-drop" role="img" aria-label="Drop here to cancel" title="Drop here to cancel (Esc)">
          <Icon.x />
        </span>
      </div>
    </div>
  );
}
