// Quadtree terrain: loads baked height chunks on demand, picks a level of detail per frame and
// shades everything with one material (palette colors, soft hillshade, water, haze).
//
// The island grows: chunks hold the whole source island's heights, and the vertex shader lifts only
// what is above the local sea level (sea.ts), so land rises out of the water as areas are added.
// FREE-PLACEMENT: the land adapts to what is put on it. Terraces (level pads under every model, on any
// slope) and raised islands (under things put in the sea) are baked into the chunk meshes on the CPU,
// so there is no cap on how many and no per-frame cost; a chunk is rebuilt only when an edit touching
// it changes. Only the drag preview (one edit) and island rise animations are evaluated in the shader.
import * as THREE from 'three';
import {
  gridLand,
  islandHeading,
  islandPeak,
  islandPlateau,
  islandReach,
  islandsAt,
  ISLAND_COAST,
  ISLAND_ELONG,
  ISLAND_NOISE,
  ISLAND_RELIEF,
  ISLAND_SHELF,
  ISLAND_SHIFT,
  ISLAND_WARP,
  ISLAND_WARP_FINE,
  terraceAt,
  type Island,
  type Land,
} from '@atlas/core/placement';
import type { Palette } from './palettes';
import { MAX_GROWTH, SEA_GLSL, seaLevel, type Growth } from './sea';

export const EX = 1.12; // vertical exaggeration on land
/** World Y of land that stands `rel` meters above the local sea. */
export const toY = (rel: number) => (rel > 0 ? rel * EX : 0);
/** Island rise animations the shader takes at once (more just appear). */
const MAX_RISE = 8;
/** "No island here" in the per-vertex island attribute. */
const NO_ISL = -1e4;

/** A flat pad (a terrace): terrain within r blends to height h by r + blend. */
export interface Flat {
  x: number;
  z: number;
  r: number;
  blend: number;
  h: number;
  /** The least blend it was made with (steep ground widens it). */
  b0?: number;
}

/** A drag preview: the terrace or island the dragged thing would get where it is now. */
export type LandPreview = { mode: 'terrace'; x: number; z: number; r: number; blend: number; h: number } | { mode: 'island'; x: number; z: number; r: number; h: number; p?: number };

/** An island rising out of the sea: everything within r is lowered by `drop` m (eases to 0). */
export interface Rise {
  x: number;
  z: number;
  r: number;
  drop: number;
}

export interface TerrainIndex {
  origin: { lat: number; lon: number };
  mPerDegLat: number;
  mPerDegLon: number;
  root: number;
  cells: number;
  border: number;
  baseLevels: number;
  maxLevel: number;
  hOffset: number;
  hScale: number;
  /** Highest point (world m). The sea sits just above it far from any area. */
  peak: number;
  nodes: Record<string, [number, number]>;
  trees: { file: string; count: number };
  land: { file: string; x0: number; z0: number; cell: number; nx: number; nz: number };
}

const RENDER_CELLS = 64; // every drawn chunk is a 64x64 grid

interface NodeData {
  key: string;
  L: number;
  i: number;
  j: number;
  size: number;
  x0: number;
  z0: number;
  min: number;
  max: number;
  heights: Float32Array | null;
  state: 'idle' | 'loading' | 'ready' | 'error';
  lastUsed: number;
  /** Heights with the edits applied (cached until an edit touching this node changes). */
  ed?: Edited;
  /** Top (world Y) of the islands standing on this node, for culling; islVer = the island list it was made for. */
  islTop?: number;
  islVer?: number;
}

interface Edited {
  /** The raw heights these were made from. */
  src: Float32Array;
  /** Heights with terraces. */
  h: Float32Array;
  /** Island height above the sea per grid point (NO_ISL where none), or null. */
  isl: Float32Array | null;
  /** Heights for normals and curvature (what shows: islands lifted onto the sea), or null = h. */
  eff: Float32Array | null;
}

const editKey = (a: { x: number; z: number; r: number; h: number; blend?: number; p?: number }) => `${a.x.toFixed(2)}|${a.z.toFixed(2)}|${a.r.toFixed(2)}|${(a.blend ?? 0).toFixed(2)}|${a.h.toFixed(2)}|${(a.p ?? 0).toFixed(2)}`;

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const ds = new DecompressionStream('gzip');
  return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
}

// the drag preview (one terrace or island) and island rise animations; islandP mirrors core's islandShape
// + the plateau leveling of islandsAt (one island). uPrev = (x, z, r, plateau radius), uPrevAx = its long axis.
const f = (v: number) => v.toFixed(4);
const EDIT_GLSL = /* glsl */ `
uniform vec4 uPrev;
uniform vec2 uPrevAx;
uniform float uPrevH;
uniform int uPrevMode;
uniform vec4 uRise[${MAX_RISE}];
uniform int uNRise;
float islandRidged(vec2 p) {
  float n = 1. - abs(2. * seaNoise(p) - 1.);
  return n * n;
}
float islandP(vec2 xz, vec4 s, float h) {
  float r = s.z, p = s.w, q = ${f(ISLAND_NOISE)} / r;
  float d0 = length(xz - s.xy);
  if (d0 >= r * ${f(1 + (ISLAND_WARP + ISLAND_WARP_FINE) * 0.5 + ISLAND_SHIFT)}) return ${NO_ISL.toFixed(1)};
  vec2 ax = uPrevAx, e = xz - (s.xy + ax * r * ${f(ISLAND_SHIFT)});
  float b = e.y * ax.x - e.x * ax.y, along = e.x * ax.x + e.y * ax.y;
  float el = length(vec2(along, b / ${f(ISLAND_ELONG)}));
  if (d0 > p * 1.6 && el - ${f((ISLAND_WARP + ISLAND_WARP_FINE) * 0.5)} * r >= r) return ${NO_ISL.toFixed(1)};
  float de = el + (seaWarp(xz * q * 1.6) * ${f(ISLAND_WARP)} + seaWarp(xz * q * 3.3 + vec2(4.1, -2.7)) * ${f(ISLAND_WARP_FINE)}) * r;
  float d = d0 + (de - d0) * smoothstep(0., 1., (d0 - p * .6) / max(p, 1.));
  if (d >= r) return ${NO_ISL.toFixed(1)};
  float C = r * ${f(ISLAND_COAST)}, v;
  if (d >= C) {
    float t = (d - C) / (r - C);
    v = -${f(ISLAND_SHELF)} * (1. - (1. - t) * (1. - t));
  } else {
    float u = (C - d) / C, H = clamp(r * ${f(ISLAND_RELIEF.k)}, ${f(ISLAND_RELIEF.min)}, ${f(ISLAND_RELIEF.max)});
    float cliff = smoothstep(0., 1., (seaNoise(xz * q / 420. + vec2(17.1, 3.7)) - .5) / .2);
    v = (h + cliff * .08 * H * (1. - smoothstep(0., 1., (u - .08) / .22))) * smoothstep(0., 1., u / (.16 - .13 * cliff));
    float sp = b / (C * ${f(ISLAND_ELONG)} * .6);
    float range = smoothstep(0., 1., (d0 - p * 1.15) / (r * .1 + 20.)) * smoothstep(0., 1., (along + r * .25) / (r * .3)) * exp(-sp * sp) * smoothstep(0., 1., u / .5);
    float roll = smoothstep(0., 1., (d0 - p) / (p + r * .15)) * smoothstep(0., 1., u / .3);
    if (range > 0. || roll > 0.) {
      float er = length(e) + 1., rr = er / (r * .3);
      vec2 cs = e / er;
      float radial = islandRidged(cs * 2.6 + rr * 1.1 + vec2(5.3, 1.9)) * .62 + islandRidged(cs * 6.1 + rr * 2.4 + vec2(2.2, 8.4)) * .38;
      float iso = islandRidged(xz * q / 170. + vec2(3.1, 4.7));
      float ridge = mix(iso, radial, smoothstep(0., 1., (er - r * .05) / (r * .35))) * .8 + islandRidged(xz * q / 60. + vec2(7.7, .6)) * .2;
      v += H * (range * (.25 + .75 * ridge) + roll * .14 * ridge);
    }
  }
  // its plateau is level
  return mix(v, h, 1. - smoothstep(0., 1., (d0 - p) / (p * .35 + 40.)));
}
`;

const VERT = /* glsl */ `
${SEA_GLSL}
${EDIT_GLSL}
attribute float skirt;
attribute float ao;
attribute float isl;
uniform float uEX;
uniform float uYOff;
varying vec3 vW;
varying vec3 vN;
varying float vDepth;
varying float vH;
varying float vIsl;
varying float vAO;
void main() {
  vAO = ao;
  vec4 w = modelMatrix * vec4(position, 1.);
  // terraces and islands are baked in (position.y, isl); only the drag preview and rises are added here
  float h = w.y, il = isl;
  for (int i = 0; i < ${MAX_RISE}; i++) {
    if (i >= uNRise) break;
    if (length(w.xz - uRise[i].xy) < uRise[i].z) il -= uRise[i].w;
  }
  vec3 nrm = normal;
  float sea = seaLevel(w.xz);
  if (uPrevMode == 1) h = mix(h, uPrevH, 1. - smoothstep(uPrev.z, uPrev.z + uPrev.w, length(w.xz - uPrev.xy)));
  else if (uPrevMode == 2) {
    float pv = islandP(w.xz, uPrev, uPrevH);
    if (pv > il && pv > h - sea) {
      // the previewed island shows here: shade its own slopes (the baked normals are the sea floor's)
      float e = max(4., uPrev.z * .006);
      float px = islandP(w.xz + vec2(e, 0.), uPrev, uPrevH), pz = islandP(w.xz + vec2(0., e), uPrev, uPrevH);
      if (min(px, pz) > -1e3) nrm = normalize(vec3(-(px - pv) * uEX / e, 1., -(pz - pv) * uEX / e));
    }
    il = max(il, pv);
  }
  float rel = max(h - sea, il);
  // ground height as it shows (an island standing on the sea counts as land that high: upland woods)
  vH = max(h, il + sea);
  vIsl = il;
  w.y = (rel > 0. ? rel * uEX : 0.) - skirt + uYOff;
  vW = w.xyz;
  vN = nrm;
  vec4 mv = viewMatrix * w;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
precision highp float;
${SEA_GLSL}
uniform vec3 uLand, uVeg, uVegDeep, uRock, uBeach, uShore, uDeep, uHorizon;
uniform vec3 uLight;
uniform float uShade;
uniform float uFogNear, uFogFar, uFogMax;
uniform vec4 uHover;
uniform vec3 uHoverTint;
uniform vec4 uPad[4];
uniform vec4 uPadR[4];
uniform vec3 uPadC[4];
uniform int uNPad;
uniform float uLift;
uniform vec4 uDecal;
uniform vec3 uDecalS;
uniform vec3 uDecalC;
uniform sampler2D uDecalTex;
varying vec3 vW;
varying vec3 vN;
varying float vDepth;
varying float vH;
varying float vIsl;
varying float vAO;
void main() {
  float rel = max(vH - seaLevel(vW.xz), vIsl);
  // a painted letter laid on the hillside (the P): lives in the ground shading, so it is never buried or floating
  vec2 dd = vW.xz - uDecal.xy;
  vec2 duv = vec2(dd.x * uDecal.z - dd.y * uDecal.w, dd.x * uDecal.w + dd.y * uDecal.z) / uDecalS.xy + .5;
  float inDecal = step(0., duv.x) * step(duv.x, 1.) * step(0., duv.y) * step(duv.y, 1.);
  float paint = texture2D(uDecalTex, clamp(duv, 0., 1.)).r * inDecal * uDecalS.z * smoothstep(.2, .8, rel);
  vec3 n = normalize(vN);
  float slope = 1. - n.y;
  float north = clamp(-n.z / max(length(n.xz), 1e-3), 0., 1.);
  // land cover from shape: woods on north-facing slopes and in the uplands, grass on the flats
  float veg = smoothstep(.03, .22, slope) * (.3 + .7 * north);
  veg = max(veg, smoothstep(120., 380., vH) * .5);
  vec3 col = mix(uLand, uVeg, veg);
  // broad meadow patches so the lowlands aren't one flat tint
  col *= 1. + (seaNoise(vW.xz / 900. + 40.) - .5) * .07;
  col = mix(col, uVegDeep, smoothstep(.12, .4, slope) * north * .75);
  col = mix(col, uRock, smoothstep(.55, .85, slope) * .6);
  // creeks and valleys go a little deeper green, ridges catch light (baked curvature); softer far away
  float ao = vAO * (1. - .6 * smoothstep(2500., 12000., vDepth));
  col = mix(col, uVegDeep, clamp(ao, 0., 1.) * .55);
  // beaches: a thin band of sand at the waterline where the shore is gentle
  col = mix(col, uBeach, (1. - smoothstep(.35, 1.1, rel)) * (1. - smoothstep(.1, .25, slope)) * .95);
  // flat ground pads under place scenes (rounded rectangles with soft edges)
  for (int i = 0; i < 4; i++) {
    if (i >= uNPad) break;
    vec2 d = vW.xz - uPad[i].xy;
    vec2 l = vec2(d.x * uPadR[i].x - d.y * uPadR[i].y, d.x * uPadR[i].y + d.y * uPadR[i].x);
    vec2 q = abs(l) - uPad[i].zw + uPadR[i].z;
    float sdist = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - uPadR[i].z;
    col = mix(col, uPadC[i], 1. - smoothstep(-uPadR[i].w, uPadR[i].w * .35, sdist));
  }
  // soft hillshade
  float dif = dot(n, uLight);
  float sh = mix(1., .5 + .66 * dif, uShade);
  sh *= 1. - slope * .12;
  sh *= 1. - clamp(ao, 0., 1.) * .16 + clamp(-ao, 0., 1.) * .06;
  col *= sh;
  col = mix(col, uDecalC * mix(1., sh, .35), paint);
  // dark palettes lift the land a little, like moonlight
  col = mix(col, col * 1.3 + vec3(.012, .018, .028), uLift);
  // water: an antialiased waterline on the contour, shallows from the real sea floor
  float aa = max(fwidth(rel), .04);
  float wet = 1. - smoothstep(-aa, aa, rel);
  float depth = max(0., -rel);
  // shallows: paler in daylight, a lighter blue (not white) in the dark palettes
  vec3 shallow = uLift > 0. ? uShore * 1.25 + vec3(.0, .02, .03) : mix(uShore, vec3(1.), .28);
  vec3 wc = mix(shallow, uShore, smoothstep(0., 5., depth));
  wc = mix(wc, uDeep, smoothstep(4., 45., depth));
  col = mix(col, wc, wet);
  // hover
  float hv = uHover.w * (1. - smoothstep(uHover.z * .55, uHover.z, length(vW.xz - uHover.xy)));
  col = mix(col, col * .92 + uHoverTint * .12, hv * (1. - wet));
  // aerial haze
  float fd = smoothstep(uFogNear, uFogFar, vDepth) * uFogMax;
  col = mix(col, uHorizon, fd);
  gl_FragColor = vec4(col, 1.);
  #include <colorspace_fragment>
}`;

export class Terrain {
  readonly group = new THREE.Group();
  readonly material: THREE.ShaderMaterial;
  readonly outer: THREE.Mesh;
  index!: TerrainIndex;
  private base = '';
  private nodes = new Map<string, NodeData>();
  private meshes = new Map<string, { mesh: THREE.Mesh; used: number; n: NodeData; q: number; stale?: boolean }>();
  private inflight = 0;
  private indexBuf!: THREE.BufferAttribute;
  private frustum = new THREE.Frustum();
  private box = new THREE.Box3();
  private m4 = new THREE.Matrix4();
  /** LOD factor: split when distance < size * k. */
  lodK = 3.4;
  drawn = 0;
  maxConcurrent = 6;
  buildBudgetMs = 5;
  onNodeLoaded: (() => void) | null = null;
  /** Placement grid (baked land.bin): the same heights the layout used. */
  land: Land = { height: () => -100 };
  private growth: Growth[] = [];
  private flats: Flat[] = [];
  private islands: Island[] = [];
  private islVer = 0;
  private rises: Rise[] = [];
  private preview: LandPreview | null = null;
  /** World rects (x0, z0, x1, z1) whose edits changed since the last frame: their chunks get rebuilt. */
  private dirty: [number, number, number, number][] = [];
  /** Per-frame time (ms) for rebuilding chunks an edit changed. */
  editBudgetMs = 8;
  private top = 700;

  constructor() {
    const u = {
      uGrow: { value: Array.from({ length: MAX_GROWTH }, () => new THREE.Vector4()) },
      uNGrow: { value: 0 },
      uTop: { value: 700 },
      uPrev: { value: new THREE.Vector4() },
      uPrevAx: { value: new THREE.Vector2(1, 0) },
      uPrevH: { value: 0 },
      uPrevMode: { value: 0 },
      uRise: { value: Array.from({ length: MAX_RISE }, () => new THREE.Vector4()) },
      uNRise: { value: 0 },
      uYOff: { value: 0 },
      uEX: { value: EX },
      uLand: { value: new THREE.Color() },
      uVeg: { value: new THREE.Color() },
      uVegDeep: { value: new THREE.Color() },
      uRock: { value: new THREE.Color() },
      uBeach: { value: new THREE.Color() },
      uShore: { value: new THREE.Color() },
      uDeep: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uLight: { value: new THREE.Vector3(-0.5, 0.75, -0.45).normalize() },
      uShade: { value: 0.55 },
      uFogNear: { value: 4000 },
      uFogFar: { value: 30000 },
      uFogMax: { value: 0.85 },
      uHover: { value: new THREE.Vector4(0, 0, 1, 0) },
      uHoverTint: { value: new THREE.Color('#ffffff') },
      uPad: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
      uPadR: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
      uPadC: { value: Array.from({ length: 4 }, () => new THREE.Color()) },
      uNPad: { value: 0 },
      uLift: { value: 0 },
      uDecal: { value: new THREE.Vector4(0, 0, 1, 0) },
      uDecalS: { value: new THREE.Vector3(1, 1, 0) },
      uDecalC: { value: new THREE.Color('#ffffff') },
      uDecalTex: { value: null as THREE.Texture | null },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG });
    this.material.side = THREE.DoubleSide;
    // the open ocean beyond the quadtree: same shader (shared uniforms), deep floor, just below the sea
    const outerMat = this.material.clone();
    outerMat.uniforms = { ...u, uYOff: { value: -1.5 } };
    const og = new THREE.PlaneGeometry(240000, 240000).rotateX(-Math.PI / 2);
    og.translate(0, -600, 0);
    og.setAttribute('skirt', new THREE.BufferAttribute(new Float32Array(og.attributes.position!.count), 1));
    og.setAttribute('ao', new THREE.BufferAttribute(new Float32Array(og.attributes.position!.count), 1));
    og.setAttribute('isl', new THREE.BufferAttribute(new Float32Array(og.attributes.position!.count).fill(NO_ISL), 1));
    this.outer = new THREE.Mesh(og, outerMat);
    this.outer.frustumCulled = false;
    this.outer.renderOrder = 10; // after the terrain, so early depth test skips covered pixels
    this.group.add(this.outer);
  }

  async load(base: string, renderer: THREE.WebGLRenderer) {
    this.base = base;
    this.index = (await (await fetch(`${base}/index.json`)).json()) as TerrainIndex;
    void renderer;
    this.top = this.index.peak + 15;
    this.material.uniforms.uTop!.value = this.top;
    const L = this.index.land;
    const lres = await fetch(`${base}/${L.file}`);
    const raw = new Int16Array(await gunzip(await lres.arrayBuffer()));
    this.land = gridLand({ ...L, heights: Float32Array.from(raw, (v) => v / 10) });
    this.buildIndex();
    // Always keep the top two levels: coarse heights for everything else.
    const first: Promise<void>[] = [];
    for (let L = 0; L <= 2; L++)
      for (let j = 0; j < 2 ** L; j++) for (let i = 0; i < 2 ** L; i++) first.push(this.fetchNode(this.node(L, i, j)!));
    await Promise.all(first);
  }

  setPalette(p: Palette) {
    const u = this.material.uniforms;
    (u.uLand!.value as THREE.Color).set(p.land);
    (u.uVeg!.value as THREE.Color).set(p.veg);
    (u.uVegDeep!.value as THREE.Color).set(p.vegDeep);
    (u.uRock!.value as THREE.Color).set(p.rock);
    (u.uBeach!.value as THREE.Color).set(p.beach);
    (u.uShore!.value as THREE.Color).set(p.shore);
    (u.uDeep!.value as THREE.Color).set(p.deep);
    (u.uHorizon!.value as THREE.Color).set(p.horizon);
    u.uShade!.value = p.shade;
    const [, , el, az] = p.sun;
    // Hillshade light: classic north-west light, nudged toward the palette's sun.
    const e = THREE.MathUtils.degToRad(Math.max(35, el + 10));
    const a = THREE.MathUtils.degToRad((az - 135) * 0.4 + -135);
    (u.uLight!.value as THREE.Vector3).set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).normalize();
  }

  setLift(v: number) {
    this.material.uniforms.uLift!.value = v;
  }

  /** Growth centers (areas) that lower the sea. Call again whenever progress changes. */
  setGrowth(list: Growth[]) {
    this.growth = list.slice(0, MAX_GROWTH);
    const u = this.material.uniforms;
    const arr = u.uGrow!.value as THREE.Vector4[];
    this.growth.forEach((g, i) => arr[i]!.set(g.x, g.z, g.r, g.p));
    u.uNGrow!.value = this.growth.length;
  }

  get growthList(): readonly Growth[] {
    return this.growth;
  }

  get seaTop() {
    return this.top;
  }

  /** Terraces under every model (any number): chunks they touch are rebuilt when one changes. */
  setFlats(list: Flat[]) {
    this.markChanged(this.flats, list, (f) => f.r + f.blend);
    this.flats = list.slice();
  }

  /** Raised islands (any number), baked like the terraces. */
  setIslands(list: Island[]) {
    this.markChanged(this.islands, list, islandReach);
    this.islands = list.slice();
    this.islVer++;
  }

  get islandList(): readonly Island[] {
    return this.islands;
  }

  /** Islands rising right now (the shader lowers them by `drop`). */
  setRises(list: Rise[]) {
    this.rises = list.slice(0, MAX_RISE);
    const u = this.material.uniforms, arr = u.uRise!.value as THREE.Vector4[];
    this.rises.forEach((r, i) => arr[i]!.set(r.x, r.z, r.r, r.drop));
    u.uNRise!.value = this.rises.length;
  }

  /** The drag preview: the terrace or island the dragged thing would get (null: none). */
  setPreview(p: LandPreview | null) {
    this.preview = p;
    const u = this.material.uniforms;
    u.uPrevMode!.value = p ? (p.mode === 'terrace' ? 1 : 2) : 0;
    if (!p) return;
    (u.uPrev!.value as THREE.Vector4).set(p.x, p.z, p.r, p.mode === 'terrace' ? p.blend : islandPlateau(p));
    if (p.mode === 'island') {
      const th = islandHeading(p.x, p.z);
      (u.uPrevAx!.value as THREE.Vector2).set(Math.cos(th), Math.sin(th));
    }
    u.uPrevH!.value = p.h;
  }

  /** Highest a raised island stands over a node (world Y; its hills can rise far above the sea floor's baked max). */
  private islandTop(n: NodeData): number {
    if (n.islVer === this.islVer) return n.islTop!;
    let top = -Infinity;
    for (const s of this.islands) {
      const R = islandReach(s);
      if (s.x + R > n.x0 && s.x - R < n.x0 + n.size && s.z + R > n.z0 && s.z - R < n.z0 + n.size) top = Math.max(top, islandPeak(s) * EX + 10);
    }
    n.islVer = this.islVer;
    return (n.islTop = top);
  }

  /** Marks the ground under edits that were added, removed or changed. */
  private markChanged<T extends { x: number; z: number; r: number; h: number; blend?: number; p?: number }>(old: readonly T[], next: readonly T[], reach: (e: T) => number) {
    const a = new Set(old.map(editKey)), b = new Set(next.map(editKey));
    for (const e of old) if (!b.has(editKey(e))) this.dirty.push([e.x - reach(e), e.z - reach(e), e.x + reach(e), e.z + reach(e)]);
    for (const e of next) if (!a.has(editKey(e))) this.dirty.push([e.x - reach(e), e.z - reach(e), e.x + reach(e), e.z + reach(e)]);
  }

  /** Heights of a node with the terraces and islands that touch it (cached per node). */
  private edited(n: NodeData): Edited {
    const src = n.heights!;
    if (n.ed && n.ed.src === src) return n.ed;
    const G = this.index.cells + 3, step = n.size / this.index.cells;
    const x0 = n.x0 - step, z0 = n.z0 - step, x1 = n.x0 + n.size + 2 * step, z1 = n.z0 + n.size + 2 * step;
    const near = (x: number, z: number, r: number) => x + r > x0 && x - r < x1 && z + r > z0 && z - r < z1;
    const fl = this.flats.filter((f) => near(f.x, f.z, f.r + f.blend));
    const il = this.islands.filter((s) => near(s.x, s.z, islandReach(s)));
    if (!fl.length && !il.length) return (n.ed = { src, h: src, isl: null, eff: null });
    const h = fl.length ? new Float32Array(G * G) : src;
    const isl = il.length ? new Float32Array(G * G) : null;
    const eff = isl ? new Float32Array(G * G) : null;
    for (let r = 0; r < G; r++)
      for (let c = 0; c < G; c++) {
        const i = r * G + c, x = n.x0 + (c - 1) * step, z = n.z0 + (r - 1) * step;
        if (fl.length) h[i] = terraceAt(src[i]!, fl, x, z);
        if (isl && eff) {
          const v = islandsAt(il, x, z);
          isl[i] = v > NO_ISL ? v : NO_ISL;
          // what shows is the island standing on the sea: shade it like ground at that height (and keep
          // the deep floor around it from bending the coast's normals)
          const sea = seaLevel(x, z, this.growth, this.top);
          eff[i] = Math.max(h[i]!, v + sea, sea - ISLAND_SHELF - 5);
        }
      }
    return (n.ed = { src, h, isl, eff });
  }

  /** Mean placement-grid height over a disc (for pad heights; independent of what has streamed in). */
  padHeight(x: number, z: number, r: number) {
    let s = this.land.height(x, z), n = 1;
    for (const rr of [0.4, 0.8])
      for (let a = 0; a < 16; a++) {
        s += this.land.height(x + Math.cos((a / 16) * Math.PI * 2) * r * rr, z + Math.sin((a / 16) * Math.PI * 2) * r * rr);
        n++;
      }
    return s / n;
  }

  /**
   * A level terrace for a footprint of radius r at (x, z): at the footprint's mean height (never under the
   * real sea), blending back into the ground over at least b0 m, wider on steep ground so a pad cut into a
   * mountainside eases in instead of standing as a step.
   */
  terrace(x: number, z: number, r: number, b0: number): Flat {
    let lo = Infinity, hi = -Infinity;
    for (let a = 0; a < 12; a++) {
      const h = this.land.height(x + Math.cos((a / 12) * Math.PI * 2) * r * 1.3, z + Math.sin((a / 12) * Math.PI * 2) * r * 1.3);
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    const slope = (hi - lo) / Math.max(1, 2.6 * r);
    return { x, z, r, b0, blend: Math.max(b0, Math.min(r * 3, r * slope * 1.8)), h: Math.max(4, this.padHeight(x, z, r)) };
  }

  /** Ground pads: center, size, heading (rotY), color. */
  setPads(pads: { x: number; z: number; w: number; d: number; radius?: number; rot: number; color: THREE.Color }[]) {
    const u = this.material.uniforms;
    pads.slice(0, 4).forEach((p, i) => {
      (u.uPad!.value as THREE.Vector4[])[i]!.set(p.x, p.z, p.w / 2, p.d / 2);
      (u.uPadR!.value as THREE.Vector4[])[i]!.set(Math.cos(p.rot), Math.sin(p.rot), p.radius ?? Math.min(p.w, p.d) * 0.28, 14);
      (u.uPadC!.value as THREE.Color[])[i]!.copy(p.color);
    });
    u.uNPad!.value = Math.min(4, pads.length);
  }

  /**
   * A mask texture laid on the ground: centered at x/z, w x d meters, turned by rot (same sense as
   * an object's rotation.y; the texture's top row is local -Z). alpha 0 hides it.
   */
  setDecal(tex: THREE.Texture | null, x: number, z: number, w: number, d: number, rot: number, alpha: number, color?: THREE.Color) {
    const u = this.material.uniforms;
    u.uDecalTex!.value = tex;
    (u.uDecal!.value as THREE.Vector4).set(x, z, Math.cos(rot), Math.sin(rot));
    (u.uDecalS!.value as THREE.Vector3).set(w, d, tex ? alpha : 0);
    if (color) (u.uDecalC!.value as THREE.Color).copy(color);
  }

  setHover(x: number, z: number, r: number, amt: number, tint: string) {
    (this.material.uniforms.uHover!.value as THREE.Vector4).set(x, z, r, amt);
    (this.material.uniforms.uHoverTint!.value as THREE.Color).set(tint);
  }

  setHaze(near: number, far: number, max: number) {
    const u = this.material.uniforms;
    u.uFogNear!.value = near;
    u.uFogFar!.value = far;
    u.uFogMax!.value = max;
  }

  private exists(L: number, i: number, j: number) {
    if (L <= this.index.baseLevels) return i >= 0 && j >= 0 && i < 2 ** L && j < 2 ** L;
    return `${L}-${i}-${j}` in this.index.nodes;
  }

  private node(L: number, i: number, j: number): NodeData | null {
    if (!this.exists(L, i, j)) return null;
    const key = `${L}-${i}-${j}`;
    let n = this.nodes.get(key);
    if (!n) {
      const size = this.index.root / 2 ** L;
      const mm = this.index.nodes[key] ?? [0, 100];
      n = {
        key, L, i, j, size,
        x0: -this.index.root / 2 + i * size,
        z0: -this.index.root / 2 + j * size,
        min: -40,
        // + room for a raised island or a terrace standing a little above the baked peak here
        max: Math.max(0, mm[1]) * EX + 40,
        heights: null,
        state: 'idle',
        lastUsed: 0,
      };
      this.nodes.set(key, n);
    }
    return n;
  }

  private async fetchNode(n: NodeData) {
    if (n.state !== 'idle') return;
    n.state = 'loading';
    this.inflight++;
    try {
      const res = await fetch(`${this.base}/t/${n.key}.bin`);
      if (!res.ok) throw new Error(String(res.status));
      const raw = new Int16Array(await gunzip(await res.arrayBuffer()));
      const G = this.index.cells + 3, out = new Float32Array(G * G), sc = this.index.hScale, off = this.index.hOffset;
      for (let r = 0; r < G; r++) {
        let p = 0;
        for (let c = 0; c < G; c++) {
          p = (p + raw[r * G + c]!) & 0xffff;
          out[r * G + c] = p * sc + off;
        }
      }
      n.heights = out;
      n.state = 'ready';
      this.onNodeLoaded?.();
    } catch {
      n.state = 'error';
    } finally {
      this.inflight--;
    }
  }

  private buildIndex() {
    const N = RENDER_CELLS, V = N + 1, idx: number[] = [];
    for (let r = 0; r < N; r++)
      for (let c = 0; c < N; c++) {
        const a = r * V + c, b = a + 1, d = a + V, e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    // skirts: 4 edges, each V vertices starting at V*V
    const S = V * V;
    const edges: number[][] = [
      Array.from({ length: V }, (_, c) => c), // north row
      Array.from({ length: V }, (_, r) => r * V + N), // east col
      Array.from({ length: V }, (_, c) => N * V + (N - c)), // south row (reversed)
      Array.from({ length: V }, (_, r) => (N - r) * V), // west col (reversed)
    ];
    edges.forEach((edge, ei) => {
      for (let k = 0; k < N; k++) {
        const a = edge[k]!, b = edge[k + 1]!, sa = S + ei * V + k, sb = sa + 1;
        idx.push(a, b, sa, b, sb, sa);
      }
    });
    this.indexBuf = new THREE.BufferAttribute(new Uint16Array(idx), 1);
    this.skirtEdges = edges;
  }
  private skirtEdges: number[][] = [];

  /** Builds a 64-cell mesh for a node: the whole node at stride 2, or one quadrant at stride 1. */
  private buildMesh(n: NodeData, quad: number): THREE.Mesh {
    const m = new THREE.Mesh(this.buildGeometry(n, quad), this.material);
    m.matrixAutoUpdate = false;
    return m;
  }

  private buildGeometry(n: NodeData, quad: number): THREE.BufferGeometry {
    const N = RENDER_CELLS, V = N + 1, G = this.index.cells + 3;
    // terraces baked into the heights; islands as their own attribute (lifted above the sea in the shader)
    const ed = this.edited(n), h = ed.h, nh = ed.eff ?? h, isg = ed.isl;
    const stride = quad === 4 ? 2 : 1;
    const oc = quad === 4 ? 0 : (quad % 2) * 64, or = quad === 4 ? 0 : Math.floor(quad / 2) * 64;
    const step = n.size / this.index.cells;
    const pos = new Float32Array((V * V + 4 * V) * 3), nor = new Float32Array((V * V + 4 * V) * 3), sk = new Float32Array(V * V + 4 * V), ao = new Float32Array(V * V + 4 * V);
    const isl = new Float32Array(V * V + 4 * V).fill(NO_ISL);
    // curvature over ~60 m: + in valleys and creeks, - on ridges
    const kc = Math.max(1, Math.min(G - 2, Math.round(60 / step)));
    const hc = (r: number, c: number) => nh[Math.min(G - 1, Math.max(0, r)) * G + Math.min(G - 1, Math.max(0, c))]!;
    let ymax = 0;
    for (let r = 0; r < V; r++)
      for (let c = 0; c < V; c++) {
        const sr = or + r * stride + 1, sc = oc + c * stride + 1; // +1 border
        const x = n.x0 + (oc + c * stride) * step, z = n.z0 + (or + r * stride) * step;
        // raw height: the vertex shader lifts it above the local sea level
        const hv = h[sr * G + sc]!;
        const k = (r * V + c) * 3;
        pos[k] = x; pos[k + 1] = hv; pos[k + 2] = z;
        if (isg) isl[r * V + c] = isg[sr * G + sc]!;
        ymax = Math.max(ymax, hv * EX, isl[r * V + c]! * EX);
        // normals over the same spacing as the drawn grid, so detail the mesh can't show doesn't alias
        const c0 = Math.max(0, sc - stride), c1 = Math.min(G - 1, sc + stride), r0 = Math.max(0, sr - stride), r1 = Math.min(G - 1, sr + stride);
        const dx = ((nh[sr * G + c1]! - nh[sr * G + c0]!) * EX) / ((c1 - c0) * step);
        const dz = ((nh[r1 * G + sc]! - nh[r0 * G + sc]!) * EX) / ((r1 - r0) * step);
        const l = Math.hypot(dx, 1, dz);
        nor[k] = -dx / l; nor[k + 1] = 1 / l; nor[k + 2] = -dz / l;
        const lap = (hc(sr, sc - kc) + hc(sr, sc + kc) + hc(sr - kc, sc) + hc(sr + kc, sc)) / 4 - nh[sr * G + sc]!;
        ao[r * V + c] = Math.max(-1, Math.min(1, lap / 5));
      }
    const depth = Math.max(4, step * stride * 3);
    this.skirtEdges.forEach((edge, ei) => {
      edge.forEach((vi, k) => {
        const s = (V * V + ei * V + k) * 3;
        pos[s] = pos[vi * 3]!; pos[s + 1] = pos[vi * 3 + 1]!; pos[s + 2] = pos[vi * 3 + 2]!;
        nor[s] = nor[vi * 3]!; nor[s + 1] = nor[vi * 3 + 1]!; nor[s + 2] = nor[vi * 3 + 2]!;
        sk[V * V + ei * V + k] = depth;
        ao[V * V + ei * V + k] = ao[vi]!;
        isl[V * V + ei * V + k] = isl[vi]!;
      });
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('skirt', new THREE.BufferAttribute(sk, 1));
    g.setAttribute('ao', new THREE.BufferAttribute(ao, 1));
    g.setAttribute('isl', new THREE.BufferAttribute(isl, 1));
    g.setIndex(this.indexBuf);
    const span = (n.size / (quad === 4 ? 1 : 2));
    const cx = n.x0 + oc * step + span / 2, cz = n.z0 + or * step + span / 2;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(cx - span / 2, -depth - 2, cz - span / 2), new THREE.Vector3(cx + span / 2, ymax + 10, cz + span / 2));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    return g;
  }

  /** Chunks under edits that changed: drop their cached heights and mark their meshes for a rebuild. */
  private applyDirty() {
    if (!this.dirty.length) return;
    const rects = this.dirty;
    this.dirty = [];
    const hit = (n: NodeData) => rects.some(([x0, z0, x1, z1]) => n.x0 < x1 && n.x0 + n.size > x0 && n.z0 < z1 && n.z0 + n.size > z0);
    for (const n of this.nodes.values()) if (n.ed && hit(n)) n.ed = undefined;
    for (const e of this.meshes.values()) if (hit(e.n)) e.stale = true;
  }

  /** Rebuilds stale meshes in view (closest first) within the edit budget; the old one shows until then. */
  private rebuildStale(cam: THREE.Vector3, now: number) {
    const stale = [...this.meshes.entries()].filter(([, e]) => e.stale);
    if (!stale.length) return;
    stale.sort((a, b) => Number(b[1].used === now) - Number(a[1].used === now) || this.distTo(a[1].n, cam) - this.distTo(b[1].n, cam));
    const t0 = performance.now();
    for (const [k, e] of stale) {
      if (performance.now() - t0 > this.editBudgetMs && e.used !== now) break;
      if (performance.now() - t0 > this.editBudgetMs * 3) break;
      if (!e.n.heights) {
        // its heights were dropped: rebuilt from fresh data when it is wanted again
        this.group.remove(e.mesh);
        e.mesh.geometry.dispose();
        this.meshes.delete(k);
        continue;
      }
      const old = e.mesh.geometry;
      e.mesh.geometry = this.buildGeometry(e.n, e.q);
      old.dispose();
      e.stale = false;
    }
  }

  /** Per-frame level-of-detail selection. */
  update(camera: THREE.PerspectiveCamera, now: number) {
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    const cam = camera.position;
    const want: NodeData[] = [];
    const build: NodeData[] = [];
    let drawn = 0;
    this.applyDirty();
    // Mesh building is the main-thread cost: spend at most a few ms per frame on it.
    const t0 = performance.now(), budget = this.buildBudgetMs;
    const canBuild = () => performance.now() - t0 < budget;
    const has = (n: NodeData, q: number) => this.meshes.has(`${n.key}|${q}`);
    const get = (n: NodeData, q: number) => {
      const key = `${n.key}|${q}`;
      let e = this.meshes.get(key);
      if (!e) {
        e = { mesh: this.buildMesh(n, q), used: now, n, q };
        this.meshes.set(key, e);
        this.group.add(e.mesh);
      }
      return e;
    };
    const emit = (n: NodeData, quad: number) => {
      const e = get(n, quad);
      e.used = now;
      e.mesh.visible = true;
      drawn++;
    };
    const visit = (n: NodeData) => {
      n.lastUsed = now;
      this.box.min.set(n.x0, n.min, n.z0);
      this.box.max.set(n.x0 + n.size, Math.max(n.max, this.islandTop(n)), n.z0 + n.size);
      if (n.L > 0 && !this.frustum.intersectsBox(this.box)) return;
      const d = this.box.distanceToPoint(cam);
      if (d >= n.size * this.lodK) return emit(n, 4);
      // children usable when their data and whole-node mesh are ready; else this node's quadrant
      const kids: (NodeData | null)[] = [];
      let quadsNeeded = 0;
      for (let q = 0; q < 4; q++) {
        const c = this.node(n.L + 1, n.i * 2 + (q % 2), n.j * 2 + Math.floor(q / 2));
        const ok = !!c && c.state === 'ready' && has(c, 4);
        if (c && c.state === 'idle') want.push(c);
        if (c && c.state === 'ready' && !has(c, 4)) build.push(c);
        kids.push(ok ? c : null);
        if (!ok && !has(n, q)) quadsNeeded++;
      }
      if (quadsNeeded > 0 && !canBuild()) return emit(n, 4);
      for (let q = 0; q < 4; q++) {
        const c = kids[q];
        if (c) visit(c);
        else emit(n, q);
      }
    };
    for (const m of this.meshes.values()) m.mesh.visible = false;
    const root = this.node(0, 0, 0);
    if (root?.state === 'ready') visit(root);
    this.drawn = drawn;
    this.rebuildStale(cam, now);
    // prebuild whole-node meshes for children that just arrived (closest first)
    build.sort((a, b) => this.distTo(a, cam) - this.distTo(b, cam));
    for (const n of build) {
      if (!canBuild()) break;
      get(n, 4).used = now;
    }
    // load the closest wanted nodes first
    want.sort((a, b) => this.distTo(a, cam) - this.distTo(b, cam));
    for (const n of want) {
      if (this.inflight >= this.maxConcurrent) break;
      void this.fetchNode(n);
    }
    // drop meshes not drawn for a while
    if (this.meshes.size > 180)
      for (const [k, e] of this.meshes)
        if (now - e.used > 5000) {
          this.group.remove(e.mesh);
          e.mesh.geometry.dispose();
          this.meshes.delete(k);
        }
    // drop height data of long-unused deep nodes
    if (this.nodes.size > 260)
      for (const n of this.nodes.values())
        if (n.L > 2 && n.state === 'ready' && now - n.lastUsed > 30000) {
          n.heights = null;
          n.state = 'idle';
        }
  }

  private distTo(n: NodeData, p: THREE.Vector3) {
    return Math.hypot(n.x0 + n.size / 2 - p.x, n.z0 + n.size / 2 - p.z);
  }

  /** Raw ground height in world meters (not exaggerated, ignoring the sea) from the finest loaded chunk. */
  rawHeightAt(x: number, z: number): number {
    const half = this.index.root / 2;
    if (Math.abs(x) >= half || Math.abs(z) >= half) return -600;
    let best: NodeData | null = null;
    for (let L = 0; L <= this.index.maxLevel; L++) {
      const s = this.index.root / 2 ** L;
      const i = Math.floor((x + half) / s), j = Math.floor((z + half) / s);
      const n = this.nodes.get(`${L}-${i}-${j}`);
      if (n?.state === 'ready') best = n;
      else if (L > 2) break;
    }
    if (!best || !best.heights) return 0;
    const C = this.index.cells, G = C + 3, step = best.size / C;
    const fx = (x - best.x0) / step + 1, fz = (z - best.z0) / step + 1;
    const ix = Math.min(G - 2, Math.max(0, Math.floor(fx))), iz = Math.min(G - 2, Math.max(0, Math.floor(fz)));
    const u = fx - ix, v = fz - iz, h = best.heights;
    return (h[iz * G + ix]! * (1 - u) + h[iz * G + ix + 1]! * u) * (1 - v) + (h[(iz + 1) * G + ix]! * (1 - u) + h[(iz + 1) * G + ix + 1]! * u) * v;
  }

  /** Raw height with the terraces (and a terrace preview) applied, as the chunks show it. */
  heightAt(x: number, z: number): number {
    const h = terraceAt(this.rawHeightAt(x, z), this.flats, x, z);
    const p = this.preview;
    return p?.mode === 'terrace' ? terraceAt(h, [p], x, z) : h;
  }

  /** Island height above the sea at a point (with rises and an island preview), -Infinity if none. */
  islandAt(x: number, z: number): number {
    let v = islandsAt(this.islands, x, z);
    for (const r of this.rises) if (Math.hypot(x - r.x, z - r.z) < r.r) v -= r.drop;
    const p = this.preview;
    if (p?.mode === 'island') v = Math.max(v, islandsAt([p], x, z));
    return v;
  }

  /** Height above the local sea (m, negative = under water). */
  relAt(x: number, z: number): number {
    return Math.max(this.heightAt(x, z) - seaLevel(x, z, this.growth, this.top), this.islandAt(x, z));
  }

  /** World Y of the ground (exaggerated), never below the sea surface. */
  groundY(x: number, z: number) {
    return toY(this.relAt(x, z));
  }

  /** Preloads chunks around a point down to a level (used before flying in). */
  prefetch(x: number, z: number, radius: number, level: number) {
    const half = this.index.root / 2;
    for (let L = 3; L <= level; L++) {
      const s = this.index.root / 2 ** L;
      for (let j = Math.floor((z - radius + half) / s); j <= Math.floor((z + radius + half) / s); j++)
        for (let i = Math.floor((x - radius + half) / s); i <= Math.floor((x + radius + half) / s); i++) {
          const n = this.node(L, i, j);
          if (n && n.state === 'idle') void this.fetchNode(n);
        }
    }
  }

  get pending() {
    return this.inflight;
  }
}
