// Headless preview renderer: a small software rasterizer in plain TypeScript (z-buffer, per-pixel
// lighting, a sun shadow map, 2x supersampling), written to PNG with pngjs. No GPU, no browser, no native
// code, so it runs the same on the ARM VM as anywhere else. It approximates the viewer's Day look
// (CONTRACT.md "Rendering notes"): hemisphere sky/ground light, one sun from behind-left, neutral tone
// mapping. Two views side by side: district (45° tilt) and close-up.
import { PNG } from 'pngjs';
import type { MeshData } from './glb';

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const linearToSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const hex = (h: string): V3 => [1, 3, 5].map((i) => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255)) as V3;

const SKY = hex('#f2f6fb');
const GROUND = hex('#d9d4c8');
const TERRAIN = hex('#e6e4dc');
const BG_TOP = [0xe6, 0xee, 0xf6];
const BG_BOTTOM = [0xf6, 0xf8, 0xfa];
const SUN = norm([-0.65, 1, -0.25]);

/** Khronos PBR Neutral tone mapping (three's NeutralToneMapping). */
function neutral(c: V3): V3 {
  const start = 0.8 - 0.04;
  const desat = 0.15;
  const x = Math.min(c[0], c[1], c[2]);
  const off = x < 0.08 ? x - 6.25 * x * x : 0.04;
  let r = c[0] - off, g = c[1] - off, b = c[2] - off;
  const peak = Math.max(r, g, b);
  if (peak < start) return [r, g, b];
  const d = 1 - start;
  const np = 1 - (d * d) / (peak + d - start);
  r *= np / peak; g *= np / peak; b *= np / peak;
  const t = 1 - 1 / (desat * (peak - np) + 1);
  return [r + (np - r) * t, g + (np - g) * t, b + (np - b) * t];
}

interface Tri {
  p: [V3, V3, V3];
  n: [V3, V3, V3];
  ao: [number, number, number];
  color: V3;
  emissive: number;
}

export interface Bounds {
  min: V3;
  max: V3;
}

export function boundsOf(meshes: MeshData[]): Bounds {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes)
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const v = m.positions[i + k]!;
        if (v < min[k]!) min[k] = v;
        if (v > max[k]!) max[k] = v;
      }
  return { min, max };
}

function trisOf(meshes: MeshData[]): Tri[] {
  const out: Tri[] = [];
  for (const m of meshes) {
    const P = m.positions, N = m.normals;
    const emissive = m.material === 'window-lit' ? 0.12 : m.material === 'screen' ? 0.05 : m.material === 'neon' ? 0.18 : 0;
    for (let i = 0; i < m.indices.length; i += 3) {
      const ids = [m.indices[i]!, m.indices[i + 1]!, m.indices[i + 2]!];
      out.push({
        p: ids.map((v) => [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!]) as [V3, V3, V3],
        n: ids.map((v) => [N[v * 3]!, N[v * 3 + 1]!, N[v * 3 + 2]!]) as [V3, V3, V3],
        ao: ids.map((v) => m.ao[v]!) as [number, number, number],
        color: m.color,
        emissive,
      });
    }
  }
  return out;
}

interface Camera {
  eye: V3;
  target: V3;
  fovY: number;
}

/** Orthographic depth map from the sun. */
function shadowMap(tris: Tri[], b: Bounds, size: number) {
  const fwd = norm([-SUN[0], -SUN[1], -SUN[2]]);
  const right = norm(cross(fwd, [0, 1, 0]));
  const up = cross(right, fwd);
  const c: V3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const ext = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 0.75 + 5;
  const depth = new Float32Array(size * size).fill(Infinity);
  const proj = (p: V3): V3 => {
    const d = sub(p, c);
    return [((dot(d, right) / ext) * 0.5 + 0.5) * size, ((-dot(d, up) / ext) * 0.5 + 0.5) * size, dot(d, fwd)];
  };
  for (const t of tris) {
    if (t.p[0][1] < 0 && t.p[1][1] < 0 && t.p[2][1] < 0) continue; // the ground pad casts nothing
    const [a, bb, cc] = t.p.map(proj) as [V3, V3, V3];
    raster(a, bb, cc, size, size, (x, y, w0, w1, w2) => {
      const z = a[2] * w0 + bb[2] * w1 + cc[2] * w2;
      const k = y * size + x;
      if (z < depth[k]!) depth[k] = z;
    });
  }
  const bias = ext * 0.004;
  return (p: V3): number => {
    const q = proj(p);
    let lit = 0;
    // 3x3 PCF for soft edges
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const x = Math.floor(q[0]) + dx, y = Math.floor(q[1]) + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) {
          lit++;
          continue;
        }
        if (q[2] - bias <= depth[y * size + x]!) lit++;
      }
    return lit / 9;
  };
}

/** Calls fn for every pixel centre inside the screen-space triangle (barycentrics w0..w2). */
function raster(a: V3, b: V3, c: V3, W: number, H: number, fn: (x: number, y: number, w0: number, w1: number, w2: number) => void) {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-9) return;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
  const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      fn(x, y, w0, w1, w2);
    }
  }
}

function renderView(tris: Tri[], cam: Camera, W: number, H: number, lit: (p: V3) => number): Float32Array {
  const fwd = norm(sub(cam.target, cam.eye));
  const right = norm(cross(fwd, [0, 1, 0]));
  const up = cross(right, fwd);
  const f = 1 / Math.tan(cam.fovY / 2);
  const aspect = W / H;
  const near = 0.1;
  const rgb = new Float32Array(W * H * 3);
  const zbuf = new Float32Array(W * H).fill(Infinity);
  // sky gradient, and the ground plane (y = 0) ray-cast per pixel so it has shadows and fades into haze
  const groundLight = TERRAIN.map((c, i) => c * (0.55 * SKY[i]! + 0.22)) as V3;
  const sunLight = TERRAIN.map((c) => c * 0.95 * SUN[1]) as V3;
  const reach = cam.eye[1] * 14;
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    const sy = -((y + 0.5) / H - 0.5) * 2 / f;
    for (let x = 0; x < W; x++) {
      const k = y * W + x;
      const bg = [0, 1, 2].map((i) => srgbToLinear((BG_TOP[i]! + (BG_BOTTOM[i]! - BG_TOP[i]!) * t) / 255));
      const sx = ((x + 0.5) / W - 0.5) * 2 * (aspect / f);
      const dir: V3 = [fwd[0] + right[0] * sx + up[0] * sy, fwd[1] + right[1] * sx + up[1] * sy, fwd[2] + right[2] * sx + up[2] * sy];
      if (dir[1] < -1e-4) {
        const tt = (-0.02 - cam.eye[1]) / dir[1];
        const P: V3 = [cam.eye[0] + dir[0] * tt, -0.02, cam.eye[2] + dir[2] * tt];
        const dist = Math.hypot(P[0] - cam.target[0], P[2] - cam.target[2]);
        const haze = Math.min(1, Math.max(0, (dist - reach * 0.35) / (reach * 0.65)));
        const sh = lit(P);
        zbuf[k] = tt; // depth along fwd = tt * dot(dir, fwd) = tt (dir has unit fwd component)
        for (let i = 0; i < 3; i++) rgb[k * 3 + i] = (groundLight[i]! + sunLight[i]! * sh) * (1 - haze) + bg[i]! * haze;
      } else for (let i = 0; i < 3; i++) rgb[k * 3 + i] = bg[i]!;
    }
  }
  const proj = (p: V3): V3 | null => {
    const d = sub(p, cam.eye);
    const z = dot(d, fwd);
    if (z < near) return null;
    return [((dot(d, right) * f) / (z * aspect)) * 0.5 * W + W / 2, (-(dot(d, up) * f) / z) * 0.5 * H + H / 2, z];
  };
  for (const tri of tris) {
    const s = tri.p.map(proj);
    if (!s[0] || !s[1] || !s[2]) continue;
    const [a, b, c] = s as [V3, V3, V3];
    const iz = [1 / a[2], 1 / b[2], 1 / c[2]] as const;
    raster(a, b, c, W, H, (x, y, w0, w1, w2) => {
      // perspective-correct barycentrics
      const q0 = w0 * iz[0], q1 = w1 * iz[1], q2 = w2 * iz[2];
      const qs = q0 + q1 + q2;
      const z = 1 / qs;
      const k = y * W + x;
      if (z >= zbuf[k]!) return;
      zbuf[k] = z;
      const u0 = q0 / qs, u1 = q1 / qs, u2 = q2 / qs;
      const P: V3 = [0, 1, 2].map((i) => tri.p[0][i]! * u0 + tri.p[1][i]! * u1 + tri.p[2][i]! * u2) as V3;
      let n: V3 = norm([0, 1, 2].map((i) => tri.n[0][i]! * u0 + tri.n[1][i]! * u1 + tri.n[2][i]! * u2) as V3);
      // light the side facing the camera (two-sided, like the viewer's flat decals)
      if (dot(n, sub(cam.eye, P)) < 0) n = [-n[0], -n[1], -n[2]];
      const ao = tri.ao[0] * u0 + tri.ao[1] * u1 + tri.ao[2] * u2;
      const ndl = Math.max(0, dot(n, SUN));
      const sh = ndl > 0 ? lit(P) : 0;
      const hemiT = 0.5 * (n[1] + 1);
      for (let i = 0; i < 3; i++) {
        const hemi = GROUND[i]! + (SKY[i]! - GROUND[i]!) * hemiT;
        const light = 0.95 * ndl * sh + 0.55 * hemi + 0.22;
        rgb[k * 3 + i] = tri.color[i]! * ao * light + tri.emissive;
      }
    });
  }
  return rgb;
}

export interface PreviewOptions {
  /** Output size of each view (two views side by side). */
  width?: number;
  height?: number;
  supersample?: number;
}

/** Renders the district and close-up views into one PNG. */
export function renderPreview(meshes: MeshData[], opts: PreviewOptions = {}): Buffer {
  const VW = opts.width ?? 640, VH = opts.height ?? 480, SS = opts.supersample ?? 2;
  const W = VW * SS, H = VH * SS;
  const b = boundsOf(meshes);
  const tris = trisOf(meshes);
  const lit = shadowMap(tris, b, 1024);
  const c: V3 = [(b.min[0] + b.max[0]) / 2, b.min[1] + (b.max[1] - b.min[1]) * 0.35, (b.min[2] + b.max[2]) / 2];
  const R = Math.max(4, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2);
  const fovY = (35 * Math.PI) / 180;
  const dist = (R / Math.sin(fovY / 2)) * 1.05;
  const at = (pitchDeg: number, yawDeg: number, k: number): Camera => {
    const p = (pitchDeg * Math.PI) / 180, yw = (yawDeg * Math.PI) / 180;
    return { eye: [c[0] + Math.sin(yw) * Math.cos(p) * dist * k, c[1] + Math.sin(p) * dist * k, c[2] + Math.cos(yw) * Math.cos(p) * dist * k], target: c, fovY };
  };
  const views = [renderView(tris, at(45, 30, 1), W, H, lit), renderView(tris, at(22, -35, 0.78), W, H, lit)];
  const png = new PNG({ width: VW * 2, height: VH });
  const exposure = 0.95;
  views.forEach((rgb, vi) => {
    for (let y = 0; y < VH; y++)
      for (let x = 0; x < VW; x++) {
        const acc: V3 = [0, 0, 0];
        for (let sy = 0; sy < SS; sy++)
          for (let sx = 0; sx < SS; sx++) {
            const k = ((y * SS + sy) * W + (x * SS + sx)) * 3;
            const t = neutral([rgb[k]! * exposure, rgb[k + 1]! * exposure, rgb[k + 2]! * exposure]);
            for (let i = 0; i < 3; i++) acc[i] = acc[i]! + linearToSrgb(Math.min(1, Math.max(0, t[i]!)));
          }
        const o = (y * VW * 2 + vi * VW + x) * 4;
        for (let i = 0; i < 3; i++) png.data[o + i] = Math.round((acc[i]! / (SS * SS)) * 255);
        png.data[o + 3] = 255;
      }
  });
  return PNG.sync.write(png);
}
