// Screenshot + perf runner for the growing island (real GPU via ANGLE/D3D11).
// Production (default): the built app behind the real server (`pnpm exec tsx e2e/start-stack.ts` after
// `pnpm --filter @atlas/web build`), signed in; the engine is driven through ?atlasdebug.
// Dev: --url http://localhost:5173/?dev (Vite, dev-only auth bypass).
//   node apps/web/scripts/island-shots.mjs [--only growth,anim,districts,place,night,phone,hover] [--perf] [--out dir]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', 'http://localhost:4173/?atlasdebug');
const PROD = !BASE.includes('?dev');
const OUT = arg('--out', 'docs/private/p1-island');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const PERF = process.argv.includes('--perf');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };

const browser = await chromium.launch({
  headless: !process.argv.includes('--headed'),
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'],
});
const errors = [];

/** Signs in once (creating the account on a fresh stack) and keeps the session cookie. */
let storage = null;
async function signIn() {
  if (!PROD || storage) return;
  const ctx = await browser.newContext(DESKTOP);
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForSelector('input', { timeout: 60000 });
  if (await page.getByRole('heading', { name: 'Create your account' }).isVisible()) {
    const code = readFileSync(join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt'), 'utf8').trim();
    await page.getByLabel('Setup code').fill(code);
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password', { exact: true }).fill(PASS);
    await page.getByLabel('Confirm password').fill(PASS);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await page.waitForSelector('.map', { timeout: 60000 });
  storage = await ctx.storageState();
  await ctx.close();
}

async function open(ctxOpts, palette = 'day') {
  await signIn();
  const ctx = await browser.newContext({ ...ctxOpts, storageState: storage ?? undefined });
  await ctx.addInitScript((p) => {
    localStorage.setItem('atlas.style.v1', JSON.stringify({ palette: p, accents: { primary: '#0a84ff', secondary: '#34c759' } }));
  }, palette);
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && console.log('  console:', m.text()));
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log('  PAGEERROR:', e.message);
  });
  await page.goto(BASE);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 90000 });
  return { ctx, page };
}

const settle = async (page, ms = 2200) => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const W = (page, fn, a) => page.evaluate(fn, a);
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const AREAS = ['projects', 'academics', 'personal'];

const shots = {
  async growth() {
    for (const o of [DESKTOP]) {
      const { ctx, page } = await open(o);
      for (let n = 1; n <= 3; n++) {
        await W(page, (ids) => { const w = window.__atlas; w.setGrowth(ids); w.rig.set(w.regionView()); }, AREAS.slice(0, n));
        await settle(page);
        await shot(page, `growth-${n}-area${n > 1 ? 's' : ''}`);
      }
      await ctx.close();
    }
  },
  async anim() {
    const { ctx, page } = await open(DESKTOP);
    // frame for the final island, start from two areas, grow the third slowly so frames can be caught
    await W(page, (ids) => { const w = window.__atlas; w.setGrowth(ids); const v = w.regionView(); w.setGrowth(ids.slice(0, 2)); w.rig.set(v); }, AREAS);
    await settle(page);
    await W(page, () => window.__atlas.grow('personal', 16000));
    const at = [0.25, 0.45, 0.65, 0.85];
    for (let i = 0; i < at.length; i++) {
      await page.waitForFunction((t) => window.__atlas.growthOf('personal') >= t, at[i], { timeout: 30000 });
      await shot(page, `grow-anim-${i + 1}`);
    }
    await page.waitForFunction(() => window.__atlas.growthOf('personal') >= 1, null, { timeout: 30000 });
    await page.waitForTimeout(1200);
    await shot(page, 'grow-anim-5-done');
    await ctx.close();
  },
  async districts(o = DESKTOP, suffix = '') {
    const { ctx, page } = await open(o);
    for (const a of AREAS) {
      await W(page, (id) => window.__atlas.flyTo(id, 10), a);
      await settle(page);
      await shot(page, `district-${a}${suffix}`);
    }
    await ctx.close();
  },
  async place(o = DESKTOP, suffix = '', palette = 'day') {
    const { ctx, page } = await open(o, palette);
    await W(page, () => window.__atlas.select('spotter'));
    await settle(page, 1800);
    await W(page, () => { window.__atlas.rig.orbit = null; });
    await page.waitForTimeout(300);
    await shot(page, `place-spotter${suffix}`);
    await ctx.close();
  },
  async night() {
    const { ctx, page } = await open(DESKTOP, 'night');
    await settle(page);
    await shot(page, 'night-region');
    await W(page, () => window.__atlas.flyTo('projects', 10));
    await settle(page);
    await shot(page, 'night-district-projects');
    await ctx.close();
    await shots.place(DESKTOP, '-night', 'night');
  },
  async phone() {
    const { ctx, page } = await open(PHONE);
    await settle(page);
    await shot(page, 'phone-region');
    await W(page, () => window.__atlas.flyTo('academics', 10));
    await settle(page);
    await shot(page, 'phone-district-academics');
    await ctx.close();
    await shots.place(PHONE, '-phone');
  },
  async hover() {
    const { ctx, page } = await open(DESKTOP);
    await settle(page);
    await W(page, () => { window.__hov = []; window.__atlas.on('hoverInfo', (v) => window.__hov.push(v)); });
    // hover the middle of the Academics area's land
    const pt = await W(page, () => {
      const w = window.__atlas, p = w.placed.get('academics');
      const THREE_v = { x: p.x, y: w.terrain.groundY(p.x, p.z), z: p.z };
      const v = w.rig.camera.position.clone().set(THREE_v.x, THREE_v.y, THREE_v.z).project(w.rig.camera);
      return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight };
    });
    await page.mouse.move(pt.x, pt.y + 40);
    await page.waitForTimeout(800);
    await shot(page, 'hover-academics');
    console.log('  hoverInfo:', JSON.stringify(await W(page, () => window.__hov.slice(-2))));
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
  for (const [view, act] of [['region', () => window.__atlas.flyTo('region', 10)], ['district', () => window.__atlas.flyTo('academics', 10)], ['place', () => window.__atlas.select('spotter')]]) {
    await page.evaluate(act);
    await settle(page, 1500);
    out[view] = await page.evaluate(async () => {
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
  }
  // the growth animation itself
  out.grow = await page.evaluate(async () => {
    const w = window.__atlas;
    w.flyTo('region', 10);
    w.setGrowth(['projects', 'academics']);
    await new Promise((r) => setTimeout(r, 800));
    w.grow('personal', 2200);
    const t0 = performance.now();
    let n = 0, worst = 0, last = t0;
    await new Promise((res) => {
      const f = (t) => { n++; worst = Math.max(worst, t - last); last = t; if (t - t0 < 2600) requestAnimationFrame(f); else res(); };
      requestAnimationFrame(f);
    });
    return { fps: Math.round((n / ((performance.now() - t0) / 1000)) * 10) / 10, worstMs: Math.round(worst) };
  });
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
    console.log('shot', k);
    await f();
  }
}
await browser.close();
if (errors.length) {
  console.log(`PAGE ERRORS: ${errors.length}`);
  process.exitCode = 1;
}
