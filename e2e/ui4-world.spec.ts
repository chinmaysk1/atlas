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

test.describe('ui4 world drag', () => {
  test.setTimeout(300_000);
  test('drag a row onto an off-screen place through its edge chip (no zoom change)', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), 'desktop');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await fly(page, 'Projects');
    const row = page.locator('.msheet[aria-label="Spotter"] .sh-row', { hasText: 'Voice callout test' });
    await expect(row).toBeVisible(T);
    // sheets list items in their saved order (PHONE-HAPTICS): bring the row into its list's view
    await row.evaluate((el) => {
      const l = el.closest('.sh-list')!;
      l.scrollTop += el.getBoundingClientRect().top - l.getBoundingClientRect().top - 4;
    });
    await page.waitForTimeout(200);
    const d0 = await W(page, (w) => w.rig.dist);
    const b = (await row.boundingBox())!;
    const start = { x: b.x + 60, y: b.y + b.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(start.x + i * 10, start.y - i * 6);
    // Farmers market is in another area, off screen: it shows as a chip on the screen edge
    const chip = page.locator('.ct-chip.lk[data-edge="1"]', { hasText: 'Farmers market' });
    await expect(chip).toBeVisible(T);
    await expect(page.locator('.ct-hint')).toContainText('Esc cancels');
    await page.waitForTimeout(200);
    const c = (await chip.boundingBox())!;
    for (let i = 1; i <= 12; i++) await page.mouse.move(start.x + 60 + ((c.x + c.width / 2 - start.x - 60) * i) / 12, start.y - 36 + ((c.y + c.height / 2 - start.y + 36) * i) / 12);
    await expect(page.locator('.ct-hint')).toContainText('Release to link');
    // the chip grows where it is: it used to jump away from the pointer (and lose the drop) as it grew
    await page.waitForTimeout(250);
    const grown = (await chip.boundingBox())!;
    expect(Math.hypot(grown.x + grown.width / 2 - c.x - c.width / 2, grown.y + grown.height / 2 - c.y - c.height / 2)).toBeLessThan(2);
    await page.mouse.move(c.x + c.width / 2 + 1, c.y + c.height / 2);
    await expect(page.locator('.ct-hint')).toContainText('Release to link');
    await page.mouse.up();
    await expect(page.locator('.toasts')).toContainText(/Linked|already linked/, T); // the projects share one stack
    expect(Math.abs((await W(page, (w) => w.rig.dist)) - d0)).toBeLessThan(d0 * 0.02);
    // Esc cancels a live drag
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(start.x + i * 10, start.y - i * 6);
    await expect(page.locator('.lk-layer')).toBeVisible(T);
    await page.keyboard.press('Escape');
    await expect(page.locator('.lk-layer')).toBeHidden(T);
    await page.mouse.up();
    expect(errors).toEqual([]);
  });
});

test.describe('ui4 world move', () => {
  test.setTimeout(300_000);
  test('press-and-drag a place to move it; Esc cancels', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), 'desktop');
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await fly(page, 'Projects');
    const id = (await idOf(page, 'Spotter'))!;
    const placeOf = () => page.evaluate(async (i) => ((await (await fetch('/api/world')).json()) as A).places.find((p: A) => p.id === i), id);
    const before = await placeOf();
    // a whole-pixel point inside the model, not on its edge: Firefox sends whole-pixel mouse positions, and a press
    // a fraction of a pixel off a thin model (Spotter's race track) lands on the ground and pans the map instead
    const point = () =>
      W(page, (w, i: string) => {
        const a = w.anchorOf(i);
        for (let r = 0; r < 140; r += 6)
          for (let k = 0; k < 16; k++) {
            const x = Math.round(a.x + Math.cos((k / 16) * Math.PI * 2) * r), y = Math.round(a.y + Math.sin((k / 16) * Math.PI * 2) * r);
            if ([[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3]].every(([dx, dy]) => w.placeModelAt(x + dx, y + dy) === i)) return { x, y };
          }
        return null;
      }, id);
    const glide = async (a: { x: number; y: number }, dx: number, dy: number) => {
      for (let i = 1; i <= 15; i++) await page.mouse.move(a.x + (dx * i) / 15, a.y + (dy * i) / 15);
    };
    // Esc puts it back
    let p0 = (await point())!;
    expect(p0).not.toBeNull();
    const x0 = await W(page, (w, i: string) => w.placed.get(i).x, id);
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    await glide(p0, 120, -30);
    await expect(page.locator('.drag-hint')).toContainText('Drop to move Spotter');
    expect(await W(page, (w) => w.draggingPlace)).toBe(id);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator('.drag-hint')).toBeHidden();
    expect(await W(page, (w, i: string) => w.placed.get(i).x, id)).toBeCloseTo(x0, 3);
    // drag and drop: the server keeps the new spot (its model first settles back down: a point found on the lifted
    // model can miss the resting one)
    await page.waitForFunction(() => (window as A).__atlas.lift.k < 0.01, null, T);
    p0 = (await point())!;
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    await glide(p0, 200, -50);
    await page.mouse.up();
    await expect.poll(async () => Math.hypot((await placeOf()).x - before.x, (await placeOf()).z - before.z), T).toBeGreaterThan(40);
    expect(await W(page, (w) => w.rig.flying)).toBe(false);
    expect(errors).toEqual([]);
  });
});

test.describe('ui4 world sizes', () => {
  test('same base size per level (area landmarks one base, places a smaller one) times content', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), 'desktop');
    await openMap(page);
    await page.waitForTimeout(1500); // content sizes ease in
    const fp = await W(page, (w) => [...w.placed.values()].map((p: A) => ({ name: p.e.name, f: w.footprintOf(p.e.id) })).filter((x: A) => x.f));
    expect(fp.length).toBeGreaterThanOrEqual(4);
    const bases = new Set(fp.map((x: A) => x.f.base));
    expect([...bases].sort()).toEqual([260, 80].filter((b) => bases.has(b)).sort());
    for (const x of fp) expect(x.f.r / (x.f.base * x.f.content), x.name).toBeCloseTo(1, 1);
    // Cal Poly (campus + stadium) is no bigger than the ring campus any more
    const by = Object.fromEntries(fp.map((x: A) => [x.name, x.f]));
    expect(by['Cal Poly'].base).toBe(260);
  });
});

test.describe('ui4 world island styles', () => {
  test('island styles are separate from the theme: presets and custom colors repaint the world', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), 'desktop');
    await openMap(page);
    const land = () => W(page, (w) => '#' + w.terrain.material.uniforms.uLand.value.getHexString());
    await W(page, (w) => w.setIslandStyle('night'));
    const night = await land();
    await W(page, (w) => w.setIslandStyle('midnight'));
    expect(await land()).not.toBe(night); // the new dark island is not the old blue-gray one
    // the new dark default is green, not gray: g clearly above r and b
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(night.slice(i, i + 2), 16));
    expect(g - Math.max(r, b)).toBeGreaterThan(12);
    await W(page, (w) => w.setIslandStyle({ base: 'night', colors: { landLow: '#405060' } }));
    expect(await land()).toBe('#405060');
    expect(await W(page, (w) => w.islandPalette.dark)).toBe(true);
    await W(page, (w) => w.setIslandStyle('day'));
    expect(await W(page, (w) => w.islandPalette.dark)).toBe(false);
  });
});

test.describe('ui4 world focus', () => {
  test('focusItem flies to the place (heading kept) and tells the sheets (the pulse is in ui4-panels.spec)', async ({ page }, info) => {
    test.skip(!desktop(info.project.name), 'desktop');
    await openMap(page);
    await fly(page, 'region');
    const az0 = await W(page, (w) => w.rig.az);
    const pid = (await idOf(page, 'CSC 365'))!;
    const item = await page.evaluate(async (i) => ((await (await fetch(`/api/nodes/${i}?depth=1`)).json()) as A).children.find((c: A) => c.title === 'Homework 6').id, pid);
    const got = page.evaluate(() => new Promise((res) => (window as A).__atlas.on('focusItem', res)));
    await W(page, (w, a: string[]) => w.focusItem(a[0], a[1]), [pid, item]);
    expect(await got).toEqual({ placeId: pid, itemId: item });
    expect(await W(page, (w) => w.rig.az)).toBeCloseTo(az0, 5);
    expect(await W(page, (w) => w.zoomLevel)).toBe('district');
  });
});
