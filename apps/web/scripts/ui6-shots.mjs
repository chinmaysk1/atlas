// UI round 6 review shots + recordings, against the production build behind the real server:
//   pnpm --filter @atlas/web build && pnpm exec tsx e2e/start-stack.ts   (fresh stack: fixtures seeded)
//   node apps/web/scripts/ui6-shots.mjs [--only note,phone,attach,move,menus] [--browser firefox] [--video]
// Writes docs/private/ui6/ (gitignored). Drives the engine through ?atlasdebug (window.__atlas).
// Headless Chromium has no PDF viewer (the PDF frame shows blank): the PDF shots that count are the
// --browser firefox ones (pdf.js).
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, firefox } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const PORT = process.env.ATLAS_E2E_PORT ?? 4173;
const BASE = arg('--url', `http://localhost:${PORT}/?atlasdebug`);
const OUT = arg('--out', 'docs/private/ui6');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const FF = arg('--browser', 'chromium') === 'firefox';
const VIDEO = process.argv.includes('--video');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });
const want = (k) => !ONLY?.length || ONLY.includes(k);
const ff = FF ? '-firefox' : '';
const FIX = join(import.meta.dirname, '../../../e2e/fixtures');

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, ...(FF ? {} : { isMobile: true }) };
const browser = FF
  ? await firefox.launch({ headless: !process.argv.includes('--headed'), firefoxUserPrefs: { 'webgl.force-enabled': true, 'gfx.webrender.all': true, 'widget.windows.window_occlusion_tracking.enabled': false, 'pdfjs.disabled': false } })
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
  const vdir = video && VIDEO ? join(OUT, '_video') : null;
  const ctx = await browser.newContext({ ...opts, storageState: storage, ...(vdir ? { recordVideo: { dir: vdir, size: opts.viewport } } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('  PAGEERROR:', e.message);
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

// ---------- note sheet (desktop) ----------
if (want('note')) {
  const { ctx, page } = await open(DESKTOP, true);
  const spot = await focus(page, 'Spotter');
  const sheet = page.locator(`.msheet[data-place="${spot}"]`);
  await shot(page, 'note-0-district');
  await sheet.locator('.sh-row').first().click();
  await page.waitForSelector('.nsheet[style*="visible"]');
  await page.waitForTimeout(500);
  await shot(page, 'note-1-open');
  // swap to another row
  await sheet.locator('.sh-row').nth(1).click();
  await page.waitForTimeout(500);
  await shot(page, 'note-2-swapped');
  // edit the body
  await page.locator('.nsheet .ns-read').click();
  await page.locator('.nsheet textarea').fill('Edited in the note sheet.\n\n- a **list**\n- of things');
  await page.waitForTimeout(1200);
  await shot(page, 'note-3-editing');
  await page.locator('.nsheet .ns-title').click();
  await page.waitForTimeout(300);
  await page.locator('.nsheet button[aria-label^="More for"]').click();
  await page.waitForTimeout(300);
  await shot(page, 'note-4-menu');
  await page.keyboard.press('Escape');
  await page.locator('.nsheet .ns-btn', { hasText: 'Connect' }).click();
  await page.waitForTimeout(400);
  await shot(page, 'note-5-connect');
  await page.keyboard.press('Escape');
  // camera moves: the pair follows
  await page.evaluate(() => window.__atlas.rig.flyTo({ ...window.__atlas.rig, target: window.__atlas.rig.target.clone().add({ x: 250, y: 0, z: 120 }) }, 600));
  await settle(page, 600);
  await shot(page, 'note-6-followed');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await shot(page, 'note-7-closed');
  await done(ctx, 'note-sheet');
}

// ---------- phone ----------
if (want('phone')) {
  const { ctx, page } = await open(PHONE, true);
  const spot = await focus(page, 'Spotter');
  await shot(page, 'phone-note-0-district');
  const row = page.locator(`.msheet[data-place="${spot}"] .sh-row`).first();
  await row.tap().catch(() => row.click());
  await page.waitForTimeout(700);
  await shot(page, 'phone-note-1-open');
  await page.locator('.nsheet .ns-back').tap().catch(() => page.locator('.nsheet .ns-back').click());
  await page.waitForTimeout(600);
  await shot(page, 'phone-note-2-back');
  await done(ctx, 'phone-note');
}

// ---------- move a whole landmark (area) + undo ----------
async function dragLabel(page, id, dx, dy) {
  const box = await page.locator(`.lbl[data-id="${id}"]`).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(x + (dx * i) / 20, y + (dy * i) / 20);
  return { x: x + dx, y: y + dy };
}
if (want('move')) {
  const { ctx, page } = await open(DESKTOP, true);
  await page.evaluate(() => window.__atlas.flyTo('region', 600));
  await settle(page);
  const area = await page.evaluate(() => [...window.__atlas.placed.values()].find((p) => p.e.kind === 'area' && p.e.name === 'Projects')?.e.id);
  await shot(page, 'move-0-before');
  await dragLabel(page, area, -260, 140);
  await page.waitForTimeout(400);
  await shot(page, 'move-1-dragging');
  await page.mouse.up();
  await page.waitForTimeout(2500);
  await settle(page, 800);
  await shot(page, 'move-2-dropped');
  // the visible Undo / Redo buttons (bottom left), not the shortcut
  await page.locator('.undo-bar button').first().click();
  await page.waitForTimeout(2500);
  await settle(page, 800);
  await shot(page, 'move-3-undone');
  await page.locator('.undo-bar button.redo').click();
  await page.waitForTimeout(2500);
  await settle(page, 800);
  await shot(page, 'move-4-redone');
  await done(ctx, 'move-landmark');
}

// ---------- attachments: image + PDF inline, search a word on page 2, remove + undo ----------
async function attachFlow(page, phone) {
  const spot = await focus(page, 'Spotter');
  // phone uses another note, so its run after the desktop one shows a real upload (not "already attached")
  const row = page.locator(`.msheet[data-place="${spot}"] .sh-row`, { hasText: phone ? 'Voice callout test' : 'Release checklist' });
  if (phone) await row.tap();
  else await row.click();
  await page.waitForSelector('.nsheet[style*="visible"] .ns-atts', { timeout: 15000 }).catch(async (e) => {
    await shot(page, 'debug-attach');
    throw e;
  });
  await page.locator('.nsheet input[type=file]').setInputFiles([join(FIX, 'ui6-photo.png'), join(FIX, 'ui6-two-pages.pdf')]);
  await page.waitForSelector('.nsheet .ns-att[data-kind="pdf"]', { timeout: 30000 });
  await page.waitForSelector('.nsheet .ns-att[data-kind="image"] img');
  await page.waitForTimeout(800);
  await page.locator('.nsheet .ns-atts').scrollIntoViewIfNeeded();
  await shot(page, `${phone ? 'phone-' : ''}attach-1-list`);
  await page.locator('.nsheet .ns-att[data-kind="pdf"] .tt').click();
  await page.waitForTimeout(1500);
  await page.locator('.nsheet .ns-att[data-kind="pdf"]').scrollIntoViewIfNeeded();
  await shot(page, `${phone ? 'phone-' : ''}attach-2-pdf`);
}
if (want('attach')) {
  const { ctx, page } = await open(DESKTOP, true);
  await attachFlow(page, false);
  // close, then find the PDF by a word on its page 2
  await page.keyboard.press('Escape');
  await page.locator('.search input').fill('zeppelin');
  await page.waitForSelector('.sdrop .sr.att', { timeout: 30000 });
  await page.waitForTimeout(400);
  await shot(page, 'attach-3-search');
  await page.locator('.sdrop .sr.att').first().click();
  await settle(page, 1500);
  await shot(page, 'attach-4-hit-opened');
  // remove + undo
  await page.locator('.nsheet .ns-att[data-kind="pdf"] button[aria-label^="Remove"]').click();
  await page.waitForTimeout(800);
  await shot(page, 'attach-5-removed');
  await page.locator('.toast button', { hasText: 'Undo' }).last().click();
  await page.waitForSelector('.nsheet .ns-att[data-kind="pdf"]');
  await page.waitForTimeout(600);
  await shot(page, 'attach-6-undone');
  await done(ctx, 'attachments');
}
if (want('phone-attach')) {
  const { ctx, page } = await open(PHONE, true);
  await attachFlow(page, true).catch(async (e) => {
    await shot(page, 'debug-phone-attach');
    throw e;
  });
  await done(ctx, 'phone-attachments');
}

// ---------- discoverability: label ⋯, sheet ⋯, Undo/Redo, Settings > Shortcuts ----------
if (want('menus')) {
  const { ctx, page } = await open(DESKTOP, true);
  const spot = await focus(page, 'Spotter');
  const lbl = page.locator('.lbl.district:not(.hide)').first();
  await lbl.hover();
  await page.waitForTimeout(300);
  await shot(page, 'menus-1-label-hover');
  await lbl.locator('.lbl-more').click();
  await page.waitForTimeout(300);
  await shot(page, 'menus-2-label-menu');
  await page.keyboard.press('Escape');
  const sheet = page.locator(`.msheet[data-place="${spot}"]`);
  await sheet.locator('.sh-row').first().hover();
  await page.waitForTimeout(300);
  await shot(page, 'menus-3-row-hover');
  await sheet.getByRole('button', { name: 'More for Spotter' }).click();
  await page.waitForTimeout(300);
  await shot(page, 'menus-4-sheet-menu');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForTimeout(500);
  await page.getByLabel('Keyboard shortcuts').scrollIntoViewIfNeeded();
  await shot(page, 'menus-5-shortcuts');
  await done(ctx, 'menus');
}
if (want('phone-menus')) {
  const { ctx, page } = await open(PHONE, true);
  await page.evaluate(() => window.__atlas.flyTo('region', 500));
  await settle(page);
  const lbl = page.locator('.lbl.area:not(.hide)').first();
  await lbl.tap();
  await page.waitForTimeout(500);
  await shot(page, 'phone-menus-1-label-tapped');
  await lbl.locator('.lbl-more').tap();
  await page.waitForTimeout(400);
  await shot(page, 'phone-menus-2-label-menu');
  await done(ctx, 'phone-menus');
}

writeFileSync(join(OUT, `errors${ff}.json`), JSON.stringify(errors, null, 2));
console.log(errors.length ? `${errors.length} page errors` : 'no page errors');
await browser.close();
