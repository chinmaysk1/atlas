// Glass hotspot cards anchored to scene pin slots. They collapse to dots when crowded or far.
// The UI may add classes to a pin element (open, ct-cand, ct-over); update() only toggles off/dot.
import * as THREE from 'three';

export interface PinDef {
  id: string;
  placeId: string;
  title: string;
  type: 'task' | 'note';
  done?: boolean;
  pos: THREE.Vector3;
}

interface Pin extends PinDef {
  el: HTMLDivElement;
  w: number;
}

const ICON = {
  task: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="5.6"/><path d="M5.6 8.1l1.6 1.6 3.2-3.4"/></svg>',
  note: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.2h4.6l2.9 2.9v8.7H4.5z"/><path d="M9 2.4v2.9h2.9M6.6 8.4h3.4M6.6 10.8h3.4"/></svg>',
};

export class Pins {
  private list: Pin[] = [];
  private v = new THREE.Vector3();
  visible = false;
  onClick: ((id: string, placeId: string) => void) | null = null;

  constructor(private root: HTMLElement) {}

  set(defs: PinDef[]) {
    for (const p of this.list) p.el.remove();
    this.list = defs.map((d) => {
      const el = document.createElement('div');
      el.className = `pin pin-${d.type}${d.done ? ' pin-done' : ''} off`;
      // the map UI finds pins by these (hover preview, in-map cards, connect targets)
      el.dataset.pin = d.id;
      el.dataset.place = d.placeId;
      el.innerHTML = `<div class="pin-card"><span class="pin-ic">${ICON[d.type]}</span><span class="pin-t"></span></div><span class="pin-stem"></span><span class="pin-dot"></span>`;
      el.querySelector('.pin-t')!.textContent = d.title;
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onClick?.(d.id, d.placeId);
      });
      this.root.appendChild(el);
      return { ...d, el, w: 0 };
    });
  }

  update(camera: THREE.PerspectiveCamera, w: number, h: number, placeId: string | null, dist: number) {
    const cand: { p: Pin; x: number; y: number; z: number }[] = [];
    for (const p of this.list) {
      let on = this.visible && p.placeId === placeId;
      if (on) {
        this.v.copy(p.pos).project(camera);
        on = this.v.z < 1 && Math.abs(this.v.x) < 1.1 && Math.abs(this.v.y) < 1.1;
      }
      if (!on) {
        p.el.classList.add('off');
        continue;
      }
      cand.push({ p, x: ((this.v.x + 1) / 2) * w, y: ((1 - this.v.y) / 2) * h, z: this.v.z });
    }
    // nearest first get full cards; the rest collapse when they would overlap
    cand.sort((a, b) => a.z - b.z);
    const far = dist > 900;
    const rects: [number, number, number, number][] = [];
    const dots = cand.map((c) => [c.x - 8, c.y - 8, c.x + 8, c.y + 8] as const);
    for (const [ci, c] of cand.entries()) {
      const p = c.p;
      if (!p.w) p.w = (p.el.querySelector('.pin-card') as HTMLElement).offsetWidth || 150;
      const r: [number, number, number, number] = [c.x - p.w / 2 - 6, c.y - 62, c.x + p.w / 2 + 6, c.y + 6];
      const hit = (q: readonly number[]) => r[0] < q[2]! && r[2] > q[0]! && r[1] < q[3]! && r[3] > q[1]!;
      const crowded = far || rects.some(hit) || dots.some((q, di) => di !== ci && hit(q));
      if (!crowded) rects.push(r);
      p.el.classList.remove('off');
      p.el.classList.toggle('dot', crowded);
      p.el.style.transform = `translate3d(${Math.round(c.x)}px,${Math.round(c.y)}px,0)`;
      p.el.style.zIndex = String(1000 - Math.round(c.z * 900));
    }
  }

  dispose() {
    for (const p of this.list) p.el.remove();
    this.list = [];
  }
}
