// Real WebKit (Safari's engine) with iPhone 13 emulation, sized like the home-screen app (no browser bars: 390x844): run with `npx playwright test -c playwright.webkit.config.ts`.
import { defineConfig, devices } from '@playwright/test';
import base from './playwright.config';

export default defineConfig({
  ...base,
  projects: [{ name: 'webkit-iphone', testMatch: /webkit-iphone\.spec/, use: { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } } }],
});
