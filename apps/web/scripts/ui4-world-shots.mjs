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

// ---------- drag-to-link onto an off-screen place through an edge chip (no zoom change)
/** Moves the (held) mouse to a point in small steps. */
async function glide(page, from, to, steps = 16, ms = 25) {
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await page.waitForTimeout(ms);
  }
  return to;
}
if (want('link')) {
  const s = await open(DESKTOP, VIDEO);
  const { page } = s;
  await fly(page, 'Projects');
  const row = page.locator('.msheet[aria-label="Spotter"] .sh-row', { hasText: 'Settings redesign' });
  await row.hover();
  await page.waitForTimeout(400);
  await shot(page, `link-grip-hover-desktop${sfx}`);
  const b = await row.boundingBox();
  let at = { x: b.x + 60, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  at = await glide(page, at, { x: at.x + 90, y: at.y - 60 }, 8, 30);
  await page.waitForTimeout(400);
  await shot(page, `link-drag-edge-chips-desktop${sfx}`);
  const chip = page.locator('.ct-chip.lk[data-edge="1"]', { hasText: 'Farmers market' });
  const c = await chip.boundingBox();
  if (c) {
    at = await glide(page, at, { x: c.x + c.width / 2, y: c.y + c.height / 2 }, 24, 30);
    await page.waitForTimeout(400);
    await shot(page, `link-drag-over-chip-desktop${sfx}`);
  }
  await page.mouse.up();
  await page.waitForTimeout(1500);
  await shot(page, `link-done-desktop${sfx}`);
  await close(s, VIDEO ? `link-edge-chip${sfx}` : null);
}

// ---------- press-and-drag a place to move it
/** A screen point on a place's model (scans around its anchor). */
const modelPoint = (page, id) =>
  W(page, (i) => {
    const w = window.__atlas, a = w.anchorOf(i);
    for (let r = 0; r < 120; r += 6)
      for (let k = 0; k < 16; k++) {
        const x = a.x + Math.cos((k / 16) * Math.PI * 2) * r, y = a.y + Math.sin((k / 16) * Math.PI * 2) * r;
        if (w.placeModelAt(x, y) === i) return { x, y };
      }
    return null;
  }, id);
if (want('move')) {
  const s = await open(DESKTOP, VIDEO);
  const { page } = s;
  await fly(page, 'Projects');
  const id = await idOf(page, 'Spotter');
  const p0 = await modelPoint(page, id);
  if (!p0) console.log('  no model point for Spotter');
  else {
    await page.mouse.move(p0.x, p0.y);
    await page.waitForTimeout(300);
    await page.mouse.down();
    const at = await glide(page, p0, { x: p0.x + 140, y: p0.y - 40 }, 20, 30);
    await page.waitForTimeout(200);
    await shot(page, `move-dragging-desktop${sfx}`);
    await glide(page, at, { x: p0.x + 260, y: p0.y - 70 }, 20, 30);
    await page.mouse.up();
    await page.waitForTimeout(2500);
    await shot(page, `move-dropped-desktop${sfx}`);
  }
  await close(s, VIDEO ? `move-drag${sfx}` : null);
}

// ---------- sizes: same base per level (area landmarks share one, places a smaller one) + content
if (want('sizes')) {
  const s = await open(DESKTOP);
  const { page } = s;
  const fp = await W(page, () => [...window.__atlas.placed.values()].map((p) => ({ name: p.e.name, kind: p.e.kind, f: window.__atlas.footprintOf(p.e.id) })).filter((x) => x.f));
  for (const x of fp) console.log(`  ${x.name} (${x.kind}): ${Math.round(x.f.r)} m (base ${x.f.base} m, content x${x.f.content.toFixed(2)})`);
  await fly(page, 'region');
  await shot(page, `sizes-region-desktop${sfx}`);
  for (const a of ['Projects', 'Academics', 'Personal']) {
    await fly(page, a);
    await shot(page, `sizes-${a.toLowerCase()}-desktop${sfx}`);
  }
  await close(s);
}

// ---------- island styles (world colors, independent of the site theme)
if (want('styles')) {
  const s = await open(DESKTOP);
  const { page } = s;
  const ids = ['day', 'tropical', 'golden', 'dusk', 'night', 'midnight'];
  for (const at of ['region', 'Projects']) {
    await fly(page, at);
    for (const id of ids) {
      await W(page, (i) => window.__atlas.setIslandStyle(i), id);
      await page.waitForTimeout(500);
      await shot(page, `style-${id}-${at === 'region' ? 'region' : 'district'}-desktop${sfx}`);
    }
  }
  // Custom: warmer sand, deeper water, olive hills on the dark island
  await W(page, () => window.__atlas.setIslandStyle({ base: 'night', colors: { landHigh: '#4a5a2a', sand: '#8a7448', water: '#106a7a' } }));
  await page.waitForTimeout(500);
  await shot(page, `style-custom-district-desktop${sfx}`);
  await close(s);
}

// ---------- zoom and pan: wheel over the map, ctrl+wheel (pinch) over a sheet, a drag on bare ground
if (want('zoom')) {
  const s = await open(DESKTOP, VIDEO);
  const { page } = s;
  await fly(page, 'Projects');
  const wheel = async (x, y, dy, n, ctrl = false) => {
    await page.mouse.move(x, y);
    if (ctrl) await page.keyboard.down('Control');
    for (let i = 0; i < n; i++) {
      await page.mouse.wheel(0, dy);
      await page.waitForTimeout(40);
    }
    if (ctrl) await page.keyboard.up('Control');
    await page.waitForTimeout(500);
  };
  await wheel(760, 420, -60, 20);
  await wheel(760, 420, 60, 20);
  const head = await page.locator('.msheet[aria-label="Spotter"] .sh-head').boundingBox();
  if (head) {
    await wheel(head.x + 30, head.y + 10, -30, 16, true);
    await shot(page, `zoom-ctrl-wheel-over-sheet-desktop${sfx}`);
    await wheel(head.x + 30, head.y + 10, 30, 16, true);
  }
  const p0 = await W(page, () => {
    for (let r = 0; r < 300; r += 20)
      for (let k = 0; k < 12; k++) {
        const x = innerWidth / 2 + Math.cos(k * 0.52) * r, y = innerHeight / 2 + Math.sin(k * 0.52) * r;
        if (!window.__atlas.placeModelAt(x, y) && !document.elementFromPoint(x, y)?.closest('.msheet, .lbl')) return { x, y };
      }
    return { x: innerWidth / 2, y: innerHeight / 2 };
  });
  await page.mouse.move(p0.x, p0.y);
  await page.mouse.down();
  await glide(page, p0, { x: p0.x - 300, y: p0.y + 80 }, 40, 16);
  await page.mouse.up();
  await page.waitForTimeout(1200);
  await close(s, VIDEO ? `zoom-pan${sfx}` : null);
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
