// UI round 4, world side (docs/UI4-BRIEF.md), production build behind the real server, desktop Chromium
// and Firefox: every zoom gesture goes to the map, always-on arcs, drag-to-link onto an off-screen place
// through an edge chip, drag-move a place, sizes by level, island styles, focusItem.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };

async function openMap(page: Page) {
  await page.goto('/?atlasdebug');
  await expect(page.locator('form, .map')).toBeVisible(T);
  if (await page.getByRole('heading', { name: 'Create your account' }).isVisible()) {
    await page.getByLabel('Setup code').fill(readFileSync(codeFile, 'utf8').trim());
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password', { exact: true }).fill(PASS);
    await page.getByLabel('Confirm password').fill(PASS);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else if (await page.getByRole('heading', { name: 'Atlas' }).isVisible()) {
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;
const W = <R, P>(page: Page, fn: (w: A, p: P) => R, p?: P) => page.evaluate(([src, arg]) => new Function('w', 'p', `return (${src})(w, p)`)((window as A).__atlas, arg), [fn.toString(), p] as const) as Promise<Awaited<R>>;
const idOf = (page: Page, name: string) => W(page, (w, n: string) => [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id ?? null, name);
async function fly(page: Page, to: string) {
  const id = to === 'region' ? 'region' : await idOf(page, to);
  await W(page, (w, i: string) => w.flyTo(i, 500), id);
  await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
  await page.waitForTimeout(700);
}

const desktop = (name: string) => name === 'desktop' || name === 'firefox';

test.describe('ui4 world', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!desktop(info.project.name), 'desktop flows (the phone layout is covered by the shots)'));
  test.setTimeout(300_000);

  test('every zoom gesture goes to the map, never the page', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await fly(page, 'Projects');
    const sheet = page.locator('.msheet[aria-label="Spotter"]');
    await expect(sheet).toBeVisible(T);
    const zoom0 = await page.evaluate(() => [window.devicePixelRatio, window.visualViewport?.scale ?? 1]);
    // ctrl+wheel (trackpad pinch) over a sheet zooms the map in
    const b = (await sheet.locator('.sh-head').boundingBox())!;
    const d0 = await W(page, (w) => w.rig.dist);
    await page.mouse.move(b.x + 20, b.y + 8);
    await page.keyboard.down('Control');
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -40);
    await page.keyboard.up('Control');
    await page.waitForTimeout(500);
    const d1 = await W(page, (w) => w.rig.dist);
    expect(d1).toBeLessThan(d0 * 0.9);
    expect(await page.evaluate(() => [window.devicePixelRatio, window.visualViewport?.scale ?? 1])).toEqual(zoom0);
    // a plain wheel over a label zooms the map in
    await fly(page, 'region');
    const lbl = page.locator('.lbl.area:not(.hide)').first();
    await expect(lbl).toBeVisible(T);
    const lb = (await lbl.boundingBox())!;
    await page.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2);
    const d2 = await W(page, (w) => w.rig.dist);
    for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -100);
    await page.waitForTimeout(700);
    expect(await W(page, (w) => w.rig.dist)).toBeLessThan(d2 * 0.9);
    expect(errors).toEqual([]);
  });
});

test.describe('ui4 world arcs', () => {
  test.setTimeout(300_000);
  test('always-on soft arcs between linked places, at every zoom', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), 'desktop');
    await openMap(page);
    for (const at of ['region', 'Projects', 'Academics']) {
      await fly(page, at);
      // the seeded links: note->note and place->place pairs become arcs, drawn in WebGL every frame
      expect(await W(page, (w) => w.arcCount)).toBeGreaterThanOrEqual(2);
      expect(await W(page, (w) => w.soft.group.children.some((c: A) => c.visible))).toBe(true);
    }
    // hovering a place lights its arcs
    const sp = await idOf(page, 'Spotter');
    await W(page, (w, i: string) => w.setArcHover(i), sp);
    await page.waitForTimeout(300);
    expect(await W(page, (w) => w.soft.lit.some((l: A) => l.line.visible))).toBe(true);
  });
});
