// The World engine: a vanilla three.js map behind a small typed command/event API.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Arcs } from './arcs';
import { AssetLoader, MaterialLibrary, mergeByMaterial, toFloat, type SceneRecipe } from './assets';
import { CameraRig, type View } from './camera';
import { Clearings, fogUniforms } from './fog';
import { Labels, type LabelDef } from './labels';
import { PALETTES } from './palettes';
import { Pins, type PinDef } from './pins';
import { Terrain, toY } from './terrain';
import { Trees } from './trees';
import type { Accents, Insets, PaletteId, WorldData, WorldEntity, WorldEvents, WorldPin, WorldStats, ZoomLevel } from './types';

type Handler<T> = (v: T) => void;
/** Pleasant headings for each area's district view (radians). */
const AREA_AZ: Record<string, number> = { projects: 1.95, academics: -0.85, personal: -0.62 };
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export interface WorldOptions {
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  /** URL of the baked terrain folder. */
  terrainUrl?: string;
}

interface Placed {
  e: WorldEntity;
  x: number;
  z: number;
  y: number;
  heading: number;
  recipe?: SceneRecipe;
  scene?: THREE.Group;
  pinSpots: Map<string, THREE.Vector3>;
}

export class World {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  readonly terrain = new Terrain();
  private lib = new MaterialLibrary();
  private assets = new AssetLoader(this.lib);
  private trees = new Trees();
  private clearings = new Clearings();
  private labels: Labels;
  private pins: Pins;
  private arcs: Arcs;
  private lmBoxes: { owner: string; box: THREE.Box3 }[] = [];
  private glows: THREE.Sprite[] = [];
  private glowBase = 0;
  /** District headings that face a hillside letter (the P) so it reads upright. */
  private areaAz = new Map<string, number>();
  private hemi = new THREE.HemisphereLight();
  private sun = new THREE.DirectionalLight();
  private sunDir = new THREE.Vector3(0, 1, 0);
  private shadowSize = 0;
  private handlers = new Map<keyof WorldEvents, Set<Handler<never>>>();
  private data: WorldData = { entities: [], landmarks: [], geo: [], links: [], pins: [] };
  private placed = new Map<string, Placed>();
  private pickables: THREE.Object3D[] = [];
  private drapes: THREE.Mesh[] = [];
  private blobs: THREE.Mesh[] = [];
  private palette: PaletteId = 'day';
  private accents: Accents = { primary: '#0a84ff', secondary: '#34c759' };
  private level: ZoomLevel = 'region';
  private selected: string | null = null;
  private hovered: string | null = null;
  private hoverAmt = 0;
  private hoverTarget: { x: number; z: number; r: number } | null = null;
  private pointer: { x: number; y: number; dirty: boolean } | null = null;
  private down: { x: number; y: number } | null = null;
  private raf = 0;
  private last = 0;
  private frames: number[] = [];
  private size = { w: 1, h: 1 };
  private ro: ResizeObserver;
  private compass: HTMLElement | null = null;
  private anims: { c: { prog: number }; t0: number; ms: number }[] = [];
  private groundTick = 0;
  private lastInput = 0;
  private orbitSpec: { degPerSec: number } | null = null;
  private ray = new THREE.Raycaster();
  private ndc = new THREE.Vector2();
  readonly phone: boolean;
  private disposed = false;

  constructor(private opts: WorldOptions) {
    const { canvas, overlay } = opts;
    this.phone = matchMedia('(pointer: coarse)').matches || innerWidth < 700;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.rig = new CameraRig(canvas);
    this.rig.ground = (x, z) => this.terrain.groundY(x, z);
    this.rig.onInput = () => {
      this.lastInput = performance.now();
      this.rig.orbit = null;
    };
    this.labels = new Labels(overlay);
    this.pins = new Pins(overlay);
    this.arcs = new Arcs(overlay, (id) => this.pick(id));
    this.labels.onClick = (id) => this.pick(id);
    this.labels.onHover = (id) => this.setHover(id);
    this.pins.onClick = (pinId, placeId) => this.emit('pin', { pinId, placeId });
    this.terrain.lodK = this.phone ? 2.6 : 3.0;
    this.terrain.buildBudgetMs = this.phone ? 4 : 6;
    this.trees.cap = this.phone ? 220 : 380;

    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();
    this.scene.fog = new THREE.Fog('#eef3f7', 4000, 30000);
    this.sun.shadow.mapSize.setScalar(this.phone ? 1024 : 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.4;
    this.sun.shadow.camera.near = 10;
    this.sun.shadow.camera.far = 6000;
    this.scene.add(this.hemi, this.sun, this.sun.target, this.terrain.group, this.trees.group);

    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointerleave', this.onLeave);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas.parentElement ?? canvas);
    this.resize();
  }

  // ---------- events ----------
  on<K extends keyof WorldEvents>(ev: K, fn: Handler<WorldEvents[K]>): () => void {
    let set = this.handlers.get(ev);
    if (!set) this.handlers.set(ev, (set = new Set()));
    set.add(fn as Handler<never>);
    return () => set.delete(fn as Handler<never>);
  }

  private emit<K extends keyof WorldEvents>(ev: K, v: WorldEvents[K]) {
    this.handlers.get(ev)?.forEach((f) => (f as Handler<WorldEvents[K]>)(v));
  }

  // ---------- setup ----------
  async init(data: WorldData, palette: PaletteId, accents: Accents) {
    this.data = data;
    const base = this.opts.terrainUrl ?? '/world/terrain';
    await this.terrain.load(base, this.renderer);
    this.terrain.onNodeLoaded = () => (this.groundTick = 0);
    this.rig.bounds = this.terrain.index.root / 2 - 1500;
    await this.trees.load(`${base}/${this.terrain.index.trees.file}`);
    if (this.disposed) return;

    for (const e of data.entities) {
      const [x, z] = this.toXZ(e.lat, e.lon);
      this.placed.set(e.id, { e, x, z, y: this.padY(x, z), heading: 0, pinSpots: new Map() });
    }
    // reveal areas and places
    for (const e of data.entities) if (e.revealRadius) {
      const p = this.placed.get(e.id)!;
      this.clearings.add(p.x, p.z, e.revealRadius);
    }
    await Promise.all([...data.landmarks.map((l) => this.placeLandmark(l)), ...data.entities.filter((e) => e.scene).map((e) => this.buildScene(e))]);
    this.buildLabels();
    this.buildPins();
    this.rebuildTrees();
    this.setPalette(palette);
    this.setAccents(accents);
    this.rig.set(this.regionView());
    this.applyLevel(true);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
    this.emit('ready', undefined);
  }

  toXZ(lat: number, lon: number): [number, number] {
    const ix = this.terrain.index;
    return [(lon - ix.origin.lon) * ix.mPerDegLon, (ix.origin.lat - lat) * ix.mPerDegLat];
  }

  private padY(x: number, z: number) {
    const site = this.terrain.index.sites.find((s) => s.padH != null && Math.hypot(s.x - x, s.z - z) < (s.padR ?? 0) * 0.6);
    return site ? toY(site.padH!) : this.terrain.groundY(x, z);
  }

  private async placeLandmark(l: WorldData['landmarks'][number]) {
    const src = await this.assets.load(l.asset);
    let draped0 = false;
    src.traverse((m) => (draped0 ||= !!m.userData.drape));
    const o = draped0 ? src : mergeByMaterial(src);
    const [x, z] = this.toXZ(l.lat, l.lon);
    const y = this.padY(x, z);
    o.position.set(x, y, z);
    o.rotation.y = l.heading ?? 0;
    o.scale.setScalar(l.scale ?? 1);
    let draped = false;
    o.traverse((m) => (draped ||= !!m.userData.drape));
    if (draped && l.heading == null) {
      // face the letter's top (-Z) uphill
      const d = 30, gx = this.terrain.heightAt(x + d, z) - this.terrain.heightAt(x - d, z), gz = this.terrain.heightAt(x, z + d) - this.terrain.heightAt(x, z - d);
      o.rotation.y = Math.atan2(-gx, -gz);
      this.areaAz.set(this.areaOf(l.owner), o.rotation.y);
      o.position.y = 0;
    }
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) {
        m.userData.owner = l.owner;
        this.pickables.push(m);
        if (m.userData.drape) {
          const mesh = m as THREE.Mesh;
          mesh.geometry = toFloat(mesh.geometry);
          this.drapes.push(mesh);
        }
      }
    });
    this.scene.add(o);
    o.updateMatrixWorld(true);
    this.drape();
    const box = new THREE.Box3().setFromObject(o);
    this.lmBoxes.push({ owner: l.owner, box });
    if (!draped) {
      this.castShadows(o);
      this.addBlob(o);
      this.addCatcher(o);
      this.addGlow(box);
    }
  }

  /** Soft warm light pool around a landmark, shown at night so landmarks read from afar. */
  private addGlow(box: THREE.Box3) {
    const s = box.getSize(new THREE.Vector3());
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#ffcf8a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, fog: false }));
    const r = Math.max(s.x, s.z) * 2.6;
    sp.scale.set(r, r, 1);
    sp.position.set((box.min.x + box.max.x) / 2, box.min.y + s.y * 0.6, (box.min.z + box.max.z) / 2);
    sp.renderOrder = 6;
    this.scene.add(sp);
    this.glows.push(sp);
  }

  private castShadows(o: THREE.Object3D) {
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) m.castShadow = m.receiveShadow = true;
    });
  }

  /** A transparent plane that only shows shadows, over the flat pad under a model. */
  private addCatcher(o: THREE.Object3D, size?: { w: number; d: number }) {
    const box = new THREE.Box3().setFromObject(o);
    const s = box.getSize(new THREE.Vector3());
    const w = size?.w ?? s.x * 1.3, d = size?.d ?? s.z * 1.3;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), this.catcherMat);
    m.position.set((box.min.x + box.max.x) / 2, box.min.y + 0.04, (box.min.z + box.max.z) / 2);
    m.receiveShadow = true;
    m.renderOrder = 3;
    this.scene.add(m);
  }
  private catcherMat = new THREE.ShadowMaterial({ opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });

  private addBlob(o: THREE.Object3D) {
    const box = (o.userData.box as THREE.Box3 | undefined) ?? new THREE.Box3().setFromObject(o);
    const size = box.getSize(new THREE.Vector3());
    if (size.x < 1) return;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, fog: true }));
    m.scale.set(size.x * 1.45, 1, size.z * 1.45);
    m.position.set((box.min.x + box.max.x) / 2, box.min.y + 0.25, (box.min.z + box.max.z) / 2);
    m.renderOrder = 2;
    m.userData.base = m.position.clone();
    this.scene.add(m);
    this.blobs.push(m);
  }

  /** Lays drape meshes (the P) onto the terrain. Re-run as finer chunks arrive. */
  private drape() {
    for (const m of this.drapes) {
      const g = m.geometry;
      if (!g.userData.base) g.userData.base = (g.attributes.position!.array as Float32Array).slice();
      const base = g.userData.base as Float32Array, pos = g.attributes.position!;
      m.updateMatrixWorld(true);
      const inv = m.matrixWorld.clone().invert(), v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.set(base[i * 3]!, base[i * 3 + 1]!, base[i * 3 + 2]!).applyMatrix4(m.matrixWorld);
        v.y = this.terrain.groundY(v.x, v.z) + 1.4 + base[i * 3 + 1]!;
        v.applyMatrix4(inv);
        pos.setY(i, v.y);
      }
      pos.needsUpdate = true;
      g.computeVertexNormals();
      g.computeBoundingSphere();
    }
  }

  private async buildScene(e: WorldEntity) {
    const recipe = this.assets.scenes[e.scene!];
    if (!recipe) return;
    const p = this.placed.get(e.id)!;
    p.recipe = recipe;
    p.heading = 0;
    const g = new THREE.Group();
    g.position.set(p.x, p.y, p.z);
    g.rotation.y = p.heading;
    const items = await Promise.all(recipe.items.map((it) => this.assets.load(it.asset).then((o) => ({ it, o }))));
    const raw = new THREE.Group();
    for (const { it, o } of items) {
      o.position.set(...it.pos);
      o.rotation.y = it.rotY ?? 0;
      o.scale.setScalar(it.scale ?? 1);
      raw.add(o);
    }
    const shadowOf = items.find((i) => i.it.asset === 'pit-garage')?.o;
    const shadowBox = shadowOf ? new THREE.Box3().setFromObject(shadowOf) : null;
    const merged = mergeByMaterial(raw);
    this.castShadows(merged);
    g.add(merged);
    g.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) {
        m.userData.owner = e.id;
        this.pickables.push(m);
      }
    });
    this.scene.add(g);
    g.updateMatrixWorld(true);
    for (const s of recipe.pins) p.pinSpots.set(s.slot, new THREE.Vector3(...s.pos).applyMatrix4(g.matrixWorld));
    p.scene = g;
    {
      const c = new THREE.Mesh(new THREE.PlaneGeometry(recipe.pad.w * 1.15, recipe.pad.d * 1.15).rotateX(-Math.PI / 2), this.catcherMat);
      c.position.y = 0.04;
      c.receiveShadow = true;
      c.renderOrder = 3;
      g.add(c);
    }
    this.addGlow(new THREE.Box3().setFromObject(merged));
    if (shadowBox) {
      const helper = new THREE.Object3D();
      shadowBox.applyMatrix4(g.matrixWorld);
      helper.userData.box = shadowBox;
      this.addBlob(helper);
    }
  }

  private buildLabels() {
    const areaOf = (id: string): string | undefined => {
      const e = this.placed.get(id)?.e;
      if (!e) return undefined;
      return e.kind === 'area' ? e.id : e.parent ? areaOf(e.parent) : undefined;
    };
    const defs: LabelDef[] = [];
    for (const p of this.placed.values()) {
      const lift = p.e.labelY ?? (p.e.kind === 'area' ? 60 : p.e.kind === 'district' ? 45 : 4);
      const [lx, lz] = p.e.labelAt ? this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon) : [p.x, p.z];
      defs.push({ id: p.e.id, kind: p.e.kind, text: p.e.name, x: lx, z: lz, lift, clickable: true, area: areaOf(p.e.id) });
    }
    for (const g of this.data.geo) {
      const [x, z] = this.toXZ(g.lat, g.lon);
      defs.push({ id: `geo:${g.text}`, kind: 'geo', text: g.text, x, z, lift: 30, water: g.water, clickable: false });
    }
    this.labels.set(defs);
    this.labels.ground((x, z) => this.terrain.groundY(x, z));
  }

  private buildPins() {
    const defs: PinDef[] = [];
    const counts = new Map<string, number>();
    for (const pin of this.data.pins) {
      const p = this.placed.get(pin.placeId);
      if (!p) continue;
      let pos = pin.slot ? p.pinSpots.get(pin.slot) : undefined;
      if (!pos) {
        const n = counts.get(p.e.id) ?? 0;
        counts.set(p.e.id, n + 1);
        const a = n * 2.1 + 0.6, r = n ? 30 : 0;
        const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
        // sit on the building under the place (landmark top), else just above the ground
        const under = this.lmBoxes.find((b) => x >= b.box.min.x && x <= b.box.max.x && z >= b.box.min.z && z <= b.box.max.z);
        const top = under ? Math.min(under.box.max.y, under.box.min.y + 40) + 4 : this.terrain.groundY(x, z) + 10;
        pos = new THREE.Vector3(x, top, z);
      }
      defs.push({ id: pin.id, placeId: pin.placeId, title: pin.title, type: pin.type, done: pin.done, pos: pos.clone() });
    }
    this.pins.set(defs);
  }

  private rebuildTrees() {
    const exclude = [...this.placed.values()].filter((p) => p.recipe).map((p) => ({ x: p.x, z: p.z, r: Math.max(p.recipe!.pad.w, p.recipe!.pad.d) * 0.75 }));
    this.trees.rebuild(this.clearings, exclude);
  }

  // ---------- views ----------
  /** Finds the distance that fits world points inside the screen (with room for the UI). */
  private fitView(pts: THREE.Vector3[], polar: number, az: number, margin = 0.8, minDist = 400): View {
    const box = new THREE.Box3().setFromPoints(pts);
    const target = box.getCenter(new THREE.Vector3());
    target.y = this.terrain.groundY(target.x, target.z);
    const cam = new THREE.PerspectiveCamera(this.rig.camera.fov, this.size.w / this.size.h, 1, 1e6);
    const v = new THREE.Vector3();
    const fits = (d: number) => {
      cam.position.copy(target).add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(d, polar, az)));
      cam.lookAt(target);
      cam.updateMatrixWorld();
      return pts.every((p) => {
        v.copy(p).project(cam);
        return v.z < 1 && Math.abs(v.x) < margin && v.y < margin - 0.1 && v.y > -margin;
      });
    };
    let lo = minDist, hi = 90000;
    if (fits(lo)) return { target, dist: lo, polar, az };
    for (let i = 0; i < 28; i++) {
      const mid = Math.sqrt(lo * hi);
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    return { target, dist: hi, polar, az };
  }

  regionView(): View {
    const portrait = this.size.w / this.size.h < 0.8;
    const pts: THREE.Vector3[] = [];
    for (const p of this.placed.values()) {
      if (p.e.kind !== 'area') continue;
      const r = (p.e.revealRadius ?? 1200) * 0.8;
      for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) pts.push(new THREE.Vector3(p.x + dx, 0, p.z + dz));
    }
    const rock = this.data.geo.find((g) => g.text === 'Morro Rock');
    if (rock) {
      const [x, z] = this.toXZ(rock.lat, rock.lon);
      pts.push(new THREE.Vector3(x - 600, 0, z));
    }
    return portrait ? this.fitView(pts, 0.6, 1.02, 0.86) : this.fitView(pts, 0.72, -0.1, 0.82);
  }

  private areaView(id: string): View {
    const kids = new Set([id, ...[...this.placed.values()].filter((q) => this.areaOf(q.e.id) === id).map((q) => q.e.id)]);
    const pts: THREE.Vector3[] = [];
    for (const b of this.lmBoxes) {
      if (!kids.has(b.owner)) continue;
      const { min, max } = b.box;
      for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) pts.push(new THREE.Vector3(x, max.y, z), new THREE.Vector3(x, min.y, z));
    }
    for (const q of this.placed.values()) if (q.e.kind === 'place' && kids.has(q.e.id)) pts.push(new THREE.Vector3(q.x, q.y + 40, q.z));
    const portrait = this.size.w / this.size.h < 0.8;
    const az = this.areaAz.get(id) ?? AREA_AZ[id] ?? -0.62;
    return this.fitView(pts, this.areaAz.has(id) ? 0.78 : 0.9, az, portrait ? 0.84 : 0.78, 650);
  }

  private placeView(id: string): View {
    const p = this.placed.get(id)!;
    // keep the scene's width in view on narrow (portrait) screens
    const hfov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(this.rig.camera.fov / 2)) * (this.size.w / this.size.h));
    const fitW = (w: number) => (w * 0.5) / Math.tan(hfov / 2);
    if (p.recipe) {
      const { pos, target } = p.recipe.camera.flyIn;
      const m = new THREE.Matrix4().makeRotationY(p.heading).setPosition(p.x, p.y, p.z);
      const P = new THREE.Vector3(...pos).applyMatrix4(m), T = new THREE.Vector3(...target).applyMatrix4(m);
      const off = P.clone().sub(T), s = new THREE.Spherical().setFromVector3(off);
      return { target: T, dist: Math.max(s.radius, fitW(p.recipe.pad.w * 1.05)), polar: s.phi, az: s.theta };
    }
    return { target: new THREE.Vector3(p.x, p.y, p.z), dist: Math.max(520, fitW(300)), polar: 0.98, az: this.rig.az };
  }

  // ---------- commands ----------
  /** Flies to the region view or an entity (area -> district view, place -> scene). */
  flyTo(id: string | 'region', ms = 1700) {
    if (id === 'region') {
      this.rig.flyTo(this.regionView(), ms);
      return;
    }
    const p = this.placed.get(id);
    if (!p) return;
    if (p.e.kind === 'place') {
      this.terrain.prefetch(p.x, p.z, 700, this.terrain.index.maxLevel);
      const spec = p.recipe?.camera.orbit ?? { degPerSec: 2 };
      this.rig.flyTo(this.placeView(id), ms, () => {
        this.orbitSpec = { degPerSec: spec.degPerSec };
        this.rig.orbit = this.orbitSpec;
      });
    } else if (p.e.kind === 'district') {
      this.rig.flyTo(this.areaView(p.e.parent ?? id), ms);
    } else this.rig.flyTo(this.areaView(id), ms);
  }

  /** Selects a place (opens its scene, pins and arcs) or clears the selection. */
  select(id: string | null) {
    if (id === this.selected) return;
    const prev = this.selected;
    this.selected = id;
    this.labels.selected = id;
    this.updateArcs();
    if (id) this.flyTo(id);
    else {
      this.rig.orbit = null;
      if (prev && this.level === 'place') {
        const p = this.placed.get(prev);
        const area = p?.e.parent ? (this.placed.get(p.e.parent)?.e.parent ?? p.e.parent) : null;
        if (area) this.flyTo(area, 1300);
      }
    }
    this.emit('select', id);
  }

  setPalette(id: PaletteId) {
    this.palette = id;
    const pal = PALETTES[id];
    this.terrain.setPalette(pal);
    this.lib.setPalette(id);
    this.scene.background = new THREE.Color(pal.sky);
    (this.scene.fog as THREE.Fog).color.set(pal.horizon);
    this.hemi.color.set(pal.hemi[0]);
    this.hemi.groundColor.set(pal.hemi[1]);
    this.hemi.intensity = pal.hemi[2];
    const [sc, si, el, az] = pal.sun;
    const e = THREE.MathUtils.degToRad(el), a = THREE.MathUtils.degToRad(az);
    const dir = new THREE.Vector3(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).normalize();
    this.sun.color.set(sc);
    this.sun.intensity = si;
    this.sun.position.copy(dir).multiplyScalar(1000);
    this.scene.environmentIntensity = pal.envIntensity;
    this.renderer.toneMappingExposure = pal.exposure;
    this.sunDir.copy(dir);
    this.catcherMat.opacity = pal.dark ? 0.35 : 0.2;
    fogUniforms.uHaze.value.set(pal.haze);
    fogUniforms.uFogAmt.value = pal.fogAmt;
    this.trees.setColors(`#${this.lib.get('tree-leaf').color.getHexString()}`, `#${this.lib.get('tree-trunk').color.getHexString()}`);
    this.updatePads();
    this.glowBase = id === 'night' ? 0.32 : id === 'dusk' ? 0.12 : 0;
    this.terrain.setLift(pal.dark ? 0.55 : 0);
    for (const b of this.blobs) {
      const base = b.userData.base as THREE.Vector3, k = 0.06 * pal.shadow * Math.max(b.scale.x, b.scale.z) / 10;
      b.position.set(base.x - dir.x * k, base.y, base.z - dir.z * k);
      (b.material as THREE.MeshBasicMaterial).opacity = pal.dark ? 0.5 : 0.6;
    }
  }

  private updatePads() {
    const pads = [...this.placed.values()].filter((p) => p.recipe).map((p) => {
      const r = p.recipe!.pad;
      return { x: p.x, z: p.z, w: r.w, d: r.d, radius: r.radius, rot: p.heading, color: this.lib.get(r.ground).color.clone() };
    });
    this.terrain.setPads(pads);
  }

  setAccents(a: Accents) {
    this.accents = a;
    this.lib.setAccents(a);
  }

  /** Reveals land around an entity or a point with the ~1.2 s animation. */
  reveal(target: string | { lat: number; lon: number; radius: number }, ms = 1200) {
    let x: number, z: number, r: number;
    if (typeof target === 'string') {
      const p = this.placed.get(target);
      if (!p) return;
      x = p.x;
      z = p.z;
      r = p.e.revealRadius ?? 900;
    } else {
      [x, z] = this.toXZ(target.lat, target.lon);
      r = target.radius;
    }
    const c = this.clearings.add(x, z, r, 0);
    this.anims.push({ c, t0: performance.now(), ms });
  }

  setInsets(i: Insets) {
    this.rig.setOffset(i.left / 2, -i.bottom / 2);
    // keep arc chips clear of the sheet, the search row and the zoom controls
    this.arcs.bounds = { l: i.left + 40, t: 80, r: 72, b: i.bottom + 40 };
  }

  zoomIn() {
    this.rig.zoomBy(0.5);
  }

  zoomOut() {
    this.rig.zoomBy(2);
  }

  resetNorth() {
    this.rig.resetNorth();
  }

  setCompass(el: HTMLElement | null) {
    this.compass = el;
  }

  get zoomLevel() {
    return this.level;
  }

  stats(): WorldStats {
    const info = this.renderer.info;
    const fr = this.frames;
    const fps = fr.length > 1 ? ((fr.length - 1) * 1000) / (fr[fr.length - 1]! - fr[0]!) : 0;
    return {
      fps: Math.round(fps * 10) / 10,
      calls: info.render.calls,
      triangles: info.render.triangles,
      textures: info.memory.textures,
      geometries: info.memory.geometries,
      chunks: this.terrain.drawn,
      pixelRatio: this.renderer.getPixelRatio(),
    };
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.rig.dispose();
    this.labels.dispose();
    this.pins.dispose();
    const c = this.opts.canvas;
    c.removeEventListener('pointermove', this.onMove);
    c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointerup', this.onUp);
    c.removeEventListener('pointerleave', this.onLeave);
    this.renderer.dispose();
  }

  // ---------- interaction ----------
  private pick(id: string) {
    const p = this.placed.get(id);
    if (!p) return;
    if (p.e.kind === 'place') {
      if (this.selected === id) this.flyTo(id);
      else this.select(id);
    } else this.flyTo(id);
  }

  private setHover(id: string | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    this.labels.hovered = id;
    this.opts.canvas.style.cursor = id ? 'pointer' : '';
    if (id) {
      const p = this.placed.get(id)!;
      const r = p.e.kind === 'area' ? (p.e.revealRadius ?? 1500) * 0.95 : p.e.kind === 'district' ? 700 : 260;
      this.hoverTarget = { x: p.x, z: p.z, r };
    }
    this.emit('hover', id);
  }

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointer = { x: e.clientX, y: e.clientY, dirty: true };
  };
  private onLeave = () => {
    this.pointer = null;
    this.setHover(null);
  };
  private onDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY };
  };
  private onUp = (e: PointerEvent) => {
    if (!this.down || Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 6) return;
    this.down = null;
    const id = this.hitTest(e.clientX, e.clientY);
    if (id) this.pick(id);
  };

  private hitTest(cx: number, cy: number): string | null {
    const r = this.opts.canvas.getBoundingClientRect();
    this.ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.rig.camera);
    const hit = this.ray.intersectObjects(this.pickables, false)[0];
    let owner = hit ? (hit.object.userData.owner as string) : null;
    if (owner) {
      // at region zoom, landmarks stand for their area
      const p = this.placed.get(owner);
      if (this.level === 'region' && p) owner = this.areaOf(owner);
      return owner;
    }
    // otherwise: the area (region) or place (district) nearest the ground point
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.rig.target.y);
    const g = new THREE.Vector3();
    if (!this.ray.ray.intersectPlane(plane, g)) return null;
    let best: string | null = null, bd = Infinity;
    for (const p of this.placed.values()) {
      const d = Math.hypot(p.x - g.x, p.z - g.z);
      const lim = this.level === 'region' ? (p.e.kind === 'area' ? (p.e.revealRadius ?? 1500) * 0.8 : 0) : p.e.kind === 'place' ? 140 : 0;
      if (d < lim && d < bd) {
        bd = d;
        best = p.e.id;
      }
    }
    return best;
  }

  private areaOf(id: string): string {
    let p = this.placed.get(id);
    while (p && p.e.kind !== 'area' && p.e.parent) p = this.placed.get(p.e.parent);
    return p?.e.id ?? id;
  }

  private updateArcs() {
    const a = this.selected ? this.placed.get(this.selected) : null;
    if (!a) return this.arcs.clear();
    const list: { id: string; name: string; from: THREE.Vector3; to: THREE.Vector3 }[] = [];
    for (const l of this.data.links) {
      const other = l.from === a.e.id ? l.to : l.to === a.e.id ? l.from : null;
      const b = other ? this.placed.get(other) : null;
      if (!b) continue;
      list.push({ id: b.e.id, name: b.e.name, from: new THREE.Vector3(a.x, a.y + 12, a.z), to: new THREE.Vector3(b.x, this.terrain.groundY(b.x, b.z) + 20, b.z) });
    }
    this.arcs.show(list);
  }

  // ---------- levels ----------
  private applyLevel(force = false) {
    const d = this.rig.dist;
    let lvl: ZoomLevel;
    const sel = this.selected ? this.placed.get(this.selected) : null;
    if (sel && Math.hypot(this.rig.target.x - sel.x, this.rig.target.z - sel.z) < 900 && d < 1900) lvl = 'place';
    else lvl = d > 7600 ? 'region' : 'district';
    if (lvl !== this.level || force) {
      this.level = lvl;
      this.pins.visible = lvl === 'place';
      this.emit('zoomLevel', lvl);
    }
    // zooming far into a place flies down into its scene
    if (!this.rig.flying && lvl === 'district' && d < 560) {
      let best: Placed | null = null, bd = 320;
      for (const p of this.placed.values()) {
        if (p.e.kind !== 'place') continue;
        const dd = Math.hypot(this.rig.target.x - p.x, this.rig.target.z - p.z);
        if (dd < bd) {
          bd = dd;
          best = p;
        }
      }
      if (best) this.select(best.e.id);
    }
  }

  private focusArea(): string | null {
    let best: string | null = null, bd = Infinity;
    for (const p of this.placed.values()) {
      if (p.e.kind !== 'area') continue;
      const d = Math.hypot(this.rig.target.x - p.x, this.rig.target.z - p.z);
      if (d < bd) {
        bd = d;
        best = p.e.id;
      }
    }
    return best;
  }

  /** Real shadows only near the ground: the light's box follows the focus. */
  private updateShadow(dist: number) {
    const on = dist < 2600;
    this.sun.castShadow = on;
    if (!on) return;
    const t = this.rig.target;
    const S = THREE.MathUtils.clamp(dist * 0.9, 140, 1400);
    this.sun.target.position.copy(t);
    this.sun.position.copy(t).addScaledVector(this.sunDir, 2500);
    this.sun.target.updateMatrixWorld();
    if (Math.abs(S - this.shadowSize) > this.shadowSize * 0.08) {
      this.shadowSize = S;
      const c = this.sun.shadow.camera;
      c.left = c.bottom = -S;
      c.right = c.top = S;
      c.updateProjectionMatrix();
    }
  }

  // ---------- frame ----------
  private resize() {
    const el = this.opts.canvas.parentElement ?? this.opts.canvas;
    const w = el.clientWidth || innerWidth, h = el.clientHeight || innerHeight;
    this.size = { w, h };
    this.renderer.setSize(w, h, false);
    this.rig.camera.aspect = w / h;
    this.rig.camera.updateProjectionMatrix();
    this.labels.measure();
  }

  private frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(64, now - this.last);
    this.last = now;
    this.frames.push(now);
    while (this.frames.length > 2 && now - this.frames[0]! > 2000) this.frames.shift();
    fogUniforms.uTime.value = now / 1000;

    // reveal animations
    for (let i = this.anims.length - 1; i >= 0; i--) {
      const a = this.anims[i]!, t = Math.min(1, (now - a.t0) / a.ms);
      a.c.prog = ease(t);
      this.clearings.sync();
      if (t >= 1) {
        this.anims.splice(i, 1);
        this.rebuildTrees();
      }
    }
    // resume the slow orbit after a quiet spell in a place
    if (this.level === 'place' && !this.rig.orbit && !this.rig.flying && this.orbitSpec && now - this.lastInput > 9000) this.rig.orbit = this.orbitSpec;

    this.rig.update(now, dt, this.size);
    const cam = this.rig.camera, dist = this.rig.dist;
    this.terrain.update(cam, now);
    if (this.groundTick-- <= 0) {
      this.groundTick = 30;
      this.labels.ground((x, z) => this.terrain.groundY(x, z));
      this.drape();
    }
    // haze and fog follow the zoom
    const near = dist * 1.15 + 800, far = dist * 4 + 12000;
    this.terrain.setHaze(near, far, PALETTES[this.palette].dark ? 0.6 : 0.62);
    const fog = this.scene.fog as THREE.Fog;
    fog.near = near;
    fog.far = far * 1.3;
    this.trees.group.visible = dist < 4200;
    this.updateShadow(dist);
    // light pools only read from afar; up close they'd wash over the screen
    const gk = this.glowBase * THREE.MathUtils.smoothstep(dist, 1800, 4500);
    for (const g of this.glows) {
      g.material.opacity = gk;
      g.visible = gk > 0.005;
    }
    // hover
    if (this.pointer?.dirty && !this.rig.flying) {
      this.pointer.dirty = false;
      this.setHover(this.hitTest(this.pointer.x, this.pointer.y));
    }
    this.hoverAmt += ((this.hovered ? 1 : 0) - this.hoverAmt) * Math.min(1, dt / 120);
    if (this.hoverTarget) this.terrain.setHover(this.hoverTarget.x, this.hoverTarget.z, this.hoverTarget.r, this.hoverAmt * (this.level === 'place' ? 0 : 1), this.accents.secondary);

    this.applyLevel();
    this.renderer.render(this.scene, cam);
    this.labels.update(cam, this.size.w, this.size.h, this.level, dist, this.focusArea());
    this.pins.update(cam, this.size.w, this.size.h, this.selected, dist);
    this.arcs.update(cam, this.size.w, this.size.h, now);
    if (this.compass) this.compass.style.transform = `rotate(${THREE.MathUtils.radToDeg(this.rig.az)}deg)`;
  };
  // ---------- UI hooks (p1-ui: in-map place cards). Self-contained; keep this block on merge. ----------
  /** Screen position (CSS px) of an entity's anchor, a little above the ground. */
  screenOf(id: string): { x: number; y: number; front: boolean } | null {
    const p = this.placed.get(id);
    if (!p) return null;
    const v = new THREE.Vector3(p.x, p.y + 20, p.z).project(this.rig.camera);
    return { x: ((v.x + 1) / 2) * this.size.w, y: ((1 - v.y) / 2) * this.size.h, front: v.z < 1 };
  }
  /** Adds a link between two places; it draws as an arc while either end is selected. */
  addLink(from: string, to: string) {
    if (this.data.links.some((l) => (l.from === from && l.to === to) || (l.from === to && l.to === from))) return;
    this.data = { ...this.data, links: [...this.data.links, { from, to }] };
    this.updateArcs();
  }
  /** Adds a pin to a place scene (e.g. a note just added in a card). */
  addPin(pin: WorldPin) {
    this.data = { ...this.data, pins: [...this.data.pins, pin] };
    this.buildPins();
  }
}

let blobTex: THREE.Texture | null = null;
function blobTexture() {
  if (blobTex) return blobTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 6, 64, 64, 64);
  gr.addColorStop(0, 'rgba(36,48,40,.36)');
  gr.addColorStop(0.5, 'rgba(36,48,40,.16)');
  gr.addColorStop(1, 'rgba(36,48,40,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  blobTex = new THREE.CanvasTexture(c);
  blobTex.colorSpace = THREE.SRGBColorSpace;
  return blobTex;
}

let glowTex: THREE.Texture | null = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(255,255,255,.55)');
  gr.addColorStop(0.35, 'rgba(255,255,255,.2)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}
