// P3 interaction redesign (PLAN §1b), desktop, production build behind the real server:
//   in-map sheets at district zoom, quick add at a click, a new place / new area on open land,
//   drag a row onto another row to link them, no page errors.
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

type Win = { __atlas: { placed: Map<string, { e: { id: string; name: string } }>; flyTo(id: string, ms?: number): void; rig: { flying: boolean }; anchorOf(id: string): { x: number; y: number } | null; growthOf(id: string): number } };
const idOf = (page: Page, name: string) => page.evaluate((n) => [...(window as unknown as Win).__atlas.placed.values()].find((p) => p.e.name === n)?.e.id ?? null, name);
async function fly(page: Page, to: string) {
  const id = to === 'region' ? 'region' : await idOf(page, to);
  await page.evaluate((i) => (window as unknown as Win).__atlas.flyTo(i!, 600), id);
  await page.waitForFunction(() => !(window as unknown as Win).__atlas.rig.flying, null, T);
  await page.waitForTimeout(800);
}
/** A screen point on dry land at least `far` m from everything on the map. */
const openLand = (page: Page, far: number) =>
  page.evaluate((far) => {
    const w = (window as unknown as { __atlas: { placed: Map<string, { x: number; z: number }>; groundAt(x: number, y: number): { x: number; z: number } | null; terrain: { relAt(x: number, z: number): number } } }).__atlas;
    const ents = [...w.placed.values()];
    let best: { x: number; y: number; c: number } | null = null;
    for (let y = 170; y < innerHeight - 130; y += 30)
      for (let x = 90; x < innerWidth - 130; x += 30) {
        const g = w.groundAt(x, y);
        if (!g || w.terrain.relAt(g.x, g.z) < 8) continue;
        if (Math.min(...ents.map((p) => Math.hypot(p.x - g.x, p.z - g.z))) < far) continue;
        const c = Math.hypot(x - innerWidth / 2, y - innerHeight / 2);
        if (!best || c < best.c) best = { x, y, c };
      }
    return best;
  }, far);

test('p3: sheets, quick add, new place + area on open land, drag to link', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop flow (the phone layout is covered by the shots)');
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const run = Date.now().toString(36);
  await openMap(page);

  // ---- sheets: every place in the district shows its notes and tasks without a click
  await fly(page, 'Projects');
  const spotter = page.locator('.msheet[aria-label="Spotter"]');
  await expect(spotter).toBeVisible(T);
  await expect(spotter).toContainText('Voice callout test', T);

  // ---- quick add: click on the place -> a box right there -> Enter saves into its sheet
  const sid = (await idOf(page, 'Spotter'))!;
  const at = await page.evaluate((i) => (window as unknown as Win).__atlas.anchorOf(i), sid);
  await page.mouse.click(at!.x, at!.y + 14);
  const box = page.getByRole('form', { name: 'Add to Spotter' });
  await expect(box).toBeVisible(T);
  const note = `Quick ${run} brake marker`;
  await page.keyboard.type(note);
  await page.keyboard.press('Enter');
  await expect(box).toBeHidden(T);
  await expect(spotter).toContainText(note, T);
  await expect
    .poll(async () => page.evaluate(async (i) => JSON.stringify(await (await fetch(`/api/nodes/${i}?depth=1`)).json()), sid), T)
    .toContain(note);

  // ---- new place: click open land at district zoom -> "New place in <district>"
  await fly(page, 'Personal');
  const land = await openLand(page, 320);
  expect(land, 'open land in the district').not.toBeNull();
  await page.mouse.click(land!.x, land!.y);
  const np = page.locator('form.qadd');
  await expect(np).toContainText('New place in', T);
  const placeName = `Groceries ${run}`;
  await page.keyboard.type(placeName);
  await page.keyboard.press('Enter');
  await expect(np).toBeHidden(T);
  await expect.poll(() => idOf(page, placeName), T).not.toBeNull();
  await expect(page.locator(`.msheet[aria-label="${placeName}"]`)).toBeAttached(T);

  // ---- new area: click open land at island zoom -> the land rises around it
  await fly(page, 'region');
  const far = await openLand(page, 2300);
  if (far) {
    await page.mouse.click(far.x, far.y);
    await expect(page.locator('form.qadd')).toContainText('New area here', T);
    const area = `Garden ${run}`;
    await page.keyboard.type(area);
    await page.keyboard.press('Enter');
    await expect(page.locator('form.qadd')).toBeHidden(T);
    await expect.poll(() => idOf(page, area), T).not.toBeNull();
    const aid = (await idOf(page, area))!;
    await expect.poll(() => page.evaluate((i) => (window as unknown as Win).__atlas.growthOf(i), aid), T).toBe(1);
  }

  // ---- drag a row onto a row in another sheet -> linked
  await fly(page, 'Academics');
  const from = page.locator('.msheet[aria-label="UI/UX course"] .sh-row', { hasText: 'Case study' });
  const to = page.locator('.msheet[aria-label="CSC 365"] .sh-row', { hasText: 'Indexes cheat sheet' });
  await expect(from).toBeVisible(T);
  await expect(to).toBeVisible(T);
  const a = (await from.boundingBox())!, b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 40, a.y + a.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(a.x + 40 + ((b.x - a.x) * i) / 10, a.y + a.height / 2 + ((b.y - a.y) * i) / 10);
  await expect(page.locator('.ct-hint')).toContainText('Release to link');
  await page.mouse.up();
  await expect(page.locator('.toasts')).toContainText(/Linked|already linked/, T);
  await expect(to.locator('.sh-lk')).toBeVisible(T);

  expect(errors).toEqual([]);
});

test('p3 growth: a thought whose best home is new makes it; the land rises; a second client sees it live', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop flow');
  test.setTimeout(600_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openMap(page);
  const other = await context.newPage();
  other.on('pageerror', (e) => errors.push(`second: ${e}`));
  await openMap(other);

  // the add card offers the new area first, with its reason
  const bar = page.getByLabel('Search or add a thought');
  await bar.fill('Hike the ridge trail Saturday');
  await page.locator('.sdrop .sr.add').click();
  const dialog = page.getByRole('dialog', { name: 'Add a thought' });
  await expect(dialog.getByRole('radio', { name: /New area: Outdoors/ })).toHaveAttribute('aria-checked', 'true', T);
  await expect(dialog).toContainText('hills');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).toBeHidden(T);

  // the land rises (growth animation runs to 1), the trailhead model is there, on both clients
  await expect.poll(() => idOf(page, 'Outdoors'), T).not.toBeNull();
  const oid = (await idOf(page, 'Outdoors'))!;
  await expect.poll(() => page.evaluate((i) => (window as unknown as Win).__atlas.growthOf(i), oid), T).toBe(1);
  await expect.poll(() => idOf(other, 'Outdoors'), T).toBe(oid);
  await expect.poll(() => other.evaluate((i) => (window as unknown as Win).__atlas.growthOf(i), oid), T).toBe(1);
  await expect(other.locator('.toasts')).not.toContainText('Reload');

  // a place with no kit piece: placeholder with its caption on both clients
  await bar.fill('Spicy miso ramen recipe');
  await page.locator('.sdrop .sr.add').click();
  await expect(dialog.getByRole('radio', { name: /New place: Kitchen/ })).toHaveAttribute('aria-checked', 'true', T);
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(() => idOf(other, 'Kitchen'), T).not.toBeNull();
  const kid = (await idOf(other, 'Kitchen'))!;
  await expect.poll(() => other.evaluate((i) => (window as unknown as { __atlas: { placed: Map<string, { e: { placeholder?: string } }> } }).__atlas.placed.get(i)?.e.placeholder ?? '', kid), T).toBe('Model coming on the next agent run');
  expect(errors).toEqual([]);
});
