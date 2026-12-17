// The place scene's pins (hover preview, item-to-item link curves) and the screen box in-map panels
// keep inside. (UI6: the place card that used to live here is gone; notes open in the note sheet.)
import { useEffect, useRef, useState } from 'react';
import { rowDue } from './due/model';
import { getState, pinLinks, snippet, useStore } from './store';

/** Screen box in-map panels must stay inside: clear of search, back chip, tray, zoom and settings. */
export function safeRect(phone: boolean) {
  const w = innerWidth, h = innerHeight;
  if (!phone) return { l: 16, t: 112, r: w - 70, b: h - 66 };
  // PHONE PASS: with the keyboard up (visualViewport shrinks), boxes stay above it
  const vv = window.visualViewport;
  const b = vv ? Math.min(h - 12, vv.offsetTop + vv.height - 8) : h - 12;
  // iOS pans the visible area down over the page to show a focused field (visualViewport.offsetTop): what
  // sits above that pan is off screen, so the top limit moves down with it
  const t = vv && vv.offsetTop > 0 ? Math.max(116, vv.offsetTop + 8) : 116;
  return { l: 12, t, r: w - 12, b: Math.max(b, t + 120) };
}
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const pinEl = (pinId: string | null) => (pinId ? document.querySelector<HTMLElement>(`.pin[data-pin="${pinId}"]`) : null);
const pinShown = (el: HTMLElement | null) => !!el && !el.classList.contains('off');
const dotXY = (el: HTMLElement) => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top };
};

// ---------- hover preview ----------
/** "Open · due tomorrow 5 PM". */
function duePeek(node: Parameters<typeof rowDue>[0] | undefined): string {
  const d = node && rowDue(node);
  return d ? `Open · due ${d.text.replace(/^(Today|Tomorrow|Yesterday)/, (w) => w.toLowerCase())}` : 'Open';
}
export function PinPreview({ enabled }: { enabled: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pin, setPin] = useState<string | null>(null);
  const s = useStore();
  useEffect(() => {
    if (!enabled) return setPin(null);
    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = (e.target as HTMLElement).closest?.('.pin') as HTMLElement | null;
      setPin(el && !el.classList.contains('open') ? (el.dataset.pin ?? null) : null);
    };
    document.addEventListener('pointerover', over);
    return () => document.removeEventListener('pointerover', over);
  }, [enabled]);
  useEffect(() => {
    if (!pin) return;
    let raf = 0;
    const tick = () => {
      const el = pinEl(pin), me = ref.current;
      if (el && me) {
        if (!pinShown(el) || el.classList.contains('open')) me.style.opacity = '0';
        else {
          const { x, y } = dotXY(el);
          const chip = el.querySelector('.pin-card') as HTMLElement;
          const top = (el.classList.contains('dot') ? y - 14 : chip.getBoundingClientRect().top - 6) - me.offsetHeight;
          me.style.opacity = '1';
          me.style.transform = `translate3d(${Math.round(clamp(x - me.offsetWidth / 2, 12, innerWidth - me.offsetWidth - 12))}px,${Math.round(top)}px,0)`;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [pin]);
  if (!pin) return null;
  const node = s.nodes[pin];
  const p = s.pins[pin];
  if (!p) return null;
  const line = p.type === 'note' ? snippet(node?.bodyMd ?? p.snippet) || 'No details yet' : p.done ? 'Done' : duePeek(node);
  return (
    <div ref={ref} className="pin-peek glass-strong" style={{ opacity: 0 }} aria-hidden="true">
      {line}
    </div>
  );
}

/** Links between items in one place, drawn between their pins. */
export function PinLinks() {
  const s = useStore();
  const list = pinLinks(s);
  const ref = useRef<SVGSVGElement>(null);
  const key = list.map((l) => l.id).join('|');
  useEffect(() => {
    if (!list.length) return;
    let raf = 0;
    const tick = () => {
      const svg = ref.current;
      if (svg) {
        const cur = pinLinks(getState());
        svg.querySelectorAll('path').forEach((p, i) => {
          const l = cur[i];
          if (!l) return p.setAttribute('d', '');
          const a = pinEl(l.a), b = pinEl(l.b);
          if (!pinShown(a) || !pinShown(b)) return p.setAttribute('d', '');
          const A = dotXY(a!), B = dotXY(b!);
          const lift = Math.max(24, Math.hypot(A.x - B.x, A.y - B.y) * 0.22);
          p.setAttribute('d', `M${A.x} ${A.y} Q${(A.x + B.x) / 2} ${Math.min(A.y, B.y) - lift} ${B.x} ${B.y}`);
        });
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!list.length) return null;
  return (
    <svg ref={ref} className="pin-links">
      {list.map((l) => (
        <path key={l.id} />
      ))}
    </svg>
  );
}
