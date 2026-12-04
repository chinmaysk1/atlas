// iPhone (home-screen web app in Safari): every pinch zooms the MAP by the fingers' ratio, never the page.
// Runs in Chromium with iPhone emulation (real touch input through CDP) and replays the extra events iOS
// sends during a touch pinch (gesturestart / gesturechange), which used to reset the pinch and jump the
// camera all the way in.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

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
const dist = (page: Page) => page.evaluate(() => (window as A).__atlas.rig.dist as number);
const pageScale = (page: Page) => page.evaluate(() => window.visualViewport?.scale ?? 1);
async function settle(page: Page) {
  await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
  await page.waitForTimeout(600);
}
async function flyTo(page: Page, name: string) {
  await page.evaluate((n) => {
    const w = (window as A).__atlas;
    const id = n === 'region' ? 'region' : [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id;
    w.flyTo(id, 400);
  }, name);
  await settle(page);
}

/** A screen point whose top element matches `want` ('canvas' or a CSS selector), scanning the middle of the screen. */
async function pointOn(page: Page, want: string) {
  return page.evaluate((sel) => {
    const W = innerWidth, H = innerHeight;
    for (let y = H * 0.3; y < H * 0.75; y += 12)
      for (let x = W * 0.3; x < W * 0.7; x += 12) {
        const el = document.elementFromPoint(x, y);
        if (!el) continue;
        if (sel === 'canvas' ? el.tagName === 'CANVAS' : el.closest(sel)) {
          // both fingers (±60 px around it) must land on the same kind of thing
          const l = document.elementFromPoint(x - 60, y), r = document.elementFromPoint(x + 60, y);
          const ok = (e: Element | null) => !!e && (sel === 'canvas' ? e.tagName === 'CANVAS' : !!e.closest(sel));
          if (ok(l) && ok(r)) return { x, y };
        }
      }
    return null;
  }, want);
}

/**
 * A two-finger pinch from `d0` to `d1` px apart around (x, y), with real touch input. `ios` also replays
 * Safari's gesture events in the order iOS sends them (after the second finger lands, then with every move).
 */
async function pinch(page: Page, cdp: CDPSession, x: number, y: number, d0: number, d1: number, ios: boolean) {
  const pts = (d: number) => [
    { x: x - d / 2, y, id: 1 },
    { x: x + d / 2, y, id: 2 },
  ];
  const gesture = (type: string, scale: number) =>
    page.evaluate(
      ([t, s, px, py]) => {
        const target = document.elementFromPoint(px as number, py as number) ?? document.body;
        const e = new Event(t as string, { bubbles: true, cancelable: true });
        Object.assign(e, { scale: s, rotation: 0, clientX: px, clientY: py });
        target.dispatchEvent(e);
      },
      [type, scale, x, y] as const,
    );
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pts(d0)[0]!] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(d0) });
  if (ios) await gesture('gesturestart', 1);
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const d = d0 + ((d1 - d0) * i) / steps;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(d) });
    if (ios) await gesture('gesturechange', d / d0);
    await page.waitForTimeout(16);
  }
  if (ios) await gesture('gestureend', d1 / d0);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(400);
}

test.describe('iphone zoom', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(300_000);

  for (const ios of [false, true]) {
    test(`a pinch on the map zooms it by the fingers' ratio${ios ? ' (with iOS gesture events)' : ''}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await openMap(page);
      await flyTo(page, 'region');
      const cdp = await page.context().newCDPSession(page);
      const p = await pointOn(page, 'canvas');
      expect(p, 'a bare map point').not.toBeNull();

      // spread 100 -> 200 px: the camera comes twice as close (not all the way in)
      const a = await dist(page);
      await pinch(page, cdp, p!.x, p!.y, 100, 200, ios);
      const b = await dist(page);
      expect(b / a).toBeGreaterThan(0.4);
      expect(b / a).toBeLessThan(0.62);

      // and back out: 200 -> 100 px roughly undoes it
      await pinch(page, cdp, p!.x, p!.y, 200, 100, ios);
      const c = await dist(page);
      expect(c / a).toBeGreaterThan(0.8);
      expect(c / a).toBeLessThan(1.25);

      expect(await pageScale(page)).toBe(1);
      expect(errors).toEqual([]);
    });
  }

  test('a pinch that starts on a label or an in-map sheet zooms the map, never the page', async ({ page }) => {
    await openMap(page);
    const cdp = await page.context().newCDPSession(page);
    await flyTo(page, 'Projects');
    let tried = 0;
    for (const sel of ['.msheet', '.labels .lbl']) {
      const p = await pointOn(page, sel);
      if (!p) continue;
      tried++;
      const a = await dist(page);
      await pinch(page, cdp, p.x, p.y, 100, 160, true);
      const b = await dist(page);
      expect(b / a, sel).toBeLessThan(0.85);
      expect(b / a, sel).toBeGreaterThan(0.45);
      expect(await pageScale(page), sel).toBe(1);
      await flyTo(page, 'Projects');
    }
    expect(tried, 'found a sheet or a label to pinch on').toBeGreaterThan(0);
  });

  test('a pinch over a panel (search bar) never zooms the page', async ({ page }) => {
    await openMap(page);
    const cdp = await page.context().newCDPSession(page);
    const box = (await page.locator('.search').first().boundingBox())!;
    await pinch(page, cdp, box.x + box.width / 2, box.y + box.height / 2, 60, 160, true);
    expect(await pageScale(page)).toBe(1);
  });

  test('text fields are at least 16 px, so focusing one never zooms the page (iOS)', async ({ page }) => {
    await openMap(page);
    const search = page.locator('.search input').first();
    await search.tap();
    await page.waitForTimeout(300);
    const size = await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThanOrEqual(16);
    // every other text field in the app follows the same rule (checked from the stylesheet on this device)
    const small = await page.evaluate(() => {
      const out: string[] = [];
      for (const sel of ['input[type="text"]', 'input:not([type])', 'input[type="search"]', 'input[type="password"]', 'textarea']) {
        for (const el of document.querySelectorAll(sel)) {
          const fs = parseFloat(getComputedStyle(el).fontSize);
          if (fs < 16) out.push(`${el.className || el.tagName} ${fs}px`);
        }
      }
      return out;
    });
    expect(small).toEqual([]);
    expect(await pageScale(page)).toBe(1);
  });
});
