// FREE-PLACEMENT (desktop): a place dragged with the mouse into deep sea gets a raised island (saved there
// by the server, land above the sea afterwards); one dragged onto a steep mountain gets a level terrace.
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { landAt, openMap, putBack, serverPos, setupDrag } from './place-drag';

const shots = 'docs/private/free-placement';

async function mouseDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 20, from.y + ((to.y - from.y) * i) / 20);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
}

test.describe('free placement (desktop)', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'desktop only'));
  test.setTimeout(240_000);

  test('mouse drag into deep sea raises an island; onto a mountain levels a terrace', async ({ page }) => {
    mkdirSync(shots, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);

    // deep sea
    const sea = await setupDrag(page, 'sea');
    expect(sea.level).not.toBe('region');
    expect(sea.place, 'a pixel on the place model').not.toBeNull();
    expect(sea.spot.d).toBeLessThan(120);
    const before = await landAt(page, sea.spot.gx, sea.spot.gz);
    expect(before.rel).toBeLessThan(0);
    // grab the place by its model
    await mouseDrag(page, sea.place!, sea.spot);
    await expect.poll(async () => (await serverPos(page, sea.id))?.x ?? 0, { timeout: 15_000 }).not.toBeCloseTo(sea.from0.x, 0);
    const saved = (await serverPos(page, sea.id))!;
    expect(Math.hypot(saved.x - sea.spot.gx, saved.z - sea.spot.gz)).toBeLessThan(60);
    // the island (risen, chunks rebuilt) and the place standing on it
    await expect.poll(async () => (await landAt(page, saved.x, saved.z)).rel, { timeout: 8000 }).toBeGreaterThan(2);
    await page.waitForTimeout(600);
    const after = await landAt(page, saved.x, saved.z);
    expect(after.rel).toBeGreaterThan(2);
    expect(after.island).toBe(true);
    await page.screenshot({ path: `${shots}/island-desktop.png` });

    // steep mountain
    const mt = await setupDrag(page, 'mountain', [sea.id]);
    expect(mt.place, 'a pixel on the place model').not.toBeNull();
    expect(mt.spot.d).toBeLessThan(120);
    await mouseDrag(page, mt.place!, mt.spot);
    await expect.poll(async () => (await serverPos(page, mt.id))?.x ?? 0, { timeout: 15_000 }).not.toBeCloseTo(mt.from0.x, 0);
    const m = (await serverPos(page, mt.id))!;
    expect(Math.hypot(m.x - mt.spot.gx, m.z - mt.spot.gz)).toBeLessThan(60);
    await page.waitForTimeout(1200);
    const terr = await landAt(page, m.x, m.z);
    expect(terr.rel).toBeGreaterThan(2);
    expect(terr.island).toBe(false);
    expect(terr.bumpy, 'level under the place').toBeLessThan(1.5);
    await page.screenshot({ path: `${shots}/terrace-desktop.png` });
    expect(errors).toEqual([]);
    // later specs expect the seeded layout
    await putBack(page, sea);
    await putBack(page, mt);
  });

  test('a click outside an action in progress only closes it (text kept as a draft); the next click creates', async ({ page }) => {
    await openMap(page);
    await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = (window as any).__atlas;
      w.flyTo([...w.placed.values()].find((p: { e: { name: string } }) => p.e.name === 'Projects').e.id, 300);
    });
    await page.waitForTimeout(1500);
    const land = await page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = (window as any).__atlas;
      for (let y = innerHeight * 0.3; y < innerHeight * 0.8; y += 14)
        for (let x = innerWidth * 0.3; x < innerWidth * 0.8; x += 14) {
          if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') continue;
          const g = w.groundAt(x, y);
          if (g && w.terrain.relAt(g.x, g.z) > 3 && !w.hitTest(x, y)) return { x, y };
        }
      return null;
    });
    expect(land).not.toBeNull();
    // search with text
    await page.locator('.search input:not([data-hx])').click();
    await page.locator('.search input:not([data-hx])').pressSequentially('half typed');
    await page.mouse.click(land!.x, land!.y);
    await page.waitForTimeout(300);
    await expect(page.locator('.qadd')).toHaveCount(0);
    await expect(page.locator('.sdrop')).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator('.search input:not([data-hx])')).toHaveValue('half typed');
    await page.mouse.click(land!.x, land!.y);
    await expect(page.locator('.qadd')).toBeVisible();
    // the quick box holding text: a click outside closes it; reopening the same box brings the text back
    await page.locator('.qadd input:not([data-hx])').pressSequentially('Greenhouse');
    await page.mouse.click(land!.x, land!.y); // the spot itself (the box sits beside it)
    await page.waitForTimeout(300);
    await expect(page.locator('.qadd:not([data-state="closing"])')).toHaveCount(0);
    await page.mouse.click(land!.x, land!.y);
    await expect(page.locator('.qadd input:not([data-hx])')).toHaveValue('Greenhouse');
    await page.locator('.qadd .qa-cancel').click();
    await page.mouse.click(land!.x, land!.y);
    await expect(page.locator('.qadd input:not([data-hx])')).toHaveValue('');
  });
});
