// Screenshot assets/scenes from the viewer on the real GPU.
// Needs the viewer running (pnpm --filter @atlas/world viewer).
// Usage: tsx scripts/shots.ts [filter...]   e.g. ring-campus  spotter  "ring-campus:close:night"
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.OUT ?? join(root, '..', '..', 'docs', 'private', 'p1-assets');
mkdirSync(out, { recursive: true });
const manifest = JSON.parse(readFileSync(join(root, 'assets', 'manifest.json'), 'utf8')) as Record<string, { kind: string }>;
const base = process.env.VIEWER ?? 'http://localhost:5190/viewer/';

type Shot = { key: string; query: string };
const shots: Shot[] = [];
for (const [name, e] of Object.entries(manifest)) {
  if (e.kind === 'scene-piece' && !process.argv.includes(name)) continue;
  for (const view of ['district', 'close']) shots.push({ key: `${name}:${view}:day`, query: `asset=${name}&view=${view}&pal=day` });
  shots.push({ key: `${name}:district:night`, query: `asset=${name}&view=district&pal=night` });
}
for (const s of ['spotter']) {
  for (const [view, pal] of [
    ['flyin', 'day'],
    ['flyin', 'night'],
    ['district', 'day'],
    ['close', 'day'],
    ['flyin', 'golden'],
  ])
    shots.push({ key: `${s}:${view}:${pal}`, query: `scene=${s}&view=${view}&pal=${pal}` });
}

// PREVIEW=1: write the curated preview set as JPEG into packages/world/previews/
const PREVIEWS: [string, string][] = [
  ['ring-campus', 'asset=ring-campus&view=close&pal=day'],
  ['calpoly-campus', 'asset=calpoly-campus&view=close&pal=day'],
  ['stadium-bowl', 'asset=stadium-bowl&view=close&pal=day'],
  ['p-letter', 'asset=p-letter&view=district&pal=day'],
  ['market-hall', 'asset=market-hall&view=close&pal=day'],
  ['spotter', 'scene=spotter&view=flyin&pal=day'],
  ['spotter-garage', 'scene=spotter&view=close&pal=day'],
  ['spotter-night', 'scene=spotter&view=flyin&pal=night'],
];
const filters = process.argv.slice(2);
const selected = filters.length ? shots.filter((s) => filters.some((f) => s.key === f || s.key.startsWith(f + ':'))) : shots;

const browser = await chromium.launch({
  headless: process.env.HEADED ? false : true,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
page.on('console', (m) => {
  if (m.type() === 'error') console.log('console:', m.text());
});
page.on('pageerror', (e) => console.log('pageerror:', e.message));
let gpuLogged = false;
if (process.env.PREVIEW) {
  const dir = join(root, 'previews');
  mkdirSync(dir, { recursive: true });
  for (const [name, query] of PREVIEWS) {
    await page.goto(`${base}?${query}&shot=1`);
    await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true, null, { timeout: 60000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(dir, name + '.jpg'), type: 'jpeg', quality: 86 });
    console.log('preview', name);
  }
  selected.length = 0;
}
for (const s of selected) {
  await page.goto(`${base}?${s.query}&shot=1`);
  await page.waitForFunction(() => (window as unknown as { __ready?: boolean }).__ready === true, null, { timeout: 60000 });
  await page.waitForTimeout(400);
  if (!gpuLogged) {
    gpuLogged = true;
    const gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2')!;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    });
    console.log('GPU:', gpu);
  }
  const file = join(out, s.key.replace(/:/g, '_') + '.png');
  await page.screenshot({ path: file });
  const info = await page.evaluate(() => (window as unknown as { __info: () => unknown }).__info());
  console.log(s.key, JSON.stringify(info));
}
await browser.close();
