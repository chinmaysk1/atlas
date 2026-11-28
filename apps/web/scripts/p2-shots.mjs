// P2 screenshots at desktop 1440x900 and phone 390x844 from the PRODUCTION build behind the real server
// (signed in, real GPU). Start the stack first, e.g.:
//   ATLAS_E2E_PORT=4174 ATLAS_E2E_PG_PORT=54340 ATLAS_E2E_DATA=<dir> pnpm exec tsx e2e/start-stack.ts
//   ATLAS_E2E_DATA=<dir> node apps/web/scripts/p2-shots.mjs [--url http://localhost:4174] [--out docs/private/p2]
// Any page error is printed and makes the run exit non-zero.
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const arg = (k, d) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const BASE = arg('--url', 'http://localhost:4174');
const OUT = arg('--out', 'docs/private/p2');
const DATA = process.env.ATLAS_E2E_DATA ?? join(tmpdir(), 'atlas-e2e-data');
const USER = 'tester', PASS = 'a long test password';
mkdirSync(OUT, { recursive: true });

const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true },
};
const browser = await chromium.launch({ headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] });
let failed = false;

async function signIn(page) {
  await page.goto(BASE + '/?atlasdebug');
  await page.waitForSelector('.map, form', { timeout: 30000 });
  if (await page.locator('.map').count()) return;
  if (await page.getByRole('heading', { name: 'Create your account' }).isVisible()) {
    await page.getByLabel('Setup code').fill(readFileSync(join(DATA, 'setup-code.txt'), 'utf8').trim());
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password', { exact: true }).fill(PASS);
    await page.getByLabel('Confirm password').fill(PASS);
    await page.getByRole('button', { name: 'Create account' }).click();
  } else {
    await page.getByLabel('Username').fill(USER);
    await page.getByLabel('Password').fill(PASS);
    await page.getByRole('button', { name: 'Sign in' }).click();
  }
}

for (const [name, opts] of Object.entries(SIZES)) {
  const ctx = await browser.newContext({ ...opts, baseURL: BASE });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    failed = true;
    console.log(`  [${name}] pageerror:`, e.message);
  });
  const shot = async (n) => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(OUT, `${name}-${n}.png`) });
    console.log('  shot', `${name}-${n}`);
  };
  const bar = page.getByLabel('Search or add a thought');
  await signIn(page);
  await page.waitForSelector('.map[data-ready="1"]', { timeout: 90000 });
  await page.waitForTimeout(3500);
  await shot('01-region');

  // search results (with the highlighted row lighting up its place)
  await bar.fill('spot');
  await page.waitForTimeout(900);
  await shot('02-search');
  await page.keyboard.press('Enter');
  await bar.blur();
  await page.waitForTimeout(4500);
  await shot('03-place');

  // the card: read, edit with autosave, history
  await page.evaluate(() => document.querySelector('.pin.pin-note:not(.off)')?.click());
  await page.waitForTimeout(900);
  await shot('04-card');
  await page.locator('.pcard .pc-read').click();
  await page.locator('.pcard .pc-edit textarea').fill('Try left and right callouts with two cars alongside.\n- check the clear call\n- **timing** matters');
  await page.waitForTimeout(300);
  await shot('05-card-saving');
  await page.waitForTimeout(1600);
  await shot('06-card-saved');
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'History' }).click();
  await page.waitForTimeout(800);
  await shot('07-history');
  await page.getByRole('button', { name: 'History' }).click();

  // add a thought: the add card with type chips, home + alternates, links
  await page.mouse.click(opts.viewport.width - 100, opts.viewport.height - 160);
  await bar.fill('Blind-test the new voice clips on Friday');
  await page.waitForTimeout(900);
  await shot('08-add-search');
  await page.keyboard.press('ArrowDown');
  const adds = page.locator('.sdrop .sr.add');
  if (await adds.count()) await adds.click();
  await page.waitForSelector('.addcard', { timeout: 10000 });
  await page.waitForTimeout(1200);
  await shot('09-add-card');
  await page.getByRole('radio', { name: 'Task' }).click();
  await page.waitForTimeout(900);
  await page.getByRole('dialog', { name: 'Add a thought' }).getByRole('button', { name: 'Add', exact: true }).click();
  await page.waitForTimeout(5000);
  await shot('10-added');

  // tray: suggestions, then activity
  await page.getByRole('button', { name: 'Suggestions and activity' }).click();
  await page.waitForTimeout(900);
  await shot('11-tray-suggestions');
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await page.waitForTimeout(700);
  await shot('12-tray-activity');
  await page.keyboard.press('Escape');
  await page.mouse.click(opts.viewport.width / 2, opts.viewport.height - 40);

  // settings: palette, accents, place view, password, devices
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.waitForTimeout(900);
  await shot('13-settings');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.waitForTimeout(300);
  await shot('14-settings-password');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'New token' }).click();
  await page.getByLabel('Token name').fill('Claude Code');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.waitForSelector('[data-testid="token-secret"]');
  await page.getByRole('button', { name: 'Setup' }).click();
  await page.waitForTimeout(700);
  await page.locator('.settings .panel').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await shot('14b-settings-tokens');
  await page.getByTestId('token-row').getByRole('button', { name: /Revoke/ }).click(); // keep the stack clean for the next size
  await page.locator('.settings .panel').evaluate((el) => el.scrollTo(0, 0));
  await page.getByRole('button', { name: /^Night$/ }).click();
  await page.waitForTimeout(1500);
  await shot('15-night');
  await page.getByRole('button', { name: /^Day$/ }).click(); // settings live on the server: put the look back
  await page.waitForTimeout(800);
  await ctx.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
