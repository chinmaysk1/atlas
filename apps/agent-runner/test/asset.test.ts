// Asset build + STYLE.md self-check, offline: the sample spec (a ramen kitchen) passes; broken specs fail
// with the reasons an agent can act on. The preview is a real PNG from the software renderer.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { buildModel } from '../src/asset/build';
import { readGlb } from '../src/asset/glb';
import { PKG_DIR } from '../src/config';
import { buildInChild, readSelfReview } from '../src/jobs/assets';

mkdirSync(join(PKG_DIR, '.work'), { recursive: true }); // models must live inside the package to resolve @atlas/world
const root = mkdtempSync(join(PKG_DIR, '.work', 'test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dirFor = (name: string, model: string) => {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'model.ts'), model);
  return d;
};

describe('asset build + self-check', () => {
  it('the sample spec builds a valid glb, a preview and passes the automated checks', async () => {
    const d = join(root, 'ramen');
    mkdirSync(d, { recursive: true });
    copyFileSync(join(PKG_DIR, 'fixtures/ramen-kitchen/model.ts'), join(d, 'model.ts'));
    writeFileSync(join(d, 'job.json'), JSON.stringify({ address: 'kitchen', footprintM: 32 }));
    const r = await buildModel(d);
    expect(r.failures).toEqual([]);
    expect(r.pass).toBe(true);
    expect(r.stats.tris).toBeLessThanOrEqual(15_000);
    expect(r.stats.drawCalls).toBeLessThanOrEqual(14);
    expect(Math.max(...r.stats.footprint)).toBeLessThanOrEqual(64);
    const glb = readFileSync(r.files.glb);
    expect(glb.subarray(0, 4).toString('latin1')).toBe('glTF');
    const back = await readGlb(glb);
    expect(back.rootName).toBe('kitchen');
    expect(back.meshes.every((m) => m.material.length > 0)).toBe(true);
    const png = PNG.sync.read(readFileSync(r.files.preview));
    expect([png.width, png.height]).toEqual([1280, 480]);
    // not a blank image: the model covers a good part of both views with non-background pixels
    let lit = 0;
    for (let i = 0; i < png.data.length; i += 4) if (png.data[i]! < 200) lit++;
    expect(lit / (png.width * png.height)).toBeGreaterThan(0.01);
  }, 120_000);

  it('fails too big, too tall, off-centre, floating and off-palette models, with reasons', async () => {
    const d = dirFor(
      'bad',
      `import { MeshBuilder, T, box } from '@atlas/world/kit';
export default function build() {
  const b = new MeshBuilder();
  b.add('accent', box(90, 50, 40, 0.2, 2), T(30, 2, 0));
  return b.build('bad');
}`,
    );
    const r = await buildModel(d, { footprintM: 32 });
    expect(r.pass).toBe(false);
    const all = r.failures.join('\n');
    expect(all).toMatch(/larger than the 64 m/);
    expect(all).toMatch(/height 50 m/);
    expect(all).toMatch(/origin is not at the footprint centre/);
    expect(all).toMatch(/lowest point/);
    expect(all).toMatch(/accent\/secondary\/curb-red/);
  }, 120_000);

  it('reports a model that throws or returns nothing, without crashing the runner (child process)', async () => {
    const d = dirFor('throws', `export default function build() { throw new Error('oops'); }`);
    const r = await buildInChild(d);
    expect(r?.pass).toBe(false);
    expect(r?.failures[0]).toMatch(/model.ts threw: oops/);
    const d2 = dirFor('missing', `export const x = 1;`);
    expect((await buildInChild(d2))?.failures[0]).toMatch(/export default function build/);
  }, 120_000);

  it('the self-review must answer all ten STYLE.md §8 items with yes', () => {
    const d = join(root, 'review');
    mkdirSync(d, { recursive: true });
    expect(readSelfReview(d).problem).toMatch(/missing/);
    const items = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, ok: true }));
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ items: items.slice(0, 9) }));
    expect(readSelfReview(d).problem).toMatch(/item 10/);
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ items: items.map((x) => (x.n === 4 ? { ...x, ok: false, note: 'two accents' } : x)) }));
    expect(readSelfReview(d).problem).toMatch(/4 \(two accents\)/);
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ items }));
    expect(readSelfReview(d).ok).toBe(true);
  });
});
