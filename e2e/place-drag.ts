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
  const plan = await page.evaluate(
    ([kind, skip]) => {
      const w = (window as A).__atlas, t = w.terrain, half = w.dropHalf;
      const all = [...w.placed.values()] as A[];
      const free = (x: number, z: number) => all.every((p) => Math.hypot(p.x - x, p.z - z) > 320);
      const ok = (x: number, z: number) => {
        if (Math.abs(x) > half - 500 || Math.abs(z) > half - 500 || !free(x, z)) return false;
        const h = t.land.height(x, z);
        if (kind === "sea") return h < -30 && t.relAt(x, z) < -5;
        const s = Math.max(Math.abs(t.land.height(x + 60, z) - t.land.height(x - 60, z)), Math.abs(t.land.height(x, z + 60) - t.land.height(x, z - 60))) / 120;
        return t.relAt(x, z) > 25 && s > 0.3;
      };
      let best: A = null;
      for (const p of all) {
        if (p.e.kind !== 'place' || (skip as string[]).includes(p.e.id) || !w.riding.some((r: A) => r.owner === p.e.id)) continue;
        for (let r = 400; r <= 2300; r += 50)
          for (let a = 0; a < 48; a++) {
            const x = p.x + Math.cos((a / 48) * Math.PI * 2) * r, z = p.z + Math.sin((a / 48) * Math.PI * 2) * r;
            if (ok(x, z) && (!best || r < best.r)) best = { id: p.e.id, name: p.e.name, x, z, r, px: p.x, pz: p.z };
          }
      }
      return best;
    },
    [want, exclude] as const,
  );
  expect(plan, `a place with a ${want} spot nearby`).not.toBeNull();
  // look at the midpoint, close enough that places can be dragged (district zoom), both in view
  await page.evaluate((p) => {
    const w = (window as A).__atlas;
    const mx = (p.x + p.px) / 2, mz = (p.z + p.pz) / 2;
    w.rig.flyTo({ target: { x: mx, y: w.terrain.groundY(mx, mz), z: mz, clone() { return this; } }, dist: Math.min(2900, Math.max(1500, p.r * 1.6)), polar: 0.55, az: w.rig.az }, 300);
  }, plan!);
  await settle(page, 1200);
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
    for (let y = 120; y < innerHeight - 80; y += 6)
      for (let x = 60; x < innerWidth - 60; x += 6) {
        const g = w.groundAt(x, y);
        if (!g) continue;
        const d = Math.hypot(g.x - p.x, g.z - p.z);
        if (!best || d < best.d) best = { x, y, d, gx: g.x, gz: g.z };
      }
    return { place: at, spot: best, level: w.level };
  }, plan!);
  return { ...plan!, ...pts };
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
