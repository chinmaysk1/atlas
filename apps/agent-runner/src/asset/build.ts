// Builds a custom model from code: <dir>/model.ts (default export returns a THREE.Group made with the kit
// helpers) → model.glb (the kit's export pipeline) → preview.png → check.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type * as THREE from 'three';
import { toGlb } from '@atlas/world/glb';
import { checkModel, type CheckResult } from './check';

/** A job without `spec.footprintM` (old jobs) is a single place. */
export const DEFAULT_FOOTPRINT_M = 80;
import { readGlb } from './glb';
import { renderPreview } from './render';

export interface BuildReport extends CheckResult {
  glbBytes: number;
  files: { glb: string; preview: string; check: string };
}

export interface JobFile {
  jobId?: string;
  name?: string;
  address?: string;
  footprintM?: number;
}

export function readJobFile(dir: string): JobFile {
  const f = join(dir, 'job.json');
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as JobFile) : {};
}

export async function buildModel(dir: string, opts: { footprintM?: number; name?: string } = {}): Promise<BuildReport> {
  const job = readJobFile(dir);
  const footprintM = opts.footprintM ?? job.footprintM ?? DEFAULT_FOOTPRINT_M;
  const name = opts.name ?? job.address ?? 'custom-model';
  const files = { glb: join(dir, 'model.glb'), preview: join(dir, 'preview.png'), check: join(dir, 'check.json') };
  const fail = (msg: string): BuildReport => {
    const r: BuildReport = {
      pass: false,
      failures: [msg],
      warnings: [],
      stats: { tris: 0, drawCalls: 0, materials: [], footprint: [0, 0], height: 0, center: [0, 0], minY: 0, area: {}, neutralShare: 0, loudShare: 0, signatureShare: 0, litShare: null, insideOutShare: 0 },
      glbBytes: 0,
      files,
    };
    writeFileSync(files.check, JSON.stringify(r, null, 2) + '\n');
    return r;
  };

  const src = join(dir, 'model.ts');
  if (!existsSync(src)) return fail('model.ts is missing');
  let group: THREE.Group;
  try {
    const mod = (await import(`${pathToFileURL(src).href}?v=${Date.now()}`)) as { default?: () => unknown; build?: () => unknown };
    const fn = mod.default ?? mod.build;
    if (typeof fn !== 'function') return fail('model.ts must `export default function build()` returning b.build(...)');
    const g = (await fn()) as THREE.Group;
    if (!g || !(g as { isObject3D?: boolean }).isObject3D) return fail('build() did not return a THREE.Group (use MeshBuilder.build(name))');
    group = g;
  } catch (e) {
    return fail(`model.ts threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 600));
  }
  group.name = name;
  const bytes = await toGlb(group);
  writeFileSync(files.glb, bytes);
  const glb = await readGlb(bytes);
  writeFileSync(files.preview, renderPreview(glb.meshes));
  const r: BuildReport = { ...checkModel(glb, { footprintM }), glbBytes: bytes.byteLength, files };
  writeFileSync(files.check, JSON.stringify(r, null, 2) + '\n');
  return r;
}

export function formatReport(r: BuildReport): string {
  const s = r.stats;
  const lines = [
    r.pass ? 'PASS: automated STYLE.md checks' : 'FAIL: automated STYLE.md checks',
    `  ${s.tris} tris, ${s.drawCalls} draw calls, footprint ${s.footprint[0]} x ${s.footprint[1]} m, height ${s.height} m, ${(r.glbBytes / 1024).toFixed(0)} KB`,
    `  materials: ${s.materials.join(', ')}`,
    `  signature (sig-*, neon) ${Math.round(s.signatureShare * 100)}% of the built surface (needs 8-35%), building neutral ${Math.round(s.neutralShare * 100)}%, accent/loud ${Math.round(s.loudShare * 100)}%, lit glazing ${s.litShare === null ? 'n/a' : Math.round(s.litShare * 100) + '%'}`,
    ...r.failures.map((f) => `  - FAIL ${f}`),
    ...r.warnings.map((w) => `  - warn ${w}`),
    `  preview: ${r.files.preview}`,
  ];
  return lines.join('\n');
}
