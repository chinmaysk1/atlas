// UI round 6 (docs/UI6-BRIEF.md section A), desktop + firefox, production build behind the real server:
//   - open a note sheet from a district sheet; attach an image + a PDF; both show inline
//   - find the PDF by a word on its page 2; the hit opens the note sheet at that file and page
//   - remove the attachment + Undo
//   - move a whole landmark (an area, by its label) + Undo: its places move with it, then back
//   - every ⋯ menu is reachable without right-click, and has every right-click item; Undo/Redo and
//     Shortcuts are visible
// Leaves the data as it found it (its probe note ends deleted, the area back in place).
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };
const FIX = join(import.meta.dirname, 'fixtures');

if (process.env.ATLAS_UI6_VIDEO) test.use({ video: { mode: 'on', size: { width: 1440, height: 900 } } });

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
    flyTo(id: string, ms?: number): void;
    focusItem(id: string, item: string | null, ms?: number): void;
    rig: { flying: boolean };
  };
};
const idOf = (page: Page, name: string) => page.evaluate((n) => [...(window as unknown as Win).__atlas.placed.values()].find((p) => p.e.name === n)?.e.id ?? null, name);
const still = async (page: Page) => {
  await page.waitForFunction(() => !(window as unknown as Win).__atlas.rig.flying, null, T);
  await page.waitForTimeout(800);
};
/** A JSON call to the API with the page's session (writes carry the CSRF token). */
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
interface WorldPlace {
  id: string;
  parentId: string | null;
  x: number;
  z: number;
}

test.describe('ui6', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'firefox'].includes(info.project.name), 'desktop flows'));
  test.setTimeout(600_000);

  test('note sheet: attach an image + a PDF, see them inline, find the PDF by a word on page 2, remove + undo', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    const spot = (await idOf(page, 'Spotter'))!;
    const title = `Attach probe ${info.project.name} ${Date.now().toString(36)}`;
    const made = await api<{ node: { id: string } }>(page, 'POST', '/nodes', { kind: 'note', title, parentId: spot, bodyMd: 'Files for the race weekend.' });
    const note = made.node.id;
    await page.evaluate((i) => (window as unknown as Win).__atlas.focusItem(i, null, 600), spot);
    await still(page);

    // open it from its district sheet: the note sheet sits flush beside the sheet, its row highlighted
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    await sheet.locator('.sh-row', { hasText: title }).click();
    const ns = page.locator('.nsheet[style*="visible"]');
    await expect(ns.locator('.ns-title')).toHaveValue(title, T);
    await expect(sheet.locator('.sh-row.cur')).toContainText(title);
    const flush = await page.evaluate((id) => {
      const a = document.querySelector(`.msheet[data-place="${id}"]`)!.getBoundingClientRect();
      const b = document.querySelector('.nsheet')!.getBoundingClientRect();
      return Math.min(Math.abs(a.right - b.left), Math.abs(b.right - a.left));
    }, spot);
    expect(flush).toBeLessThan(1.5);

    // attach an image + a PDF (the file picker behind "+ Attach")
    await ns.locator('input[type=file]').setInputFiles([join(FIX, 'ui6-photo.png'), join(FIX, 'ui6-two-pages.pdf')]);
    const img = ns.locator('.ns-att[data-kind="image"] img');
    await expect(img).toBeVisible(T);
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), T).toBe(320);
    const pdf = ns.locator('.ns-att[data-kind="pdf"]');
    await expect(pdf).toBeVisible(T);
    await expect(sheet.locator('.sh-row', { hasText: title }).locator('.sh-clip')).toContainText('2');
    // the PDF opens inline (the browser's own viewer, served by the real server under its CSP)
    const pdfResp = page.waitForResponse((r) => /\/api\/attachments\/[^/]+\/file/.test(r.url()) && r.request().resourceType() !== 'image', T);
    await pdf.locator('.tt').click();
    await expect(pdf.locator('iframe.ns-view.pdf')).toBeAttached();
    const r = await pdfResp;
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toContain('application/pdf');
    await expect(pdf.locator('.tc')).toContainText('2 pages', T); // text extracted on the server

    // search a word that is only on page 2 of the PDF
    await page.keyboard.press('Escape');
    await expect(page.locator('.nsheet')).toHaveCount(0);
    await page.getByLabel('Search or add a thought').fill('zeppelin');
    const hit = page.locator('.sdrop .sr.att', { hasText: 'ui6-two-pages.pdf' }).filter({ hasText: title });
    await expect(hit).toBeVisible(T);
    await expect(hit).toContainText('page 2');
    await hit.click();
    await still(page);
    await expect(ns.locator('.ns-title')).toHaveValue(title, T);
    await expect(ns.locator('.ns-att[data-kind="pdf"] iframe')).toHaveAttribute('src', /#page=2$/, T);

    // remove the PDF, then Undo
    await ns.locator('.ns-att[data-kind="pdf"] button[aria-label^="Remove"]').click();
    await expect(ns.locator('.ns-att[data-kind="pdf"]')).toHaveCount(0, T);
    const live = () => api<{ attachments: { filename: string }[] }>(page, 'GET', `/nodes/${note}/attachments`).then((x) => x.attachments.map((a) => a.filename).sort());
    await expect.poll(live, T).toEqual(['ui6-photo.png']);
    await page.locator('.toast', { hasText: 'Removed “ui6-two-pages.pdf”' }).getByRole('button', { name: 'Undo' }).click();
    await expect(ns.locator('.ns-att[data-kind="pdf"]')).toHaveCount(1, T);
    await expect.poll(live, T).toEqual(['ui6-photo.png', 'ui6-two-pages.pdf']);

    await page.keyboard.press('Escape');
    await api(page, 'DELETE', `/nodes/${note}`);
    expect(errors).toEqual([]);
  });

  test('move a whole landmark (an area by its label) with its places, then Ctrl+Z', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openMap(page);
    await page.evaluate(() => (window as unknown as Win).__atlas.flyTo('region', 500));
    await still(page);
    const area = (await idOf(page, 'Projects'))!;
    const world = () => api<{ places: WorldPlace[] }>(page, 'GET', '/world').then((w) => w.places);
    const before = await world();
    const a0 = before.find((p) => p.id === area)!;
    const kids = before.filter((p) => p.parentId === area || before.find((q) => q.id === p.parentId)?.parentId === area);
    expect(kids.length).toBeGreaterThan(0);

    const label = page.locator(`.lbl[data-id="${area}"]`);
    await expect(label).toBeVisible(T);
    const b = (await label.boundingBox())!;
    const x = b.x + b.width / 3, y = b.y + b.height / 2;
    // a drop spot the engine accepts and far enough away: the island's shape differs from run to run
    // (earlier specs grow land at random ids), so a fixed screen offset can land in the sea
    const [dx, dy] = await page.evaluate(
      ({ x, y, ax, az }) => {
        type T = { relAt(x: number, z: number): number; land: { height(x: number, z: number): number } };
        const w = (window as unknown as { __atlas: { groundAt(x: number, y: number): { x: number; z: number } | null; terrain: T } }).__atlas;
        const g0 = w.groundAt(x, y)!;
        const grab = { x: ax - g0.x, z: az - g0.z };
        for (const [ox, oy] of [[-260, 140], [-320, 60], [-200, 200], [-380, 160], [260, 140], [320, 60], [200, 200], [-260, -60], [260, -60], [0, 220], [-420, 0], [420, 0]]) {
          const p = w.groundAt(x + ox!, y + oy!);
          if (!p) continue;
          const d = { x: p.x + grab.x, z: p.z + grab.z };
          const land = Math.max(w.terrain.relAt(d.x, d.z), w.terrain.land.height(d.x, d.z));
          if (land > 0.7 && Math.hypot(d.x - ax, d.z - az) > 650) return [ox!, oy!];
        }
        return [-260, 140];
      },
      { x, y, ax: a0.x, az: a0.z },
    );
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 16; i++) await page.mouse.move(x + (dx * i) / 16, y + (dy * i) / 16);
    await expect(page.locator('.drag-hint')).toContainText('with everything in it');
    await page.mouse.up();
    await expect(page.locator('.toast', { hasText: 'Moved “Projects” with everything in it' })).toBeVisible(T);
    let moved: WorldPlace[] = [];
    await expect
      .poll(async () => {
        moved = await world();
        const a1 = moved.find((p) => p.id === area)!;
        return Math.hypot(a1.x - a0.x, a1.z - a0.z);
      }, T)
      .toBeGreaterThan(500);
    const a1 = moved.find((p) => p.id === area)!;
    for (const k of kids) {
      const k1 = moved.find((p) => p.id === k.id)!;
      expect(Math.abs(k1.x - k.x - (a1.x - a0.x))).toBeLessThan(1);
      expect(Math.abs(k1.z - k.z - (a1.z - a0.z))).toBeLessThan(1);
    }

    await page.keyboard.press('Control+z');
    await expect
      .poll(async () => {
        const w = await world();
        const a2 = w.find((p) => p.id === area)!;
        return Math.hypot(a2.x - a0.x, a2.z - a0.z);
      }, T)
      .toBeLessThan(2);
    const back = await world();
    for (const k of kids) {
      const k2 = back.find((p) => p.id === k.id)!;
      expect(Math.hypot(k2.x - k.x, k2.z - k.z)).toBeLessThan(2);
    }
    expect(errors).toEqual([]);
  });

  test('every ⋯ menu is reachable without right-click and holds every right-click item', async ({ page }) => {
    await openMap(page);
    const spot = (await idOf(page, 'Spotter'))!;
    await page.evaluate((i) => (window as unknown as Win).__atlas.focusItem(i, null, 500), spot);
    await still(page);
    const items = async () => {
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      const names = (await menu.getByRole('menuitem').allTextContents()).map((t) => t.trim());
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      return names;
    };
    const PLACE = ['Add note or task', 'Rename', 'Move', 'Connect to…', 'Delete'];

    // a label's ⋯ (shown on hover)
    const lbl = page.locator('.lbl.district:not(.hide)').first();
    await lbl.hover();
    await expect(lbl.locator('.lbl-more')).toBeVisible();
    await lbl.locator('.lbl-more').click();
    const fromLabel = await items();
    expect(fromLabel).toEqual(PLACE);
    // the same label's right-click menu has nothing the ⋯ menu lacks
    await lbl.click({ button: 'right' });
    for (const n of await items()) expect(fromLabel).toContain(n);

    // a district sheet's ⋯
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    await sheet.locator('.sh-head').hover();
    await sheet.getByRole('button', { name: 'More for Spotter' }).click();
    const fromSheet = await items();
    expect(fromSheet).toEqual(PLACE);
    await sheet.locator('.sh-head').click({ button: 'right' });
    for (const n of await items()) expect(fromSheet).toContain(n);

    // sheet rows: visible hover icons for rename and delete
    const row = sheet.locator('.sh-row').first();
    await row.hover();
    await expect(row.getByRole('button', { name: /^Edit/ })).toBeVisible();
    await expect(row.getByRole('button', { name: /^Delete/ })).toBeVisible();

    // the note sheet's ⋯
    await row.click();
    await page.locator('.nsheet button[aria-label^="More for"]').click();
    expect(await items()).toEqual(['Rename', 'Move to…', 'Connect to…', 'History', 'Delete']);
    await page.keyboard.press('Escape');

    // Undo/Redo are buttons; Settings lists the shortcuts
    await expect(page.getByRole('group', { name: 'Undo and redo' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const keys = page.getByLabel('Keyboard shortcuts');
    await expect(keys).toBeVisible();
    for (const k of ['Ctrl+Z', 'Ctrl+Y', 'F2', 'Del', 'Esc']) await expect(keys).toContainText(k);
  });
});
