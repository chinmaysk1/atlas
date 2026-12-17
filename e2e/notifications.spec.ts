// REMINDERS S2, production build behind the real server (pushes go to the fake driver, never the network):
//   - Settings -> Notifications -> This device: Off -> turn on -> On; the permission is asked before anything else,
//     the browser subscribes with the server's key and the server keeps the subscription
//   - Send a test reaches the push service with the Atlas test notification
//   - turning it off removes the subscription; a blocked permission is explained and the switch is disabled
//   - an iPhone outside the Home Screen app is told to add Atlas to the Home Screen first
//   - a task link (/?item=<id>) and the service worker's open message both open that task's note sheet
// Desktop and phone projects (the iphone project runs notifications-iphone.spec.ts).
import { expect, test, type Page } from '@playwright/test';
import { fakePushes, IPHONE_UA, mockPush, pushLog } from './notifications';
import { openMap, T } from './place-drag';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
}
const stateText = (page: Page) => page.getByTestId('push-state');
const sw = (page: Page) => page.getByRole('switch', { name: /^Notifications on/ });

/** The subscriptions the server holds, through the signed-in page's own session. */
const serverSubs = (page: Page) => page.evaluate(async () => (await (await fetch('/api/push/subscriptions')).json()).subscriptions as { endpoint: string; label: string }[]);

async function removeAllSubs(page: Page) {
  await page.evaluate(async () => {
    const me = await (await fetch('/api/me')).json();
    const { subscriptions } = await (await fetch('/api/push/subscriptions')).json();
    for (const s of subscriptions) await fetch(`/api/push/subscriptions/${s.id}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
  });
}

test.describe('turning notifications on', () => {
  test('Off -> On -> test -> Off, with the permission asked first', async ({ page }) => {
    test.setTimeout(180_000);
    await mockPush(page, { ask: 'granted', id: `flow-${Date.now()}` });
    await openMap(page);
    await removeAllSubs(page);
    await openSettings(page);
    await expect(stateText(page)).toHaveText('Off', T);
    await expect(sw(page)).not.toBeChecked();
    await expect(page.getByRole('button', { name: 'Send a test' })).toBeDisabled();

    await sw(page).click({ force: true }); // the switch is styled; clicking its label is what a user does
    await expect(stateText(page)).toHaveText('On', T);
    await expect(sw(page)).toBeChecked();

    // the permission came before the key was fetched, then the browser subscribed and the server saved it
    expect((await pushLog(page)).slice(0, 4)).toEqual(['permission', 'key', 'subscribe', 'save']);
    expect(await page.evaluate(() => (window as A).__push.subscribeOptions)).toMatchObject({ userVisibleOnly: true, keyBytes: 65 });
    const mine = await page.evaluate(() => (window as A).__push.sub.endpoint as string);
    expect((await serverSubs(page)).map((s) => s.endpoint)).toEqual([mine]);

    // a real test notification goes to this device's subscription
    const before = fakePushes().length;
    await page.getByRole('button', { name: 'Send a test' }).click();
    await expect(page.getByTestId('push-result')).toContainText('Sent', T);
    const pushes = fakePushes().slice(before);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ endpoint: mine, payload: { title: 'Atlas', test: true } });

    // off: the server forgets this device and the browser drops it
    await sw(page).click({ force: true });
    await expect(stateText(page)).toHaveText('Off', T);
    expect(await serverSubs(page)).toEqual([]);
    expect((await pushLog(page)).at(-1)).toBe('unsubscribe');
    await expect(page.getByRole('button', { name: 'Send a test' })).toBeDisabled();
  });

  test('a device that is already subscribed shows On after a reload, and the server is healed if it lost it', async ({ page }) => {
    test.setTimeout(180_000);
    await mockPush(page, { permission: 'granted', ask: 'granted', id: `heal-${Date.now()}` });
    await openMap(page);
    await removeAllSubs(page);
    await openSettings(page);
    await sw(page).click({ force: true });
    await expect(stateText(page)).toHaveText('On', T);
    await removeAllSubs(page); // the server loses it (e.g. a database restore)
    expect(await serverSubs(page)).toEqual([]);
    // the browser still has its subscription: opening Settings again puts the address back on the server
    await page.reload();
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await expect.poll(() => serverSubs(page), T).toHaveLength(1);
    await removeAllSubs(page);
  });

  test('a blocked permission is explained and the switch cannot be turned on', async ({ page }) => {
    test.setTimeout(180_000);
    await mockPush(page, { permission: 'denied' });
    await openMap(page);
    await openSettings(page);
    await expect(stateText(page)).toHaveText('Blocked', T);
    const row = page.getByRole('region', { name: 'Notifications' });
    await row.locator('.nt-row', { hasText: 'Blocked' }).getByRole('button', { name: 'More about this' }).click();
    await expect(row.locator('.due-tip')).toContainText('Allow notifications for Atlas');
    await expect(sw(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Send a test' })).toBeDisabled();
  });

  test('saying no to the permission prompt leaves it Off', async ({ page }) => {
    test.setTimeout(180_000);
    await mockPush(page, { ask: 'denied' });
    await openMap(page);
    await openSettings(page);
    await sw(page).click({ force: true });
    await expect(stateText(page)).toContainText('Blocked', T);
    expect(await serverSubs(page)).toEqual([]);
  });
});

test.describe('an iPhone in Safari, not on the Home Screen', () => {
  test.use({ userAgent: IPHONE_UA });

  test('is told to add Atlas to the Home Screen first', async ({ page }) => {
    test.setTimeout(180_000);
    await mockPush(page, { standalone: false });
    await openMap(page);
    await openSettings(page);
    await expect(page.locator('.nt-row', { hasText: 'This iPhone' })).toBeVisible();
    await expect(stateText(page)).toHaveText('Add to Home Screen first', T);
    await page.locator('.nt-row', { hasText: 'This iPhone' }).getByRole('button', { name: 'More about this' }).click();
    await expect(page.locator('.nt .due-tip')).toContainText('Share → Add to Home Screen');
    await expect(sw(page)).toBeDisabled();
  });

  test('opened from the Home Screen it can be turned on', async ({ page }) => {
    test.setTimeout(180_000);
    await mockPush(page, { standalone: true, id: `iphone-${Date.now()}` });
    await openMap(page);
    await removeAllSubs(page);
    await openSettings(page);
    await expect(stateText(page)).toHaveText('Off', T);
    await sw(page).click({ force: true });
    await expect(stateText(page)).toHaveText('On', T);
    expect((await serverSubs(page))[0]!.label).toBe('iPhone');
    await removeAllSubs(page);
  });
});

test.describe('opening a task from a notification', () => {
  const made: string[] = [];
  // later specs count on the rows in that place's sheet
  test.afterEach(({ page }) =>
    page.evaluate(async (ids) => {
      const me = await (await fetch('/api/me')).json();
      for (const id of ids) await fetch(`/api/nodes/${id}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
    }, made.splice(0)),
  );
  async function makeTask(page: Page, title: string) {
    const id = await page.evaluate(async (t) => {
      const me = await (await fetch('/api/me')).json();
      const world = await (await fetch('/api/world')).json();
      const place = world.places.find((p: { kind: string }) => p.kind === 'place');
      const r = await fetch('/api/nodes', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: JSON.stringify({ kind: 'task', title: t, parentId: place.id }) });
      return (await r.json()).node.id as string;
    }, title);
    made.push(id);
    return id;
  }

  test('/?item=<id> opens its note sheet and takes the id out of the address', async ({ page }) => {
    test.setTimeout(180_000);
    await openMap(page);
    const title = `Reminder link ${Date.now()}`;
    const id = await makeTask(page, title);
    await page.goto(`/?item=${id}`);
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await expect(page.locator('.nsheet .ns-title')).toHaveValue(title, T);
    expect(new URL(page.url()).searchParams.has('item')).toBe(false);
    await page.reload(); // a reload does not open it again
    await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
    await expect(page.locator('.nsheet')).toHaveCount(0);
  });

  test('the worker telling an open app to show a task opens its note sheet', async ({ page }) => {
    test.setTimeout(180_000);
    await openMap(page);
    const title = `Reminder tap ${Date.now()}`;
    const id = await makeTask(page, title);
    await page.evaluate((item) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'atlas-open', item } })), id);
    await expect(page.locator('.nsheet .ns-title')).toHaveValue(title, T);
  });

  test('a link to a deleted task says so instead of opening nothing', async ({ page }) => {
    test.setTimeout(180_000);
    await openMap(page);
    const id = await makeTask(page, `Gone ${Date.now()}`);
    await page.evaluate(async (item) => {
      const me = await (await fetch('/api/me')).json();
      await fetch(`/api/nodes/${item}`, { method: 'DELETE', headers: { 'x-csrf-token': me.csrfToken } });
    }, id);
    await page.evaluate((item) => navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type: 'atlas-open', item } })), id);
    await expect(page.getByText('That item was deleted')).toBeVisible(T);
  });
});
