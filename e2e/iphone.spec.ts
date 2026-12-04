// iPhone (home-screen web app in Safari): every pinch zooms the MAP by the fingers' ratio, never the page.
// Runs in Chromium with iPhone emulation (real touch input through CDP) and replays the extra events iOS
// sends during a touch pinch (gesturestart / gesturechange), which used to reset the pinch and jump the
// camera all the way in.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

const codeFile = join(
  process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'),
  'setup-code.txt',
);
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
    const id =
      n === 'region' ? 'region' : [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id;
    w.flyTo(id, 400);
  }, name);
  await settle(page);
}

/** A screen point whose top element matches `want` ('canvas' or a CSS selector), scanning the middle of the screen. */
async function pointOn(page: Page, want: string) {
  return page.evaluate((sel) => {
    const W = innerWidth,
      H = innerHeight;
    for (let y = H * 0.3; y < H * 0.75; y += 12)
      for (let x = W * 0.3; x < W * 0.7; x += 12) {
        const el = document.elementFromPoint(x, y);
        if (!el) continue;
        if (sel === 'canvas' ? el.tagName === 'CANVAS' : el.closest(sel)) {
          // both fingers (±60 px around it) must land on the same kind of thing
          const l = document.elementFromPoint(x - 60, y),
            r = document.elementFromPoint(x + 60, y);
          const ok = (e: Element | null) =>
            !!e && (sel === 'canvas' ? e.tagName === 'CANVAS' : !!e.closest(sel));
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
async function pinch(
  page: Page,
  cdp: CDPSession,
  x: number,
  y: number,
  d0: number,
  d1: number,
  ios: boolean,
) {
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
    test(`a pinch on the map zooms it by the fingers' ratio${ios ? ' (with iOS gesture events)' : ''}`, async ({
      page,
    }) => {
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

  test('a pinch that starts on a label or an in-map sheet zooms the map, never the page', async ({
    page,
  }) => {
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

  test('text fields are at least 16 px, so focusing one never zooms the page (iOS)', async ({
    page,
  }) => {
    await openMap(page);
    const search = page.locator('.search input').first();
    await search.tap();
    await page.waitForTimeout(300);
    const size = await search.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThanOrEqual(16);
    // every other text field in the app follows the same rule (checked from the stylesheet on this device)
    const small = await page.evaluate(() => {
      const out: string[] = [];
      for (const sel of [
        'input[type="text"]',
        'input:not([type])',
        'input[type="search"]',
        'input[type="password"]',
        'textarea',
      ]) {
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

test.describe('iphone layout', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(300_000);

  test('the add box in an in-map sheet fits inside the sheet while typing', async ({ page }) => {
    await openMap(page);
    await flyTo(page, 'Projects');
    const first = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
    await expect(first).toBeVisible(T);
    const sheet = page.locator(`.msheet[aria-label="${await first.getAttribute('aria-label')}"]`);
    await sheet.locator('button.sh-add').tap();
    const input = sheet.locator('form.sh-add input');
    await expect(input).toBeFocused();
    await input.pressSequentially('Bananas and more bananas');
    await page.waitForTimeout(300);
    const s = (await sheet.boundingBox())!;
    for (const el of [
      input,
      sheet.locator('form.sh-add .seg'),
      sheet.locator('.sh-add-cancel'),
      sheet.locator('.sh-add-save'),
    ]) {
      const b = (await el.boundingBox())!;
      expect(b.x, 'left edge inside').toBeGreaterThanOrEqual(s.x + 2);
      expect(b.x + b.width, 'right edge inside').toBeLessThanOrEqual(s.x + s.width - 2);
    }
    // the text starts at the box's left padding (not scrolled out of view)
    expect(
      await input.evaluate(
        (el: HTMLInputElement) => el.scrollLeft <= el.scrollWidth - el.clientWidth + 1,
      ),
    ).toBe(true);
    await page.screenshot({ path: 'docs/private/iphone/sheet-add.png' });
    expect(await pageScale(page)).toBe(1);
    // a visible Save button (not keyboard-only) adds the item
    const save = sheet.locator('.sh-add-save');
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(36);
    await save.tap();
    await expect(sheet.getByText('Bananas and more bananas')).toBeVisible(T);
    // the box stays open and empty for the next item (a grocery list in a row); Cancel closes it
    await expect(input).toHaveValue('');
    await sheet.locator('.sh-add-cancel').tap();
    await expect(sheet.locator('form.sh-add')).toHaveCount(0);
  });
});

test.describe('iphone taps', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(300_000);

  test('after tapping a label, one finger pans the map (never stuck zooming)', async ({ page }) => {
    // iOS loses the pointerup of a finger whose element re-renders under it (tapping a label re-renders it):
    // replay that by swallowing the tap's pointerup before the app sees it
    await page.addInitScript(() => {
      addEventListener(
        'pointerup',
        (e) => {
          if (!(window as A).__dropUp) return;
          (window as A).__dropUp = false;
          e.stopImmediatePropagation();
        },
        true,
      );
    });
    await openMap(page);
    await flyTo(page, 'Projects'); // zoomed in (the whole-island view is clamped and can't pan)
    const cdp = await page.context().newCDPSession(page);
    const tap = async (x: number, y: number) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, id: 1 }],
      });
      await page.waitForTimeout(60);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const drag = async (x: number, y: number, dx: number, dy: number) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, id: 1 }],
      });
      for (let i = 1; i <= 10; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + (dx * i) / 10, y: y + (dy * i) / 10, id: 1 }],
        });
        await page.waitForTimeout(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(400);
    };
    // tap a few labels (each flies somewhere and the labels re-render under the finger)
    for (let round = 0; round < 3; round++) {
      const lbl = page.locator('.labels .lbl:not(.hide)').first();
      await expect(lbl).toBeVisible(T);
      const b = (await lbl.boundingBox())!;
      await page.evaluate(() => ((window as A).__dropUp = true));
      await tap(b.x + b.width / 2, b.y + b.height / 2);
      await settle(page);
      await page.waitForTimeout(800); // the peek card slides in
      // a bare map point whose whole drag path (120 px right) is map too
      const p = await page.evaluate(() => {
        const onMap = (x: number, y: number) =>
          document.elementFromPoint(x, y)?.tagName === 'CANVAS';
        for (let y = innerHeight * 0.2; y < innerHeight * 0.8; y += 10)
          for (let x = 10; x < innerWidth - 150; x += 10) {
            let ok = true;
            for (let k = 0; k <= 130 && ok; k += 10) ok = onMap(x + k, y);
            if (ok) return { x, y };
          }
        return null;
      });
      expect(p, 'a bare map point').not.toBeNull();
      const before = await page.evaluate(() => {
        const r = (window as A).__atlas.rig;
        return { d: r.dist, x: r.target.x, z: r.target.z };
      });
      await drag(p!.x, p!.y, 120, 0);
      const after = await page.evaluate(() => {
        const r = (window as A).__atlas.rig;
        return { d: r.dist, x: r.target.x, z: r.target.z };
      });
      expect(after.d / before.d, `round ${round}: one finger must not zoom`).toBeGreaterThan(0.97);
      expect(after.d / before.d, `round ${round}: one finger must not zoom`).toBeLessThan(1.03);
      expect(
        Math.hypot(after.x - before.x, after.z - before.z),
        `round ${round}: one finger pans`,
      ).toBeGreaterThan(1);
      await flyTo(page, 'Projects');
    }
  });
});
