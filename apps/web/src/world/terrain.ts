// Quadtree terrain: loads baked height chunks on demand, picks a level of detail per frame and
// shades everything with one material (palette colors, soft hillshade, water, fog of war, haze).
import * as THREE from 'three';
import { FOG_GLSL, fogUniforms } from './fog';
import type { Palette } from './palettes';

export const EX = 1.3; // vertical exaggeration on land
export const toY = (h: number) => (h > 0 ? h * EX : h);

export interface TerrainIndex {
  bbox: { south: number; north: number; west: number; east: number };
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
  nodes: Record<string, [number, number]>;
  water: { file: string; size: number };
  trees: { file: string; count: number };
  sites: { id: string; lat: number; lon: number; x: number; z: number; padH: number | null; padR: number | null }[];
  geo: { text: string; lat: number; lon: number; x: number; z: number; water?: boolean }[];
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

const VERT = /* glsl */ `
varying vec3 vW;
varying vec3 vN;
varying float vDepth;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz;
  vN = normal;
  vec4 mv = viewMatrix * w;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
precision highp float;
${FOG_GLSL}
uniform sampler2D uWater;
uniform float uRoot;
uniform float uEX;
uniform vec3 uLand, uVeg, uVegDeep, uRock, uBeach, uShore, uDeep, uHorizon;
uniform vec3 uLight;
uniform float uShade;
uniform float uFogNear, uFogFar, uFogMax;
uniform vec4 uHover;
uniform vec3 uHoverTint;
uniform float uOuter;
uniform vec4 uPad[4];
uniform vec4 uPadR[4];
uniform vec3 uPadC[4];
uniform int uNPad;
uniform float uLift;
varying vec3 vW;
varying vec3 vN;
varying float vDepth;
void main() {
  vec2 uv = (vW.xz + uRoot * .5) / uRoot;
  vec3 wt = texture2D(uWater, uv).rgb;
  float sd = (wt.r * 255. - 128.) * 4.;        // signed distance to shore (m), + = water
  float wd = wt.g * 2550.;                      // distance into water
  float ld = wt.b * 2550.;                      // distance inland
  vec3 n = normalize(vN);
  float h = vW.y > 0. ? vW.y / uEX : vW.y;
  float slope = 1. - n.y;
  float north = clamp(-n.z / max(length(n.xz), 1e-3), 0., 1.);
  // land cover from shape: chaparral and oaks on north-facing slopes, grass elsewhere
  float veg = smoothstep(.03, .22, slope) * (.3 + .7 * north);
  veg = max(veg, smoothstep(250., 700., h) * .45);
  vec3 col = mix(uLand, uVeg, veg);
  col = mix(col, uVegDeep, smoothstep(.12, .4, slope) * north * .75);
  col = mix(col, uRock, smoothstep(.55, .85, slope) * .6);
  col = mix(col, uBeach, (1. - smoothstep(25., 70., ld)) * (1. - smoothstep(4., 14., h)) * .95);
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
  float sh = mix(1., .58 + .56 * dif, uShade);
  sh *= 1. - slope * .1;
  col *= sh;
  // water with antialiased shoreline from the distance field
  float aa = max(fwidth(sd), 1.5);
  float wet = smoothstep(-aa, aa, sd);
  vec3 wc = mix(uShore, uDeep, smoothstep(0., 900., wd));
  col = mix(col, wc, wet);
  // fog of war (water keeps its blue); dark palettes also lift revealed land like moonlight
  float rv = fwReveal(vW.xz);
  col = mix(col, col * 1.3 + vec3(.012, .018, .028), rv * uLift * (1. - wet));
  float fw = max(1. - rv, uOuter) * uFogAmt * (1. - wet * .92);
  col = fwMute(col, vW.xz, fw);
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

  constructor() {
    const u = {
      ...fogUniforms,
      uWater: { value: null as THREE.Texture | null },
      uRoot: { value: 32768 },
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
      uOuter: { value: 0 },
      uPad: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
      uPadR: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
      uPadC: { value: Array.from({ length: 4 }, () => new THREE.Color()) },
      uNPad: { value: 0 },
      uLift: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: u, vertexShader: VERT, fragmentShader: FRAG });
    this.material.side = THREE.DoubleSide;
    const outerMat = this.material.clone();
    outerMat.uniforms = { ...u, uOuter: { value: 0.9 } };
    // Shared uniforms object (same references) except uOuter.
    for (const k of Object.keys(u)) if (k !== 'uOuter') outerMat.uniforms[k] = u[k as keyof typeof u];
    this.outer = new THREE.Mesh(new THREE.PlaneGeometry(240000, 240000).rotateX(-Math.PI / 2), outerMat);
    this.outer.position.y = -2.2;
    this.outer.frustumCulled = false;
    this.outer.renderOrder = 10; // after the terrain, so early depth test skips covered pixels
    this.group.add(this.outer);
  }

  async load(base: string, renderer: THREE.WebGLRenderer) {
    this.base = base;
    this.index = (await (await fetch(`${base}/index.json`)).json()) as TerrainIndex;
    const tex = await new THREE.TextureLoader().loadAsync(`${base}/${this.index.water.file}`);
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.needsUpdate = true;
    this.material.uniforms.uWater!.value = tex;
    this.material.uniforms.uRoot!.value = this.index.root;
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
        min: toY(mm[0]) - 30,
        max: toY(mm[1]) + 5,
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
    const pos = new Float32Array((V * V + 4 * V) * 3), nor = new Float32Array((V * V + 4 * V) * 3);
    const half = this.index.root / 2, fade = 2200;
    const edgeFade = (x: number, z: number) => {
      const e = Math.min(half - Math.abs(x), half - Math.abs(z));
      const t = Math.min(1, Math.max(0, e / fade));
      return t * t * (3 - 2 * t);
    };
    let ymin = Infinity, ymax = -Infinity;
    for (let r = 0; r < V; r++)
      for (let c = 0; c < V; c++) {
        const sr = or + r * stride + 1, sc = oc + c * stride + 1; // +1 border
        const x = n.x0 + (oc + c * stride) * step, z = n.z0 + (or + r * stride) * step;
        const ef = edgeFade(x, z);
        const hv = h[sr * G + sc]!;
        const y = toY(hv) * ef + (1 - ef) * -1.5;
        const k = (r * V + c) * 3;
        pos[k] = x; pos[k + 1] = y; pos[k + 2] = z;
        ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
        // normals over the same spacing as the drawn grid, so detail the mesh can't show doesn't alias
        const c0 = Math.max(0, sc - stride), c1 = Math.min(G - 1, sc + stride), r0 = Math.max(0, sr - stride), r1 = Math.min(G - 1, sr + stride);
        const dx = ((toY(h[sr * G + c1]!) - toY(h[sr * G + c0]!)) / ((c1 - c0) * step)) * ef;
        const dz = ((toY(h[r1 * G + sc]!) - toY(h[r0 * G + sc]!)) / ((r1 - r0) * step)) * ef;
        const l = Math.hypot(dx, 1, dz);
        nor[k] = -dx / l; nor[k + 1] = 1 / l; nor[k + 2] = -dz / l;
      }
    const depth = Math.max(4, step * stride * 3);
    this.skirtEdges.forEach((edge, ei) => {
      edge.forEach((vi, k) => {
        const s = (V * V + ei * V + k) * 3;
        pos[s] = pos[vi * 3]!; pos[s + 1] = pos[vi * 3 + 1]! - depth; pos[s + 2] = pos[vi * 3 + 2]!;
        nor[s] = nor[vi * 3]!; nor[s + 1] = nor[vi * 3 + 1]!; nor[s + 2] = nor[vi * 3 + 2]!;
      });
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(this.indexBuf);
    const span = (n.size / (quad === 4 ? 1 : 2));
    const cx = n.x0 + oc * step + span / 2, cz = n.z0 + or * step + span / 2;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(cx - span / 2, ymin - depth, cz - span / 2), new THREE.Vector3(cx + span / 2, ymax, cz + span / 2));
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

  /** Ground height in meters (not exaggerated) from the finest loaded chunk. */
  heightAt(x: number, z: number): number {
    const half = this.index.root / 2;
    if (Math.abs(x) >= half || Math.abs(z) >= half) return -2;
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

  /** World Y of the ground (exaggerated), never below sea level. */
  groundY(x: number, z: number) {
    return Math.max(0, toY(this.heightAt(x, z)));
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
