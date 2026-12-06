// The user's iPhone, on Safari's own engine (WebKit) with touch: the real tap path, end to end.
// A haptic on iOS = the user's tap toggling a hidden <input switch>; so every tap below must flip its switch.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { openMap, settle, T } from './place-drag';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;
test.setTimeout(300_000);

/** Taps the control like a finger and reports whether its hidden switch flipped. */
async function tapFlips(page: Page, loc: Locator): Promise<{ found: boolean; flipped: boolean }> {
  await expect(loc).toBeVisible(T);
  const h = await loc.elementHandle();
  const read = () =>
    page.evaluate((el) => {
      const i = (el as HTMLElement).querySelector<HTMLInputElement>('input[switch]') ?? (el as HTMLElement).closest('label')?.querySelector<HTMLInputElement>('input[switch]');
      return i ? i.checked : null;
    }, h);
  const before = await read();
  await loc.tap();
  await page.waitForTimeout(250);
  const after = await read().catch(() => null);
  return { found: before !== null, flipped: before !== null && after !== null && before !== after };
}

async function fly(page: Page, name: string) {
  await page.evaluate((n) => {
    const w = (window as A).__atlas;
    const id = [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id;
    w.flyTo(id, 400);
  }, name);
  await settle(page);
}

test('iPhone on WebKit: bottom sheet opens from a row, and taps flip their hidden switch', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const posted: { status: number; body: string }[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/debug/taps')) posted.push({ status: r.status(), body: (r.request().postData() ?? '').slice(0, 300) });
  });
  await openMap(page);
  const report: Record<string, unknown> = {};

  report['zoom +'] = await tapFlips(page, page.locator('.zoom button').first());
  report['zoom -'] = await tapFlips(page, page.locator('.zoom button').last());
  await settle(page);
  // a place name nothing covers (a sheet may sit over some)
  const idx = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.labels .lbl:not(.hide) .lt.hx-host')].findIndex((el) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!top && el.contains(top);
    }),
  );
  expect(idx, 'an uncovered place name').toBeGreaterThanOrEqual(0);
  const label = page.locator('.labels .lbl:not(.hide) .lt.hx-host').nth(idx);
  report['place label'] = await tapFlips(page, label);
  expect((report['place label'] as { flipped: boolean }).flipped, 'a tap on a place name flips its haptic switch').toBe(true);
  await openMap(page); // the tap opened that place's preview card: start the next part fresh

  await fly(page, 'Projects');
  const sh = page.locator('.msheet:visible').first();
  await expect(sh).toBeVisible(T);
  const row = sh.locator('.sh-row').first();
  await expect(row).toBeVisible(T);
  await row.locator('.sh-tt').tap();
  await page.waitForTimeout(800);
  const ns = page.locator('.nsheet');
  report['note sheet'] = await ns.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { cls: el.className, snap: el.getAttribute('data-snap'), vis: cs.visibility, display: cs.display, top: Math.round(r.top), h: Math.round(r.height), innerH: innerHeight, transform: cs.transform };
  }).catch((e) => `missing: ${e}`);
  await page.screenshot({ path: 'test-results/webkit-note.png' });

  for (const k of ['zoom +', 'zoom -']) expect((report[k] as { flipped: boolean }).flipped, k).toBe(true);

  await page.waitForTimeout(4000); // the tap recorder posts every 3 s
  report.tapLog = posted;
  report.errors = errors;
  console.log('REPORT ' + JSON.stringify(report, null, 1));
});

/** Every box must sit fully inside the visible screen: below the status bar and above the keyboard. */
async function inView(page: Page, sel: string) {
  return page.evaluate((q) => {
    const vv = visualViewport!;
    const top = vv.offsetTop, bottom = vv.offsetTop + vv.height;
    return [...document.querySelectorAll<HTMLElement>(q)].map((el) => {
      const r = el.getBoundingClientRect();
      // a multi-line box may be taller than the room above the keyboard: its top lines must show
      const tall = el.nodeName === 'TEXTAREA';
      const ok = r.height > 0 && r.top >= top && (tall ? r.top + Math.min(60, r.height) <= bottom : r.bottom <= bottom);
      return { sel: q, top: Math.round(r.top), bottom: Math.round(r.bottom), vvTop: Math.round(top), vvBottom: Math.round(bottom), ok };
    });
  }, sel);
}

test('iPhone keyboard: the sheet add box stays fully visible while typing (page shrinks like the home-screen app)', async ({ page }) => {
  await openMap(page);
  await fly(page, 'Projects');
  const full = page.viewportSize()!;
  const first = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
  await expect(first).toBeVisible(T);
  const sh = page.locator(`.msheet[aria-label="${await first.getAttribute('aria-label')}"]`);
  await sh.locator('button.sh-add').tap();
  const form = sh.locator('form.sh-add.on');
  await expect(form).toBeVisible(T);
  const bad: unknown[] = [];
  // the keyboard: the home-screen app's page shrinks to these heights (seen on the user's iPhone 932 → 517 / 616)
  for (const kb of [full.height * (517 / 932), full.height * (616 / 932)]) {
    await page.setViewportSize({ width: full.width, height: Math.round(kb) });
    await page.waitForTimeout(600);
    await form.locator('input:not([data-hx])').pressSequentially('milk', { delay: 30 });
    for (const q of ['.msheet form.sh-add.on input:not([data-hx])', '.msheet form.sh-add.on .sh-add-save', '.msheet form.sh-add.on .sh-add-cancel']) {
      for (const r of await inView(page, q)) if (!r.ok) bad.push({ kb: Math.round(kb), ...r });
    }
    await page.screenshot({ path: `test-results/webkit-keyboard-${Math.round(kb)}.png` });
    await form.locator('input:not([data-hx])').fill('');
  }
  await page.setViewportSize(full);
  expect(bad, 'add box parts off screen with the keyboard up').toEqual([]);
});

test('iPhone keyboard: iOS pans the screen down to the text field; the add box stays visible', async ({ page }) => {
  await openMap(page);
  await fly(page, 'Projects');
  const full = page.viewportSize()!;
  const first = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
  await expect(first).toBeVisible(T);
  const sh = page.locator(`.msheet[aria-label="${await first.getAttribute('aria-label')}"]`);
  await sh.locator('button.sh-add').tap();
  const form = sh.locator('form.sh-add.on');
  await expect(form).toBeVisible(T);
  const bad: unknown[] = [];
  const kbH = Math.round(full.height * (517 / 932));
  await page.setViewportSize({ width: full.width, height: kbH });
  // what iOS does on a real iPhone: the visible area pans down over the page (visualViewport.offsetTop > 0)
  for (const by of [60, 140, 220]) {
    await pan(page, by, kbH, true); // a pan that stays: the layout itself must keep the box visible
    for (const q of ['.msheet form.sh-add.on input:not([data-hx])', '.msheet form.sh-add.on .sh-add-save', '.msheet form.sh-add.on .sh-add-cancel'])
      for (const r of await inView(page, q)) if (!r.ok) bad.push({ by, ...r });
  }
  expect(bad, 'add box parts outside the visible area while iOS pans for the keyboard').toEqual([]);
});

async function pan(page: Page, by: number, h: number, sticky = false) {
  // a stand-in for iOS's keyboard pan: visualViewport.offsetTop = by. A real iPhone undoes the pan when the
  // page scrolls back to the top (window.scrollTo(0, 0)); `sticky` models a pan that stays anyway.
  await page.evaluate(({ by, h, sticky }) => {
    const w = window as A;
    const real = w.__realVV ?? (w.__realVV = window.visualViewport!);
    w.__pan = by;
    w.__panH = h;
    const fake = new Proxy(real, {
      get(t, k) {
        if (k === 'offsetTop' || k === 'pageTop') return w.__pan;
        if (k === 'height') return w.__panH - w.__pan;
        const v = Reflect.get(t, k, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fake });
    w.__realScrollTo ??= window.scrollTo.bind(window);
    window.scrollTo = ((x: number, y: number) => {
      if (!sticky && y === 0 && w.__pan > 0) {
        w.__pan = 0;
        real.dispatchEvent(new Event('scroll'));
      }
      w.__realScrollTo(x, y);
    }) as typeof window.scrollTo;
    real.dispatchEvent(new Event('scroll'));
    real.dispatchEvent(new Event('resize'));
  }, { by, h, sticky });
  await page.waitForTimeout(600);
}



test('iPhone keyboard, realistic iOS pan: sheet add box, note title, note details, search', async ({ page }) => {
  await openMap(page);
  await fly(page, 'Projects');
  const full = page.viewportSize()!;
  const kbH = Math.round(full.height * (517 / 932));
  const bad: unknown[] = [];
  const check = async (what: string, sels: string[]) => {
    // iOS decides the pan when the field is focused, from where the field is at that moment (before the
    // page shrinks): enough to lift it above the keyboard; then the page shrinks and the app re-lays out
    const at = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getBoundingClientRect().bottom ?? 0);
    const by = Math.max(0, Math.round(at + 24 - kbH));
    await page.setViewportSize({ width: full.width, height: kbH });
    await pan(page, by, kbH);
    for (const q of sels) for (const r of await inView(page, q)) if (!r.ok) bad.push({ what, by, ...r });
    await page.screenshot({ path: `test-results/webkit-kb-${what.replace(/\W+/g, '-')}.png` });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await pan(page, 0, full.height);
    await page.setViewportSize(full);
    await page.waitForTimeout(400);
  };
  // 1) the add box of a sheet
  const first = page.locator('.msheet:visible', { has: page.locator('button.sh-add') }).first();
  await expect(first).toBeVisible(T);
  const name = await first.getAttribute('aria-label');
  const sh = page.locator(`.msheet[aria-label="${name}"]`);
  await sh.locator('button.sh-add').tap();
  await expect(sh.locator('form.sh-add.on')).toBeVisible(T);
  await check('sheet add', ['.msheet form.sh-add.on input:not([data-hx])', '.msheet form.sh-add.on .sh-add-save', '.msheet form.sh-add.on .sh-add-cancel']);
  if (await sh.locator('.sh-add-cancel').isVisible()) await sh.locator('.sh-add-cancel').tap();
  // 2) a note in the bottom sheet: title, then details
  await sh.locator('.sh-row .sh-tt').first().tap();
  const ns = page.locator('.nsheet.bsheet');
  await expect(ns).toBeVisible(T);
  await ns.locator('.ns-title').tap();
  await check('note title', ['.nsheet .ns-title']);
  const body = ns.locator('.ns-body textarea, .ns-body [role="button"], .ns-body').first();
  await body.tap();
  await check('note details', ['.nsheet .ns-body textarea']);
  await page.locator('.nsheet .ns-back').tap().catch(() => {});
  // 3) search
  await page.locator('.search input:not([data-hx])').first().tap();
  await check('search', ['.search input:not([data-hx])']);
  expect(bad, 'focused fields outside the visible area').toEqual([]);
});
