// REMINDERS S5 e2e, shared by todo-iphone.spec.ts (desktop, phone, iphone) and todo-webkit-iphone.spec.ts (Safari's
// engine): the To do button and its badge, the list By date and By place, checking a task off and Undo, Show done,
// opening a task on the map, a row's due date box, the keys, a change from another tab, and an open panel covering
// the To do and inbox buttons with their badges. All tasks here are made up; each test deletes the ones it made.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addTask, api, day, deleteMade, onScreen, press, saved, ui } from './due';
import { mockPush } from './notifications';
import { openMap, T } from './place-drag';

const touch = () => !!test.info().project.use.hasTouch;

/** An agent's suggestion (through MCP, like the runner), so the inbox has a badge whatever earlier specs did. Returns its id. */
async function propose(page: Page, title: string): Promise<string> {
  return page.evaluate(async (title) => {
    const me = await (await fetch('/api/me')).json();
    const tok = await (await fetch('/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ name: `e2e todo ${Date.now()}`, scope: 'propose' }) })).json();
    const world = await (await fetch('/api/world')).json();
    const parentId = world.places.find((p: { name: string }) => p.name === 'Spotter').id;
    await fetch('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${tok.secret}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose', arguments: { op: { op: 'create_node', node: { kind: 'note', title, parentId } }, reason: 'e2e' } } }),
    });
    const list = await (await fetch('/api/suggestions?state=pending')).json();
    return list.suggestions.find((s: { title: string; id: string }) => s.title.includes(title)).id as string;
  }, title);
}
export const todo = (page: Page) => {
  const panel = page.getByRole('dialog', { name: 'To do' });
  return {
    button: page.getByRole('button', { name: 'To do', exact: true }),
    badge: page.locator('.todo .badge'),
    panel,
    section: (name: string) => panel.getByRole('region', { name, exact: true }),
    row: (title: string) => panel.locator('.td-row', { has: page.locator('.td-t', { hasText: new RegExp(`^${title}$`) }) }),
    mine: (where: Locator) => where.locator('.td-t').filter({ hasText: /^td / }),
    tab: (name: 'By date' | 'By place') => panel.getByRole('tab', { name }),
  };
};
const badgeNow = async (page: Page) => {
  const b = todo(page).badge;
  return (await b.count()) ? Number(await b.textContent()) : 0;
};
export async function openTodo(page: Page) {
  const t = todo(page);
  await press(t.button);
  await expect(t.panel).toBeVisible(T);
  await expect(t.panel.locator('.td-empty', { hasText: 'Loading' })).toHaveCount(0, T);
}

/** Nothing of the To do and inbox buttons (or their badges) shows over a panel: a panel either covers one or keeps clear of it. */
export async function badgesUnder(page: Page, panelSel: string) {
  const bad = await page.evaluate((sel) => {
    const panel = document.querySelector<HTMLElement>(sel)!;
    const p = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const q of ['.todo > .sq', '.todo .badge', '.tray > .sq', '.tray .badge']) {
      const el = document.querySelector<HTMLElement>(q);
      if (!el || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= p.left || r.left >= p.right || r.bottom <= p.top || r.top >= p.bottom) continue; // clear of it
      // it overlaps the panel: every visible point of it must be the panel's (or something on top of the panel)
      for (const [x, y] of [[r.left + r.width / 2, r.top + r.height / 2], [r.left + 2, r.top + 2], [r.right - 2, r.top + 2], [r.left + 2, r.bottom - 2], [r.right - 2, r.bottom - 2]]) {
        const hit = document.elementFromPoint(x!, y!);
        if (hit && (hit === el || el.contains(hit) || el.closest('.todo, .tray')!.contains(hit))) out.push(`${q} shows at ${Math.round(x!)},${Math.round(y!)} over ${sel}`);
      }
    }
    return out;
  }, panelSel);
  expect(bad, `${panelSel} covers the buttons and their badges`).toEqual([]);
}

export function todoTests() {
  test.describe.configure({ timeout: 240_000 });
  test.afterEach(async ({ page }) => {
    await deleteMade(page);
  });

  test('the badge counts what is late or due today; By date: Overdue, Today, Tomorrow, Next 7 days, Later, No date', async ({ page }) => {
    await openMap(page);
    const before = await badgeNow(page);
    await addTask(page, 'td late', { dueAt: day(-2).value }, 'Farmers market');
    await addTask(page, 'td today at night', { dueAt: day(0).at(23, 59) }, 'CSC 365');
    await addTask(page, 'td today all day', { dueAt: day(0).value }, 'Spotter');
    await addTask(page, 'td tomorrow', { dueAt: day(1).at(9) }, 'CSC 365');
    await addTask(page, 'td in three days', { dueAt: day(3).at(9) }, 'Spotter');
    await addTask(page, 'td next month', { dueAt: day(30).value }, 'Spotter');
    await addTask(page, 'td no date', {}, 'Atlas');
    const t = todo(page);
    // live: the button's badge follows without a reload
    await expect.poll(() => badgeNow(page), T).toBe(before + 3);
    await openTodo(page);
    await expect(t.tab('By date')).toHaveAttribute('aria-selected', 'true'); // it opens By date
    const sections = t.panel.locator('.td-sec');
    await expect(sections.first()).toHaveText('Overdue');
    expect(await sections.allTextContents()).toEqual(expect.arrayContaining(['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'No date']));
    const order = (await sections.allTextContents()).filter((s) => ['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'No date'].includes(s));
    expect(order).toEqual(['Overdue', 'Today', 'Tomorrow', 'Next 7 days', 'Later', 'No date']);
    await expect(t.mine(t.section('Overdue'))).toHaveText(['td late']);
    await expect(t.mine(t.section('Today'))).toHaveText(['td today all day', 'td today at night']); // all-day first
    await expect(t.mine(t.section('Tomorrow'))).toHaveText(['td tomorrow']);
    await expect(t.mine(t.section('Next 7 days'))).toHaveText(['td in three days']);
    await expect(t.mine(t.section('Later'))).toHaveText(['td next month']);
    await expect(t.mine(t.section('No date'))).toHaveText(['td no date']);
    // a row: the place, the day and time, the bell with how many alerts; red once late
    await expect(t.row('td today at night').locator('.td-s')).toHaveText('CSC 365·Today 11:59 PM2');
    await expect(t.row('td today at night').getByRole('img', { name: '2 alerts' })).toBeVisible();
    await expect(t.row('td late').locator('.sh-due')).toHaveClass(/late/);
    await expect(t.row('td no date').locator('.td-s')).toHaveText('Atlas');
    await expect(t.row('td no date').getByRole('button', { name: 'Add a due date to “td no date”' })).toBeVisible();
    await expect(t.row('td late').getByRole('button', { name: 'Due date and alerts of “td late”' })).toBeVisible();
    await onScreen(page, '.todo .panel');
    await page.screenshot({ path: shot('list-by-date') });
  });

  test('By place: the place that would win room on the map first; late, then by due, then undated', async ({ page }) => {
    await openMap(page);
    await addTask(page, 'td market undated', {}, 'Farmers market');
    await addTask(page, 'td market friday', { dueAt: day(4).at(17) }, 'Farmers market');
    await addTask(page, 'td market late', { dueAt: day(-1).at(8) }, 'Farmers market');
    await addTask(page, 'td csc tonight', { dueAt: day(0).at(23, 59) }, 'CSC 365');
    await addTask(page, 'td atlas undated', {}, 'Atlas');
    const t = todo(page);
    await openTodo(page);
    await press(t.tab('By place'));
    await expect(t.tab('By place')).toHaveAttribute('aria-selected', 'true');
    const heads = t.panel.locator('.td-sec');
    await expect(heads.first()).toContainText('Farmers market'); // a late task: the highest score
    const names = (await heads.allTextContents()).map((h) => h.split(' · ')[0]);
    expect(names.indexOf('CSC 365')).toBeLessThan(names.indexOf('Atlas')); // due tonight beats no due date
    await expect(heads.first()).toHaveText(/^Farmers market · Personal › Downtown · \d+$/);
    await expect(t.mine(t.section('Farmers market'))).toHaveText(['td market late', 'td market friday', 'td market undated']);
    // no place name in the rows (the group says it); an undated row says so
    await expect(t.row('td market undated').locator('.td-s')).toHaveText('No date');
    await page.screenshot({ path: shot('list-by-place') });
    // the choice holds while the app is open
    await press(page.getByRole('dialog', { name: 'To do' }).getByRole('button', { name: 'Close' }));
    await openTodo(page);
    await expect(t.tab('By place')).toHaveAttribute('aria-selected', 'true');
  });

  test('checking a task off: Undo in the toast and the Undo button bring it back; Show done lists it', async ({ page }) => {
    await openMap(page);
    const id = await addTask(page, 'td check me', { dueAt: day(0).at(23, 59) }, 'Spotter');
    const t = todo(page);
    await openTodo(page);
    const before = await badgeNow(page);
    const row = t.row('td check me');
    await press(row.getByRole('button', { name: 'Mark “td check me” done' }));
    await expect(row).toHaveClass(/done/); // checked, struck through, then it leaves
    await expect.poll(async () => (await api(page, 'GET', `/nodes/${id}`)).node.status, T).toBe('done');
    await expect(row).toHaveCount(0, T);
    await expect.poll(() => badgeNow(page), T).toBe(before - 1);
    // Undo in the toast
    const toast = page.locator('.toast', { hasText: 'Marked “td check me” done' });
    await expect(toast).toBeVisible();
    await press(toast.getByRole('button', { name: 'Undo' }));
    await expect(t.mine(t.section('Today'))).toContainText(['td check me'], T);
    await expect.poll(async () => (await api(page, 'GET', `/nodes/${id}`)).node.status, T).toBe('open');
    await expect(t.panel).toBeVisible(); // the toast's Undo doesn't close the list
    // the Undo button (Ctrl+Z on a computer)
    await press(t.row('td check me').getByRole('button', { name: 'Mark “td check me” done' }));
    await expect(t.row('td check me')).toHaveCount(0, T);
    if (touch()) await page.locator('.undo-bar').getByRole('button', { name: /^Undo mark “td check me” done/ }).tap();
    else await page.keyboard.press('Control+z');
    await expect(t.row('td check me')).toHaveCount(1, T);
    await expect.poll(async () => (await api(page, 'GET', `/nodes/${id}`)).node.status, T).toBe('open');
    // Show done: the ones checked off today, and they can be opened again from there
    await press(t.row('td check me').getByRole('button', { name: 'Mark “td check me” done' }));
    await expect(t.row('td check me')).toHaveCount(0, T);
    const more = t.panel.getByRole('button', { name: /^Show \d+ done$/ });
    await press(more);
    await expect(t.section('Done').locator('.td-t').first()).toHaveText('td check me');
    await expect(t.row('td check me')).toHaveClass(/done/);
    await press(t.panel.getByRole('button', { name: 'Hide done' }));
    await expect(t.section('Done')).toHaveCount(0);
    await press(more);
    await press(t.row('td check me').getByRole('button', { name: 'Mark “td check me” open' }));
    await expect(t.mine(t.section('Today'))).toContainText(['td check me'], T);
  });

  test('a title opens the task on the map; the calendar button sets the due date and alerts', async ({ page }) => {
    await mockPush(page, { standalone: true, id: `todo-${test.info().project.name}-${Date.now()}` });
    await openMap(page);
    for (const s of (await api(page, 'GET', '/push/subscriptions')).subscriptions) await api(page, 'DELETE', `/push/subscriptions/${s.id}`);
    const id = await addTask(page, 'td set my date', {}, 'Atlas');
    const id2 = await addTask(page, 'td open me', { dueAt: day(5).at(10) }, 'Spotter');
    const t = todo(page);
    await openTodo(page);
    // tasks have alerts and this device has notifications off: one line says so, with Turn on
    await expect(t.panel.locator('.td-hint')).toContainText(/^Notifications are off on this (computer|iPhone) · Turn on$/);

    // an undated row: Add a due date -> the same block as the note sheet
    await press(t.row('td set my date').getByRole('button', { name: 'Add a due date to “td set my date”' }));
    const box = page.getByRole('dialog', { name: 'Due date and alerts of “td set my date”' });
    await expect(box).toBeVisible();
    await onScreen(page, '.td-box');
    const u = ui(page, box);
    await expect(u.pills).toHaveText(['Add date']);
    await expect(box.getByRole('button', { name: 'Open', exact: true })).toHaveAttribute('aria-pressed', 'false'); // Open / Done
    await u.date.fill(day(10).value);
    await expect(u.allDay).toBeChecked();
    await expect(u.alert).toContainText('On the day (9:00 AM)');
    await expect.poll(() => saved(page, id), T).toMatchObject({ dueAt: day(10).at(12), dueAllDay: true, reminders: [0, 1440] });
    await page.screenshot({ path: shot('due-box') });
    // its alerts, from the menu
    await press(u.alert);
    await onScreen(page, '.due-menu');
    await press(u.item('2 days before (9:00 AM)'));
    await expect(u.menu).toHaveCount(0);
    await expect(box).toBeVisible(); // a pick closes the menu, not the box
    await expect.poll(() => saved(page, id), T).toMatchObject({ reminders: [1440, 2880] });
    // the row follows: it moved out of No date
    await expect(t.mine(t.section('No date'))).not.toContainText(['td set my date']);
    await press(box.getByRole('button', { name: 'Done' }));
    await expect(box).toHaveCount(0);
    await expect(t.panel).toBeVisible();
    await expect(t.row('td set my date').getByRole('img', { name: '2 alerts' })).toBeVisible();
    // Esc (a computer) or a tap outside closes only the box
    await press(t.row('td set my date').getByRole('button', { name: 'Due date and alerts of “td set my date”' }));
    await expect(box).toBeVisible();
    if (touch()) await page.locator('.td-catch').tap({ position: { x: 20, y: 20 } });
    else await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(t.panel).toBeVisible();

    // a title opens it in the note sheet (on a phone the list makes way)
    await press(t.row('td open me').locator('.td-open'));
    await expect(page.locator('.nsheet .ns-title')).toHaveValue('td open me', T);
    if (test.info().project.name !== 'desktop') await expect(t.panel).toBeHidden();
    expect(id2).toBeTruthy();
  });

  test('another tab’s changes show at once', async ({ page }) => {
    await openMap(page);
    const t = todo(page);
    await openTodo(page);
    const other = await page.context().newPage();
    await openMap(other);
    const before = await badgeNow(page);
    const id = await addTask(other, 'td from the other tab', { dueAt: day(-1).value }, 'Farmers market');
    await expect(t.mine(t.section('Overdue'))).toContainText(['td from the other tab'], T);
    await expect.poll(() => badgeNow(page), T).toBe(before + 1);
    await api(other, 'PATCH', `/nodes/${id}`, { title: 'td renamed in the other tab' });
    await expect(t.row('td renamed in the other tab')).toHaveCount(1, T);
    await api(other, 'PATCH', `/nodes/${id}`, { status: 'done' });
    await expect(t.row('td renamed in the other tab')).toHaveCount(0, T);
    await expect.poll(() => badgeNow(page), T).toBe(before);
    await other.close();
  });

  test('an open panel covers the To do and inbox buttons with their badges (or keeps clear of them); one panel at a time', async ({ page }) => {
    await openMap(page);
    await addTask(page, 'td for the badge', { dueAt: day(-1).value }, 'Spotter');
    const sug = await propose(page, `td badge ${test.info().project.name} ${Date.now()}`);
    const t = todo(page);
    await expect(t.badge).toBeVisible(T);
    await expect(page.locator('.tray .badge')).toBeVisible(T);
    await openTodo(page);
    await badgesUnder(page, '.todo .panel');
    // the inbox: opening it closes the list
    await press(page.getByRole('button', { name: 'Suggestions and activity' }));
    await expect(page.locator('.tray.open .panel')).toBeVisible();
    await expect(t.panel).toBeHidden();
    await badgesUnder(page, '.tray .panel');
    // and the other way round
    await press(t.button);
    await expect(t.panel).toBeVisible();
    await expect(page.locator('.tray.open')).toHaveCount(0);
    // Settings (tall on a phone)
    await press(page.getByRole('button', { name: 'Settings', exact: true }));
    await expect(page.locator('.settings.open .panel')).toBeVisible();
    await expect(t.panel).toBeHidden();
    await page.waitForTimeout(400); // done sliding in
    await badgesUnder(page, '.settings .panel');
    await page.screenshot({ path: shot('settings-over-buttons') });
    await page.keyboard.press('Escape');
    await expect(page.locator('.settings.open')).toHaveCount(0);
    // search results (on a phone they lie over the buttons)
    await page.getByLabel('Search or add a thought').fill('Spotter');
    await expect(page.locator('.sdrop')).toBeVisible(T);
    await badgesUnder(page, '.sdrop');
    await page.getByLabel('Search or add a thought').fill('');
    await page.keyboard.press('Escape');
    // a row's due box
    await openTodo(page);
    await press(t.row('td for the badge').getByRole('button', { name: 'Due date and alerts of “td for the badge”' }));
    await badgesUnder(page, '.td-box');
    await api(page, 'POST', `/suggestions/${sug}/dismiss`);
  });

  test('keys: ↑ ↓ move between rows, Space checks one off, Enter opens it, Esc closes the list', async ({ page }) => {
    test.skip(touch(), 'a keyboard');
    await openMap(page);
    await addTask(page, 'td key one', { dueAt: day(-3).at(9) }, 'Spotter');
    await addTask(page, 'td key two', { dueAt: day(-3).at(10) }, 'Spotter');
    const t = todo(page);
    await openTodo(page);
    await t.row('td key one').locator('.td-open').focus();
    await page.keyboard.press('ArrowDown');
    await expect(t.row('td key two').locator('.td-open')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(t.row('td key one').locator('.td-open')).toBeFocused();
    await page.keyboard.press('Space');
    await expect(t.row('td key one')).toHaveClass(/done/);
    await expect(t.row('td key one')).toHaveCount(0, T);
    await t.row('td key two').locator('.td-open').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.nsheet .ns-title')).toHaveValue('td key two', T);
    await t.button.focus();
    await page.keyboard.press('Escape');
    await expect(t.panel).toBeHidden();
  });
}

/** Screenshots of the list for the review (labelled by project). */
export const shot = (what: string) => `${process.env.ATLAS_SHOTS ?? 'test-results/shots'}/${test.info().project.name}-${what}.png`;
