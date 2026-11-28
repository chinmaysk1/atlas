// UI round 4 (panels) review shots + recordings, against the production build behind the real server:
//   pnpm --filter @atlas/web build && pnpm exec tsx e2e/start-stack.ts   (fresh stack: fixtures seeded)
//   node apps/web/scripts/ui4-panels-shots.mjs [--only x,edit,settings,approve,motion,phone] [--browser firefox] [--headed]
// Writes docs/private/ui4/panels/ (gitignored). Drives the engine through ?atlasdebug (window.__atlas).
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const PORT = process.env.ATLAS_E2E_PORT ?? 4173;
const BASE = arg('--url', `http://localhost:${PORT}/?atlasdebug`);
const OUT = arg('--out', 'docs/private/ui4/panels');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const FF = arg('--browser', 'chromium') === 'firefox';
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });
const want = (k) => !ONLY?.length || ONLY.includes(k);
const tag = FF ? '-firefox' : '';

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, ...(FF ? {} : { isMobile: true }) };
const browser = FF
  ? await firefox.launch({ headless: !process.argv.includes('--headed'), firefoxUserPrefs: { 'webgl.force-enabled': true, 'gfx.webrender.all': true, 'widget.windows.window_occlusion_tracking.enabled': false, 'dom.min_background_timeout_value': 4, 'dom.timeout.enable_budget_timer_throttling': false } })
  : await chromium.launch({ headless: !process.argv.includes('--headed'), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
const errors = [];
let storage = null;

async function signIn() {
  if (storage) return;
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForSelector('input, .map', { timeout: 60000 });
  if (await page.getByRole('heading', { name: 'Create your account' }).isVisible()) {
    const code = readFileSync(join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt'), 'utf8').trim();
    await page.getByLabel('Setup code').fill(code);
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password', { exact: true }).fill(PASS);
    await page.getByLabel('Confirm password').fill(PASS);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else if (await page.getByLabel('Username').isVisible().catch(() => false)) {
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await page.waitForSelector('.map', { timeout: 60000 });
  storage = await ctx.storageState();
  await ctx.close();
}

async function open(opts, video) {
  await signIn();
  const vdir = video && !process.argv.includes('--novideo') ? join(OUT, '_video') : null;
  const ctx = await browser.newContext({ ...opts, storageState: storage, ...(vdir ? { recordVideo: { dir: vdir, size: opts.viewport } } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('  PAGEERROR:', e.message);
  });
  page.on('console', (m) => m.type() === 'error' && console.log('  console:', m.text()));
  await page.goto(BASE);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 90000 });
  await settle(page, 1500);
  return { ctx, page };
}
/** Closes a recording context and moves its webm to OUT/<name>.webm. */
async function saveVideo(ctx, name) {
  if (process.argv.includes('--novideo')) return ctx.close();
  await ctx.close();
  const dir = join(OUT, '_video');
  const f = readdirSync(dir).find((x) => x.endsWith('.webm'));
  if (f) renameSync(join(dir, f), join(OUT, `${name}${tag}.webm`));
  rmSync(dir, { recursive: true, force: true });
}
const settle = async (page, ms = 1800) => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}${tag}.png`) });
const W = (page, fn, a) => page.evaluate(fn, a);
const idOf = (page, name) => W(page, (n) => [...window.__atlas.placed.values()].find((p) => p.e.name === n)?.e.id, name);
const fly = async (page, name) => {
  const id = await idOf(page, name);
  await W(page, (i) => window.__atlas.flyTo(i, 900), id);
  await settle(page);
  return id;
};
const onPlace = (page, id) =>
  W(page, (i) => {
    const a = window.__atlas.anchorOf(i);
    return { x: a.x, y: a.y + 14 };
  }, id);
const openLand = (page, far) =>
  W(
    page,
    ({ far }) => {
      const w = window.__atlas;
      const ents = [...w.placed.values()];
      let best = null;
      for (let y = 160; y < innerHeight - 120; y += 24)
        for (let x = 80; x < innerWidth - 120; x += 24) {
          const g = w.groundAt(x, y);
          if (!g || w.terrain.relAt(g.x, g.z) < 8) continue;
          const d = Math.min(...ents.map((p) => Math.hypot(p.x - g.x, p.z - g.z)));
          if (d < far) continue;
          const c = Math.hypot(x - innerWidth / 2, y - innerHeight / 2);
          if (!best || c < best.c) best = { x, y, c };
        }
      return best;
    },
    { far },
  );
/** The first visible sheet row (optionally in a given place's sheet). */
const firstRow = (page, place) =>
  page.evaluate((pl) => {
    const sel = pl ? `.msheet[data-place="${pl}"] .sh-row` : '.msheet .sh-row';
    const el = [...document.querySelectorAll(sel)].find((e) => e.closest('.msheet').style.visibility === 'visible');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { id: el.dataset.item, x: r.left + r.width / 2, y: r.top + r.height / 2, title: el.querySelector('.sh-tt')?.textContent };
  }, place);

// ---- desktop
if (want('x')) {
  const { ctx, page } = await open(DESKTOP);
  // quick add at a click, with its ✕
  await fly(page, 'Projects');
  const spot = await idOf(page, 'Spotter');
  const p = await onPlace(page, spot);
  await page.mouse.click(p.x, p.y);
  await page.waitForSelector('.qadd');
  await page.waitForTimeout(250);
  await shot(page, 'x-quick-add-desktop');
  await page.click('.qadd .ui4-x');
  await page.waitForSelector('.qadd', { state: 'detached' });
  // new place at a click
  const pt = await openLand(page, 260);
  if (pt) {
    await page.mouse.click(pt.x, pt.y);
    await page.waitForSelector('.qadd');
    await page.waitForTimeout(250);
    await shot(page, 'x-new-place-desktop');
    await page.click('.qadd .ui4-x');
  }
  // move mode
  await page.hover(`.msheet[data-place="${spot}"] .sh-head`).catch(() => {});
  const mv = page.locator(`.msheet[data-place="${spot}"] .sh-ib[aria-label^="Move"]`);
  if (await mv.count()) {
    await mv.click();
    await page.waitForTimeout(250);
    await shot(page, 'x-move-desktop');
    await page.click('.move-hint .ui4-x');
  }
  // search
  await page.click('.search input');
  await page.keyboard.type('brake');
  await page.waitForTimeout(500);
  await shot(page, 'x-search-desktop');
  await page.click('.search .ui4-x');
  // tray and settings
  await page.click('.tray > .sq');
  await page.waitForTimeout(350);
  await shot(page, 'x-tray-desktop');
  await page.click('.tray .ui4-x');
  await page.click('.settings > .sq');
  await page.waitForTimeout(350);
  await shot(page, 'x-settings-desktop');
  await page.click('.settings .ui4-x');
  await page.waitForTimeout(300);
  await ctx.close();
}

if (want('edit')) {
  const { ctx, page } = await open(DESKTOP, true);
  const spot = await fly(page, 'Projects').then(() => idOf(page, 'Spotter'));
  // a row: hover shows Edit and Delete
  const row = await firstRow(page, spot);
  await page.mouse.move(row.x, row.y, { steps: 6 });
  await page.waitForTimeout(400);
  await shot(page, 'edit-row-hover-desktop');
  await page.click(`.sh-row[data-item="${row.id}"] .sh-acts button[title="Edit"]`);
  await page.keyboard.type('Voice callout test, round 2');
  await page.waitForTimeout(300);
  await shot(page, 'edit-row-editing-desktop');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  await shot(page, 'edit-row-saved-desktop');
  // delete with Undo
  await page.mouse.move(row.x, row.y, { steps: 4 });
  await page.waitForTimeout(250);
  await page.click(`.sh-row[data-item="${row.id}"] .sh-acts button[title="Delete"]`);
  await page.waitForTimeout(500);
  await shot(page, 'delete-row-undo-toast-desktop');
  await page.locator('.toast .link', { hasText: 'Undo' }).last().click();
  await page.waitForTimeout(900);
  await shot(page, 'delete-row-undone-desktop');
  // sheet More menu
  await page.hover(`.msheet[data-place="${spot}"] .sh-head`);
  await page.click(`.msheet[data-place="${spot}"] .sh-ib[aria-label^="More"]`);
  await page.waitForTimeout(300);
  await shot(page, 'place-more-menu-desktop');
  await page.click('.ui4-menu button:text("Rename")');
  await page.waitForTimeout(250);
  await page.keyboard.type('Spotter AI');
  await shot(page, 'place-rename-desktop');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  await shot(page, 'place-renamed-desktop');
  // right-click an area label: rename from the label
  await W(page, () => window.__atlas.flyTo('region', 900));
  await settle(page);
  const proj = await idOf(page, 'Projects');
  const lb = await page.locator(`.lbl[data-id="${proj}"]`).boundingBox();
  await page.mouse.click(lb.x + lb.width / 2, lb.y + lb.height / 2, { button: 'right' });
  await page.waitForTimeout(300);
  await shot(page, 'label-menu-desktop');
  await page.click('.ui4-menu button:text("Rename")');
  await page.keyboard.type('Builds');
  await page.waitForTimeout(250);
  await shot(page, 'label-rename-desktop');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  await shot(page, 'label-renamed-desktop');
  // delete an area with places in it: asks once
  await page.mouse.click(lb.x + lb.width / 2, lb.y + lb.height / 2, { button: 'right' });
  await page.click('.ui4-menu button:text("Delete")');
  await page.waitForTimeout(350);
  await shot(page, 'area-delete-confirm-desktop');
  await page.click('.ui4-confirm .btn.danger');
  await page.waitForTimeout(1200);
  await shot(page, 'area-deleted-undo-desktop');
  await page.locator('.toast .link', { hasText: 'Undo' }).last().click();
  await settle(page, 2000);
  await shot(page, 'area-undone-desktop');
  await saveVideo(ctx, 'edit-delete-undo');
}

if (want('settings')) {
  const { ctx, page } = await open(DESKTOP, true);
  await fly(page, 'Academics');
  await page.click('.settings > .sq');
  await page.waitForTimeout(400);
  await shot(page, 'settings-theme-island-desktop');
  await page.click('.ui4-look [role=radio]:text("Dark")');
  await page.waitForTimeout(900);
  await shot(page, 'settings-dark-theme-auto-island-desktop');
  await page.click('.ui4-sw[title="Day"]');
  await page.waitForTimeout(900);
  await shot(page, 'settings-dark-theme-day-island-desktop');
  await page.click('.ui4-sw[title="Your own colors"]');
  await page.waitForTimeout(500);
  await shot(page, 'settings-custom-desktop');
  // live preview: set a color through the picker input (the native dialog can't be scripted)
  await page.evaluate(() => {
    const el = document.querySelector('.ui4-crow input[aria-label="Land, low"]');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, '#7fb069');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(700);
  await shot(page, 'settings-custom-preview-desktop');
  await page.evaluate(() => document.querySelector('.ui4-crow input[aria-label="Land, low"]').dispatchEvent(new Event('change', { bubbles: true })));
  await page.waitForTimeout(800);
  await page.click('.ui4-look [role=radio]:text("Light")');
  await page.waitForTimeout(900);
  await shot(page, 'settings-light-theme-custom-island-desktop');
  await page.click('.ui4-sw[title="Follows the theme"]');
  await page.waitForTimeout(600);
  await page.click('.settings .ui4-x');
  await page.waitForTimeout(400);
  await saveVideo(ctx, 'settings-menu');
}

if (want('approve')) {
  const { ctx, page } = await open(DESKTOP, true);
  await page.click('.tray > .sq');
  await page.waitForTimeout(500);
  await shot(page, 'approve-tray-desktop');
  const row = page.locator('.tray .sg', { hasText: 'Submit lab 5' });
  const cam0 = await W(page, () => window.__atlas.rig.target.clone());
  await row.locator('button', { hasText: 'Approve' }).click();
  await page.waitForTimeout(700);
  await shot(page, 'approve-flying-desktop');
  await page.waitForFunction(() => !window.__atlas.rig.flying, null, { timeout: 8000 }).catch(() => {});
  await page.waitForSelector('.sh-row.ui4-pulse', { timeout: 6000 }).catch(() => console.log('  no pulse row'));
  await page.waitForTimeout(350);
  await shot(page, 'approve-arrived-pulse-desktop');
  const cam1 = await W(page, () => window.__atlas.rig.target.clone());
  console.log('  camera moved', Math.round(Math.hypot(cam1.x - cam0.x, cam1.z - cam0.z)), 'm');
  await page.waitForTimeout(1500);
  await saveVideo(ctx, 'approve-fly-pulse');
}

if (want('motion')) {
  // a menu opening and closing (tray, settings, search, quick add, card), recorded; plus frame timing of the panel animations
  const { ctx, page } = await open(DESKTOP, true);
  await fly(page, 'Academics');
  const frames = async (label, act) => {
    await page.evaluate(() => {
      window.__ft = [];
      window.__lt = [];
      window.__po?.disconnect();
      try {
        window.__po = new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__lt.push(Math.round(e.duration))));
        window.__po.observe({ type: 'longtask' });
      } catch {
        /* Firefox: no longtask */
      }
      let last = performance.now();
      const f = (t) => {
        window.__ft.push(t - last);
        last = t;
        if (window.__ft.length < 40) requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    });
    await act();
    await page.waitForTimeout(700);
    const [ft, lt] = await page.evaluate(() => [window.__ft.slice(1), window.__lt]);
    const s = [...ft].sort((a, b) => a - b);
    console.log(`  ${label}: median ${s[s.length >> 1]?.toFixed(1)} ms, worst ${s[s.length - 1]?.toFixed(1)} ms over ${s.length} frames; long tasks: ${lt.join(', ') || 'none'}`);
  };
  await frames('tray open', () => page.click('.tray > .sq'));
  await page.waitForTimeout(150);
  await shot(page, 'motion-tray-mid-desktop');
  await frames('tray close', () => page.click('.tray .ui4-x'));
  await frames('settings open', () => page.click('.settings > .sq'));
  await frames('settings close', () => page.click('.settings .ui4-x'));
  await frames('settings open again', () => page.click('.settings > .sq'));
  await frames('settings close again', () => page.click('.settings .ui4-x'));
  await frames('search open', () => page.click('.search input'));
  await page.keyboard.type('quiz');
  await page.waitForTimeout(500);
  await frames('search close', () => page.click('.search .ui4-x'));
  const row = await firstRow(page);
  if (row) {
    await frames('card open', () => page.mouse.click(row.x - 40, row.y));
    await shot(page, 'motion-card-desktop');
    await frames('card close', () => page.click('.pcard .x'));
  }
  await saveVideo(ctx, 'menus-open-close');
}

if (want('phone')) {
  const { ctx, page } = await open(PHONE);
  await fly(page, 'Projects');
  await shot(page, 'phone-sheets');
  const spot = await idOf(page, 'Spotter');
  const more = page.locator(`.msheet[data-place="${spot}"] .sh-ib[aria-label^="More"]`);
  if (await more.count()) {
    await more.tap();
    await page.waitForTimeout(300);
    await shot(page, 'phone-place-menu');
    await page.keyboard.press('Escape');
  }
  await page.locator('.settings > .sq').tap();
  await page.waitForTimeout(400);
  await shot(page, 'phone-settings');
  await page.locator('.settings .ui4-x').tap();
  await page.locator('.tray > .sq').tap();
  await page.waitForTimeout(400);
  await shot(page, 'phone-tray');
  await page.locator('.tray .ui4-x').tap();
  await page.locator('.search input').tap();
  await page.keyboard.type('brake');
  await page.waitForTimeout(500);
  await shot(page, 'phone-search');
  await page.locator('.search .ui4-x').tap();
  const row = await firstRow(page, spot);
  if (row) {
    await page.touchscreen.tap(row.x, row.y);
    await page.waitForTimeout(600);
    await shot(page, 'phone-card');
  }
  await ctx.close();
}

await browser.close();
console.log(errors.length ? `page errors: ${errors.length}` : 'no page errors');
