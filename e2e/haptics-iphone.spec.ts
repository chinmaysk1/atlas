// PHONE-HAPTICS: (1) every tappable control carries a hidden <input type="checkbox" switch> in a <label> that
// covers its tap target (iOS only ticks for the user's own tap on a switch), each tap runs its action once,
// and Haptics off removes the switches; (2) the phone note view is a bottom sheet (peek / half / full);
// (3) a tick when the zoom crosses a level; (4) press and hold a sheet row: it lifts, drags to reorder or
// to link. Runs on the desktop project (mouse) and the iphone project (touch). Real haptic FEEL can't be
// automated: docs/PHONE-NOTES.md lists the controls to check on the iPhone.
// Shots: docs/screens/phone-sheet-{peek,half,full}.png, docs/screens/phone-row-lifted.png.
import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
import { haptics, openMap, settle, T } from './place-drag';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

const isPhone = (page: Page) => page.evaluate(() => innerWidth < 700);
const hx = (page: Page) => page.evaluate(() => (window as A).__atlasHx ?? 0);
async function flyTo(page: Page, name: string) {
  await page.evaluate((n) => {
    const w = (window as A).__atlas;
    const id = n === 'region' ? 'region' : [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id;
    w.flyTo(id, 400);
  }, name);
  await settle(page);
}
/** A finger tap (iphone) or a mouse click (desktop). */
async function press(page: Page, loc: Locator) {
  if (await isPhone(page)) await loc.tap();
  else await loc.click();
}
/**
 * The control has the hidden switch, and a tap at its middle lands on the switch's label (the topmost thing
 * of the control there; something else on the page floating over the control, like a HUD button over a
 * sheet on a small screen, isn't the control's business).
 */
async function hasHx(loc: Locator) {
  return loc.evaluate((el) => {
    const lab = el.querySelector(':scope > label.hx');
    const inp = lab?.querySelector<HTMLInputElement>('input[type="checkbox"][switch][data-hx]');
    const b = el.getBoundingClientRect();
    const top = document.elementsFromPoint(b.left + b.width / 2, b.top + b.height / 2).find((e) => el.contains(e));
    return {
      label: !!lab,
      switch: !!inp,
      hidden: !!inp && getComputedStyle(inp).display === 'none',
      ariaHidden: lab?.getAttribute('aria-hidden') === 'true',
      notTabbable: inp?.tabIndex === -1,
      tapHitsLabel: !!lab && !!top && lab.contains(top),
    };
  });
}
const ALL = { label: true, switch: true, hidden: true, ariaHidden: true, notTabbable: true, tapHitsLabel: true };

/** A visible in-map sheet with an Add button, as a stable locator (by its place name). */
async function aSheet(page: Page) {
  await flyTo(page, 'Projects');
  const first = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
  await expect(first).toBeVisible(T);
  const name = (await first.getAttribute('aria-label'))!;
  return { name, sh: page.locator(`.msheet[aria-label="${name}"]`) };
}
async function addItems(page: Page, sh: Locator, titles: string[]) {
  await press(page, sh.locator('button.sh-add'));
  const input = sh.locator('form.sh-add input:not([data-hx])');
  for (const t of titles) {
    await input.fill(t);
    await press(page, sh.locator('.sh-add-save'));
    await expect(sh.locator('.sh-row', { hasText: t })).toHaveCount(1, T);
  }
  await press(page, sh.locator('.sh-add-cancel'));
  await page.waitForTimeout(600); // the sheet settles at its new size
}
const rowOrder = (sh: Locator) => sh.locator('.sh-row:not(.done) .sh-tt').allInnerTexts();
const HC = `hxe2e check ${Date.now() % 100000}`;

// every item these tests add has "hxe2e" in its title; they go again afterwards, so the specs that run
// later on the same stack find their sheets as they expect them
test.afterEach(async ({ page }) => {
  if (page.url().startsWith('about:')) return;
  await page
    .evaluate(async () => {
      const me = await (await fetch('/api/me')).json();
      for (let round = 0; round < 4; round++) {
        const r = await (await fetch('/api/search?q=hxe2e&limit=50&attachments=0')).json();
        const hits = ((Array.isArray(r) ? r : r.results) ?? []).filter((h: A) => String(h.title).includes('hxe2e'));
        if (!hits.length) return;
        for (const h of hits) await fetch(`/api/nodes/${h.id}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
      }
    })
    .catch(() => {});
});

test.describe('phone haptics: hidden switches', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'iphone'].includes(info.project.name), 'desktop + iphone'));
  test.setTimeout(300_000);

  test('every listed control has a hidden switch covering its tap target', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    const phone = await isPhone(page);
    const bad: string[] = [];
    const check = async (what: string, loc: Locator) => {
      if (!(await loc.count())) return bad.push(`${what}: not found`);
      const r = await hasHx(loc.first());
      for (const [k, v] of Object.entries(ALL)) if ((r as A)[k] !== v) bad.push(`${what}: ${k}`);
    };
    await check('zoom in', page.locator('.zoom button[aria-label="Zoom in"]'));
    await check('zoom out', page.locator('.zoom button[aria-label="Zoom out"]'));
    await check('compass', page.locator('.zoom .compass'));
    await check('settings button', page.locator('.settings > button.sq'));
    await check('tray button', page.locator('.tray > button.sq'));
    await check('AI mode toggle', page.locator('.search .ai-toggle'));

    const { name, sh } = await aSheet(page);
    await check('sheet ⋯', sh.locator(`button[aria-label="More for ${name}"]`));
    await check('sheet Add', sh.locator('button.sh-add'));
    await press(page, sh.locator('button.sh-add'));
    const input = sh.locator('form.sh-add input:not([data-hx])');
    await input.fill(HC);
    await check('segmented Note', sh.locator('.seg button[role="tab"]').nth(0));
    await check('segmented Task', sh.locator('.seg button[role="tab"]').nth(1));
    await check('add Cancel', sh.locator('.sh-add-cancel'));
    await check('add Save', sh.locator('.sh-add-save'));
    await press(page, sh.locator('.seg button[role="tab"]').nth(1)); // a task
    await press(page, sh.locator('.sh-add-save'));
    await expect(sh.locator('.sh-row', { hasText: HC })).toHaveCount(1, T);
    await press(page, sh.locator('.sh-add-cancel'));
    await check('undo', page.locator('.undo-bar button').first());
    const row = sh.locator('.sh-row', { hasText: HC });
    await check('task checkbox (sheet row)', row.locator('button.cb'));

    await press(page, sh.locator(`button[aria-label="More for ${name}"]`));
    await expect(page.locator('.ui4-menu')).toBeVisible(T);
    await check('menu item', page.locator('.ui4-menu [role="menuitem"]'));
    await page.keyboard.press('Escape');
    await expect(page.locator('.ui4-menu')).toHaveCount(0, T);

    // the note sheet
    await press(page, row.locator('.sh-tt'));
    const ns = page.locator('.nsheet');
    await expect(ns).toBeVisible(T);
    await page.waitForTimeout(450);
    await check('task checkbox (note sheet)', ns.locator('.ns-status'));
    await check('note ⋯', ns.locator('button[aria-label^="More for"]'));
    if (phone) {
      await check('note Back', ns.locator('.ns-back'));
      await check('bottom sheet grabber', ns.locator('.bs-grab'));
    } else await check('note ✕', ns.locator('.ui4-x'));
    await press(page, ns.locator('.ns-read'));
    await page.waitForTimeout(450);
    await check('note Done', ns.locator('.ns-done'));
    await press(page, ns.locator('.ns-done'));
    await press(page, phone ? ns.locator('.ns-back') : ns.locator('.ui4-x'));
    await expect(ns).toHaveCount(0, T);

    // suggestions tray
    await press(page, page.locator('.tray > button.sq'));
    await expect(page.locator('.tray.open .panel')).toBeVisible(T);
    await check('tray tab', page.locator('.tray .seg button').first());
    const sb = page.locator('.tray.open .sg .sb .btn');
    if (await sb.count()) {
      await check('approve', page.locator('.tray.open .sg .sb .btn.pri'));
      await check('dismiss', page.locator('.tray.open .sg .sb .btn:not(.pri)'));
    }
    await press(page, page.locator('.tray > button.sq'));

    // settings
    await press(page, page.locator('.settings > button.sq'));
    await expect(page.locator('.settings.open .panel')).toBeVisible(T);
    await page.waitForTimeout(300);
    await check('theme', page.locator('.settings .pp-seg button[role="radio"]'));
    await check('island style', page.locator('.settings .ui4-sw'));
    await check('accent', page.locator('.settings .sw-dot'));
    await press(page, page.locator('.settings > button.sq'));

    // the screen reader view is unchanged: buttons keep their role and name, no stray checkboxes
    await expect(page.getByRole('button', { name: 'Zoom in' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(1);
    expect(await page.getByRole('checkbox').count()).toBe(0);
    expect(bad).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a tap runs its action exactly once; keyboard and focus are unchanged', async ({ page }) => {
    await openMap(page);
    const phone = await isPhone(page);
    // toggles: a double run would close what the tap opened
    for (const [btn, open] of [
      ['.settings > button.sq', '.settings.open'],
      ['.tray > button.sq', '.tray.open'],
      ['.search .ai-toggle', '.search.ai'],
    ] as const) {
      const h0 = await hx(page);
      await press(page, page.locator(btn));
      await expect(page.locator(open), `${btn} opens`).toHaveCount(1, T);
      await page.waitForTimeout(250);
      await expect(page.locator(open), `${btn} stays open`).toHaveCount(1);
      expect(await hx(page), `${btn}: one switch toggle per tap`).toBe(h0 + 1);
      await press(page, page.locator(btn));
      await expect(page.locator(open), `${btn} closes`).toHaveCount(0, T);
    }

    // zoom in: one tap is one step (lands where one zoomIn() call from the same view lands)
    const dist = () => page.evaluate(() => (window as A).__atlas.rig.dist as number);
    await flyTo(page, 'region');
    const d0 = await dist();
    await page.evaluate(() => (window as A).__atlas.zoomIn());
    await settle(page);
    const one = await dist();
    await flyTo(page, 'region');
    expect(Math.abs((await dist()) / d0 - 1)).toBeLessThan(0.02);
    await press(page, page.locator('.zoom button[aria-label="Zoom in"]'));
    await settle(page);
    const tapped = await dist();
    expect(one / d0).toBeLessThan(0.98);
    expect(Math.abs(tapped / one - 1), 'one tap = one zoom step').toBeLessThan(0.03);

    // Save adds once; undo goes back one step
    const { sh } = await aSheet(page);
    const tag = `hxe2e${phone ? 'P' : 'D'}${Date.now() % 100000}`;
    await press(page, sh.locator('button.sh-add'));
    const input = sh.locator('form.sh-add input:not([data-hx])');
    await input.fill(`${tag} one`);
    // the segmented control keeps the keyboard in the text field
    await press(page, sh.locator('.seg button[role="tab"]').nth(1));
    await expect(input).toBeFocused();
    await expect(sh.locator('.seg button[role="tab"]').nth(1)).toHaveAttribute('aria-selected', 'true');
    await press(page, sh.locator('.seg button[role="tab"]').nth(0));
    await expect(input).toBeFocused();
    const h0 = await hx(page);
    await press(page, sh.locator('.sh-add-save'));
    await expect(sh.locator('.sh-row', { hasText: `${tag} one` })).toHaveCount(1, T);
    expect(await hx(page)).toBe(h0 + 1);
    await expect(input).toHaveValue('');
    await input.fill(`${tag} two`);
    await press(page, sh.locator('.sh-add-save'));
    await expect(sh.locator('.sh-row', { hasText: `${tag} two` })).toHaveCount(1, T);
    await page.waitForTimeout(400);
    expect(await sh.locator('.sh-row', { hasText: `${tag} one` }).count(), 'Save never adds twice').toBe(1);
    await press(page, sh.locator('.sh-add-cancel'));
    await expect(sh.locator('form.sh-add')).toHaveCount(0, T);
    await press(page, page.locator('.undo-bar button').first());
    await expect(sh.locator('.sh-row', { hasText: `${tag} two` })).toHaveCount(0, T);
    await page.waitForTimeout(400);
    await expect(sh.locator('.sh-row', { hasText: `${tag} one` }), 'undo goes back one step only').toHaveCount(1);

    // keyboard: Enter on a focused button clicks the button itself (no switch involved), once
    if (!phone) {
      const k0 = await hx(page);
      await page.locator('.settings > button.sq').focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('.settings.open')).toHaveCount(1, T);
      expect(await hx(page)).toBe(k0);
      await page.keyboard.press('Escape');
      await expect(page.locator('.settings.open')).toHaveCount(0, T);
    }
  });

  test('Haptics off in Settings removes every hidden switch; on brings them back', async ({ page }) => {
    await openMap(page);
    expect(await page.locator('label.hx').count()).toBeGreaterThan(3);
    await press(page, page.locator('.settings > button.sq'));
    await expect(page.locator('.settings.open .panel')).toBeVisible(T);
    const row = page.locator('.settings .pp-switch', { hasText: 'Haptics' }); // (Notifications has a switch row too)
    await row.scrollIntoViewIfNeeded();
    await press(page, row.locator('.t'));
    await expect(row.locator('input[role="switch"]')).not.toBeChecked();
    await expect(page.locator('label.hx')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('atlas.haptics'))).toBe('0');
    // controls still work without them, once per tap
    await press(page, page.locator('.settings > button.sq'));
    await expect(page.locator('.settings.open')).toHaveCount(0, T);
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await expect(page.locator('label.hx')).toHaveCount(0);
    await press(page, page.locator('.settings > button.sq'));
    await press(page, page.locator('.settings .pp-switch', { hasText: 'Haptics' }).locator('.t'));
    await expect(page.locator('.settings .pp-switch', { hasText: 'Haptics' }).locator('input[role="switch"]')).toBeChecked();
    expect(await page.locator('label.hx').count()).toBeGreaterThan(3);
    await press(page, page.locator('.settings > button.sq'));
  });

  test('a tick when the zoom crosses a level', async ({ page }) => {
    await openMap(page);
    await flyTo(page, 'region');
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    await flyTo(page, 'Projects');
    expect(await haptics(page)).toContain('select');
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    await flyTo(page, 'region');
    expect(await haptics(page)).toContain('select');
    // a zoom that stays inside a level: no tick
    await page.evaluate(() => ((window as A).__atlasHaptics = []));
    await page.evaluate(() => (window as A).__atlas.zoomOut());
    await settle(page);
    expect(await haptics(page)).not.toContain('select');
  });

  test('desktop: drag a row by mouse to reorder it in its sheet', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'mouse');
    await openMap(page);
    const { sh } = await aSheet(page);
    const tag = `hxe2eM${Date.now() % 100000}`;
    await addItems(page, sh, [`${tag} c`, `${tag} b`, `${tag} a`]); // newest on top: a, b, c
    const mine = async () => (await rowOrder(sh)).filter((t) => t.startsWith(tag));
    expect(await mine()).toEqual([`${tag} a`, `${tag} b`, `${tag} c`]);
    const a = (await sh.locator('.sh-row', { hasText: `${tag} a` }).boundingBox())!;
    const c = (await sh.locator('.sh-row', { hasText: `${tag} c` }).boundingBox())!;
    await page.mouse.move(a.x + 40, a.y + a.height / 2);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + 40, a.y + a.height / 2 + ((c.y + c.height - 3 - (a.y + a.height / 2)) * i) / 10);
    await expect(sh.locator('.sh-gap')).toHaveCount(1);
    await page.mouse.up();
    await expect.poll(mine).toEqual([`${tag} b`, `${tag} c`, `${tag} a`]);
    // it is saved: still in that order after a reload
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await flyTo(page, 'Projects');
    await expect.poll(mine, T).toEqual([`${tag} b`, `${tag} c`, `${tag} a`]);
  });
});

// ---------------------------------------------------------------- iPhone only

async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) {
  await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
}
async function swipe(page: Page, cdp: CDPSession, x: number, y: number, dy: number, steps: number, stepMs: number, hold = true) {
  await touch(cdp, 'touchStart', x, y);
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, 'touchMove', x, y + (dy * i) / steps);
    await page.waitForTimeout(stepMs);
  }
  if (hold) await touch(cdp, 'touchEnd');
}
/** Frame times (ms) while `run` goes: mean and p95. */
async function frames(page: Page, run: () => Promise<void>) {
  await page.evaluate(() => {
    const out: number[] = [];
    let last = performance.now();
    (window as A).__frames = out;
    const f = (t: number) => {
      out.push(t - last);
      last = t;
      if ((window as A).__frames === out) requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await run();
  const v: number[] = await page.evaluate(() => {
    const o = (window as A).__frames as number[];
    (window as A).__frames = null;
    return o.slice(1).sort((a, b) => a - b);
  });
  return { mean: v.reduce((a, b) => a + b, 0) / Math.max(1, v.length), p95: v[Math.floor(v.length * 0.95)] ?? 0, n: v.length };
}

test.describe('phone: bottom sheet, long-press rows', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(300_000);

  test('the note view is a bottom sheet: half, full, peek, swipe down closes; the map stays live above it', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    const cdp = await page.context().newCDPSession(page);
    const { sh } = await aSheet(page);
    const row = sh.locator('.sh-row').first();
    await row.locator('.sh-tt').tap();
    const ns = page.locator('.nsheet.bsheet');
    await expect(ns).toBeVisible(T);
    await expect(ns).toHaveAttribute('data-snap', 'half');
    await page.waitForTimeout(500);
    const H = await page.evaluate(() => innerHeight);
    const top = () => ns.evaluate((el) => el.getBoundingClientRect().top);
    const t0 = await top();
    expect(t0, 'half: the top edge near the middle').toBeGreaterThan(H * 0.4);
    expect(t0).toBeLessThan(H * 0.6);
    // below full the content doesn't scroll (a drag on it moves the sheet)
    expect(await ns.locator('.ns-scroll').evaluate((el) => getComputedStyle(el).overflowY)).toBe('hidden');
    // the bottom HUD rides on the sheet's top edge
    const zb = (await page.locator('.zoom').boundingBox())!;
    expect(zb.y + zb.height).toBeLessThanOrEqual(t0 + 1);
    await page.screenshot({ path: 'docs/screens/phone-sheet-half.png' });

    // the map above the sheet still pans
    const before = await page.evaluate(() => ({ ...(window as A).__atlas.rig.target }));
    const p = await page.evaluate((tp) => {
      for (let y = 150; y < tp - 40; y += 10)
        for (let x = 20; x < innerWidth - 150; x += 10) {
          let ok = true;
          for (let k = 0; k <= 130 && ok; k += 10) ok = document.elementFromPoint(x + k, y)?.tagName === 'CANVAS';
          if (ok) return { x, y };
        }
      return null;
    }, t0);
    expect(p, 'bare map above the sheet').not.toBeNull();
    await touch(cdp, 'touchStart', p!.x, p!.y);
    for (let i = 1; i <= 10; i++) {
      await touch(cdp, 'touchMove', p!.x + i * 12, p!.y);
      await page.waitForTimeout(16);
    }
    await touch(cdp, 'touchEnd');
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ ...(window as A).__atlas.rig.target }));
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(1);
    await expect(ns).toBeVisible();

    // drag the grabber up: full (60 fps check on the way)
    const g = (await ns.locator('.bs-grab').boundingBox())!;
    const perf = await frames(page, () => swipe(page, cdp, g.x + g.width / 2, g.y + g.height / 2, -(t0 - 120), 16, 16));
    console.log(`[phone-sheet] drag frame ms mean ${perf.mean.toFixed(1)} p95 ${perf.p95.toFixed(1)} (${perf.n} frames)`);
    await expect(ns).toHaveAttribute('data-snap', 'full');
    await page.waitForTimeout(500);
    expect(await ns.locator('.ns-scroll').evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
    await page.screenshot({ path: 'docs/screens/phone-sheet-full.png' });

    // drag the header down slowly, past half: peek
    const h = (await ns.locator('.ns-head').boundingBox())!;
    await swipe(page, cdp, h.x + h.width / 2, h.y + h.height / 2, H - h.y - 190, 24, 30);
    await expect(ns).toHaveAttribute('data-snap', 'peek');
    await page.waitForTimeout(500);
    const tp = await top();
    expect(tp, 'peek: only the title and first line show').toBeGreaterThan(H - 240);
    await expect(ns.locator('.ns-title')).toBeInViewport();
    await page.screenshot({ path: 'docs/screens/phone-sheet-peek.png' });

    // a flick up from peek goes up (momentum), a swipe down from peek closes
    const g2 = (await ns.locator('.bs-grab').boundingBox())!;
    await swipe(page, cdp, g2.x + g2.width / 2, g2.y + g2.height / 2, -70, 4, 8);
    await expect(ns).not.toHaveAttribute('data-snap', 'peek');
    await ns.locator('.bs-grab').tap(); // the grabber is also a button: tap = smaller/bigger
    await page.waitForTimeout(400);
    // down to peek, then away
    const g3 = (await ns.locator('.bs-grab').boundingBox())!;
    await swipe(page, cdp, g3.x + g3.width / 2, g3.y + g3.height / 2, H - g3.y - 150, 20, 30);
    await expect(ns).toHaveAttribute('data-snap', 'peek');
    await page.waitForTimeout(450);
    const g4 = (await ns.locator('.bs-grab').boundingBox())!;
    await swipe(page, cdp, g4.x + g4.width / 2, g4.y + g4.height / 2, 120, 5, 10);
    await expect(page.locator('.nsheet')).toHaveCount(0, T);
    // the HUD is back at the bottom
    await page.waitForTimeout(450);
    const zb2 = (await page.locator('.zoom').boundingBox())!;
    expect(zb2.y + zb2.height).toBeGreaterThan(H - 80);
    expect(errors).toEqual([]);
  });

  test('editing in the bottom sheet goes to full; Done comes back', async ({ page }) => {
    await openMap(page);
    const { sh } = await aSheet(page);
    await sh.locator('.sh-row').first().locator('.sh-tt').tap();
    const ns = page.locator('.nsheet.bsheet');
    await expect(ns).toHaveAttribute('data-snap', 'half', T);
    await ns.locator('.ns-read').tap();
    await expect(ns.locator('textarea')).toBeFocused();
    await expect(ns).toHaveAttribute('data-snap', 'full');
    await page.waitForTimeout(450);
    await expect(ns.locator('.ns-done')).toBeInViewport();
    await ns.locator('.ns-done').tap();
    await expect(ns.locator('textarea')).toHaveCount(0);
    await expect(ns).toHaveAttribute('data-snap', 'half', T);
    await ns.locator('.ns-back').tap();
    await expect(page.locator('.nsheet')).toHaveCount(0, T);
  });

  test('press and hold a row: it lifts, drags to a new spot (saved), or onto another row to link; a tap still opens, a swipe still pans', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    const cdp = await page.context().newCDPSession(page);
    const { sh } = await aSheet(page);
    const tag = `hxe2eL${Date.now() % 100000}`;
    await addItems(page, sh, [`${tag} c`, `${tag} b`, `${tag} a`]);
    const mine = async () => (await rowOrder(sh)).filter((t) => t.startsWith(tag));
    expect(await mine()).toEqual([`${tag} a`, `${tag} b`, `${tag} c`]);
    // a row's box as far as its list shows it (the list scrolls)
    const box = (t: string) =>
      sh.locator('.sh-row', { hasText: t }).evaluate((el) => {
        const r = el.getBoundingClientRect(), l = el.closest('.sh-list')!.getBoundingClientRect();
        const top = Math.max(r.top, l.top), bottom = Math.min(r.bottom, l.bottom);
        return { x: r.left, y: top, width: r.width, height: bottom - top };
      });
    const mid = (b: { y: number; height: number }) => b.y + b.height / 2;

    // a quick swipe never lifts
    let a = await box(`${tag} a`);
    await swipe(page, cdp, a.x + 60, mid(a), 60, 6, 16);
    await page.waitForTimeout(200);
    await expect(sh.locator('.sh-row.lifted')).toHaveCount(0);
    await flyTo(page, 'Projects');

    // hold still: it lifts
    a = await box(`${tag} a`);
    const c = await box(`${tag} c`);
    await touch(cdp, 'touchStart', a.x + 60, mid(a));
    await page.waitForTimeout(520);
    await expect(sh.locator('.sh-row.lifted')).toHaveCount(1);
    await expect(sh.locator('.sh-row.lifted')).toContainText(`${tag} a`);
    // drag it to the top edge of c (between b and c): the gap line shows there; the map does not pan
    const cam0 = await page.evaluate(() => ({ ...(window as A).__atlas.rig.target }));
    const toY = c.y + 5;
    const perf = await frames(page, async () => {
      for (let i = 1; i <= 12; i++) {
        await touch(cdp, 'touchMove', a.x + 60, mid(a) + ((toY - mid(a)) * i) / 12);
        await page.waitForTimeout(16);
      }
    });
    console.log(`[phone-row] lifted drag frame ms mean ${perf.mean.toFixed(1)} p95 ${perf.p95.toFixed(1)} (${perf.n} frames)`);
    await expect(sh.locator('.sh-gap')).toHaveCount(1);
    await expect(page.locator('.lk-ghost')).toContainText(`${tag} a`);
    await page.screenshot({ path: 'docs/screens/phone-row-lifted.png' });
    await touch(cdp, 'touchEnd');
    await expect.poll(mine).toEqual([`${tag} b`, `${tag} a`, `${tag} c`]);
    const cam1 = await page.evaluate(() => ({ ...(window as A).__atlas.rig.target }));
    expect(Math.hypot(cam1.x - cam0.x, cam1.z - cam0.z), 'the map stays put under a lifted row').toBeLessThan(1);
    await expect(page.locator('.nsheet'), 'the drop never opens the row').toHaveCount(0);

    // hold c and drop it onto the middle of a (the row above): linked
    await page.waitForTimeout(400);
    const c1 = await box(`${tag} c`);
    const a1 = await box(`${tag} a`);
    await touch(cdp, 'touchStart', c1.x + 60, mid(c1));
    await page.waitForTimeout(520);
    await expect(sh.locator('.sh-row.lifted')).toHaveCount(1);
    for (let i = 1; i <= 10; i++) {
      await touch(cdp, 'touchMove', c1.x + 60, mid(c1) + ((mid(a1) - mid(c1)) * i) / 10);
      await page.waitForTimeout(16);
    }
    await expect(sh.locator('.sh-row.over', { hasText: `${tag} a` })).toHaveCount(1);
    await touch(cdp, 'touchEnd');
    await expect(page.locator('.toast', { hasText: 'Linked' }).first()).toBeVisible(T);
    expect(await mine(), 'a link leaves the order alone').toEqual([`${tag} b`, `${tag} a`, `${tag} c`]);

    // a plain tap still opens the row
    await page.waitForTimeout(300);
    const b2 = await box(`${tag} b`);
    await page.touchscreen.tap(b2.x + 60, mid(b2));
    await expect(page.locator('.nsheet')).toBeVisible(T);
    await page.locator('.nsheet .ns-back').tap();

    // the order is saved on the server
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await flyTo(page, 'Projects');
    await expect.poll(mine, T).toEqual([`${tag} b`, `${tag} a`, `${tag} c`]);
    expect(errors).toEqual([]);
  });
});
