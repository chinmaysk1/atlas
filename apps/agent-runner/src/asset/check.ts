// Automated part of the STYLE.md self-check (§0 signature element, §6 budgets, §1 palette, §7 orientation
// and scale, CONTRACT material names). The judgement items (does a stranger guess the place, does it read as
// Apple/Mapbox 3D, is it calm) are the agent's own review of the preview, recorded in selfcheck.json.
import { MAT_NAMES, SIGNATURE_NAMES } from '@atlas/world/kit';
import type { GlbData } from './glb';
import { boundsOf } from './render';

export const BUDGET = { tris: 15_000, drawCalls: 18, maxHeight: 40, minHeight: 3 };

/**
 * Custom models are built at one canonical scale whatever the place covers on the map: the web world scales
 * every model to its level's footprint from the model's bounds (UI4). `footprintM` on a job (80 place, 260
 * area) only says which kind of spot it is, never how big to build.
 */
export const CANON = { maxSide: 64, padMin: 40, padMax: 60, areaFootprintM: 150 };
/** An area landmark may be a small campus or ensemble; a place is one building or one small group. */
export const levelOf = (footprintM?: number | null): 'place' | 'area' => (footprintM != null && footprintM >= CANON.areaFootprintM ? 'area' : 'place');

/** The signature element (STYLE.md §0): share of the built surface, required and capped. */
export const SIGNATURE = { min: 0.08, warnBelow: 0.12, max: 0.35 };

const GROUND = new Set(['concrete', 'asphalt', 'paint-white', 'grass', 'turf', 'water', 'sand']);
const PLANT = new Set(['tree-leaf', 'tree-trunk']);
const NEUTRAL = new Set(['white', 'offwhite', 'glass', 'window-lit', 'roof', 'tile']);
const LOUD = new Set(['accent', 'secondary', 'curb-red']);
const SIG = new Set<string>(SIGNATURE_NAMES);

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
  /** White/offwhite/glass/roof share of the built surface without the signature element. */
  neutralShare: number;
  loudShare: number;
  /** Signature materials (sig-*, neon) as a share of the built surface (not ground, not plants). */
  signatureShare: number;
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

/** `footprintM` is the job's map radius (80 place, 260 area); it only picks the kind of spot (see CANON). */
export function checkModel(glb: GlbData, opts: { footprintM?: number | null } = {}): CheckResult {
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
  const ground = sum(GROUND), plant = sum(PLANT), neutral = sum(NEUTRAL), loud = sum(LOUD), sig = sum(SIG);
  const built = 1 - ground - plant;
  const signatureShare = built > 0 ? sig / built : 0;
  // the neutral rule counts the signature element separately, so a strong hero never pushes the building out
  const neutralShare = built - sig > 0 ? neutral / (built - sig) : 0;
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
    signatureShare: Math.round(signatureShare * 1000) / 1000,
    litShare: litShare === null ? null : Math.round(litShare * 1000) / 1000,
    insideOutShare: Math.round(insideOutShare * 1000) / 1000,
  };

  if (!glb.meshes.length || tris === 0) failures.push('the model is empty');
  // §6 budgets
  if (tris > BUDGET.tris) failures.push(`${tris} triangles; a custom model is at most ${BUDGET.tris} (STYLE.md §6)`);
  if (drawCalls > BUDGET.drawCalls) failures.push(`${drawCalls} draw calls (materials); expect at most ${BUDGET.drawCalls} (STYLE.md §6)`);
  // §7 scale and origin
  const level = levelOf(opts.footprintM);
  const maxSide = CANON.maxSide;
  if (Math.max(w, d) > maxSide) failures.push(`footprint ${r1(w)} x ${r1(d)} m is larger than the ${maxSide} m build limit; build at the canonical size (pad ${CANON.padMin}-${CANON.padMax} m, at most ${maxSide} m a side): the map scales the model to its spot (STYLE.md §7)`);
  else if (level === 'area' && Math.max(w, d) < 0.55 * maxSide) warnings.push(`footprint ${r1(w)} x ${r1(d)} m is small for an area landmark; make it a small campus or ensemble of ${CANON.padMin}-${CANON.padMax} m around the hero`);
  else if (level === 'place' && Math.max(w, d) < 0.3 * maxSide) warnings.push(`footprint ${r1(w)} x ${r1(d)} m is small; use a pad of ${CANON.padMin}-${CANON.padMax} m so it reads at district zoom`);
  if (h > BUDGET.maxHeight) failures.push(`height ${r1(h)} m; keep a custom model under ${BUDGET.maxHeight} m`);
  if (h < BUDGET.minHeight) failures.push(`height ${r1(h)} m; it would not read at district zoom (at least ${BUDGET.minHeight} m)`);
  const off = 0.15 * Math.max(w, d, 1);
  if (Math.abs(cx) > off || Math.abs(cz) > off) failures.push(`origin is not at the footprint centre (centre at x ${r1(cx)}, z ${r1(cz)}) (STYLE.md §7)`);
  if (b.min[1] < -0.25 || b.min[1] > 0.6) failures.push(`lowest point is at y ${r1(b.min[1])}; the model must sit on the ground (y = 0)`);
  // §0 signature element: required, and not allowed to take over
  const sigNames = stats.materials.filter((m) => SIG.has(m));
  if (built > 0.02 && signatureShare < SIGNATURE.min) {
    failures.push(
      sigNames.length
        ? `no signature element: signature colors (${sigNames.join(', ')}) are only ${pct(signatureShare)} of the built surface; the hero must be at least ${pct(SIGNATURE.min)}, roughly a fifth of the visible bulk. Make it much bigger (STYLE.md §0)`
        : `no signature element: the model has no sig-* or neon material. Add ONE big literal hero (e.g. a roulette wheel for a casino) in signature colors, at least ${pct(SIGNATURE.min)} of the built surface (STYLE.md §0)`,
    );
  } else if (built > 0.02 && signatureShare < SIGNATURE.warnBelow) warnings.push(`the signature element is only ${pct(signatureShare)} of the built surface; it should be roughly a fifth of the visible bulk, bigger reads better at district zoom`);
  if (signatureShare > SIGNATURE.max) failures.push(`signature colors are ${pct(signatureShare)} of the built surface; at most ${pct(SIGNATURE.max)}: the building stays white/offwhite/glass and only the one hero is bold (STYLE.md §0)`);
  // §1 palette (the signature element is counted separately)
  if (built - sig > 0.05 && neutralShare < 0.7) failures.push(`only ${pct(neutralShare)} of the building (without the signature element) is white/offwhite/glass/roof; aim for 80% (STYLE.md §1)`);
  else if (built - sig > 0.05 && neutralShare < 0.8) warnings.push(`${pct(neutralShare)} of the building (without the signature element) is white/offwhite/glass/roof; STYLE.md asks for 80%`);
  if (loudShare > 0.08) failures.push(`${pct(loudShare)} of the surface is accent/secondary/curb-red; use at most one sparing accent; the bold colors belong to the signature element (STYLE.md §1)`);
  // §3 glass, §7 faces
  if (litShare === null) warnings.push('no glazing at all; most buildings read better with glass bands (STYLE.md §3)');
  else if (litShare < 0.05 || litShare > 0.5) warnings.push(`window-lit is ${pct(litShare)} of the glazing; STYLE.md suggests 15-25% (lit bays at Night)`);
  if (insideOutShare > 0.03) warnings.push(`${pct(insideOutShare)} of the surface has normals pointing inward (dark patches in the map); check winding`);

  return { pass: failures.length === 0, failures: [...new Set(failures)], warnings, stats };
}
