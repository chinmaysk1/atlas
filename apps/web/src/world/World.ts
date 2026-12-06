// The World engine: a vanilla three.js map behind a small typed command/event API.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Arcs } from './arcs';
import { AssetLoader, MaterialLibrary, mergeByMaterial, toFloat, type SceneRecipe } from './assets';
import { CameraRig, type View } from './camera';
import { Labels, type LabelDef } from './labels';
import { PALETTES, type Palette } from './palettes';
import { islandStyleFromPalette, resolveIslandStyle, type IslandStyle } from './islandStyles';
import { Pins, type PinDef } from './pins';
import { SoftArcs } from './softArcs';
import { seaLevel, type Growth } from './sea';
import { bareRel, deriveIslands, dropBounds, inBounds, islandPeak, ISLAND_SHELF, levelFootprint, type Island, type LandItem } from '@atlas/core/placement';
import { haptic, isHapticEvent } from '../haptics';
import { Terrain, type Flat, type LandPreview } from './terrain';
import { Trees } from './trees';
import type { Accents, HoverInfo, Insets, PaletteId, PlaceDrag, WorldData, WorldEntity, WorldEvents, WorldPin, WorldStats, ZoomLevel } from './types';
import './world.css';

type Handler<T> = (v: T) => void;
/** Default growth radius of an area (m). */
const GROW_R = 3400;
/**
 * UI6b: a blank world (no area has grown, e.g. after cli wipe-world) frames the home part of the real
 * island (around the P1 layout's three areas), where a click raises the first area.
 */
const START_BOX: [number, number][] = [
  [-3099 - GROW_R, 2579 - GROW_R],
  [1903 + GROW_R, 4976 + GROW_R],
];
const easeOutBack = (t: number) => 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
/** Content size: landmarks grow in gentle steps with what they hold (items -> scale), at most 2x. */
const SIZE_STEPS: [number, number][] = [[50, 2], [30, 1.75], [16, 1.5], [9, 1.25], [6, 1.12]];
export const contentScale = (n: number) => SIZE_STEPS.find(([k]) => n >= k)?.[1] ?? 1;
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
  /** Its flat pad at scale 1 (null: none). */
  flat?: Flat | null;
  /** A seeded area landmark (campus, stadium, hall): always the area level's size. */
  lm?: boolean;
  /** The landmark row's id (live removal). */
  lmId?: string;
}

/** Models of one owner grow together about the owner's anchor (content size). */
interface SizeGroup {
  x: number;
  z: number;
  /** Current and target scale (level normalization x content). */
  k: number;
  kt: number;
  /** Level normalization: the owner's models at their level's base footprint (UI4). */
  n: number;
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
  /** Always-on soft arcs between linked places (UI4). */
  private soft = new SoftArcs();
  /** A place hovered in the UI (its sheet), so its arcs light up too. */
  private arcHover: string | null = null;
  private lmObjects: { owner: string; o: THREE.Object3D }[] = [];
  private glows: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private glowBase = 0;
  /** The hillside letter, drawn as a terrain decal. */
  private decal: { owner: string; x: number; z: number; rot: number; k: number; holder: THREE.Object3D } | null = null;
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
  private island: Palette = PALETTES.day;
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
  private groundDirty = true;
  private lastInput = 0;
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
    this.renderer.shadowMap.autoUpdate = false;
    this.sun.castShadow = true;
    this.rig = new CameraRig(canvas);
    this.rig.ground = (x, z) => this.terrain.groundY(x, z);
    this.rig.onInput = () => {
      this.lastInput = performance.now();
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
    this.labels.onPress = (id, e) => {
      // mouse: press and move; touch: press and hold (it lifts, then follows the same finger)
      if ((e.pointerType === 'touch' || e.button === 0) && this.canDrag(id)) this.pressPlace(id, e);
    };
    this.rig.claim = this.claimPointer;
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
    this.scene.add(this.hemi, this.sun, this.sun.target, this.terrain.group, this.trees.group, this.soft.group);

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
  async init(data: WorldData, palette: PaletteId | IslandStyle, accents: Accents) {
    this.data = data;
    const base = this.opts.terrainUrl ?? '/world/terrain';
    await this.terrain.load(base, this.renderer);
    this.terrain.onNodeLoaded = () => (this.groundDirty = true);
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
      if (e.kind === 'area' || e.growRadius) {
        const p = this.placed.get(e.id)!;
        this.growth.set(e.id, { x: p.x, z: p.z, r: e.growRadius ?? GROW_R, p: grown.has(e.id) || e.kind !== 'area' ? 1 : 0 });
      }
    this.syncGrowth();
    // models first (their footprints make the flat pads), then everything sits on the ground
    await Promise.all([
      ...data.landmarks.map((l) => this.loadLandmark(l)),
      ...data.entities.filter((e) => e.scene).map((e) => this.loadScene(e)),
      ...data.entities.filter((e) => !e.scene && hasModel(e)).map((e) => this.loadModel(e)),
    ]);
    if (this.disposed) return;
    this.syncFlats();
    for (const p of this.placed.values()) p.y = this.terrain.groundY(p.x, p.z);
    for (const r of this.riding) this.finishRiding(r);
    // every model at its level's base size from the first frame (content growth eases in later)
    this.updateSizeTargets(true);
    this.syncFlats();
    this.updateRiding(performance.now(), true);
    this.drape();
    this.buildLabels();
    this.buildPins();
    this.rebuildSoftArcs();
    this.rebuildTrees();
    this.setIslandStyle(palette);
    this.setAccents(accents);
    const first = this.regionView(true);
    this.rig.set(first);
    this.regionDist = first.dist;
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
    }
    if (draped) {
      // drawn by the terrain shader as a painted decal (one clean letter that follows the ground
      // exactly); the draped mesh stays only as an invisible pick and bounds target
      this.decal = { owner: l.owner, x, z, rot: o.rotation.y, k: l.scale ?? 1, holder };
    }
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) {
        m.userData.owner = l.owner;
        m.userData.lm = true;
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
    const ride: Riding = { o: holder, owner: l.owner, area: this.areaOf(l.owner), x, z, pop: -1, flat: null, lm: true, lmId: l.id };
    this.riding.push(ride);
    this.groupOf(l.owner, x, z);
    this.lmObjects.push({ owner: l.owner, o });
    if (draped) return null;
    // flat pad under the footprint
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o);
    const sz = box.getSize(new THREE.Vector3());
    const rad = Math.max(sz.x, sz.z) * 0.5;
    ride.flat = this.terrain.terrace(x, z, rad * 1.02, Math.max(60, rad * 0.6));
    return ride.flat;
  }

  /** After the pads exist: set the holder on the ground and add shadows, blob and night glow. */
  private finishRiding(r: Riding) {
    const holder = r.o;
    holder.position.y = holder.userData.draped ? 0 : this.terrain.groundY(r.x, r.z);
    // APPROVE-SIZE: measure at true scale. A live add can find its holder already shrunk to its pop-in
    // size (0.001 while its land is still under water: another entity added in the same batch ran
    // updateRiding first), which used to record a ~0 footprint and a tiny blob/glow until a reload.
    const scale = holder.scale.x;
    holder.scale.setScalar(1);
    holder.updateMatrixWorld(true);
    if (!holder.userData.draped && !holder.userData.scene) {
      const model = holder.children[0]!;
      this.castShadows(model);
      const box = new THREE.Box3().setFromObject(model);
      r.rad = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
      this.addBlob(holder, box);
      this.addCatcher(holder, box);
      this.addGlow(holder, box);
    }
    holder.scale.setScalar(scale);
    holder.updateMatrixWorld(true);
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
    const flat = this.terrain.terrace(p.x, p.z, rad, Math.max(60, rad * 0.5));
    this.riding.push({ o: holder, owner: e.id, area: this.areaOf(e.id), x: p.x, z: p.z, pop: -1, rad: Math.max(recipe.pad.w, recipe.pad.d) * 0.5 * k, flat });
    this.groupOf(e.id, p.x, p.z);
    return flat;
  }

  /** Pin anchors of a scene, in world space (they move with the ground). */
  private scenePins(p: Placed) {
    if (!p.recipe || !p.scene) return;
    p.scene.updateMatrixWorld(true);
    const g = p.scene.children[0]!;
    for (const s of p.recipe.pins) p.pinSpots.set(s.slot, new THREE.Vector3(...s.pos).applyMatrix4(g.matrixWorld));
  }

  private growFrame = 0;
  /** Content-size groups, by owner id (a place or district and every model it owns). */
  private groups = new Map<string, SizeGroup>();
  /** Items per owner (sets the content size). */
  private content: Record<string, number> = {};

  /** The size group of an owner, anchored at the owner's spot (or the first model's). */
  private groupOf(owner: string, x = 0, z = 0): SizeGroup {
    let g = this.groups.get(owner);
    if (!g) {
      const p = this.placed.get(owner);
      g = { x: p?.x ?? x, z: p?.z ?? z, k: 1, kt: 1, n: 1 };
      this.groups.set(owner, g);
    }
    return g;
  }

  /** Where a model sits at its group's content size (the group grows about its anchor). */
  private sizedXZ(owner: string, x: number, z: number): [number, number] {
    const g = this.groups.get(owner);
    if (!g || g.k === 1) return [x, z];
    return [g.x + (x - g.x) * g.k, g.z + (z - g.z) * g.k];
  }

  /** Moves models with the ground and pops them in when their land first rises above the sea. */
  private updateRiding(now: number, instant = false) {
    this.shadowDirty = true;
    for (const r of this.riding) {
      const g = this.growth.get(r.area);
      const up = this.terrain.relAt(r.x, r.z) > 0.5 && (!g || g.p > 0.6);
      if (up && r.pop < 0) r.pop = instant ? 1 : now;
      if (!up) r.pop = -1;
      const k = r.pop < 0 ? 0 : r.pop === 1 ? 1 : Math.min(1, (now - r.pop) / 650);
      if (k >= 1) r.pop = 1;
      r.o.visible = k > 0;
      r.o.userData.pop = k;
      if (r.o.userData.draped) {
        // the letter's invisible pick mesh follows the decal (drape() lays it on the ground again)
        const gk = this.groups.get(r.owner)?.k ?? 1;
        const [x, z] = this.sizedXZ(r.owner, r.x, r.z);
        if (r.o.scale.x !== gk || r.o.position.x !== x || r.o.position.z !== z) {
          r.o.scale.setScalar(gk);
          r.o.position.set(x, 0, z);
          r.o.userData.moved = true;
        }
        continue;
      }
      // fixed size at every zoom; only content (items held) changes it, in gentle steps
      // FREE-PLACEMENT: a place being dragged is lifted (a little bigger, up off the ground, its shadow left below)
      const lk = this.lift.ids.has(r.owner) ? this.lift.k : 0;
      const sc = (k >= 1 ? 1 : Math.max(0.001, easeOutBack(k))) * (this.groups.get(r.owner)?.k ?? 1);
      r.o.scale.setScalar(sc * (1 + 0.14 * lk));
      const [x, z] = this.sizedXZ(r.owner, r.x, r.z);
      const lifted = lk * Math.max(8, (r.rad ?? 30) * 0.4);
      r.o.position.set(x, this.terrain.groundY(x, z) + lifted, z);
      if (lk || r.o.userData.lifted) {
        r.o.userData.lifted = lk > 0;
        for (const b of r.o.children) if (b.userData.base && this.blobs.includes(b as THREE.Mesh)) b.position.y = (b.userData.base as THREE.Vector3).y - lifted / Math.max(0.001, r.o.scale.y);
      }
    }
    for (const p of this.placed.values()) p.y = this.terrain.groundY(p.x, p.z);
    this.updateDecal();
  }

  // ---------- free placement: islands under things in the sea ----------
  private islandKey = '';
  private islandsReady = false;
  private riseAnims: { s: Island; t0: number; ms: number }[] = [];
  /** Set while a drop the user previewed lands: its island is already showing, so it doesn't rise again. */
  private landInstant = false;

  /** Height above the grown sea of the bare terrain (every area's growth counted as done, like the server). */
  private bare() {
    return bareRel(this.terrain.land, [...this.growth.values()].map((g) => ({ ...g, p: 1 })), this.terrain.seaTop);
  }

  /** Footprint radius (m, in 10 m steps) of what stands at an entity: its models as drawn, at least its level's base. */
  private footOf(id: string): number {
    const p = this.placed.get(id)!;
    let r: number = levelFootprint(p.e.kind);
    const k = this.groups.get(id)?.k ?? 1;
    for (const q of this.riding) if (q.owner === id && !q.lm && q.rad) r = Math.max(r, q.rad * k);
    return Math.ceil(r / 10) * 10;
  }

  /** Derives the islands from where things are (core's rule, the same the server uses); new ones rise. */
  private syncIslands() {
    const items: LandItem[] = [...this.placed.values()].map((p) => ({ id: p.e.id, kind: p.e.kind, parent: p.e.parent, x: p.x, z: p.z, foot: this.footOf(p.e.id) }));
    const key = items.map((i) => `${i.id}:${i.x.toFixed(1)},${i.z.toFixed(1)},${i.foot}`).join('|') + [...this.growth.values()].map((g) => `${g.x},${g.z},${g.r}`).join('|');
    if (key === this.islandKey) return;
    this.islandKey = key;
    const next = deriveIslands(items, this.bare(), this.terrain.index.root / 2);
    const had = new Set(this.terrain.islandList.map((s) => `${s.x}|${s.z}|${s.r}`));
    const now = performance.now();
    if (this.islandsReady && !this.landInstant)
      // only a really new island rises (one that just moved a little, e.g. the server nudged a drop, or grew, does not)
      for (const s of next) if (!had.has(`${s.x}|${s.z}|${s.r}`) && !this.terrain.islandList.some((o) => Math.hypot(o.x - s.x, o.z - s.z) < Math.max(o.r, s.r) * 0.5)) this.riseAnims.push({ s, t0: now, ms: 1500 });
    this.islandsReady = true;
    this.terrain.setIslands(next);
    this.syncRises(now);
  }

  /** Island rise animations -> the terrain (each starts just under the sea and eases up). */
  private syncRises(now: number): boolean {
    this.riseAnims = this.riseAnims.filter((a) => now - a.t0 < a.ms);
    this.terrain.setRises(this.riseAnims.map((a) => ({ x: a.s.x, z: a.s.z, r: a.s.r * 2.2, drop: (islandPeak(a.s) + ISLAND_SHELF + 2) * (1 - ease(Math.min(1, (now - a.t0) / a.ms))) })));
    return this.riseAnims.length > 0;
  }

  /** Half-size of the square things may be put in (drops elsewhere are refused). */
  get dropHalf(): number {
    return dropBounds(this.terrain.index.root);
  }

  /** Flat pads under every model, at their current content size. */
  private syncFlats() {
    this.syncIslands();
    const list: Flat[] = [];
    for (const r of this.riding) {
      if (!r.flat) continue;
      const k = this.groups.get(r.owner)?.k ?? 1;
      const [x, z] = this.sizedXZ(r.owner, r.flat.x, r.flat.z);
      list.push(k === 1 ? r.flat : this.terrain.terrace(x, z, r.flat.r * k, (r.flat.b0 ?? r.flat.blend) * k));
    }
    this.terrain.setFlats(list);
  }

  /**
   * Content size targets: normal up to ~5 items, then gentle steps to at most 2x at 50+. A group
   * only grows into free room (it never runs into a neighbour).
   */
  private updateSizeTargets(snap = false) {
    // same base size per level: each owner's models (as a group, about its anchor) fill its level's
    // footprint, measured from their bounds at true scale (the hillside letter is a decal: not counted)
    const info = [...this.groups.entries()].map(([o, g]) => {
      const base = this.baseOf(o);
      const R = this.naturalRadius(o);
      g.n = R > 1 && base ? base / R : 1;
      return { o, g, R: R > 1 ? R * g.n : 30 };
    });
    // ...then each grows with its content, only into free room (it never runs into a neighbour)
    for (const a of info) {
      let k = contentScale(this.content[a.o] ?? 0);
      for (const b of info) {
        if (b === a) continue;
        const free = Math.hypot(a.g.x - b.g.x, a.g.z - b.g.z) - a.R - b.R - 40;
        k = Math.min(k, Math.max(1, 1 + free / 2 / a.R));
      }
      a.g.kt = Math.round(a.g.n * k * 1000) / 1000;
      if (snap) a.g.k = a.g.kt;
    }
  }

  /** Items held per owner id (a place or district: its whole subtree). Landmarks resize smoothly. */
  setContent(counts: Record<string, number>) {
    this.content = { ...counts };
    this.updateSizeTargets();
  }

  /** Radius (m) of everything an owner stands on the map at true scale, about the ensemble's middle (0: nothing). */
  private naturalRadius(owner: string): number {
    const rs = this.riding.filter((r) => r.owner === owner && !r.o.userData.draped && r.rad);
    if (!rs.length) return 0;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const r of rs) {
      x0 = Math.min(x0, r.x - r.rad!);
      x1 = Math.max(x1, r.x + r.rad!);
      z0 = Math.min(z0, r.z - r.rad!);
      z1 = Math.max(z1, r.z + r.rad!);
    }
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    return Math.max(...rs.map((r) => Math.hypot(r.x - cx, r.z - cz) + r.rad!));
  }

  /** An owner's level base footprint (m): area landmarks and areas/districts share one, places a smaller one. */
  private baseOf(owner: string): number | null {
    const kind = this.placed.get(owner)?.e.kind;
    if (!kind) return null;
    return this.riding.some((r) => r.owner === owner && r.lm) ? levelFootprint('area') : levelFootprint(kind);
  }

  /** Footprint radius (m) an owner's models cover now, and the level's base (tests, review shots). */
  footprintOf(owner: string): { r: number; base: number; content: number } | null {
    const g = this.groups.get(owner), base = this.baseOf(owner);
    if (!g || !base) return null;
    const R = this.naturalRadius(owner);
    return R ? { r: R * g.k, base, content: g.k / g.n } : null;
  }

  /** Current content scale of an owner's models (1 = normal). */
  sizeOf(owner: string) {
    return this.groups.get(owner)?.k ?? 1;
  }

  private updateDecal() {
    const d = this.decal;
    if (!d) return;
    if (!letterTex) letterTex = letterTexture(this.renderer.capabilities.getMaxAnisotropy());
    // the hillside letter belongs to its owner's ensemble: it moves and scales with the group
    const [x, z] = this.sizedXZ(d.owner, d.x, d.z), s = d.k * (this.groups.get(d.owner)?.k ?? 1);
    const pop = (d.holder.userData.pop as number | undefined) ?? 0;
    this.terrain.setDecal(letterTex, x, z, LETTER.w * s, LETTER.d * s, d.rot, pop, this.lib.get('paint-white').color);
  }

  /** World box of a model as it stands (while it pops in: at its full size). */
  private trueBox(o: THREE.Object3D): THREE.Box3 {
    const box = new THREE.Box3().setFromObject(o);
    const r = this.riding.find((q) => q.o === o || q.o === o.parent);
    if (!r || r.o.userData.draped || r.pop === 1) return box;
    const s = r.o.scale.x / (this.groups.get(r.owner)?.k ?? 1);
    if (s <= 0.001) return box;
    const at = r.o.position;
    box.min.sub(at).divideScalar(s).add(at);
    box.max.sub(at).divideScalar(s).add(at);
    return box;
  }

  private buildLabels() {
    const defs: LabelDef[] = [];
    for (const p of this.placed.values()) {
      const lift = p.e.labelY ?? (p.e.kind === 'area' ? 60 : p.e.kind === 'district' ? 45 : 4);
      const [lx, lz] = p.e.labelAt ? this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon) : [p.x, p.z];
      defs.push({ id: p.e.id, kind: p.e.kind, text: p.e.name, sub: p.e.kind === 'area' ? undefined : p.e.placeholder, x: lx, z: lz, lift, clickable: true, area: this.areaOf(p.e.id) });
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
    const g = this.growth.get(id) ?? this.growth.get(this.areaOf(id));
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
    const exclude = [...this.placed.values()].filter((p) => p.recipe).map((p) => ({ x: p.x, z: p.z, r: Math.max(p.recipe!.pad.w, p.recipe!.pad.d) * 0.75 * (p.scale ?? 1) * (this.groups.get(p.e.id)?.k ?? 1) }));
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

  /** The whole grown island. Keeps the current heading; only the first view of a session picks one. */
  regionView(initial = false): View {
    const portrait = this.size.w / this.size.h < 0.8;
    const pts: THREE.Vector3[] = [];
    let first: Growth | null = null;
    for (const [gid, g] of this.growth) {
      if (g.p <= 0 && !this.growAnims.some((a) => a.id === gid)) continue;
      first ??= g;
      // the grown land's outline: walk out from the anchor until the sea
      for (let i = 0; i < 32; i++) {
        const a = (i / 32) * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a);
        let far = g.r * 0.3;
        for (let r = g.r * 0.3; r <= g.r * 1.6; r += 120) if (this.landRel(g.x + dx * r, g.z + dz * r) > 0) far = r;
        pts.push(new THREE.Vector3(g.x + dx * far, 0, g.z + dz * far));
      }
    }
    if (!pts.length) for (const [x, z] of START_BOX) pts.push(new THREE.Vector3(x, 0, z));
    if (!initial) return this.fitView(pts, portrait ? 0.62 : 0.74, this.rig.az, 0.92, 400, portrait ? { top: 0.14, bottom: 0.16 } : { top: 0.07, bottom: 0.03 });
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
      const r = q.recipe ? Math.max(q.recipe.pad.w, q.recipe.pad.d) * 0.5 * (q.scale ?? 1) * (this.groups.get(q.e.id)?.k ?? 1) : 30;
      for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) pts.push(new THREE.Vector3(q.x + dx, q.y + 30, q.z + dz));
    }
    const p = this.placed.get(id)!;
    const portrait = this.size.w / this.size.h < 0.8;
    void p;
    // the current heading (the camera never turns by itself); never closer than ~1.3 km, so a lone
    // landmark still shows its coast and hills
    return this.fitView(pts, 0.84, this.rig.az, portrait ? 0.86 : 0.8, 1300);
  }

  private placeView(id: string): View {
    const p = this.placed.get(id)!;
    if (p.recipe) {
      // the recipe's fly-in direction, pulled back until the whole scene (pad + tallest piece) fits
      const k = (p.scale ?? 1) * (this.groups.get(id)?.k ?? 1);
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
      // the recipe's tilt, at the current heading (no automatic turn)
      const v = this.fitView(pts, Math.min(s.phi, 1.0), this.rig.az, 0.82, s.radius);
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
      this.rig.flyTo(this.placeView(id), ms);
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
      if (prev && this.level === 'place') {
        const p = this.placed.get(prev);
        const area = p?.e.parent ? (this.placed.get(p.e.parent)?.e.parent ?? p.e.parent) : null;
        if (area) this.flyTo(area, 1300);
      }
    }
    this.emit('select', id);
  }

  /** Legacy: one of the old palettes (day / golden / dusk / night), as the island style of that name. */
  setPalette(id: PaletteId) {
    this.setIslandStyle(islandStyleFromPalette(id));
  }

  private styleKey = '';
  /**
   * The island style (UI4 item 10): the world's colors, independent of the site theme. A preset id
   * (`ISLAND_STYLES`) or Custom: `{ base, colors: { landLow, landHigh, rock, sand, water, foliage } }`.
   */
  setIslandStyle(style: IslandStyle) {
    const r = resolveIslandStyle(style);
    if (r.key === this.styleKey) return;
    this.styleKey = r.key;
    this.island = r.palette;
    this.applyPalette(r.palette, r.models, r.overrides);
    this.emit('islandStyle', { dark: r.dark, sky: r.palette.sky });
  }

  /** The island style's palette now (dark, sky...). */
  get islandPalette(): Palette {
    return this.island;
  }

  private applyPalette(pal: Palette, models: PaletteId, overrides: Record<string, string>) {
    const id = models;
    this.palette = id;
    this.terrain.setPalette(pal);
    this.lib.setPalette(id);
    this.lib.setOverrides(overrides);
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
    this.shadowDirty = true;
    this.catcherMat.opacity = pal.dark ? 0.35 : 0.2;
    this.trees.setColors(pal.treeLeaf, `#${this.lib.get('tree-trunk').color.getHexString()}`);
    this.updatePads();
    this.updateDecal();
    this.glowBase = id === 'night' ? 0.32 : id === 'dusk' ? 0.12 : 0;
    this.terrain.setLift(pal.dark ? 0.55 : 0);
    this.soft.setColor(this.accents.primary, pal.dark);
    for (const b of this.blobs) {
      const base = b.userData.base as THREE.Vector3, k = 0.06 * pal.shadow * Math.max(b.scale.x, b.scale.z) / 10;
      b.position.set(base.x - dir.x * k, base.y, base.z - dir.z * k);
      (b.material as THREE.MeshBasicMaterial).opacity = pal.dark ? 0.5 : 0.6;
    }
  }

  private updatePads() {
    const pads = [...this.placed.values()].filter((p) => p.recipe).map((p) => {
      const r = p.recipe!.pad;
      const k = (p.scale ?? 1) * (this.groups.get(p.e.id)?.k ?? 1);
      return { x: p.x, z: p.z, w: r.w * k, d: r.d * k, radius: (r.radius ?? Math.min(r.w, r.d) * 0.28) * k, rot: p.heading, color: this.lib.get(r.ground).color.clone() };
    });
    this.terrain.setPads(pads);
  }

  setAccents(a: Accents) {
    this.accents = a;
    this.lib.setAccents(a);
    this.soft.setColor(a.primary, this.island.dark);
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
    this.rebuildSoftArcs();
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
    // a place can be dragged to move it (district zoom and closer); areas/districts drag by their landmark or label
    this.opts.canvas.style.cursor = id ? (this.level !== 'region' && this.placed.get(id)?.e.kind === 'place' ? 'grab' : 'pointer') : '';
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
    this.downs++;
    // a second finger turns the gesture into a pinch: no tap
    this.down = this.downs > 1 ? null : { x: e.clientX, y: e.clientY };
  };
  private downs = 0;
  /** UI6b: no area has grown (and none is growing): the island is all sea. */
  get blank(): boolean {
    for (const g of this.growth.values()) if (g.p > 0) return false;
    return !this.growAnims.length;
  }
  /**
   * A tap (click without a drag) tells the UI what is under it: a place, district or area (add to
   * it), open land (make something new there) or water. The UI decides what to do.
   */
  private onUp = (e: PointerEvent) => {
    this.downs = Math.max(0, this.downs - 1);
    if (!this.down || Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 6) return;
    this.down = null;
    const r = this.opts.canvas.getBoundingClientRect();
    const id = this.hitTest(e.clientX, e.clientY);
    const g = this.groundAt(e.clientX, e.clientY);
    // FREE-PLACEMENT: anywhere on the map counts (sea: an island rises; slope: a terrace)
    const land = !!g && (this.blank || inBounds(this.dropHalf, g.x, g.z));
    this.emit('tap', {
      id,
      x: e.clientX - r.left,
      y: e.clientY - r.top,
      ground: g ? { x: g.x, z: g.z } : null,
      land,
      level: this.level,
      near: !id && g && land ? this.homeAt(g.x, g.z) : null,
    });
  };

  /** Where a screen point meets the rendered ground (or the sea surface): a ray march, then bisection. */
  groundAt(cx: number, cy: number): { x: number; z: number } | null {
    const r = this.opts.canvas.getBoundingClientRect();
    this.ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.rig.camera);
    const o = this.ray.ray.origin, d = this.ray.ray.direction;
    const above = (t: number) => o.y + d.y * t - this.terrain.groundY(o.x + d.x * t, o.z + d.z * t);
    const far = this.rig.dist * 8;
    let step = Math.max(2, this.rig.dist / 300), a = 0, b = -1;
    for (let t = 0; t < far; t += step, step *= 1.015) {
      if (above(t) <= 0) {
        b = t;
        break;
      }
      a = t;
    }
    if (b < 0) return null;
    for (let i = 0; i < 24; i++) {
      const m = (a + b) / 2;
      if (above(m) > 0) a = m;
      else b = m;
    }
    return { x: o.x + d.x * b, z: o.z + d.z * b };
  }

  /** The district (or area, if it has none) a ground point belongs to: the nearest one of the nearest grown area. */
  homeAt(x: number, z: number): string | null {
    let area: Placed | null = null, ad = Infinity;
    for (const p of this.placed.values()) {
      if (p.e.kind !== 'area' || (this.growth.get(p.e.id)?.p ?? 0) < 0.85) continue;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < ad) {
        ad = d;
        area = p;
      }
    }
    if (!area) return null;
    let best: Placed | null = null, bd = 2200;
    for (const p of this.placed.values()) {
      if (p.e.kind !== 'district' || p.e.parent !== area.e.id) continue;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    return (best ?? area).e.id;
  }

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
    this.rebuildSoftArcs();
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

  /** Every linked place pair whose ends are on grown land, as soft arcs (weight = link count). */
  private rebuildSoftArcs() {
    const seen = new Map<string, { a: Placed; b: Placed; count: number }>();
    for (const l of this.data.links) {
      const a = this.placed.get(l.from), b = this.placed.get(l.to);
      if (!a || !b || a === b || !this.labelVisible(a.e.id) || !this.labelVisible(b.e.id)) continue;
      const key = a.e.id < b.e.id ? `${a.e.id}|${b.e.id}` : `${b.e.id}|${a.e.id}`;
      const cur = seen.get(key);
      if (cur) cur.count += l.count ?? 1;
      else seen.set(key, { a, b, count: l.count ?? 1 });
    }
    const anchors = new Map<string, THREE.Vector3>();
    const at = (p: Placed) => anchors.get(p.e.id) ?? anchors.set(p.e.id, this.arcAnchor(p)).get(p.e.id)!;
    this.soft.set([...seen.values()].map(({ a, b, count }) => ({ a: a.e.id, b: b.e.id, count, from: at(a), to: at(b) })));
  }

  private arcFocusKey = '';
  /** Bright arcs: the selected and hovered places (an area or district lights up everything in it). */
  private focusArcs() {
    const key = `${this.selected}|${this.hovered}|${this.arcHover}`;
    if (key === this.arcFocusKey) return;
    this.arcFocusKey = key;
    const ids = new Set<string>();
    for (const id of [this.selected, this.hovered, this.arcHover]) {
      const p = id ? this.placed.get(id) : null;
      if (!p) continue;
      ids.add(p.e.id);
      if (p.e.kind !== 'place') for (const q of this.placed.values()) if (q.e.parent === p.e.id || (q.e.parent && this.placed.get(q.e.parent)?.e.parent === p.e.id)) ids.add(q.e.id);
    }
    this.soft.focus([...ids]);
  }

  /** Lights up a place's arcs while the UI hovers it (e.g. its in-map sheet). */
  setArcHover(id: string | null) {
    this.arcHover = id;
  }

  /** Number of soft arcs drawn (tests). */
  get arcCount() {
    return this.soft.count;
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
    if (p.recipe) return new THREE.Vector3(p.x, box.max.y + Math.max(p.recipe.pad.w, p.recipe.pad.d) * (p.scale ?? 1) * (this.groups.get(p.e.id)?.k ?? 1) * 0.3, p.z);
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
  /**
   * Real shadows only near the ground: the light's box follows the focus. Perf (UI4 7): the light
   * always casts (toggling castShadow recompiled every material when a zoom crossed the limit: a long
   * frame); far out the shadow just fades to nothing. The shadow map re-renders only when its box
   * moved a step, changed size, or the models moved (not every frame).
   */
  private updateShadow(dist: number) {
    const on = dist < 2600;
    const k = on ? 1 : 0;
    if (this.sun.shadow.intensity !== k) {
      this.sun.shadow.intensity = k;
      if (on) this.shadowDirty = true;
    }
    if (!on) return;
    const S = THREE.MathUtils.clamp(dist * 0.9, 140, 1400);
    if (Math.abs(S - this.shadowSize) > this.shadowSize * 0.08) {
      this.shadowSize = S;
      const c = this.sun.shadow.camera;
      c.left = c.bottom = -S;
      c.right = c.top = S;
      c.updateProjectionMatrix();
      this.shadowDirty = true;
    }
    // the box moves in steps of 1/8 of its size
    const g = this.shadowSize / 8, t = this.rig.target;
    const sx = Math.round(t.x / g) * g, sz = Math.round(t.z / g) * g;
    if (sx !== this.shadowAt.x || sz !== this.shadowAt.z || Math.abs(t.y - this.shadowAt.y) > g) {
      this.shadowAt.set(sx, t.y, sz);
      this.shadowDirty = true;
    }
    if (!this.shadowDirty) return;
    this.shadowDirty = false;
    this.sun.target.position.copy(this.shadowAt);
    this.sun.position.copy(this.shadowAt).addScaledVector(this.sunDir, 2500);
    this.sun.target.updateMatrixWorld();
    this.renderer.shadowMap.needsUpdate = true;
  }
  private shadowDirty = true;
  private shadowAt = new THREE.Vector3(NaN, 0, NaN);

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
      if (this.riseAnims.length) this.syncRises(now);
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
    } else if (this.riseAnims.length) {
      // FREE-PLACEMENT: an island rising out of the sea; models on it ride up and pop in
      const live = this.syncRises(now);
      this.updateRiding(now);
      if (++this.growFrame % 5 === 0) this.labels.ground((x, z) => this.terrain.groundY(x, z));
      if (!live) this.afterGrowth(false);
    } else if (this.lift.k !== this.lift.target || this.riding.some((r) => r.pop > 1)) this.updateRiding(now);
    // the lifted look of a dragged place eases in and out (fast: it must feel like picking it up)
    if (this.lift.k !== this.lift.target) {
      this.lift.k += (this.lift.target - this.lift.k) * Math.min(1, dt / (this.lift.target ? 45 : 70));
      if (Math.abs(this.lift.k - this.lift.target) < 0.01) {
        this.lift.k = this.lift.target;
        if (!this.lift.k) this.lift.ids.clear();
      }
    }
    // content size: groups ease toward their target
    let resized = false, settled = false;
    for (const g of this.groups.values()) {
      if (g.k === g.kt) continue;
      g.k += (g.kt - g.k) * Math.min(1, dt / 260);
      if (Math.abs(g.k - g.kt) < 0.002) {
        g.k = g.kt;
        settled = true;
      }
      resized = true;
    }
    if (resized) {
      this.updateRiding(now);
      this.syncFlats();
      this.updatePads();
      if (settled) {
        this.buildPins();
        this.drape();
        this.labels.ground((x, z) => this.terrain.groundY(x, z));
        this.updateArcs();
      }
    }

    this.edgePan(dt);
    this.rig.update(now, dt, this.size);
    const cam = this.rig.camera, dist = this.rig.dist;
    this.terrain.update(cam, now);
    // labels and the hillside letter follow finer terrain as it streams in (not every 30 frames regardless)
    if (this.groundDirty && this.groundTick-- <= 0) {
      this.groundTick = 20;
      this.groundDirty = false;
      this.labels.ground((x, z) => this.terrain.groundY(x, z));
      this.drape();
    }
    // haze and fog follow the zoom
    const near = dist * 1.15 + 800, far = dist * 4 + 12000;
    this.terrain.setHaze(near, far, this.island.dark ? 0.6 : 0.62);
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
    // hover picking raycasts every model: not while the map is moving under the cursor (pan, zoom, fly)
    if (this.pointer?.dirty && !this.rig.flying && !this.rig.busy && !this.mv?.live) {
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
    this.focusArcs();
    this.soft.update(this.size.w, this.size.h, dt);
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
  // ---------- p3: in-map sheets, click to create, live places ----------
  /** Labels to hide (a place's in-map sheet shows its name) and screen boxes labels keep clear of. */
  setLabelHidden(ids: Iterable<string>, obstacles: [number, number, number, number][] = []) {
    this.labels.hidden = new Set(ids);
    this.labels.obstacles = obstacles;
  }

  /**
   * Screen point (canvas CSS px) of an entity's label anchor, whether its land is up and it is in front,
   * and `r`: the screen radius of what stands there (its own models), so UI can sit beside it.
   */
  anchorOf(id: string): { x: number; y: number; front: boolean; shown: boolean; r: number } | null {
    const p = this.placed.get(id);
    if (!p) return null;
    const [lx, lz] = p.e.kind !== 'place' && p.e.labelAt ? this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon) : [p.x, p.z];
    const lift = p.e.kind === 'place' ? 6 : (p.e.labelY ?? (p.e.kind === 'area' ? 60 : 45));
    const gy = this.terrain.groundY(lx, lz);
    const cam = this.rig.camera;
    const v = new THREE.Vector3(lx, gy + lift, lz).project(cam);
    const sx = ((v.x + 1) / 2) * this.size.w, sy = ((1 - v.y) / 2) * this.size.h;
    // footprint of its own models (at their content size)
    const g = this.groups.get(id);
    let R = 0;
    for (const r of this.riding) if (r.owner === id && !r.o.userData.draped) R = Math.max(R, (Math.hypot(r.x - (g?.x ?? r.x), r.z - (g?.z ?? r.z)) + (r.rad ?? 30)) * (g?.k ?? 1));
    let rs = 0;
    if (R > 0)
      for (const [dx, dz] of [[R, 0], [-R, 0], [0, R], [0, -R]] as const) {
        const q = new THREE.Vector3(lx + dx, gy, lz + dz).project(cam);
        rs = Math.max(rs, Math.hypot(((q.x + 1) / 2) * this.size.w - sx, ((1 - q.y) / 2) * this.size.h - sy));
      }
    return { x: sx, y: sy, front: v.z < 1, shown: this.labelVisible(id), r: rs };
  }

  /** Screen point (canvas CSS px) of a world ground point. */
  screenAt(x: number, z: number): { x: number; y: number; front: boolean } {
    const v = new THREE.Vector3(x, this.terrain.groundY(x, z), z).project(this.rig.camera);
    return { x: ((v.x + 1) / 2) * this.size.w, y: ((1 - v.y) / 2) * this.size.h, front: v.z < 1 };
  }

  /** Ids of the entities on the map. */
  get entityIds(): string[] {
    return [...this.placed.keys()];
  }

  /**
   * Adds an area, district or place to the running map (live, e.g. from the server). One with a growth
   * radius (every area) raises its land first; its model (kit piece, custom glb or a placeholder
   * marker) pops in once the land is up.
   */
  async addEntity(e: WorldEntity, opts: { instant?: boolean } = {}) {
    if (this.placed.has(e.id)) return;
    const [x, z] = this.toXZ(e.lat, e.lon);
    this.placed.set(e.id, { e, x, z, y: this.terrain.groundY(x, z), heading: 0, pinSpots: new Map() });
    if (e.kind === 'area' || e.growRadius) {
      this.growth.set(e.id, { x, z, r: e.growRadius ?? GROW_R, p: opts.instant ? 1 : 0 });
      this.syncGrowth();
      if (!opts.instant) this.grow(e.id);
    }
    this.buildLabels();
    if (e.scene) await this.loadScene(e);
    else if (hasModel(e)) await this.loadModel(e);
    if (this.disposed) return;
    for (const r of this.riding) if (r.owner === e.id) this.finishRiding(r);
    this.syncFlats();
    this.updateRiding(performance.now(), !!opts.instant);
    this.updateSizeTargets();
    this.buildPins();
    this.rebuildSoftArcs();
    if (opts.instant) this.afterGrowth(true);
  }

  private lmLoading = new Set<string>();
  /** Ids of the landmark rows on the map. */
  get landmarkIds(): string[] {
    return this.riding.flatMap((r) => (r.lmId ? [r.lmId] : []));
  }

  /**
   * APPROVE-SIZE: adds a landmark row to the running map (live, e.g. the Cal Poly campus a new district
   * brings). It sits in its owner's size group like a landmark loaded at start, and pops in once its land is up.
   */
  async addLandmark(l: WorldData['landmarks'][number]) {
    if (!l.id || this.lmLoading.has(l.id) || this.landmarkIds.includes(l.id) || !this.placed.has(l.owner)) return;
    this.lmLoading.add(l.id);
    try {
      await this.loadLandmark(l);
    } finally {
      this.lmLoading.delete(l.id);
    }
    if (this.disposed) return;
    for (const r of this.riding) if (r.lmId === l.id) this.finishRiding(r);
    this.syncFlats();
    this.drape();
    this.updateRiding(performance.now());
    this.updateSizeTargets();
    this.buildPins();
  }

  /** Removes a landmark row's model from the map (its owner was deleted, or the row went). */
  removeLandmark(id: string) {
    const gone = this.riding.filter((r) => r.lmId === id);
    if (!gone.length) return;
    for (const r of gone) {
      this.scene.remove(r.o);
      r.o.traverse((m) => {
        const i = this.pickables.indexOf(m);
        if (i >= 0) this.pickables.splice(i, 1);
        const d = this.drapes.indexOf(m as THREE.Mesh);
        if (d >= 0) this.drapes.splice(d, 1);
      });
      if (this.decal?.holder === r.o) {
        this.decal = null;
        this.terrain.setDecal(null, 0, 0, 0, 0, 0, 0);
      }
    }
    this.riding = this.riding.filter((r) => !gone.includes(r));
    this.lmObjects = this.lmObjects.filter((l) => !gone.some((r) => r.o === l.o.parent));
    this.syncFlats();
    this.updateSizeTargets();
  }

  /** Removes an entity (and its models) from the map. */
  removeEntity(id: string) {
    if (!this.placed.delete(id)) return;
    this.dropModels(id);
    if (this.growth.delete(id)) this.syncGrowth();
    this.groups.delete(id);
    if (this.selected === id) this.select(null);
    this.syncFlats();
    this.buildLabels();
    this.afterGrowth(true);
  }

  /** Moves an entity on the map: its models, its grown land, its hillside letter and its label anchor follow. */
  moveEntity(id: string, lat: number, lon: number) {
    const p = this.placed.get(id);
    if (!p) return;
    const [x, z] = this.toXZ(lat, lon);
    const dx = x - p.x, dz = z - p.z;
    if (!dx && !dz) return;
    p.x = x;
    p.z = z;
    p.e.lat = lat;
    p.e.lon = lon;
    this.shiftExtras(id, dx, dz, true);
    for (const r of this.riding)
      if (r.owner === id) {
        r.x += dx;
        r.z += dz;
        if (r.flat) r.flat = this.terrain.terrace(r.flat.x + dx, r.flat.z + dz, r.flat.r, r.flat.b0 ?? r.flat.blend);
        if (r.o.userData.scene) r.o.position.x += dx;
      }
    const g = this.groups.get(id);
    if (g) {
      g.x += dx;
      g.z += dz;
    }
    this.syncFlats();
    this.updateRiding(performance.now(), true);
    this.updatePads();
    this.buildLabels();
    this.updateSizeTargets();
    this.buildPins();
    this.updateArcs();
    this.rebuildTrees();
    if (this.growth.has(id)) this.afterGrowth(true);
  }

  /**
   * UI6: what else belongs to an entity's spot: its grown land, the hillside letter, its label anchor.
   * `keep` also moves the label anchor stored on the entity (a real move, not a drag preview).
   */
  private shiftExtras(id: string, dx: number, dz: number, keep: boolean) {
    const g = this.growth.get(id);
    if (g) {
      g.x += dx;
      g.z += dz;
      this.syncGrowth();
    }
    const d = this.decal;
    if (d && d.owner === id) {
      d.x += dx;
      d.z += dz;
      this.updateDecal();
    }
    const p = this.placed.get(id);
    if (keep && p?.e.labelAt) {
      const [lx, lz] = this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon);
      const ix = this.terrain.index;
      p.e.labelAt = { lat: ix.origin.lat - (lz + dz) / ix.mPerDegLat, lon: ix.origin.lon + (lx + dx) / ix.mPerDegLon };
    }
  }

  /** UI6: an entity and everything in it (an area's districts and places), parents first. */
  subtreeOf(id: string): string[] {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const q of this.placed.values()) if (q.e.parent === out[i]) out.push(q.e.id);
    return out;
  }

  /** Places drag from district zoom in; areas and districts (with their landmarks) at any zoom. */
  private canDrag(id: string): boolean {
    const k = this.placed.get(id)?.e.kind;
    return !!k && (k !== 'place' || this.level !== 'region');
  }

  /** Swaps an entity's own model (kit piece, custom glb or placeholder), popping the new one in. */
  async setModel(id: string, m: Pick<WorldEntity, 'model' | 'modelUrl' | 'placeholder' | 'scale'>) {
    const p = this.placed.get(id);
    if (!p || p.e.scene) return;
    const same = p.e.model === m.model && p.e.modelUrl === m.modelUrl && p.e.placeholder === m.placeholder;
    p.e.model = m.model;
    p.e.modelUrl = m.modelUrl;
    p.e.placeholder = m.placeholder;
    if (m.scale != null) p.e.scale = m.scale;
    if (same) return;
    this.dropModels(id);
    if (hasModel(p.e)) await this.loadModel(p.e);
    for (const r of this.riding) if (r.owner === id) this.finishRiding(r);
    this.syncFlats();
    this.updateRiding(performance.now());
    this.buildLabels();
    this.updateSizeTargets();
  }

  private dropModels(owner: string) {
    const gone = this.riding.filter((r) => r.owner === owner && r.o.userData.model);
    for (const r of gone) {
      this.scene.remove(r.o);
      r.o.traverse((m) => {
        const i = this.pickables.indexOf(m);
        if (i >= 0) this.pickables.splice(i, 1);
      });
    }
    this.riding = this.riding.filter((r) => !gone.includes(r));
    this.lmObjects = this.lmObjects.filter((l) => !gone.some((r) => r.o === l.o.parent));
  }

  /** An entity's own model: a kit piece, a custom glb, or a placeholder marker. Returns its flat pad. */
  private async loadModel(e: WorldEntity): Promise<Flat | null> {
    const p = this.placed.get(e.id);
    if (!p) return null;
    let o: THREE.Object3D;
    try {
      o = e.modelUrl ? await this.assets.loadUrl(e.modelUrl) : e.model ? await this.assets.load(e.model) : placeholderMarker(this.lib);
    } catch {
      o = placeholderMarker(this.lib);
    }
    if (!(e.placeholder && !e.model && !e.modelUrl)) o = mergeByMaterial(o);
    // a placeholder reads at district zoom (about as wide as a small landmark)
    let k = e.scale ?? (e.modelUrl ? 3.5 : e.model ? 1 : 2);
    if (e.modelUrl && e.scale == null && e.footprint) {
      // an agent-built model fills the footprint its place reserved
      const s = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
      if (Math.max(s.x, s.z) > 0.1) k = (e.footprint * 2) / Math.max(s.x, s.z);
    }
    o.scale.setScalar(k);
    const holder = new THREE.Group();
    holder.position.set(p.x, 0, p.z);
    holder.add(o);
    holder.userData.model = true;
    o.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) {
        m.userData.owner = e.id;
        this.pickables.push(m);
      }
    });
    this.scene.add(holder);
    holder.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o);
    const sz = box.getSize(new THREE.Vector3());
    const rad = Math.max(sz.x, sz.z) * 0.5;
    const flat = this.terrain.terrace(p.x, p.z, rad * 1.1, Math.max(40, rad * 0.8));
    this.riding.push({ o: holder, owner: e.id, area: this.areaOf(e.id), x: p.x, z: p.z, pop: -1, flat });
    this.groupOf(e.id, p.x, p.z);
    this.lmObjects.push({ owner: e.id, o });
    return flat;
  }

  /** Lights up an entity's land and label like a hover, without raising a hover event (search results). */
  highlight(id: string | null) {
    if (id && !this.placed.has(id)) id = null;
    this.quietHover = true;
    this.setHover(id);
    this.quietHover = false;
  }

  // ---------- ui4 + FREE-PLACEMENT: press-and-drag a place to move it ----------
  // Mouse: press on a model, label or sheet name and move. Touch (the phone is the main device): press and
  // hold a model, label or sheet header (~0.35 s); it lifts with a haptic tick and follows the same finger;
  // let go to drop it (haptic). A second finger before the lift cancels it and pinches instead. Anywhere on
  // the map is fine: the land previews the island (sea) or terrace (slope) it will get.
  private mv: {
    id: string;
    pid: number;
    x0: number;
    y0: number;
    live: boolean;
    from: { x: number; z: number };
    at: { x: number; z: number } | null;
    ok: boolean;
    touch: boolean;
    timer: number;
    group: { id: string; x: number; z: number }[];
    grab: { x: number; z: number };
    /** Last pointer position (auto-pan keeps the place under it). */
    last: { x: number; y: number };
    /** What the land does at the current spot (a change ticks a haptic). */
    mode: 'island' | 'terrace' | 'none' | 'off';
    bare: ((x: number, z: number) => number) | null;
  } | null = null;
  /** The lifted look of the dragged group (eases in on pickup, out after the drop). */
  private lift = { k: 0, target: 0, ids: new Set<string>() };
  private previewTimer = 0;

  /** The place, district or area whose model is under a screen point, if it can be dragged from here. */
  private placeModelAt(cx: number, cy: number): string | null {
    const r = this.opts.canvas.getBoundingClientRect();
    this.ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.rig.camera);
    // a place's own model (kit piece, scene, custom, placeholder), or (UI6) a landmark: it drags its area/district
    const hit = this.ray.intersectObjects(this.pickables, false).find((h) => h.object.visible);
    const owner = hit ? (hit.object.userData.owner as string | undefined) : undefined;
    return owner && this.canDrag(owner) ? owner : null;
  }

  /** The camera asks before it pans: a press on a place's model drags the place instead (touch: after a long press). */
  private claimPointer = (e: PointerEvent): boolean => {
    if (this.mv) return this.mv.live || e.pointerId === this.mv.pid;
    if (e.pointerType === 'touch') {
      const id = this.placeModelAt(e.clientX, e.clientY);
      if (id) this.pressPlace(id, e);
      return false;
    }
    if (e.button !== 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    const id = this.placeModelAt(e.clientX, e.clientY);
    if (!id) return false;
    this.pressPlace(id, e);
    return true;
  };

  /** How long a finger holds still on a place before it lifts (iOS home screen feel). */
  static readonly HOLD_MS = 380;

  private pressPlace(id: string, e: PointerEvent) {
    const p = this.placed.get(id);
    if (!p || this.mv) return;
    const touch = e.pointerType === 'touch';
    const group = this.subtreeOf(id).map((g) => ({ id: g, x: this.placed.get(g)!.x, z: this.placed.get(g)!.z }));
    // UI6: keep the grab offset (a big area pressed by its label or a landmark doesn't jump to the pointer)
    const g0 = p.e.kind === 'place' ? null : this.groundAt(e.clientX, e.clientY);
    const grab = g0 && Math.hypot(g0.x - p.x, g0.z - p.z) < 4000 ? { x: p.x - g0.x, z: p.z - g0.z } : { x: 0, z: 0 };
    this.mv = {
      id, pid: e.pointerId, x0: e.clientX, y0: e.clientY, live: false, from: { x: p.x, z: p.z }, at: null, ok: false, touch,
      timer: touch ? window.setTimeout(() => this.goLive(), World.HOLD_MS) : 0, group, grab, last: { x: e.clientX, y: e.clientY }, mode: 'none', bare: null,
    };
    addEventListener('pointermove', this.mvMove, { passive: false });
    addEventListener('pointerup', this.mvUp);
    addEventListener('pointercancel', this.mvCancelEv);
    addEventListener('keydown', this.mvKey, true);
    addEventListener('contextmenu', this.mvCtx, true);
    addEventListener('pointerdown', this.mvDown, true);
    // iOS: no text selection, callout or page scroll while the finger is held on a place
    if (touch) addEventListener('touchmove', this.mvTouchMove, { passive: false });
  }

  private goLive() {
    const m = this.mv;
    if (!m || m.live) return;
    m.live = true;
    m.bare = this.bare();
    if (m.touch) {
      this.rig.release(m.pid);
      haptic('pickup');
    }
    try {
      this.opts.canvas.setPointerCapture(m.pid);
    } catch {
      /* the pointer may already be up */
    }
    clearTimeout(this.previewTimer);
    this.lift.ids = new Set(m.group.map((g) => g.id));
    this.lift.target = 1;
    this.setHover(null);
    this.opts.canvas.style.cursor = 'grabbing';
    getSelection()?.removeAllRanges();
    this.emitDrag('start');
    // the place is already under the finger: show the land it would get right where it is
    this.dragAt(m.last.x, m.last.y);
  }

  private emitDrag(phase: PlaceDrag['phase']) {
    const m = this.mv;
    if (m) this.emit('placeDrag', { id: m.id, phase, ok: m.ok, ground: m.at ? { ...m.at } : null });
  }

  private mvTouchMove = (e: TouchEvent) => {
    if (this.mv && e.cancelable) e.preventDefault();
  };

  private mvMove = (e: PointerEvent) => {
    const m = this.mv;
    if (!m || e.pointerId !== m.pid) return;
    m.last = { x: e.clientX, y: e.clientY };
    if (!m.live) {
      const d = Math.hypot(e.clientX - m.x0, e.clientY - m.y0);
      if (m.touch) {
        if (d > 10) this.endDrag(); // it was a pan
        return;
      }
      if (d <= 5) return;
      this.goLive();
      return;
    }
    e.preventDefault();
    this.dragAt(e.clientX, e.clientY);
  };

  /** Moves the dragged group under a screen point, previewing the island or terrace it would get there. */
  private dragAt(cx: number, cy: number) {
    const m = this.mv;
    if (!m?.live) return;
    const p0 = this.groundAt(cx, cy);
    if (!p0) {
      m.ok = false;
      this.emitDrag('move');
      return;
    }
    const g = { x: p0.x + m.grab.x, z: p0.z + m.grab.z };
    m.at = g;
    // FREE-PLACEMENT: anywhere on the map (core's rule); only off the map is refused
    m.ok = inBounds(this.dropHalf, g.x, g.z);
    const pv = m.ok ? this.previewFor(m, g) : null;
    const mode = !m.ok ? 'off' : pv ? (pv.mode === 'island' ? 'island' : 'terrace') : 'none';
    if (mode !== m.mode) {
      if (m.mode !== 'none' || mode !== 'terrace') haptic(mode === 'off' ? 'invalid' : 'snap');
      m.mode = mode;
    }
    this.terrain.setPreview(pv);
    this.dragGroupTo(m, g.x, g.z);
    this.emitDrag('move');
  }

  /** The island (in the sea) or terrace (on land) the dragged thing would get at g. */
  private previewFor(m: NonNullable<World['mv']>, g: { x: number; z: number }): LandPreview | null {
    const dx = g.x - m.from.x, dz = g.z - m.from.z;
    const items: LandItem[] = m.group.map((q) => {
      const e = this.placed.get(q.id)!.e;
      return { id: q.id, kind: e.kind, parent: e.parent, x: q.x + dx, z: q.z + dz, foot: this.footOf(q.id) };
    });
    const isl = deriveIslands(items, m.bare ?? this.bare(), this.terrain.index.root / 2).find((s) => Math.hypot(s.x - g.x, s.z - g.z) < 1);
    if (isl) return { mode: 'island', ...isl };
    const r = this.riding.find((q) => q.owner === m.id && q.flat);
    if (!r?.flat) return null;
    const k = this.groups.get(m.id)?.k ?? 1;
    return { mode: 'terrace', ...this.terrain.terrace(g.x, g.z, r.flat.r * k, (r.flat.b0 ?? r.flat.blend) * k) };
  }

  /** Auto-pan: a dragged place near a screen edge slides the map that way (per frame). */
  private edgePan(dt: number) {
    const m = this.mv;
    if (!m?.live) return;
    const r = this.opts.canvas.getBoundingClientRect();
    const E = this.phone ? 44 : 36, top = this.phone ? 116 : 0;
    const x = m.last.x - r.left, y = m.last.y - r.top;
    const ax = x < E ? -(E - x) / E : x > r.width - E ? (x - (r.width - E)) / E : 0;
    const ay = y < top + E ? -(top + E - y) / E : y > r.height - E ? (y - (r.height - E)) / E : 0;
    if (!ax && !ay) return;
    const s = (dt / 16) * 9;
    this.rig.panScreen(Math.max(-1, Math.min(1, ax)) * s, Math.max(-1, Math.min(1, ay)) * s);
    this.rig.camera.updateMatrixWorld();
    this.dragAt(m.last.x, m.last.y);
  }

  private mvUp = (e: PointerEvent) => {
    const m = this.mv;
    if (!m || e.pointerId !== m.pid) return;
    if (!m.live) return this.endDrag();
    // a click right after the drop must not act on what is under it (the haptic switch's own click is not it)
    const swallow = (c: MouseEvent) => {
      if (isHapticEvent(c)) return;
      c.stopPropagation();
      removeEventListener('click', swallow, true);
    };
    addEventListener('click', swallow, { capture: true });
    setTimeout(() => removeEventListener('click', swallow, true), 0);
    if (m.at && m.ok) {
      haptic('drop');
      // back to where it was, then a full move (pads, pins, trees, land) to the drop spot; the UI saves it.
      // The island or terrace it gets is the one the preview showed: no second rise.
      this.dragGroupTo(m, m.from.x, m.from.z);
      const ix = this.terrain.index;
      const dx = m.at.x - m.from.x, dz = m.at.z - m.from.z;
      this.landInstant = true;
      try {
        for (const g of m.group) this.moveEntity(g.id, ix.origin.lat - (g.z + dz) / ix.mPerDegLat, ix.origin.lon + (g.x + dx) / ix.mPerDegLon);
      } finally {
        this.landInstant = false;
      }
      // the baked land replaces the preview within a few frames
      this.previewTimer = window.setTimeout(() => !this.mv?.live && this.terrain.setPreview(null), 320);
    } else {
      haptic('invalid');
      this.terrain.setPreview(null);
      this.dragGroupTo(m, m.from.x, m.from.z);
    }
    this.lift.target = 0;
    this.emitDrag('end');
    this.endDrag();
  };

  private mvCancelEv = (e: PointerEvent) => {
    const m = this.mv;
    if (!m || e.pointerId !== m.pid) return;
    if (m.live) this.cancelPlaceDrag();
    else this.endDrag();
  };
  private mvKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !this.mv?.live) return;
    e.stopPropagation();
    this.cancelPlaceDrag();
  };
  private mvCtx = (e: MouseEvent) => {
    // iOS/Android long-press menus never show over a held place
    if (this.mv?.touch) e.preventDefault();
    if (!this.mv?.live) return;
    e.preventDefault();
    if (!this.mv.touch) this.cancelPlaceDrag();
  };
  private mvDown = (e: PointerEvent) => {
    const m = this.mv;
    if (!m) return;
    // a second finger: a pinch, not a move (before the lift it just cancels the pickup)
    if (e.pointerType === 'touch' && e.pointerId !== m.pid) {
      if (m.live) this.cancelPlaceDrag();
      else this.endDrag();
      return;
    }
    if (m.live && e.button === 2) this.cancelPlaceDrag();
  };

  /** Esc / right click / a second finger: the place goes back. */
  cancelPlaceDrag() {
    const m = this.mv;
    if (!m) return;
    if (m.live) {
      this.terrain.setPreview(null);
      this.dragGroupTo(m, m.from.x, m.from.z);
      this.lift.target = 0;
      this.emitDrag('cancel');
    }
    this.endDrag();
  }

  /** The place being dragged right now, if any. */
  get draggingPlace(): string | null {
    return this.mv?.live ? this.mv.id : null;
  }

  private endDrag() {
    const m = this.mv;
    if (!m) return;
    clearTimeout(m.timer);
    try {
      this.opts.canvas.releasePointerCapture(m.pid);
    } catch {
      /* not captured */
    }
    this.opts.canvas.style.cursor = '';
    this.mv = null;
    removeEventListener('pointermove', this.mvMove);
    removeEventListener('pointerup', this.mvUp);
    removeEventListener('pointercancel', this.mvCancelEv);
    removeEventListener('keydown', this.mvKey, true);
    removeEventListener('contextmenu', this.mvCtx, true);
    removeEventListener('pointerdown', this.mvDown, true);
    removeEventListener('touchmove', this.mvTouchMove);
  }

  /** Live preview while dragging: the place's models, label and arcs follow (pads, pins, trees wait for the drop). */
  private dragEntityTo(id: string, x: number, z: number) {
    const p = this.placed.get(id);
    if (!p) return;
    const dx = x - p.x, dz = z - p.z;
    if (!dx && !dz) return;
    p.x = x;
    p.z = z;
    for (const r of this.riding)
      if (r.owner === id) {
        r.x += dx;
        r.z += dz;
        if (r.flat) r.flat = { ...r.flat, x: r.flat.x + dx, z: r.flat.z + dz };
      }
    const g = this.groups.get(id);
    if (g) {
      g.x += dx;
      g.z += dz;
    }
    this.shiftExtras(id, dx, dz, false);
    const [lx, lz] = p.e.kind !== 'place' && p.e.labelAt ? this.toXZ(p.e.labelAt.lat, p.e.labelAt.lon) : [0, 0];
    const lab = p.e.kind !== 'place' && p.e.labelAt ? { x: lx + x - this.mvOrigin(id).x, z: lz + z - this.mvOrigin(id).z } : { x, z };
    this.labels.moveTo(id, lab.x, lab.z, this.terrain.groundY(lab.x, lab.z));
  }

  /** Where an entity was when the drag started (its label anchor is offset from there). */
  private mvOrigin(id: string): { x: number; z: number } {
    const g = this.mv?.group.find((q) => q.id === id);
    return g ?? { x: this.placed.get(id)!.x, z: this.placed.get(id)!.z };
  }

  /** Live preview of a drag: the pressed entity and everything in it move by the same offset (one ground pass). */
  private dragGroupTo(m: NonNullable<World['mv']>, x: number, z: number) {
    const dx = x - m.from.x, dz = z - m.from.z;
    for (const g of m.group) this.dragEntityTo(g.id, g.x + dx, g.z + dz);
    this.updateRiding(performance.now(), true);
    this.rebuildSoftArcs();
  }

  /** A press on a sheet's name drags its place too (the sheet carries the place's name); touch: press and hold. */
  pressPlaceFromUI(id: string, e: PointerEvent) {
    if ((e.pointerType !== 'touch' && e.button !== 0) || !this.canDrag(id)) return;
    this.pressPlace(id, e);
  }

  // ---------- ui4: focus an item (approve a suggestion -> see the thing added) ----------
  /**
   * Flies to a place's district view (centered on the place, close enough for its in-map sheet, at the
   * current heading: no automatic turn), then emits `focusItem` so the sheets can highlight the item.
   * An area or district target flies to its own view first.
   */
  focusItem(placeId: string, itemId: string | null, ms = 1400, tries = 20) {
    const p = this.placed.get(placeId);
    // LEVELS: an approve can create the place itself; wait for the world refresh that brings it
    if (!p) {
      if (tries > 0) setTimeout(() => this.focusItem(placeId, itemId, ms, tries - 1), 250);
      return;
    }
    const done = () => this.emit('focusItem', { placeId, itemId });
    if (p.e.kind !== 'place') {
      this.flyTo(placeId, ms);
      setTimeout(done, ms + 60);
      return;
    }
    if (this.selected) this.select(null);
    this.terrain.prefetch(p.x, p.z, 1500, this.terrain.index.maxLevel - 1);
    const target = new THREE.Vector3(p.x, this.terrain.groundY(p.x, p.z), p.z);
    // as close as the district view gets, never close enough to dive into the place scene
    const dist = THREE.MathUtils.clamp(Math.min(this.rig.dist, 1700), 1100, 1700);
    this.rig.flyTo({ target, dist, polar: THREE.MathUtils.clamp(this.rig.polar, 0.6, 0.9), az: this.rig.az }, ms, done);
  }

  // ---------- ui4: gestures from anywhere in the app ----------
  get canvas(): HTMLCanvasElement {
    return this.opts.canvas;
  }
  /** A wheel event from outside the canvas (labels, sheets, ctrl+wheel anywhere) zooms the map. */
  wheel(e: WheelEvent) {
    this.rig.handleWheel(e);
  }
  /** Touch pointers forwarded from the overlay (a pinch that started on a label or sheet). */
  forwardPointer(phase: 'down' | 'move' | 'up', e: PointerEvent) {
    this.rig.forwardPointer(phase, e);
  }
  /** No finger is on the screen (iOS may lose a pointerup): forget every touch; a dragged place drops where the finger left it. */
  endTouches() {
    this.rig.endTouches();
    const m = this.mv;
    if (!m?.touch) return;
    if (m.live) this.mvUp({ pointerId: m.pid } as PointerEvent);
    else this.endDrag();
  }
}

const hasModel = (e: WorldEntity) => !!(e.model || e.modelUrl || e.placeholder);

/** Stand-in for a model that an agent will build: a soft white plinth with a light-blue glass beacon. */
function placeholderMarker(lib: MaterialLibrary): THREE.Object3D {
  const g = new THREE.Group();
  const white = lib.get('offwhite') ?? new THREE.MeshStandardMaterial({ color: '#f4f5f2' });
  const glass = new THREE.MeshStandardMaterial({ color: '#9fd0ff', roughness: 0.15, metalness: 0, transparent: true, opacity: 0.72 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(15, 16, 2.4, 40), white);
  base.position.y = 1.2;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(11.5, 0.7, 10, 48).rotateX(Math.PI / 2), glass);
  ring.position.y = 2.6;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 12, 12), white);
  stem.position.y = 8;
  const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(6, 3), glass);
  orb.position.y = 18;
  for (const m of [base, ring, stem, orb]) {
    m.castShadow = true;
    g.add(m);
  }
  return g;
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
