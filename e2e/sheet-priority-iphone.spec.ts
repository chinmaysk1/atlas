// Sheet priority (reminders plan S6), iPhone emulation: when the screen has room for one sheet, the place whose
// nearest open task is due soonest wins it over a fuller place with no due date; with no dues the order is the
// old one (the fuller place). Two new places stand side by side so their sheets are the same kind and size; the
// phone screen is shortened until one of the two fits.
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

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

const api = (page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([m, p, b]) => {
      const me = await (await fetch('/api/me')).json();
      const r = await fetch(`/api${p as string}`, {
        method: m as string,
        headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken },
        body: b ? JSON.stringify(b) : undefined,
      });
      return r.status === 204 ? null : r.json();
    },
    [method, path, body] as const,
  );

async function flyTo(page: Page, name: string) {
  await page.evaluate((n) => {
    const w = (window as A).__atlas;
    w.flyTo([...w.placed.values()].find((p: A) => p.e.name === n)?.e.id, 400);
  }, name);
  await page.waitForFunction(() => !(window as A).__atlas.rig.flying, null, T);
  await page.waitForTimeout(800);
}
const shown = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.msheet')]
      .filter((e) => e.style.visibility === 'visible')
      .map((e) => e.getAttribute('aria-label')),
  );

test.describe('sheet priority', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'iphone', 'iPhone emulation only'));
  test.setTimeout(240_000);

  test('with room for one sheet, the place due tomorrow shows over the fuller place with nothing due', async ({ page }) => {
    await openMap(page);
    const world = (await api(page, 'GET', '/world')) as { places: { id: string; name: string; x: number; z: number }[] };
    const dist = world.places.find((p) => p.name === 'Projects')!;
    const sp = world.places.find((p) => p.name === 'Spotter')!;
    const made: string[] = [];
    const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
    try {
      // two plain places side by side (same kind of marker, same size) near Spotter, one a little up the screen
      const mk = async (name: string, dx: number, dz: number) =>
        ((await api(page, 'POST', '/nodes', { kind: 'place', title: name, parentId: dist.id, place: { x: sp.x + dx, z: sp.z + dz } })) as A).node.id as string;
      const A1 = await mk('S6 full', -250, 400);
      const B1 = await mk('S6 due', 250, 400);
      made.push(A1, B1);
      for (let i = 0; i < 4; i++) made.push(((await api(page, 'POST', '/nodes', { kind: 'note', title: `s6 note ${i}`, parentId: A1 })) as A).node.id);
      const dueTask = ((await api(page, 'POST', '/nodes', { kind: 'task', title: 's6 task', parentId: B1, dueAt: day(20) })) as A).node.id as string;
      made.push(dueTask);
      await page.waitForTimeout(2500);
      await flyTo(page, 'S6 full');
      await page.evaluate(() => { (window as A).__atlas.rig.target.x += 250; });
      await page.waitForTimeout(1200);
      // room for exactly one sheet (a 390 x 520 screen: the two stacked sheets need about 100 px more)
      await page.setViewportSize({ width: 390, height: 520 });
      // nothing due soon (20 days out is past the 14-day edge, so no pull): the fuller place has the room, as before
      await expect.poll(() => shown(page), T).toEqual(['S6 full']);
      // its neighbour's task is due tomorrow: the emptier place takes the room
      await api(page, 'PATCH', `/nodes/${dueTask}`, { dueAt: day(1) });
      await expect.poll(() => shown(page), T).toEqual(['S6 due']);
      // pushed out again: the old order is back
      await api(page, 'PATCH', `/nodes/${dueTask}`, { dueAt: day(20) });
      await expect.poll(() => shown(page), T).toEqual(['S6 full']);
    } finally {
      for (const id of made) await api(page, 'DELETE', `/nodes/${id}`);
    }
  });
});
