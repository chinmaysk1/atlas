// Light fog of war: a set of soft, noisy clearings blended in the terrain (and tree) shaders.
import * as THREE from 'three';

export const MAX_CLEARINGS = 16;

export const fogUniforms = {
  uClr: { value: Array.from({ length: MAX_CLEARINGS }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uNClr: { value: 0 },
  uHaze: { value: new THREE.Color('#f1f3f4') },
  uFogAmt: { value: 0.85 },
  uTime: { value: 0 },
};

/** GLSL: fwReveal(xz) = 1 inside revealed land, 0 in the fog, with feathered noisy edges. */
export const FOG_GLSL = /* glsl */ `
uniform vec4 uClr[${MAX_CLEARINGS}];
uniform int uNClr;
uniform vec3 uHaze;
uniform float uFogAmt;
uniform float uTime;
float fwh(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float fwn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(fwh(i), fwh(i + vec2(1, 0)), f.x), mix(fwh(i + vec2(0, 1)), fwh(i + 1.), f.x), f.y); }
float fwb(vec2 p){ return fwn(p) * .55 + fwn(p * 2.03 + 7.1) * .3 + fwn(p * 4.1 + 3.3) * .15; }
float fwReveal(vec2 xz){
  float n = (fwb(xz / 520.) - .5) * 560. + (fwb(xz / 140. + 11.) - .5) * 140.;
  float r = 0.;
  for (int i = 0; i < ${MAX_CLEARINGS}; i++) {
    if (i >= uNClr) break;
    vec4 c = uClr[i];
    if (c.z < 1.) continue;
    float d = length(xz - c.xy) + n * c.w;
    float feather = clamp(c.z * .28, 120., 480.);
    r = max(r, 1. - smoothstep(c.z - feather, c.z + feather * .6, d));
  }
  return r;
}
/** Muted look for unrevealed land: about 30% desaturated with a faint haze. */
vec3 fwMute(vec3 col, vec2 xz, float amt){
  float l = dot(col, vec3(.3, .59, .11));
  vec3 w = mix(col, vec3(l), .36);
  w = mix(w, uHaze, .2);
  w += (fwb(xz / 1800. + vec2(uTime * .004, 0.)) - .5) * .025;
  return mix(col, w, amt);
}
`;

/** Adds the fog of war to a built-in material (used for trees). */
export function fogify<T extends THREE.Material>(mat: T): T {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, fogUniforms);
    sh.vertexShader =
      'varying vec3 vFW;\n' +
      sh.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 fwp = vec4(transformed, 1.);
        #ifdef USE_INSTANCING
        fwp = instanceMatrix * fwp;
        #endif
        vFW = (modelMatrix * fwp).xyz;`,
      );
    sh.fragmentShader =
      'varying vec3 vFW;\n' +
      FOG_GLSL +
      sh.fragmentShader.replace(
        '#include <opaque_fragment>',
        `#include <opaque_fragment>
        gl_FragColor.rgb = fwMute(gl_FragColor.rgb, vFW.xz, (1. - fwReveal(vFW.xz)) * uFogAmt);`,
      );
  };
  return mat;
}

export interface Clearing {
  x: number;
  z: number;
  r: number;
  prog: number;
}

export class Clearings {
  list: Clearing[] = [];
  add(x: number, z: number, r: number, prog = 1): Clearing {
    const c = { x, z, r, prog };
    this.list.push(c);
    this.sync();
    return c;
  }
  sync() {
    const l = this.list.slice(-MAX_CLEARINGS);
    l.forEach((c, i) => fogUniforms.uClr.value[i]!.set(c.x, c.z, c.r * c.prog, Math.min(1, c.prog * 3)));
    fogUniforms.uNClr.value = l.length;
  }
  /** 0..1 how revealed a point is (CPU mirror of the shader, without noise). */
  revealAt(x: number, z: number, pad = 0): number {
    let r = 0;
    for (const c of this.list) {
      const d = Math.hypot(x - c.x, z - c.z);
      const R = c.r * c.prog + pad;
      r = Math.max(r, d < R * 0.85 ? 1 : d < R ? (R - d) / (R * 0.15) : 0);
    }
    return r;
  }
}
