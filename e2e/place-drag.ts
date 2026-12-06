// FREE-PLACEMENT e2e helpers: find a draggable place and a deep-sea or steep-mountain spot on screen,
// read where the server saved a place, and what the terrain shows there.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
export const T = { timeout: 60_000 };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

export async function openMap(page: Page) {
  await page.goto('/?atlasdebug');
  await expect(page.locator('form, .map')).toBeVisible(T);
  if (await page.getByRole('heading', { name: 'Create your account' }).isVisible()) {
    await page.getByLabel('Setup code').fill(readFileSync(codeFile, 'utf8').trim());
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password', { exact: true }).fill(PASS);
    await page.getByLabel('Confirm password').fill(PASS);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else if (await page.getByRole('heading', { name: 'Atlas' }).isVisible()) {
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
  // no one-time hints in the way of the test
  await page.evaluate(() => localStorage.setItem('atlas.holdHint', '1'));
}

export async function settle(page: Page, ms = 700) {
  await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
  await page.waitForTimeout(ms);
}

/** Every place (kind place) on the map with a model, as { id, name, x, z }. */
export async function places(page: Page): Promise<{ id: string; name: string; x: number; z: number; kind: string }[]> {
  return page.evaluate(() => [...(window as A).__atlas.placed.values()].map((p: A) => ({ id: p.e.id, name: p.e.name, x: p.x, z: p.z, kind: p.e.kind })));
}

/**
 * Looks at a place from district zoom with a deep-sea (or steep, dry mountain) spot in view, and returns
 * the place's screen point and the spot's. Picks the place whose nearest such spot is closest.
 */
export async function setupDrag(page: Page, want: 'sea' | 'mountain', exclude: string[] = []) {
  // a phone screen fits less: the spot must be closer to the place
  const maxR = (await page.evaluate(() => innerWidth)) < 700 ? 1000 : 2300;
  const find = () =>
    page.evaluate(
      ([kind, skip, mr]) => {
        const w = (window as A).__atlas, t = w.terrain, half = w.dropHalf;
        const all = [...w.placed.values()] as A[];
        const free = (x: number, z: number) => all.every((p) => Math.hypot(p.x - x, p.z - z) > 320);
        const ok = (x: number, z: number) => {
          if (Math.abs(x) > half - 500 || Math.abs(z) > half - 500 || !free(x, z)) return false;
          const h = t.land.height(x, z);
          if (kind === 'sea') return h < 0 && t.relAt(x, z) < -15;
          const s = Math.max(Math.abs(t.land.height(x + 60, z) - t.land.height(x - 60, z)), Math.abs(t.land.height(x, z + 60) - t.land.height(x, z - 60))) / 120;
          // a real mountain (dry baked land), not the hills of a raised island an earlier drop made
          return h > 25 && t.relAt(x, z) > 25 && t.islandAt(x, z) < 0 && s > 0.3;
        };
        const movable = all.filter((p) => p.e.kind === 'place' && !(skip as string[]).includes(p.e.id) && w.riding.some((r: A) => r.owner === p.e.id));
        let best: A = null;
        for (const p of movable)
          for (let r = 400; r <= (mr as number); r += 50)
            for (let a = 0; a < 48; a++) {
              const x = p.x + Math.cos((a / 48) * Math.PI * 2) * r, z = p.z + Math.sin((a / 48) * Math.PI * 2) * r;
              if (ok(x, z) && (!best || r < best.r)) best = { id: p.e.id, name: p.e.name, parent: p.e.parent ?? null, x, z, r, px: p.x, pz: p.z };
            }
        if (best) return { plan: best, stage: null };
        // none close enough: stage one first, on dry land 450-900 m from such a spot (near the grown land)
        const p = movable[0];
        if (!p) return { plan: null, stage: null };
        for (let r = 600; r <= 8000; r += 100)
          for (let a = 0; a < 64; a++) {
            const x = p.x + Math.cos((a / 64) * Math.PI * 2) * r, z = p.z + Math.sin((a / 64) * Math.PI * 2) * r;
            if (!ok(x, z)) continue;
            for (let b = 0; b < 96; b++) {
              const sd = 450 + (b % 4) * 150, sx = x + Math.cos((b / 96) * Math.PI * 2) * sd, sz = z + Math.sin((b / 96) * Math.PI * 2) * sd;
              if (free(sx, sz) && t.relAt(sx, sz) > 5 && Math.abs(sx) < half - 500 && Math.abs(sz) < half - 500) return { plan: null, stage: { id: p.e.id, parent: p.e.parent ?? null, x: Math.round(sx), z: Math.round(sz) } };
            }
          }
        return { plan: null, stage: null };
      },
      [want, exclude, maxR] as const,
    );
  let found = await find();
  let orig: { id: string; x: number; z: number } | null = null;
  if (!found.plan && found.stage) {
    const st = found.stage;
    const at = await serverPos(page, st.id);
    if (at) orig = { id: st.id, ...at };
    const res = await page.evaluate(async (q) => {
      const me = await (await fetch('/api/me')).json();
      const r = await fetch(`/api/nodes/${q.id}/move`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ parentId: q.parent, x: q.x, z: q.z, fit: true }) });
      return r.status;
    }, st);
    expect(res, 'staging move saved').toBe(200);
    await openMap(page);
    found = await find();
  }
  const plan = found.plan;
  expect(plan, `a place with a ${want} spot nearby`).not.toBeNull();
  // look at the midpoint, close enough that places can be dragged (district zoom), turned so both fit
  // (a phone screen is narrow: the place and the spot go top and bottom), clear of the auto-pan edges
  const inView = (q: { x: number; y: number } | null, vw: { w: number; h: number }) => !!q && q.x > 80 && q.x < vw.w - 80 && q.y > 180 && q.y < vw.h - 120;
  const vw = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
  for (const turn of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const fit = await page.evaluate(
      ([p, k]) => {
        const w = (window as A).__atlas;
        const mx = (p.x + p.px) / 2, mz = (p.z + p.pz) / 2;
        if (w.selected) w.select(null);
        w.rig.stop();
        w.rig.set({ target: { x: mx, y: w.terrain.groundY(mx, mz), z: mz }, dist: Math.min(2900, Math.max(1500, p.r * 1.6)), polar: 0.5, az: (k * Math.PI) / 4 });
        return null;
      },
      [plan!, turn] as const,
    );
    void fit;
    await settle(page, 400);
    const ends = await page.evaluate((p) => {
      const w = (window as A).__atlas;
      const a = w.screenOf(p.id);
      // the spot's screen point: nearest grid pixel whose ground is the spot
      let best: A = null;
      for (let y = 100; y < innerHeight - 60; y += 12)
        for (let x = 40; x < innerWidth - 40; x += 12) {
          const g = w.groundAt(x, y);
          if (!g) continue;
          const d = Math.hypot(g.x - p.x, g.z - p.z);
          if (!best || d < best.d) best = { x, y, d };
        }
      return { a, b: best && best.d < 150 ? best : null };
    }, plan!);
    if (inView(ends.a, vw) && inView(ends.b, vw)) break;
  }
  await settle(page, 800);
  const pts = await page.evaluate((p) => {
    const w = (window as A).__atlas;
    const c = w.screenOf(p.id);
    // a pixel on the place's own model (a scene can be hollow at its anchor), nearest the anchor
    let at: A = null;
    for (let r = 0; r <= 90 && !at; r += 3)
      for (let k = 0; k < Math.max(1, r * 2) && !at; k++) {
        const x = c.x + Math.cos((k / Math.max(1, r * 2)) * Math.PI * 2) * r, y = c.y + Math.sin((k / Math.max(1, r * 2)) * Math.PI * 2) * r;
        if (w.placeModelAt(x, y) === p.id && document.elementFromPoint(x, y)?.tagName === 'CANVAS') at = { x, y, front: c.front };
      }
    // the spot's screen point: search the screen for the pixel whose ground is nearest the spot
    let best: A = null;
    for (let y = 180; y < innerHeight - 120; y += 6)
      for (let x = 80; x < innerWidth - 80; x += 6) {
        const g = w.groundAt(x, y);
        if (!g) continue;
        const d = Math.hypot(g.x - p.x, g.z - p.z);
        if (!best || d < best.d) best = { x, y, d, gx: g.x, gz: g.z };
      }
    return { place: at, spot: best, level: w.level };
  }, plan!);
  // where to put it back afterwards: before any staging move
  const home = orig && orig.id === plan!.id ? { px: orig.x, pz: orig.z } : {};
  return { ...plan!, ...pts, ...home, from0: { x: plan!.px, z: plan!.pz } };
}

/** Puts a place back where it was (so later specs find the map as they expect). */
export async function putBack(page: Page, q: { id: string; parent: string | null; px: number; pz: number }) {
  const status = await page.evaluate(async (v) => {
    const me = await (await fetch('/api/me')).json();
    const r = await fetch(`/api/nodes/${v.id}/move`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ parentId: v.parent, x: v.px, z: v.pz }) });
    return r.status;
  }, q);
  expect(status, 'put back').toBe(200);
}

/** Where the server has a place now. */
export async function serverPos(page: Page, id: string): Promise<{ x: number; z: number } | null> {
  return page.evaluate(async (pid) => {
    const r = await fetch('/api/world');
    const w = await r.json();
    const p = (w.places as A[]).find((q) => q.id === pid);
    return p ? { x: p.x, z: p.z } : null;
  }, id);
}

/** What the map shows at a point: height above the sea, and whether an island stands there. */
export async function landAt(page: Page, x: number, z: number) {
  return page.evaluate(
    ([px, pz]) => {
      const t = (window as A).__atlas.terrain;
      const ring = [0, 1, 2, 3, 4, 5].map((i) => t.heightAt(px + Math.cos(i) * 50, pz + Math.sin(i) * 50));
      return { rel: t.relAt(px, pz), island: t.islandAt(px, pz) > 0, bumpy: Math.max(...ring) - Math.min(...ring), islands: t.islandList.length };
    },
    [x, z] as const,
  );
}

export const haptics = (page: Page) => page.evaluate(() => ((window as A).__atlasHaptics ?? []).map((h: A) => h.pattern as string));

/**
 * PHONE PASS layout check: inside the first visible `panel`, every field and button (outside scrolling
 * lists) sits inside the panel and inside the visible screen (above the keyboard), and the `confirm`
 * button (if given) exists and is at least `minH` px tall. Returns the problems found ([] = fine).
 */
export async function layoutIssues(page: Page, panel: string, confirm?: string, minH = 44): Promise<string[]> {
  return page.evaluate(
    ([sel, conf, mh]) => {
      const out: string[] = [];
      const p = [...document.querySelectorAll<HTMLElement>(sel as string)].find((e) => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
      if (!p) return [`no visible ${sel}`];
      const pr = p.getBoundingClientRect();
      const vv = window.visualViewport;
      const W = innerWidth, H = vv ? vv.offsetTop + vv.height : innerHeight;
      const t = 1.5;
      if (pr.left < -t || pr.top < -t || pr.right > W + t || pr.bottom > H + t) out.push(`${sel} off screen ${Math.round(pr.left)},${Math.round(pr.top)},${Math.round(pr.right)},${Math.round(pr.bottom)}`);
      // a panel that scrolls itself: its rows may run past its bottom (they scroll into view)
      const ps = getComputedStyle(p);
      const pScroll = /(auto|scroll)/.test(ps.overflowY) && p.scrollHeight > p.clientHeight + 1;
      const scrolls = (el: Element) => {
        for (let n = el.parentElement; n && n !== p; n = n.parentElement) {
          const s = getComputedStyle(n);
          if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)) return true;
        }
        return false;
      };
      for (const el of p.querySelectorAll<HTMLElement>('input:not([type="checkbox"]):not([type="color"]):not([type="file"]), textarea, select, button')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden' || scrolls(el)) continue;
        const name = `${el.tagName.toLowerCase()}.${el.className || el.getAttribute('aria-label') || ''}`;
        if (r.left < pr.left - t || r.right > pr.right + t || (!pScroll && (r.top < pr.top - t || r.bottom > pr.bottom + t))) out.push(`${name} sticks out of ${sel}`);
        if (r.left < -t || r.right > W + t || (!pScroll && (r.top < -t || r.bottom > H + t))) out.push(`${name} off screen`);
      }
      if (conf) {
        const c = p.querySelector<HTMLElement>(conf as string);
        if (!c) out.push(`no confirm ${conf}`);
        else if (c.getBoundingClientRect().height < (mh as number) - 0.5) out.push(`confirm ${conf} is ${Math.round(c.getBoundingClientRect().height)} px tall`);
      }
      return out;
    },
    [panel, confirm ?? '', minH] as const,
  );
}
