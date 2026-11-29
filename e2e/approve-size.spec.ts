// APPROVE-SIZE (docs/APPROVE-SIZE-NOTES.md), production build behind the real server: approving a
// home-path suggestion (area → district → place → task) shows the new area at the area level's size and
// the place at the smaller place size right away, exactly as a fresh page load shows them (no reload).
// Also: an "Academics → Cal Poly" district carries the built-in Cal Poly campus and no AI placeholder.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };

async function openMap(page: Page) {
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
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;
const W = <R, P>(page: Page, fn: (w: A, p: P) => R, p?: P) => page.evaluate(([src, arg]) => new Function('w', 'p', `return (${src})(w, p)`)((window as A).__atlas, arg), [fn.toString(), p] as const) as Promise<Awaited<R>>;
const idOf = (page: Page, name: string) => W(page, (w, n: string) => [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id ?? null, name);
type Size = { r: number; base: number; content: number; k: number } | null;
/** What the map shows for an owner: footprint radius now, its level base, the content factor, and the size group's scale. */
const sizeOf = (page: Page, id: string) => W(page, (w, i: string) => {
  const f = w.footprintOf(i);
  return f ? { r: Math.round(f.r), base: f.base, content: f.content, k: Math.round(w.sizeOf(i) * 1000) / 1000 } : null;
}, id) as Promise<Size>;
/** Waits until the owner's size stops changing (land grown, models popped in, content size eased). */
async function settled(page: Page, id: string): Promise<Size> {
  let last = '';
  let same = 0;
  for (let i = 0; i < 120; i++) {
    const s = await sizeOf(page, id);
    const key = JSON.stringify(s);
    same = s && key === last ? same + 1 : 0;
    last = key;
    if (same >= 4) return s;
    await page.waitForTimeout(250);
  }
  return JSON.parse(last) as Size;
}

async function propose(page: Page, node: unknown) {
  const res = await page.evaluate(async (node) => {
    const me = await (await fetch('/api/me')).json();
    const tok = await (await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ name: `e2e approve-size ${Date.now()}`, scope: 'propose' }) })).json();
    const r = await fetch('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.secret}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose', arguments: { op: { op: 'create_node', node }, reason: 'e2e' } } }),
    });
    return r.text();
  }, node);
  expect(res).toContain('proposed');
}

async function approveInTray(page: Page, title: string) {
  await page.locator('.tray > .sq').click();
  const row = page.locator('.tray .sg', { hasText: title });
  await expect(row).toBeVisible(T);
  await row.locator('button', { hasText: 'Approve' }).click();
  await expect(page.locator('.sh-row.ui4-pulse', { hasText: title })).toBeVisible(T);
  await page.locator('.tray .ui4-x').click();
}

async function trash(page: Page, id: string) {
  await page.evaluate(async (id) => {
    const me = await (await fetch('/api/me')).json();
    await fetch(`/api/nodes/${id}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
  }, id);
}

const shots = 'docs/private/approve-size';

test.describe('approve size', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'firefox'].includes(info.project.name), 'desktop flows'));
  test.setTimeout(600_000);

  test('an approval-created area, district and place have their reload sizes at once', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openMap(page);
    const n = Date.now() % 100000;
    const area = `Hobbies ${n}`;
    const district = `Workshop ${n}`;
    const place = `Bench ${n}`;
    const title = `Sand the shelf ${n}`;
    await propose(page, { kind: 'task', title, home: { kind: 'area', title: area, district, place } });
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    if (info.project.name === 'desktop') await page.screenshot({ path: `${shots}/1-before-approve.png` });
    await approveInTray(page, title);
    const aid = (await idOf(page, area))!;
    const pid = (await idOf(page, place))!;
    expect(aid).toBeTruthy();
    expect(pid).toBeTruthy();
    await expect.poll(() => W(page, (w, i: string) => w.growthOf(i), aid), T).toBe(1);
    const liveArea = await settled(page, aid);
    const livePlace = await settled(page, pid);
    if (info.project.name === 'desktop') {
      await W(page, (w, i: string) => w.flyTo(i, 300), aid);
      await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${shots}/2-after-approve-no-reload.png` });
    }
    // the area level's base (as a manually created area), the place a smaller one
    expect(liveArea?.base).toBe(260);
    expect(livePlace?.base).toBe(80);
    expect(liveArea!.r / (liveArea!.base * liveArea!.content)).toBeCloseTo(1, 1);
    expect(livePlace!.r / (livePlace!.base * livePlace!.content)).toBeCloseTo(1, 1);

    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    const loadArea = await settled(page, aid);
    const loadPlace = await settled(page, pid);
    if (info.project.name === 'desktop') {
      await W(page, (w, i: string) => w.flyTo(i, 300), aid);
      await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${shots}/3-after-reload.png` });
    }
    expect(liveArea).toEqual(loadArea);
    expect(livePlace).toEqual(loadPlace);
    expect(errors).toEqual([]);
    await trash(page, aid);
  });

  test('a Cal Poly district made by an approval brings the campus live; its class sits beside it; the area has no placeholder', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openMap(page);
    // the seeded Cal Poly (with its campus) goes to the trash first, so the approval makes a new one
    const old = (await idOf(page, 'Cal Poly'))!;
    const academics = (await idOf(page, 'Academics'))!;
    const lmBefore = (await W(page, (w) => w.landmarkIds)) as string[];
    await trash(page, old);
    await expect.poll(() => W(page, (w) => w.landmarkIds.length), T).toBe(lmBefore.length - 3);
    const n = Date.now() % 1000;
    const place = `CSC ${4000 + n} Operating Systems`;
    const title = `Quiz ${n} live`;
    await propose(page, { kind: 'task', title, home: { kind: 'area', title: 'Academics', district: 'Cal Poly', place } });
    await approveInTray(page, title);
    await expect.poll(() => idOf(page, place), T).not.toBeNull();
    const cp = (await idOf(page, 'Cal Poly'))!;
    const pid = (await idOf(page, place))!;
    expect(cp).not.toBe(old);
    // the campus, stadium and P arrive without a reload, at the area level's size
    await expect.poll(() => W(page, (w) => w.landmarkIds.length), T).toBe(lmBefore.length);
    const campus = await settled(page, cp);
    const cls = await settled(page, pid);
    expect(campus?.base).toBe(260);
    expect(cls?.base).toBe(80);
    expect(await W(page, (w, i: string) => w.placed.get(i).e.placeholder ?? null, academics)).toBeNull();
    // the class stands beside the campus, not on it (the drawn campus fills 260 m about the district's spot)
    const d = await W(page, (w, ids: string[]) => Math.hypot(w.placed.get(ids[0]).x - w.placed.get(ids[1]).x, w.placed.get(ids[0]).z - w.placed.get(ids[1]).z), [cp, pid]);
    expect(d).toBeGreaterThanOrEqual(campus!.r + cls!.r);
    if (info.project.name === 'desktop') {
      await W(page, (w, i: string) => w.flyTo(i, 300), cp);
      await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `${shots}/4-academics-calpoly-campus-live.png` });
    }
    // a fresh load shows the same
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    expect(await settled(page, cp)).toEqual(campus);
    expect(await settled(page, pid)).toEqual(cls);
    expect(errors).toEqual([]);
    // leave the stack as it was: the new district goes, the seeded one comes back (campus live again)
    await trash(page, cp);
    await page.evaluate(async (id) => {
      const me = await (await fetch('/api/me')).json();
      await fetch(`/api/nodes/${id}/restore`, { method: 'POST', headers: { 'x-csrf-token': me.csrfToken } });
    }, old);
    await expect.poll(() => W(page, (w) => w.landmarkIds.length), T).toBe(lmBefore.length);
    await expect.poll(() => idOf(page, 'Cal Poly'), T).toBe(old);
  });
});
