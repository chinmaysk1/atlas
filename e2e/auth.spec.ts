import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const codeFile = join(tmpdir(), 'atlas-e2e-data', 'setup-code.txt');

// One ordered flow per project (desktop, phone): the first project to run creates the account.
test('setup, stay signed in, sign out, sign in', async ({ page }, info) => {
  const shot = async (name: string) => {
    await page.waitForTimeout(700);
    await
    page.screenshot({ path: join('test-results', `${info.project.name}-${name}.png`) });
  };
  await page.goto('/');
  const needsSetup = await page.getByRole('heading', { name: 'Create your account' }).isVisible();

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
    await expect(page.getByText('Signed in as tester')).toBeVisible();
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
    await expect(page.getByText('Signed in as tester')).toBeVisible();
  }

  await page.reload(); // stays signed in
  await expect(page.getByText('Signed in as tester')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Atlas' })).toBeVisible();
  await shot('login');
  await page.reload();
  await expect(page.getByLabel('Username')).toBeVisible(); // really signed out
});
