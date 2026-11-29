// UI6b, desktop + firefox, production build behind the real server:
//   - a click on a task row and a note row of a district sheet opens the note sheet (the side-sheet mode is gone)
//   - PDF: compact preview (pdf.js, lazy) -> Maximize -> page 2 -> Esc closes only the viewer; no CSP refusal
//   - image: the same Maximize viewer (lightbox), zoom, Esc
// Leaves the data as it found it (its probe note ends deleted).
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };
const FIX = join(import.meta.dirname, 'fixtures');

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
/** Page errors plus any CSP refusal the browser reports in the console. */
function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (/Content[- ]Security[- ]Policy|Refused to/i.test(m.text())) errors.push(`csp: ${m.text()}`);
  });
  return errors;
}

test.describe('ui6b', () => {
  // eslint-disable-next-line no-empty-pattern
  test.beforeEach(({}, info) => test.skip(!['desktop', 'firefox'].includes(info.project.name), 'desktop flows'));
  test.setTimeout(300_000);

  test('a click on a task row and a note row in a district sheet opens the note sheet', async ({ page }) => {
    const errors = watch(page);
    await openMap(page);
    const spot = (await idOf(page, 'Spotter'))!;
    await page.evaluate((i) => (window as unknown as Win).__atlas.focusItem(i, null, 600), spot);
    await still(page);
    const sheet = page.locator(`.msheet[data-place="${spot}"]`);
    const ns = page.locator('.nsheet[style*="visible"]');
    await sheet.locator('.sh-row', { hasText: 'Ship next build' }).click();
    await expect(ns.locator('.ns-title')).toHaveValue('Ship next build', T);
    await sheet.locator('.sh-row', { hasText: 'Release checklist' }).click();
    await expect(ns.locator('.ns-title')).toHaveValue('Release checklist', T);
    // the Settings panel has no place-view switch any more
    await expect(page.getByRole('tablist', { name: 'Place view' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });

  test('PDF preview -> maximize -> page 2 -> Esc; image lightbox', async ({ page }, info) => {
    const errors = watch(page);
    const pdfjs: string[] = [];
    page.on('request', (r) => /pdf\.worker|\/pdfjs\//.test(r.url()) && pdfjs.push(r.url()));
    await openMap(page);
    expect(pdfjs).toEqual([]); // pdf.js is not loaded until a PDF is shown
    const spot = (await idOf(page, 'Spotter'))!;
    const title = `PDF probe ${info.project.name} ${Date.now().toString(36)}`;
    const note = (await api<{ node: { id: string } }>(page, 'POST', '/nodes', { kind: 'note', title, parentId: spot, bodyMd: 'Viewer probe.' })).node.id;
    await page.evaluate((i) => (window as unknown as Win).__atlas.focusItem(i, null, 600), spot);
    await still(page);
    await page.locator(`.msheet[data-place="${spot}"] .sh-row`, { hasText: title }).click();
    const ns = page.locator('.nsheet[style*="visible"]');
    await expect(ns.locator('.ns-title')).toHaveValue(title, T);
    await ns.locator('input[type=file]').setInputFiles([join(FIX, 'ui6-photo.png'), join(FIX, 'ui6-two-pages.pdf')]);

    // the compact preview: page 1 drawn, the page count, a visible Maximize button
    const att = ns.locator('.ns-att[data-kind="pdf"]');
    const prev = att.locator('.ns-pdf');
    await expect(prev).toHaveClass(/drawn/, T);
    await expect(prev).toHaveAttribute('data-pages', '2');
    await expect(prev.locator('.ns-pdf-chip')).toHaveText('2 pages');
    const box = (await prev.boundingBox())!;
    expect(box.height).toBeLessThan(200);
    // something was drawn (not a blank canvas)
    const ink = await prev.locator('canvas').evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, Math.min(c.height, 400)).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i]! < 128) dark++;
      return dark;
    });
    expect(ink).toBeGreaterThan(50);
    expect(pdfjs.some((u) => /pdf\.worker/.test(u))).toBe(true);
    await expect(att.getByRole('button', { name: 'Maximize ui6-two-pages.pdf' }).first()).toBeVisible();

    // maximize from the preview's button
    await prev.locator('.ns-pdf-max').click();
    const pv = page.getByRole('dialog', { name: 'ui6-two-pages.pdf (maximized)' });
    await expect(pv).toBeVisible();
    await expect(pv.locator('.pv-body')).toHaveAttribute('data-page', '1', T);
    const vb = (await pv.boundingBox())!;
    expect(vb.width).toBeGreaterThan(1000);
    expect(vb.height).toBeGreaterThan(800);
    await expect(pv.locator('.pv-pn')).toHaveText('1 / 2');
    await expect(pv.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    await pv.getByRole('button', { name: 'Next page' }).click();
    await expect(pv.locator('.pv-body')).toHaveAttribute('data-page', '2', T);
    await expect(pv.locator('.pv-pn')).toHaveText('2 / 2');
    // zoom in and back to fit
    const w0 = await pv.locator('canvas.pv-page').evaluate((c) => c.getBoundingClientRect().width);
    await pv.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(() => pv.locator('canvas.pv-page').evaluate((c) => c.getBoundingClientRect().width)).toBeGreaterThan(w0 + 20);
    await pv.getByRole('button', { name: 'Fit to window' }).click();
    await expect.poll(() => pv.locator('canvas.pv-page').evaluate((c) => Math.round(c.getBoundingClientRect().width))).toBe(Math.round(w0));
    // download + open in a new tab point at the file
    await expect(pv.getByRole('link', { name: 'Download ui6-two-pages.pdf' })).toHaveAttribute('href', /\/api\/attachments\/[^/]+\/file\?download=1$/);
    await expect(pv.getByRole('link', { name: 'Open in new tab' })).toHaveAttribute('target', '_blank');
    // keys stay in the viewer: Ctrl+Z / Delete do not reach the map; Esc closes only the viewer
    await page.keyboard.press('ControlOrMeta+z'); // would undo the attach on the map
    await page.keyboard.press('ArrowLeft');
    await expect(pv.locator('.pv-pn')).toHaveText('1 / 2');
    await page.keyboard.press('Escape');
    await expect(pv).toHaveCount(0);
    await expect(ns.locator('.ns-title')).toHaveValue(title);
    await page.waitForTimeout(500);
    await expect(ns.locator('.ns-att')).toHaveCount(2);

    // the row's Maximize button opens it too, and ✕ closes it
    await att.locator('.ns-att-row').getByRole('button', { name: 'Maximize ui6-two-pages.pdf' }).click();
    await expect(pv).toBeVisible();
    await pv.getByRole('button', { name: 'Close' }).click();
    await expect(pv).toHaveCount(0);

    // image: clicking it opens the lightbox; zoom; Esc
    await ns.locator('.ns-att[data-kind="image"] .ns-view-hit').click();
    const lb = page.getByRole('dialog', { name: 'ui6-photo.png (maximized)' });
    await expect(lb).toBeVisible();
    await expect.poll(() => lb.locator('img.pv-img').evaluate((el: HTMLImageElement) => el.naturalWidth), T).toBe(320);
    await expect(lb.getByRole('button', { name: 'Next page' })).toHaveCount(0);
    const iw = await lb.locator('img.pv-img').evaluate((el) => el.getBoundingClientRect().width);
    await lb.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(() => lb.locator('img.pv-img').evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(iw + 20);
    await page.keyboard.press('Escape');
    await expect(lb).toHaveCount(0);
    await expect(ns.locator('.ns-title')).toHaveValue(title);

    await page.keyboard.press('Escape');
    await api(page, 'DELETE', `/nodes/${note}`);
    expect(errors).toEqual([]);
  });
});
