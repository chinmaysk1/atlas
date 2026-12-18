// SUGGESTION TUNING (S7) on Safari's engine with the iPhone emulation: every check in rules.ts, plus what only matters
// there: the Propose box and a rule's text box stay above the keyboard (page shrink + iOS's pan), and the taps flip
// their hidden switches.
import { expect, test, type Page } from '@playwright/test';
import { onScreen, ticks } from './due';
import { pan } from './keyboard';
import { openMap } from './place-drag';
import { clearRules, fileRules, openRulesPage, openTray, rows, rulesTests, tuner } from './rules';

rulesTests();

/** Shrinks the page to the room above the keyboard, pans like iOS, and checks the boxes stay in view each time. */
async function withKeyboard(page: Page, sels: string[]) {
  const full = page.viewportSize()!, kb = Math.round(full.height * (517 / 932));
  for (const by of [0, 60, 140]) {
    await page.setViewportSize({ width: full.width, height: kb });
    await pan(page, by, kb, true);
    for (const sel of sels) await onScreen(page, sel);
    await pan(page, 0, full.height);
    await page.setViewportSize(full);
    for (const sel of sels) await onScreen(page, sel);
  }
}

test('the Propose box and a rule’s text box stay in the part of the screen the keyboard leaves free, also while iOS pans', async ({ page }) => {
  test.setTimeout(240_000);
  await openMap(page);
  const secret = await tuner(page);
  const id = await fileRules(page, secret, `Rule for the keyboard (${Date.now()}).`);
  await openTray(page);
  const r = rows(page, '.tray', id);
  await r.full.tap(); // the whole list open: the box sits low in a long panel
  await r.propose.tap();
  await expect(r.box).toBeFocused();
  await withKeyboard(page, [`.tray [data-rules="${id}"] textarea`, `.tray [data-rules="${id}"] .rp-send .btn.pri`]);
  await r.row.getByRole('button', { name: 'Cancel' }).tap();
  // Settings → Suggestion rules: a rule's text box (rules exist after an approve)
  await ensureRule(page);
  await openRulesPage(page);
  await page.locator('.rs-rule .rs-pen').last().tap();
  await expect(page.locator('.rs-edit textarea')).toBeFocused();
  await withKeyboard(page, ['.rs-edit textarea', '.rs-edit .btn.pri']);
  await clearRules(page);
});

test('a finger’s tap on each rules control flips its hidden switch', async ({ page }) => {
  test.setTimeout(240_000);
  await openMap(page);
  const secret = await tuner(page);
  const id = await fileRules(page, secret, `Rule for the taps (${Date.now()}).`);
  await openTray(page);
  const r = rows(page, '.tray', id);
  expect(await ticks(r.full), 'Show full list').toBe(true);
  expect(await ticks(r.propose), 'Propose').toBe(true);
  await r.box.fill('Make it shorter');
  expect(await ticks(r.send), 'Send').toBe(true);
  await expect(r.row.getByRole('status')).toBeVisible();
  await clearRules(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  expect(await ticks(page.locator('.settings').getByRole('button', { name: 'Suggestion rules' })), 'Suggestion rules').toBe(true);
  expect(await ticks(page.getByRole('button', { name: 'Back to Settings' })), '‹').toBe(true);
});

/** Makes sure there is at least one active rule to edit (approves a proposal when there are none). */
async function ensureRule(page: Page) {
  const st = await page.evaluate(async () => (await (await fetch('/api/rules')).json()) as { rules: unknown[] });
  if (st.rules.length) return;
  const secret = await tuner(page);
  const id = await fileRules(page, secret, `Rule to edit (${Date.now()}).`);
  await page.evaluate(async (id) => {
    const me = await (await fetch('/api/me')).json();
    await fetch(`/api/suggestions/${id}/approve`, { method: 'POST', headers: { 'x-csrf-token': me.csrfToken } });
  }, id);
}
