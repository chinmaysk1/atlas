import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');

// One ordered flow per project (desktop, phone): the first project to run creates the account.
test('setup, stay signed in, sign out, sign in', async ({ page }, info) => {
  test.setTimeout(120_000); // the 3D map renders in software GL here, so signed-in pages are slow
  // Any uncaught page error fails the test. A CSP that blocked the WebAssembly model decoder once left the
  // live map blank while the UI chrome (and this test) looked fine.
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  const shot = async (name: string) => {
    await page.waitForTimeout(700);
    await page.screenshot({ path: join('test-results', `${info.project.name}-${name}.png`) });
  };
  // After sign-in the map loads; the account lives in the Settings popover.
  const expectSignedIn = async () => {
    await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByText('Signed in as tester')).toBeVisible();
    // place view: in-map cards by default, side sheet as the option
    await expect(page.getByRole('tab', { name: 'In-map sheets' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'Side sheet' })).toBeVisible();
  };
  await page.goto('/');
  // isVisible() doesn't wait: wait until the app has rendered one of the two screens, then branch.
  const setupHeading = page.getByRole('heading', { name: 'Create your account' });
  await expect(setupHeading.or(page.getByRole('heading', { name: 'Atlas' }))).toBeVisible();
  const needsSetup = await setupHeading.isVisible();

  if (needsSetup) {
    await shot('setup');
    await page.getByLabel('Setup code').fill('WRONG-CODE-0000');
    await page.getByLabel('Username').fill('tester');
    await page.getByLabel('Password', { exact: true }).fill('a long test password');
    await page.getByLabel('Confirm password').fill('a long test password');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('That setup code is not right.')).toBeVisible();

    await page.getByLabel('Setup code').fill(readFileSync(codeFile, 'utf8').trim());
    await page.getByRole('button', { name: 'Create account' }).click();
    await expectSignedIn();
    await shot('home');
  } else {
    await expect(page.getByRole('heading', { name: 'Atlas' })).toBeVisible();
    await page.getByLabel('Username').fill('tester');
    await page.getByLabel('Password').fill('nope nope nope');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByText('Incorrect username or password.')).toBeVisible();
    await shot('login-error');
    await page.getByLabel('Password').fill('a long test password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expectSignedIn();
  }

  await page.reload(); // stays signed in
  await expectSignedIn();

  await page.getByRole('button', { name: 'Sign out' }).first().click();
  await expect(page.getByRole('heading', { name: 'Atlas' })).toBeVisible();
  await shot('login');
  await page.reload();
  await expect(page.getByLabel('Username')).toBeVisible(); // really signed out
  expect(pageErrors).toEqual([]);
});
