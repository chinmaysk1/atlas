// P3 review shots + perf (real GPU via ANGLE/D3D11), against the production build behind the real server:
//   pnpm --filter @atlas/web build && pnpm exec tsx e2e/start-stack.ts   (fresh stack: fixtures seeded)
//   node apps/web/scripts/p3-shots.mjs [--only sheets,quick,create,labels,link,sizes,growth,phone] [--perf] [--out dir]
// Writes docs/private/p3/ (gitignored). Drives the engine through ?atlasdebug (window.__atlas).
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', `http://localhost:${process.env.ATLAS_E2E_PORT ?? 4173}/?atlasdebug`);
const OUT = arg('--out', 'docs/private/p3');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const PERF = process.argv.includes('--perf');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });
const want = (k) => !ONLY?.length || ONLY.includes(k);

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };
const browser = await chromium.launch({ headless: !process.argv.includes('--headed'), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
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

async function open(opts) {
  await signIn();
  const ctx = await browser.newContext({ ...opts, storageState: storage });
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
const settle = async (page, ms = 1800) => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const W = (page, fn, a) => page.evaluate(fn, a);
const idOf = (page, name) => W(page, (n) => [...window.__atlas.placed.values()].find((p) => p.e.name === n)?.e.id, name);
const fly = async (page, name) => {
  const id = await idOf(page, name);
  await W(page, (i) => window.__atlas.flyTo(i, 900), id);
  await settle(page);
  return id;
};
/** A screen point on dry land at least `far` m from every entity (for "new" clicks). */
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
/** A screen point on a place (a little below its label dot). */
const onPlace = (page, id) => W(page, (i) => { const a = window.__atlas.anchorOf(i); return { x: a.x, y: a.y + 14 }; }, id);

async function perf(page, label) {
  if (!PERF) return;
  await page.evaluate(() => (window.__atlas.frames.length = 0));
  // pan gently for 4 s (no auto orbit any more): drive the rig target
  await page.evaluate(
    () =>
      new Promise((res) => {
        const w = window.__atlas, t0 = performance.now(), x0 = w.rig.target.x;
        const step = () => {
          const t = performance.now() - t0;
          w.rig.target.x = x0 + Math.sin(t / 700) * 120;
          if (t < 4000) requestAnimationFrame(step);
          else res();
        };
        step();
      }),
  );
  const s = await page.evaluate(() => window.__atlas.stats());
  console.log(`  perf ${label}: ${s.fps} fps, ${s.calls} calls, ${Math.round(s.triangles / 1000)}k tris`);
}

// ---- desktop
{
  const { ctx, page } = await open(DESKTOP);
  if (want('sheets')) {
    await fly(page, 'Academics');
    await shot(page, 'sheets-district-academics-desktop');
    await perf(page, 'desktop district (sheets)');
    await fly(page, 'Projects');
    await shot(page, 'sheets-district-projects-desktop');
  }
  if (want('quick')) {
    await fly(page, 'Projects');
    const id = await idOf(page, 'Spotter');
    const p = await onPlace(page, id);
    await page.mouse.click(p.x, p.y);
    await page.waitForSelector('.qadd');
    await page.keyboard.type('Check the brake marker callout');
    await page.waitForTimeout(300);
    await shot(page, 'quick-add-at-click-desktop');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1200);
    await shot(page, 'quick-add-saved-in-sheet-desktop');
  }
  if (want('create')) {
    await fly(page, 'Personal');
    const pt = await openLand(page, 300);
    if (pt) {
      await page.mouse.click(pt.x, pt.y);
      await page.waitForSelector('.qadd');
      await page.keyboard.type('Bakery');
      await shot(page, 'new-place-district-zoom-box-desktop');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.qadd', { state: 'detached', timeout: 15000 }).catch(() => {});
      await settle(page, 1500);
      await shot(page, 'new-place-district-zoom-made-desktop');
    } else console.log('  no open land at district zoom');
    await W(page, () => window.__atlas.flyTo('region', 900));
    await settle(page);
    const pa = await openLand(page, 2300);
    if (pa) {
      await page.mouse.click(pa.x, pa.y);
      await page.waitForSelector('.qadd');
      await page.keyboard.type('Garden');
      await shot(page, 'new-area-island-zoom-box-desktop');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(1300);
      await shot(page, 'new-area-island-zoom-rising-desktop');
      await settle(page, 2500);
      await shot(page, 'new-area-island-zoom-made-desktop');
    } else console.log('  no open land at island zoom');
  }
  if (want('labels')) {
    const id = await idOf(page, 'Spotter');
    await W(page, (i) => window.__atlas.select(i), id);
    await settle(page);
    await shot(page, 'labels-close-zoom-place-desktop');
    await W(page, () => window.__atlas.select(null));
    await settle(page);
    await W(page, () => window.__atlas.rig.zoomBy(0.4, 600));
    await settle(page);
    await shot(page, 'labels-close-zoom-district-desktop');
  }
  if (want('link')) {
    await fly(page, 'Academics');
    const rows = await page.$$eval('.msheet[style*="visible"] .sh-row', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.item, x: r.left + 40, y: r.top + r.height / 2, place: e.closest('.msheet').dataset.place }; }));
    const a = rows[0], b = rows.find((r) => r.place !== a?.place);
    if (a && b) {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 12, a.y + ((b.y - a.y) * i) / 12);
      await page.waitForTimeout(250);
      await shot(page, 'drag-to-link-desktop');
      await page.mouse.up();
      await page.waitForTimeout(600);
      await shot(page, 'drag-to-link-done-desktop');
    } else console.log('  link: needs rows in two sheets');
  }
  if (want('sizes')) {
    await fly(page, 'Academics');
    await shot(page, 'landmark-size-few-items-desktop');
    // 55 notes into the UI/UX course: Cal Poly (campus, stadium, P) grows in steps to 2x
    const id = await idOf(page, 'UI/UX course');
    await page.evaluate(async (pid) => {
      const me = await (await fetch('/api/me')).json();
      for (let i = 0; i < 55; i++)
        await fetch('/api/nodes', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ kind: 'note', title: `Idea ${i + 1}`, parentId: pid }) });
    }, id);
    await page.waitForTimeout(2500);
    await settle(page, 1500);
    await shot(page, 'landmark-size-many-items-desktop');
    await W(page, () => window.__atlas.flyTo('region', 900));
    await settle(page);
    await shot(page, 'landmark-size-island-zoom-desktop');
  }
  await ctx.close();
}

// ---- the growth moment (view 10): desktop adds, a phone watches live; then an agent's model swaps in
if (want('growth')) {
  const a = await open(DESKTOP);
  const b = await open(PHONE);
  const A = a.page, B = b.page;
  await W(B, () => window.__atlas.flyTo('region', 600));
  const addThought = async (text, expectText, name) => {
    const bar = A.getByLabel('Search or add a thought');
    await bar.fill(text);
    await A.locator('.sdrop .sr.add').click();
    const dialog = A.getByRole('dialog', { name: 'Add a thought' });
    await dialog.getByText(expectText).waitFor({ timeout: 20000 });
    await A.waitForTimeout(300);
    await shot(A, `growth-${name}-1-add-card-desktop`);
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  };
  // a new area in the hills: the land rises, then the trailhead sign pops in
  await addThought('Hike the ridge trail Saturday', 'New area: Outdoors', 'outdoors');
  await A.waitForTimeout(500);
  await shot(A, `growth-outdoors-2-start-desktop`);
  await A.waitForTimeout(900);
  await shot(A, `growth-outdoors-3-mid-rise-desktop`);
  await settle(A, 2500);
  await shot(A, `growth-outdoors-4-after-desktop`);
  await B.waitForTimeout(1500);
  await settle(B, 1500);
  await shot(B, `growth-outdoors-5-live-on-phone`);
  const outdoors = await idOf(A, 'Outdoors');
  if (outdoors) {
    await W(A, (i) => window.__atlas.flyTo(i, 900), outdoors);
    await settle(A, 1500);
    await shot(A, `growth-outdoors-6-close-desktop`);
  }
  // a new place with no kit piece: placeholder + caption, then an agent's model swaps in without a reload
  await addThought('Spicy miso ramen recipe', 'New place: Kitchen', 'kitchen');
  await A.waitForTimeout(1600);
  await settle(A, 1500);
  const kitchen = await idOf(A, 'Kitchen');
  if (kitchen) {
    await W(A, (i) => window.__atlas.flyTo(i, 900), kitchen);
    await settle(A, 1500);
  }
  await shot(A, `growth-kitchen-2-placeholder-desktop`);
  const tok = await A.evaluate(async () => {
    const me = await (await fetch('/api/me')).json();
    const r = await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ name: 'Agent runner', scope: 'full' }) });
    return (await r.json()).secret;
  });
  const mcp = async (name, args) => {
    const r = await fetch(BASE.replace(/\/\?.*$/, '') + '/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const j = await r.json();
    return JSON.parse(j.result?.content?.[0]?.text ?? '{}');
  };
  // the Kitchen's job (other placeholders made earlier in this run have their own)
  const jobs = (await mcp('list_asset_jobs', {})).jobs ?? [];
  const job = jobs.find((j) => j.nodeId === kitchen);
  const claimed = job ? await mcp('claim_asset_job', { job_id: job.id }) : {};
  if (claimed.job) {
    const glb = readFileSync('packages/world/assets/library.glb').toString('base64');
    const png = readFileSync('apps/web/public/icon-192.png').toString('base64');
    console.log('  submit:', JSON.stringify(await mcp('submit_asset', { job_id: claimed.job.id, glb_base64: glb, preview_png_base64: png })).slice(0, 120));
    await A.waitForTimeout(2500);
    await settle(A, 1500);
    await shot(A, `growth-kitchen-3-model-swapped-desktop`);
    if (kitchen) {
      await W(B, (i) => window.__atlas.flyTo(i, 600), kitchen);
      await settle(B, 1500);
      await shot(B, `growth-kitchen-4-model-swapped-phone`);
    }
  } else console.log('  no queued asset job to claim');
  const toasts = await A.locator('.toasts').innerText().catch(() => '');
  if (/Reload/.test(toasts)) console.log('  RELOAD TOAST SHOWN');
  await a.ctx.close();
  await b.ctx.close();
}

// ---- small leftovers from the P1/P2 review
if (want('leftovers')) {
  const { ctx, page } = await open(PHONE);
  // a card open from a sheet, then the add card: the card, sheets and tray step aside
  await fly(page, 'Projects');
  await page.locator('.msheet[aria-label="Spotter"] .sh-row').first().tap().catch(() => {});
  await page.waitForTimeout(800);
  await shot(page, 'leftover-phone-card-open');
  await page.getByLabel('Search or add a thought').fill('Call the kart track about Saturday');
  await page.locator('.sdrop .sr.add').tap();
  await page.getByRole('dialog', { name: 'Add a thought' }).waitFor();
  await page.waitForTimeout(600);
  await shot(page, 'leftover-phone-add-card-over-card');
  await page.getByRole('dialog', { name: 'Add a thought' }).getByRole('button', { name: 'Cancel' }).tap();
  await page.getByLabel('Search or add a thought').fill('');
  await page.locator('.pcard .x').tap().catch(() => {});
  await page.waitForTimeout(400);
  // settings scrolled to the bottom stays below the search bar
  await page.locator('.settings > button').first().tap();
  await page.waitForTimeout(500);
  await page.locator('.settings .panel').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(300);
  await shot(page, 'leftover-phone-settings-scrolled');
  await ctx.close();
  const d = await open(DESKTOP);
  await shot(d.page, 'leftover-island-p-not-clipped-desktop');
  await d.ctx.close();
}

// ---- phone
if (want('phone')) {
  const { ctx, page } = await open(PHONE);
  await shot(page, 'island-phone');
  await fly(page, 'Academics');
  await shot(page, 'sheets-district-academics-phone');
  await perf(page, 'phone district (sheets)');
  await fly(page, 'Projects');
  await shot(page, 'sheets-district-projects-phone');
  const id = await idOf(page, 'Spotter');
  const p = await onPlace(page, id);
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForSelector('.qadd').catch(() => {});
  await page.keyboard.type('Pit board idea');
  await shot(page, 'quick-add-at-click-phone');
  await page.keyboard.press('Escape');
  await W(page, (i) => window.__atlas.select(i), id);
  await settle(page);
  await shot(page, 'labels-close-zoom-place-phone');
  await ctx.close();
}

await browser.close();
console.log(errors.length ? `page errors: ${errors.length}` : 'no page errors');
