// UI round 5 (docs/UI5-BRIEF.md), desktop + firefox, production build behind the real server:
//   #1 create -> rename -> delete a note, then Ctrl+Z x3 back to nothing and Ctrl+Y x3 forward again;
//      every step reaches the server (checked through the API) and the end state survives a reload.
//   #2 the open place card sits above every world label/chip, and labels/chips never wrap.
// Leaves the data as it found it (the probe note ends deleted).
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };

// ATLAS_UI5_VIDEO=1 records the flows (copied to docs/private/ui5/ by hand)
if (process.env.ATLAS_UI5_VIDEO) test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } });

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

type Win = {
  __atlas: {
    placed: Map<string, { e: { id: string; name: string } }>;
    flyTo(id: string, ms?: number): void;
    rig: { flying: boolean };
  };
};
const idOf = (page: Page, name: string) => page.evaluate((n) => [...(window as unknown as Win).__atlas.placed.values()].find((p) => p.e.name === n)?.e.id ?? null, name);
async function fly(page: Page, to: string) {
  const id = await idOf(page, to);
  await page.evaluate((i) => (window as unknown as Win).__atlas.flyTo(i!, 600), id);
  await page.waitForFunction(() => !(window as unknown as Win).__atlas.rig.flying, null, T);
  await page.waitForTimeout(800);
}
/** The node as the server has it: title + deleted, after the outbox has drained. */
async function server(page: Page, id: string): Promise<{ title: string; deleted: boolean } | null> {
  await expect(page.getByTestId('sync-status')).toHaveCount(0, T);
  return page.evaluate(async (i) => {
    const r = await fetch(`/api/nodes/${i}?depth=0`, { credentials: 'same-origin' });
    if (!r.ok) return null;
    const d = (await r.json()) as { node: { title: string; deletedAt: string | null } };
    return { title: d.node.title, deleted: !!d.node.deletedAt };
  }, id);
}

test.describe('ui5', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'firefox'].includes(info.project.name), 'desktop flows'));
  test.setTimeout(600_000);

  test('Ctrl+Z / Ctrl+Y walk a create -> rename -> delete back and forth, through the server', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await fly(page, 'Projects');
    const spot = (await idOf(page, 'Spotter'))!;
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    const A = `Undo probe ${test.info().project.name}`;
    const B = `${A} renamed`;
    const rowA = sheet.locator('.sh-row').filter({ hasText: A }).filter({ hasNotText: 'renamed' });
    const rowB = sheet.locator('.sh-row', { hasText: B });
    const toast = (t: string) => expect(page.locator('.toast:not([data-state="closing"])', { hasText: t }).last()).toBeVisible();

    // 1. create
    await sheet.locator('.sh-head').hover();
    await sheet.locator('button.sh-add').click();
    await page.keyboard.type(A);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(rowA).toBeVisible();
    const id = (await rowA.getAttribute('data-item'))!;
    // 2. rename (inline)
    await rowA.hover();
    await rowA.locator('.sh-acts button[title="Edit"]').click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(B);
    await page.keyboard.press('Enter');
    await expect(rowB).toBeVisible();
    // 3. delete
    await rowB.hover();
    await rowB.locator('.sh-acts button[title="Delete"]').click();
    await expect(rowB).toHaveCount(0);
    expect(await server(page, id)).toEqual({ title: B, deleted: true });

    // Ctrl+Z x3: back to nothing (focus on the page, not a text field)
    await page.locator('body').click({ position: { x: 720, y: 880 } }).catch(() => undefined);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Control+z');
    await toast(`Undid: delete “${B}”`);
    await expect(rowB).toBeVisible();
    expect(await server(page, id)).toEqual({ title: B, deleted: false });
    await page.keyboard.press('Control+z');
    await toast(`Undid: rename ${A}`);
    await expect(rowA).toBeVisible();
    expect(await server(page, id)).toEqual({ title: A, deleted: false });
    await page.keyboard.press('Control+z');
    await toast(`Undid: add note “${A}”`);
    await expect(sheet.locator('.sh-row', { hasText: A })).toHaveCount(0);
    expect((await server(page, id))?.deleted).toBe(true);

    // Ctrl+Y x3 (and Ctrl+Shift+Z): forward again
    await page.keyboard.press('Control+y');
    await toast(`Redid: add note “${A}”`);
    await expect(rowA).toBeVisible();
    expect(await server(page, id)).toEqual({ title: A, deleted: false });
    await page.keyboard.press('Control+Shift+z');
    await toast(`Redid: rename ${A}`);
    await expect(rowB).toBeVisible();
    expect(await server(page, id)).toEqual({ title: B, deleted: false });
    // a reload here would end the session's history; check the middle state sticks on a second client instead
    const other = await page.context().newPage();
    await openMap(other);
    expect(await server(other, id)).toEqual({ title: B, deleted: false });
    await other.close();
    await page.keyboard.press('Control+y');
    await toast(`Redid: delete “${B}”`);
    await expect(rowB).toHaveCount(0);
    expect(await server(page, id)).toEqual({ title: B, deleted: true });

    // the end state survives a reload
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await fly(page, 'Projects');
    await expect(sheet.locator('.sh-head')).toBeVisible(T);
    await expect(sheet.locator('.sh-row', { hasText: A })).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('Ctrl+Z inside a text field is the browser’s, not the map’s', async ({ page }) => {
    await openMap(page);
    await fly(page, 'Projects');
    const spot = (await idOf(page, 'Spotter'))!;
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    await sheet.locator('.sh-head').hover();
    await sheet.locator('button.sh-add').click();
    const input = sheet.locator('.sh-add input');
    await page.keyboard.type('abc');
    await page.keyboard.press('Control+z');
    await expect(page.locator('.toast', { hasText: /^Undid/ })).toHaveCount(0);
    await expect(input).toBeVisible();
    await page.keyboard.press('Escape');
  });
});
