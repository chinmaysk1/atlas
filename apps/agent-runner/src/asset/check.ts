// Automated part of the STYLE.md self-check (§6 budgets, §1 palette, §7 orientation and scale, CONTRACT
// material names). The judgement items (does it read as Apple/Mapbox 3D, is it calm) are the agent's own
// review of the preview, recorded in selfcheck.json.
import { MAT_NAMES } from '@atlas/world/kit';
import type { GlbData } from './glb';
import { boundsOf } from './render';

export const BUDGET = { tris: 15_000, drawCalls: 14, maxHeight: 40, minHeight: 3 };

const GROUND = new Set(['concrete', 'asphalt', 'paint-white', 'grass', 'turf', 'water', 'sand']);
const PLANT = new Set(['tree-leaf', 'tree-trunk']);
const NEUTRAL = new Set(['white', 'offwhite', 'glass', 'window-lit', 'roof', 'tile']);
const LOUD = new Set(['accent', 'secondary', 'curb-red']);

export interface CheckStats {
  tris: number;
  drawCalls: number;
  materials: string[];
  footprint: [number, number];
  height: number;
  center: [number, number];
  minY: number;
  /** Share of surface area per material (0..1). */
  area: Record<string, number>;
  neutralShare: number;
  loudShare: number;
  litShare: number | null;
  insideOutShare: number;
}

export interface CheckResult {
  pass: boolean;
  failures: string[];
  warnings: string[];
  stats: CheckStats;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** `footprintM` is the radius the place reserved on the map (placeholder: 32 m). */
export function checkModel(glb: GlbData, opts: { footprintM: number }): CheckResult {
  const failures: string[] = [];
  const warnings: string[] = [];
  const allowed = new Set<string>(MAT_NAMES);
  const area: Record<string, number> = {};
  let tris = 0, total = 0, insideOut = 0, bad = false;
  for (const m of glb.meshes) {
    if (!allowed.has(m.material)) failures.push(`material "${m.material}" is not in the contract set (CONTRACT.md)`);
    if (m.alphaMode !== 'OPAQUE') failures.push(`material "${m.material}" is transparent; glass must be opaque (STYLE.md §3)`);
    const P = m.positions, N = m.normals;
    for (let i = 0; i < m.indices.length; i += 3) {
      const a = m.indices[i]! * 3, b = m.indices[i + 1]! * 3, c = m.indices[i + 2]! * 3;
      const ux = P[b]! - P[a]!, uy = P[b + 1]! - P[a + 1]!, uz = P[b + 2]! - P[a + 2]!;
      const vx = P[c]! - P[a]!, vy = P[c + 1]! - P[a + 1]!, vz = P[c + 2]! - P[a + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const ar = Math.hypot(nx, ny, nz) / 2;
      if (!Number.isFinite(ar)) bad = true;
      area[m.material] = (area[m.material] ?? 0) + (ar || 0);
      total += ar || 0;
      const sx = N[a]! + N[b]! + N[c]!, sy = N[a + 1]! + N[b + 1]! + N[c + 1]!, sz = N[a + 2]! + N[b + 2]! + N[c + 2]!;
      if (ar > 1e-6 && nx * sx + ny * sy + nz * sz < 0) insideOut += ar;
    }
    tris += m.indices.length / 3;
  }
  if (bad) failures.push('geometry has NaN or infinite positions');
  const share: Record<string, number> = {};
  for (const [k, v] of Object.entries(area)) share[k] = total ? v / total : 0;
  const sum = (set: Set<string>) => Object.entries(share).reduce((s, [k, v]) => s + (set.has(k) ? v : 0), 0);
  const ground = sum(GROUND), plant = sum(PLANT), neutral = sum(NEUTRAL), loud = sum(LOUD);
  const built = 1 - ground - plant;
  const neutralShare = built > 0 ? neutral / built : 0;
  const loudShare = 1 - ground > 0 ? loud / (1 - ground) : 0;
  const glazing = (share['glass'] ?? 0) + (share['window-lit'] ?? 0);
  const litShare = glazing > 0 ? (share['window-lit'] ?? 0) / glazing : null;
  const insideOutShare = total ? insideOut / total : 0;

  const b = boundsOf(glb.meshes);
  const w = b.max[0] - b.min[0], d = b.max[2] - b.min[2], h = b.max[1] - b.min[1];
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const drawCalls = glb.meshes.length;
  const stats: CheckStats = {
    tris,
    drawCalls,
    materials: [...new Set(glb.meshes.map((m) => m.material))].sort(),
    footprint: [r1(w), r1(d)],
    height: r1(b.max[1]),
    center: [r1(cx), r1(cz)],
    minY: Math.round(b.min[1] * 100) / 100,
    area: Object.fromEntries(Object.entries(share).sort(([, x], [, y]) => y - x).map(([k, v]) => [k, Math.round(v * 1000) / 1000])),
    neutralShare: Math.round(neutralShare * 1000) / 1000,
    loudShare: Math.round(loudShare * 1000) / 1000,
    litShare: litShare === null ? null : Math.round(litShare * 1000) / 1000,
    insideOutShare: Math.round(insideOutShare * 1000) / 1000,
  };

  if (!glb.meshes.length || tris === 0) failures.push('the model is empty');
  // §6 budgets
  if (tris > BUDGET.tris) failures.push(`${tris} triangles; a custom model is at most ${BUDGET.tris} (STYLE.md §6)`);
  if (drawCalls > BUDGET.drawCalls) failures.push(`${drawCalls} draw calls (materials); expect at most ${BUDGET.drawCalls} (STYLE.md §6)`);
  // §7 scale and origin
  const maxSide = 2 * opts.footprintM;
  if (Math.max(w, d) > maxSide) failures.push(`footprint ${r1(w)} x ${r1(d)} m is larger than the ${maxSide} m the place reserved`);
  else if (Math.max(w, d) < 0.35 * maxSide) warnings.push(`footprint ${r1(w)} x ${r1(d)} m is small for its ${maxSide} m spot; it may read as tiny at district zoom`);
  if (h > BUDGET.maxHeight) failures.push(`height ${r1(h)} m; keep a custom model under ${BUDGET.maxHeight} m`);
  if (h < BUDGET.minHeight) failures.push(`height ${r1(h)} m; it would not read at district zoom (at least ${BUDGET.minHeight} m)`);
  const off = 0.15 * Math.max(w, d, 1);
  if (Math.abs(cx) > off || Math.abs(cz) > off) failures.push(`origin is not at the footprint centre (centre at x ${r1(cx)}, z ${r1(cz)}) (STYLE.md §7)`);
  if (b.min[1] < -0.25 || b.min[1] > 0.6) failures.push(`lowest point is at y ${r1(b.min[1])}; the model must sit on the ground (y = 0)`);
  // §1 palette
  if (built > 0.05 && neutralShare < 0.7) failures.push(`only ${pct(neutralShare)} of the built surface is white/offwhite/glass/roof; aim for 80% (STYLE.md §1)`);
  else if (built > 0.05 && neutralShare < 0.8) warnings.push(`${pct(neutralShare)} of the built surface is white/offwhite/glass/roof; STYLE.md asks for 80%`);
  if (loudShare > 0.08) failures.push(`${pct(loudShare)} of the surface is accent/secondary/curb-red; use one accent, sparingly (STYLE.md §1)`);
  // §3 glass, §7 faces
  if (litShare === null) warnings.push('no glazing at all; most buildings read better with glass bands (STYLE.md §3)');
  else if (litShare < 0.05 || litShare > 0.5) warnings.push(`window-lit is ${pct(litShare)} of the glazing; STYLE.md suggests 15-25% (lit bays at Night)`);
  if (insideOutShare > 0.03) warnings.push(`${pct(insideOutShare)} of the surface has normals pointing inward (dark patches in the map); check winding`);

  return { pass: failures.length === 0, failures: [...new Set(failures)], warnings, stats };
}
