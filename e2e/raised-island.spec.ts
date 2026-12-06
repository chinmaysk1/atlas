// Raised islands look like the real main islands wherever they are put (bug from the user, 12-05: their
// "test" area dragged to the top of the map at (-6336, -8196), deep sea, became a tiny flat circle).
// Creates an area at that exact spot, looks at it from above and checks what the map draws there: a
// main-island-sized island with hills and a wandering coast, the area standing level on it; the drag
// preview (GPU) shows the same island; frame time is reported. Shots: docs/screens/raised-island-*.png.
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openMap } from './place-drag';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;
const SPOT = { x: -6336, z: -8196 };
const shots = 'docs/screens';
const label = process.env.ATLAS_SHOT_LABEL ?? 'after';

async function api(page: Page, method: string, url: string, body?: unknown) {
  return page.evaluate(
    async ([m, u, b]) => {
      const me = await (await fetch('/api/me')).json();
      const r = await fetch(u as string, { method: m as string, headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: b ? JSON.stringify(b) : undefined });
      return { status: r.status, json: r.headers.get('content-type')?.includes('json') ? await r.json() : null };
    },
    [method, url, body] as const,
  );
}

/** Looks straight-ish down at the spot, far enough out to see the whole island, and waits for the land to stream in. */
async function lookAt(page: Page, dist: number) {
  await page.evaluate(
    ([x, z, d]) => {
      const w = (window as A).__atlas;
      if (w.selected) w.select(null);
      w.rig.stop();
      w.rig.set({ target: { x, y: 0, z }, dist: d, polar: 0.42, az: 0 });
    },
    [SPOT.x, SPOT.z, dist] as const,
  );
  await page.waitForFunction(() => (window as A).__atlas.terrain.pending === 0, null, { timeout: 60_000 });
  await page.waitForTimeout(2500);
  await page.waitForFunction(() => (window as A).__atlas.terrain.pending === 0, null, { timeout: 60_000 });
  await page.waitForTimeout(800);
}

/** What the map draws around the spot: land area, highest point, coast spread, the ground under the area. */
async function survey(page: Page) {
  return page.evaluate(
    ([sx, sz]) => {
      const t = (window as A).__atlas.terrain;
      const own = (t.islandList as A[]).find((s) => Math.hypot(s.x - sx, s.z - sz) < 5) ?? null;
      const step = 50, R = 6500;
      let land = 0, peak = -Infinity, cx = 0, cz = 0;
      for (let z = sz - R; z <= sz + R; z += step)
        for (let x = sx - R; x <= sx + R; x += step) {
          const v = t.relAt(x, z);
          if (v > 0) {
            land++;
            cx += x;
            cz += z;
          }
          peak = Math.max(peak, v);
        }
      cx /= Math.max(1, land);
      cz /= Math.max(1, land);
      const radii: number[] = [];
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * Math.PI * 2;
        let last = 0;
        for (let d = 0; d < R; d += 10) if (t.relAt(cx + Math.cos(a) * d, cz + Math.sin(a) * d) > 0) last = d;
        radii.push(last);
      }
      const mean = radii.reduce((a, b) => a + b, 0) / radii.length;
      const sd = Math.sqrt(radii.reduce((a, b) => a + (b - mean) ** 2, 0) / radii.length);
      const under = Array.from({ length: 16 }, (_, i) => t.relAt(sx + Math.cos(i) * (60 + (i % 4) * 50), sz + Math.sin(i) * (60 + (i % 4) * 50)));
      return { own, km2: (land * step * step) / 1e6, peak, spread: sd / Math.max(1, mean), underMin: Math.min(...under), underRange: Math.max(...under) - Math.min(...under) };
    },
    [SPOT.x, SPOT.z] as const,
  );
}

/** Share of the screen's middle that is land (green/sand, not water blue). */
async function landShare(page: Page) {
  const png = await page.screenshot();
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const x0 = Math.round(img.width * 0.15), y0 = Math.round(img.height * 0.2), w = Math.round(img.width * 0.7), h = Math.round(img.height * 0.6);
    const d = g.getImageData(x0, y0, w, h).data;
    let land = 0;
    for (let i = 0; i < d.length; i += 16) if (d[i + 1]! >= d[i + 2]! || d[i]! > d[i + 2]! + 10) land++;
    return land / (d.length / 16);
  }, png.toString('base64'));
}

/** Frame times (ms) over a slow turn around the island. */
async function frameTimes(page: Page, ms = 3000) {
  return page.evaluate(
    (dur) =>
      new Promise<{ mean: number; p95: number }>((res) => {
        const w = (window as A).__atlas, az0 = w.rig.az, out: number[] = [];
        let last = performance.now();
        const t0 = last;
        const tick = (now: number) => {
          out.push(now - last);
          last = now;
          w.rig.az = az0 + ((now - t0) / dur) * 0.6;
          if (now - t0 < dur) requestAnimationFrame(tick);
          else {
            out.shift();
            out.sort((a, b) => a - b);
            res({ mean: out.reduce((a, b) => a + b, 0) / out.length, p95: out[Math.floor(out.length * 0.95)]! });
          }
        };
        requestAnimationFrame(tick);
      }),
    ms,
  );
}

test.describe('raised islands', () => {
  test.setTimeout(240_000);

  test("the user's test area at the top of the map is a realistic island, not a tiny circle", async ({ page }, info) => {
    mkdirSync(shots, { recursive: true });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => m.type() === 'error' && /shader|webgl|glsl/i.test(m.text()) && errors.push(m.text()));
    await openMap(page);
    const made = await api(page, 'POST', '/api/nodes', { kind: 'area', title: 'Raised island test', place: { x: SPOT.x, z: SPOT.z } });
    expect(made.status).toBe(201);
    const id = (made.json.node ?? made.json).id as string;
    try {
      await openMap(page);
      const at = await page.evaluate((pid) => {
        const p = (window as A).__atlas.placed.get(pid);
        return p ? { x: p.x, z: p.z } : null;
      }, id);
      expect(at, 'the area is on the map').not.toBeNull();
      expect(Math.hypot(at!.x - SPOT.x, at!.z - SPOT.z), 'at the user’s spot').toBeLessThan(5);
      await lookAt(page, info.project.name === 'iphone' || info.project.name === 'phone' ? 14000 : 10000);
      await page.screenshot({ path: `${shots}/raised-island-${label}-${info.project.name}.png` });
      const perf = await frameTimes(page);
      console.log(`[raised-island] ${info.project.name} frame ms mean ${perf.mean.toFixed(1)} p95 ${perf.p95.toFixed(1)}`);
      const s = await survey(page);
      console.log(`[raised-island] ${info.project.name} island r ${s.own?.r} km2 ${s.km2.toFixed(1)} peak ${s.peak.toFixed(0)} spread ${s.spread.toFixed(2)}`);

      // an island under the area, the size of a main island (the bug: r 590 m, a 9 m high disc of ~1 km2)
      expect(s.own, 'an island under the area').not.toBeNull();
      expect(s.own.r).toBeGreaterThan(2000);
      expect(s.km2).toBeGreaterThan(5);
      // hills, and a coast that wanders (not a circle)
      expect(s.peak).toBeGreaterThan(150);
      expect(s.spread).toBeGreaterThan(0.15);
      // the area stands on dry, level ground
      expect(s.underMin).toBeGreaterThan(5);
      expect(s.underRange).toBeLessThan(0.05);

      if (info.project.name === 'desktop') {
        // the drag preview (GPU mirror) draws the same island: hide the baked one, preview it, compare
        await lookAt(page, 10000);
        const baked = await landShare(page);
        await page.evaluate((own) => {
          const t = (window as A).__atlas.terrain;
          t.setIslands([]);
          t.setPreview({ mode: 'island', ...own });
        }, s.own);
        await page.waitForTimeout(1500);
        const preview = await landShare(page);
        await page.screenshot({ path: `${shots}/raised-island-${label}-preview.png` });
        console.log(`[raised-island] land share baked ${baked.toFixed(3)} preview ${preview.toFixed(3)}`);
        expect(baked).toBeGreaterThan(0.08);
        expect(Math.abs(preview - baked)).toBeLessThan(Math.max(0.03, baked * 0.2));
      }
      expect(errors).toEqual([]);
    } finally {
      await api(page, 'DELETE', `/api/nodes/${id}`);
    }
  });
});
