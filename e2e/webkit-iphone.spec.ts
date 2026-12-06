// The user's iPhone, on Safari's own engine (WebKit) with touch: the real tap path, end to end.
// A haptic on iOS = the user's tap toggling a hidden <input switch>; so every tap below must flip its switch.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { openMap, settle, T } from './place-drag';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;
test.setTimeout(300_000);

/** Taps the control like a finger and reports whether its hidden switch flipped. */
async function tapFlips(page: Page, loc: Locator): Promise<{ found: boolean; flipped: boolean }> {
  await expect(loc).toBeVisible(T);
  const h = await loc.elementHandle();
  const read = () =>
    page.evaluate((el) => {
      const i = (el as HTMLElement).querySelector<HTMLInputElement>('input[switch]') ?? (el as HTMLElement).closest('label')?.querySelector<HTMLInputElement>('input[switch]');
      return i ? i.checked : null;
    }, h);
  const before = await read();
  await loc.tap();
  await page.waitForTimeout(250);
  const after = await read().catch(() => null);
  return { found: before !== null, flipped: before !== null && after !== null && before !== after };
}

async function fly(page: Page, name: string) {
  await page.evaluate((n) => {
    const w = (window as A).__atlas;
    const id = [...w.placed.values()].find((p: A) => p.e.name === n)?.e.id;
    w.flyTo(id, 400);
  }, name);
  await settle(page);
}

test('iPhone on WebKit: bottom sheet opens from a row, and taps flip their hidden switch', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const posted: { status: number; body: string }[] = [];
  page.on('response', async (r) => {
    if (r.url().includes('/api/debug/taps')) posted.push({ status: r.status(), body: (r.request().postData() ?? '').slice(0, 300) });
  });
  await openMap(page);
  const report: Record<string, unknown> = {};

  report['zoom +'] = await tapFlips(page, page.locator('.zoom button').first());
  report['zoom -'] = await tapFlips(page, page.locator('.zoom button').last());

  await fly(page, 'Projects');
  const sh = page.locator('.msheet:visible').first();
  await expect(sh).toBeVisible(T);
  const row = sh.locator('.sh-row').first();
  await expect(row).toBeVisible(T);
  await row.locator('.sh-tt').tap();
  await page.waitForTimeout(800);
  const ns = page.locator('.nsheet');
  report['note sheet'] = await ns.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return { cls: el.className, snap: el.getAttribute('data-snap'), vis: cs.visibility, display: cs.display, top: Math.round(r.top), h: Math.round(r.height), innerH: innerHeight, transform: cs.transform };
  }).catch((e) => `missing: ${e}`);
  await page.screenshot({ path: 'test-results/webkit-note.png' });

  const label = page.locator('.labels .lbl:not(.hide)').first();
  if (await label.count()) report['place label'] = await tapFlips(page, label);

  await page.waitForTimeout(4000); // the tap recorder posts every 3 s
  report.tapLog = posted;
  report.errors = errors;
  console.log('REPORT ' + JSON.stringify(report, null, 1));
});
