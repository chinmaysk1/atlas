// Connection arcs for the selected place, drawn as an SVG overlay: a parabolic lift in 3D,
// projected each frame, fading at the screen edges, with a glass chip naming the other end.
import * as THREE from 'three';

const N = 80;
const SVG = 'http://www.w3.org/2000/svg';

interface Arc {
  id: string;
  pts: THREE.Vector3[];
  glow: SVGPathElement;
  line: SVGPathElement;
  chip: HTMLButtonElement;
}

export class Arcs {
  private svg: SVGSVGElement;
  private list: Arc[] = [];
  private v = new THREE.Vector3();
  private t0 = 0;

  private dot: SVGCircleElement;

  constructor(private root: HTMLElement, private onChip: (id: string) => void) {
    this.svg = document.createElementNS(SVG, 'svg');
    this.svg.classList.add('arcs');
    this.dot = document.createElementNS(SVG, 'circle');
    this.dot.classList.add('arc-dot');
    this.dot.setAttribute('r', '4.5');
    this.svg.append(this.dot);
    root.prepend(this.svg);
  }

  show(list: { id: string; name: string; from: THREE.Vector3; to: THREE.Vector3; stem?: number }[]) {
    this.clear();
    for (const l of list) {
      // a short shared stem straight up out of the place, then a cubic that leaves it vertically and
      // comes down onto the other end: arcs rise out of the scene together and fan out overhead
      const span = l.from.distanceTo(l.to);
      const H = Math.max(160, span * 0.22);
      const stem = l.from.clone().setY(l.from.y + (l.stem ?? 0));
      const top = Math.max(stem.y, l.to.y);
      const c1 = stem.clone().setY(top + H * 0.9), c2 = l.to.clone().setY(top + H * 0.7);
      const NS = l.stem ? 10 : 0;
      const pts = Array.from({ length: N + 1 }, (_, i) => {
        if (i < NS) return l.from.clone().lerp(stem, i / NS);
        const t = (i - NS) / (N - NS), u = 1 - t;
        return stem.clone().multiplyScalar(u * u * u).addScaledVector(c1, 3 * u * u * t).addScaledVector(c2, 3 * u * t * t).addScaledVector(l.to, t * t * t);
      });
      const glow = document.createElementNS(SVG, 'path');
      glow.classList.add('arc-glow');
      const line = document.createElementNS(SVG, 'path');
      line.classList.add('arc-line');
      this.svg.insertBefore(line, this.dot);
      this.svg.insertBefore(glow, line);
      const chip = document.createElement('button');
      chip.className = 'arc-chip';
      chip.innerHTML = '<i></i><span></span>';
      chip.querySelector('span')!.textContent = l.name;
      chip.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onChip(l.id);
      });
      this.root.appendChild(chip);
      this.list.push({ id: l.id, pts, glow, line, chip });
    }
    this.t0 = performance.now();
  }

  clear() {
    for (const a of this.list) {
      a.glow.remove();
      a.line.remove();
      a.chip.remove();
    }
    this.list = [];
    this.dot.classList.remove('on');
  }

  /** Screen box the chips and curves must stay inside (clear of the sheet and controls). */
  bounds = { l: 34, t: 76, r: 34, b: 34 };

  update(camera: THREE.PerspectiveCamera, w: number, h: number, now: number) {
    if (!this.list.length) return;
    const B = this.bounds;
    const k = 1 - Math.pow(1 - Math.min(1, (now - this.t0) / 900), 3);
    const toScreen = (p: THREE.Vector3): [number, number, boolean] => {
      this.v.copy(p).project(camera);
      const behind = this.v.z > 1;
      const x = this.v.x * (behind ? -1 : 1), y = this.v.y * (behind ? -1 : 1);
      return [((x + 1) / 2) * w, ((1 - y) / 2) * h, !behind];
    };
    const onScreen = (x: number, y: number) => x >= B.l && x <= w - B.r && y >= B.t && y <= h - B.b;
    {
      // the shared start: a small dot where the arcs leave the place
      const [dx, dy, front] = toScreen(this.list[0]!.pts[0]!);
      this.dot.classList.toggle('on', front);
      this.dot.setAttribute('cx', dx.toFixed(1));
      this.dot.setAttribute('cy', dy.toFixed(1));
    }
    for (const a of this.list) {
      const [sx, sy, sFront] = toScreen(a.pts[0]!);
      const [ex, ey, eFront] = toScreen(a.pts[N]!);
      let d = '';
      let chip: [number, number] | null = null;
      if (sFront && eFront && onScreen(ex, ey)) {
        // both ends visible: the projected 3D parabola
        const upto = Math.max(2, Math.ceil(N * k));
        for (let i = 0; i <= upto; i++) {
          const [x, y, f] = toScreen(a.pts[i]!);
          if (!f) continue;
          d += `${d ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
        }
        if (k > 0.98) chip = [ex, ey - 18];
      } else {
        // target off screen: a soft curve from the place to the screen edge, toward the target
        let dx = ex - sx, dy = ey - sy;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        let t = Infinity;
        if (dx > 0) t = Math.min(t, (w - B.r - sx) / dx);
        if (dx < 0) t = Math.min(t, (B.l - sx) / dx);
        if (dy > 0) t = Math.min(t, (h - B.b - sy) / dy);
        if (dy < 0) t = Math.min(t, (B.t - sy) / dy);
        if (!Number.isFinite(t) || t < 40) t = 40;
        const fx = sx + dx * t, fy = sy + dy * t;
        // bulge upward (screen) for an arc feel
        let nx = -dy, ny = dx;
        if (ny > 0) [nx, ny] = [-nx, -ny];
        const bulge = Math.min(160, t * 0.28);
        const cx = (sx + fx) / 2 + nx * bulge, cy = (sy + fy) / 2 + ny * bulge;
        const steps = 40, upto = Math.max(2, Math.ceil(steps * k));
        for (let i = 0; i <= upto; i++) {
          const u = i / steps, x = (1 - u) * (1 - u) * sx + 2 * u * (1 - u) * cx + u * u * fx, y = (1 - u) * (1 - u) * sy + 2 * u * (1 - u) * cy + u * u * fy;
          d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
        }
        if (k > 0.98) chip = [fx, fy];
      }
      a.glow.setAttribute('d', d);
      a.line.setAttribute('d', d);
      a.chip.classList.toggle('on', !!chip);
      if (chip) {
        const cw = a.chip.offsetWidth || 100, chH = 24;
        const x = Math.min(w - B.r - cw / 2 + 20, Math.max(B.l + cw / 2 - 20, chip[0]));
        const y = Math.min(h - B.b - chH / 2 + 10, Math.max(B.t, chip[1]));
        a.chip.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0) translate(-50%,-50%)`;
      }
    }
  }
}
