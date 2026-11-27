// Atlas asset viewer: one asset or place scene on a neutral ground with soft
// daylight, contact shadows, palette switcher and map-like camera presets.
// URL: ?asset=<name> | ?scene=<id>, &view=district|close|flyin, &pal=day|golden|dusk|night, &shot=1
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { applyPalette, materialFor, setPalette, type PaletteName } from '../kit/palette';
import { composeScene, type SceneRecipe } from '../kit/compose';

const q = new URLSearchParams(location.search);
const shot = q.has('shot');
let pal = (q.get('pal') ?? 'day') as PaletteName;
let view = q.get('view') ?? 'district';

type Manifest = Record<string, { glb: string; kind: string; footprint: [number, number]; height: number; tris: number; drawCalls: number }>;
const manifest: Manifest = await fetch('/assets/manifest.json').then((r) => r.json());
const SCENES = ['spotter'];
const sceneParam = q.get('scene');
const current: { scene: string } | { asset: string } = sceneParam ? { scene: sceneParam } : { asset: q.get('asset') ?? Object.keys(manifest)[0]! };

// Close-up framing per asset: target offset (fraction of footprint), distance factor, azimuth, elevation (deg)
const CLOSE: Record<string, { t: [number, number, number]; k: number; az: number; el: number }> = {
  'ring-campus': { t: [0.38, 0, 0.5], k: 0.32, az: 20, el: 28 },
  'calpoly-campus': { t: [0, 0, 0.1], k: 0.45, az: -20, el: 32 },
  'stadium-bowl': { t: [0, 0, 0], k: 0.62, az: 35, el: 30 },
  'market-hall': { t: [0, 0, 0.15], k: 0.55, az: 25, el: 24 },
  'p-letter': { t: [0, 0, 0], k: 0.9, az: 0, el: 55 },
};

const PAL_ENV: Record<PaletteName, { bg: string; ground: string; sky: string; gnd: string; hemi: number; sun: string; sunI: number; sunDir: [number, number, number]; env: number; exp: number }> = {
  day: { bg: '#e8ecef', ground: '#e6e7e2', sky: '#f2f6fb', gnd: '#d9d4c8', hemi: 1.0, sun: '#fffaf2', sunI: 2.6, sunDir: [-0.65, 1, -0.25], env: 0.5, exp: 0.82 },
  golden: { bg: '#f1e4d6', ground: '#eadfcf', sky: '#fbeedd', gnd: '#d9c6b0', hemi: 1.0, sun: '#ffcf9a', sunI: 2.8, sunDir: [-0.9, 0.5, -0.1], env: 0.45, exp: 0.85 },
  dusk: { bg: '#bdb8d2', ground: '#c3bfd2', sky: '#d6d1ea', gnd: '#9f97b5', hemi: 0.9, sun: '#d9c2ff', sunI: 1.1, sunDir: [0.8, 0.45, -0.2], env: 0.35, exp: 1.0 },
  night: { bg: '#141a24', ground: '#1d232e', sky: '#6a7fa8', gnd: '#1a1f2a', hemi: 1.9, sun: '#a9bcff', sunI: 0.8, sunDir: [0.5, 1, 0.3], env: 0.3, exp: 1.25 },
};

// ---------- renderer / scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: shot });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 1, 20000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;

const hemi = new THREE.HemisphereLight();
scene.add(hemi);
const sun = new THREE.DirectionalLight();
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.radius = 5;
sun.shadow.blurSamples = 16;
sun.shadow.bias = -0.0004;
scene.add(sun, sun.target);

const groundMat = new THREE.MeshStandardMaterial({ roughness: 1 });
const ground = new THREE.Mesh(new THREE.PlaneGeometry(40000, 40000), groundMat);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.06;
ground.receiveShadow = true;
scene.add(ground);

// soft contact blob under the model
function blobTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 256, 256);
  const grd = g.createRadialGradient(128, 128, 30, 128, 128, 128);
  grd.addColorStop(0, '#fff');
  grd.addColorStop(0.6, '#777');
  grd.addColorStop(1, '#000');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}
const blob = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.12, alphaMap: blobTexture(), depthWrite: false }),
);
blob.rotation.x = -Math.PI / 2;
blob.position.y = 0.005;
scene.add(blob);

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const gltfCache = new Map<string, Promise<THREE.Object3D>>();
function loadAsset(name: string) {
  let p = gltfCache.get(name);
  if (!p) {
    const e = manifest[name];
    if (!e) throw new Error(`unknown asset ${name}`);
    p = loader.loadAsync('/' + e.glb + '?v=' + Date.now()).then((g) => g.scene);
    gltfCache.set(name, p);
  }
  return p;
}

let model: THREE.Object3D | null = null;
let recipe: SceneRecipe | null = null;
const bounds = new THREE.Box3();
const statsEl = document.getElementById('stats')!;
let statText = '';

async function load() {
  if (model) scene.remove(model);
  recipe = null;
  if ('scene' in current) {
    recipe = await fetch(`/scenes/${current.scene}.json?v=${Date.now()}`).then((r) => r.json());
    const { group, stats } = await composeScene(recipe!, loadAsset, (n) => materialFor(n));
    model = group;
    statText = `${recipe!.id}: ${stats.tris.toLocaleString()} tris · ${stats.drawCalls} draw calls (merged)`;
  } else {
    const src = await loadAsset(current.asset);
    model = src;
    const e = manifest[current.asset]!;
    statText = `${current.asset}: ${e.tris.toLocaleString()} tris · ${e.drawCalls} draw calls · ${e.footprint[0]}×${e.footprint[1]}×${e.height} m`;
  }
  applyPalette(model, pal);
  scene.add(model);
  bounds.setFromObject(model);
  const size = bounds.getSize(new THREE.Vector3());
  blob.scale.set(size.x * 1.25, size.z * 1.25, 1);
  blob.position.set((bounds.min.x + bounds.max.x) / 2, 0.005, (bounds.min.z + bounds.max.z) / 2);
  blob.visible = !recipe;
  applyEnv();
  setView(view);
}

function applyEnv() {
  const e = PAL_ENV[pal];
  document.documentElement.dataset.pal = pal;
  scene.background = new THREE.Color(e.bg);
  groundMat.color.set(e.ground);
  if ('asset' in current && (manifest[current.asset] as { drape?: boolean }).drape) groundMat.color.set(pal === 'night' ? '#2f4a3a' : '#a9cf8f');
  hemi.color.set(e.sky);
  hemi.groundColor.set(e.gnd);
  hemi.intensity = e.hemi;
  sun.color.set(e.sun);
  sun.intensity = e.sunI;
  scene.environmentIntensity = e.env;
  renderer.toneMappingExposure = e.exp;
  const size = bounds.getSize(new THREE.Vector3());
  const r = Math.max(size.x, size.z, size.y) * 0.75 + 10;
  const ctr = bounds.getCenter(new THREE.Vector3());
  const d = new THREE.Vector3(...e.sunDir).normalize();
  sun.position.copy(ctr).addScaledVector(d, r * 3);
  sun.target.position.copy(ctr);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -r;
  sc.right = sc.top = r;
  sc.near = r * 0.5;
  sc.far = r * 6;
  sc.updateProjectionMatrix();
  scene.fog = new THREE.Fog(e.bg, r * 6, r * 16);
  setPalette(pal);
}

function place(target: THREE.Vector3, dist: number, azDeg: number, elDeg: number) {
  const az = THREE.MathUtils.degToRad(azDeg),
    el = THREE.MathUtils.degToRad(elDeg);
  camera.position.set(
    target.x + Math.sin(az) * Math.cos(el) * dist,
    target.y + Math.sin(el) * dist,
    target.z + Math.cos(az) * Math.cos(el) * dist,
  );
  controls.target.copy(target);
  camera.lookAt(target);
  camera.near = Math.max(0.3, dist * 0.004);
  camera.far = dist * 40;
  camera.updateProjectionMatrix();
  controls.update();
}

function setView(v: string) {
  view = v;
  const size = bounds.getSize(new THREE.Vector3());
  const ctr = bounds.getCenter(new THREE.Vector3());
  ctr.y = size.y * 0.2;
  const rad = Math.max(size.x, size.z) * 0.55 + size.y * 0.3;
  const fit = rad / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
  if (v === 'flyin' && recipe) {
    camera.position.set(...recipe.camera.flyIn.pos);
    controls.target.set(...recipe.camera.flyIn.target);
    camera.lookAt(controls.target);
    camera.near = 0.5;
    camera.far = 8000;
    camera.updateProjectionMatrix();
    controls.update();
  } else if (v === 'close' && recipe) {
    const pin = recipe.pins.find((p) => p.slot === 'sim-rig') ?? recipe.pins[0]!;
    place(new THREE.Vector3(pin.pos[0] + 2, 1.5, pin.pos[2] + 3), 42, 18, 26);
  } else if (v === 'close') {
    const name = 'asset' in current ? current.asset : '';
    const c = CLOSE[name] ?? { t: [0, 0, 0.1], k: 0.45, az: 25, el: 30 };
    const t = new THREE.Vector3(ctr.x + c.t[0] * size.x * 0.5, size.y * 0.15, ctr.z + c.t[2] * size.z * 0.5);
    place(t, fit * c.k, c.az, c.el);
  } else {
    place(ctr, fit * 0.95, -22, 45);
  }
  buildUi();
}

// ---------- UI ----------
function btn(parent: HTMLElement, label: string, on: boolean, fn: () => void) {
  const b = document.createElement('button');
  b.textContent = label;
  if (on) b.className = 'on';
  b.onclick = fn;
  parent.appendChild(b);
}
function nav(params: Record<string, string>) {
  const u = new URLSearchParams({ ...('scene' in current ? { scene: current.scene } : { asset: current.asset }), view, pal, ...params });
  if ('scene' in params) u.delete('asset');
  if ('asset' in params) u.delete('scene');
  location.search = u.toString();
}
function buildUi() {
  const ui = document.getElementById('ui')!;
  if (shot) ui.classList.add('hidden');
  const a = document.getElementById('assets')!,
    v = document.getElementById('views')!,
    p = document.getElementById('pals')!;
  a.innerHTML = v.innerHTML = p.innerHTML = '';
  for (const n of Object.keys(manifest)) btn(a, n, 'asset' in current && current.asset === n, () => nav({ asset: n }));
  for (const s of SCENES) btn(a, `scene: ${s}`, 'scene' in current && current.scene === s, () => nav({ scene: s }));
  const views = recipe ? ['district', 'close', 'flyin'] : ['district', 'close'];
  for (const vv of views) btn(v, vv, view === vv, () => setView(vv));
  for (const pp of ['day', 'golden', 'dusk', 'night'] as PaletteName[])
    btn(p, pp, pal === pp, () => {
      pal = pp;
      applyEnv();
      buildUi();
    });
  statsEl.textContent = statText;
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

await load();
let frames = 0;
let last = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = (now - last) / 1000;
  last = now;
  if (!shot && recipe && view !== 'flyin') {
    // gentle orbit
    const off = camera.position.clone().sub(controls.target);
    off.applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(recipe.camera.orbit.degPerSec) * dt);
    camera.position.copy(controls.target).add(off);
  }
  controls.update();
  renderer.render(scene, camera);
  if (++frames === 6) {
    (window as unknown as { __ready: boolean }).__ready = true;
  }
});
(window as unknown as { __info: () => unknown }).__info = () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles });
