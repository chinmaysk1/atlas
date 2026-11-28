// Always-on soft arcs (UI4 item 1): a thin arc between every pair of linked places, at every zoom.
// Faded by default, brighter (and a little wider) for the selected or hovered place. One arc per place
// pair; its weight follows how many links join the two (note->note links count toward their places).
// Drawn in WebGL as screen-space fat lines (three's LineSegments2), merged by weight bucket, so a frame
// costs a few draw calls and no DOM work. Geometry is rebuilt only when links or places change.
import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

export interface SoftArc {
  a: string;
  b: string;
  count: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
}

const N = 40;
/** Weight buckets by link count: line width (px) at rest. */
const BUCKETS = [
  { min: 1, w: 1.8 },
  { min: 2, w: 2.3 },
  { min: 4, w: 3.1 },
];
const bucketOf = (n: number) => (n >= 4 ? 2 : n >= 2 ? 1 : 0);

/** The arc's points: rises out of the start, peaks overhead, comes down onto the end (as the old SVG arcs). */
export function arcPoints(from: THREE.Vector3, to: THREE.Vector3, n = N): THREE.Vector3[] {
  const span = from.distanceTo(to);
  const H = Math.max(120, span * 0.22);
  const top = Math.max(from.y, to.y);
  const c1 = from.clone().setY(top + H * 0.8), c2 = to.clone().setY(top + H * 0.8);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t;
    return from.clone().multiplyScalar(u * u * u).addScaledVector(c1, 3 * u * u * t).addScaledVector(c2, 3 * u * t * t).addScaledVector(to, t * t * t);
  });
}

export class SoftArcs {
  readonly group = new THREE.Group();
  private list: (SoftArc & { pts: THREE.Vector3[] })[] = [];
  private rest: { line: LineSegments2; mat: LineMaterial }[] = [];
  private lit: { line: LineSegments2; mat: LineMaterial }[] = [];
  private focusIds = new Set<string>();
  private focusKey = '';
  private amt = 0;
  private color = new THREE.Color('#0a84ff');
  private dark = false;

  constructor() {
    this.group.renderOrder = 20;
    for (const set of [this.rest, this.lit])
      for (const b of BUCKETS) {
        const mat = new LineMaterial({ color: 0xffffff, linewidth: b.w, transparent: true, depthTest: false, depthWrite: false, worldUnits: false });
        const line = new LineSegments2(new LineSegmentsGeometry(), mat);
        line.frustumCulled = false;
        line.renderOrder = set === this.lit ? 22 : 21;
        line.visible = false;
        this.group.add(line);
        set.push({ line, mat });
      }
    this.style();
  }

  /** Replaces every arc (on link or place changes). */
  set(arcs: SoftArc[]) {
    this.list = arcs.map((a) => ({ ...a, pts: arcPoints(a.from, a.to) }));
    this.rebuild(this.rest, () => true);
    this.focusKey = '';
    this.rebuildLit();
  }

  /** Places whose arcs are bright (the selected and the hovered one). */
  focus(ids: (string | null | undefined)[]) {
    const set = new Set(ids.filter((x): x is string => !!x));
    const key = [...set].sort().join('|');
    if (key === this.focusKey) return;
    this.focusIds = set;
    this.focusKey = key;
    this.rebuildLit();
  }

  setColor(hex: string, dark: boolean) {
    this.color.set(hex);
    this.dark = dark;
    this.style();
  }

  get count() {
    return this.list.length;
  }

  private rebuildLit() {
    this.rebuild(this.lit, (a) => this.focusIds.has(a.a) || this.focusIds.has(a.b));
    this.amt = 0; // fade the bright ones in
  }

  private rebuild(set: { line: LineSegments2; mat: LineMaterial }[], keep: (a: SoftArc) => boolean) {
    const buckets: number[][] = BUCKETS.map(() => []);
    for (const a of this.list) {
      if (!keep(a)) continue;
      const out = buckets[bucketOf(a.count)]!;
      for (let i = 0; i < a.pts.length - 1; i++) {
        const p = a.pts[i]!, q = a.pts[i + 1]!;
        out.push(p.x, p.y, p.z, q.x, q.y, q.z);
      }
    }
    set.forEach(({ line }, i) => {
      const pos = buckets[i]!;
      line.geometry.dispose();
      const g = new LineSegmentsGeometry();
      if (pos.length) g.setPositions(pos);
      line.geometry = g;
      line.visible = pos.length > 0;
    });
  }

  private style() {
    for (const { mat } of this.rest) {
      mat.color.copy(this.color);
      mat.opacity = this.dark ? 0.5 : 0.45;
    }
    for (const { mat } of this.lit) mat.color.copy(this.color).lerp(new THREE.Color(this.dark ? '#ffffff' : '#003a80'), this.dark ? 0.15 : 0.1);
  }

  /** Per frame: resolution for the screen-space width, and the bright arcs' fade-in. */
  update(w: number, h: number, dt: number) {
    if (!this.list.length) return;
    this.amt = Math.min(1, this.amt + dt / 220);
    this.lit.forEach(({ mat }, i) => {
      mat.resolution.set(w, h);
      mat.opacity = 0.95 * this.amt;
      mat.linewidth = BUCKETS[i]!.w + 1;
    });
    for (const { mat } of this.rest) mat.resolution.set(w, h);
  }

  dispose() {
    for (const { line, mat } of [...this.rest, ...this.lit]) {
      line.geometry.dispose();
      mat.dispose();
    }
  }
}
