// REMINDERS S4 on Safari's engine with the iPhone emulation: every check in due.ts, plus what only matters there:
// the menu and the wheels stay above the keyboard (page shrink + iOS's pan), and the taps flip their hidden switch.
import { expect, test } from '@playwright/test';
import { day, dueTests, newTask, onScreen, spin, ticks, ui } from './due';
import { pan } from './keyboard';
import { openMap } from './place-drag';

dueTests();

test('the menu and the wheels stay in the part of the screen the keyboard leaves free, also while iOS pans', async ({ page }) => {
  test.setTimeout(240_000);
  await openMap(page);
  await newTask(page, 'Call the plumber', { dueAt: day(10).at(17) });
  const u = ui(page), full = page.viewportSize()!, kb = Math.round(full.height * (517 / 932));
  await page.locator('.nsheet .ns-title').tap();
  await expect(page.locator('.nsheet')).toHaveAttribute('data-snap', 'full');
  for (const by of [0, 60, 140]) {
    await page.setViewportSize({ width: full.width, height: kb });
    await pan(page, by, kb, true);
    // the row may be under the fold of the short sheet: what matters is where its menu goes
    await u.alert.evaluate((el) => (el as HTMLElement).click());
    await onScreen(page, '.due-menu');
    await expect(page.locator('.nsheet .ns-title'), 'the keyboard goes away').not.toBeFocused();
    await u.item('Custom…').evaluate((el) => (el as HTMLElement).click());
    await onScreen(page, '.due-custom');
    await onScreen(page, '.due-custom-h button');
    await onScreen(page, '.due-when');
    // and it follows the keyboard down
    await pan(page, 0, full.height);
    await page.setViewportSize(full);
    await onScreen(page, '.due-custom');
    const gap = await u.custom.evaluate((el) => innerHeight - el.getBoundingClientRect().bottom);
    expect(Math.abs(gap), 'the sheet sits on the bottom edge again').toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(u.custom).toHaveCount(0);
  }
});

test('a finger’s tap on each control flips its hidden switch', async ({ page }) => {
  test.setTimeout(240_000);
  await openMap(page);
  await newTask(page, 'Sweep the porch', { dueAt: day(10).at(17) });
  const u = ui(page);
  expect(await ticks(u.allDay), 'All-day').toBe(true);
  await expect(u.allDay).toBeChecked();
  expect(await ticks(u.alert), 'Alert').toBe(true);
  expect(await ticks(u.item('1 week before (9:00 AM)')), 'a menu item').toBe(true);
  await expect(u.menu).toHaveCount(0);
  await u.second.tap();
  await u.item('Custom…').tap();
  await spin(page, 'How many', '4');
  expect(await ticks(u.custom.getByRole('button', { name: 'Done' })), 'Done').toBe(true);
  expect(await ticks(u.remove), 'Remove due date').toBe(true);
  await expect(u.pills).toHaveText(['Add date']);
});
