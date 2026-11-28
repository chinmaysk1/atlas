// Renders the app icons (public/icon-*.png, apple-touch-icon.png) from one SVG with Playwright's Chromium.
//   node apps/web/scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const OUT = join(import.meta.dirname, '..', 'public');
// Same mark as the app logo: a blue tile with a white arrow. `pad` leaves room for maskable icons.
const svg = (size, { round, pad }) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="${round ? 7.2 : 0}" fill="#0a84ff"/>
  <g transform="translate(16 16) scale(${pad}) translate(-16 -16)"><path d="M23 9 9.5 14.6l5.4 2.5 2.5 5.4z" fill="#fff"/></g>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage();
const jobs = [
  ['icon-192.png', 192, { round: true, pad: 1 }],
  ['icon-512.png', 512, { round: true, pad: 1 }],
  ['icon-maskable-512.png', 512, { round: false, pad: 0.8 }],
  ['apple-touch-icon.png', 180, { round: false, pad: 0.9 }],
];
for (const [name, size, o] of jobs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0;background:transparent">${svg(size, o)}</body>`);
  writeFileSync(join(OUT, name), await page.screenshot({ omitBackground: true }));
  console.log('wrote', name);
}
await browser.close();
