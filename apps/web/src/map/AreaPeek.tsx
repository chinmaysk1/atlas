// Hover an area, district or place (its label or its land) to see the latest notes and open tasks there.
// On phone, the first tap on a label shows this; tapping the card zooms in.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { world as worldData, entityName } from '../fixtures';
import { Icon } from './icons';
import { safeRect } from './PlaceCard';
import { age, placesUnder, snippet, useStore } from './store';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function AreaPeek({ id, phone, pointer: ptr, onGo }: { id: string; phone: boolean; pointer: RefObject<{ x: number; y: number } | null>; onGo: () => void }) {
  const s = useStore();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    let raf = 0;
    const tick = () => {
      const me = ref.current;
      if (me) {
        const lbl = document.querySelector<HTMLElement>(`.lbl[data-id="${id}"]:not(.hide)`);
        const S = safeRect(phone);
        const w = me.offsetWidth, h = me.offsetHeight;
        let ax: number, top: number, bottom: number;
        if (lbl) {
          const r = lbl.getBoundingClientRect();
          ax = r.left + r.width / 2;
          top = r.top;
          bottom = r.bottom;
        } else if (ptr.current) {
          ax = ptr.current.x;
          top = ptr.current.y - 14;
          bottom = ptr.current.y + 18;
        } else {
          raf = requestAnimationFrame(tick);
          return;
        }
        let y = bottom + 10;
        if (y + h > S.b) y = top - 10 - h;
        me.style.transform = `translate3d(${Math.round(clamp(ax - w / 2, S.l, S.r - w))}px,${Math.round(clamp(y, S.t, S.b - h))}px,0)`;
        me.style.opacity = '1';
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [id, phone, ptr]);

  const ent = worldData.entities.find((e) => e.id === id);
  const ids = placesUnder(id);
  if (!ent || !ids.length) return null;
  const notes = ids
    .flatMap((p) => s.places[p]!.notes.map((n) => ({ ...n, place: p })))
    .sort((a, b) => age(a.updated) - age(b.updated))
    .slice(0, 3);
  const open = ids.reduce((k, p) => k + s.places[p]!.tasks.filter((t) => !t.done).length, 0);
  const placeCount = ids.length;
  const sub = ent.kind === 'place' ? (s.places[id]?.subtitle ?? '') : `${placeCount} ${placeCount === 1 ? 'place' : 'places'}`;

  return (
    <div ref={ref} className={`peek glass-strong${phone ? ' tap' : ''}`} style={{ opacity: 0 }} role={phone ? 'button' : 'tooltip'} onClick={phone ? onGo : undefined}>
      <div className="pk-h">
        <span className="pk-t">{ent.name}</span>
        <span className="pk-s">{sub}</span>
        {phone && <Icon.chev />}
      </div>
      {notes.length > 0 && (
        <ul className="pk-notes">
          {notes.map((n) => (
            <li key={n.id}>
              <span className="pk-nt">{n.title}</span>
              <span className="pk-ns">{snippet(n.body) || (ent.kind === 'place' ? '' : entityName(n.place))}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="pk-f">
        <Icon.task />
        {open ? `${open} open ${open === 1 ? 'task' : 'tasks'}` : 'No open tasks'}
      </div>
    </div>
  );
}
