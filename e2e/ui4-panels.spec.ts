// UI round 4, panels (docs/UI4-BRIEF.md items 8-11), desktop, production build behind the real server:
//   a visible ✕ cancels every mode; edit/delete a note with Undo; rename a place and an area (from its
//   label) and delete an area with what's in it, then Undo; Theme and Island style save; Approve flies
//   to the place and the new row pulses. Leaves the data as it found it (later specs use the names).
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

type Win = {
  __atlas: {
    placed: Map<string, { e: { id: string; name: string } }>;
    flyTo(id: string, ms?: number): void;
    rig: { flying: boolean; target: { x: number; z: number } };
    anchorOf(id: string): { x: number; y: number } | null;
  };
};
const idOf = (page: Page, name: string) => page.evaluate((n) => [...(window as unknown as Win).__atlas.placed.values()].find((p) => p.e.name === n)?.e.id ?? null, name);
async function fly(page: Page, to: string) {
  const id = to === 'region' ? 'region' : await idOf(page, to);
  await page.evaluate((i) => (window as unknown as Win).__atlas.flyTo(i!, 600), id);
  await page.waitForFunction(() => !(window as unknown as Win).__atlas.rig.flying, null, T);
  await page.waitForTimeout(800);
}
const undo = (page: Page) => page.locator('.toast:not([data-state="closing"]) .link', { hasText: 'Undo' }).last().click();
/** Right-click a label until its menu shows (labels are rebuilt when names change, so a click can land mid-rebuild). */
const rightClickLabel = async (page: Page, id: string) => {
  await expect(async () => {
    const b = (await page.locator(`.lbl[data-id="${id}"]`).boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
    await expect(page.locator('.ui4-menu[data-state="open"]')).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 20_000 });
};

test.describe('ui4 panels', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'firefox'].includes(info.project.name), 'desktop flows (phone layout is covered by the shots)'));
  test.setTimeout(600_000);

  test('a visible ✕ cancels every mode and overlay', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await fly(page, 'Projects');
    const spot = (await idOf(page, 'Spotter'))!;
    // quick add at a click
    const a = (await page.evaluate((i) => (window as unknown as Win).__atlas.anchorOf(i), spot))!;
    await page.mouse.click(a.x, a.y + 14);
    await expect(page.locator('.qadd')).toBeVisible();
    await page.locator('.qadd .ui4-x').click();
    await expect(page.locator('.qadd')).toHaveCount(0);
    // move mode
    await page.locator(`.msheet[data-place="${spot}"] .sh-head`).hover();
    await page.locator(`.msheet[data-place="${spot}"] .sh-ib[aria-label^="Move"]`).click();
    await expect(page.locator('.move-hint')).toBeVisible();
    await page.locator('.move-hint .ui4-x').click();
    await expect(page.locator('.move-hint')).toHaveCount(0);
    // search, then the add card
    await page.locator('.search input:not([data-hx])').click();
    await page.keyboard.type('a brand new thought');
    await expect(page.locator('.sdrop')).toBeVisible();
    await page.locator('.sdrop .sr.add').click();
    await expect(page.locator('.addcard')).toBeVisible();
    await page.locator('.addcard .ui4-x').click();
    await expect(page.locator('.addcard')).toHaveCount(0);
    await page.locator('.search .ui4-x').click();
    await expect(page.locator('.search input:not([data-hx])')).toHaveValue('');
    await expect(page.locator('.sdrop')).toHaveCount(0);
    // tray and settings
    await page.locator('.tray > .sq').click();
    await expect(page.locator('.tray.open')).toBeAttached();
    await page.locator('.tray .ui4-x').click();
    await expect(page.locator('.tray.open')).toHaveCount(0);
    await page.locator('.settings > .sq').click();
    await expect(page.locator('.settings.open')).toBeAttached();
    await page.locator('.settings .ui4-x').click();
    await expect(page.locator('.settings.open')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('edit and delete with the cursor, with Undo', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await fly(page, 'Projects');
    const spot = (await idOf(page, 'Spotter'))!;
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    const row = sheet.locator('.sh-row', { hasText: 'Release checklist' });
    // edit a note's title in place
    await row.hover();
    await row.locator('.sh-acts button[aria-label^="Edit"]').click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Release checklist v2');
    await page.keyboard.press('Enter');
    await expect(sheet.locator('.sh-row', { hasText: 'Release checklist v2' })).toBeVisible();
    // delete it, then Undo
    const row2 = sheet.locator('.sh-row', { hasText: 'Release checklist v2' });
    await row2.hover();
    await row2.locator('.sh-acts button[aria-label^="Delete"]').click();
    await expect(sheet.locator('.sh-row', { hasText: 'Release checklist v2' })).toHaveCount(0);
    await undo(page);
    await expect(sheet.locator('.sh-row', { hasText: 'Release checklist v2' })).toBeVisible();
    // and put the title back
    await sheet.locator('.sh-row', { hasText: 'Release checklist v2' }).hover();
    await sheet.locator('.sh-row', { hasText: 'Release checklist v2' }).locator('.sh-acts button[aria-label^="Edit"]').click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Release checklist');
    await page.keyboard.press('Enter');

    // rename a place from its sheet's More menu; Undo puts the name back
    await sheet.locator('.sh-head').hover();
    await sheet.locator('.sh-ib[aria-label^="More"]').click();
    await page.locator('.ui4-menu button', { hasText: 'Rename' }).click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Spotter AI');
    await page.keyboard.press('Enter');
    await expect(sheet.locator('.sh-t')).toHaveText('Spotter AI');
    await undo(page);
    await expect(sheet.locator('.sh-t')).toHaveText('Spotter');

    // rename an area from its label (right-click)
    await fly(page, 'region');
    const proj = (await idOf(page, 'Projects'))!;
    await rightClickLabel(page, proj);
    await page.locator('.ui4-menu button', { hasText: 'Rename' }).click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Builds');
    await page.keyboard.press('Enter');
    await expect(page.locator(`.lbl[data-id="${proj}"]`)).toContainText('Builds');
    await undo(page);
    await expect(page.locator(`.lbl[data-id="${proj}"]`)).toContainText('Projects');

    // delete an area that holds places: asks once, says what goes, then Undo brings it all back
    await rightClickLabel(page, proj);
    await page.locator('.ui4-menu button', { hasText: 'Delete' }).click();
    await expect(page.locator('.ui4-confirm')).toContainText(/places and \d+ notes and tasks/);
    await page.locator('.ui4-confirm .btn.danger').click();
    await expect(page.locator(`.lbl[data-id="${proj}"]`)).toHaveCount(0);
    await expect.poll(() => idOf(page, 'Spotter')).toBeNull();
    await undo(page);
    await expect(page.locator(`.lbl[data-id="${proj}"]`)).toBeAttached(T);
    await expect.poll(() => idOf(page, 'Spotter'), T).not.toBeNull();
    // the server agrees after a reload
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await expect.poll(() => idOf(page, 'Projects'), T).not.toBeNull();
    expect(errors).toEqual([]);
  });

  test('theme and island style are separate settings and are saved', async ({ page }) => {
    await openMap(page);
    await page.locator('.settings > .sq').click();
    await page.locator('.ui4-look [role=radio]', { hasText: 'Dark' }).click();
    await expect(page.locator('.map')).toHaveClass(/\bdark\b/);
    await page.locator('.ui4-sw[title="Day"]').click();
    await expect(page.locator('.map')).toHaveAttribute('data-palette', 'day');
    await expect(page.locator('.map')).toHaveClass(/\bdark\b/); // the UI stays dark on a day island
    await page.locator('.ui4-sw[title="Your own colors"]').click();
    await expect(page.locator('.ui4-custom .ui4-crow')).toHaveCount(6);
    await page.waitForTimeout(800); // the settings PUT is debounced
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await expect(page.locator('.map')).toHaveClass(/\bdark\b/);
    await page.locator('.settings > .sq').click();
    await expect(page.locator('.ui4-sw[title="Your own colors"]')).toHaveAttribute('aria-checked', 'true');
    // back to how it was
    await page.locator('.ui4-look [role=radio]', { hasText: 'Light' }).click();
    await page.locator('.ui4-sw[title="Day"]').click();
    await expect(page.locator('.map')).not.toHaveClass(/\bdark\b/);
    await page.waitForTimeout(800);
  });

  test('approve flies to the place and the new row pulses', async ({ page }) => {
    await openMap(page);
    // the projects share one stack: if an earlier project approved the seeded suggestion, an agent
    // (a propose-scope MCP token) suggests it again
    await page.evaluate(async () => {
      const list = await (await fetch('/api/suggestions?state=pending')).json();
      if (JSON.stringify(list).includes('Submit lab 5')) return;
      const me = await (await fetch('/api/me')).json();
      const tok = await (await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ name: `e2e ${Date.now()}`, scope: 'propose' }) })).json();
      const world = await (await fetch('/api/world')).json();
      const csc = world.places.find((p: { name: string }) => p.name === 'CSC 365').id;
      await fetch('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.secret}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose', arguments: { op: { op: 'create_node', node: { kind: 'task', title: 'Submit lab 5', parentId: csc } }, reason: 'Posted on Canvas this morning.' } } }),
      });
    });
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    const t0 = await page.evaluate(() => { const t = (window as unknown as Win).__atlas.rig.target; return { x: t.x, z: t.z }; });
    await page.locator('.tray > .sq').click();
    const row = page.locator('.tray .sg', { hasText: 'Submit lab 5' });
    await expect(row).toBeVisible();
    await row.locator('button', { hasText: 'Approve' }).click();
    await expect(page.locator('.sh-row.ui4-pulse', { hasText: 'Submit lab 5' })).toBeVisible(T);
    const t1 = await page.evaluate(() => { const t = (window as unknown as Win).__atlas.rig.target; return { x: t.x, z: t.z }; });
    expect(Math.hypot(t1.x - t0.x, t1.z - t0.z)).toBeGreaterThan(200);
  });

  test('LEVELS: a suggestion with a home path names the new place; approving makes it; Settings says chat memories', async ({ page }) => {
    await openMap(page);
    // a class place nobody has yet (unique per run: the projects share one stack)
    const place = `CSC ${4000 + (Date.now() % 1000)} Operating Systems`;
    const title = `Quiz ${Date.now()}`;
    const res = await page.evaluate(async ({ place, title }) => {
      const me = await (await fetch('/api/me')).json();
      const tok = await (await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ name: `e2e levels ${Date.now()}`, scope: 'propose' }) })).json();
      const r = await fetch('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.secret}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose', arguments: { op: { op: 'create_node', node: { kind: 'task', title, home: { kind: 'area', title: 'Academics', district: 'Cal Poly', place } } }, reason: 'New on Canvas' } } }),
      });
      return r.text();
    }, { place, title });
    expect(res).toContain('proposed');
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await page.locator('.tray > .sq').click();
    const row = page.locator('.tray .sg', { hasText: title });
    await expect(row).toContainText(`Add a task “${title}” to “${place}” (new place in Academics → Cal Poly)`);
    await row.locator('button', { hasText: 'Approve' }).click();
    await expect(page.locator('.sh-row.ui4-pulse', { hasText: title })).toBeVisible(T);
    await expect.poll(() => idOf(page, place), T).not.toBeNull();
    await page.locator('.tray .ui4-x').click();
    // Settings > Import uses the user's words
    await page.locator('.settings > .sq').click();
    await expect(page.locator('section[aria-label="Import"]')).toContainText(/\d+ chat memor(y|ies) received · \d+ waiting · \d+ suggested/);
    await page.locator('.settings > .sq').click();
    // leave the stack as it was: the new place (and its task) go to the trash
    const id = await idOf(page, place);
    await page.evaluate(async (id) => {
      const me = await (await fetch('/api/me')).json();
      await fetch(`/api/nodes/${id}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
    }, id);
  });
});
