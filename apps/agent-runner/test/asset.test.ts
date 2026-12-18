// Asset build + STYLE.md self-check, offline: the sample specs (a ramen kitchen with a giant bowl, a casino with
// a giant roulette wheel) pass; broken specs fail with the reasons an agent can act on (no signature element,
// signature share limits, canonical build size whatever footprintM says). The preview is a real PNG from the
// software renderer.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import { buildModel } from '../src/asset/build';
import { readGlb } from '../src/asset/glb';
import { PKG_DIR } from '../src/config';
import { SIGNATURE } from '../src/asset/check';
import { aboutPlace, buildInChild, readSelfReview } from '../src/jobs/assets';

mkdirSync(join(PKG_DIR, '.work'), { recursive: true }); // models must live inside the package to resolve @atlas/world
const root = mkdtempSync(join(PKG_DIR, '.work', 'test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dirFor = (name: string, model: string) => {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'model.ts'), model);
  return d;
};

/** A white hall (always built) plus extra pieces; `extra` is the body of the interesting part. */
const hall = (extra: string, imports = '') =>
  `import { MeshBuilder, T, box, cyl, sphere${imports} } from '@atlas/world/kit';
export default function build() {
  const b = new MeshBuilder();
  b.add('concrete', box(50, 0.16, 40, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('white', box(26, 8, 12, 0.25, 2), T(0, 0.16, -8));
  b.add('glass', box(24, 2.4, 12.2), T(0, 1.2, -8));
  b.add('window-lit', box(4, 2.4, 12.3), T(6, 4.6, -8));
  ${extra}
  return b.build('m');
}`;

describe('asset build + self-check', () => {
  it('the sample spec builds a valid glb, a preview and passes the automated checks', async () => {
    const d = join(root, 'ramen');
    mkdirSync(d, { recursive: true });
    copyFileSync(join(PKG_DIR, 'fixtures/ramen-kitchen/model.ts'), join(d, 'model.ts'));
    writeFileSync(join(d, 'job.json'), JSON.stringify({ address: 'kitchen', footprintM: 80 }));
    const r = await buildModel(d);
    expect(r.failures).toEqual([]);
    expect(r.pass).toBe(true);
    expect(r.stats.tris).toBeLessThanOrEqual(15_000);
    expect(r.stats.drawCalls).toBeLessThanOrEqual(18);
    expect(Math.max(...r.stats.footprint)).toBeLessThanOrEqual(64);
    expect(r.stats.signatureShare).toBeGreaterThanOrEqual(SIGNATURE.min); // the giant red ramen bowl
    expect(r.stats.signatureShare).toBeLessThanOrEqual(SIGNATURE.max);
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

  it('the test casino (a giant roulette wheel on a white hall) passes with its signature in red, black, green and gold', async () => {
    const d = join(root, 'casino');
    mkdirSync(d, { recursive: true });
    copyFileSync(join(PKG_DIR, 'fixtures/casino/model.ts'), join(d, 'model.ts'));
    const r = await buildModel(d, { footprintM: 80, name: 'casino' });
    expect(r.failures).toEqual([]);
    expect(r.pass).toBe(true);
    for (const m of ['sig-red', 'sig-black', 'sig-green', 'sig-gold']) expect(r.stats.materials).toContain(m);
    expect(r.stats.signatureShare).toBeGreaterThan(0.2); // a strong hero still passes...
    expect(r.stats.signatureShare).toBeLessThanOrEqual(SIGNATURE.max);
    expect(r.stats.neutralShare).toBeGreaterThan(0.7); // ...because the neutral rule counts the hero separately
    expect(r.warnings.join('\n')).not.toMatch(/signature/);
  }, 120_000);

  it('a plain white box fails for "no signature element"; a tiny splash of color fails with the share; a hero that takes over fails too', async () => {
    const plain = await buildModel(dirFor('plain', hall('')), { footprintM: 80 });
    expect(plain.pass).toBe(false);
    expect(plain.failures.join('\n')).toMatch(/no signature element: the model has no sig-\* or neon material/);
    expect(plain.stats.signatureShare).toBe(0);

    // an accent stripe (the old way) does not count as a signature
    const accent = await buildModel(dirFor('accent-only', hall(`b.add('accent', box(8, 3, 3, 0.2, 2), T(0, 0.16, 8));`)), { footprintM: 80 });
    expect(accent.failures.join('\n')).toMatch(/no signature element/);

    const tiny = await buildModel(dirFor('tiny', hall(`b.add('sig-red', cyl(0.8, 0.8, 1.2, 12), T(0, 0.16, 8));`)), { footprintM: 80 });
    expect(tiny.pass).toBe(false);
    expect(tiny.failures.join('\n')).toMatch(/no signature element: signature colors \(sig-red\) are only \d+% of the built surface; the hero must be at least 8%/);

    // a hero of about a fifth of the visible bulk passes
    const ok = await buildModel(dirFor('ok-hero', hall(`b.add('sig-red', cyl(5, 5, 1, 48), T(0, 0.16, 9)); b.add('sig-gold', sphere(2.2, 2), T(0, 3.4, 9));`)), { footprintM: 80 });
    expect(ok.failures).toEqual([]);
    expect(ok.stats.signatureShare).toBeGreaterThanOrEqual(SIGNATURE.min);

    // the whole building painted in the hero color is not a hero any more
    const over = await buildModel(dirFor('over', hall(`b.add('sig-red', box(30, 12, 20, 0.3, 2), T(0, 0.16, 6));`)), { footprintM: 80 });
    expect(over.pass).toBe(false);
    expect(over.failures.join('\n')).toMatch(/signature colors are \d+% of the built surface; at most 35%/);
  }, 180_000);

  it('builds at the canonical size whatever footprintM says: 64 m max for a 260 m area too, and it is not asked to be 520 m', async () => {
    const hero = `b.add('sig-green', cyl(6, 6, 1, 48), T(0, 0.16, 9)); b.add('sig-gold', sphere(2.5, 2), T(0, 3.7, 9));`;
    // 60 m ensemble: fine for an area (footprintM 260) and for a place (80)
    const wide = (imports = '') => hall(`b.add('concrete', box(60, 0.16, 56, 0.05, 1), T(0, 0.02, 2), { ao: 'flat' }); ${hero}`, imports);
    const area = await buildModel(dirFor('area-ok', wide()), { footprintM: 260 });
    expect(area.failures).toEqual([]);
    expect(Math.max(...area.stats.footprint)).toBeLessThanOrEqual(64);
    const place = await buildModel(dirFor('place-ok', wide()), { footprintM: 80 });
    expect(place.failures).toEqual([]);
    // a 70 m model is too big even for a 260 m area; the reason names the canonical size
    const big = await buildModel(dirFor('area-big', hall(`b.add('concrete', box(70, 0.16, 50, 0.05, 1), T(0, 0.02, 2), { ao: 'flat' }); ${hero}`)), { footprintM: 260 });
    expect(big.pass).toBe(false);
    expect(big.failures.join('\n')).toMatch(/larger than the 64 m build limit; build at the canonical size \(pad 40-60 m/);
    // a single place built small only warns; an area landmark built small warns about being too small for an area
    const smallSrc = `import { MeshBuilder, T, box, cyl, sphere } from '@atlas/world/kit';
export default function build() {
  const b = new MeshBuilder();
  b.add('concrete', box(24, 0.16, 20, 0.05, 1), T(0, 0, 0), { ao: 'flat' });
  b.add('white', box(14, 8, 8, 0.25, 2), T(0, 0.16, -4));
  b.add('glass', box(12, 2.4, 8.2), T(0, 1.2, -4));
  b.add('sig-green', cyl(3.5, 3.5, 1, 48), T(0, 0.16, 6));
  b.add('sig-gold', sphere(1.6, 2), T(0, 2.8, 6));
  return b.build('m');
}`;
    const small = await buildModel(dirFor('small-place', smallSrc), { footprintM: 80 });
    expect(small.failures.join('\n')).not.toMatch(/larger|small/);
    const smallArea = await buildModel(join(root, 'small-place'), { footprintM: 260 });
    expect(smallArea.warnings.join('\n')).toMatch(/small for an area landmark/);
  }, 240_000);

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
    expect(all).toMatch(/larger than the 64 m build limit/);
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

  it('the self-review must answer all twelve STYLE.md §8 items with yes', () => {
    const d = join(root, 'review');
    mkdirSync(d, { recursive: true });
    expect(readSelfReview(d).problem).toMatch(/missing/);
    const purpose = { means: 'a ramen kitchen', evidence: 'the name', heroFits: true };
    const items = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, ok: true }));
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ purpose, items: items.slice(0, 10) }));
    expect(readSelfReview(d).problem).toMatch(/item 11/);
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ purpose, items: items.map((x) => (x.n === 1 ? { ...x, ok: false, note: 'a stranger would not guess' } : x)) }));
    expect(readSelfReview(d).problem).toMatch(/1 \(a stranger would not guess\)/);
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ purpose, items: items.map((x) => (x.n === 4 ? { ...x, ok: false, note: 'two accents' } : x)) }));
    expect(readSelfReview(d).problem).toMatch(/4 \(two accents\)/);
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ items, purpose }));
    expect(readSelfReview(d).ok).toBe(true);
    // the model must show what the place is for (an audio app called Sample Deck became a deck of cards)
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ items }));
    expect(readSelfReview(d).problem).toMatch(/no "purpose"/);
    writeFileSync(join(d, 'selfcheck.json'), JSON.stringify({ items, purpose: { ...purpose, heroFits: false } }));
    expect(readSelfReview(d).problem).toMatch(/hero does not show/);
    expect(aboutPlace({ locations: [{ value: 'C:/x', label: 'source' }], links: [{ reason: 'the app', other: { title: 'Sample Deck', where: 'Music › Production' } }] })).toEqual(['- lives at: source: C:/x', '- linked to: Sample Deck (in Music › Production): the app']);
  });
});
