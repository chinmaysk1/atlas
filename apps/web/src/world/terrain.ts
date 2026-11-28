// Quadtree terrain: loads baked height chunks on demand, picks a level of detail per frame and
// shades everything with one material (palette colors, soft hillshade, water, haze).
//
// The island grows: chunks hold the whole source island's heights, and the vertex shader lifts only
// what is above the local sea level (sea.ts), so land rises out of the water as areas are added.
// Flat pads under landmarks are applied in the shader too, since places are laid out at runtime.
import * as THREE from 'three';
import { gridLand, type Land } from '@atlas/core/placement';
import type { Palette } from './palettes';
import { MAX_GROWTH, SEA_GLSL, seaLevel, type Growth } from './sea';

export const EX = 1.12; // vertical exaggeration on land
/** World Y of land that stands `rel` meters above the local sea. */
export const toY = (rel: number) => (rel > 0 ? rel * EX : 0);
export const MAX_FLATS = 32;

/** A flat pad: terrain within r blends to height h by r + blend. */
export interface Flat {
  x: number;
  z: number;
  r: number;
  blend: number;
  h: number;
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
}

async function gunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const ds = new DecompressionStream('gzip');
  return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
}

const FLAT_GLSL = /* glsl */ `
uniform vec4 uFlat[${MAX_FLATS}];
uniform float uFlatH[${MAX_FLATS}];
uniform int uNFlat;
float flatten(vec2 xz, float h) {
  for (int i = 0; i < ${MAX_FLATS}; i++) {
    if (i >= uNFlat) break;
    vec4 f = uFlat[i];
    float w = 1. - smoothstep(f.z, f.z + f.w, length(xz - f.xy));
    h = mix(h, uFlatH[i], w);
  }
  return h;
}
`;

const VERT = /* glsl */ `
${SEA_GLSL}
${FLAT_GLSL}
attribute float skirt;
attribute float ao;
uniform float uEX;
uniform float uYOff;
varying vec3 vW;
varying vec3 vN;
varying float vDepth;
varying float vH;
varying float vAO;
void main() {
  vAO = ao;
  vec4 w = modelMatrix * vec4(position, 1.);
  float h = flatten(w.xz, w.y);
  float rel = h - seaLevel(w.xz);
  vH = h;
  w.y = (rel > 0. ? rel * uEX : 0.) - skirt + uYOff;
  vW = w.xyz;
  vN = normal;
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
varying float vAO;
void main() {
  float rel = vH - seaLevel(vW.xz);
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
  private meshes = new Map<string, { mesh: THREE.Mesh; used: number }>();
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
  private top = 700;

  constructor() {
    const u = {
      uGrow: { value: Array.from({ length: MAX_GROWTH }, () => new THREE.Vector4()) },
      uNGrow: { value: 0 },
      uTop: { value: 700 },
      uFlat: { value: Array.from({ length: MAX_FLATS }, () => new THREE.Vector4()) },
      uFlatH: { value: new Array<number>(MAX_FLATS).fill(0) },
      uNFlat: { value: 0 },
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

  /** Flat pads under landmarks and scenes. */
  setFlats(list: Flat[]) {
    this.flats = list.slice(0, MAX_FLATS);
    const u = this.material.uniforms;
    const arr = u.uFlat!.value as THREE.Vector4[], hs = u.uFlatH!.value as number[];
    this.flats.forEach((f, i) => {
      arr[i]!.set(f.x, f.z, f.r, f.blend);
      hs[i] = f.h;
    });
    u.uNFlat!.value = this.flats.length;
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
        max: Math.max(0, mm[1]) * EX + 10,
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
    const N = RENDER_CELLS, V = N + 1, G = this.index.cells + 3, h = n.heights!;
    const stride = quad === 4 ? 2 : 1;
    const oc = quad === 4 ? 0 : (quad % 2) * 64, or = quad === 4 ? 0 : Math.floor(quad / 2) * 64;
    const step = n.size / this.index.cells;
    const pos = new Float32Array((V * V + 4 * V) * 3), nor = new Float32Array((V * V + 4 * V) * 3), sk = new Float32Array(V * V + 4 * V), ao = new Float32Array(V * V + 4 * V);
    // curvature over ~60 m: + in valleys and creeks, - on ridges
    const kc = Math.max(1, Math.min(G - 2, Math.round(60 / step)));
    const hc = (r: number, c: number) => h[Math.min(G - 1, Math.max(0, r)) * G + Math.min(G - 1, Math.max(0, c))]!;
    let ymax = 0;
    for (let r = 0; r < V; r++)
      for (let c = 0; c < V; c++) {
        const sr = or + r * stride + 1, sc = oc + c * stride + 1; // +1 border
        const x = n.x0 + (oc + c * stride) * step, z = n.z0 + (or + r * stride) * step;
        // raw height: the vertex shader lifts it above the local sea level
        const hv = h[sr * G + sc]!;
        const k = (r * V + c) * 3;
        pos[k] = x; pos[k + 1] = hv; pos[k + 2] = z;
        ymax = Math.max(ymax, hv * EX);
        // normals over the same spacing as the drawn grid, so detail the mesh can't show doesn't alias
        const c0 = Math.max(0, sc - stride), c1 = Math.min(G - 1, sc + stride), r0 = Math.max(0, sr - stride), r1 = Math.min(G - 1, sr + stride);
        const dx = ((h[sr * G + c1]! - h[sr * G + c0]!) * EX) / ((c1 - c0) * step);
        const dz = ((h[r1 * G + sc]! - h[r0 * G + sc]!) * EX) / ((r1 - r0) * step);
        const l = Math.hypot(dx, 1, dz);
        nor[k] = -dx / l; nor[k + 1] = 1 / l; nor[k + 2] = -dz / l;
        const lap = (hc(sr, sc - kc) + hc(sr, sc + kc) + hc(sr - kc, sc) + hc(sr + kc, sc)) / 4 - hv;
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
      });
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('skirt', new THREE.BufferAttribute(sk, 1));
    g.setAttribute('ao', new THREE.BufferAttribute(ao, 1));
    g.setIndex(this.indexBuf);
    const span = (n.size / (quad === 4 ? 1 : 2));
    const cx = n.x0 + oc * step + span / 2, cz = n.z0 + or * step + span / 2;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(cx - span / 2, -depth - 2, cz - span / 2), new THREE.Vector3(cx + span / 2, ymax + 10, cz + span / 2));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    const m = new THREE.Mesh(g, this.material);
    m.matrixAutoUpdate = false;
    return m;
  }

  /** Per-frame level-of-detail selection. */
  update(camera: THREE.PerspectiveCamera, now: number) {
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    const cam = camera.position;
    const want: NodeData[] = [];
    const build: NodeData[] = [];
    let drawn = 0;
    // Mesh building is the main-thread cost: spend at most a few ms per frame on it.
    const t0 = performance.now(), budget = this.buildBudgetMs;
    const canBuild = () => performance.now() - t0 < budget;
    const has = (n: NodeData, q: number) => this.meshes.has(`${n.key}|${q}`);
    const get = (n: NodeData, q: number) => {
      const key = `${n.key}|${q}`;
      let e = this.meshes.get(key);
      if (!e) {
        e = { mesh: this.buildMesh(n, q), used: now };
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
      this.box.max.set(n.x0 + n.size, n.max, n.z0 + n.size);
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

  /** Raw height with the flat pads applied (as the shader does). */
  heightAt(x: number, z: number): number {
    let h = this.rawHeightAt(x, z);
    for (const f of this.flats) {
      const d = Math.hypot(x - f.x, z - f.z);
      const t = Math.min(1, Math.max(0, (d - f.r) / Math.max(1e-3, f.blend)));
      h += (f.h - h) * (1 - t * t * (3 - 2 * t));
    }
    return h;
  }

  /** Height above the local sea (m, negative = under water). */
  relAt(x: number, z: number): number {
    return this.heightAt(x, z) - seaLevel(x, z, this.growth, this.top);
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
