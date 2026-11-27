// Brain Map — stylized renderer (Option C), San Luis Obispo. three.js, WebGL.
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';

const EX = 1.3;           // vertical exaggeration
const SEG = 600;
const REVEAL_R = 1800;    // fog-of-war clearing radius around each area (m)

const $ = (s, r = document) => r.querySelector(s);
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const ICON = {
  search: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="7" cy="7" r="5.2"/><path d="M11 11l3.6 3.6"/></svg>',
  plus: '<svg viewBox="0 0 12 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 1v10M1 6h10"/></svg>',
  minus: '<svg viewBox="0 0 12 12" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M1 6h10"/></svg>',
  x: '<svg viewBox="0 0 10 10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 7 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 1l5 5-5 5"/></svg>',
  check: '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.2l2 2 4-4.4"/></svg>',
  compass: '<svg viewBox="0 0 20 20"><g id="needle"><path d="M10 2.5l3 7.5h-6z" fill="#ff3b30"/><path d="M10 17.5l3-7.5h-6z" fill="#aeaeb2"/></g></svg>',
  palette: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M10 2.6c-4.2 0-7.4 3.1-7.4 7.1 0 4 3.2 7.7 7 7.7 1.2 0 1.8-.7 1.8-1.5 0-.5-.2-.8-.4-1.1-.3-.3-.4-.6-.4-1 0-.8.6-1.4 1.4-1.4h1.7c2.4 0 4.1-1.8 4.1-4.1 0-3.2-3.3-5.7-7.8-5.7z"/><circle cx="6.4" cy="9.6" r="1.05" fill="currentColor" stroke="none"/><circle cx="8.6" cy="6.3" r="1.05" fill="currentColor" stroke="none"/><circle cx="12.4" cy="6.4" r="1.05" fill="currentColor" stroke="none"/></svg>',
};

// ---------- palettes ----------
const PRESETS = {
  day: {
    name: 'Day', sky: '#eef3f7', grass: '#dfe9cf', sage: '#c4d9b0', rock: '#e6e1d6', beach: '#efe6d2', edge: '#e3eadb', lawn: '#c6e0ad',
    shore: [205, 232, 248], deep: [159, 208, 240], land: [227, 234, 219],
    hemi: ['#ffffff', '#b9c4ad', 1.75], sun: ['#fffaf2', 2.1, 38, -135], cloud: '#f4f6f8', fogAmt: .8,
    white: '#f2f2f4', glow: 0, tree: '#b9d1a2', shadow: 1, sw: 'linear-gradient(135deg,#dfe9cf,#9fd0f0)',
  },
  golden: {
    name: 'Golden hour', sky: '#f4e6d4', grass: '#e7e3c6', sage: '#d0d4a6', rock: '#ecdcc4', beach: '#f3e0c0', edge: '#ebe3cf', lawn: '#cfdc9f',
    shore: [222, 231, 232], deep: [172, 204, 222], land: [235, 227, 207],
    hemi: ['#fff1dc', '#c2b394', 2.1], sun: ['#ffc58a', 2.2, 16, -105], cloud: '#f8eee1', fogAmt: .78,
    white: '#f6efe6', glow: 0, tree: '#bfcb92', shadow: 2.6, sw: 'linear-gradient(135deg,#f3d6a8,#e79a6a)',
  },
  dusk: {
    name: 'Dusk', sky: '#c9c7dd', grass: '#d0d6d2', sage: '#b8c3bf', rock: '#d6d1d9', beach: '#ded6d6', edge: '#cfd0db', lawn: '#b3c7b2',
    shore: [183, 197, 226], deep: [140, 163, 205], land: [196, 197, 214],
    hemi: ['#d6d4ff', '#8e8cae', 2.2], sun: ['#ffa3b4', 1.1, 10, -95], cloud: '#d4d2e6', fogAmt: .76,
    white: '#e6e4ee', glow: .35, tree: '#a9b9ad', shadow: 2, dark: false, lightLabels: true, sw: 'linear-gradient(135deg,#a8a6d6,#f0a6b0)',
  },
  night: {
    name: 'Night', sky: '#0d1317', grass: '#1d2529', sage: '#1a2326', rock: '#252c30', beach: '#262b2d', edge: '#182024', lawn: '#1d2d26',
    shore: [20, 44, 66], deep: [13, 32, 51], land: [24, 32, 36],
    hemi: ['#a9bddc', '#3a444e', 1.7], sun: ['#c9d6ff', 1.9, 32, -135], cloud: '#0a0f12', fogAmt: .72,
    white: '#59606a', glow: 1, tree: '#24322c', shadow: .6, dark: true, lightLabels: true, sw: 'linear-gradient(135deg,#1d2529,#0d2033)',
  },
};

// ---------- fog of war (shader injection shared by terrain, water, trees) ----------
const fogU = {
  uClr: { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uNClr: { value: 0 }, uCloud: { value: new THREE.Color('#f4f6f8') }, uFogAmt: { value: .8 }, uT: { value: 0 },
};
const FOG_GLSL = `
uniform vec4 uClr[8]; uniform int uNClr; uniform vec3 uCloud; uniform float uFogAmt; uniform float uT; varying vec3 vFW;
float fwh(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float fwn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(fwh(i),fwh(i+vec2(1,0)),f.x),mix(fwh(i+vec2(0,1)),fwh(i+1.),f.x),f.y);}
float fwb(vec2 p){return fwn(p)*.55+fwn(p*2.03+7.1)*.3+fwn(p*4.1+3.3)*.15;}
float fwReveal(vec2 xz){
  float n=(fwb(xz/560.)-.5)*640.+(fwb(xz/150.+11.)-.5)*150.; float r=0.;
  for(int i=0;i<8;i++){ if(i>=uNClr) break; vec4 c=uClr[i]; if(c.z<1.) continue;
    float d=length(xz-c.xy)+n*c.w; r=max(r,1.-smoothstep(c.z-420.,c.z+260.,d)); }
  return r;
}`;
const fogify = mat => {
  mat.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, fogU);
    sh.vertexShader = 'varying vec3 vFW;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      vec4 fwp = vec4(transformed,1.);
      #ifdef USE_INSTANCING
      fwp = instanceMatrix * fwp;
      #endif
      vFW = (modelMatrix * fwp).xyz;`);
    sh.fragmentShader = FOG_GLSL + '\n' + sh.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
      { float fw=(1.-fwReveal(vFW.xz))*uFogAmt;
        vec3 col=gl_FragColor.rgb; float l=dot(col,vec3(.3,.59,.11));
        vec3 w=mix(col,vec3(l),.3); w=mix(w,uCloud,.14); w=mix(w,vec3(1.),.06*step(.5,dot(uCloud,vec3(.33))));
        w+= (fwb(vFW.xz/1800.+vec2(uT*.004,0.))-.5)*.03*uCloud;
        gl_FragColor.rgb=mix(col,w,fw); }`);
  };
  return mat;
};

export async function start() {
  const [world, meta, buf] = await Promise.all([
    fetch('world.json').then(r => r.json()),
    fetch('data/slo-height.json').then(r => r.json()),
    fetch('data/slo-height.bin').then(r => r.arrayBuffer()),
  ]);
  // heights: uint16 decimeters with offset (see slo-height.json)
  const u16 = new Uint16Array(buf), raw = new Float32Array(u16.length);
  for (let i = 0; i < u16.length; i++) raw[i] = u16[i] * meta.scale + meta.offset;
  const GW = meta.width, GH = meta.height, WM = meta.widthMeters, HM = meta.heightMeters, bb = meta.bbox;
  const places = Object.fromEntries(world.places.map(p => [p.id, p]));
  const POS = { projects: [places.projects.lat, places.projects.lon], academics: [places.academics.lat, places.academics.lon], personal: [places.personal.lat, places.personal.lon], spotter: [places.spotter.lat, places.spotter.lon] };

  const toXZ = (lat, lon) => [(lon - bb.west) / (bb.east - bb.west) * WM - WM / 2, (bb.north - lat) / (bb.north - bb.south) * HM - HM / 2];
  const sampleArr = (arr, x, z) => {
    const fx = Math.min(GW - 1.001, Math.max(0, (x + WM / 2) / WM * (GW - 1)));
    const fz = Math.min(GH - 1.001, Math.max(0, (z + HM / 2) / HM * (GH - 1)));
    const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * GW + i;
    return (arr[k] * (1 - u) + arr[k + 1] * u) * (1 - v) + (arr[k + GW] * (1 - u) + arr[k + GW + 1] * u) * v;
  };

  // ---------- pads (flatten under landmarks) ----------
  const pads = [
    { id: 'projects', r: 145 }, { id: 'academics', r: 240 }, { id: 'personal', r: 85 }, { id: 'spotter', r: 140 },
  ].map(p => { const [x, z] = toXZ(...POS[p.id]); return { ...p, x, z, h: Math.max(4, sampleArr(raw, x, z)) }; });

  const fin = new Float32Array(GW * GH);
  for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
    const k = j * GW + i, x = i / (GW - 1) * WM - WM / 2, z = j / (GH - 1) * HM - HM / 2;
    let h = raw[k];
    if (h < 0.3) { fin[k] = -25; continue; }
    for (const p of pads) { const d = Math.hypot(x - p.x, z - p.z); if (d < p.r + 130) h += (p.h - h) * (1 - smooth(p.r, p.r + 130, d)); }
    const e = Math.min(i / GW, 1 - i / GW, j / GH, 1 - j / GH);
    fin[k] = Math.max(0.6, h * EX * smooth(0, .12, e));
  }
  const ground = (x, z) => sampleArr(fin, x, z);
  const rawH = (x, z) => sampleArr(raw, x, z);

  // ---------- renderer / scene ----------
  const canvas = document.createElement('canvas'); canvas.id = 'map'; document.body.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  const SKY = new THREE.Color('#eef3f7');
  const scene = new THREE.Scene(); scene.background = SKY; scene.fog = new THREE.Fog(SKY, 4000, 20000);
  const camera = new THREE.PerspectiveCamera(40, 1, 2, 200000);
  const hemi = new THREE.HemisphereLight(0xffffff, 0xb9c4ad, 1.75); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfffaf2, 2.1); scene.add(sun);
  const sunDir = new THREE.Vector3();

  // ---------- terrain (color factors stored once, recolored per palette) ----------
  const geo = new THREE.PlaneGeometry(WM, HM, SEG, SEG); geo.rotateX(-Math.PI / 2);
  const P = geo.attributes.position, NV = P.count, cols = new Float32Array(NV * 3);
  const F = { sea: new Uint8Array(NV), veg: new Float32Array(NV), rock: new Float32Array(NV), beach: new Float32Array(NV), pad: new Float32Array(NV), edge: new Float32Array(NV) };
  for (let n = 0; n < NV; n++) {
    const x = P.getX(n), z = P.getZ(n), h = ground(x, z); P.setY(n, h);
    const r = rawH(x, z);
    if (h < 0) { F.sea[n] = 1; continue; }
    const d = 45, sx = (rawH(x + d, z) - rawH(x - d, z)) / (2 * d), sz = (rawH(x, z + d) - rawH(x, z - d)) / (2 * d);
    const slope = Math.hypot(sx, sz);
    const L = 260, lap = (rawH(x + L, z) + rawH(x - L, z) + rawH(x, z + L) + rawH(x, z - L)) / 4 - r;
    F.veg[n] = Math.max(smooth(.1, .4, slope), smooth(90, 330, r) * .8, smooth(4, 30, lap)) * .9;
    F.rock[n] = Math.max(smooth(.55, .95, slope) * .7, smooth(5, 25, -lap) * smooth(250, 450, r) * .6);
    F.beach[n] = (1 - smooth(3, 10, r)) * .9;
    let pd = 0; for (const p of pads) { const dd = Math.hypot(x - p.x, z - p.z); pd = Math.max(pd, (1 - smooth(p.r * .8, p.r + 80, dd)) * .85); }
    F.pad[n] = pd;
    const u = (x + WM / 2) / WM, v = (z + HM / 2) / HM, e = Math.min(u, 1 - u, v, 1 - v);
    F.edge[n] = 1 - smooth(0, .08, e);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  const terrain = new THREE.Mesh(geo, fogify(new THREE.MeshLambertMaterial({ vertexColors: true })));
  scene.add(terrain);
  const recolorTerrain = pal => {
    const cG = new THREE.Color(pal.grass), cS = new THREE.Color(pal.sage), cR = new THREE.Color(pal.rock), cB = new THREE.Color(pal.beach), cE = new THREE.Color(pal.edge), cW = new THREE.Color(), t = new THREE.Color();
    cW.setRGB(pal.deep[0] / 255, pal.deep[1] / 255, pal.deep[2] / 255, THREE.SRGBColorSpace);
    for (let n = 0; n < NV; n++) {
      if (F.sea[n]) t.copy(cW);
      else { t.copy(cG).lerp(cS, F.veg[n]).lerp(cR, F.rock[n]).lerp(cB, F.beach[n]).lerp(cG, F.pad[n]).lerp(cE, F.edge[n]); }
      cols[n * 3] = t.r; cols[n * 3 + 1] = t.g; cols[n * 3 + 2] = t.b;
    }
    geo.attributes.color.needsUpdate = true;
  };

  // ---------- water ----------
  const DS = 2, wW = Math.ceil(GW / DS), wH = Math.ceil(GH / DS), dist = new Float32Array(wW * wH);
  for (let j = 0; j < wH; j++) for (let i = 0; i < wW; i++) dist[j * wW + i] = raw[Math.min(GH - 1, j * DS) * GW + Math.min(GW - 1, i * DS)] > 0.3 ? 0 : 1e9;
  const relax = (i, j, di, dj, c) => { const a = j * wW + i, b = (j + dj) * wW + (i + di); if (i + di < 0 || i + di >= wW || j + dj < 0 || j + dj >= wH) return; if (dist[b] + c < dist[a]) dist[a] = dist[b] + c; };
  for (let j = 0; j < wH; j++) for (let i = 0; i < wW; i++) { relax(i, j, -1, 0, 1); relax(i, j, 0, -1, 1); relax(i, j, -1, -1, 1.414); relax(i, j, 1, -1, 1.414); }
  for (let j = wH - 1; j >= 0; j--) for (let i = wW - 1; i >= 0; i--) { relax(i, j, 1, 0, 1); relax(i, j, 0, 1, 1); relax(i, j, 1, 1, 1.414); relax(i, j, -1, 1, 1.414); }
  const wc = document.createElement('canvas'); wc.width = wW; wc.height = wH;
  const wx = wc.getContext('2d'), wimg = wx.createImageData(wW, wH), mpp = DS * WM / GW;
  const wtex = new THREE.CanvasTexture(wc); wtex.colorSpace = THREE.SRGBColorSpace;
  const water = new THREE.Mesh(new THREE.PlaneGeometry(WM, HM).rotateX(-Math.PI / 2), fogify(new THREE.MeshBasicMaterial({ map: wtex })));
  water.renderOrder = 1; scene.add(water);
  const OUT = 160000, oc = document.createElement('canvas'); oc.width = oc.height = 512;
  const ox = oc.getContext('2d'), oimg = ox.createImageData(512, 512);
  const otex = new THREE.CanvasTexture(oc); otex.colorSpace = THREE.SRGBColorSpace;
  const outer = new THREE.Mesh(new THREE.PlaneGeometry(OUT, OUT).rotateX(-Math.PI / 2), fogify(new THREE.MeshBasicMaterial({ map: otex })));
  outer.position.y = -0.4; scene.add(outer);
  const [ax, az] = [-WM / 2 + .14 * WM, -HM / 2], [bx, bz] = [-WM / 2 + .005 * WM, HM / 2];
  const nx = bz - az, nz = -(bx - ax), nl = Math.hypot(nx, nz);
  const recolorWater = pal => {
    const { shore, deep, land } = pal;
    for (let k = 0; k < wW * wH; k++) {
      const t = smooth(0, 700, dist[k] * mpp);
      for (let c = 0; c < 3; c++) wimg.data[k * 4 + c] = shore[c] + (deep[c] - shore[c]) * t;
      wimg.data[k * 4 + 3] = 255;
    }
    wx.putImageData(wimg, 0, 0); wtex.needsUpdate = true;
    for (let j = 0; j < 512; j++) for (let i = 0; i < 512; i++) {
      const x = (i / 511 - .5) * OUT, z = (j / 511 - .5) * OUT, s = ((x - ax) * nx + (z - az) * nz) / nl;
      const t = smooth(-300, 300, s), k = (j * 512 + i) * 4;
      for (let c = 0; c < 3; c++) oimg.data[k + c] = deep[c] + (land[c] - deep[c]) * t;
      oimg.data[k + 3] = 255;
    }
    ox.putImageData(oimg, 0, 0); otex.needsUpdate = true;
  };

  // ---------- landmarks ----------
  const white = new THREE.MeshStandardMaterial({ color: '#f2f2f4', roughness: .8 });
  const whiteDS = new THREE.MeshStandardMaterial({ color: '#f2f2f4', roughness: .8, side: THREE.DoubleSide });
  const townMat = new THREE.MeshStandardMaterial({ color: '#e4e6ea', roughness: .9 });
  const glass = new THREE.MeshStandardMaterial({ color: '#bcd9f2', roughness: .25, metalness: .1, emissive: '#ffc874', emissiveIntensity: 0 });
  const asphalt = new THREE.MeshStandardMaterial({ color: '#4a4d55', roughness: .9 });
  const lawnMat = new THREE.MeshLambertMaterial({ color: '#c6e0ad', polygonOffset: true, polygonOffsetFactor: -2 });
  const shadowTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); const gr = g.createRadialGradient(64, 64, 8, 64, 64, 64); gr.addColorStop(0, 'rgba(40,52,40,.42)'); gr.addColorStop(.55, 'rgba(40,52,40,.2)'); gr.addColorStop(1, 'rgba(40,52,40,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c); })();
  const blobs = [];
  const blob = (w, d, x = 0, z = 0) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 })); m.userData.base = [x, z, Math.min(w, d)]; m.position.set(x, .25, z); m.renderOrder = 2; blobs.push(m); return m; };
  const box = (w, h, d, x, y, z, mat = white) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y + h / 2, z); return m; };
  // low building with window bands (glass bands glow at night)
  const bldg = (g, w, h, d, x, z, ry = 0) => {
    const b = new THREE.Group(); b.add(box(w, h, d, 0, 0, 0));
    for (let y = 3.2; y < h - 2.5; y += 4.2) b.add(box(w + .3, 1.5, d + .3, 0, y, 0, glass));
    b.position.set(x, 0, z); b.rotation.y = ry; g.add(b); return b;
  };
  const landmarks = {}, pickables = [], tintMats = {};
  const place = (id, g) => { const p = pads.find(q => q.id === id); g.position.set(p.x, p.h * EX, p.z); g.traverse(o => { if (o.isMesh) { o.userData.id = id; pickables.push(o); } }); scene.add(g); landmarks[id] = g; return g; };

  { // ring campus (Projects)
    const g = new THREE.Group();
    const s = new THREE.Shape(); s.absarc(0, 0, 110, 0, Math.PI * 2, false);
    const hole = new THREE.Path(); hole.absarc(0, 0, 70, 0, Math.PI * 2, true); s.holes.push(hole);
    g.add(new THREE.Mesh(new THREE.ExtrudeGeometry(s, { depth: 18, bevelEnabled: false, curveSegments: 128 }).rotateX(-Math.PI / 2), white));
    for (const r of [110.4, 69.6]) { const b = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 6, 128, 1, true), glass); b.position.y = 10; g.add(b); }
    const inner = new THREE.Mesh(new THREE.CircleGeometry(68, 64).rotateX(-Math.PI / 2), lawnMat); inner.position.y = .4; g.add(inner);
    g.add(blob(300, 300)); place('projects', g);
  }
  { // Cal Poly campus (Academics): lawn + low buildings + stadium bowl (the P is draped on the hill separately)
    const g = new THREE.Group(), pad = pads.find(q => q.id === 'academics');
    const rel = ll => { const [x, z] = toXZ(...ll); return [x - pad.x, z - pad.z]; };
    const [lx, lz] = rel(places.academics.parts.lawn), [sx, sz] = rel(places.academics.parts.stadium);
    const q = new THREE.Group(); q.position.set(lx, 0, lz); q.rotation.y = .62; g.add(q);
    const lawn = new THREE.Mesh(new THREE.PlaneGeometry(104, 50).rotateX(-Math.PI / 2), lawnMat); lawn.position.y = .3; q.add(lawn);
    bldg(q, 118, 14, 22, 0, -42);          // north range
    bldg(q, 70, 11, 20, -22, 42);          // south range
    bldg(q, 22, 11, 20, 46, 42);
    bldg(q, 24, 13, 52, -70, 0);           // west hall
    bldg(q, 46, 22, 40, 84, -4);           // library block (taller)
    bldg(q, 34, 10, 26, -20, -98); bldg(q, 54, 12, 22, 44, -96); bldg(q, 26, 9, 26, 112, -70);
    bldg(q, 30, 10, 34, -112, -54); bldg(q, 40, 12, 24, 100, 76);
    q.add(blob(330, 260));
    // stadium bowl
    const st = new THREE.Group(); st.position.set(sx, 0, sz); st.rotation.y = .62; g.add(st);
    const prof = [[50, 0], [50, 1.2], [69, 10], [72, 10], [72, 0]].map(([r, y]) => new THREE.Vector2(r, y));
    const bowl = new THREE.Mesh(new THREE.LatheGeometry(prof, 96), whiteDS); bowl.scale.set(1, 1, .7); st.add(bowl);
    const ftex = (() => { const c = document.createElement('canvas'); c.width = 256; c.height = 128; const x = c.getContext('2d'); for (let i = 0; i < 10; i++) { x.fillStyle = i % 2 ? '#a9d48b' : '#b6dc98'; x.fillRect(i * 25.6, 0, 25.6, 128); } x.strokeStyle = 'rgba(255,255,255,.9)'; x.lineWidth = 3; x.strokeRect(20, 14, 216, 100); x.beginPath(); x.moveTo(128, 14); x.lineTo(128, 114); x.stroke(); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
    const fieldMat = tintMats.field = new THREE.MeshLambertMaterial({ map: ftex, polygonOffset: true, polygonOffsetFactor: -2 });
    const field = new THREE.Mesh(new THREE.PlaneGeometry(78, 42).rotateX(-Math.PI / 2), fieldMat); field.position.y = .4; st.add(field);
    st.add(blob(190, 140));
    place('academics', g);
  }
  { // the white "P" on the hillside, draped on terrain
    const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(70, 30, 46, 200);
    x.lineWidth = 44; x.strokeStyle = '#fff'; x.beginPath(); x.moveTo(92, 52); x.lineTo(140, 52); x.arc(140, 98, 46, -Math.PI / 2, Math.PI / 2); x.lineTo(92, 144); x.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const S = 130, gg = new THREE.PlaneGeometry(S, S, 24, 24).rotateX(-Math.PI / 2), [px, pz] = toXZ(...places.academics.parts.p), rot = -0.62;
    const pp = gg.attributes.position;
    for (let i = 0; i < pp.count; i++) { const a = pp.getX(i), b = pp.getZ(i), X = px + a * Math.cos(rot) + b * Math.sin(rot), Z = pz - a * Math.sin(rot) + b * Math.cos(rot); pp.setXYZ(i, X, ground(X, Z) + 1.2, Z); }
    gg.computeVertexNormals();
    const pm = new THREE.Mesh(gg, tintMats.p = new THREE.MeshLambertMaterial({ map: t, transparent: true, alphaTest: .2, polygonOffset: true, polygonOffsetFactor: -4 }));
    pm.renderOrder = 3; pm.userData.id = 'academics'; pickables.push(pm); scene.add(pm); landmarks.P = pm;
  }
  { // market hall (Personal)
    const g = new THREE.Group();
    g.add(box(90, 12, 30, 0, 0, 0)); g.add(box(90.3, 1.6, 30.3, 0, 5.2, 0, glass));
    const tri = new THREE.Shape(); tri.moveTo(-16, 0); tri.lineTo(16, 0); tri.lineTo(0, 8); tri.closePath();
    const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(tri, { depth: 92, bevelEnabled: false }), white);
    roof.rotation.y = Math.PI / 2; roof.position.set(-46, 12, 0); g.add(roof);
    g.add(box(8, 30, 8, 49, 0, 0));
    const cap = new THREE.Mesh(new THREE.ConeGeometry(6.2, 7, 4), white); cap.rotation.y = Math.PI / 4; cap.position.set(49, 33.5, 0); g.add(cap);
    for (const s of [-1, 1]) { const f = new THREE.Mesh(new THREE.CircleGeometry(2.2, 24), glass); f.position.set(49 + s * 4.02, 25, 0); f.rotation.y = s * Math.PI / 2; g.add(f); }
    g.rotation.y = .62; g.add(blob(160, 80)); place('personal', g);
  }
  { // downtown grid of small low blocks around the market hall
    const g = new THREE.Group(), c = landmarks.personal.position, ry = .62, cs = Math.cos(ry), sn = Math.sin(ry);
    let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = -4; i <= 4; i++) for (let j = -3; j <= 3; j++) {
      if (Math.abs(i) <= 1 && Math.abs(j) <= 1) continue;
      if (rnd() < .3) continue;
      const a = i * 52 + (rnd() - .5) * 8, b = j * 46 + (rnd() - .5) * 8; if (Math.hypot(a, b) > 230) continue;
      const x = c.x + a * cs + b * sn, z = c.z - a * sn + b * cs, w = 18 + rnd() * 14, d = 16 + rnd() * 12, h = 4 + rnd() * 4;
      const m = box(w, h, d, 0, 0, 0, townMat); m.position.set(x, ground(x, z) - 1 + h / 2, z); m.rotation.y = ry; g.add(m);
    }
    scene.add(g);
  }
  { // kart track (Spotter)
    const g = new THREE.Group();
    const pts = [[-95, -10], [-82, -44], [-45, -52], [-14, -32], [18, -47], [68, -50], [96, -22], [86, 18], [52, 30], [22, 14], [2, 38], [-30, 52], [-74, 46], [-97, 20]].map(([x, z]) => new THREE.Vector3(x, 0, z));
    const curve = new THREE.CatmullRomCurve3(pts, true, 'centripetal');
    const N = 600, sp = curve.getSpacedPoints(N);
    const ribbon = (inner, outer, y, colorFn) => {
      const pos = [], col = [];
      for (let i = 0; i < N; i++) {
        const a = sp[i], b = sp[i + 1], t = new THREE.Vector3().subVectors(b, a).normalize(), nA = new THREE.Vector3(-t.z, 0, t.x);
        const t2 = new THREE.Vector3().subVectors(sp[i + 2 > N ? 1 : i + 2], b).normalize(), nB = new THREE.Vector3(-t2.z, 0, t2.x);
        const q = (p, n, o) => [p.x + n.x * o, y, p.z + n.z * o];
        const A0 = q(a, nA, inner), A1 = q(a, nA, outer), B0 = q(b, nB, inner), B1 = q(b, nB, outer);
        pos.push(...A0, ...B0, ...A1, ...A1, ...B0, ...B1);
        const c = colorFn ? colorFn(i) : [1, 1, 1]; for (let k = 0; k < 6; k++) col.push(...c);
      }
      const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); gg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); gg.computeVertexNormals(); return gg;
    };
    const flip = gg => { const p = gg.attributes.position.array; for (let i = 0; i < p.length; i += 9) for (let k = 0; k < 3; k++) { const t = p[i + 3 + k]; p[i + 3 + k] = p[i + 6 + k]; p[i + 6 + k] = t; } gg.computeVertexNormals(); return gg; };
    const up = gg => { gg.computeVertexNormals(); if (gg.attributes.normal.array[1] < 0) flip(gg); return gg; };
    g.add(new THREE.Mesh(up(ribbon(-4, 4, .3)), asphalt));
    const red = new THREE.Color('#e5483f'), wht = new THREE.Color('#f7f7f7');
    const curbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .7 });
    const cf = i => { const c = (Math.floor(i / 2) % 2) ? red : wht; return [c.r, c.g, c.b]; };
    g.add(new THREE.Mesh(up(ribbon(4, 5.4, .34, cf)), curbMat), new THREE.Mesh(up(ribbon(-5.4, -4, .34, cf)), curbMat));
    const sl = new THREE.Mesh(new THREE.PlaneGeometry(8, 1.4).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
    const s0 = sp[40], s1 = sp[41]; sl.position.set(s0.x, .38, s0.z); sl.rotation.y = -Math.atan2(s1.z - s0.z, s1.x - s0.x) + Math.PI / 2; g.add(sl);
    g.add(box(26, 5, 9, -40, 0, -68)); g.add(box(26.3, 1.3, 9.3, -40, 2.2, -68, glass)); g.add(box(26, .6, 11, -40, 5, -67.5));
    g.add(blob(60, 30, -40, -68)); place('spotter', g);
  }

  // ---------- fog-of-war clearings ----------
  const clearings = [];
  const pushClear = (x, z, r, prog = 1) => { clearings.push({ x, z, r, prog }); syncClear(); return clearings[clearings.length - 1]; };
  const syncClear = () => {
    clearings.slice(-8).forEach((c, i) => fogU.uClr.value[i].set(c.x, c.z, c.r * c.prog, Math.min(1, c.prog * 3)));
    fogU.uNClr.value = Math.min(8, clearings.length);
  };
  const revealedAt = (x, z, pad = 0) => clearings.some(c => Math.hypot(x - c.x, z - c.z) < c.r * c.prog + pad);
  for (const id of ['projects', 'academics', 'personal']) { const p = landmarks[id].position; pushClear(p.x, p.z, REVEAL_R); }

  // sparse trees on vegetated slopes, only in revealed land
  let trees = null; const treeMat = fogify(new THREE.MeshLambertMaterial({ color: '#c3d8ad' }));
  {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const tg = new THREE.IcosahedronGeometry(1, 2);
    const inst = new THREE.InstancedMesh(tg, treeMat, 260), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
    let n = 0;
    const [Px, Pz] = toXZ(...places.academics.parts.p);
    for (let tries = 0; tries < 40000 && n < 260; tries++) {
      const c = pads[Math.floor(rnd() * pads.length)], ang = rnd() * 6.283, rr = 180 + Math.pow(rnd(), .7) * 1500;
      const x = c.x + Math.cos(ang) * rr, z = c.z + Math.sin(ang) * rr, r = rawH(x, z);
      if (r < 6 || pads.some(p => Math.hypot(x - p.x, z - p.z) < p.r + 60) || Math.hypot(x - Px, z - Pz) < 70) continue;
      const d = 45, slope = Math.hypot(rawH(x + d, z) - rawH(x - d, z), rawH(x, z + d) - rawH(x, z - d)) / 90;
      const lap = (rawH(x + 260, z) + rawH(x - 260, z) + rawH(x, z + 260) + rawH(x, z - 260)) / 4 - r;
      if (slope < .12 || rnd() > smooth(-5, 25, lap)) continue;
      const sz = 4 + rnd() * 3; s.set(sz, sz * 1.15, sz); v.set(x, ground(x, z) + sz * .8, z);
      m4.compose(v, q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6), s); inst.setMatrixAt(n++, m4);
    }
    inst.count = n; scene.add(inst); trees = inst;
  }

  // drifting soft clouds over fogged land
  const cloudTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d');
    let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 30; i++) { const a = rnd() * 6.283, rr = Math.sqrt(rnd()) * 60, cx = 128 + Math.cos(a) * rr, cy = 128 + Math.sin(a) * rr * .6, r = 22 + rnd() * 26; const g = x.createRadialGradient(cx, cy, 0, cx, cy, r); g.addColorStop(0, 'rgba(255,255,255,.2)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, 7); x.fill(); }
    x.globalCompositeOperation = 'destination-in'; const m = x.createRadialGradient(128, 128, 30, 128, 128, 127); m.addColorStop(0, 'rgba(0,0,0,1)'); m.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = m; x.fillRect(0, 0, 256, 256);
    return new THREE.CanvasTexture(c);
  })();
  const clouds = [];
  {
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let tries = 0; tries < 400 && clouds.length < 16; tries++) {
      const x = (rnd() - .5) * WM * 1.1, z = (rnd() - .5) * HM * 1.1;
      if (revealedAt(x, z, 1600)) continue;
      const m = new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: false, opacity: .0 });
      const sp = new THREE.Sprite(m); const sc = 3000 + rnd() * 3000; sp.scale.set(sc, sc * .55, 1);
      sp.position.set(x, 900 + rnd() * 700, z); sp.userData = { x0: x, v: 6 + rnd() * 8, a: .12 + rnd() * .08 }; sp.renderOrder = 8;
      scene.add(sp); clouds.push(sp);
    }
  }

  // ---------- connection arc ----------
  const lineMats = [];
  const arc = (() => {
    const a = landmarks.spotter.position.clone().add(new THREE.Vector3(0, 10, 0)), b = landmarks.academics.position.clone().add(new THREE.Vector3(0, 30, 0));
    const H = a.distanceTo(b) * .22, c1 = a.clone(), c2 = b.clone(); c1.y += H; c2.y += H; c1.lerp(b, .08);
    const c = new THREE.CubicBezierCurve3(a, c1, c2, b), pts = c.getPoints(200).flatMap(p => [p.x, p.y, p.z]);
    const g = new THREE.Group();
    for (const [w, o] of [[9, .14], [2.5, .6]]) {
      const lg = new LineGeometry(); lg.setPositions(pts);
      const lm = new LineMaterial({ color: 0x0a84ff, linewidth: w, transparent: true, opacity: o, depthWrite: false, worldUnits: false, fog: false });
      lineMats.push(lm); const l = new Line2(lg, lm); l.renderOrder = 5; g.add(l);
    }
    g.visible = false; scene.add(g); return g;
  })();

  // ---------- UI ----------
  document.body.insertAdjacentHTML('beforeend', `
  <div id="search" class="glass">${ICON.search}<input placeholder="Search or add a thought" aria-label="Search or add a thought"></div>
  <div id="back" class="glass"><span class="chev">‹</span><span class="bt"></span></div>
  <div id="labels"></div>
  <div id="zoom"><button id="compass" class="glass" title="Reset to north">${ICON.compass}</button>
    <div id="zpill" class="glass"><button id="zin" aria-label="Zoom in">${ICON.plus}</button><hr><button id="zout" aria-label="Zoom out">${ICON.minus}</button></div></div>
  <div id="pal"><div id="palpanel" class="glass" role="dialog" aria-label="Map style">
      <div class="pp-h">Map style</div>
      <div class="pp-rows">${Object.entries(PRESETS).map(([k, p]) => `<button class="pp-row" data-preset="${k}"><span class="sw" style="background:${p.sw}"></span><span class="t">${p.name}</span>${ICON.check}</button>`).join('')}</div>
      <div class="pp-h">Accents</div>
      <div class="pp-rows"><label class="pp-row"><span class="t">Primary</span><input type="color" id="acc1" value="#0a84ff" aria-label="Primary accent"></label><label class="pp-row"><span class="t">Secondary</span><input type="color" id="acc2" value="#34c759" aria-label="Secondary accent"></label></div>
    </div><button id="palbtn" class="glass" aria-label="Map style" title="Map style">${ICON.palette}</button></div>
  <div id="sheet"></div>`);
  const back = $('#back'), sheet = $('#sheet'), labelsEl = $('#labels');
  const needle = $('#needle');

  const labelDefs = [
    { id: 'projects', kind: 'area', text: 'Projects', at: 'projects', y: 34 },
    { id: 'academics', kind: 'area', text: 'Academics', at: 'academics', y: 40 },
    { id: 'personal', kind: 'area', text: 'Personal', at: 'personal', y: 44 },
    { id: 'tech', kind: 'district', text: 'Tech district', at: 'projects', y: 34 },
    { id: 'calpoly', kind: 'district', text: 'Cal Poly', at: 'academics', y: 40 },
    { id: 'downtown', kind: 'district', text: 'Downtown SLO', at: 'personal', y: 62 },
    { id: 'spotter', kind: 'place', text: 'Spotter', at: 'spotter', y: 2 },
    ...world.geo.map((g, i) => ({ id: 'geo' + i, kind: 'geo' + (g.water ? ' water' : ''), text: g.text, ll: [g.lat, g.lon], y: 30 })),
  ].map(d => {
    const el = document.createElement('div'); el.className = `lbl ${d.kind} hide`; el.innerHTML = (d.kind === 'place' ? '<i></i>' : '') + d.text;
    if (!d.ll) el.addEventListener('click', e => { e.stopPropagation(); onPick(d.id); });
    labelsEl.appendChild(el);
    let p; if (d.ll) { const [x, z] = toXZ(...d.ll); p = new THREE.Vector3(x, Math.max(0, ground(x, z)) + d.y, z); } else p = landmarks[d.at].position.clone().add(new THREE.Vector3(0, d.y, 0));
    return { ...d, el, p };
  });
  const geoIds = labelDefs.filter(l => l.ll).map(l => l.id);

  // ---------- controls & camera views ----------
  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = .09; controls.screenSpacePanning = false;
  controls.minDistance = 70; controls.maxDistance = 32000; controls.maxPolarAngle = 1.3; controls.zoomSpeed = 1.2;
  const sph = new THREE.Spherical();
  const L = id => landmarks[id].position;
  const V = (t, dist, polar, az, dy = 0) => ({ target: (t.isVector3 ? t : L(t)).clone().add(new THREE.Vector3(0, dy, 0)), dist, polar, az });
  const views = {
    region: V(L('projects').clone().lerp(L('personal'), .5).add(new THREE.Vector3(-400, 0, -300)), 21000, .8, -0.12),
    projects: V(L('projects').clone().lerp(L('spotter'), .5), 1900, .95, 1.95),
    academics: V(L('academics').clone().lerp((([x, z]) => new THREE.Vector3(x, ground(x, z), z))(toXZ(...places.academics.parts.p)), .36), 2000, .82, -0.62),
    personal: V('personal', 1050, .92, -0.62),
    spotter: V('spotter', 270, 1.02, 1.95, 4),
  };
  const fit = v => {
    if (v === views.region && innerWidth / innerHeight < .8) return { ...v, dist: v.dist * 1.25, az: 1.02, polar: .85 }; // portrait: line the areas up vertically
    return { ...v, dist: v.dist * Math.min(2.2, Math.max(1, 1.15 / (innerWidth / innerHeight))) };
  };
  const setCam = v => { sph.set(v.dist, v.polar, v.az); camera.position.copy(v.target).add(new THREE.Vector3().setFromSpherical(sph)); controls.target.copy(v.target); camera.lookAt(v.target); };
  let fly = null;
  const curView = () => { const off = camera.position.clone().sub(controls.target); sph.setFromVector3(off); return { target: controls.target.clone(), dist: sph.radius, polar: sph.phi, az: sph.theta }; };
  const flyTo = (to, ms = 1600, done) => {
    const from = curView(); let da = to.az - from.az; da = Math.atan2(Math.sin(da), Math.cos(da));
    fly = { from, to: { ...to, az: from.az + da }, t0: performance.now(), ms, done }; controls.enabled = false;
  };
  const stepFly = now => {
    if (!fly) return; const t = Math.min(1, (now - fly.t0) / fly.ms), k = ease(t), { from: a, to: b } = fly;
    const arcUp = 1 + Math.sin(Math.PI * t) * .18 * Math.min(1, a.target.distanceTo(b.target) / Math.max(a.dist, b.dist));
    setCam({ target: a.target.clone().lerp(b.target, k), dist: Math.exp(Math.log(a.dist) + (Math.log(b.dist) - Math.log(a.dist)) * k) * arcUp, polar: a.polar + (b.polar - a.polar) * k, az: a.az + (b.az - a.az) * k });
    if (t >= 1) { const d = fly.done; fly = null; controls.enabled = true; d && d(); }
  };

  // ---------- levels ----------
  let level = 'region', area = null, sheetOpen = false, view = 'notes', note = null;
  const isPhone = () => innerWidth < 700;
  const visible = {
    region: ['projects', 'academics', 'personal', ...geoIds],
    projects: ['tech', 'spotter', 'academics', 'personal', ...geoIds],
    academics: ['calpoly', 'projects', 'personal', 'geo3'],
    personal: ['downtown', 'projects', 'academics', 'geo3'],
    spotter: ['spotter', 'academics'],
  };
  const selId = { projects: 'tech', academics: 'calpoly', personal: 'downtown', spotter: 'spotter' };
  const backText = { projects: 'All areas', academics: 'All areas', personal: 'All areas', spotter: 'Projects' };
  const applyLevel = () => {
    const key = level === 'region' ? 'region' : level === 'place' ? 'spotter' : area;
    for (const l of labelDefs) { if (l.dyn) continue; l.el.classList.toggle('hide', !visible[key].includes(l.id)); l.el.classList.toggle('sel', selId[key] === l.id); }
    back.classList.toggle('on', level !== 'region');
    back.querySelector('.bt').textContent = backText[key] || '';
    arc.visible = level === 'place';
    positionBack();
  };
  const positionBack = () => {
    if (sheetOpen && !isPhone()) { back.style.left = '364px'; back.style.top = '64px'; } else { back.style.left = '16px'; back.style.top = '60px'; }
  };
  const goRegion = () => { closeSheet(); level = 'region'; area = null; applyLevel(); flyTo(fit(views.region)); };
  const goArea = id => { closeSheet(); level = 'district'; area = id; applyLevel(); flyTo(fit(views[id])); };
  const goPlace = () => { level = 'place'; area = 'projects'; applyLevel(); openSheet(); flyTo(fit(views.spotter)); };
  const up = () => { if (level === 'place') goArea('projects'); else if (level === 'district') goRegion(); };
  function onPick(id) {
    if (id === 'spotter') return goPlace();
    if (id === 'tech') return goArea('projects');
    if (id === 'calpoly') return goArea('academics');
    if (id === 'downtown') return goArea('personal');
    if (['projects', 'academics', 'personal'].includes(id)) return goArea(id);
  }
  back.addEventListener('click', up);
  addEventListener('keydown', e => { if (e.key === 'Escape') { if (palOpen) return setPal(false); if (note) { note = null; renderSheet(); } else up(); } });
  $('#zin').onclick = () => { const v = curView(); flyTo({ ...v, dist: Math.max(controls.minDistance, v.dist * .55) }, 380); };
  $('#zout').onclick = () => { const v = curView(); flyTo({ ...v, dist: Math.min(controls.maxDistance, v.dist / .55) }, 380); };
  $('#compass').onclick = () => { const v = curView(); flyTo({ ...v, az: 0 }, 600); };

  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(); let down = null;
  canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; if (palOpen) setPal(false); });
  canvas.addEventListener('pointerup', e => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    ndc.set(e.clientX / innerWidth * 2 - 1, -e.clientY / innerHeight * 2 + 1); ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(pickables, false)[0]; if (hit) onPick(hit.object.userData.id === 'projects' && level !== 'region' ? 'tech' : hit.object.userData.id);
  });
  canvas.addEventListener('pointermove', e => {
    ndc.set(e.clientX / innerWidth * 2 - 1, -e.clientY / innerHeight * 2 + 1); ray.setFromCamera(ndc, camera);
    canvas.style.cursor = ray.intersectObjects(pickables, false).length ? 'pointer' : '';
  });

  // ---------- sheet ----------
  const sp = places.spotter; let cur = sp;
  function openSheet(data = sp, v = 'notes') { cur = data; sheetOpen = true; view = v; note = null; renderSheet(); sheet.classList.add('on'); positionBack(); }
  function closeSheet() { sheetOpen = false; sheet.classList.remove('on'); positionBack(); }
  const fresh = it => it.fresh && Date.now() - it.fresh < 2500 ? ' new' : '';
  function renderSheet() {
    const tabs = ['notes', 'tasks', 'connected'], idx = tabs.indexOf(view);
    let body;
    if (note !== null) {
      const n = cur.notes[note];
      body = `<div class="nbar"><a data-a="nback">‹ Notes</a><a class="edit">Edit</a></div><div class="note"><h3>${n.title}</h3><p>${n.body}</p></div>`;
    } else if (view === 'notes') body = !cur.notes.length ? '<p class="why">No notes yet.</p>' : `<div class="rows">${cur.notes.map((n, i) => `<div class="row${fresh(n)}" data-note="${i}"><span class="t">${n.title}</span>${ICON.chev}</div>`).join('')}</div>`;
    else if (view === 'tasks') body = !cur.tasks.length ? '<p class="why">No tasks yet.</p>' : `<div class="rows">${cur.tasks.map((t, i) => `<div class="row ${t.done ? 'done' : ''}${fresh(t)}" data-task="${i}"><span class="cb">${ICON.check}</span><span class="t">${t.title}</span></div>`).join('')}</div>`;
    else body = !(cur.connected || []).length ? '<p class="why">No connections yet.</p>' : `<div class="rows">${cur.connected.map(c => `<div class="row" data-to="${c.to}"><span class="dot8"></span><span class="t">${c.label} <span class="sub">· ${places[c.to].label}</span></span>${ICON.chev}</div>`).join('')}</div><p class="why">${cur.connected[0].why}.</p>`;
    sheet.innerHTML = `<div class="grab"></div><div class="sh-head"><h2>${cur.label}</h2><p>${cur.subtitle || ''}</p><button class="x" aria-label="Close">${ICON.x}</button></div>
      ${note === null ? `<div class="seg"><span class="thumb" style="width:calc((100% - 4px)/3);transform:translateX(${idx * 100}%)"></span>${tabs.map(t => `<button data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>` : ''}
      <div class="sh-body">${body}</div>`;
  }
  sheet.addEventListener('click', e => {
    const t = e.target.closest('[data-tab],[data-note],[data-task],[data-a],.x,[data-to]'); if (!t) return;
    if (t.classList.contains('x')) return cur === sp ? goArea('projects') : closeSheet();
    if (t.dataset.tab) { view = t.dataset.tab; }
    else if (t.dataset.note) note = +t.dataset.note;
    else if (t.dataset.task) { const k = cur.tasks[+t.dataset.task]; k.done = !k.done; }
    else if (t.dataset.a === 'nback') note = null;
    else if (t.dataset.to) return;
    renderSheet();
  });

  // ---------- palette picker ----------
  const STORE = 'brainmap.style.v1';
  let style = { preset: 'day', primary: '#0a84ff', secondary: '#34c759' };
  try { const s = JSON.parse(localStorage.getItem(STORE) || 'null'); if (s && PRESETS[s.preset]) style = { ...style, ...s }; } catch (e) { /* storage unavailable in sandbox */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(style)); } catch (e) { /* ignore */ } };
  let palOpen = false;
  const setPal = on => { palOpen = on; $('#pal').classList.toggle('open', on); };
  $('#palbtn').onclick = e => { e.stopPropagation(); setPal(!palOpen); };
  const applyPreset = key => {
    const pal = PRESETS[key]; style.preset = key;
    SKY.set(pal.sky); scene.fog.color.copy(SKY);
    hemi.color.set(pal.hemi[0]); hemi.groundColor.set(pal.hemi[1]); hemi.intensity = pal.hemi[2];
    const [sc, si, el, azd] = pal.sun, e = THREE.MathUtils.degToRad(el), a = THREE.MathUtils.degToRad(azd);
    sun.color.set(sc); sun.intensity = si;
    sunDir.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).normalize(); sun.position.copy(sunDir).multiplyScalar(1000);
    fogU.uCloud.value.set(pal.cloud); fogU.uFogAmt.value = pal.fogAmt;
    recolorTerrain(pal); recolorWater(pal);
    white.color.set(pal.white); townMat.color.set(pal.dark ? '#394047' : new THREE.Color(pal.white).multiplyScalar(.93).getStyle()); whiteDS.color.set(pal.white); lawnMat.color.set(pal.lawn); treeMat.color.set(pal.tree);
    glass.color.set(pal.glow > .5 ? '#3a3f46' : '#bcd9f2'); glass.emissiveIntensity = pal.glow * 1.6;
    asphalt.color.set(pal.dark ? '#2c2f35' : '#4a4d55'); tintMats.field.color.set(pal.dark ? '#4a5a50' : '#ffffff'); tintMats.p.color.set(pal.dark ? '#9aa3ad' : '#ffffff');
    const k = 10 * pal.shadow;
    for (const b of blobs) { const [x, z, s] = b.userData.base; b.position.set(x - sunDir.x * k * s / 60, .25, z - sunDir.z * k * s / 60); b.scale.setScalar(1 + (pal.shadow - 1) * .08); b.material.opacity = pal.dark ? .7 : 1; }
    for (const c of clouds) c.material.color.set(pal.dark ? '#2a343b' : pal.cloud);
    document.body.dataset.preset = key;
    document.body.classList.toggle('dark', !!pal.dark); document.body.classList.toggle('light-labels', !!pal.lightLabels);
    document.querySelectorAll('.pp-row[data-preset]').forEach(b => b.classList.toggle('on', b.dataset.preset === key));
    save();
  };
  const applyAccent = () => {
    const r = document.documentElement.style; r.setProperty('--accent', style.primary); r.setProperty('--accent2', style.secondary);
    for (const m of lineMats) m.color.set(style.primary);
    $('#acc1').value = style.primary; $('#acc2').value = style.secondary; save();
  };
  document.querySelectorAll('.pp-row[data-preset]').forEach(b => b.onclick = () => applyPreset(b.dataset.preset));
  $('#acc1').oninput = e => { style.primary = e.target.value; applyAccent(); };
  $('#acc2').oninput = e => { style.secondary = e.target.value; applyAccent(); };
  applyPreset(style.preset); applyAccent();

  // ---------- reveal (growth moment) ----------
  const anims = [];
  const reveal = (lat, lon, radiusM = REVEAL_R, ms = 1200) => {
    const [x, z] = toXZ(lat, lon), c = pushClear(x, z, radiusM, 0); anims.push({ c, t0: performance.now(), ms });
  };

  // ---------- loop ----------
  const resize = () => {
    renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
    for (const m of lineMats) m.resolution.set(innerWidth, innerHeight);
    document.documentElement.style.setProperty('--sheet', sheetOpen && isPhone() ? '45vh' : '0px');
    positionBack();
  };
  addEventListener('resize', resize); resize();
  setCam(fit(views.region)); applyLevel();

  let offX = 0, offY = 0; const v3 = new THREE.Vector3();
  const spotterP = landmarks.spotter.position;
  function frame(now) {
    requestAnimationFrame(frame);
    stepFly(now);
    fogU.uT.value = now / 1000;
    for (let i = anims.length - 1; i >= 0; i--) { const a = anims[i], t = Math.min(1, (now - a.t0) / a.ms); a.c.prog = ease(t); if (t >= 1) anims.splice(i, 1); syncClear(); }
    if (!fly) {
      controls.update();
      const t = controls.target; t.x = Math.max(-WM / 2, Math.min(WM / 2, t.x)); t.z = Math.max(-HM / 2, Math.min(HM / 2, t.z));
      const gy = Math.max(0, ground(t.x, t.z)); t.y += (gy - t.y) * .1;
      const cy = Math.max(0, ground(camera.position.x, camera.position.z)) + 25; if (camera.position.y < cy) camera.position.y = cy;
      const d = camera.position.distanceTo(t);
      if (level === 'district' && area === 'projects' && d < 420 && Math.hypot(t.x - spotterP.x, t.z - spotterP.z) < 650) goPlace();
      else if (level === 'region' && d < 4500) { let best = null, bd = 1e9; for (const id of ['projects', 'academics', 'personal']) { const q = L(id), dd = Math.hypot(t.x - q.x, t.z - q.z); if (dd < bd) { bd = dd; best = id; } } if (bd < 2500) { level = 'district'; area = best; applyLevel(); } }
      else if (level === 'district' && d > 7000) { level = 'region'; area = null; applyLevel(); }
    }
    const tx = sheetOpen && !isPhone() ? 178 : 0, ty = sheetOpen && isPhone() ? -innerHeight * .2 : 0;
    offX += (tx - offX) * .08; offY += (ty - offY) * .08;
    document.documentElement.style.setProperty('--sheet', sheetOpen && isPhone() ? '45vh' : '0px');
    const dist = camera.position.distanceTo(controls.target);
    if (trees) trees.visible = dist < 3000;
    scene.fog.near = dist * .85 + 400; scene.fog.far = dist * 2.9 + 6000;
    camera.near = Math.max(1, dist / 400); camera.updateProjectionMatrix();
    if (Math.abs(offX) > .5 || Math.abs(offY) > .5) camera.setViewOffset(innerWidth, innerHeight, -offX, -offY, innerWidth, innerHeight); else camera.clearViewOffset();
    const cf = smooth(3500, 9000, dist);
    for (const c of clouds) { const u = c.userData; c.position.x = u.x0 + Math.sin(now / 1000 * u.v / 1500 + u.x0) * 900; c.material.opacity = cf * u.a; c.visible = cf > .01; }
    renderer.render(scene, camera);
    for (const l of labelDefs) {
      v3.copy(l.p).project(camera);
      const lim = l.ll ? .85 : 1.1, on = v3.z < 1 && Math.abs(v3.x) < lim && Math.abs(v3.y) < lim;
      l.el.style.visibility = on ? '' : 'hidden';
      if (on) l.el.style.transform = `translate(${(v3.x + 1) / 2 * innerWidth}px,${(1 - v3.y) / 2 * innerHeight}px) ${l.anchor || (l.kind === 'place' ? 'translate(-14px,-50%)' : 'translate(-50%,-100%)')}`;
    }
    sph.setFromVector3(camera.position.clone().sub(controls.target));
    needle.setAttribute('transform', `rotate(${THREE.MathUtils.radToDeg(sph.theta)} 10 10)`);
  }
  requestAnimationFrame(frame);
  // ---------- 2D flows: search, add thought, review queue ----------
  const UI = {
    pin: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M8 14.6s4.6-4.2 4.6-8.1a4.6 4.6 0 0 0-9.2 0c0 3.9 4.6 8.1 4.6 8.1z"/><circle cx="8" cy="6.5" r="1.7"/></svg>',
    note: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 1.8h5.2l3.3 3.3v9.1H4z"/><path d="M9 2v3.3h3.3M6.3 8.4h3.9M6.3 11h3.9"/></svg>',
    task: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.1"/><path d="M5.4 8.2l1.8 1.8 3.5-3.7"/></svg>',
    idea: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12.2h4M6.6 14.4h2.8M5.6 10.4C4.4 9.5 3.8 8.3 3.8 7a4.2 4.2 0 0 1 8.4 0c0 1.3-.6 2.5-1.8 3.4"/></svg>',
    add: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 3.6v8.8M3.6 8h8.8"/></svg>',
    tray: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M3 11.4l2.1-6c.2-.5.6-.8 1.1-.8h7.6c.5 0 .9.3 1.1.8l2.1 6V15c0 .6-.4 1-1 1H4c-.6 0-1-.4-1-1z"/><path d="M3 11.4h3.9l1 1.9h4.2l1-1.9H17"/></svg>',
  };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tIcon = t => ({ Task: UI.task, Idea: UI.idea, Note: UI.note, Someday: UI.note }[t] || UI.note);
  // homes: places that can hold notes and tasks
  const HOMES = {};
  const mkHome = (id, label, crumb, area, lbl) => { const d = places[id]; d.notes ||= []; d.tasks ||= []; d.connected ||= []; HOMES[id] = { id, label, crumb, area, lbl, data: d, pos: landmarks[id === 'tech' ? 'projects' : id === 'calpoly' ? 'academics' : id === 'downtown' ? 'personal' : id].position }; };
  mkHome('spotter', 'Spotter', 'Projects › Tech district', 'projects', ['spotter', 'tech', 'projects']);
  mkHome('tech', 'Tech district', 'Projects', 'projects', ['tech', 'projects']);
  mkHome('calpoly', 'Cal Poly', 'Academics', 'academics', ['calpoly', 'academics']);
  mkHome('downtown', 'Downtown SLO', 'Personal', 'personal', ['downtown', 'personal']);
  mkHome('personal', 'Personal', '', 'personal', ['personal', 'downtown']);
  const NEW = {
    grocery: { label: 'Grocery store', crumb: 'Personal › Downtown SLO', ll: [35.2826, -120.6588], dist: 800 },
    kitchen: { label: 'Kitchen', crumb: 'Personal', ll: [35.2769, -120.6684], dist: 800 },
    bishop: { label: 'Bishop Peak trail', crumb: 'Personal › Outdoors', ll: [35.2990, -120.6922], dist: 1500 },
    mdo: { label: 'Montaña de Oro', crumb: 'Personal › Outdoors', ll: [35.2738, -120.8835], dist: 1500 },
  };
  const homeInfo = k => HOMES[k] ? { ...HOMES[k], isNew: false } : { ...NEW[k], id: k, isNew: true };
  const has = (t, ws) => ws.find(w => new RegExp('\\b' + w + '\\b', 'i').test(t));
  const suggest = text => {
    let w;
    if ((w = has(text, ['voice', 'spotter', 'racing', 'race', 'sim', 'iracing']))) return { home: 'spotter', why: `Mentions “${w}”. Spotter holds your sim-racing voice work.`, alts: ['tech', 'calpoly'],
      links: [{ label: 'Voice callout test', sub: 'Spotter note', why: 'Also about how the voice calls sound', on: true }, { label: 'UI/UX course project', sub: 'Cal Poly', why: 'Spotter is your UI/UX case study', on: false }] };
    if ((w = has(text, ['class', 'quiz', 'homework', 'lecture', 'exam', 'midterm']))) return { home: 'calpoly', why: `Mentions “${w}”, so it belongs with your coursework.`, alts: ['personal', 'tech'],
      links: [{ label: 'CSC 365 homework 6', sub: 'Cal Poly task', why: 'Same week of coursework', on: true }, { label: 'Lecture notes: voice interfaces', sub: 'Cal Poly note', why: 'Recent class notes', on: false }] };
    if ((w = has(text, ['grocery', 'groceries', 'milk', 'eggs']))) return { home: 'grocery', why: `Mentions “${w}”. No grocery place yet, so this starts one downtown.`, alts: ['downtown', 'personal'],
      links: [{ label: 'Farmers market Thursday', sub: 'Personal note', why: 'Another place you buy food', on: true }] };
    if ((w = has(text, ['recipe', 'recipes', 'cook', 'cooking', 'ramen']))) return { home: 'kitchen', why: `Mentions “${w}”. Recipes get their own Kitchen place in Personal.`, alts: ['personal', 'downtown'],
      links: [{ label: 'Farmers market Thursday', sub: 'Personal note', why: 'Where you pick up ingredients', on: true }] };
    if ((w = has(text, ['hike', 'hiking', 'trail', 'beach']))) { const b = /beach/i.test(w); return { home: b ? 'mdo' : 'bishop', why: `Mentions “${w}”. Starts a new outdoor place at ${b ? 'Montaña de Oro' : 'Bishop Peak'}.`, alts: [b ? 'bishop' : 'mdo', 'personal'], links: [] }; }
    return { home: 'personal', why: 'No strong match, so it goes to Personal for now.', alts: ['downtown', 'tech'], links: [] };
  };
  const guessType = t => /\b(someday|maybe)\b/i.test(t) ? 'Someday' : /\b(recipe|notes?)\b/i.test(t) ? 'Note'
    : /^(buy|fix|ship|finish|blind-test|test|call|email|study|read|pick|get|book|submit|return|do)\b/i.test(t) || /\b(quiz|homework|exam|groceries|milk|eggs)\b/i.test(t) ? 'Task' : 'Idea';

  // label highlight (search hover, review hover)
  let glowed = [];
  const lblById = id => labelDefs.find(l => l.id === id);
  const highlight = ids => {
    for (const l of glowed) l.el.classList.remove('glow', 'peek'); glowed = [];
    if (!ids) return;
    const ls = ids.map(lblById).filter(Boolean), vis = ls.find(l => !l.el.classList.contains('hide')), l = vis || ls[0];
    if (!l) return; l.el.classList.add('glow'); if (!vis) l.el.classList.add('peek'); glowed.push(l);
  };
  const dynLabel = (id, html, cls, pos, anchor, onClick) => {
    const el = document.createElement('div'); el.className = 'lbl ' + cls; el.innerHTML = html; labelsEl.appendChild(el);
    if (onClick) el.addEventListener('click', e => { e.stopPropagation(); onClick(); });
    const d = { id, kind: cls, el, p: pos.clone(), dyn: true, anchor }; labelDefs.push(d); return d;
  };

  // open a home: fly there and show its sheet
  const openHome = (h, after) => {
    if (h.id === 'spotter') { goPlace(); if (fly) fly.done = after; return; }
    level = 'district'; area = h.area; applyLevel(); openSheet(h.data);
    const v = h.created ? V(h.pos, h.dist, .9, -0.62) : views[{ tech: 'projects', calpoly: 'academics', downtown: 'personal', personal: 'personal' }[h.id]];
    flyTo(fit(v), 1600, after);
  };
  const dropPin = (h, title, type) => {
    const n = (h.pins = (h.pins || 0) + 1), a = n * 2.3 + .5, r = h.id === 'spotter' ? 55 : 90;
    const x = h.pos.x + Math.cos(a) * r, z = h.pos.z + Math.sin(a) * r;
    dynLabel('pin' + Math.random(), `<span class="pin-in"><span class="pinb">${tIcon(type)}</span><span class="pt">${esc(title)}</span></span>`, 'pin', new THREE.Vector3(x, Math.max(0, ground(x, z)) + 3, z), 'translate(-13px,-50%)', () => openHome(h));
  };
  const createHome = k => {
    const d = NEW[k], [x, z] = toXZ(...d.ll), h = HOMES[k] = { id: k, label: d.label, crumb: d.crumb, area: 'personal', created: true, dist: d.dist,
      pos: new THREE.Vector3(x, Math.max(0, ground(x, z)), z), data: { id: k, label: d.label, subtitle: 'New place · ' + d.crumb, notes: [], tasks: [], connected: [] } };
    reveal(d.ll[0], d.ll[1], 1000, 1500);
    const lab = dynLabel('dyn-' + k, `<span class="ring"></span><span class="gn">${esc(d.label)}</span><span class="gc">Model coming on the next agent run</span>`, 'grow', h.pos.clone().add(new THREE.Vector3(0, 4, 0)), 'translate(-50%,-22px)', () => openHome(h));
    h.lbl = [lab.id, 'personal']; h.el = lab.el; return h;
  };

  // DOM
  document.body.insertAdjacentHTML('beforeend', `
  <div id="sdrop" class="glass pop" role="listbox"></div>
  <div id="addcard" class="glass pop" role="dialog" aria-label="Add thought"></div>
  <button id="rvbtn" class="glass" aria-label="Review queue" title="Review queue">${UI.tray}<span class="badge"></span></button>
  <div id="rvpanel" class="glass pop" role="dialog" aria-label="Review queue"></div>`);
  const sInput = $('#search input'), sdrop = $('#sdrop'), card = $('#addcard'), rvbtn = $('#rvbtn'), rvp = $('#rvpanel');
  const popState = () => document.body.classList.toggle('popping', sdrop.classList.contains('on') || card.classList.contains('on'));

  // ----- search -----
  const index = () => {
    const out = [['projects', 'Projects', 'Area', ['projects', 'tech']], ['academics', 'Academics', 'Area', ['academics', 'calpoly']], ['personal', 'Personal', 'Area', ['personal', 'downtown']],
      ['tech', 'Tech district', 'Projects', ['tech', 'projects']], ['calpoly', 'Cal Poly', 'Academics', ['calpoly', 'academics']], ['downtown', 'Downtown SLO', 'Personal', ['downtown', 'personal']],
      ['spotter', 'Spotter', 'Projects › Tech district', ['spotter', 'tech', 'projects'], places.spotter.subtitle]].map(([id, title, crumb, lbl, extra]) => ({ kind: 'place', id, title, crumb, lbl, extra }));
    for (const h of Object.values(HOMES)) {
      if (h.created) out.push({ kind: 'place', id: h.id, title: h.label, crumb: h.crumb, lbl: h.lbl });
      const crumb = [h.crumb, h.label].filter(Boolean).join(' › ');
      h.data.notes.forEach((n, i) => out.push({ kind: 'note', home: h.id, i, title: n.title, crumb, lbl: h.lbl }));
      h.data.tasks.forEach((t, i) => out.push({ kind: 'task', home: h.id, i, title: t.title, crumb, lbl: h.lbl }));
    }
    return out;
  };
  const search = q => {
    const ql = q.toLowerCase(), words = ql.split(/\s+/).filter(w => w.length > 2);
    return index().map(it => {
      const t = it.title.toLowerCase(), wi = t.search(new RegExp('\\b' + ql.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      let s = t.startsWith(ql) ? 4 : wi >= 0 ? 3 : t.includes(ql) ? 2 : words.length && words.every(w => t.includes(w)) ? 1.5 : words.some(w => t.includes(w)) ? 1 : it.extra && it.extra.toLowerCase().includes(ql) ? .8 : 0;
      return [s ? s + (it.kind === 'place' ? .3 : 0) : 0, it];
    }).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 6).map(x => x[1]);
  };
  const mark = (t, q) => { const i = t.toLowerCase().indexOf(q.toLowerCase()); return i < 0 ? esc(t) : esc(t.slice(0, i)) + '<b>' + esc(t.slice(i, i + q.length)) + '</b>' + esc(t.slice(i + q.length)); };
  let results = [], act = 0;
  const hideDrop = () => { sdrop.classList.remove('on'); highlight(null); popState(); };
  const renderDrop = () => {
    const q = sInput.value.trim(); if (!q) return hideDrop();
    closeReview(); if (card.classList.contains('on')) closeCard();
    results = search(q); act = Math.min(act, results.length);
    sdrop.innerHTML = '<div class="grab"></div>' + results.map((r, i) => `<div class="sr" data-i="${i}" role="option"><span class="ti k-${r.kind}">${UI[r.kind === 'place' ? 'pin' : r.kind]}</span><span class="tx"><span class="tt">${mark(r.title, q)}</span><span class="tc">${esc(r.crumb)}</span></span></div>`).join('')
      + (results.length ? '<div class="sdiv"></div>' : '') + `<div class="sr add" data-i="${results.length}" role="option"><span class="ti k-add">${UI.add}</span><span class="tx"><span class="tt">Add “${esc(q)}” as a new thought</span></span><span class="kbd">↩</span></div>`;
    sdrop.classList.add('on'); popState(); paintAct();
  };
  const paintAct = () => { sdrop.querySelectorAll('.sr').forEach(el => el.classList.toggle('act', +el.dataset.i === act)); highlight(results[act] ? results[act].lbl : null); };
  const goResult = r => {
    hideDrop(); sInput.value = ''; sInput.blur();
    if (r.kind === 'place') return HOMES[r.id] && HOMES[r.id].created ? openHome(HOMES[r.id]) : onPick(r.id);
    openHome(HOMES[r.home]);
    if (r.kind === 'note') { note = r.i; } else { view = 'tasks'; HOMES[r.home].data.tasks[r.i].fresh = Date.now(); }
    renderSheet();
  };
  const choose = i => { if (i >= results.length) openAdd(sInput.value.trim()); else goResult(results[i]); };
  sInput.addEventListener('input', () => { act = 0; renderDrop(); });
  sInput.addEventListener('focus', () => { if (sInput.value.trim()) renderDrop(); });
  sInput.addEventListener('keydown', e => {
    if (!sdrop.classList.contains('on')) { if (e.key === 'Enter' && sInput.value.trim()) renderDrop(); return; }
    const n = results.length + 1;
    if (e.key === 'ArrowDown') { act = (act + 1) % n; paintAct(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { act = (act + n - 1) % n; paintAct(); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(act); }
  });
  sdrop.addEventListener('mousemove', e => { const r = e.target.closest('.sr'); if (r && +r.dataset.i !== act) { act = +r.dataset.i; paintAct(); } });
  sdrop.addEventListener('mousedown', e => e.preventDefault());
  sdrop.addEventListener('click', e => { const r = e.target.closest('.sr'); if (r) choose(+r.dataset.i); });

  // ----- add-thought card -----
  let draft = null;
  const TYPES = ['Idea', 'Task', 'Note', 'Someday'];
  const openAdd = text => {
    hideDrop(); closeReview(); if (sheetOpen) closeSheet(); sInput.value = ''; sInput.blur();
    draft = { text, type: guessType(text), typed: false, ...suggest(text) };
    renderCard(); card.classList.add('on'); popState();
    const inp = card.querySelector('.ac-text'); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
  };
  const closeCard = () => { card.classList.remove('on'); draft = null; arc.visible = level === 'place'; popState(); };
  const renderCard = () => {
    const h = homeInfo(draft.home);
    card.innerHTML = `<div class="grab"></div>
      <input class="ac-text" value="${esc(draft.text)}" aria-label="Thought" spellcheck="false">
      <div class="chips">${TYPES.map(t => `<button class="chip${t === draft.type ? ' on' : ''}" data-type="${t}">${t}</button>`).join('')}</div>
      <div class="ac-l">Goes in</div>
      <div class="home"><span class="hi${h.isNew ? ' new' : ''}">${UI.pin}</span><div class="hm"><div class="hn">${esc(h.label)}${h.isNew ? '<span class="tag">New place</span>' : ''}</div><div class="hc">${esc(h.crumb || 'Area')}</div></div></div>
      <div class="why2">${esc(draft.why)}</div>
      <div class="alts"><span>Or</span>${draft.alts.map(k => `<button class="chip alt" data-alt="${k}">${UI.pin}${esc(homeInfo(k).label)}</button>`).join('')}</div>
      <div class="ac-l">Suggested links</div>
      ${draft.links.length ? draft.links.map((l, i) => `<label class="lk"><input type="checkbox" data-link="${i}"${l.on ? ' checked' : ''}><span class="cbx">${ICON.check}</span><span class="lx"><span class="lt">${esc(l.label)}</span> <span class="ls">· ${esc(l.sub)}</span><span class="lw">${esc(l.why)}</span></span></label>`).join('') : '<div class="lnone">No strong links yet.</div>'}
      <div class="ac-f"><button class="btn" data-a="cancel">Cancel</button><button class="btn pri" data-a="add">Add</button></div>`;
  };
  card.addEventListener('input', e => {
    if (!e.target.classList.contains('ac-text')) return;
    const v = e.target.value, pos = e.target.selectionStart, keep = { type: draft.type, typed: draft.typed };
    draft = { text: v, ...suggest(v), type: keep.typed ? keep.type : guessType(v), typed: keep.typed };
    renderCard(); const inp = card.querySelector('.ac-text'); inp.focus(); inp.setSelectionRange(pos, pos);
  });
  card.addEventListener('change', e => { const i = e.target.dataset.link; if (i != null) draft.links[+i].on = e.target.checked; });
  card.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('ac-text')) { e.preventDefault(); commit(); } });
  card.addEventListener('click', e => {
    const t = e.target.closest('[data-type],[data-alt],[data-a]'); if (!t) return;
    if (t.dataset.type) { draft.type = t.dataset.type; draft.typed = true; }
    else if (t.dataset.alt) { const k = t.dataset.alt; draft.alts = [draft.home, ...draft.alts.filter(a => a !== k)]; draft.home = k; draft.why = 'Picked by you.'; }
    else if (t.dataset.a === 'cancel') return closeCard();
    else if (t.dataset.a === 'add') return commit();
    renderCard();
  });
  const commit = () => {
    const d = draft; if (!d || !d.text.trim()) return; closeCard();
    const isNew = !HOMES[d.home], h = isNew ? createHome(d.home) : HOMES[d.home], task = d.type === 'Task';
    const item = task ? { title: d.text, done: false, fresh: Date.now() + 1600 } : { title: d.text, body: `${d.type} · added just now.`, fresh: Date.now() + 1600 };
    (task ? h.data.tasks : h.data.notes).push(item);
    const linked = d.links.filter(l => l.on).map(l => l.label);
    logAct('You', `added ${d.type.toLowerCase()} ‘${d.text}’ to ${h.label}${linked.length ? ', linked to ' + linked.join(', ') : ''}`);
    openHome(h, () => { if (isNew) h.el.classList.add('in'); else dropPin(h, d.text, d.type); });
    view = task ? 'tasks' : 'notes'; renderSheet();
  };

  // ----- review queue -----
  const SUG = [
    { title: 'Link Spotter ↔ UI/UX course project', who: 'Claude', when: '2h ago', why: 'Spotter’s settings redesign is your UI/UX case study.', prev: { arc: true, lbl: ['spotter', 'tech', 'projects'] } },
    { title: 'New task at Cal Poly: UI/UX quiz 4 on Tuesday', who: 'Codex', when: 'from Canvas', why: 'Posted on Canvas this morning; due Tuesday 10 AM.', prev: { lbl: ['calpoly', 'academics'] }, apply: () => places.calpoly.tasks.push({ title: 'UI/UX quiz 4 on Tuesday', done: false }) },
    { title: 'Merge ‘Spotter voice notes’ into Spotter', who: 'Claude', when: '5h ago', why: 'It was filed in Personal but is about Spotter’s voice.', prev: { lbl: ['spotter', 'tech', 'projects'] } },
    { title: 'New place: Kitchen (Personal) for 3 recipe notes', who: 'Claude', when: 'yesterday', why: 'Three recipe notes are sitting loose in Personal.', prev: { ghost: true, lbl: ['downtown', 'personal'] } },
  ];
  const ACT = [
    { who: 'Claude', text: 'deleted note ‘Old TTS idea’ in Spotter', when: '1h ago', restore: 1 },
    { who: 'Codex', text: 'added 3 tasks to Cal Poly', when: '3h ago' },
    { who: 'You', text: 'moved ‘Groceries’ to Downtown SLO', when: 'yesterday' },
    { who: 'Claude', text: 'linked ‘Lecture notes: voice interfaces’ to Spotter', when: 'yesterday' },
  ];
  const logAct = (who, text) => { ACT.unshift({ who, text, when: 'just now' }); if (rvp.classList.contains('on') && rvTab === 'activity') renderReview(); };
  let rvTab = 'suggestions', ghost = null;
  const avatar = w => `<span class="av ${w.toLowerCase()}">${w === 'You' ? 'Y' : w[0]}</span>`;
  const badge = () => { const b = rvbtn.querySelector('.badge'); b.textContent = SUG.length; b.style.display = SUG.length ? '' : 'none'; };
  const renderReview = () => {
    const i = rvTab === 'suggestions' ? 0 : 1;
    const list = i === 0 ? (SUG.length ? SUG.map((s, k) => `<div class="sg" data-s="${k}">${avatar(s.who)}<div class="sx"><div class="st">${esc(s.title)}</div><div class="smeta">${s.who} · ${esc(s.when)}</div><div class="sw2">${esc(s.why)}</div><div class="sb"><button class="btn sm pri" data-ok="${k}">Approve</button><button class="btn sm" data-no="${k}">Dismiss</button></div></div></div>`).join('') : '<div class="rv-empty">You’re all caught up.</div>')
      : ACT.map((a, k) => `<div class="sg ac">${avatar(a.who)}<div class="sx"><div class="at"><span class="aw">${a.who}</span> ${esc(a.text)}</div><div class="smeta">${esc(a.when)}${a.restore ? ` · <a data-r="${k}">${a.restore === 2 ? 'Restored' : 'Restore'}</a>` : ''}</div></div></div>`).join('');
    rvp.innerHTML = `<div class="grab"></div><div class="seg"><span class="thumb" style="width:calc((100% - 4px)/2);transform:translateX(${i * 100}%)"></span><button data-tab="suggestions">Suggestions</button><button data-tab="activity">Activity</button></div><div class="rv-list">${list}</div>`;
  };
  const preview = s => {
    highlight(s ? s.prev.lbl : null);
    arc.visible = (s && s.prev.arc) || level === 'place';
    if (s && s.prev.ghost && !ghost) { const [x, z] = toXZ(...NEW.kitchen.ll); ghost = dynLabel('ghost', '<span class="ring"></span><span class="gn">Kitchen</span>', 'grow ghost', new THREE.Vector3(x, Math.max(0, ground(x, z)) + 4, z), 'translate(-50%,-22px)'); }
    if (ghost) ghost.el.classList.toggle('in', !!(s && s.prev.ghost));
  };
  const openReview = () => { hideDrop(); rvp.classList.add('on'); rvbtn.classList.add('open'); renderReview(); };
  function closeReview() { rvp.classList.remove('on'); rvbtn.classList.remove('open'); preview(null); }
  rvbtn.onclick = e => { e.stopPropagation(); rvp.classList.contains('on') ? closeReview() : openReview(); };
  rvp.addEventListener('mouseover', e => { const r = e.target.closest('.sg[data-s]'); preview(r ? SUG[+r.dataset.s] : null); });
  rvp.addEventListener('mouseleave', () => preview(null));
  rvp.addEventListener('click', e => {
    const t = e.target.closest('[data-tab],[data-ok],[data-no],[data-r]'); if (!t) return;
    if (t.dataset.tab) { rvTab = t.dataset.tab; preview(null); return renderReview(); }
    if (t.dataset.r) { const a = ACT[+t.dataset.r]; if (a.restore === 1) { a.restore = 2; ACT.unshift({ who: 'You', text: 'restored note ‘Old TTS idea’ in Spotter', when: 'just now' }); renderReview(); } return; }
    const k = +(t.dataset.ok ?? t.dataset.no), s = SUG[k], row = t.closest('.sg'), ok = t.dataset.ok != null;
    if (row.classList.contains('gone')) return;
    row.style.height = row.offsetHeight + 'px'; row.offsetHeight; row.classList.add('gone'); preview(null);
    setTimeout(() => {
      SUG.splice(SUG.indexOf(s), 1); if (ok) { s.apply && s.apply(); ACT.unshift({ who: 'You', text: `approved “${s.title}”`, when: 'just now' }); }
      badge(); renderReview();
    }, 280);
  });
  badge();

  // dismissal: outside clicks and Esc
  document.addEventListener('pointerdown', e => {
    if (sdrop.classList.contains('on') && !e.target.closest('#search,#sdrop')) hideDrop();
    if (rvp.classList.contains('on') && !e.target.closest('#rvpanel,#rvbtn')) closeReview();
  });
  addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (sdrop.classList.contains('on')) { hideDrop(); sInput.blur(); }
    else if (card.classList.contains('on')) closeCard();
    else if (rvp.classList.contains('on')) closeReview();
    else if (document.activeElement === sInput) sInput.blur();
    else return;
    e.stopImmediatePropagation(); e.preventDefault();
  }, true);
  window.brainMap = {
    scene, water, terrain, outer, goRegion, goArea, goPlace, openNote: i => { note = i; renderSheet(); }, up, state: () => ({ level, area, style: { ...style } }),
    reveal, setPreset: applyPreset, setAccent: (p, s) => { if (p) style.primary = p; if (s) style.secondary = s; applyAccent(); }, palette: setPal,
  };
  document.documentElement.dataset.ready = '1';
}
