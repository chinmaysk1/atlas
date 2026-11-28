// Screenshots of the map UI from the PRODUCTION build behind the real server (signed in), real GPU.
// Start the stack first, e.g. on a side port:
//   ATLAS_E2E_PORT=4174 ATLAS_E2E_PG_PORT=54331 ATLAS_E2E_DATA=<dir> pnpm exec tsx e2e/start-stack.ts
//   ATLAS_E2E_DATA=<dir> node apps/web/scripts/ui-shots.mjs [--url http://localhost:4174] [--out docs/private/p1-ui] [--only a,b] [--prefix x]
// Any page error is printed and makes the run exit non-zero.
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', 'http://localhost:4174');
const OUT = arg('--out', 'docs/private/p1-ui');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const PREFIX = arg('--prefix', '');
const DATA = process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };

const browser = await chromium.launch({
  headless: !process.argv.includes('--headed'),
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
});
const errors = [];

async function signIn(page) {
  await page.goto(BASE);
  await page.waitForSelector('.map, form', { timeout: 30000 });
  if (await page.locator('.map').count()) return;
  if (await page.getByRole('heading', { name: 'Create your account' }).isVisible()) {
    await page.getByLabel('Setup code').fill(readFileSync(join(DATA, 'setup-code.txt'), 'utf8').trim());
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password', { exact: true }).fill(PASS);
    await page.getByLabel('Confirm password').fill(PASS);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
}

let storage;
async function open(o, { view } = {}) {
  const ctx = await browser.newContext({ ...o, storageState: storage });
  await ctx.addInitScript((v) => {
    localStorage.setItem('atlas.style.v1', JSON.stringify({ palette: 'day', accents: { primary: '#0a84ff', secondary: '#34c759' } }));
    if (v) localStorage.setItem('atlas.placeView', v);
  }, view ?? null);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('  pageerror:', e.message);
  });
  page.on('console', (m) => m.type() === 'error' && console.log('  console:', m.text()));
  await signIn(page);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 60000 });
  storage ??= await ctx.storageState();
  await page.waitForTimeout(3500);
  return { ctx, page };
}
const shot = (page, name) => page.screenshot({ path: join(OUT, `${PREFIX}${name}.png`) });
const settle = (page, ms = 3200) => page.waitForTimeout(ms);
const goPlace = async (page, q = 'Spotter') => {
  await page.getByLabel('Search or add a thought').fill(q);
  await page.keyboard.press('Enter');
  await page.getByLabel('Search or add a thought').blur();
  await settle(page, 4500);
};
const pinXY = (page, id) => page.evaluate((i) => {
  const r = document.querySelector(`.pin[data-pin="${i}"] .pin-dot`).getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, id);

const shots = {
  async hud() {
    for (const [o, n] of [[DESKTOP, 'desktop'], [PHONE, 'phone']]) {
      const { ctx, page } = await open(o);
      await page.locator('.lbl.area[data-id="projects"]').click();
      await settle(page);
      await shot(page, `hud-${n}`);
      await ctx.close();
    }
  },
  async peek() {
    const { ctx, page } = await open(DESKTOP);
    await page.locator('.lbl.area[data-id="projects"]').hover();
    await settle(page, 900);
    await shot(page, 'area-hover-region');
    await page.locator('.lbl.area[data-id="academics"]').click();
    await settle(page);
    await page.locator('.lbl.district[data-id="calpoly"]').hover();
    await settle(page, 900);
    await shot(page, 'area-hover-district');
    await ctx.close();
    const ph = await open(PHONE);
    await ph.page.locator('.lbl.area[data-id="projects"]').tap();
    await settle(ph.page, 900);
    await shot(ph.page, 'phone-area-tap');
    await ph.ctx.close();
  },
  async card() {
    const { ctx, page } = await open(DESKTOP);
    await goPlace(page);
    const p = await pinXY(page, 'p3');
    await page.mouse.move(p.x, p.y);
    await settle(page, 700);
    await shot(page, 'pin-hover');
    await page.mouse.click(p.x, p.y);
    await settle(page, 800);
    await shot(page, 'card-expanded');
    // edit in place
    await page.locator('.pc-body .md').first().click();
    await page.locator('.pc-edit textarea').fill('Try **left and right** callouts with two cars alongside.\n- Clear call lands on time\n- Check `3-wide`');
    await settle(page, 300);
    await shot(page, 'card-editing');
    await page.keyboard.press('Control+Enter');
    await settle(page, 300);
    await shot(page, 'card-edited');
    // add
    await page.locator('.pc-add input').fill('Record new spotter voice lines');
    await settle(page, 300);
    await shot(page, 'card-adding');
    await page.keyboard.press('Enter');
    await settle(page, 600);
    await shot(page, 'card-added');
    // connect drag
    const h = await page.locator('.pc-handle').boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    const target = await page.evaluate(() => {
      const r = document.querySelector('.ct-chip[data-target="csc365"]')?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    const t = target ?? { x: 1100, y: 300 };
    const mid = { x: (h.x + t.x) / 2, y: (h.y + t.y) / 2 };
    await page.mouse.move(mid.x, mid.y, { steps: 12 });
    await settle(page, 300);
    await shot(page, 'connect-mid');
    const t2 = await page.evaluate(() => {
      const r = document.querySelector('.ct-chip[data-target="csc365"]')?.getBoundingClientRect();
      return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
    });
    await page.mouse.move(t2.x, t2.y, { steps: 12 });
    await settle(page, 300);
    await shot(page, 'connect-over');
    await page.mouse.up();
    await settle(page, 1500);
    await shot(page, 'connect-arc');
    await ctx.close();
  },
  async phone() {
    const { ctx, page } = await open(PHONE);
    await goPlace(page);
    const p = await pinXY(page, 'p3');
    await page.touchscreen.tap(p.x, p.y);
    await settle(page, 800);
    await shot(page, 'phone-card');
    await page.getByRole('button', { name: 'Connect…' }).tap();
    await settle(page, 500);
    await shot(page, 'phone-connect-picker');
    await ctx.close();
  },
  async compare() {
    for (const [view, n] of [['sheet', 'A-sheet'], ['cards', 'B-cards']]) {
      for (const [o, d] of [[DESKTOP, 'desktop'], [PHONE, 'phone']]) {
        const { ctx, page } = await open(o, { view });
        await goPlace(page);
        const p = await pinXY(page, 'p3');
        if (d === 'phone') await page.touchscreen.tap(p.x, p.y);
        else await page.mouse.click(p.x, p.y);
        await settle(page, 900);
        await shot(page, `option-${n}-${d}`);
        await ctx.close();
      }
    }
  },
};

for (const [k, f] of Object.entries(shots)) {
  if (ONLY?.length && !ONLY.includes(k)) continue;
  console.log(k);
  try {
    await f();
  } catch (e) {
    console.log(`  ${k} failed:`, e.message.split('\n')[0]);
    errors.push(`${k}: ${e.message}`);
  }
}
await browser.close();
if (errors.length) process.exit(1);
