// REMINDERS S5 on Safari's engine with the iPhone emulation: every check in todo.ts, plus what only matters there:
// a row's due box stays above the keyboard (page shrink + iOS's pan), and the taps flip their hidden switches.
import { expect, test } from '@playwright/test';
import { addTask, day, onScreen, ticks } from './due';
import { pan } from './keyboard';
import { openMap } from './place-drag';
import { openTodo, todo, todoTests } from './todo';

todoTests();

test('a row’s due box stays in the part of the screen the keyboard leaves free, also while iOS pans', async ({ page }) => {
  test.setTimeout(240_000);
  await openMap(page);
  await addTask(page, 'td keyboard', { dueAt: day(10).at(17) }, 'Spotter');
  const t = todo(page);
  await openTodo(page);
  await t.row('td keyboard').getByRole('button', { name: 'Due date and alerts of “td keyboard”' }).tap();
  const box = page.getByRole('dialog', { name: 'Due date and alerts of “td keyboard”' });
  await expect(box).toBeVisible();
  const full = page.viewportSize()!, kb = Math.round(full.height * (517 / 932));
  for (const by of [0, 60, 140]) {
    await page.setViewportSize({ width: full.width, height: kb });
    await pan(page, by, kb, true);
    await onScreen(page, '.td-box');
    await onScreen(page, '.td-due-h .done');
    await pan(page, 0, full.height);
    await page.setViewportSize(full);
    await onScreen(page, '.td-box');
    const gap = await box.evaluate((el) => innerHeight - el.getBoundingClientRect().bottom);
    expect(Math.abs(gap), 'the sheet sits on the bottom edge again').toBeLessThanOrEqual(1);
  }
});

test('a finger’s tap on each To do control flips its hidden switch', async ({ page }) => {
  test.setTimeout(240_000);
  await openMap(page);
  await addTask(page, 'td tick', { dueAt: day(10).at(17) }, 'Spotter');
  const t = todo(page);
  expect(await ticks(t.button), 'the To do button').toBe(true);
  await expect(t.panel).toBeVisible();
  expect(await ticks(t.tab('By place')), 'By place').toBe(true);
  expect(await ticks(t.tab('By date')), 'By date').toBe(true);
  expect(await ticks(t.row('td tick').getByRole('button', { name: 'Due date and alerts of “td tick”' })), 'the calendar button').toBe(true);
  expect(await ticks(page.getByRole('dialog', { name: 'Due date and alerts of “td tick”' }).getByRole('button', { name: 'Done' })), 'Done').toBe(true);
  expect(await ticks(t.row('td tick').getByRole('button', { name: 'Mark “td tick” done' })), 'the checkbox').toBe(true);
  await expect(t.row('td tick')).toHaveCount(0, { timeout: 10_000 });
  expect(await ticks(t.panel.getByRole('button', { name: /^Show \d+ done$/ })), 'Show done').toBe(true);
  expect(await ticks(t.panel.getByRole('button', { name: 'Close' })), '✕').toBe(true);
});
