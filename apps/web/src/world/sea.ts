// The growing island: a local sea level that sits above every peak far from the user's areas and is
// lowered around each area's anchor, with a smooth, slightly irregular falloff. Land shows where the
// ground is above it, so every coastline is a contour of real terrain. The GLSL in terrain.ts mirrors
// these functions; keep the two in step.

export interface Growth {
  x: number;
  z: number;
  /** Radius (m) where the sea is fully back at the top. */
  r: number;
  /** 0..1 animation progress. */
  p: number;
}

/** Max growth centers the shader takes. */
export const MAX_GROWTH = 24;
/** Fraction of the radius that is fully lowered (the core). */
export const CORE = 0.32;
/** Irregularity of the falloff, as a fraction of the radius. */
export const WARP = 0.42;
/** Shape of the sea's rise across the falloff (>1 keeps it low for longer: wider shores). */
export const RISE = 2.2;

const fract = (v: number) => v - Math.floor(v);
function hash(x: number, y: number) {
  // Dave Hoskins' hash12 (no sin, so GPUs and JS agree closely); same as SEA_GLSL
  let a = fract(x * 0.1031), b = fract(y * 0.1031), c = fract(x * 0.1031);
  const d = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += d;
  b += d;
  c += d;
  return fract((a + b) * c);
}
function vnoise(x: number, y: number) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let fx = x - ix, fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}
/** Low-frequency fbm, −0.5..0.5. */
export function warpNoise(x: number, z: number) {
  return vnoise(x / 1500, z / 1500) * 0.55 + vnoise(x / 640 + 7.3, z / 640 + 1.7) * 0.3 + vnoise(x / 260 + 3.1, z / 260 + 9.2) * 0.15 - 0.5;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 0..1: how much the sea is lowered at a point (1 = fully, at the core of an area). */
export function growthAt(x: number, z: number, list: readonly Growth[]) {
  let keep = 1;
  const n = warpNoise(x, z);
  for (const g of list) {
    if (g.p <= 0) continue;
    const d = Math.hypot(x - g.x, z - g.z) + n * g.r * WARP;
    const v = 1 - smoothstep(g.r * CORE, g.r, d);
    keep *= 1 - v * g.p;
  }
  return 1 - keep;
}

/** Local sea level (m) at a point. */
export function seaLevel(x: number, z: number, list: readonly Growth[], top: number) {
  return top * Math.pow(1 - growthAt(x, z, list), RISE);
}

/** GLSL mirror of growthAt / seaLevel. Needs uniforms uGrow[MAX_GROWTH], uNGrow, uTop. */
export const SEA_GLSL = /* glsl */ `
uniform vec4 uGrow[${MAX_GROWTH}];
uniform int uNGrow;
uniform float uTop;
float seaHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float seaNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(seaHash(i), seaHash(i + vec2(1., 0.)), f.x), mix(seaHash(i + vec2(0., 1.)), seaHash(i + vec2(1., 1.)), f.x), f.y);
}
float seaWarp(vec2 xz) {
  return seaNoise(xz / 1500.) * .55 + seaNoise(xz / 640. + vec2(7.3, 1.7)) * .3 + seaNoise(xz / 260. + vec2(3.1, 9.2)) * .15 - .5;
}
float growthAt(vec2 xz) {
  float keep = 1.;
  float n = 2.;
  for (int i = 0; i < ${MAX_GROWTH}; i++) {
    if (i >= uNGrow) break;
    vec4 g = uGrow[i];
    if (g.w <= 0.) continue;
    float d0 = length(xz - g.xy);
    if (d0 > g.z * ${(1 + WARP * 0.5 + 0.01).toFixed(3)}) continue;
    if (n > 1.) n = seaWarp(xz);
    float d = d0 + n * g.z * ${WARP.toFixed(3)};
    float v = 1. - smoothstep(g.z * ${CORE.toFixed(3)}, g.z, d);
    keep *= 1. - v * g.w;
  }
  return 1. - keep;
}
float seaLevel(vec2 xz) {
  return uTop * pow(1. - growthAt(xz), ${RISE.toFixed(2)});
}
`;
