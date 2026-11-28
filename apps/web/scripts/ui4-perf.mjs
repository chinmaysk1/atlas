// UI4 perf: frame times while zooming, panning and flying, in Chromium AND Firefox, headed, real GPU,
// against the production build behind the real server (start it with e2e/start-stack.ts).
//   node apps/web/scripts/ui4-perf.mjs [--browsers chromium,firefox] [--label before] [--out docs/private/ui4/world]
// Real input (Playwright mouse wheel / drag) and engine fly-tos. Frame times come from rAF timestamps in
// the page; "long" = frames over 50 ms (Firefox has no longtask entries; Chromium's are counted too).
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from './ui4-browsers.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', `http://localhost:${process.env.ATLAS_E2E_PORT ?? 4173}/?atlasdebug`);
const OUT = arg('--out', 'docs/private/ui4/world');
const LABEL = arg('--label', 'run');
const BROWSERS = arg('--browsers', 'chromium,firefox').split(',');
const RUNS = Number(arg('--runs', '3'));
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });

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

const settle = async (page, ms = 1500) => {
  await page.waitForTimeout(300);
  await page.waitForFunction(() => window.__atlas && !window.__atlas.rig.flying && window.__atlas.terrain.pending === 0, null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(ms);
};
const idOf = (page, name) => page.evaluate((n) => [...window.__atlas.placed.values()].find((p) => p.e.name === n)?.e.id, name);

/** Records rAF frame deltas (and Chromium long tasks) while `run` drives the page. */
async function measure(page, run) {
  await page.evaluate(() => {
    const r = (window.__perf = { d: [], long: 0, on: true, last: 0 });
    try {
      const po = new PerformanceObserver((l) => (r.long += l.getEntries().filter((e) => e.duration > 50).length));
      po.observe({ type: 'longtask', buffered: false });
      r.po = po;
    } catch {
      /* Firefox: no longtask */
    }
    const f = (t) => {
      if (!r.on) return;
      if (r.last) r.d.push(t - r.last);
      r.last = t;
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await run();
  return page.evaluate(() => {
    const r = window.__perf;
    r.on = false;
    r.po?.disconnect();
    const d = r.d.slice(2).sort((a, b) => a - b);
    const q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))] ?? 0;
    const s = window.__atlas.stats();
    return { frames: d.length, median: +q(0.5).toFixed(1), p95: +q(0.95).toFixed(1), worst: +(d[d.length - 1] ?? 0).toFixed(1), over50: d.filter((x) => x > 50).length, longtasks: r.long, calls: s.calls, tris: s.triangles, pr: s.pixelRatio };
  });
}

async function scenarios(page) {
  const out = {};
  const W = 1440, H = 900;
  // district with sheets: zoom in and out with the wheel over the map (real input)
  await page.evaluate((i) => window.__atlas.flyTo(i, 600), await idOf(page, 'Projects'));
  await settle(page);
  out.zoom = await measure(page, async () => {
    await page.mouse.move(W / 2 + 60, H / 2 + 20);
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i < 24; i++) {
        await page.mouse.wheel(0, -60);
        await page.waitForTimeout(40);
      }
      for (let i = 0; i < 24; i++) {
        await page.mouse.wheel(0, 60);
        await page.waitForTimeout(40);
      }
    }
    await page.waitForTimeout(400);
  });
  await settle(page, 600);
  // pan: drag the map around in a loop
  // start the drag on bare ground (a press on a place's model would move the place)
  const p0 = await page.evaluate(([w, h]) => {
    for (let r = 0; r < 300; r += 20) for (let k = 0; k < 12; k++) {
      const x = w / 2 + Math.cos(k * 0.52) * r, y = h / 2 + Math.sin(k * 0.52) * r;
      if (!window.__atlas.placeModelAt?.(x, y) && !document.elementFromPoint(x, y)?.closest('.msheet, .lbl')) return { x, y };
    }
    return { x: w / 2, y: h / 2 };
  }, [W, H]);
  out.pan = await measure(page, async () => {
    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    for (let i = 0; i <= 150; i++) {
      const a = (i / 150) * Math.PI * 2;
      await page.mouse.move(p0.x + Math.sin(a) * 260, p0.y + Math.sin(2 * a) * 120);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
    await page.waitForTimeout(600);
  });
  await settle(page, 600);
  // fly: area -> area -> region -> area (engine fly-tos, like search results and the back chip)
  const ids = await Promise.all(['Academics', 'Personal', 'Projects'].map((n) => idOf(page, n)));
  out.fly = await measure(page, async () => {
    for (const id of [ids[0], ids[1], 'region', ids[2]]) {
      await page.evaluate((i) => window.__atlas.flyTo(i, 1400), id);
      await page.waitForTimeout(1700);
    }
  });
  await settle(page, 600);
  // a place card opening and closing over the district (the panels agent saw one ~120 ms frame on close)
  await page.evaluate((i) => window.__atlas.flyTo(i, 400), await idOf(page, 'Projects'));
  await settle(page, 600);
  out.card = await measure(page, async () => {
    for (let k = 0; k < 3; k++) {
      await page.locator('.msheet[aria-label="Spotter"] .sh-row').first().click();
      await page.waitForTimeout(700);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(700);
    }
  });
  return out;
}

const results = existsSync(join(OUT, 'perf.json')) ? JSON.parse(readFileSync(join(OUT, 'perf.json'), 'utf8')) : {};
for (const name of BROWSERS) {
  const browser = await launch(name);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  PAGEERROR:', e.message));
  await signIn(page);
  // experiments: --css '<rules>' is added to the page (e.g. to test a style's cost)
  if (arg('--css', '')) await page.addStyleTag({ content: arg('--css', '') });
  await settle(page, 2500);
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER);
  });
  // warm-up pass (shader compiles, terrain streaming), then the measured pass
  await scenarios(page);
  // the PC is in use: take the median (by p95) of 3 measured passes per scenario
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await scenarios(page));
  const r = {};
  for (const k of Object.keys(runs[0])) r[k] = runs.map((x) => x[k]).sort((a, b) => a.p95 - b.p95 || a.median - b.median)[Math.floor(runs.length / 2)];
  console.log(`${name} (${gpu})`);
  for (const [k, v] of Object.entries(r)) console.log(`  ${k.padEnd(5)} median ${v.median} ms, p95 ${v.p95} ms, worst ${v.worst} ms, >50ms ${v.over50}, longtasks ${v.longtasks}, ${v.frames} frames, ${v.calls} calls, pixel ratio ${v.pr}`);
  results[LABEL] = { ...(results[LABEL] ?? {}), [name]: { gpu, ...r, at: new Date().toISOString() } };
  await browser.close();
}
writeFileSync(join(OUT, 'perf.json'), JSON.stringify(results, null, 2));
