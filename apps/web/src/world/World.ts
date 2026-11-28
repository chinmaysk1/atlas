// The World engine: a vanilla three.js map behind a small typed command/event API.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Arcs } from './arcs';
import { AssetLoader, MaterialLibrary, mergeByMaterial, toFloat, type SceneRecipe } from './assets';
import { CameraRig, type View } from './camera';
import { Labels, type LabelDef } from './labels';
import { PALETTES } from './palettes';
import { Pins, type PinDef } from './pins';
import { seaLevel, type Growth } from './sea';
import { Terrain, type Flat } from './terrain';
import { Trees } from './trees';
import type { Accents, HoverInfo, Insets, PaletteId, WorldData, WorldEntity, WorldEvents, WorldPin, WorldStats, ZoomLevel } from './types';
import './world.css';

type Handler<T> = (v: T) => void;
/** Default growth radius of an area (m). */
const GROW_R = 3400;
const easeOutBack = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
/** Max landmark exaggeration at region zoom (Apple-Maps style); 1 by district zoom. */
const EX_MAX = 2.8;
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export interface WorldOptions {
  canvas: HTMLCanvasElement;
  overlay: HTMLElement;
  /** URL of the baked terrain folder. */
  terrainUrl?: string;
}

/** A model on the map that rides the ground as the island grows. */
interface Riding {
  o: THREE.Object3D;
  owner: string;
  area: string;
  x: number;
  z: number;
  /** Pop-in start time when its land first rose above the sea; -1 = hidden, 1 = done. */
  pop: number;
  /** Footprint radius at true scale (m). */
  rad?: number;
}

interface Placed {
  e: WorldEntity;
  x: number;
  z: number;
  y: number;
  heading: number;
  recipe?: SceneRecipe;
  scene?: THREE.Group;
  scale?: number;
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
  /** Growth progress per area id (0..1), in the order areas were added. */
  private growth = new Map<string, Growth>();
  private growAnims: { id: string; from: number; t0: number; ms: number }[] = [];
  private riding: Riding[] = [];
  private regionDist = 9000;
  private insets: Insets = { left: 0, bottom: 0 };
  private hoverPointer: { x: number; y: number } | null = null;
  private lastHoverInfo = '';
  private labels: Labels;
  private pins: Pins;
  private arcs: Arcs;
  private lmObjects: { owner: string; o: THREE.Object3D }[] = [];
  private glows: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private glowBase = 0;
  /** District headings that face a hillside letter (the P) so it reads upright. */
  private areaAz = new Map<string, number>();
  /** The hillside letter, drawn as a terrain decal. */
  private decal: { area: string; x: number; z: number; rot: number; k: number; holder: THREE.Object3D } | null = null;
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
    // phones: the search row and the back chip take the top ~116 px
    if (this.phone) this.arcs.bounds.t = 116;
    this.labels.onClick = (id) => this.pick(id);
    this.labels.onHover = (id) => {
      this.hoverPointer = null;
      this.setHover(id);
    };
    this.labels.visible = (id) => this.labelVisible(id);
    this.pins.onClick = (pinId, placeId) => this.emit('pin', { pinId, placeId });
    this.terrain.lodK = this.phone ? 2.6 : 3.0;
    this.terrain.buildBudgetMs = this.phone ? 4 : 6;
    this.trees.cap = this.phone ? 900 : 1600;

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
    // screenshot/perf scripts drive the engine through window.__atlas (dev, or ?atlasdebug in any build)
    if (import.meta.env.DEV || /[?&]atlasdebug(&|=|$)/.test(location.search)) (window as unknown as { __atlas: World }).__atlas = this;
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
    await this.trees.load(`${base}/${this.terrain.index.trees.file}`, this.terrain.index.hOffset);
    if (this.disposed) return;

    for (const e of data.entities) {
      const [x, z] = this.toXZ(e.lat, e.lon);
      this.placed.set(e.id, { e, x, z, y: 0, heading: 0, pinSpots: new Map() });
    }
    // the island: every area lowers the sea around itself
    const grown = new Set(data.grown ?? data.entities.filter((e) => e.kind === 'area').map((e) => e.id));
    for (const e of data.entities)
      if (e.kind === 'area') {
        const p = this.placed.get(e.id)!;
        this.growth.set(e.id, { x: p.x, z: p.z, r: e.growRadius ?? GROW_R, p: grown.has(e.id) ? 1 : 0 });
      }
    this.syncGrowth();
    // models first (their footprints make the flat pads), then everything sits on the ground
    const lms = await Promise.all(data.landmarks.map((l) => this.loadLandmark(l)));
    const scenes = await Promise.all(data.entities.filter((e) => e.scene).map((e) => this.loadScene(e)));
    if (this.disposed) return;
    this.terrain.setFlats([...lms, ...scenes].flatMap((f) => (f ? [f] : [])));
    for (const p of this.placed.values()) p.y = this.terrain.groundY(p.x, p.z);
    for (const r of this.riding) this.finishRiding(r);
    this.updateRiding(performance.now(), true);
    this.drape();
    this.buildLabels();
    this.buildPins();
    this.rebuildTrees();
    this.setPalette(palette);
    this.setAccents(accents);
    this.regionDist = this.regionView().dist;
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

  private syncGrowth() {
    this.terrain.setGrowth([...this.growth.values()]);
  }

  /** Loads a landmark into a holder group that rides the ground. Returns its flat pad (if any). */
  private async loadLandmark(l: WorldData['landmarks'][number]): Promise<Flat | null> {
    const src = await this.assets.load(l.asset);
    let draped = false;
    src.traverse((m) => (draped ||= !!m.userData.drape));
    const o = draped ? src : mergeByMaterial(src);
    const [x, z] = this.toXZ(l.lat, l.lon);
    o.rotation.y = l.heading ?? 0;
    o.scale.setScalar(l.scale ?? 1);
    const holder = new THREE.Group();
    holder.position.set(x, 0, z);
    holder.add(o);
    if (draped && l.heading == null) {
      // face the letter's top (-Z) uphill, on the placement grid so it never changes as chunks stream
      // (mean gradient over the letter's footprint, so a small bump doesn't turn it)
      const land = this.terrain.land;
      let gx = 0, gz = 0;
      for (const d of [40, 80, 120]) {
        gx += land.height(x + d, z) - land.height(x - d, z);
        gz += land.height(x, z + d) - land.height(x, z - d);
      }
      o.rotation.y = Math.atan2(-gx, -gz);
      this.areaAz.set(this.areaOf(l.owner), o.rotation.y);
    }
    if (draped) {
      // drawn by the terrain shader as a painted decal (one clean letter that follows the ground
      // exactly); the draped mesh stays only as an invisible pick and bounds target
      this.decal = { area: this.areaOf(l.owner), x, z, rot: o.rotation.y, k: l.scale ?? 1, holder };
    }
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) {
        m.userData.owner = l.owner;
        this.pickables.push(m);
        if (m.userData.drape) {
          const mesh = m as THREE.Mesh;
          mesh.geometry = toFloat(mesh.geometry);
          mesh.material = new THREE.MeshBasicMaterial({ visible: false });
          this.drapes.push(mesh);
        }
      }
    });
    holder.userData.draped = draped;
    this.scene.add(holder);
    this.riding.push({ o: holder, owner: l.owner, area: this.areaOf(l.owner), x, z, pop: -1 });
    this.lmObjects.push({ owner: l.owner, o });
    if (draped) return null;
    // flat pad under the footprint
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o);
    const sz = box.getSize(new THREE.Vector3());
    const rad = Math.max(sz.x, sz.z) * 0.5;
    return { x, z, r: rad * 1.02, blend: Math.max(60, rad * 0.6), h: Math.max(4, this.terrain.padHeight(x, z, rad)) };
  }

  /** After the pads exist: set the holder on the ground and add shadows, blob and night glow. */
  private finishRiding(r: Riding) {
    const holder = r.o;
    holder.position.y = holder.userData.draped ? 0 : this.terrain.groundY(r.x, r.z);
    holder.updateMatrixWorld(true);
    if (holder.userData.draped || holder.userData.scene) return;
    const model = holder.children[0]!;
    this.castShadows(model);
    const box = new THREE.Box3().setFromObject(model);
    r.rad = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
    this.addBlob(holder, box);
    this.addCatcher(holder, box);
    this.addGlow(holder, box);
  }

  /** Soft warm light pool on the ground around a landmark, shown at night so landmarks read from afar. */
  private addGlow(holder: THREE.Object3D, box: THREE.Box3) {
    const s = box.getSize(new THREE.Vector3());
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: glowTexture(), color: '#ffcf8a', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0, fog: false, polygonOffset: true, polygonOffsetFactor: -6 }),
    );
    const r = Math.max(s.x, s.z) * 1.7;
    m.scale.set(r, 1, r);
    m.position.set((box.min.x + box.max.x) / 2, box.min.y + 1.5, (box.min.z + box.max.z) / 2).sub(holder.position);
    m.renderOrder = 6;
    holder.add(m);
    this.glows.push(m);
  }

  private castShadows(o: THREE.Object3D) {
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) m.castShadow = m.receiveShadow = true;
    });
  }

  /** A transparent plane that only shows shadows, over the flat pad under a model. */
  private addCatcher(holder: THREE.Object3D, box: THREE.Box3) {
    const s = box.getSize(new THREE.Vector3());
    const m = new THREE.Mesh(new THREE.PlaneGeometry(s.x * 1.3, s.z * 1.3).rotateX(-Math.PI / 2), this.catcherMat);
    m.position.set((box.min.x + box.max.x) / 2, box.min.y + 0.04, (box.min.z + box.max.z) / 2).sub(holder.position);
    m.receiveShadow = true;
    m.renderOrder = 3;
    holder.add(m);
  }
  private catcherMat = new THREE.ShadowMaterial({ opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });

  private addBlob(holder: THREE.Object3D, box: THREE.Box3) {
    const size = box.getSize(new THREE.Vector3());
    if (size.x < 1) return;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: blobTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, fog: true }));
    m.scale.set(size.x * 1.45, 1, size.z * 1.45);
    m.position.set((box.min.x + box.max.x) / 2, box.min.y + 0.25, (box.min.z + box.max.z) / 2).sub(holder.position);
    m.renderOrder = 2;
    m.userData.base = m.position.clone();
    holder.add(m);
    this.blobs.push(m);
  }

  /** Lays drape meshes (the P) onto the terrain. Re-run as finer chunks arrive and while land grows. */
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

  /** Builds a place scene (scaled) in a holder group. Returns its flat pad. */
  private async loadScene(e: WorldEntity): Promise<Flat | null> {
    const recipe = this.assets.scenes[e.scene!];
    if (!recipe) return null;
    const p = this.placed.get(e.id)!;
    const k = e.scale ?? 1;
    p.recipe = recipe;
    p.heading = 0;
    p.scale = k;
    const g = new THREE.Group();
    g.rotation.y = p.heading;
    g.scale.setScalar(k);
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
    const holder = new THREE.Group();
    holder.position.set(p.x, 0, p.z);
    holder.userData.scene = true;
    holder.add(g);
    this.scene.add(holder);
    p.scene = holder;
    {
      const c = new THREE.Mesh(new THREE.PlaneGeometry(recipe.pad.w * 1.15, recipe.pad.d * 1.15).rotateX(-Math.PI / 2), this.catcherMat);
      c.position.y = 0.04;
      c.receiveShadow = true;
      c.renderOrder = 3;
      g.add(c);
    }
    holder.updateMatrixWorld(true);
    this.addGlow(holder, new THREE.Box3().setFromObject(merged));
    if (shadowBox) this.addBlob(holder, shadowBox.applyMatrix4(g.matrixWorld));
    const rad = Math.hypot(recipe.pad.w, recipe.pad.d) * 0.5 * k;
    this.riding.push({ o: holder, owner: e.id, area: this.areaOf(e.id), x: p.x, z: p.z, pop: -1, rad: Math.max(recipe.pad.w, recipe.pad.d) * 0.5 * k });
    return { x: p.x, z: p.z, r: rad, blend: Math.max(60, rad * 0.5), h: Math.max(4, this.terrain.padHeight(p.x, p.z, rad)) };
  }

  /** Pin anchors of a scene, in world space (they move with the ground). */
  private scenePins(p: Placed) {
    if (!p.recipe || !p.scene) return;
    p.scene.updateMatrixWorld(true);
    const g = p.scene.children[0]!;
    for (const s of p.recipe.pins) p.pinSpots.set(s.slot, new THREE.Vector3(...s.pos).applyMatrix4(g.matrixWorld));
  }

  /** Extra model scale for the current zoom (1 up close, up to EX_MAX at region zoom). */
  private exaggeration = 1;
  private growFrame = 0;

  /**
   * Where a model sits at the current exaggeration: each area's models are scaled as one group
   * about the area anchor, so landmarks grow as you zoom out without running into each other.
   */
  private exagXZ(area: string, x: number, z: number): [number, number] {
    const a = this.placed.get(area), ex = this.exaggeration;
    if (!a || ex === 1) return [x, z];
    return [a.x + (x - a.x) * ex, a.z + (z - a.z) * ex];
  }

  /** Moves models with the ground and pops them in when their land first rises above the sea. */
  private updateRiding(now: number, instant = false) {
    for (const r of this.riding) {
      const g = this.growth.get(r.area);
      const up = this.terrain.relAt(r.x, r.z) > 0.5 && (!g || g.p > 0.6);
      if (up && r.pop < 0) r.pop = instant ? 1 : now;
      if (!up) r.pop = -1;
      const k = r.pop < 0 ? 0 : r.pop === 1 ? 1 : Math.min(1, (now - r.pop) / 650);
      if (k >= 1) r.pop = 1;
      r.o.visible = k > 0;
      r.o.userData.pop = k;
      if (r.o.userData.draped) continue;
      // Apple-Maps-style landmark exaggeration: models grow as you zoom out
      const ex = this.exaggeration;
      r.o.scale.setScalar((k >= 1 ? 1 : Math.max(0.001, easeOutBack(k))) * ex);
      const [x, z] = this.exagXZ(r.area, r.x, r.z);
      // zoomed out, a grown model spans land well beyond its flat pad: sit on the highest ground
      // under it so hills don't poke through (from that far, a little float never shows)
      let y = this.terrain.groundY(x, z);
      if (ex > 1.05 && r.rad) {
        const rr = r.rad * ex * 0.75;
        for (let i = 0; i < 8; i++) y = Math.max(y, this.terrain.groundY(x + Math.cos(i * 0.785) * rr, z + Math.sin(i * 0.785) * rr));
      }
      r.o.position.set(x, y, z);
    }
    for (const p of this.placed.values()) p.y = this.terrain.groundY(p.x, p.z);
    this.updateDecal();
  }

  private updateDecal() {
    const d = this.decal;
    if (!d) return;
    if (!letterTex) letterTex = letterTexture(this.renderer.capabilities.getMaxAnisotropy());
    const [x, z] = this.exagXZ(d.area, d.x, d.z), s = d.k * this.exaggeration;
    const pop = (d.holder.userData.pop as number | undefined) ?? 0;
    this.terrain.setDecal(letterTex, x, z, LETTER.w * s, LETTER.d * s, d.rot, pop, this.lib.get('paint-white').color);
  }

  /** World box of a model at true scale (whatever the current zoom exaggeration). */
  private trueBox(o: THREE.Object3D): THREE.Box3 {
    const box = new THREE.Box3().setFromObject(o);
    const r = this.riding.find((q) => q.o === o || q.o === o.parent);
    if (!r || r.o.userData.draped) return box;
    const s = r.o.scale.x;
    if (s <= 0.001) return box;
    const at = new THREE.Vector3(r.x, this.terrain.groundY(r.x, r.z), r.z);
    box.min.sub(r.o.position).divideScalar(s).add(at);
    box.max.sub(r.o.position).divideScalar(s).add(at);
    return box;
  }

  private buildLabels() {
    const defs: LabelDef[] = [];
    for (const p of this.placed.values()) {
      const lift = p.e.labelY ?? (p.e.kind === 'area' ? 60 : p.e.kind === 'district' ? 45 : 4);
      const [lx, lz] = p.e.labelAt ? this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon) : [p.x, p.z];
      defs.push({ id: p.e.id, kind: p.e.kind, text: p.e.name, x: lx, z: lz, lift, clickable: true, area: this.areaOf(p.e.id) });
    }
    for (const g of this.data.geo) {
      const [x, z] = this.toXZ(g.lat, g.lon);
      defs.push({ id: `geo:${g.text}`, kind: 'geo', text: g.text, x, z, lift: 30, water: g.water, clickable: false });
    }
    this.labels.set(defs);
    this.labels.ground((x, z) => this.terrain.groundY(x, z));
  }

  /** Labels only for land that has grown: an area's own labels once it has risen, geo names on dry land (or water near land). */
  private labelVisible(id: string): boolean {
    if (id.startsWith('geo:')) {
      const g = this.data.geo.find((q) => `geo:${q.text}` === id);
      if (!g) return false;
      const [x, z] = this.toXZ(g.lat, g.lon);
      const rel = this.landRel(x, z);
      return g.water ? rel < -2 && this.nearLand(x, z) : rel > 5;
    }
    const g = this.growth.get(this.areaOf(id));
    return !g || g.p > 0.85;
  }

  /** Height above the local sea from the placement grid (stable while chunks stream). */
  private landRel(x: number, z: number) {
    return this.terrain.land.height(x, z) - seaLevel(x, z, this.terrain.growthList, this.terrain.seaTop);
  }

  private nearLand(x: number, z: number) {
    for (let a = 0; a < 12; a++) for (const r of [600, 1200]) if (this.landRel(x + Math.cos(a * 0.52) * r, z + Math.sin(a * 0.52) * r) > 0) return true;
    return false;
  }

  private buildPins() {
    for (const p of this.placed.values()) this.scenePins(p);
    const boxes = this.lmObjects.map((l) => ({ owner: l.owner, box: this.trueBox(l.o) }));
    const defs: PinDef[] = [];
    // pins that already have a spot keep it; the rest take the next free one
    const used = new Map<string, Set<number>>();
    for (const pin of this.data.pins) {
      const n = this.pinSpot.get(pin.id);
      if (n !== undefined) used.set(pin.placeId, (used.get(pin.placeId) ?? new Set()).add(n));
    }
    for (const pin of this.data.pins) {
      const p = this.placed.get(pin.placeId);
      if (!p) continue;
      let pos = pin.slot ? p.pinSpots.get(pin.slot) : undefined;
      if (!pos) {
        let n = this.pinSpot.get(pin.id);
        if (n === undefined) {
          const u = used.get(p.e.id) ?? new Set<number>();
          n = 0;
          while (u.has(n)) n++;
          u.add(n);
          used.set(p.e.id, u);
          this.pinSpot.set(pin.id, n);
        }
        const a = n * 2.1 + 0.6, r = n ? 30 : 0;
        const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
        // sit on the building under the place (landmark top), else just above the ground
        const under = boxes.find((b) => x >= b.box.min.x && x <= b.box.max.x && z >= b.box.min.z && z <= b.box.max.z);
        const top = under ? Math.min(under.box.max.y, under.box.min.y + 60) + 4 : this.terrain.groundY(x, z) + 10;
        pos = new THREE.Vector3(x, top, z);
      }
      defs.push({ id: pin.id, placeId: pin.placeId, title: pin.title, type: pin.type, done: pin.done, pos: pos.clone() });
    }
    this.pins.set(defs);
  }

  private rebuildTrees() {
    const exclude = [...this.placed.values()].filter((p) => p.recipe).map((p) => ({ x: p.x, z: p.z, r: Math.max(p.recipe!.pad.w, p.recipe!.pad.d) * 0.75 * (p.scale ?? 1) }));
    for (const l of this.lmObjects) {
      const b = this.trueBox(l.o), s = b.getSize(new THREE.Vector3());
      if (s.y > 3) exclude.push({ x: (b.min.x + b.max.x) / 2, z: (b.min.z + b.max.z) / 2, r: Math.max(s.x, s.z) * 0.62 });
    }
    this.trees.rebuild(this.terrain.growthList, this.terrain.seaTop, exclude);
  }

  // ---------- views ----------
  /** Finds the distance that fits world points inside the screen (with room for the UI). */
  private fitView(pts: THREE.Vector3[], polar: number, az: number, margin = 0.8, minDist = 400, hud?: { top: number; bottom: number }): View {
    const box = new THREE.Box3().setFromPoints(pts);
    const target = box.getCenter(new THREE.Vector3());
    target.y = this.terrain.groundY(target.x, target.z);
    const cam = new THREE.PerspectiveCamera(this.rig.camera.fov, this.size.w / this.size.h, 1, 1e6);
    const v = new THREE.Vector3();
    // the rig centers the focus in the part of the screen the UI leaves free
    const mx = margin * (1 - this.insets.left / this.size.w), my = margin * (1 - this.insets.bottom / this.size.h);
    // with a HUD band: fit (and center) between the top HUD and the bottom controls (NDC y)
    const yHi = hud ? 1 - 2 * hud.top : 1, yLo = hud ? -1 + 2 * hud.bottom : -1;
    const yMid = (yHi + yLo) / 2, yHalf = ((yHi - yLo) / 2) * margin;
    const place = (d: number) => {
      cam.position.copy(target).add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(d, polar, az)));
      cam.lookAt(target);
      cam.updateMatrixWorld();
    };
    const fits = (d: number) => {
      place(d);
      return pts.every((p) => {
        v.copy(p).project(cam);
        if (hud) return v.z < 1 && Math.abs(v.x) < mx && Math.abs(v.y - yMid) < yHalf;
        return v.z < 1 && Math.abs(v.x) < mx && v.y < my - 0.1 && v.y > -my;
      });
    };
    const search = () => {
      let lo = minDist, hi = 90000;
      if (fits(lo)) return lo;
      for (let i = 0; i < 28; i++) {
        const mid = Math.sqrt(lo * hi);
        if (fits(mid)) hi = mid;
        else lo = mid;
      }
      return hi;
    };
    let dist = search();
    if (hud) {
      // perspective squeezes the far side: move the target so the points' screen box is centered in the band
      const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), -target.y), ray = new THREE.Raycaster();
      const hit = (x: number, y: number) => {
        ray.setFromCamera(new THREE.Vector2(x, y), cam);
        return ray.ray.intersectPlane(ground, new THREE.Vector3());
      };
      for (let it = 0; it < 4; it++) {
        place(dist);
        const sb = new THREE.Box2();
        for (const p of pts) {
          v.copy(p).project(cam);
          sb.expandByPoint(new THREE.Vector2(v.x, v.y));
        }
        const c = sb.getCenter(new THREE.Vector2());
        const a = hit(c.x, c.y), b = hit(0, yMid);
        if (!a || !b) break;
        target.x += a.x - b.x;
        target.z += a.z - b.z;
        dist = search();
      }
    }
    return { target, dist, polar, az };
  }

  /** Heading that puts the camera over the water looking inland (mountains behind), for an area. */
  private seawardAz(x: number, z: number): number {
    let sx = 0, sz = 0;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2, dx = Math.sin(a), dz = Math.cos(a);
      let wet = 0;
      // the real coast (not today's), so the camera heading stays put as the island grows
      for (const r of [900, 1600, 2400, 3400]) wet += this.terrain.land.height(x + dx * r, z + dz * r) <= 0 ? 1 : 0;
      sx += dx * wet;
      sz += dz * wet;
    }
    return sx === 0 && sz === 0 ? 0 : Math.atan2(sx, sz);
  }

  regionView(): View {
    const portrait = this.size.w / this.size.h < 0.8;
    const pts: THREE.Vector3[] = [];
    let first: Growth | null = null;
    for (const g of this.growth.values()) {
      if (g.p <= 0) continue;
      first ??= g;
      // the grown land's outline: walk out from the anchor until the sea
      for (let i = 0; i < 32; i++) {
        const a = (i / 32) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
        let far = g.r * 0.3;
        for (let r = g.r * 0.3; r <= g.r * 1.6; r += 120) if (this.landRel(g.x + dx * r, g.z + dz * r) > 0) far = r;
        pts.push(new THREE.Vector3(g.x + dx * far, 0, g.z + dz * far));
      }
    }
    if (!pts.length) pts.push(new THREE.Vector3(-1000, 0, -1000), new THREE.Vector3(1000, 0, 1000));
    const az = first ? this.seawardAz(first.x, first.z) : 0;
    if (!portrait) return this.fitView(pts, 0.74, az, 0.92, 400, { top: 0.07, bottom: 0.03 });
    // on a tall screen, turn the camera so the island's long side runs up the screen, and center it
    // between the search bar + tray and the bottom controls
    const hud = { top: 0.14, bottom: 0.16 };
    let best: View | null = null;
    for (const k of [0, -1, 1, -2, 2]) {
      const v = this.fitView(pts, 0.62, az + (k * Math.PI) / 4, 0.92, 400, hud);
      if (!best || v.dist < best.dist * 0.97) best = v;
    }
    return best!;
  }

  private areaView(id: string): View {
    const kids = new Set([id, ...[...this.placed.values()].filter((q) => this.areaOf(q.e.id) === id).map((q) => q.e.id)]);
    const pts: THREE.Vector3[] = [];
    for (const l of this.lmObjects) {
      if (!kids.has(l.owner)) continue;
      const { min, max } = this.trueBox(l.o);
      for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) pts.push(new THREE.Vector3(x, max.y, z), new THREE.Vector3(x, min.y, z));
    }
    for (const q of this.placed.values()) {
      if (!kids.has(q.e.id) || q.e.kind !== 'place') continue;
      const r = q.recipe ? Math.max(q.recipe.pad.w, q.recipe.pad.d) * 0.5 * (q.scale ?? 1) : 30;
      for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) pts.push(new THREE.Vector3(q.x + dx, q.y + 30, q.z + dz));
    }
    const p = this.placed.get(id)!;
    const portrait = this.size.w / this.size.h < 0.8;
    const az = this.areaAz.get(id) ?? this.seawardAz(p.x, p.z);
    // never closer than ~1.3 km, so a lone landmark still shows its coast and hills
    return this.fitView(pts, this.areaAz.has(id) ? 0.8 : 0.86, az, portrait ? 0.86 : 0.8, 1300);
  }

  private placeView(id: string): View {
    const p = this.placed.get(id)!;
    if (p.recipe) {
      // the recipe's fly-in direction, pulled back until the whole scene (pad + tallest piece) fits
      const k = p.scale ?? 1;
      const { pos, target } = p.recipe.camera.flyIn;
      const m = new THREE.Matrix4().makeRotationY(p.heading).scale(new THREE.Vector3(k, k, k)).setPosition(p.x, p.y, p.z);
      const P = new THREE.Vector3(...pos).applyMatrix4(m), T = new THREE.Vector3(...target).applyMatrix4(m);
      const s = new THREE.Spherical().setFromVector3(P.clone().sub(T));
      const hw = (p.recipe.pad.w / 2) * k, hd = (p.recipe.pad.d / 2) * k;
      const pts: THREE.Vector3[] = [];
      const box = p.scene ? this.trueBox(p.scene) : null;
      const top = box ? box.max.y : p.y + 12 * k;
      for (const [dx, dz] of [[hw, hd], [-hw, hd], [hw, -hd], [-hw, -hd]] as const) {
        const c = new THREE.Vector3(dx, 0, dz).applyAxisAngle(new THREE.Vector3(0, 1, 0), p.heading).add(new THREE.Vector3(p.x, p.y, p.z));
        pts.push(c, c.clone().setY(Math.min(top, p.y + 14 * k)));
      }
      const v = this.fitView(pts, Math.min(s.phi, 1.0), s.theta, 0.82, s.radius);
      v.target.y = p.y;
      return v;
    }
    const pts = [[160, 0], [-160, 0], [0, 160], [0, -160]].map(([dx, dz]) => new THREE.Vector3(p.x + dx!, p.y + 20, p.z + dz!));
    return this.fitView(pts, 0.95, this.rig.az, 0.8, 520);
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
    this.trees.setColors(`#${this.lib.get('tree-leaf').color.getHexString()}`, `#${this.lib.get('tree-trunk').color.getHexString()}`);
    this.updatePads();
    this.updateDecal();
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
      const k = p.scale ?? 1;
      return { x: p.x, z: p.z, w: r.w * k, d: r.d * k, radius: (r.radius ?? Math.min(r.w, r.d) * 0.28) * k, rot: p.heading, color: this.lib.get(r.ground).color.clone() };
    });
    this.terrain.setPads(pads);
  }

  setAccents(a: Accents) {
    this.accents = a;
    this.lib.setAccents(a);
  }

  /**
   * Grows an area's land: the sea around it drops over ~2 s, the land rises along real contours,
   * beaches appear, then its landmarks pop up. Emits 'grown' when done.
   */
  grow(areaId: string, ms = 2200) {
    const g = this.growth.get(areaId);
    if (!g || g.p >= 1) return;
    this.growAnims = this.growAnims.filter((a) => a.id !== areaId);
    this.growAnims.push({ id: areaId, from: g.p, t0: performance.now(), ms });
  }

  /** Sets which areas have grown, instantly (no animation). Areas not listed are under water. */
  setGrowth(areaIds: string[]) {
    const on = new Set(areaIds);
    this.growAnims = [];
    for (const [id, g] of this.growth) g.p = on.has(id) ? 1 : 0;
    this.syncGrowth();
    this.afterGrowth(true);
  }

  /** Areas that have (fully) grown, in the order they were added. */
  get grownAreas(): string[] {
    return [...this.growth.entries()].filter(([, g]) => g.p >= 1).map(([id]) => id);
  }

  /** Growth progress (0..1) of an area. */
  growthOf(areaId: string) {
    return this.growth.get(areaId)?.p ?? 0;
  }

  /** Legacy name from the fog-of-war version: grows an area (points are ignored). */
  reveal(target: string | { lat: number; lon: number; radius: number }, ms = 2200) {
    if (typeof target === 'string') this.grow(this.areaOf(target), ms);
  }

  private afterGrowth(instant: boolean) {
    this.updateRiding(performance.now(), instant);
    this.drape();
    this.labels.ground((x, z) => this.terrain.groundY(x, z));
    this.rebuildTrees();
    this.buildPins();
    this.regionDist = this.regionView().dist;
  }

  setInsets(i: Insets) {
    this.insets = { ...i };
    this.rig.setOffset(i.left / 2, -i.bottom / 2);
    // keep arc chips clear of the sheet, the search row and the zoom controls
    this.arcs.bounds = { l: i.left + 40, t: this.phone ? 116 : 80, r: 72, b: i.bottom + 40 };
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
      const r = p.e.kind === 'area' ? (this.growth.get(id)?.r ?? GROW_R) * 0.42 : p.e.kind === 'district' ? 700 : 260;
      this.hoverTarget = { x: p.x, z: p.z, r };
    }
    this.lastHoverInfo = '';
    if (!this.quietHover) this.emit('hover', id);
    if (!id) this.emit('hoverInfo', null);
  }
  private quietHover = false;
  /** Pin spot index per pin id, so pins don't hop around when others come and go. */
  private pinSpot = new Map<string, number>();

  /** Sends hoverInfo with the hovered entity's on-screen anchor (its label point) when it moves. */
  private emitHoverInfo() {
    if (!this.hovered) return;
    const p = this.placed.get(this.hovered);
    if (!p) return;
    const [lx, lz] = p.e.labelAt ? this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon) : [p.x, p.z];
    const lift = p.e.labelY ?? (p.e.kind === 'area' ? 60 : p.e.kind === 'district' ? 45 : 4);
    const v = new THREE.Vector3(lx, this.terrain.groundY(lx, lz) + lift, lz).project(this.rig.camera);
    const x = Math.round(((v.x + 1) / 2) * this.size.w), y = Math.round(((1 - v.y) / 2) * this.size.h);
    const key = `${p.e.id}|${x}|${y}|${this.hoverPointer?.x ?? ''}|${this.hoverPointer?.y ?? ''}`;
    if (key === this.lastHoverInfo) return;
    this.lastHoverInfo = key;
    const info: HoverInfo = { id: p.e.id, kind: p.e.kind, x, y };
    if (this.hoverPointer) info.pointer = { ...this.hoverPointer };
    this.emit('hoverInfo', info);
  }

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    this.pointer = { x: e.clientX, y: e.clientY, dirty: true };
  };
  private onLeave = () => {
    this.pointer = null;
    this.hoverPointer = null;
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
    let owner = hit && hit.object.visible ? (hit.object.userData.owner as string) : null;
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
      const gr = this.growth.get(p.e.id);
      const lim = this.level === 'region' ? (p.e.kind === 'area' && gr && gr.p > 0.85 ? gr.r * 0.45 : 0) : p.e.kind === 'place' ? 160 * (p.scale ?? 1) : 0;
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
    const list: { id: string; name: string; from: THREE.Vector3; to: THREE.Vector3; stem?: number }[] = [];
    for (const l of this.data.links) {
      const other = l.from === a.e.id ? l.to : l.to === a.e.id ? l.from : null;
      const b = other ? this.placed.get(other) : null;
      if (!b) continue;
      list.push({ id: b.e.id, name: b.e.name, from: this.arcAnchor(a), to: this.arcAnchor(b) });
    }
    this.arcs.show(list);
  }

  /**
   * Where a place's connection arcs start: a point above the middle of everything standing there
   * (its scene, or the landmark under it), so arcs rise out of the scene instead of leaving the ground.
   */
  private arcAnchor(p: Placed): THREE.Vector3 {
    let box: THREE.Box3 | null = null;
    if (p.scene) box = this.trueBox(p.scene);
    else
      for (const l of this.lmObjects) {
        const b = this.trueBox(l.o);
        if (p.x >= b.min.x && p.x <= b.max.x && p.z >= b.min.z && p.z <= b.max.z && b.getSize(new THREE.Vector3()).y > 3) box = box ? box.union(b) : b;
      }
    if (!box || box.isEmpty()) return new THREE.Vector3(p.x, this.terrain.groundY(p.x, p.z) + 40, p.z);
    // the middle of the scene's ground (not the box, which the night glow widens), just above the tallest piece
    // high enough that, from the fly-in camera, it sits above the pin chips on the scene's back row
    if (p.recipe) return new THREE.Vector3(p.x, box.max.y + Math.max(p.recipe.pad.w, p.recipe.pad.d) * (p.scale ?? 1) * 0.3, p.z);
    const c = box.getCenter(new THREE.Vector3());
    return new THREE.Vector3(c.x, box.max.y + 20, c.z);
  }

  // ---------- levels ----------
  private applyLevel(force = false) {
    const d = this.rig.dist;
    let lvl: ZoomLevel;
    const sel = this.selected ? this.placed.get(this.selected) : null;
    if (sel && Math.hypot(this.rig.target.x - sel.x, this.rig.target.z - sel.z) < 900 && d < 1900) lvl = 'place';
    else lvl = d > THREE.MathUtils.clamp(this.regionDist * 0.6, 3000, 7600) ? 'region' : 'district';
    if (lvl !== this.level || force) {
      this.level = lvl;
      this.pins.visible = lvl === 'place';
      this.emit('zoomLevel', lvl);
    }
    // zooming far into a place flies down into its scene
    if (!this.rig.flying && lvl === 'district' && d < 520) {
      let best: Placed | null = null, bd = 360;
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
      if (p.e.kind !== 'area' || (this.growth.get(p.e.id)?.p ?? 1) <= 0) continue;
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

    // growth animations: the sea drops, the land rises, models ride up and pop in
    if (this.growAnims.length) {
      const done: string[] = [];
      for (const a of this.growAnims) {
        const t = Math.min(1, (now - a.t0) / a.ms), g = this.growth.get(a.id)!;
        g.p = a.from + (1 - a.from) * ease(t);
        if (t >= 1) done.push(a.id);
      }
      this.growAnims = this.growAnims.filter((a) => !done.includes(a.id));
      this.syncGrowth();
      this.updateRiding(now);
      // the P and labels follow the ground every few frames (each is hundreds of sea-level lookups)
      if (++this.growFrame % 5 === 0) {
        this.drape();
        this.labels.ground((x, z) => this.terrain.groundY(x, z));
      }
      if (done.length) {
        this.afterGrowth(false);
        for (const id of done) this.emit('grown', id);
      }
    } else {
      // true scale through district zoom (below the region switch), full exaggeration at the region view
      const lo = THREE.MathUtils.clamp(this.regionDist * 0.6, 3000, 7600) * 0.9, hi = Math.max(lo * 1.4, this.regionDist * 0.95);
      const ex = 1 + (EX_MAX - 1) * THREE.MathUtils.smoothstep(this.rig.dist, lo, hi);
      if (Math.abs(ex - this.exaggeration) > 0.004 || this.riding.some((r) => r.pop > 1)) {
        this.exaggeration = ex;
        this.updateRiding(now);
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
      const id = this.hitTest(this.pointer.x, this.pointer.y);
      const rect = this.opts.canvas.getBoundingClientRect();
      this.hoverPointer = id ? { x: Math.round(this.pointer.x - rect.left), y: Math.round(this.pointer.y - rect.top) } : null;
      this.setHover(id);
    }
    this.emitHoverInfo();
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
  /** Replaces all pins (live data). Only a retitle or a done-toggle? The pin elements are updated in place. */
  setPins(pins: WorldPin[]) {
    const prev = new Map(this.data.pins.map((p) => [p.id, p]));
    const same = prev.size === pins.length && pins.every((p) => {
      const q = prev.get(p.id);
      return q && q.placeId === p.placeId && q.slot === p.slot && q.type === p.type;
    });
    this.data = { ...this.data, pins };
    if (same) this.pins.patch(pins);
    else this.buildPins();
  }
  /** Replaces the place-to-place links (arcs). */
  setLinks(links: WorldData['links']) {
    this.data = { ...this.data, links };
    this.updateArcs();
  }
  /** Renames entities (labels follow). */
  setNames(names: Record<string, string>) {
    let changed = false;
    for (const p of this.placed.values()) {
      const n = names[p.e.id];
      if (n && n !== p.e.name) {
        p.e.name = n;
        changed = true;
      }
    }
    if (changed) this.buildLabels();
  }
  /** Lights up an entity's land and label like a hover, without raising a hover event (search results). */
  highlight(id: string | null) {
    if (id && !this.placed.has(id)) id = null;
    this.quietHover = true;
    this.setHover(id);
    this.quietHover = false;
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

/** The hillside letter's texture: w x d kit units (the kit P is 26 x 40, plus a margin). */
const LETTER = { w: 30, d: 44 };
let letterTex: THREE.Texture | null = null;
/** A clean block letter P like the one on the hill above Cal Poly: white on black, top row = letter top. */
function letterTexture(aniso: number) {
  const px = 12, c = document.createElement('canvas');
  c.width = LETTER.w * px;
  c.height = LETTER.d * px;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, c.width, c.height);
  g.scale(px, px);
  g.translate((LETTER.w - 26) / 2, (LETTER.d - 40) / 2);
  // stem 8 wide, full height; bowl 23 tall with a 7-unit stroke and a round right side
  const R = 11.5, cx = 26 - R, cy = R, r = R - 7;
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(cx, 0);
  g.arc(cx, cy, R, -Math.PI / 2, Math.PI / 2);
  g.lineTo(8, 2 * R);
  g.lineTo(8, 40);
  g.lineTo(0, 40);
  g.closePath();
  g.moveTo(8, cy - r);
  g.lineTo(cx, cy - r);
  g.arc(cx, cy, r, -Math.PI / 2, Math.PI / 2);
  g.lineTo(8, cy + r);
  g.closePath();
  g.fillStyle = '#fff';
  g.fill('evenodd');
  const t = new THREE.CanvasTexture(c);
  t.flipY = false;
  t.anisotropy = aniso;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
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
