// REMINDERS S2 on the iphone project (iPhone 13 emulation, real touch): opened from the Home Screen, a finger
// turns notifications on and sends a test; in Safari outside the Home Screen the switch is explained and off.
import { expect, test } from '@playwright/test';
import { fakePushes, mockPush, pushLog } from './notifications';
import { openMap, T } from './place-drag';

// the iPhone project only: real touch, iPhone 13 emulation
test.beforeEach(({ browserName }, info) => {
  test.skip(info.project.name !== 'iphone' || browserName !== 'chromium', 'iphone project only');
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

test('a tap turns notifications on from the Home Screen app, then sends a test', async ({ page }) => {
  test.setTimeout(180_000);
  await mockPush(page, { standalone: true, id: `tap-${Date.now()}` });
  await openMap(page);
  await page.getByRole('button', { name: 'Settings' }).tap();
  const state = page.getByTestId('push-state');
  await expect(state).toHaveText('Off', T);
  await expect(page.locator('.pp-switch', { hasText: 'This iPhone' })).toBeVisible();
  const sw = page.getByRole('switch', { name: 'Notifications on this iphone' });
  await sw.tap({ force: true });
  await expect(state).toHaveText('On', T);
  expect((await pushLog(page)).slice(0, 4)).toEqual(['permission', 'key', 'subscribe', 'save']);
  const mine = await page.evaluate(() => (window as A).__push.sub.endpoint as string);
  const before = fakePushes().length;
  await page.getByRole('button', { name: 'Send a test' }).tap();
  await expect(page.getByTestId('push-result')).toContainText('Sent', T);
  expect(fakePushes().slice(before)).toMatchObject([{ endpoint: mine, payload: { title: 'Atlas', test: true } }]);
  await sw.tap({ force: true });
  await expect(state).toHaveText('Off', T);
});

test('in Safari outside the Home Screen the switch is off and says what to do', async ({ page }) => {
  test.setTimeout(180_000);
  await mockPush(page, { standalone: false });
  await openMap(page);
  await page.getByRole('button', { name: 'Settings' }).tap();
  await expect(page.getByTestId('push-state')).toContainText('Add Atlas to your Home Screen first', T);
  await expect(page.getByRole('switch', { name: 'Notifications on this iphone' })).toBeDisabled();
});
