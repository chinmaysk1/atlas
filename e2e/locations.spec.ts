// LOCATIONS (docs/LOCATIONS-NOTES.md), production build behind the real server:
//   - a place: ⋯ > Add location: add a folder and a link, edit, a bad (network) path is refused, Copy,
//     remove + Undo; the district sheet shows the rows; link targets are atlas-open:<encoded path> / the URL
//   - a note: the note sheet's Location section: add a file (kind guessed), a link, edit, remove
//   - a suggestion's folder shows in the tray, can be edited, and approving sets it
//   - phone (an iPhone browser): path + Copy, no open link
// ATLAS_LOC_SHOTS=1 saves screenshots into docs/private/locations/. Leaves the data as it found it.
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };
const SHOTS = process.env.ATLAS_LOC_SHOTS ? join(import.meta.dirname, '..', 'docs', 'private', 'locations') : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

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
    placed: Map<string, { e: { id: string; name: string; kind: string } }>;
    focusItem(id: string, item: string | null, ms?: number): void;
    rig: { flying: boolean };
  };
};
const idOf = (page: Page, name: string) => page.evaluate((n) => [...(window as unknown as Win).__atlas.placed.values()].find((p) => p.e.name === n)?.e.id ?? null, name);
const still = async (page: Page) => {
  await page.waitForFunction(() => !(window as unknown as Win).__atlas.rig.flying, null, T);
  await page.waitForTimeout(800);
};
function api<R>(page: Page, method: string, path: string, body?: unknown): Promise<R> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const me = (await (await fetch('/api/me')).json()) as { csrfToken?: string };
      const r = await fetch(`/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken ?? '' }, body: body ? JSON.stringify(body) : undefined });
      return (await r.json()) as R;
    },
    { method, path, body },
  );
}
type Loc = { id: string; kind: string; value: string; label: string | null };
const locsOf = async (page: Page, id: string) => (await api<{ node: { locations: Loc[] } }>(page, 'GET', `/nodes/${id}?depth=0`)).node.locations;
const enc = (p: string) => `atlas-open:${encodeURIComponent(p)}`;

test.describe('locations', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'firefox'].includes(info.project.name), 'desktop flows'));
  test.setTimeout(600_000);

  test('a place and a note: add a folder, a file and links, edit, refuse a network path, copy, remove + undo', async ({ page, context }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    if (info.project.name === 'desktop') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openMap(page);
    const spot = (await idOf(page, 'Spotter'))!;
    await api(page, 'PATCH', `/nodes/${spot}`, { locations: [] });
    const tag = `${info.project.name} ${Date.now().toString(36)}`;
    const folder = `C:\\Users\\tester\\Music\\Projects\\track ${tag}`;
    await page.evaluate((i) => (window as unknown as Win).__atlas.focusItem(i, null, 600), spot);
    await still(page);

    // ---- the place: sheet ⋯ > Add location opens the locations card with the form
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    await sheet.getByRole('button', { name: 'More for Spotter' }).click();
    await page.getByRole('menuitem', { name: 'Add location' }).click();
    const pop = page.locator('.loc-pop');
    await expect(pop).toBeVisible();
    await expect(pop.getByRole('tab', { name: 'Folder' })).toHaveAttribute('aria-selected', 'true');
    await pop.getByLabel('Folder path').fill(folder);
    await pop.getByLabel('Name (optional)').fill('Track');
    await pop.getByRole('button', { name: 'Save' }).click();
    const row = pop.locator('.loc-row', { hasText: 'Track' });
    await expect(row).toBeVisible();
    await expect(row.locator('a.tt')).toHaveAttribute('href', enc(folder));
    await expect(row.locator('a.tt')).toHaveAttribute('title', new RegExp(folder.replace(/\\/g, '\\\\')));
    // the district sheet lists it too
    await expect(sheet.locator('.loc-row a.tt')).toHaveAttribute('href', enc(folder));

    // a link
    await pop.getByRole('button', { name: 'Add', exact: true }).click();
    await pop.getByRole('tab', { name: 'Link' }).click();
    await pop.getByLabel('Link').fill('https://github.com/example/spotter');
    await pop.getByRole('button', { name: 'Save' }).click();
    const link = pop.locator('.loc-row[data-kind="url"] a.tt');
    await expect(link).toHaveAttribute('href', 'https://github.com/example/spotter');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveText('github.com › spotter');

    // a network path is refused with a plain message
    await pop.getByRole('button', { name: 'Add', exact: true }).click();
    await pop.getByLabel('Folder path').fill('\\\\nas\\music');
    await pop.getByRole('button', { name: 'Save' }).click();
    await expect(pop.getByRole('alert')).toContainText('Network paths');
    await shot(page, 'desktop-place-card-error');
    await pop.getByRole('button', { name: 'Cancel' }).click();

    // edit the folder's name
    await pop.getByRole('button', { name: 'Edit location Track' }).click();
    await pop.getByLabel('Name (optional)').fill('Stems');
    await pop.getByRole('button', { name: 'Save' }).click();
    await expect(pop.locator('.loc-row', { hasText: 'Stems' })).toBeVisible();
    await expect.poll(async () => (await locsOf(page, spot)).map((l) => [l.kind, l.label ?? l.value]), T).toEqual([
      ['folder', 'Stems'],
      ['url', 'https://github.com/example/spotter'],
    ]);
    await shot(page, 'desktop-place-card');

    // Copy (always visible)
    await pop.getByRole('button', { name: 'Copy path of Stems' }).click();
    await expect(page.locator('.toast', { hasText: 'Copied the path' })).toBeVisible();
    if (info.project.name === 'desktop') expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(folder);

    // remove the link, Undo brings it back, remove again
    await pop.getByRole('button', { name: 'Remove location github.com › spotter' }).click();
    await expect(pop.locator('.loc-row[data-kind="url"]')).toHaveCount(0);
    await page.locator('.toast', { hasText: 'Removed a location' }).getByRole('button', { name: 'Undo' }).click();
    await expect(pop.locator('.loc-row[data-kind="url"]')).toHaveCount(1);
    await expect.poll(async () => (await locsOf(page, spot)).length, T).toBe(2);
    await pop.getByRole('button', { name: 'Remove location github.com › spotter' }).click();
    await expect.poll(async () => (await locsOf(page, spot)).length, T).toBe(1);
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
    await expect(sheet.locator('.loc-row')).toHaveCount(1);
    // the sheet row's pencil opens the full card
    await sheet.getByRole('button', { name: 'Edit locations (Stems)' }).click();
    await expect(pop.getByRole('button', { name: 'Remove location Stems' })).toBeVisible();
    await pop.getByRole('button', { name: 'Close' }).click();
    await expect(pop).toHaveCount(0);
    // the ⋯ menu now says how many there are
    await sheet.getByRole('button', { name: 'More for Spotter' }).click();
    await expect(page.getByRole('menuitem', { name: 'Locations (1)' })).toBeVisible();
    await page.keyboard.press('Escape');
    await shot(page, 'desktop-district-sheet');

    // ---- a note: the Location section in the note sheet
    const title = `Mixdown ${tag}`;
    const made = await api<{ node: { id: string } }>(page, 'POST', '/nodes', { kind: 'note', title, parentId: spot });
    const note = made.node.id;
    await expect(sheet.locator('.sh-row', { hasText: title })).toBeVisible(T);
    await sheet.locator('.sh-row', { hasText: title }).click();
    const ns = page.locator('.nsheet[style*="visible"]');
    const sec = ns.locator(`.loc-sec[data-locations="${note}"]`);
    await expect(sec).toContainText('No location yet');
    await sec.getByRole('button', { name: 'Add', exact: true }).click();
    // a pasted file path picks "File" by itself; forward slashes become backslashes
    await sec.getByLabel('Folder path').fill('C:/Users/tester/Music/mix.wav');
    await expect(sec.getByRole('tab', { name: 'File' })).toHaveAttribute('aria-selected', 'true');
    await sec.getByRole('button', { name: 'Save' }).click();
    const file = sec.locator('.loc-row[data-kind="file"] a.tt');
    await expect(file).toHaveText('mix.wav');
    await expect(file).toHaveAttribute('href', enc('C:\\Users\\tester\\Music\\mix.wav'));
    await sec.getByRole('button', { name: 'Add', exact: true }).click();
    await sec.getByLabel('Folder path').fill('https://docs.example.com/mix-notes');
    await expect(sec.getByRole('tab', { name: 'Link' })).toHaveAttribute('aria-selected', 'true');
    await sec.getByRole('button', { name: 'Save' }).click();
    await expect(sec.locator('.loc-row[data-kind="url"] a.tt')).toHaveAttribute('href', 'https://docs.example.com/mix-notes');
    await sec.getByRole('button', { name: 'Edit location mix.wav' }).click();
    await sec.getByLabel('File path').fill('C:\\Users\\tester\\Music\\mix v2.wav');
    await sec.getByRole('button', { name: 'Save' }).click();
    await expect(sec.locator('.loc-row[data-kind="file"] a.tt')).toHaveAttribute('href', enc('C:\\Users\\tester\\Music\\mix v2.wav'));
    await expect.poll(async () => (await locsOf(page, note)).map((l) => l.value), T).toEqual(['C:\\Users\\tester\\Music\\mix v2.wav', 'https://docs.example.com/mix-notes']);
    await shot(page, 'desktop-note-sheet');
    await sec.getByRole('button', { name: 'Remove location docs.example.com › mix-notes' }).click();
    await expect.poll(async () => (await locsOf(page, note)).length, T).toBe(1);
    // the note ⋯ menu has "Add location" too
    await ns.getByRole('button', { name: `More for “${title}”` }).click();
    await page.getByRole('menuitem', { name: 'Add location' }).click();
    await expect(sec.locator('.loc-form')).toBeVisible();
    await sec.getByRole('button', { name: 'Cancel' }).click();

    // clean up
    await page.keyboard.press('Escape');
    await api(page, 'DELETE', `/nodes/${note}`);
    await api(page, 'PATCH', `/nodes/${spot}`, { locations: [] });
    expect(errors).toEqual([]);
  });

  test('a suggestion’s folder shows in the tray, can be edited, and approving sets it', async ({ page }, info) => {
    await openMap(page);
    const spot = (await idOf(page, 'Spotter'))!;
    const title = `Bounce stems ${info.project.name} ${Date.now().toString(36)}`;
    const res = await page.evaluate(
      async ({ title, spot }) => {
        const me = await (await fetch('/api/me')).json();
        const tok = await (await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ name: `e2e loc ${Date.now()}`, scope: 'propose' }) })).json();
        const r = await fetch('/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.secret}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose', arguments: { op: { op: 'create_node', node: { kind: 'task', title, parentId: spot, locations: [{ kind: 'folder', value: 'C:\\Users\\tester\\Music\\stem' }] } }, reason: 'From the chat' } } }),
        });
        return r.text();
      },
      { title, spot },
    );
    expect(res).toContain('proposed');
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await page.locator('.tray > .sq').click();
    const row = page.locator('.tray .sg', { hasText: title });
    await expect(row.locator('.sg-locs .loc-row')).toContainText('C:\\Users\\tester\\Music\\stem');
    await row.getByRole('button', { name: 'Edit location stem' }).click();
    await row.getByLabel('Folder path').fill('C:\\Users\\tester\\Music\\stems');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(row.locator('.sg-locs .loc-row .tc')).toHaveText('C:\\Users\\tester\\Music\\stems');
    await shot(page, 'desktop-tray-suggestion');
    await row.getByRole('button', { name: 'Approve' }).click();
    await expect(page.locator('.sh-row.ui4-pulse', { hasText: title })).toBeVisible(T);
    const list = await api<{ nodes: { id: string; title: string }[] }>(page, 'GET', `/nodes?parentId=${spot}&limit=200`);
    const made = list.nodes.find((n) => n.title === title)!;
    expect((await locsOf(page, made.id)).map((l) => l.value)).toEqual(['C:\\Users\\tester\\Music\\stems']);
    await api(page, 'DELETE', `/nodes/${made.id}`);
  });
});

test.describe('locations on a phone', () => {
  test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'phone only'));
  test.setTimeout(600_000);

  test('path + Copy, no open link', async ({ page }) => {
    await openMap(page);
    const spot = (await idOf(page, 'Spotter'))!;
    const folder = 'C:\\Users\\tester\\Music\\Projects\\track1';
    await api(page, 'PATCH', `/nodes/${spot}`, { locations: [{ kind: 'folder', value: folder, label: 'Track 1' }, { kind: 'url', value: 'https://github.com/example/spotter' }] });
    const title = `Phone mix ${Date.now().toString(36)}`;
    const note = (await api<{ node: { id: string } }>(page, 'POST', '/nodes', { kind: 'note', title, parentId: spot, locations: [{ value: 'C:\\Users\\tester\\Music\\mix.wav' }] })).node.id;
    await page.evaluate((i) => (window as unknown as Win).__atlas.focusItem(i, null, 600), spot);
    await still(page);
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    await expect(sheet.locator('.loc-row')).toHaveCount(2, T);
    // the folder: no link, the path is shown, Copy is there
    await expect(sheet.locator('.loc-row[data-kind="folder"] a')).toHaveCount(0);
    await expect(sheet.locator('.loc-row[data-kind="folder"] .tc')).toHaveText(folder);
    await expect(sheet.getByRole('button', { name: 'Copy path of Track 1' })).toBeVisible();
    // links still open
    await expect(sheet.locator('.loc-row[data-kind="url"] a')).toHaveAttribute('href', 'https://github.com/example/spotter');
    await shot(page, 'phone-district-sheet');
    await sheet.locator('.sh-row', { hasText: title }).click();
    const ns = page.locator('.nsheet[style*="visible"]');
    await expect(ns.locator('.loc-row[data-kind="file"] .tc')).toHaveText('C:\\Users\\tester\\Music\\mix.wav', T);
    await ns.locator('.loc-sec').scrollIntoViewIfNeeded();
    await shot(page, 'phone-note-sheet');
    await sheet.getByRole('button', { name: 'More for Spotter' }).click({ force: true }).catch(() => undefined);
    await page.keyboard.press('Escape');
    await api(page, 'DELETE', `/nodes/${note}`);
    await api(page, 'PATCH', `/nodes/${spot}`, { locations: [] });
  });
});
