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
  ? await firefox.launch({ headless: !process.argv.includes('--headed'), firefoxUserPrefs: { 'webgl.force-enabled': true, 'layers.acceleration.force-enabled': true } })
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
  const vdir = video ? join(OUT, '_video') : null;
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

await browser.close();
console.log(errors.length ? `page errors: ${errors.length}` : 'no page errors');
