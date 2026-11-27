// Local screenshot + perf runner for the map (real GPU via ANGLE/D3D11).
// Needs the Vite dev server (`pnpm --filter @atlas/web dev`); uses the dev-only `?dev` bypass.
//   node apps/web/scripts/shots.mjs [--only name,name] [--out dir] [--perf] [--headed]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', 'http://localhost:5173/?dev');
const OUT = arg('--out', 'docs/private/p1-world');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const PERF = process.argv.includes('--perf');
mkdirSync(OUT, { recursive: true });

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };

const browser = await chromium.launch({
  headless: !process.argv.includes('--headed'),
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
});

async function open(ctxOpts, palette = 'day') {
  const ctx = await browser.newContext(ctxOpts);
  await ctx.addInitScript((p) => {
    localStorage.setItem('atlas.style.v1', JSON.stringify({ palette: p, accents: { primary: '#0a84ff', secondary: '#34c759' } }));
  }, palette);
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && console.log('  console:', m.text()));
  page.on('pageerror', (e) => console.log('  pageerror:', e.message));
  await page.goto(BASE);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 60000 });
  return { ctx, page };
}

const settle = async (page, ms = 2500) => {
  await page.waitForTimeout(400);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const W = (page, fn, a) => page.evaluate(fn, a);

const shots = {
  async region(o = DESKTOP, name = 'v1-region', palette = 'day') {
    const { ctx, page } = await open(o, palette);
    await settle(page);
    await page.screenshot({ path: join(OUT, `${name}-${palette}.png`) });
    await ctx.close();
  },
  async palettes() {
    for (const p of ['day', 'golden', 'dusk', 'night']) await shots.region(DESKTOP, 'v1-region', p);
  },
  async district(o = DESKTOP, name = 'v2-district') {
    const { ctx, page } = await open(o);
    await W(page, () => window.__atlas.flyTo('projects', 10));
    await settle(page);
    await page.screenshot({ path: join(OUT, `${name}-projects.png`) });
    await W(page, () => window.__atlas.flyTo('academics', 10));
    await settle(page);
    await page.screenshot({ path: join(OUT, `${name}-academics.png`) });
    await ctx.close();
  },
  async place(o = DESKTOP, name = 'v3-place') {
    const { ctx, page } = await open(o);
    await W(page, () => window.__atlas.select('spotter'));
    await settle(page, 1500);
    await W(page, () => { window.__atlas.rig.orbit = null; });
    await page.screenshot({ path: join(OUT, `${name}-spotter.png`) });
    await page.getByRole('tab', { name: 'Tasks' }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, `${name}-spotter-tasks.png`) });
    await ctx.close();
  },
  async placeNight() {
    const { ctx, page } = await open(DESKTOP, 'night');
    await W(page, () => window.__atlas.select('spotter'));
    await settle(page, 1500);
    await W(page, () => { window.__atlas.rig.orbit = null; });
    await page.screenshot({ path: join(OUT, 'v3-place-spotter-night.png') });
    await W(page, () => { const w = window.__atlas; w.rig.orbit = null; w.flyTo('projects', 10); });
    await settle(page, 1500);
    await page.screenshot({ path: join(OUT, 'v2-district-projects-night.png') });
    await ctx.close();
  },
  async arcs(o = DESKTOP, name = 'v8-arcs') {
    const { ctx, page } = await open(o);
    await W(page, () => window.__atlas.select('spotter'));
    await settle(page, 300);
    await W(page, () => { const w = window.__atlas; w.rig.orbit = null; w.flyTo('region', 10); });
    await settle(page, 1500);
    await page.getByRole('tab', { name: 'Connected' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(OUT, `${name}.png`) });
    await ctx.close();
  },
  async phone() {
    await shots.region(PHONE, 'v5-phone-region', 'day');
    const { ctx, page } = await open(PHONE);
    await W(page, () => window.__atlas.flyTo('projects', 10));
    await settle(page);
    await page.screenshot({ path: join(OUT, 'v5-phone-district.png') });
    await W(page, () => window.__atlas.select('spotter'));
    await settle(page, 1500);
    await W(page, () => { window.__atlas.rig.orbit = null; });
    await page.screenshot({ path: join(OUT, 'v5-phone-place.png') });
    await page.getByRole('tab', { name: 'Tasks' }).click();
    await page.locator('.sh-drag').dispatchEvent('pointerdown', { clientY: 470, pointerId: 1 });
    await page.waitForTimeout(300);
    await ctx.close();
  },
  async ui() {
    const { ctx, page } = await open(DESKTOP);
    await settle(page, 800);
    await page.getByLabel('Search or add a thought').fill('voice');
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, 'ui-search.png') });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, 'ui-settings.png') });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Suggestions and activity' }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(OUT, 'ui-tray.png') });
    await ctx.close();
  },
};

async function perf(label, o, throttle) {
  const { ctx, page } = await open(o);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
  });
  if (throttle) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  }
  const out = {};
  for (const [view, act] of [['region', () => window.__atlas.flyTo('region', 10)], ['district', () => window.__atlas.flyTo('projects', 10)], ['place', () => window.__atlas.select('spotter')]]) {
    await page.evaluate(act);
    await settle(page, 1500);
    const r = await page.evaluate(async () => {
      const w = window.__atlas;
      w.rig.orbit = { degPerSec: 6 };
      const t0 = performance.now();
      let n = 0, worst = 0, last = t0, calls = 0, tris = 0;
      await new Promise((res) => {
        const f = (t) => {
          n++;
          worst = Math.max(worst, t - last);
          last = t;
          const s = w.stats();
          calls = Math.max(calls, s.calls);
          tris = Math.max(tris, s.triangles);
          if (t - t0 < 5000) requestAnimationFrame(f);
          else res();
        };
        requestAnimationFrame(f);
      });
      const s = w.stats();
      return { fps: Math.round((n / ((performance.now() - t0) / 1000)) * 10) / 10, worstMs: Math.round(worst), calls, tris, textures: s.textures, geometries: s.geometries, chunks: s.chunks, dpr: s.pixelRatio };
    });
    out[view] = r;
  }
  console.log(label, gpu, JSON.stringify(out));
  await ctx.close();
  return { label, gpu, ...out };
}

if (PERF) {
  const res = [await perf('desktop 1440x900', DESKTOP, 0), await perf('phone 390x844 dpr3 cpu4x', PHONE, 4)];
  writeFileSync(join(OUT, 'perf.json'), JSON.stringify(res, null, 2));
} else {
  for (const [k, f] of Object.entries(shots)) {
    if (ONLY.length && !ONLY.includes(k)) continue;
    if (!ONLY.length && k === 'region') continue; // covered by palettes
    console.log('shot', k);
    await f();
  }
}
await browser.close();
