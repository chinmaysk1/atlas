// Connection arcs (Line2) in the Primary color, drawn only for the selected place.
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

const SEG = 96;

export class Arcs {
  readonly group = new THREE.Group();
  private mats: LineMaterial[] = [];
  private lines: Line2[] = [];
  private t0 = 0;
  private color = new THREE.Color('#0a84ff');

  show(pairs: [THREE.Vector3, THREE.Vector3][]) {
    this.clear();
    for (const [a, b] of pairs) {
      const span = a.distanceTo(b);
      const H = Math.min(2200, span * 0.22);
      const c1 = a.clone().lerp(b, 0.2), c2 = a.clone().lerp(b, 0.8);
      c1.y += H;
      c2.y += H;
      const pts = new THREE.CubicBezierCurve3(a, c1, c2, b).getPoints(SEG).flatMap((p) => [p.x, p.y, p.z]);
      for (const [w, o] of [[8, 0.16], [2.4, 0.95]] as const) {
        const g = new LineGeometry();
        g.setPositions(pts);
        const m = new LineMaterial({ color: this.color, linewidth: w, transparent: true, opacity: o, depthWrite: false, worldUnits: false });
        m.toneMapped = false;
        m.resolution.set(innerWidth, innerHeight);
        const l = new Line2(g, m);
        l.renderOrder = 5;
        l.frustumCulled = false;
        g.instanceCount = 0;
        this.group.add(l);
        this.lines.push(l);
        this.mats.push(m);
      }
    }
    this.t0 = performance.now();
  }

  clear() {
    for (const l of this.lines) {
      this.group.remove(l);
      l.geometry.dispose();
    }
    for (const m of this.mats) m.dispose();
    this.lines = [];
    this.mats = [];
  }

  setColor(c: string) {
    this.color.set(c);
    for (const m of this.mats) m.color.set(c);
  }

  resize(w: number, h: number) {
    for (const m of this.mats) m.resolution.set(w, h);
  }

  update(now: number) {
    const t = Math.min(1, (now - this.t0) / 900);
    const k = 1 - Math.pow(1 - t, 3);
    for (const l of this.lines) (l.geometry as LineGeometry).instanceCount = Math.ceil(SEG * k);
  }
}
