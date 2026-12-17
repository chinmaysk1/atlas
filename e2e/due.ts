// REMINDERS S4 e2e, shared by due-iphone.spec.ts (desktop, phone, iphone) and due-webkit-iphone.spec.ts (Safari's
// engine): the Due / All-day / Alert / Second Alert rows in a task's note sheet, the Custom wheels, the line that
// turns notifications on, a sheet row's due text, and Settings → Notifications. All tasks here are made up.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { inView } from './keyboard';
import { mockPush, pushLog } from './notifications';
import { openMap, settle, T } from './place-drag';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

export const api = (page: Page, method: string, path: string, body?: unknown): Promise<A> =>
  page.evaluate(
    async ([m, p, b]) => {
      const me = await (await fetch('/api/me')).json();
      const r = await fetch(`/api${p as string}`, { method: m as string, headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: b ? JSON.stringify(b) : undefined });
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    },
    [method, path, body] as const,
  );

const p2 = (n: number) => String(n).padStart(2, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** A day `n` days from now: the date field's value, and how the app writes it. */
export function day(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : `, ${d.getFullYear()}`;
  return { value: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`, text: `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}${year}`, at: (h: number, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m).toISOString() };
}

/** A finger on touch projects, a mouse on desktop. */
export const press = (loc: Locator) => (test.info().project.use.hasTouch ? loc.tap() : loc.click());

const made: string[] = [];
/** Deletes the tasks addTask made (later specs count on their sheets as the fixtures left them). */
export async function deleteMade(page: Page) {
  for (const id of made.splice(0)) await api(page, 'DELETE', `/nodes/${id}`).catch(() => undefined);
}
export async function addTask(page: Page, title: string, more: Record<string, unknown> = {}, place = 'Spotter'): Promise<string> {
  const world = await api(page, 'GET', '/world');
  const parentId = world.places.find((p: A) => p.name === place).id;
  const r = await api(page, 'POST', '/nodes', { kind: 'task', title, parentId, ...more });
  made.push(r.node.id);
  return r.node.id;
}
/** Opens a task's note sheet the way a reminder's tap does. */
export async function openTask(page: Page, id: string, title: string) {
  await page.evaluate((item) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'atlas-open', item } })), id);
  await expect(page.locator('.nsheet .ns-title')).toHaveValue(title, T);
  await settle(page, 500);
}
export async function newTask(page: Page, title: string, more: Record<string, unknown> = {}) {
  const id = await addTask(page, title, more);
  await openTask(page, id, title);
  return id;
}
export const saved = async (page: Page, id: string) => {
  const { dueAt, dueAllDay, reminders } = (await api(page, 'GET', `/nodes/${id}`)).node;
  return { dueAt, dueAllDay, reminders };
};
const isSaved = (page: Page, id: string, want: Record<string, unknown>) => expect.poll(() => saved(page, id), T).toMatchObject(want);

/** The controls, by the names a person (or a screen reader) sees. */
export const ui = (page: Page, root: Locator = page.locator('.nsheet')) => ({
  block: root.locator('.due'),
  date: root.getByLabel('Due date', { exact: true }),
  time: root.getByLabel('Due time', { exact: true }),
  pills: root.locator('.due-pill .t'),
  allDay: root.getByRole('switch', { name: 'All-day' }),
  alert: root.getByRole('button', { name: /^Alert/ }),
  second: root.getByRole('button', { name: /^Second Alert/ }),
  remove: root.getByRole('button', { name: 'Remove due date' }),
  menu: page.locator('.due-menu'),
  item: (name: string) => page.locator('.due-menu').getByRole(name === 'Custom…' ? 'menuitem' : 'menuitemradio', { name, exact: true }),
  custom: page.getByRole('dialog', { name: 'Custom alert' }),
});
export async function pick(page: Page, row: Locator, name: string) {
  const u = ui(page);
  await press(row);
  await press(u.item(name));
  await expect(u.menu).toHaveCount(0);
}
/** Spins a wheel like a finger does: by scrolling it. */
export const spin = (page: Page, label: 'How many' | 'Unit', value: string) =>
  page.getByRole('listbox', { name: label }).evaluate((el, v) => {
    const rows = [...el.querySelectorAll<HTMLElement>('[role="option"]')];
    el.scrollTop = rows.findIndex((r) => r.textContent === v) * rows[0]!.offsetHeight;
  }, value);

/** Taps a control like a finger and says whether its hidden switch flipped (what makes an iPhone tick). */
export async function ticks(loc: Locator): Promise<boolean> {
  const sw = loc.locator('input[switch]');
  const el = await ((await sw.count()) ? sw.first() : loc).elementHandle();
  const read = () => el!.evaluate((i) => ((i as HTMLElement).matches('input[switch]') ? (i as HTMLInputElement).checked : null));
  const before = await read();
  await loc.tap();
  const after = await read();
  return before !== null && before !== after;
}

/** Every element matching is fully on screen. */
export async function onScreen(page: Page, sel: string) {
  await expect(page.locator(sel).first()).toBeVisible();
  // where it comes to rest (a slow machine may still be sliding it in)
  await expect.poll(async () => (await inView(page, sel)).filter((x) => !x.ok), { message: `${sel} on screen`, timeout: 5000 }).toEqual([]);
  const side = await page.locator(sel).first().evaluate((el) => ({ l: el.getBoundingClientRect().left, r: innerWidth - el.getBoundingClientRect().right }));
  expect(Math.min(side.l, side.r), `${sel} inside the sides`).toBeGreaterThanOrEqual(0);
}

export function dueTests() {
  test.describe.configure({ timeout: 240_000 });
  test.afterEach(async ({ page }) => {
    // leave the map as it was: later specs count on their sheets
    await deleteMade(page);
    await api(page, 'PUT', '/settings', { defaultReminders: [0, 1440], allDayReminderTime: '09:00', emailBackup: true }).catch(() => undefined);
  });

  test('a new due date is all-day with the default alerts; All-day off gives it a time, on takes the time away, off brings it back', async ({ page }) => {
    await openMap(page);
    const id = await newTask(page, 'Send the lease papers');
    const u = ui(page), d = day(10);
    // no date yet: one row, no alerts
    await expect(u.pills).toHaveText(['Add date']);
    await expect(u.allDay).toHaveCount(0);
    await expect(u.alert).toHaveCount(0);
    await expect(u.remove).toHaveCount(0);

    await u.date.fill(d.value);
    await expect(u.pills).toHaveText([d.text]);
    await expect(u.allDay).toBeChecked();
    await expect(u.alert).toContainText('On the day (9:00 AM)');
    await expect(u.second).toContainText('1 day before (9:00 AM)');
    await isSaved(page, id, { dueAt: d.at(12), dueAllDay: true, reminders: [0, 1440] });

    await press(u.allDay); // off: it never had a time, so 9:00 AM
    await expect(u.pills).toHaveText([d.text, '9:00 AM']);
    await expect(u.alert).toContainText('At time of due');
    await expect(u.second).toContainText('1 day before');
    await u.time.fill('17:00');
    await expect(u.pills).toHaveText([d.text, '5:00 PM']);
    await isSaved(page, id, { dueAt: d.at(17), dueAllDay: false, reminders: [0, 1440] });

    await press(u.allDay); // on: the time goes, the date stays
    await expect(u.pills).toHaveText([d.text]);
    await expect(u.time).toHaveCount(0);
    await isSaved(page, id, { dueAt: d.at(12), dueAllDay: true });

    await page.reload(); // the last time is remembered on this device
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await openTask(page, id, 'Send the lease papers');
    await expect(u.pills).toHaveText([d.text]);
    await press(u.allDay);
    await expect(u.pills).toHaveText([d.text, '5:00 PM']);
    await isSaved(page, id, { dueAt: d.at(17), dueAllDay: false });
    // another date keeps the time
    await u.date.fill(day(12).value);
    await expect(u.pills).toHaveText([day(12).text, '5:00 PM']);
    await isSaved(page, id, { dueAt: day(12).at(17), dueAllDay: false });
  });

  test('Alert and Second Alert: pop-up menus, the closer one first, None moves the other up, never a third', async ({ page }) => {
    await openMap(page);
    const id = await newTask(page, 'Book the dentist', { dueAt: day(10).at(17), reminders: [] });
    const u = ui(page), rows = u.block.locator('.due-pick');
    await expect(u.alert).toContainText('None');
    await expect(rows).toHaveCount(1); // Second Alert waits for Alert
    await press(u.alert);
    await onScreen(page, '.due-menu');
    await expect(u.menu.getByRole('menuitemradio')).toHaveText(['None', 'At time of due', '5 minutes before', '10 minutes before', '15 minutes before', '30 minutes before', '1 hour before', '2 hours before', '1 day before', '2 days before', '1 week before']);
    await expect(u.item('None')).toHaveAttribute('aria-checked', 'true');
    await press(u.item('1 hour before'));
    await expect(u.menu).toHaveCount(0);
    await expect(u.alert).toContainText('1 hour before');
    await expect(u.second).toContainText('None');

    await pick(page, u.second, '2 days before');
    await isSaved(page, id, { reminders: [60, 2880] });
    // Alert set farther than Second Alert: they trade places
    await pick(page, u.alert, '1 week before');
    await expect(u.alert).toContainText('2 days before');
    await expect(u.second).toContainText('1 week before');
    await expect(rows).toHaveCount(2); // two is all there is
    await isSaved(page, id, { reminders: [2880, 10080] });
    await pick(page, u.alert, 'None');
    await expect(u.alert).toContainText('1 week before');
    await expect(u.second).toContainText('None');
    await isSaved(page, id, { reminders: [10080] });

    // a tap outside closes the menu and nothing else; so does Esc
    await press(u.alert);
    await page.mouse.click(5, 5);
    await expect(u.menu).toHaveCount(0);
    await press(u.alert);
    await page.keyboard.press('Escape');
    await expect(u.menu).toHaveCount(0);
    await expect(page.locator('.nsheet')).toBeVisible();

    // all-day: whole days, at 9 AM
    await press(u.allDay);
    await press(u.alert);
    await expect(u.menu.getByRole('menuitemradio')).toHaveText(['None', 'On the day (9:00 AM)', '1 day before (9:00 AM)', '2 days before (9:00 AM)', '1 week before (9:00 AM)']);
    await press(u.item('2 days before (9:00 AM)'));
    await isSaved(page, id, { dueAllDay: true, reminders: [2880] });
  });

  test('Custom: 3 hours on the wheels, a time that has passed cannot be saved, whole days for an all-day due', async ({ page }) => {
    await openMap(page);
    const id = await newTask(page, 'Water the garden', { dueAt: day(2).at(18), reminders: [0] });
    const u = ui(page);
    await press(u.second);
    await press(u.item('Custom…'));
    await expect(u.custom).toBeVisible();
    await onScreen(page, '.due-custom');
    await onScreen(page, '.due-custom-h button');
    const when = u.custom.getByRole('status'), done = u.custom.getByRole('button', { name: 'Done' });
    await spin(page, 'How many', '5');
    await spin(page, 'Unit', 'Days');
    await expect(when).toHaveText('That time has passed'); // 5 days before a due in 2 days
    await expect(done).toBeDisabled();
    await spin(page, 'Unit', 'Hours');
    await spin(page, 'How many', '3');
    await expect(when).toHaveText(`${day(2).text}, 3:00 PM`);
    await press(done);
    await expect(u.custom).toHaveCount(0);
    await expect(u.second).toContainText('3 hours before');
    await isSaved(page, id, { reminders: [0, 180] });

    // the menu shows it checked, and Custom starts from it; a tap on a value works too; Cancel changes nothing
    await press(u.second);
    await expect(u.item('3 hours before')).toHaveAttribute('aria-checked', 'true');
    await press(u.item('Custom…'));
    await expect(u.custom.getByRole('option', { selected: true })).toHaveText(['3', 'Hours']);
    await press(u.custom.getByRole('option', { name: '4', exact: true }));
    await expect(when).toHaveText(`${day(2).text}, 2:00 PM`);
    await press(u.custom.getByRole('button', { name: 'Cancel' }));
    await expect(u.second).toContainText('3 hours before');

    // times already over are off in the menu
    await press(u.alert);
    await expect(u.menu.getByRole('menuitemradio', { name: /^1 week before/ })).toBeDisabled();
    await expect(u.menu.getByRole('menuitemradio', { name: /^1 week before/ })).toContainText('Passed');
    await page.keyboard.press('Escape');

    await press(u.allDay);
    await press(u.alert);
    await press(u.item('Custom…'));
    await expect(u.custom.getByRole('listbox', { name: 'Unit' }).getByRole('option')).toHaveText(['Days', 'Weeks']);
    await spin(page, 'Unit', 'Weeks');
    await expect(u.custom.getByRole('listbox', { name: 'How many' }).getByRole('option')).toHaveCount(52); // at most a year
    await press(u.custom.getByRole('button', { name: 'Cancel' }));
  });

  test('Remove due date clears it, and undo and redo bring the date, time and alerts back and away', async ({ page }) => {
    await openMap(page);
    const due = { dueAt: day(9).at(13, 30), dueAllDay: false, reminders: [30, 1440] };
    const id = await newTask(page, 'Return the library books', due);
    const u = ui(page);
    // the undo buttons with a finger, the keys on desktop
    const step = (what: 'Undo' | 'Redo') => (test.info().project.use.hasTouch ? page.locator('.undo-bar').getByRole('button', { name: new RegExp(`^${what}`) }).tap() : page.keyboard.press(what === 'Undo' ? 'Control+z' : 'Control+y'));
    await expect(u.pills).toHaveText([day(9).text, '1:30 PM']);
    await press(u.remove);
    await expect(u.pills).toHaveText(['Add date']);
    await isSaved(page, id, { dueAt: null, dueAllDay: false, reminders: [] });
    await step('Undo');
    await expect(page.getByText('Undid: remove the due date of “Return the library books”')).toBeVisible(T);
    await expect(u.pills).toHaveText([day(9).text, '1:30 PM']);
    await expect(u.alert).toContainText('30 minutes before');
    await isSaved(page, id, due);
    await step('Redo');
    await isSaved(page, id, { dueAt: null, reminders: [] });
    // several dates passed on the way to one are a single undo step, also with the date field still focused
    await u.date.focus();
    await u.date.evaluate((el: HTMLInputElement, values) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      for (const v of values) {
        set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }, [20, 21, 22].map((n) => day(n).value));
    await isSaved(page, id, { dueAt: day(22).at(12), dueAllDay: true });
    // (Playwright's WebKit has no date field, only a text one, which lifts the sheet over the undo buttons while it is focused)
    if (test.info().project.use.hasTouch) await u.date.blur();
    await step('Undo');
    await isSaved(page, id, { dueAt: null, dueAllDay: false, reminders: [] });
    await expect(u.pills).toHaveText(['Add date']);
  });

  test('the line under the alerts turns notifications on from the tap, and Settings agrees', async ({ page }) => {
    await mockPush(page, { ask: 'granted', standalone: true, id: `due-${test.info().project.name}-${Date.now()}` });
    await openMap(page);
    for (const s of (await api(page, 'GET', '/push/subscriptions')).subscriptions) await api(page, 'DELETE', `/push/subscriptions/${s.id}`);
    await newTask(page, 'Pay the phone bill', { dueAt: day(6).at(17) });
    const hint = page.locator('.nsheet .due-hint');
    await expect(hint).toContainText(/^Notifications are off on this (computer|iPhone) · Turn on$/, T);
    await press(hint.getByRole('button', { name: 'Turn on' }));
    await expect(hint).toHaveCount(0, T);
    await expect(page.getByText('Notifications on', { exact: true })).toBeVisible(T);
    expect((await pushLog(page)).slice(0, 4)).toEqual(['permission', 'key', 'subscribe', 'save']); // asked first, inside the tap
    const mine = await page.evaluate(() => (window as A).__push.sub.endpoint as string);
    expect((await api(page, 'GET', '/push/subscriptions')).subscriptions.map((s: A) => s.endpoint)).toEqual([mine]);
    await page.keyboard.press('Escape');
    await press(page.getByRole('button', { name: 'Settings', exact: true }));
    await expect(page.getByTestId('push-state')).toHaveText('On', T);
    await api(page, 'DELETE', `/push/subscriptions/${(await api(page, 'GET', '/push/subscriptions')).subscriptions[0].id}`);
  });

  test('a sheet row shows the day and time with a bell, red once it is late', async ({ page }) => {
    await openMap(page);
    await addTask(page, 'Late thing', { dueAt: day(-2).at(17) });
    await addTask(page, 'All-day thing', { dueAt: day(1).value, reminders: [] });
    await addTask(page, 'Timed thing', { dueAt: day(1).at(17) });
    await page.evaluate(() => {
      const w = (window as A).__atlas;
      w.flyTo([...w.placed.values()].find((p: A) => p.e.name === 'Spotter').e.id, 400);
    });
    await settle(page);
    const due = (title: string) => page.locator('.msheet .sh-row', { hasText: title }).locator('.sh-due');
    await expect(due('Timed thing')).toHaveText('Tomorrow 5 PM', T);
    await expect(due('Timed thing').getByRole('img', { name: '2 alerts' })).toBeVisible();
    await expect(due('All-day thing')).toHaveText('Tomorrow');
    await expect(due('All-day thing').getByRole('img')).toHaveCount(0);
    await expect(due('Late thing')).toHaveClass(/late/);
    const color = (title: string) => due(title).evaluate((e) => getComputedStyle(e).color);
    expect(await color('Late thing')).toBe('rgb(215, 0, 21)');
    expect(await color('Timed thing')).not.toBe('rgb(215, 0, 21)');
  });

  test('Settings → Notifications: other devices, backup email, default alerts, the all-day time and the time zone', async ({ page }) => {
    await mockPush(page, { standalone: true, id: 'settings', email: 'you@example.com' });
    await openMap(page);
    for (const s of (await api(page, 'GET', '/push/subscriptions')).subscriptions) await api(page, 'DELETE', `/push/subscriptions/${s.id}`);
    await api(page, 'POST', '/push/subscriptions', { endpoint: 'https://push.example.test/e2e/other', keys: { p256dh: 'BPublicKeyForTests', auth: 'authsecretforte' }, label: 'Firefox on Windows' });
    await api(page, 'PUT', '/settings', { timeZone: 'America/New_York' });
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await press(page.getByRole('button', { name: 'Settings', exact: true }));
    const nt = page.getByRole('region', { name: 'Notifications' }), u = ui(page, nt);
    const settings = () => api(page, 'GET', '/settings');

    // another device, with Remove
    await expect(nt.getByText('Firefox on Windows')).toBeVisible(T);
    await press(nt.getByRole('button', { name: 'Remove Firefox on Windows' }));
    await expect(nt.getByText('None', { exact: true }).first()).toBeVisible(T);
    expect((await api(page, 'GET', '/push/subscriptions')).subscriptions).toEqual([]);

    // backup email: the address to read, a switch
    await expect(nt.getByText('you@example.com')).toBeVisible();
    const email = nt.getByRole('switch', { name: 'Email as backup' });
    await expect(email).toBeChecked();
    await press(email);
    await expect.poll(async () => (await settings()).emailBackup, T).toBe(false);

    // this device's time zone, by itself
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    await expect(nt.getByText(here.split('/').pop()!.replace(/_/g, ' '), { exact: true })).toBeVisible();
    await expect.poll(async () => (await settings()).timeZone, T).toBe(here);

    // default alerts: the same two rows and menus; the panel stays open behind them
    await expect(u.alert).toContainText('At time of due');
    await expect(u.second).toContainText('1 day before');
    await press(u.alert);
    await onScreen(page, '.due-menu');
    await press(u.item('Custom…'));
    await expect(u.custom.getByRole('status')).toHaveText('3 hours before the due time');
    await onScreen(page, '.due-custom');
    await press(u.custom.getByRole('button', { name: 'Done' }));
    await expect(u.alert).toContainText('3 hours before');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await nt.getByLabel('All-day reminders at', { exact: true }).fill('08:15');
    await expect(nt.locator('.due-pill .t')).toHaveText('8:15 AM');
    await expect.poll(async () => { const s = await settings(); return [s.defaultReminders, s.allDayReminderTime]; }, T).toEqual([[180, 1440], '08:15']);

    // a new due date starts with them (an all-day one in whole days)
    await press(page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }));
    const id = await newTask(page, 'Renew the passport');
    await ui(page).date.fill(day(30).value);
    await expect(ui(page).alert).toContainText('On the day (8:15 AM)');
    await expect(ui(page).second).toContainText('1 day before (8:15 AM)');
    await isSaved(page, id, { reminders: [0, 1440] });
  });
}
