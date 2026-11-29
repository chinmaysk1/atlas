// The P2 gate (PLAN §10), against the production build behind the real server, with two browser
// contexts at once: a desktop (1440x900) and a phone (390x844).
//   1. add a thought on the phone          2. find it with search on desktop
//   3. edit on desktop -> live on the phone, and the reverse (SSE)
//   4. an add made offline syncs after reconnecting
//   5. delete -> restore works, and undo works          6. no page errors
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

const port = process.env.ATLAS_E2E_PORT ?? '4173';
const baseURL = `http://localhost:${port}`;
const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };

/** Signs in (creating the account if this is a fresh stack) and waits for the map. */
async function openMap(browser: Browser, opts: typeof DESKTOP | typeof PHONE, errors: string[], label: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...opts, baseURL });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${label}: ${e}`));
  await page.goto('/');
  await expect(page.locator('form, .map')).toBeVisible({ timeout: 60_000 });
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
  await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 90_000 });
  return { ctx, page };
}

const bar = (p: Page) => p.getByLabel('Search or add a thought');
const T = { timeout: 30_000 };

/** Waits until the note sheet shows "Saved" (autosave finished). */
const saved = (p: Page) => expect(p.locator('.nsheet .ns-hint[data-saving="0"]')).toHaveText('Saved', T);
/** UI6: the note sheet (the place card is gone) and its title field. */
const noteTitle = (p: Page) => p.locator('.nsheet .ns-title');
const sheetRow = (p: Page, text: string) => p.locator('.msheet .sh-row', { hasText: text });
/** The note sheet's ⋯ menu > an item. */
async function noteMenu(p: Page, item: string) {
  await p.locator('.nsheet button[aria-label^="More for"]').click();
  await p.getByRole('menuitem', { name: item }).click();
}

test('gate: phone + desktop, add, search, edit live, offline sync, delete, restore, undo', async ({ browser }, info) => {
  test.setTimeout(900_000); // the map renders in software GL here
  test.skip(info.project.name !== 'gate', 'one run with its own two contexts');
  const errors: string[] = [];
  const run = Date.now().toString(36);
  const title = `Zorbax${run} blind test`;
  const shot = (p: Page, name: string) => p.screenshot({ path: join('test-results', `gate-${name}.png`) });

  const d = await openMap(browser, DESKTOP, errors, 'desktop');
  const m = await openMap(browser, PHONE, errors, 'phone');
  const desk = d.page;
  const phone = m.page;

  // ---- 1. add a thought on the phone
  await bar(phone).fill(title);
  await expect(phone.locator('.sdrop .sr.add')).toBeVisible(T);
  await phone.keyboard.press('Enter'); // nothing matches yet: the first row is "Add"
  const dialog = phone.getByRole('dialog', { name: 'Add a thought' });
  await expect(dialog.getByText('Best match')).toBeVisible(T);
  await shot(phone, 'add-card');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(noteTitle(phone)).toHaveValue(title, { timeout: 60_000 }); // it lands in its place, its note sheet opens
  await shot(phone, 'added');

  // ---- 2. find it with search on desktop (it got there through the server, not through this browser)
  await bar(desk).fill(`Zorbax${run}`);
  await expect(desk.locator('.sdrop .sr', { hasText: title })).toBeVisible(T);
  await expect(desk.locator('.sdrop .sr', { hasText: title }).locator('.tc')).not.toBeEmpty(); // breadcrumb
  await shot(desk, 'search');
  await desk.keyboard.press('Enter');
  await bar(desk).blur();
  await expect(noteTitle(desk)).toHaveValue(title, { timeout: 60_000 });

  // ---- 3. edit on desktop -> live on the phone
  await desk.locator('.nsheet .ns-read').click();
  await desk.locator('.nsheet textarea').fill('Edited on desktop: hello **phone**');
  await saved(desk);
  await desk.locator('.nsheet textarea').press('Escape');
  await expect(phone.locator('.nsheet .md')).toContainText('Edited on desktop: hello', T);
  await shot(desk, 'edited');
  await shot(phone, 'live');
  // ... and the reverse: edit the title on the phone -> live on desktop
  await noteTitle(phone).fill(`${title} (phone)`);
  await noteTitle(phone).press('Enter');
  await expect(noteTitle(desk)).toHaveValue(`${title} (phone)`, T);

  // history keeps the earlier versions
  await desk.locator('.nsheet .ns-btn', { hasText: 'Show' }).click();
  await expect(desk.locator('.ns-hist .ns-rev')).not.toHaveCount(0, T);
  await expect(desk.locator('.ns-hist .ns-rev').first()).toContainText('Current');
  await desk.locator('.nsheet .ns-btn', { hasText: 'Hide' }).click();

  // ---- 4. an add made offline syncs after reconnecting
  const offTitle = `Offline${run} thought`;
  await m.ctx.setOffline(true);
  await bar(phone).fill(offTitle);
  await expect(phone.locator('.sdrop .sr.add')).toBeVisible(T);
  await phone.keyboard.press('Enter');
  const off = phone.getByRole('dialog', { name: 'Add a thought' });
  await expect(off.getByText('Offline, so pick a home yourself.')).toBeVisible(T);
  await off.getByLabel('Choose another home').selectOption({ label: 'Projects › Tech district › Spotter' });
  await off.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(phone.getByTestId('sync-status')).toContainText('Offline', T);
  await expect(phone.getByTestId('sync-status')).toContainText('1 waiting');
  await shot(phone, 'offline');
  // it is not on the server yet
  await bar(desk).fill(`Offline${run}`);
  await expect(desk.locator('.sdrop .sr.add')).toBeVisible(T);
  await desk.waitForTimeout(800);
  await expect(desk.locator('.sdrop .sr', { hasText: offTitle })).toHaveCount(0);
  await m.ctx.setOffline(false);
  await expect(phone.getByTestId('sync-status')).toHaveCount(0, { timeout: 60_000 });
  await bar(desk).fill('');
  await bar(desk).fill(`Offline${run}`);
  await expect(desk.locator('.sdrop .sr', { hasText: offTitle })).toBeVisible(T);
  await shot(desk, 'synced');
  await desk.keyboard.press('Enter');
  await bar(desk).blur();
  await expect(noteTitle(desk)).toHaveValue(offTitle, { timeout: 60_000 });

  // ---- 5. delete -> restore, and undo
  await noteMenu(desk, 'Delete');
  await expect(desk.locator('.toast', { hasText: `Deleted “${offTitle}”` })).toBeVisible(T);
  await expect(desk.locator('.nsheet')).toHaveCount(0, T); // its note sheet closes with it
  await expect(sheetRow(desk, offTitle)).toHaveCount(0, T);
  await expect(sheetRow(phone, offTitle)).toHaveCount(0, T); // the phone saw it go
  await desk.locator('.toast').getByRole('button', { name: 'Undo' }).dispatchEvent('click'); // undo right after (no actionability wait: a slow software-GL page can outlast the toast)
  await expect(sheetRow(desk, offTitle)).toHaveCount(1, T);
  await expect(sheetRow(phone, offTitle)).toHaveCount(1, T); // and come back
  await sheetRow(desk, offTitle).click();
  await expect(noteTitle(desk)).toHaveValue(offTitle, T);
  await noteMenu(desk, 'Delete');
  await expect(sheetRow(desk, offTitle)).toHaveCount(0, T);
  await desk.getByRole('button', { name: 'Suggestions and activity' }).click();
  await desk.getByRole('button', { name: 'Activity', exact: true }).click();
  const delRow = desk.locator('.tray .sg', { hasText: new RegExp(`deleted .*“${offTitle}”`) }).first();
  await expect(delRow).toBeVisible(T);
  await shot(desk, 'activity');
  await delRow.getByRole('button', { name: 'Restore' }).click();
  await expect(sheetRow(desk, offTitle)).toHaveCount(1, T);
  // undo an add from the Activity list
  const undoTitle = `Undo${run} me`;
  const spotter = desk.locator('.msheet[aria-label="Spotter"]');
  await spotter.locator('button.sh-add').dispatchEvent('click');
  await spotter.getByLabel('Add to Spotter').fill(undoTitle);
  await spotter.getByLabel('Add to Spotter').press('Enter');
  await expect(sheetRow(desk, undoTitle)).toHaveCount(1, T);
  await expect(desk.getByTestId('sync-status')).toHaveCount(0, T);
  const addRow = desk.locator('.tray .sg', { hasText: `“${undoTitle}”` }).first();
  await expect(addRow.getByRole('button', { name: 'Undo' })).toBeVisible(T);
  await addRow.getByRole('button', { name: 'Undo' }).click();
  await expect(sheetRow(desk, undoTitle)).toHaveCount(0, T);
  await expect(sheetRow(phone, undoTitle)).toHaveCount(0, T);

  // ---- MCP tokens (Settings): create one, see it listed, revoke it
  await desk.getByRole('button', { name: 'Settings', exact: true }).click();
  await desk.getByRole('button', { name: 'New token' }).click();
  await desk.getByLabel('Token name').fill(`Gate ${run}`);
  await desk.getByRole('radio', { name: 'Propose' }).click();
  await desk.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(desk.getByTestId('token-secret')).toHaveText(/\S{16,}/, T);
  await expect(desk.getByText('You won’t see this again.')).toBeVisible();
  const row = desk.getByTestId('token-row').filter({ hasText: `Gate ${run}` });
  await expect(row).toBeVisible(T);
  await expect(row).toContainText('Propose');
  await expect(row).toContainText('never used');
  await shot(desk, 'tokens');
  await desk.getByRole('button', { name: 'Setup' }).click();
  await expect(desk.locator('.pp-snips pre').first()).toContainText('claude mcp add', T);
  await row.getByRole('button', { name: `Revoke Gate ${run}` }).click();
  await expect(row).toHaveCount(0, T);
  // it stays gone after a reload of the list
  await desk.getByRole('button', { name: 'Settings', exact: true }).click();
  await desk.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(desk.getByTestId('token-row').filter({ hasText: `Gate ${run}` })).toHaveCount(0);

  // ---- 6. no page errors
  expect(errors).toEqual([]);
  await d.ctx.close();
  await m.ctx.close();
});
