// Apple-Maps-like camera: drag to pan (the point under the cursor stays put), wheel or pinch to
// zoom toward the cursor, right-drag / two-finger twist to rotate, two-finger vertical drag (or
// right-drag) to tilt, trackpad two-finger scroll to pan. Plus eased fly-to and a slow orbit.
import * as THREE from 'three';

export interface View {
  target: THREE.Vector3;
  dist: number;
  polar: number; // angle from straight down (0) toward the horizon
  az: number; // heading: 0 = looking north
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly target = new THREE.Vector3();
  dist = 20000;
  polar = 0.8;
  az = 0;
  minDist = 45;
  maxDist = 48000;
  bounds = 16000;
  /** Called after any user input. */
  onInput: (() => void) | null = null;
  /** Ground height lookup (world Y). */
  ground: (x: number, z: number) => number = () => 0;
  orbit: { degPerSec: number } | null = null;
  enabled = true;
  /** Asked on every pointer down on the canvas: true = the pointer is someone else's (e.g. drag a place). */
  claim: ((e: PointerEvent) => boolean) | null = null;

  private el: HTMLElement;
  private pointers = new Map<number, { x: number; y: number; type: string; button: number }>();
  private mode: 'none' | 'pan' | 'rotate' | 'pinch' | 'tilt' | 'pending2' = 'none';
  private grab: THREE.Vector3 | null = null;
  private plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private ray = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  private vel = new THREE.Vector2(); // pan inertia (world units per ms)
  private lastMove = 0;
  private pinch0: { d: number; a: number; mx: number; my: number; dist: number; az: number; polar: number; y0: number } | null = null;
  private fly: { from: View; to: View; t0: number; ms: number; done?: () => void } | null = null;
  private trackpadUntil = 0;
  private wheelZoom: { factor: number; x: number; y: number } | null = null;
  private offset = { x: 0, y: 0, tx: 0, ty: 0 };

  constructor(el: HTMLElement) {
    this.el = el;
    this.camera = new THREE.PerspectiveCamera(40, 1, 2, 300000);
    el.addEventListener('pointerdown', this.down);
    el.addEventListener('pointermove', this.move);
    el.addEventListener('pointerup', this.up);
    el.addEventListener('pointercancel', this.up);
    el.addEventListener('wheel', this.wheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', this.dbl);
    el.addEventListener('gesturestart', this.gesture as EventListener);
    el.addEventListener('gesturechange', this.gesture as EventListener);
    el.style.touchAction = 'none';
  }

  dispose() {
    const el = this.el;
    el.removeEventListener('pointerdown', this.down);
    el.removeEventListener('pointermove', this.move);
    el.removeEventListener('pointerup', this.up);
    el.removeEventListener('pointercancel', this.up);
    el.removeEventListener('wheel', this.wheel);
    el.removeEventListener('dblclick', this.dbl);
  }

  get view(): View {
    return { target: this.target.clone(), dist: this.dist, polar: this.polar, az: this.az };
  }

  set(v: View) {
    this.target.copy(v.target);
    this.dist = v.dist;
    this.polar = v.polar;
    this.az = v.az;
  }

  get flying() {
    return !!this.fly;
  }

  /** The user is moving the map right now (a pointer down, a wheel zoom easing, pan inertia). */
  get busy() {
    return this.pointers.size > 0 || !!this.wheelZoom || this.vel.lengthSq() > 1e-8;
  }

  /** Screen offset (px) so the focus sits in the part of the map the UI leaves free. */
  setOffset(x: number, y: number) {
    this.offset.tx = x;
    this.offset.ty = y;
  }

  maxPolar(dist = this.dist) {
    // more tilt allowed as you zoom in, like Apple Maps
    const t = clamp((Math.log(dist) - Math.log(400)) / (Math.log(30000) - Math.log(400)), 0, 1);
    return 1.32 - t * 0.42;
  }

  flyTo(to: View, ms = 1600, done?: () => void) {
    const from = this.view;
    let da = to.az - from.az;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    this.fly = { from, to: { ...to, target: to.target.clone(), az: from.az + da }, t0: performance.now(), ms, done };
    this.vel.set(0, 0);
  }

  stop() {
    this.fly = null;
    this.vel.set(0, 0);
  }

  zoomBy(f: number, ms = 380) {
    const v = this.view;
    this.flyTo({ ...v, dist: clamp(v.dist * f, this.minDist, this.maxDist) }, ms);
  }

  resetNorth() {
    this.flyTo({ ...this.view, az: 0 }, 600);
  }

  /** A wheel event from elsewhere in the app (labels, sheets, ctrl+wheel anywhere): same as on the canvas. */
  handleWheel(e: WheelEvent) {
    this.wheel(e);
  }

  /** Lets go of a pointer (a long-press turned it into a place drag): no pan, no inertia. */
  release(pointerId: number) {
    if (!this.pointers.delete(pointerId)) return;
    this.vel.set(0, 0);
    this.mode = this.pointers.size ? this.mode : 'none';
    this.grab = null;
    this.pinch0 = null;
    try {
      this.el.releasePointerCapture(pointerId);
    } catch {
      /* not captured */
    }
  }

  /** Slides the view by about (dx, dy) screen pixels of ground (auto-pan while a dragged place nears an edge). */
  panScreen(dx: number, dy: number) {
    const k = (this.dist / Math.max(1, this.el.clientHeight)) * 1.15;
    const r = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).setY(0).normalize();
    const f = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 2).negate().setY(0).normalize();
    this.fly = null;
    this.target.x += (r.x * dx - f.x * dy) * k;
    this.target.z += (r.z * dx - f.z * dy) * k;
    this.clampTarget();
  }

  /** No finger is on the screen: drop any touch pointer whose pointerup never came (iOS loses some). */
  endTouches() {
    let dropped = false;
    for (const [id, p] of this.pointers)
      if (p.type === 'touch') {
        this.pointers.delete(id);
        dropped = true;
      }
    if (!dropped || this.pointers.size) return;
    this.mode = 'none';
    this.grab = null;
    this.pinch0 = null;
  }

  /** Pointer events forwarded from the overlay (a two-finger pinch that started on a label or sheet). */
  forwardPointer(phase: 'down' | 'move' | 'up', e: PointerEvent) {
    // no pointer capture: the overlay keeps the finger's events and forwards each move once
    if (phase === 'down') this.down(e, false);
    else if (phase === 'move') this.move(e);
    else this.up(e);
  }

  // ---------- input ----------
  private input() {
    this.fly = null;
    this.onInput?.();
  }

  private groundAt(cx: number, cy: number, y = this.target.y): THREE.Vector3 | null {
    const r = this.el.getBoundingClientRect();
    this.ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    this.plane.constant = -y;
    const p = new THREE.Vector3();
    return this.ray.ray.intersectPlane(this.plane, p) ? p : null;
  }

  private down = (e: PointerEvent, capture = true) => {
    if (!this.enabled) return;
    if (this.pointers.has(e.pointerId)) return;
    if (this.pointers.size === 0 && this.claim?.(e)) return;
    if (capture)
      try {
        this.el.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic pointer */
      }
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType, button: e.button });
    this.input();
    this.vel.set(0, 0);
    if (this.pointers.size === 1) {
      const rotate = e.button === 2 || (e.button === 0 && (e.altKey || e.ctrlKey || e.metaKey));
      this.mode = rotate ? 'rotate' : 'pan';
      this.grab = rotate ? null : this.groundAt(e.clientX, e.clientY);
    } else if (this.pointers.size === 2) {
      this.mode = 'pending2';
      this.startPinch();
    }
    this.lastMove = performance.now();
  };

  private startPinch() {
    const [a, b] = [...this.pointers.values()];
    if (!a || !b) return;
    this.pinch0 = {
      d: Math.hypot(a.x - b.x, a.y - b.y),
      a: Math.atan2(b.y - a.y, b.x - a.x),
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      dist: this.dist,
      az: this.az,
      polar: this.polar,
      y0: (a.y + b.y) / 2,
    };
    this.grab = this.groundAt(this.pinch0.mx, this.pinch0.my);
  }

  private move = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (!p || !this.enabled) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    const now = performance.now();
    if (this.mode === 'pan' && this.grab) {
      const before = this.target.clone();
      this.panTo(e.clientX, e.clientY);
      const dt = Math.max(1, now - this.lastMove);
      this.vel.set((this.target.x - before.x) / dt, (this.target.z - before.z) / dt).multiplyScalar(0.6).add(this.vel.clone().multiplyScalar(0.4));
    } else if (this.mode === 'rotate') {
      this.az -= dx * 0.006;
      this.polar = clamp(this.polar - dy * 0.005, 0, this.maxPolar());
    } else if (this.pointers.size === 2 && this.pinch0) {
      const [a, b] = [...this.pointers.values()];
      if (!a || !b) return;
      const d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (this.mode === 'pending2') {
        const moved = Math.abs(my - this.pinch0.y0), spread = Math.abs(d - this.pinch0.d);
        if (moved > 12 && spread < 18 && Math.abs(mx - this.pinch0.mx) < moved * 0.7) this.mode = 'tilt';
        else if (moved > 12 || spread > 10 || Math.abs(ang - this.pinch0.a) > 0.06) this.mode = 'pinch';
      }
      if (this.mode === 'tilt') {
        this.polar = clamp(this.pinch0.polar - (my - this.pinch0.y0) * 0.006, 0, this.maxPolar());
      } else if (this.mode === 'pinch') {
        const f = this.pinch0.d / Math.max(10, d);
        this.zoomAbout(mx, my, clamp(this.pinch0.dist * f, this.minDist, this.maxDist) / this.dist);
        let da = ang - this.pinch0.a;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        this.az = this.pinch0.az + da;
        if (this.grab) this.panTo(mx, my);
      }
    }
    this.lastMove = now;
  };

  private up = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 1) {
      const [p] = [...this.pointers.values()];
      this.mode = 'pan';
      this.grab = p ? this.groundAt(p.x, p.y) : null;
      this.vel.set(0, 0);
    } else if (this.pointers.size === 0) {
      if (performance.now() - this.lastMove > 80) this.vel.set(0, 0);
      this.mode = 'none';
      this.grab = null;
      this.pinch0 = null;
    }
  };

  private panTo(cx: number, cy: number) {
    if (!this.grab) return;
    this.applyCamera();
    const now = this.groundAt(cx, cy, this.grab.y);
    if (!now) return;
    this.target.x += this.grab.x - now.x;
    this.target.z += this.grab.z - now.z;
    this.clampTarget();
  }

  private zoomAbout(cx: number, cy: number, f: number) {
    this.applyCamera();
    const g = this.groundAt(cx, cy);
    const nd = clamp(this.dist * f, this.minDist, this.maxDist);
    f = nd / this.dist;
    if (g && this.polar < 1.45) {
      this.target.x = g.x + (this.target.x - g.x) * f;
      this.target.z = g.z + (this.target.z - g.z) * f;
    }
    this.dist = nd;
    this.polar = Math.min(this.polar, this.maxPolar());
    this.clampTarget();
  }

  private wheel = (e: WheelEvent) => {
    if (!this.enabled) return;
    e.preventDefault();
    this.input();
    const now = performance.now();
    const fractional = e.deltaMode === 0 && (!Number.isInteger(e.deltaY) || !Number.isInteger(e.deltaX));
    if (e.deltaX !== 0 || fractional) this.trackpadUntil = now + 600;
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    if (e.ctrlKey) {
      // trackpad pinch (or ctrl + wheel)
      this.zoomAbout(e.clientX, e.clientY, Math.exp(e.deltaY * scale * 0.012));
    } else if (now < this.trackpadUntil && e.deltaMode === 0) {
      // trackpad two-finger scroll pans
      const r = this.el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      this.applyCamera();
      this.grab = this.groundAt(cx, cy);
      this.panTo(cx + e.deltaX, cy + e.deltaY);
      this.grab = null;
    } else {
      // mouse wheel: smooth zoom toward the cursor
      const f = Math.exp(e.deltaY * scale * 0.0022);
      this.wheelZoom = { factor: (this.wheelZoom?.factor ?? 1) * f, x: e.clientX, y: e.clientY };
    }
  };

  private gesture0: { dist: number; az: number } | null = null;
  private gesture = (e: Event & { scale?: number; rotation?: number }) => {
    // Safari TRACKPAD pinch / rotate (macOS). iOS also sends these during a two-finger TOUCH pinch, which the
    // pointer handlers already drive: ignore them while fingers are down, or they fight the pinch (an old
    // shared start state made the camera jump all the way in).
    e.preventDefault();
    if (this.pointers.size > 0 || !this.enabled) {
      this.gesture0 = null;
      return;
    }
    if (e.type === 'gesturestart') {
      this.gesture0 = { dist: this.dist, az: this.az };
      return;
    }
    if (!this.gesture0 || !e.scale) return;
    this.input();
    this.dist = clamp(this.gesture0.dist / e.scale, this.minDist, this.maxDist);
    this.az = this.gesture0.az - THREE.MathUtils.degToRad(e.rotation ?? 0);
  };

  private dbl = (e: MouseEvent) => {
    const g = this.groundAt(e.clientX, e.clientY);
    if (!g) return;
    const v = this.view;
    const f = e.shiftKey || e.altKey ? 2 : 0.5;
    v.target.set(this.target.x + (g.x - this.target.x) * (1 - f), this.target.y, this.target.z + (g.z - this.target.z) * (1 - f));
    this.flyTo({ ...v, dist: clamp(v.dist * f, this.minDist, this.maxDist) }, 450);
  };

  private clampTarget() {
    this.target.x = clamp(this.target.x, -this.bounds, this.bounds);
    this.target.z = clamp(this.target.z, -this.bounds, this.bounds);
  }

  // ---------- per frame ----------
  update(now: number, dt: number, size: { w: number; h: number }) {
    if (this.fly) {
      const f = this.fly, t = Math.min(1, (now - f.t0) / f.ms), k = ease(t);
      const a = f.from, b = f.to;
      const span = a.target.distanceTo(b.target);
      const arcUp = 1 + Math.sin(Math.PI * t) * 0.35 * Math.min(1, span / Math.max(a.dist, b.dist));
      this.target.lerpVectors(a.target, b.target, k);
      this.dist = Math.exp(Math.log(a.dist) + (Math.log(b.dist) - Math.log(a.dist)) * k) * arcUp;
      this.polar = a.polar + (b.polar - a.polar) * k;
      this.az = a.az + (b.az - a.az) * k;
      if (t >= 1) {
        this.fly = null;
        f.done?.();
      }
    } else {
      if (this.wheelZoom) {
        const step = Math.pow(this.wheelZoom.factor, Math.min(1, dt / 90));
        this.zoomAbout(this.wheelZoom.x, this.wheelZoom.y, step);
        this.wheelZoom.factor /= step;
        if (Math.abs(Math.log(this.wheelZoom.factor)) < 0.002) this.wheelZoom = null;
      }
      if (this.mode === 'none' && this.vel.lengthSq() > 1e-8) {
        this.target.x += this.vel.x * dt;
        this.target.z += this.vel.y * dt;
        this.vel.multiplyScalar(Math.pow(0.0025, dt / 1000));
        this.clampTarget();
      }
      if (this.orbit && this.mode === 'none') this.az += THREE.MathUtils.degToRad(this.orbit.degPerSec) * (dt / 1000);
      // keep the target on the ground
      const gy = this.ground(this.target.x, this.target.z);
      this.target.y += (gy - this.target.y) * Math.min(1, dt / 120);
    }
    const o = this.offset;
    o.x += (o.tx - o.x) * Math.min(1, dt / 140);
    o.y += (o.ty - o.y) * Math.min(1, dt / 140);
    this.applyCamera(size);
  }

  private applyCamera(size?: { w: number; h: number }) {
    const c = this.camera;
    const sph = new THREE.Spherical(this.dist, this.polar, this.az);
    c.position.copy(this.target).add(new THREE.Vector3().setFromSpherical(sph));
    const minY = this.ground(c.position.x, c.position.z) + Math.max(12, this.dist * 0.04);
    if (c.position.y < minY) c.position.y = minY;
    c.lookAt(this.target);
    c.near = Math.max(1, this.dist / 250);
    c.far = Math.max(60000, this.dist * 12);
    if (size) {
      const o = this.offset;
      if (Math.abs(o.x) > 0.5 || Math.abs(o.y) > 0.5) c.setViewOffset(size.w, size.h, -o.x, -o.y, size.w, size.h);
      else c.clearViewOffset();
    }
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
  }
}
