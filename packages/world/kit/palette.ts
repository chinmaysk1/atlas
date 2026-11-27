// Remap asset materials by name for a palette (Day, Golden hour, Dusk, Night).
// Usable by the engine: applyPalette(object, 'night', { primary: '#0a84ff' }).
import * as THREE from 'three';
import materials from '../materials.json';

export type PaletteName = 'day' | 'golden' | 'dusk' | 'night';
export interface Accents {
  primary?: string;
  secondary?: string;
}

type PaletteJson = Record<string, string | Record<string, [string, number]>>;
const base = materials.base as Record<string, { roughness: number; metalness: number }>;
const palettes = materials.palettes as unknown as Record<PaletteName, PaletteJson>;

const cache = new Map<string, THREE.MeshStandardMaterial>();

/** One shared material per name; updated in place when the palette changes. */
export function materialFor(name: string): THREE.MeshStandardMaterial {
  let m = cache.get(name);
  if (!m) {
    const b = base[name] ?? { roughness: 0.8, metalness: 0 };
    m = new THREE.MeshStandardMaterial({ roughness: b.roughness, metalness: b.metalness, vertexColors: true });
    m.name = name;
    cache.set(name, m);
  }
  return m;
}

export function setPalette(palette: PaletteName, accents: Accents = {}) {
  const p = palettes[palette];
  const em = (p.emissive ?? {}) as Record<string, [string, number]>;
  for (const [name, m] of cache) {
    let hex = (p[name] as string | undefined) ?? '#ff00ff';
    if (name === 'accent' && accents.primary) hex = accents.primary;
    if (name === 'secondary' && accents.secondary) hex = accents.secondary;
    m.color.set(hex);
    const e = em[name];
    if (e) {
      m.emissive.set(name === 'accent' && accents.primary ? accents.primary : e[0]);
      m.emissiveIntensity = e[1];
    } else {
      m.emissive.set(0x000000);
      m.emissiveIntensity = 0;
    }
    m.needsUpdate = true;
  }
}

/** Swap every mesh material in `root` for the shared palette material of the same name. */
export function applyPalette(root: THREE.Object3D, palette: PaletteName, accents: Accents = {}) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const old = mesh.material as THREE.Material;
    const name = old.name || 'white';
    mesh.material = materialFor(name);
    mesh.castShadow = !['grass', 'asphalt', 'sand', 'paint-white', 'turf', 'water'].includes(name);
    mesh.receiveShadow = true;
  });
  setPalette(palette, accents);
}
