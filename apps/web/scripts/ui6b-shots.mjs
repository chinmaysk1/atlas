// UI6b review shots + one recording, against the production build behind the real server:
//   pnpm --filter @atlas/web build && pnpm exec tsx e2e/start-stack.ts   (fresh stack: fixtures seeded)
//   node apps/web/scripts/ui6b-shots.mjs [--only pdf,phone-pdf,blank,phone-blank] [--browser firefox] [--video]
// "blank" / "phone-blank" expect a wiped world (cli wipe-world --yes against that stack first).
// Writes docs/private/ui6b/ (gitignored). Drives the engine through ?atlasdebug (window.__atlas).
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const PORT = process.env.ATLAS_E2E_PORT ?? 4173;
const BASE = `http://localhost:${PORT}/?atlasdebug`;
const OUT = arg('--out', 'docs/private/ui6b');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const FF = arg('--browser', 'chromium') === 'firefox';
const VIDEO = process.argv.includes('--video');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });
const want = (k) => (ONLY?.length ? ONLY.includes(k) : !k.includes('blank'));
const ff = FF ? '-firefox' : '';
const FIX = join(import.meta.dirname, '../../../e2e/fixtures');

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, ...(FF ? {} : { isMobile: true }) };
const browser = FF
  ? await firefox.launch({ firefoxUserPrefs: { 'webgl.force-enabled': true, 'gfx.webrender.all': true, 'widget.windows.window_occlusion_tracking.enabled': false } })
  : await chromium.launch({ args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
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
  const vdir = video && VIDEO ? join(OUT, '_video') : null;
  const ctx = await browser.newContext({ ...opts, storageState: storage, ...(vdir ? { recordVideo: { dir: vdir, size: opts.viewport } } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('  PAGEERROR:', e.message);
  });
  page.on('console', (m) => {
    if (/Content[- ]Security[- ]Policy|Refused to/i.test(m.text()) || m.type() === 'error') {
      errors.push(`console ${m.type()}: ${m.text()}`);
      console.log('  CONSOLE:', m.text());
    }
  });
  await page.goto(BASE);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 90000 });
  await settle(page, 1500);
  return { ctx, page };
}
async function done(ctx, name) {
  await ctx.close();
  if (!VIDEO || !name) return;
  const dir = join(OUT, '_video');
  const f = readdirSync(dir).find((x) => x.endsWith('.webm'));
  if (f) renameSync(join(dir, f), join(OUT, `${name}${ff}.webm`));
  rmSync(dir, { recursive: true, force: true });
}
const settle = async (page, ms = 1800) => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}${ff}.png`) });
const idOf = (page, name) => page.evaluate((n) => [...window.__atlas.placed.values()].find((p) => p.e.name === n)?.e.id ?? null, name);
async function focus(page, name) {
  const id = await idOf(page, name);
  await page.evaluate((i) => window.__atlas.focusItem(i, null, 700), id);
  await settle(page);
  return id;
}

async function pdfFlow(page, phone) {
  const p = phone ? 'phone-' : '';
  const spot = await focus(page, 'Spotter');
  // each run uses its own note so every upload is real (not "already attached")
  const rowName = { 'desktop': 'Release checklist', 'phone': 'Voice callout test', 'desktop-firefox': 'Settings redesign', 'phone-firefox': 'Blind-test the new voice clips' }[`${phone ? 'phone' : 'desktop'}${ff}`];
  const row = page.locator(`.msheet[data-place="${spot}"] .sh-row`, { hasText: rowName });
  if (phone) await row.tap();
  else await row.click();
  await page.waitForSelector('.nsheet[style*="visible"] .ns-atts', { timeout: 15000 });
  await page.locator('.nsheet input[type=file]').setInputFiles([join(FIX, 'ui6-photo.png'), join(FIX, 'ui6-two-pages.pdf')]);
  await page.waitForSelector('.nsheet .ns-pdf.drawn', { timeout: 30000 });
  await page.waitForSelector('.nsheet .ns-att[data-kind="image"] img', { state: 'attached' });
  await page.waitForTimeout(800);
  await page.locator('.nsheet .ns-pdf').scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, `${p}pdf-1-preview`);
  const tap = (l) => (phone ? l.tap() : l.click());
  await tap(page.locator('.nsheet .ns-pdf-max'));
  await page.waitForSelector('.pv-body[data-page="1"]', { timeout: 30000 });
  await page.waitForTimeout(500);
  await shot(page, `${p}pdf-2-maximized`);
  await tap(page.locator('.pv').getByRole('button', { name: 'Next page' }));
  await page.waitForSelector('.pv-body[data-page="2"]', { timeout: 30000 });
  await page.waitForTimeout(400);
  await shot(page, `${p}pdf-3-page2`);
  await tap(page.locator('.pv').getByRole('button', { name: 'Zoom in' }));
  await tap(page.locator('.pv').getByRole('button', { name: 'Zoom in' }));
  await page.waitForTimeout(700);
  await shot(page, `${p}pdf-4-zoomed`);
  if (phone) await tap(page.locator('.pv .ui4-x'));
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await shot(page, `${p}pdf-5-closed`);
  await page.locator('.nsheet .ns-att[data-kind="image"]').scrollIntoViewIfNeeded();
  await tap(page.locator('.nsheet .ns-view-hit'));
  await page.waitForSelector('.pv img.pv-img');
  await page.waitForTimeout(700);
  await shot(page, `${p}image-1-lightbox`);
  await tap(page.locator('.pv').getByRole('button', { name: 'Zoom in' }));
  await page.waitForTimeout(500);
  await shot(page, `${p}image-2-zoomed`);
  if (phone) await tap(page.locator('.pv .ui4-x'));
  else await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
}

if (want('pdf')) {
  const { ctx, page } = await open(DESKTOP, true);
  await pdfFlow(page, false);
  await done(ctx, 'pdf-maximize');
}
if (want('phone-pdf')) {
  const { ctx, page } = await open(PHONE, false);
  await pdfFlow(page, true);
  await done(ctx, null);
}

// ---------- a wiped world: no areas at all (each run raises one; wipe again between runs) ----------
async function blank(opts, p, create) {
  const { ctx, page } = await open(opts, false);
  await shot(page, `${p}blank-1-island`);
  // a click in the middle (real land under the sea) starts the first area
  const box = page.viewportSize();
  const at = { x: box.width / 2, y: box.height / 2 + (opts.hasTouch ? 40 : 0) };
  if (opts.hasTouch) await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(900);
  await shot(page, `${p}blank-2-click-land`);
  if (create) {
    await page.getByPlaceholder('Name, e.g. Garden').fill('Garden');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(6000);
    await settle(page, 1500);
    await shot(page, `${p}blank-3-first-area`);
  }
  await done(ctx, null);
}
if (want('phone-blank')) await blank(PHONE, 'phone-', true);
if (want('blank')) await blank(DESKTOP, '', true);

writeFileSync(join(OUT, `errors${ff}${ONLY?.length ? '-' + ONLY.join('-') : ''}.json`), JSON.stringify(errors, null, 2));
console.log(errors.length ? `${errors.length} page errors` : 'no page errors');
await browser.close();
