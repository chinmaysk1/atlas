// UI4 world review shots + short recordings, against the production build behind the real server:
//   pnpm --filter @atlas/web build && pnpm exec tsx e2e/start-stack.ts   (fresh stack: fixtures seeded)
//   node apps/web/scripts/ui4-world-shots.mjs [--only arcs,link,move,sizes,styles,focus,zoom,phone] [--browser chromium|firefox] [--video]
// Writes docs/private/ui4/world/ (gitignored). Drives the engine through ?atlasdebug (window.__atlas);
// input is Playwright's synthetic mouse/wheel only.
import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './ui4-browsers.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', `http://localhost:${process.env.ATLAS_E2E_PORT ?? 4173}/?atlasdebug`);
const OUT = arg('--out', 'docs/private/ui4/world');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const BROWSER = arg('--browser', 'chromium');
const VIDEO = process.argv.includes('--video');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });
const want = (k) => !ONLY?.length || ONLY.includes(k);

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: BROWSER === 'chromium' };
const browser = await launch(BROWSER);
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

async function open(opts, video = null) {
  await signIn();
  const ctx = await browser.newContext({ ...opts, storageState: storage, ...(video ? { recordVideo: { dir: OUT, size: opts.viewport } } : {}) });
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
/** Closes a context; a recorded video is renamed to `<name>.webm`. */
async function close({ ctx, page }, name) {
  const v = page.video();
  await ctx.close();
  if (v && name) renameSync(await v.path(), join(OUT, `${name}.webm`));
}
const settle = async (page, ms = 1800) => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const W = (page, fn, a) => page.evaluate(fn, a);
const idOf = (page, name) => W(page, (n) => [...window.__atlas.placed.values()].find((p) => p.e.name === n)?.e.id, name);
const fly = async (page, name, ms = 900) => {
  const id = name === 'region' ? 'region' : await idOf(page, name);
  await W(page, ([i, m]) => window.__atlas.flyTo(i, m), [id, ms]);
  await settle(page);
  return id;
};
const sfx = BROWSER === 'firefox' ? '-firefox' : '';

// ---------- arcs: always on, faded; brighter for the hovered/selected place
if (want('arcs')) {
  const s = await open(DESKTOP);
  const { page } = s;
  console.log('arcs:', await W(page, () => window.__atlas.arcCount));
  await fly(page, 'region');
  await shot(page, `arcs-region-desktop${sfx}`);
  await fly(page, 'Projects');
  await shot(page, `arcs-district-desktop${sfx}`);
  const sp = await idOf(page, 'Spotter');
  await W(page, (i) => window.__atlas.setArcHover(i), sp);
  await page.waitForTimeout(500);
  await shot(page, `arcs-hover-spotter-desktop${sfx}`);
  await close(s);
}

// ---------- phone
if (want('phone')) {
  const s = await open(PHONE);
  const { page } = s;
  await fly(page, 'region');
  await shot(page, `arcs-region-phone${sfx}`);
  await fly(page, 'Academics');
  await shot(page, `district-academics-phone${sfx}`);
  await close(s);
}

await browser.close();
console.log(errors.length ? `page errors: ${errors.length}` : 'no page errors');
