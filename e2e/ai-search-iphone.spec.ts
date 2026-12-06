// AI mode in the search bar, on desktop and on the iPhone (home-screen web app): toggle → glow → ask →
// the answer streams in (status first, then text deltas) → follow-up in the same thread → close.
// The runner's ask endpoint runs with the fake CLI (e2e/fixtures/ask-script.json), so no real model is used.
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';

const codeFile = join(process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data'), 'setup-code.txt');
const USER = 'tester';
const PASS = 'a long test password';
const T = { timeout: 60_000 };
const SHOTS = 'docs/screens';
const FIRST_END = 'two cars alongside.';
const FOLLOW = 'Same thread, so I remember';

async function openMap(page: Page) {
  await page.goto('/');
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

test('AI mode: toggle, glow, ask, streamed answer, follow-up, close', async ({ page }, info) => {
  test.setTimeout(240_000);
  const touch = info.project.name === 'iphone' || info.project.name === 'phone';
  const press = (l: Locator) => (info.project.name === 'iphone' ? l.tap() : l.click());
  const shot = (name: string) => page.screenshot({ path: `${SHOTS}/ai-search-${info.project.name}-${name}.png` });
  mkdirSync(SHOTS, { recursive: true });
  await openMap(page);

  const bar = page.locator('.search');
  const toggle = page.getByRole('button', { name: 'AI mode: ask Atlas' });
  // the toggle is right there in the bar, not behind a menu
  await expect(toggle).toBeVisible();
  await expect(bar).not.toHaveClass(/\bai\b/);

  // 1. toggle → the bar glows and asks
  await press(toggle);
  await expect(bar).toHaveClass(/\bai\b/);
  const ask = page.getByRole('textbox', { name: 'Ask Atlas' });
  await expect(ask).toHaveAttribute('placeholder', 'Ask Atlas…');
  await expect(page.getByRole('button', { name: /AI mode on/ })).toHaveAttribute('aria-pressed', 'true');
  expect(await bar.evaluate((el) => getComputedStyle(el).animationName)).toBe('ask-glow');
  await ask.fill('What is going on with Spotter?');
  await page.waitForTimeout(300);
  await shot('glow');

  // 2. ask → the panel shows the question and a working status (with the tool) before any text
  await ask.press('Enter');
  const panel = page.locator('.ask-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.ask-u')).toHaveText('What is going on with Spotter?');
  await expect(page.locator('.search .ai-title')).toHaveText('Searching…', { timeout: 15_000 });
  await expect(panel.locator('.ask-working')).toContainText('Searching');

  // 3. the answer streams in: text appears while it is still being written
  const answer = panel.locator('.ask-a').first();
  await expect(answer.locator('.ask-text')).toContainText('Spotter', { timeout: 15_000 });
  const partial = await answer.locator('.ask-text').innerText();
  expect(partial).not.toContain(FIRST_END);
  await expect(answer).toHaveClass(/pending/);
  await shot('streaming');
  await expect(answer).not.toHaveClass(/pending/, { timeout: 30_000 });
  await expect(answer.locator('.ask-text')).toContainText(FIRST_END);
  await expect(answer.locator('.ask-text strong').first()).toHaveText('Spotter');
  await expect(answer.locator('.ask-step')).toContainText(['Searching']);
  await expect(page.locator('.search .ai-title')).toHaveText('Ask Atlas');

  // phone: the follow-up box never zooms the page and the targets are big enough
  const box = page.getByRole('textbox', { name: 'Ask a follow-up' });
  if (touch) {
    expect(parseFloat(await box.evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    const send = page.getByRole('button', { name: 'Send' });
    const sb = (await send.boundingBox())!;
    expect(sb.width).toBeGreaterThanOrEqual(44);
    expect(sb.height).toBeGreaterThanOrEqual(44);
    // the toggle's hit area reaches 44 px (its ::before pads the 36 px button)
    const tb = (await page.getByRole('button', { name: /AI mode on/ }).boundingBox())!;
    const hit = await page.evaluate(
      ({ x, y }) => [document.elementFromPoint(x - 21, y)?.closest('.ai-toggle') != null, document.elementFromPoint(x, y + 21)?.closest('.ai-toggle') != null],
      { x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 },
    );
    expect(hit).toEqual([true, true]);
  }

  // 4. follow-up in the same thread (the CLI session is resumed)
  await press(box);
  await box.fill('And what is next?');
  if (touch) await press(page.getByRole('button', { name: 'Send' }));
  else await box.press('Enter');
  await expect(panel.locator('.ask-u')).toHaveCount(2);
  const second = panel.locator('.ask-a').nth(1);
  await expect(second.locator('.ask-text')).toContainText(FOLLOW, { timeout: 30_000 });
  await expect(second).not.toHaveClass(/pending/, { timeout: 30_000 });
  if (touch) expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  // the panel scrolls inside itself; the thread survives a reload of the page
  await page.reload();
  await expect(page.locator('.map[data-ready="1"]')).toBeAttached({ timeout: 120_000 });
  await expect(page.locator('.ask-panel .ask-u')).toHaveCount(2, T);
  await expect(page.locator('.ask-panel .ask-a').nth(1)).toContainText(FOLLOW);
  await expect(bar).toHaveClass(/\bai\b/);
  await shot('thread');

  // 5. close → the thread ends, the bar is a search bar again
  await press(page.getByRole('button', { name: 'Close AI mode' }));
  await expect(page.locator('.ask-panel')).toHaveCount(0);
  await expect(bar).not.toHaveClass(/\bai\b/);
  await expect(page.getByRole('combobox', { name: 'Search or add a thought' })).toBeVisible();
  // AI mode again: a fresh, empty thread
  await press(page.getByRole('button', { name: 'AI mode: ask Atlas' }));
  await expect(bar).toHaveClass(/\bai\b/);
  await expect(page.locator('.ask-panel')).toHaveCount(0);
  await press(page.getByRole('button', { name: /AI mode on/ }));
  await expect(bar).not.toHaveClass(/\bai\b/);
});
