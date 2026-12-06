// HTML label overlay: zoom-level rules, priority, and collision avoidance.
import * as THREE from 'three';
import { hapticsEnabled, onHapticsChange } from '../haptics';
import type { ZoomLevel } from './types';

export type LabelKind = 'area' | 'district' | 'place' | 'geo';

export interface LabelDef {
  id: string;
  kind: LabelKind;
  text: string;
  /** A small second line (e.g. "Model coming on the next agent run"). */
  sub?: string;
  x: number;
  z: number;
  lift: number;
  water?: boolean;
  clickable: boolean;
  /** Area the label belongs to (for district/place rules). */
  area?: string;
}

interface Label extends LabelDef {
  el: HTMLDivElement;
  /** Last transform / state written (no DOM writes when nothing changed). */
  tf?: string;
  st?: string;
  pos: THREE.Vector3;
  w: number;
  h: number;
  shown: boolean;
}

/** Priority per zoom level: the level's own names win, the others fill in where there is room. */
const PRI: Record<ZoomLevel, Record<LabelKind, number>> = {
  region: { area: 5, district: 2, place: 1.5, geo: 1 },
  district: { district: 3.5, place: 3, area: 2.5, geo: 1 },
  place: { place: 4, district: 3, area: 2, geo: 0.5 },
};

export class Labels {
  private list: Label[] = [];
  private v = new THREE.Vector3();
  selected: string | null = null;
  hovered: string | null = null;
  /** Labels shown by something else (a place's in-map sheet carries its name). */
  hidden: ReadonlySet<string> = new Set();
  /** Screen boxes labels keep clear of (in-map sheets): [x0, y0, x1, y1]. */
  obstacles: [number, number, number, number][] = [];
  onClick: ((id: string) => void) | null = null;
  onHover: ((id: string | null) => void) | null = null;
  /** Pointer down on a clickable label (press-and-drag a place). */
  onPress: ((id: string, e: PointerEvent) => void) | null = null;
  /** Extra visibility rule (e.g. only labels on land that has grown). */
  visible: ((id: string) => boolean) | null = null;

  private offHx: () => void;
  constructor(private root: HTMLElement) {
    this.offHx = onHapticsChange(() => {
      const on = hapticsEnabled();
      for (const n of this.root.querySelectorAll<HTMLElement>('.lbl .lt[data-hx-name]')) setNameHx(n, on);
    });
  }

  set(defs: LabelDef[]) {
    for (const l of this.list) l.el.remove();
    this.list = defs.map((d) => {
      const el = document.createElement('div');
      el.className = `lbl ${d.kind}${d.water ? ' water' : ''} hide`;
      el.dataset.id = d.id;
      if (d.kind === 'place') {
        const dot = document.createElement('i');
        el.appendChild(dot);
      }
      // UI5: the name sits in its own span so a long one ends in an ellipsis (the full name is the tooltip)
      const name = document.createElement('span');
      name.className = 'lt';
      name.textContent = d.text;
      // iPhone: a tap on the name ticks (a hidden switch under the finger; see map/HapticTap.tsx). Only the
      // name, so the ⋯ button keeps its own taps. Follows the Haptics switch in Settings.
      if (d.clickable) setNameHx(name, hapticsEnabled());
      el.appendChild(name);
      if (d.text.length > 24) el.title = d.text;
      if (d.clickable) {
        // UI6 #4: every label shows a ⋯ options button on hover (phone: after a tap), so nothing is right-click-only
        el.title = `${d.text}
Click to go there · drag to move · ⋯ for options`;
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'lbl-more';
        more.setAttribute('aria-label', `Options for ${d.text}`);
        more.title = 'Options: add, rename, move, connect, delete';
        more.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor"><circle cx="3.4" cy="8" r="1.35"/><circle cx="8" cy="8" r="1.35"/><circle cx="12.6" cy="8" r="1.35"/></svg>';
        more.addEventListener('pointerdown', (e) => e.stopPropagation());
        el.appendChild(more);
      }
      if (d.sub) {
        const sub = document.createElement('small');
        sub.textContent = d.sub;
        el.appendChild(sub);
      }
      if (d.clickable) {
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onClick?.(d.id);
        });
        el.addEventListener('pointerdown', (e) => this.onPress?.(d.id, e));
        el.addEventListener('pointerenter', () => this.onHover?.(d.id));
        el.addEventListener('pointerleave', () => this.onHover?.(null));
      }
      this.root.appendChild(el);
      return { ...d, el, pos: new THREE.Vector3(d.x, d.lift, d.z), w: 0, h: 0, shown: false };
    });
    requestAnimationFrame(() => this.measure());
  }

  measure() {
    for (const l of this.list) {
      l.w = l.el.offsetWidth;
      l.h = l.el.offsetHeight;
    }
  }

  /** Moves one label's anchor (a place being dragged). */
  moveTo(id: string, x: number, z: number, y: number) {
    const l = this.list.find((q) => q.id === id);
    if (!l) return;
    l.x = x;
    l.z = z;
    l.pos.set(x, y + l.lift, z);
  }

  /** Re-reads ground heights (as terrain detail streams in). */
  ground(fn: (x: number, z: number) => number) {
    for (const l of this.list) l.pos.y = fn(l.x, l.z) + l.lift;
  }

  /** Names stay at every zoom (they declutter instead of vanishing); places only show from district zoom in. */
  private rule(l: Label, level: ZoomLevel, dist: number, focusArea: string | null): boolean {
    if (this.hidden.has(l.id)) return false;
    switch (l.kind) {
      case 'area':
      case 'district':
        return true;
      case 'place':
        return level !== 'region' && (!focusArea || l.area === focusArea || dist < 6000);
      case 'geo':
        return level === 'region' || (level === 'district' && dist > 2200);
    }
  }

  update(camera: THREE.PerspectiveCamera, w: number, h: number, level: ZoomLevel, dist: number, focusArea: string | null) {
    const cand: { l: Label; x: number; y: number; p: number }[] = [];
    for (const l of this.list) {
      let on = this.rule(l, level, dist, focusArea) && (!this.visible || this.visible(l.id));
      let sx = 0, sy = 0;
      if (on) {
        this.v.copy(l.pos).project(camera);
        on = this.v.z < 1 && Math.abs(this.v.x) < 1.05 && Math.abs(this.v.y) < 1.05;
        sx = ((this.v.x + 1) / 2) * w;
        sy = ((1 - this.v.y) / 2) * h;
      }
      if (on) {
        const p = PRI[level][l.kind] + (l.id === this.selected ? 10 : 0) + (l.id === this.hovered ? 5 : 0) + (l.shown ? 0.3 : 0);
        cand.push({ l, x: sx, y: sy, p });
      } else if (l.shown) {
        l.shown = false;
        l.el.classList.add('hide');
      }
    }
    cand.sort((a, b) => b.p - a.p);
    const placed: [number, number, number, number][] = [...this.obstacles];
    for (const c of cand) {
      const l = c.l;
      if (!l.w) l.w = l.el.offsetWidth;
      if (!l.h) l.h = l.el.offsetHeight;
      const x0 = l.kind === 'place' ? c.x - 7 : c.x - l.w / 2;
      const y0 = l.kind === 'place' ? c.y - l.h / 2 : c.y - l.h;
      const r: [number, number, number, number] = [x0 - 4, y0 - 2, x0 + l.w + 4, y0 + l.h + 2];
      const hit = placed.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]);
      if (hit) {
        if (l.shown) {
          l.shown = false;
          l.el.classList.add('hide');
        }
        continue;
      }
      placed.push(r);
      if (!l.shown) {
        l.shown = true;
        l.el.classList.remove('hide');
      }
      const tf = `translate3d(${Math.round(x0)}px,${Math.round(y0)}px,0)`;
      if (tf !== l.tf) l.el.style.transform = l.tf = tf;
      const st = `${l.id === this.selected ? 1 : 0}${l.id === this.hovered ? 1 : 0}`;
      if (st !== l.st) {
        l.st = st;
        l.el.classList.toggle('sel', l.id === this.selected);
        l.el.classList.toggle('hover', l.id === this.hovered);
      }
    }
  }

  dispose() {
    this.offHx();
    for (const l of this.list) l.el.remove();
    this.list = [];
  }
}

/** Puts the hidden haptic switch inside a label's name (or takes it out). */
function setNameHx(name: HTMLElement, on: boolean) {
  name.dataset.hxName = '';
  const had = name.querySelector(':scope > label.hx');
  if (!on) {
    had?.remove();
    name.classList.remove('hx-host');
    return;
  }
  if (had) return;
  name.classList.add('hx-host');
  const lab = document.createElement('label');
  lab.className = 'hx';
  lab.setAttribute('aria-hidden', 'true');
  lab.dataset.haptic = '';
  const sw = document.createElement('input');
  sw.type = 'checkbox';
  sw.setAttribute('switch', '');
  sw.dataset.hx = '';
  sw.tabIndex = -1;
  sw.setAttribute('aria-hidden', 'true');
  lab.appendChild(sw);
  name.appendChild(lab);
}
