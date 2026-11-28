// UI4 perf profile: where the frame time goes, per subsystem, in Chromium and Firefox (headed, real GPU).
// Wraps the engine's per-frame calls and every rAF callback with timers (production build, ?atlasdebug),
// then runs the same zoom / pan / fly / card-close scenarios as ui4-perf.mjs.
//   node apps/web/scripts/ui4-profile.mjs [--browsers chromium,firefox]
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './ui4-browsers.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', `http://localhost:${process.env.ATLAS_E2E_PORT ?? 4173}/?atlasdebug`);
const BROWSERS = arg('--browsers', 'chromium,firefox').split(',');
const USER = 'tester', PASS = 'a long test password';

async function signIn(page) {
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
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 120000 });
}

// before any app code: time every rAF callback (by its source's first chars) and the gaps between frames
const RAF_PATCH = () => {
  const P = (window.__prof = { raf: {}, gaps: [], last: 0, on: false, sub: {} });
  const orig = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    orig((t) => {
      if (!P.on) return cb(t);
      const k = (cb.name || '') + ':' + String(cb).slice(0, 48).replace(/\s+/g, ' ');
      const t0 = performance.now();
      cb(t);
      const d = performance.now() - t0;
      (P.raf[k] ??= []).push(d);
    });
  const tick = (t) => {
    if (P.on && P.last) P.gaps.push(t - P.last);
    P.last = t;
    orig(tick);
  };
  orig(tick);
};

const WRAP = () => {
  const w = window.__atlas, P = window.__prof;
  const wrap = (obj, name, label) => {
    const f = obj[name].bind(obj);
    obj[name] = (...a) => {
      if (!P.on) return f(...a);
      const t0 = performance.now();
      const r = f(...a);
      (P.sub[label] ??= []).push(performance.now() - t0);
      return r;
    };
  };
  wrap(w.labels, 'update', 'labels.update');
  wrap(w.pins, 'update', 'pins.update');
  wrap(w.arcs, 'update', 'arcs.update');
  wrap(w.soft, 'update', 'softArcs.update');
  wrap(w.terrain, 'update', 'terrain.update');
  wrap(w.renderer, 'render', 'renderer.render');
  wrap(w.rig, 'update', 'camera.update');
  wrap(w, 'anchorOf', 'anchorOf (sheets)');
  wrap(w, 'setLabelHidden', 'setLabelHidden (sheets)');
};

const sum = (a) => a.reduce((x, y) => x + y, 0);
const q = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
};

async function run(page, label, fn) {
  await page.evaluate(() => {
    const P = window.__prof;
    P.raf = {};
    P.sub = {};
    P.gaps = [];
    P.last = 0;
    P.on = true;
  });
  await fn();
  const r = await page.evaluate(() => {
    const P = window.__prof;
    P.on = false;
    return { raf: P.raf, sub: P.sub, gaps: P.gaps };
  });
  const frames = r.gaps.length || 1;
  console.log(`  ${label}: ${frames} frames, gap median ${q(r.gaps, 0.5).toFixed(1)} p95 ${q(r.gaps, 0.95).toFixed(1)} worst ${Math.max(0, ...r.gaps).toFixed(1)} ms`);
  const rows = [...Object.entries(r.raf).map(([k, v]) => ['rAF ' + k, v]), ...Object.entries(r.sub)].map(([k, v]) => [k, sum(v) / frames, q(v, 0.95), Math.max(...v), v.length]);
  rows.sort((a, b) => b[1] - a[1]);
  for (const [k, avg, p95, mx, n] of rows.slice(0, 12)) console.log(`    ${avg.toFixed(2).padStart(6)} ms/frame  p95 ${p95.toFixed(2).padStart(6)}  max ${mx.toFixed(1).padStart(6)}  n ${String(n).padStart(4)}  ${k}`);
}

for (const name of BROWSERS) {
  const browser = await launch(name);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(RAF_PATCH);
  const page = await ctx.newPage();
  await signIn(page);
  await page.waitForTimeout(2500);
  await page.evaluate(WRAP);
  const W = 1440, H = 900;
  const id = (n) => page.evaluate((x) => [...window.__atlas.placed.values()].find((p) => p.e.name === x)?.e.id, n);
  const settle = async () => {
    await page.waitForFunction(() => !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(800);
  };
  console.log(name);
  for (let pass = 0; pass < 2; pass++) {
    const show = pass === 1;
    await page.evaluate((i) => window.__atlas.flyTo(i, 600), await id('Projects'));
    await settle();
    const zoom = async () => {
      await page.mouse.move(W / 2 + 60, H / 2 + 20);
      for (let i = 0; i < 24; i++) await page.mouse.wheel(0, -60), await page.waitForTimeout(40);
      for (let i = 0; i < 24; i++) await page.mouse.wheel(0, 60), await page.waitForTimeout(40);
    };
    const pan = async () => {
      await page.mouse.move(W / 2, H / 2);
      await page.mouse.down();
      for (let i = 0; i <= 150; i++) {
        const a = (i / 150) * Math.PI * 2;
        await page.mouse.move(W / 2 + Math.sin(a) * 260, H / 2 + Math.sin(2 * a) * 120);
        await page.waitForTimeout(16);
      }
      await page.mouse.up();
    };
    const ids = await Promise.all(['Academics', 'Personal', 'Projects'].map(id));
    const fly = async () => {
      for (const i of [ids[0], ids[1], 'region', ids[2]]) {
        await page.evaluate((x) => window.__atlas.flyTo(x, 1400), i);
        await page.waitForTimeout(1700);
      }
    };
    const card = async () => {
      for (let k = 0; k < 3; k++) {
        const row = page.locator('.msheet[aria-label="Spotter"] .sh-row').first();
        await row.click();
        await page.waitForTimeout(700);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(700);
      }
    };
    if (show) {
      await run(page, 'zoom', zoom);
      await settle();
      await run(page, 'pan', pan);
      await settle();
      await run(page, 'fly', fly);
      await settle();
      await run(page, 'card open/close', card);
    } else {
      await zoom();
      await pan();
      await fly();
      await settle();
      await card();
    }
  }
  await browser.close();
}
