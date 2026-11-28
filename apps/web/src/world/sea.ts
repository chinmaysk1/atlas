// The growing island's sea level lives in @atlas/core/placement (shared with the server's placement);
// this file keeps the GLSL mirror the terrain shader uses. Keep the two in step.
import { CORE, MAX_GROWTH, RISE, WARP } from '@atlas/core/placement';
export { CORE, MAX_GROWTH, RISE, WARP, growthAt, seaLevel, warpNoise, type Growth } from '@atlas/core/placement';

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
