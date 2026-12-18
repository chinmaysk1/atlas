// iPhone (home-screen web app in Safari): every pinch zooms the MAP by the fingers' ratio, never the page.
// Runs in Chromium with iPhone emulation (real touch input through CDP) and replays the extra events iOS
// sends during a touch pinch (gesturestart / gesturechange), which used to reset the pinch and jump the
// camera all the way in.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { haptics, landAt, layoutIssues, openMap as openMapFP, putBack, serverPos, setupDrag } from './place-drag';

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
    const search = page.locator('.search input:not([data-hx])').first();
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
    const input = sheet.locator('form.sh-add input:not([data-hx])');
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
      // places whose sheets show have no label: try another area's view until a label shows,
      // wherever earlier tests left places
      for (const area of ['Personal', 'Academics', 'Projects']) {
        if (await lbl.isVisible()) break;
        await flyTo(page, area);
      }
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

// FREE-PLACEMENT on the phone: press and hold a place (its label), it lifts with a haptic, follows the same
// finger, and drops where the finger lets go (haptic). Deep sea raises an island, a mountain gets a terrace.
// Every test finds its own place and spot from wherever earlier tests left things.
test.describe('iphone move by press and hold', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(300_000);
  const shots = 'docs/private/free-placement';

  /** The screen point of a place's label, or its in-map sheet's name when the sheet shows instead (the top element there). */
  const labelPoint = (page: Page, id: string) =>
    page.evaluate((pid) => {
      for (const sel of [`.labels .lbl[data-id="${pid}"]:not(.hide)`, `.msheet[data-place="${pid}"] .sh-head .sh-t`]) {
        const el = document.querySelector<HTMLElement>(sel);
        if (!el) continue;
        const b = el.getBoundingClientRect();
        for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5]]) {
          const x = b.left + b.width * fx!, y = b.top + b.height * fy!;
          const top = document.elementFromPoint(x, y);
          if (top?.closest(`.lbl[data-id="${pid}"], .msheet[data-place="${pid}"] .sh-head`) && !top.closest('button')) return { x, y };
        }
      }
      return null;
    }, id);

  async function holdAndDrag(page: Page, cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, shot?: string) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] });
    await page.waitForTimeout(700); // a resting finger (the old hold time and more): nothing lifts
    await expect(page.locator(".map[data-dragging='1']")).toHaveCount(0);
    await page.waitForTimeout(600); // past the hold: it lifts
    await expect(page.locator('.map[data-dragging="1"]')).toBeAttached();
    for (let i = 1; i <= 24; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / 24, y: from.y + ((to.y - from.y) * i) / 24, id: 1 }] });
      await page.waitForTimeout(16);
      if (shot && i === 18) await page.screenshot({ path: shot });
    }
    await page.waitForTimeout(120);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  test('press and hold a label, drag with one finger: deep sea raises an island (haptics at lift and drop)', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMapFP(page);
    const cdp = await page.context().newCDPSession(page);
    const sea = await setupDrag(page, 'sea');
    const from = await labelPoint(page, sea.id);
    expect(from, 'the place label (or its sheet name) is on screen').not.toBeNull();
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    await holdAndDrag(page, cdp, from!, sea.spot, `${shots}/lifted-phone.png`);
    await expect.poll(async () => (await serverPos(page, sea.id))?.x ?? 0, { timeout: 15_000 }).not.toBeCloseTo(sea.from0.x, 0);
    const saved = (await serverPos(page, sea.id))!;
    // the label sits a little above the anchor: the drop lands near the finger
    expect(Math.hypot(saved.x - sea.spot.gx, saved.z - sea.spot.gz)).toBeLessThan(300);
    await expect.poll(async () => (await landAt(page, saved.x, saved.z)).rel, { timeout: 8000 }).toBeGreaterThan(2);
    expect((await landAt(page, saved.x, saved.z)).island).toBe(true);
    const h = await haptics(page);
    expect(h).toContain('pickup');
    expect(h).toContain('drop');
    expect(h.indexOf('pickup')).toBeLessThan(h.indexOf('drop'));
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${shots}/island-phone.png` });
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
    expect(errors).toEqual([]);
    await putBack(page, sea);
  });

  test('a drop on a steep mountain succeeds and levels a terrace', async ({ page }) => {
    await openMapFP(page);
    const cdp = await page.context().newCDPSession(page);
    const mt = await setupDrag(page, 'mountain');
    const from = await labelPoint(page, mt.id);
    expect(from, 'the place label (or its sheet name) is on screen').not.toBeNull();
    await holdAndDrag(page, cdp, from!, mt.spot);
    await expect.poll(async () => (await serverPos(page, mt.id))?.x ?? 0, { timeout: 15_000 }).not.toBeCloseTo(mt.from0.x, 0);
    const m = (await serverPos(page, mt.id))!;
    await page.waitForTimeout(1200);
    const t = await landAt(page, m.x, m.z);
    expect(t.rel).toBeGreaterThan(2);
    expect(t.bumpy, 'level under the place').toBeLessThan(1.5);
    await page.screenshot({ path: `${shots}/terrace-phone.png` });
    await putBack(page, mt);
  });

  test('a second finger during the hold cancels the pickup and pinches instead', async ({ page }) => {
    await openMapFP(page);
    const cdp = await page.context().newCDPSession(page);
    const sea = await setupDrag(page, 'sea');
    const from = await labelPoint(page, sea.id);
    expect(from).not.toBeNull();
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    const a = await dist(page);
    const f1 = { ...from!, id: 1 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [f1] });
    await page.waitForTimeout(150);
    for (let i = 0; i <= 12; i++) {
      const d = 60 + i * 10;
      const pts = [{ x: from!.x - d / 2, y: from!.y, id: 1 }, { x: from!.x + d / 2, y: from!.y, id: 2 }];
      await cdp.send('Input.dispatchTouchEvent', { type: i === 0 ? 'touchStart' : 'touchMove', touchPoints: pts });
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(1200); // well past the hold time: still no lift
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(400);
    expect(await dist(page)).toBeLessThan(a * 0.85);
    expect(await haptics(page)).not.toContain('pickup');
    const p = (await serverPos(page, sea.id))!;
    expect(Math.hypot(p.x - sea.from0.x, p.z - sea.from0.z)).toBeLessThan(1);
    await expect(page.locator('.map[data-dragging="1"]')).toHaveCount(0);
  });
});

// PHONE PASS: every flow a phone user does fits the screen, every box has a visible Save/Cancel
// (44 px), and a tap outside an action in progress only closes it (its text is kept as a draft).
test.describe('iphone flows', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(300_000);
  const shot = (page: Page, name: string) => page.screenshot({ path: `docs/private/free-placement/phone-${name}.png` });
  const tapAt = async (cdp: CDPSession, x: number, y: number) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  /** A bare map point (open land, nothing on top), or null. */
  const landPoint = (page: Page) =>
    page.evaluate(() => {
      const w = (window as A).__atlas;
      for (let y = innerHeight * 0.3; y < innerHeight * 0.8; y += 14)
        for (let x = 40; x < innerWidth - 40; x += 14) {
          if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') continue;
          const g = w.groundAt(x, y);
          if (g && w.terrain.relAt(g.x, g.z) > 3 && !w.hitTest(x, y)) return { x, y };
        }
      return null;
    });

  test('sign in fits the phone, with a big Sign in button', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('main form')).toBeVisible(T);
    expect(await layoutIssues(page, 'main form', 'button[type="submit"], button:not([type])', 44)).toEqual([]);
    await shot(page, 'signin');
  });

  test('search, add a thought, quick add, menus, move, note, complete, tray, settings: all fit, all confirmable', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMapFP(page);
    const cdp = await page.context().newCDPSession(page);

    // search
    await page.locator('.search input:not([data-hx])').tap();
    await page.locator('.search input:not([data-hx])').pressSequentially('zebra crossing idea');
    await expect(page.locator('.sdrop .sr.add')).toBeVisible(T);
    expect.soft(await layoutIssues(page, '.sdrop')).toEqual([]);
    await shot(page, 'search');
    // add it as a thought: the add card
    await page.locator('.sdrop .sr.add').tap();
    await expect(page.locator('.addcard')).toBeVisible(T);
    await page.waitForTimeout(600);
    expect.soft(await layoutIssues(page, '.addcard', '.ac-bar .btn.pri')).toEqual([]);
    await shot(page, 'add-thought');
    await page.locator('.addcard .ac-bar .btn:not(.pri)').tap();
    await expect(page.locator('.addcard')).toHaveCount(0, T);
    // done with search (else the next map tap would only close it: that is the tap-outside rule)
    await page.locator('.search .ui4-x-search').tap();
    await expect(page.locator('.search.focus')).toHaveCount(0, T);

    // quick add on open land (district zoom): a new place box with Save and Cancel
    await flyTo(page, 'Projects');
    const lp = await landPoint(page);
    expect(lp, 'open land on screen').not.toBeNull();
    await tapAt(cdp, lp!.x, lp!.y);
    await expect(page.locator('.qadd')).toBeVisible(T);
    await page.waitForTimeout(300);
    expect.soft(await layoutIssues(page, '.qadd', '.qa-save')).toEqual([]);
    expect.soft(await layoutIssues(page, '.qadd', '.qa-cancel')).toEqual([]);
    await shot(page, 'quick-add');
    await page.locator('.qadd .qa-cancel').tap();

    // a sheet: ⋯ menu (finger-sized rows), Move hint, the add box (44 px Save/Cancel)
    const sheet = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
    await expect(sheet).toBeVisible(T);
    const name = (await sheet.getAttribute('aria-label'))!;
    const sh = page.locator(`.msheet[aria-label="${name}"]`);
    await sh.locator(`button[aria-label="More for ${name}"]`).tap();
    await expect(page.locator('.ui4-menu')).toBeVisible(T);
    expect.soft(await layoutIssues(page, '.ui4-menu')).toEqual([]);
    const rowH = await page.locator('.ui4-menu [role="menuitem"]').first().evaluate((e) => e.getBoundingClientRect().height);
    expect.soft(rowH).toBeGreaterThanOrEqual(44);
    await shot(page, 'menu');
    const move = page.locator('.ui4-menu [role="menuitem"]', { hasText: 'Move' }).first();
    if (await move.count()) {
      await move.tap();
      await expect(page.locator('.move-hint')).toBeVisible(T);
      expect.soft(await layoutIssues(page, '.move-hint')).toEqual([]);
      await shot(page, 'move');
      await page.locator('.move-hint .ui4-x').tap();
    } else await page.keyboard.press('Escape');

    await sh.locator('button.sh-add').tap();
    await sh.locator('form.sh-add input:not([data-hx])').pressSequentially('Milk');
    expect.soft(await layoutIssues(page, `.msheet[aria-label="${name}"]`, '.sh-add-save')).toEqual([]);
    expect.soft(await layoutIssues(page, `.msheet[aria-label="${name}"]`, '.sh-add-cancel')).toEqual([]);
    await shot(page, 'sheet-add');
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    await sh.locator('.sh-add-save').tap();
    await expect(sh.getByText('Milk')).toBeVisible(T);
    expect.soft(await haptics(page)).toContain('success');
    await sh.locator('.sh-add-cancel').tap();

    // complete a task (haptic)
    const cb = sh.locator('.sh-row button.cb').first();
    if (await cb.count()) {
      await page.evaluate(() => ((window as A).__atlasHaptics = []));
      await cb.tap();
      await page.waitForTimeout(200);
      expect.soft(await haptics(page)).toContain('success');
    }

    // the note sheet: edit with a visible Done
    await sh.getByText('Milk').tap();
    await expect(page.locator('.nsheet')).toBeVisible(T);
    await page.locator('.nsheet .ns-read').tap();
    await expect(page.locator('.nsheet textarea')).toBeFocused();
    await page.waitForTimeout(450); // the bottom sheet slides up to full while typing
    expect.soft(await layoutIssues(page, '.nsheet', '.ns-done')).toEqual([]);
    await shot(page, 'note');
    await page.locator('.nsheet .ns-done').tap();
    await expect(page.locator('.nsheet textarea')).toHaveCount(0);
    await page.locator('.nsheet .ns-back').tap();

    // suggestions tray: approve / dismiss finger-sized
    await page.locator('button[aria-label="Suggestions and activity"]').tap();
    await expect(page.locator('.tray.open .panel')).toBeVisible(T);
    await page.waitForTimeout(400);
    expect.soft(await layoutIssues(page, '.tray.open .panel', '.btn.pri')).toEqual([]);
    await shot(page, 'tray');
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    const dismiss = page.locator('.tray.open .sg .sb .btn:not(.pri)').first();
    if (await dismiss.count()) {
      await dismiss.tap();
      await expect.poll(() => haptics(page)).toContain('select');
    }
    await page.locator('button[aria-label="Suggestions and activity"]').tap();

    // settings: fits, with the Haptics switch
    await page.locator('.settings button.sq').tap();
    await expect(page.locator('.settings.open .panel')).toBeVisible(T);
    await page.waitForTimeout(400);
    expect.soft(await layoutIssues(page, '.settings.open .panel')).toEqual([]);
    await expect(page.locator('.settings.open .pp-switch', { hasText: 'Haptics' }).locator('input[role="switch"]')).toBeVisible();
    await shot(page, 'settings');
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
    expect(errors).toEqual([]);
  });

  test('a tap outside an action in progress only closes it, keeping the text as a draft', async ({ page }) => {
    await openMapFP(page);
    const cdp = await page.context().newCDPSession(page);
    await flyTo(page, 'Projects');
    const lp = await landPoint(page);
    expect(lp).not.toBeNull();

    // search open with text: the tap closes it, no create box; the text stays in the bar
    await page.locator('.search input:not([data-hx])').tap();
    await page.locator('.search input:not([data-hx])').pressSequentially('half typed');
    await tapAt(cdp, lp!.x, lp!.y);
    await page.waitForTimeout(400);
    await expect(page.locator('.qadd')).toHaveCount(0);
    await expect(page.locator('.sdrop')).toHaveCount(0, T);
    await expect(page.locator('.search input:not([data-hx])')).toHaveValue('half typed');
    // nothing in progress now: the next tap on land opens the create box
    await tapAt(cdp, lp!.x, lp!.y);
    await expect(page.locator('.qadd')).toBeVisible(T);
    await page.locator('.qadd .qa-cancel').tap();
    await page.locator('.search .ui4-x-search').tap();

    // the sheet add box holding text: the tap closes it, the text comes back when Add opens again
    const sheet = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
    const name = (await sheet.getAttribute('aria-label'))!;
    const sh = page.locator(`.msheet[aria-label="${name}"]`);
    await sh.locator('button.sh-add').tap();
    await sh.locator('form.sh-add input:not([data-hx])').pressSequentially('Draft words');
    const lp2 = (await landPoint(page))!;
    await tapAt(cdp, lp2.x, lp2.y);
    await page.waitForTimeout(400);
    await expect(page.locator('.qadd')).toHaveCount(0);
    await expect(sh.locator('form.sh-add')).toHaveCount(0);
    await expect(sh.locator('.sh-draft')).toBeVisible();
    await shot(page, 'draft');
    await sh.locator('button.sh-add').tap();
    await expect(sh.locator('form.sh-add input:not([data-hx])')).toHaveValue('Draft words');
    // Cancel throws it away
    await sh.locator('.sh-add-cancel').tap();
    await expect(sh.locator('.sh-draft')).toHaveCount(0);
    await tapAt(cdp, lp2.x, lp2.y);
    await expect(page.locator('.qadd')).toBeVisible(T);
  });

  test('one finger dragged on an in-map sheet pans the map', async ({ page }) => {
    await openMapFP(page);
    const cdp = await page.context().newCDPSession(page);
    await flyTo(page, 'Projects');
    await expect(page.locator('.msheet:visible').first()).toBeVisible(T);
    const p = await page.evaluate(() => {
      for (const s of document.querySelectorAll<HTMLElement>('.msheet')) {
        if (getComputedStyle(s).visibility === 'hidden') continue;
        const h = s.querySelector('.sh-head .sh-t');
        const r = h!.getBoundingClientRect();
        if (r.width) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    });
    expect(p, 'a sheet on screen').not.toBeNull();
    const before = await page.evaluate(() => ({ ...(window as A).__atlas.rig.target }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...p!, id: 1 }] });
    for (let i = 1; i <= 10; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p!.x - i * 12, y: p!.y + i * 6, id: 1 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ ...(window as A).__atlas.rig.target }));
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(20);
    await expect(page.locator('.map[data-dragging="1"]')).toHaveCount(0);
  });
});
