// UI round 5 review shots + recordings, against the production build behind the real server:
//   pnpm --filter @atlas/web build && pnpm exec tsx e2e/start-stack.ts   (fresh stack: fixtures seeded)
//   node apps/web/scripts/ui5-shots.mjs [--only card,undo] [--styles night,day] [--tag before] [--browser firefox]
// Writes docs/private/ui5/ (gitignored). Drives the engine through ?atlasdebug (window.__atlas).
// `card` also prints an audit per shot: points inside the open card covered by something else, and
// text that wraps or overflows its box (labels, chips, sheet rows, card rows).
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
const OUT = arg('--out', 'docs/private/ui5');
const ONLY = arg('--only', '')?.split(',').filter(Boolean);
const STYLES = arg('--styles', 'day,tropical,golden,dusk,night,midnight').split(',');
const FF = arg('--browser', 'chromium') === 'firefox';
const TAG = arg('--tag', 'after');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });
const want = (k) => !ONLY?.length || ONLY.includes(k);
const ff = FF ? '-firefox' : '';
const DARK = { day: false, tropical: false, golden: false, dusk: true, night: true, midnight: true };
const LONG = 'A sixty character title that must truncate with an ellipsis'; // 60 chars
const LONG_PLACE = 'Very long place name for checking labels, chips and cards ok'; // 60 chars

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, ...(FF ? {} : { isMobile: true }) };
const browser = FF
  ? await firefox.launch({ headless: !process.argv.includes('--headed'), firefoxUserPrefs: { 'webgl.force-enabled': true, 'gfx.webrender.all': true, 'widget.windows.window_occlusion_tracking.enabled': false } })
  : await chromium.launch({ headless: !process.argv.includes('--headed'), args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
const errors = [];
const report = [];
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
  await page.goto(BASE);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 90000 });
  await settle(page, 1500);
  return { ctx, page };
}
async function saveVideo(ctx, name) {
  await ctx.close();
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
const W = (page, fn, a) => page.evaluate(fn, a);
const idOf = (page, name) => W(page, (n) => [...window.__atlas.placed.values()].find((p) => p.e.name === n)?.e.id, name);
const fly = async (page, name, ms = 900) => {
  const id = await idOf(page, name);
  await W(page, ({ i, ms }) => window.__atlas.flyTo(i, ms), { i: id, ms });
  await settle(page);
  return id;
};
/** fetch through the real API (CSRF from /api/me). */
const api = (page, method, path, body) =>
  W(
    page,
    async ({ method, path, body }) => {
      const me = await (await fetch('/api/me')).json();
      const r = await fetch(`/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken ?? '' }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, json: await r.json().catch(() => null) };
    },
    { method, path, body },
  );

/** Overlap + overflow audit of what is on screen now. */
const audit = (page) =>
  W(page, () => {
    const out = { covered: [], overflow: [] };
    const vis = (el) => {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) return false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const c = getComputedStyle(p);
        if (c.visibility === 'hidden' || c.display === 'none' || Number(c.opacity) < 0.05) return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    };
    const name = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
    // 1. the open card must be on top everywhere inside it
    const card = document.querySelector('.pcard[data-state="open"], .pcard:not([data-state="closing"])');
    if (card && vis(card)) {
      const r = card.getBoundingClientRect();
      for (let y = r.top + 4; y < r.bottom - 4; y += 10)
        for (let x = r.left + 4; x < r.right - 4; x += 10) {
          const e = document.elementFromPoint(x, y);
          if (e && !card.contains(e) && !e.closest('.toasts, .ui4-menu, .ui4-rename, .ui4-confirm')) {
            const n = name(e);
            if (!out.covered.includes(n)) out.covered.push(n);
          }
        }
    }
    // 1b. nothing inside the card spills out of it
    if (card && vis(card)) {
      const r = card.getBoundingClientRect();
      for (const el of card.querySelectorAll('*')) {
        if (!vis(el) || el.closest('.pc-more-list')) continue;
        const q = el.getBoundingClientRect();
        if (q.left < r.left - 1 || q.right > r.right + 1 || q.top < r.top - 1 || q.bottom > r.bottom + 1) out.overflow.push(`${name(el)} outside the card`);
      }
      const list = card.querySelector('.pc-more-list');
      if (list && vis(list)) {
        const q = list.getBoundingClientRect();
        if (q.left < r.left - 1 || q.right > r.right + 1) out.overflow.push(`${name(list)} outside the card`);
      }
    }
    // 2. text that wraps when it shouldn't, or spills out of its box
    const one = '.lbl, .arc-chip, .pin-card, .pc-mini, .pc-more-h, .pc-chip, .sh-t, .sh-m, .sh-tt, .sh-sub, .pc-titles h3, .pc-titles p, .pc-t, .toast, .ct-chip, .ui4-chip, .move-hint, .pk-t, .pk-nt';
    for (const el of document.querySelectorAll(one)) {
      if (!vis(el)) continue;
      const cs = getComputedStyle(el);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
      const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const lines = Math.round((el.clientHeight - pad) / lh);
      const wraps = cs.whiteSpace !== 'nowrap' && !el.matches('.toast') && lines > (el.matches('.pc-titles h3') ? 2 : 1);
      const spills = el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== 'ellipsis' && cs.overflow === 'visible' && !el.matches('.lbl, .arc-chip, .pin-card');
      // inner text spans that overflow without an ellipsis
      let inner = false;
      for (const c of el.querySelectorAll('span')) {
        const s = getComputedStyle(c);
        if (c.scrollWidth > c.clientWidth + 1 && s.textOverflow !== 'ellipsis' && s.overflow !== 'visible') inner = true;
      }
      if (wraps || spills || inner) out.overflow.push(`${name(el)} ${wraps ? `wraps(${lines} lines) ` : ''}${spills ? 'spills ' : ''}${inner ? 'inner-clip' : ''}`.trim());
    }
    for (const el of document.querySelectorAll('.pc-mini')) {
      if (!vis(el)) continue;
      const sp = el.querySelector('span');
      if (sp && sp.clientWidth < Math.min(sp.scrollWidth, 40)) out.overflow.push(`${name(el)} squeezed to ${sp.clientWidth}px`);
    }
    // anything wider than the screen
    for (const el of document.querySelectorAll('.pcard, .msheet, .addcard, .qadd, .toast, .sdrop, .tray, .settings .panel')) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1) out.overflow.push(`${name(el)} off-screen x ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    return out;
  });
const log = (label, a) => {
  report.push({ shot: label, ...a });
  console.log(`  ${label}: covered ${a.covered.length}, overflow ${a.overflow.length}`);
  for (const c of a.covered) console.log('    covered by', c);
  for (const o of a.overflow) console.log('    overflow', o);
};

// ---- data: long titles and a few items so "N more here" shows (idempotent)
async function setup() {
  const { ctx, page } = await open(DESKTOP);
  const ux = await idOf(page, 'UI/UX course');
  const kids = (await api(page, 'GET', `/nodes?parentId=${ux}`)).json?.nodes ?? [];
  const have = new Set(kids.map((n) => n.title));
  for (const [kind, title] of [
    ['note', LONG],
    ['task', 'Quiz 4 (Operating Systems)'],
    ['note', 'Weekly Assignment 7 for CSC 365 submission'],
    ['note', 'test'],
    ['task', 'test'],
  ])
    if (!have.has(title)) await api(page, 'POST', '/nodes', { kind, title, parentId: ux });
  const w = (await api(page, 'GET', '/world')).json;
  if (!w.places.some((p) => p.name === LONG_PLACE)) {
    const u = w.places.find((p) => p.id === ux);
    const r = await api(page, 'POST', '/nodes', { kind: 'place', title: LONG_PLACE, parentId: u.parentId, place: { x: u.x + 160, z: u.z + 60, fit: true } });
    if (r.status < 300) await api(page, 'POST', '/nodes', { kind: 'note', title: LONG, parentId: r.json.node.id });
    else console.log('  long place:', r.status, JSON.stringify(r.json));
  }
  await ctx.close();
}

async function setLook(style) {
  const { ctx, page } = await open(DESKTOP);
  const r = await api(page, 'PUT', '/settings', { theme: DARK[style] ? 'dark' : 'light', islandStyle: style });
  if (r.status >= 300) console.log('  settings:', r.status, JSON.stringify(r.json));
  await ctx.close();
}

/** Open the card for a place from its sheet's row matching `title` (or the first row). */
async function openCard(page, placeId, title) {
  const row = page.locator(`.msheet[data-place="${placeId}"] .sh-row`, title ? { hasText: title } : {}).first();
  if (await row.count()) {
    await row.click({ timeout: 5000 }).catch(() => {});
  } else {
    // fall back: a click on the place's label
    await page.locator(`.lbl[data-id="${placeId}"]`).click({ timeout: 5000 }).catch(() => {});
  }
  await page.waitForSelector('.pcard', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(700);
}

if (want('card')) {
  await setup();
  for (const style of STYLES) {
    await setLook(style);
    for (const [vp, opts] of [
      ['desktop', DESKTOP],
      ['phone', PHONE],
    ]) {
      const { ctx, page } = await open(opts);
      // district view of Cal Poly with the UI/UX course card open (the screenshot's case)
      await fly(page, 'Cal Poly');
      const ux = await idOf(page, 'UI/UX course');
      await openCard(page, ux, LONG);
      await shot(page, `card-${style}-${vp}-${TAG}`);
      log(`card-${style}-${vp}-${TAG}`, await audit(page));
      // the long-named place, its label, sheet and card
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      const lp = await fly(page, LONG_PLACE);
      if (lp) {
        await shot(page, `long-${style}-${vp}-${TAG}`);
        log(`long-${style}-${vp}-${TAG}`, await audit(page));
        await openCard(page, lp, LONG);
        await shot(page, `long-card-${style}-${vp}-${TAG}`);
        log(`long-card-${style}-${vp}-${TAG}`, await audit(page));
      }
      await ctx.close();
    }
  }
  writeFileSync(join(OUT, `audit-${TAG}${ff}.json`), JSON.stringify(report, null, 2));
}

// ---- undo/redo flow recording: create -> rename -> delete, Ctrl+Z x3, Ctrl+Y x3
if (want('undo')) {
  const { ctx, page } = await open(DESKTOP, true);
  await fly(page, 'Projects');
  const spot = await idOf(page, 'Spotter');
  const sheet = page.locator(`.msheet[data-place="${spot}"]`);
  const A = 'Call the venue';
  const B = 'Call the venue about Friday';
  await sheet.locator('.sh-head').hover();
  await sheet.locator('button.sh-add').click();
  await page.keyboard.type(A, { delay: 40 });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(900);
  const row = sheet.locator('.sh-row', { hasText: A }).first();
  await row.hover();
  await row.locator('.sh-acts button[title="Edit"]').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.type(B, { delay: 40 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const rowB = sheet.locator('.sh-row', { hasText: B }).first();
  await rowB.hover();
  await rowB.locator('.sh-acts button[title="Delete"]').click();
  await page.waitForTimeout(1200);
  await page.mouse.move(720, 860);
  await page.evaluate(() => document.activeElement?.blur());
  for (const [k, n] of [
    ['Control+z', 'undo-1'],
    ['Control+z', 'undo-2'],
    ['Control+z', 'undo-3'],
    ['Control+y', 'redo-1'],
    ['Control+y', 'redo-2'],
    ['Control+y', 'redo-3'],
  ]) {
    await page.keyboard.press(k);
    await page.waitForTimeout(1300);
    await shot(page, `undo-flow-${n}`);
  }
  await saveVideo(ctx, 'undo-redo-flow');
}

await browser.close();
console.log(errors.length ? `page errors: ${errors.length}` : 'no page errors');
