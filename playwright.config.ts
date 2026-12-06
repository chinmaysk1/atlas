import { defineConfig, devices } from '@playwright/test';

// ATLAS_E2E_PORT / ATLAS_E2E_PG_PORT / ATLAS_E2E_DATA let a second stack run beside the default one.
const port = process.env.ATLAS_E2E_PORT ?? '4173';

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    // a click on a selector that no longer matches fails in 30 s instead of hanging until the test timeout
    actionTimeout: 30_000,
    screenshot: 'only-on-failure',
    // ATLAS_E2E_GPU=1 uses the machine's GPU (much faster than software GL on a dev box)
    launchOptions: process.env.ATLAS_E2E_GPU ? { args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--force_high_performance_gpu'] } : {},
  },
  webServer: {
    command: 'pnpm exec tsx e2e/start-stack.ts',
    url: `http://localhost:${port}/api/health`,
    timeout: 120_000,
    reuseExistingServer: false,
  },
  projects: [
    { name: 'desktop', testIgnore: /(gate|webkit-iphone)\.spec/, use: { viewport: { width: 1440, height: 900 } } },
    // UI4: the user's browser. Desktop Firefox for the world specs (GPU prefs as in apps/web/scripts/ui4-browsers.mjs)
    {
      name: 'firefox',
      testMatch: /(ui(4-(world|panels)|5|6|6-api|6b)|locations|approve-size|raised-island)\.spec/,
      use: {
        browserName: 'firefox',
        viewport: { width: 1440, height: 900 },
        launchOptions: {
          firefoxUserPrefs: { 'webgl.force-enabled': true, 'gfx.webrender.all': true, 'widget.windows.window_occlusion_tracking.enabled': false, 'dom.min_background_timeout_value': 4, 'dom.timeout.enable_budget_timer_throttling': false },
        },
      },
    },
    { name: 'phone', testIgnore: /(gate|webkit-iphone)\.spec/, use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true } },
    // the P2 gate opens its own desktop and phone contexts side by side
    { name: 'gate', testMatch: /gate\.spec/ },
    // the user's iPhone (home-screen web app): Chromium with iPhone emulation, real touch input through CDP
    {
      name: 'iphone',
      testMatch: /(iphone|raised-island)\.spec/,
      testIgnore: /webkit-iphone\.spec/, // Safari's engine: playwright.webkit.config.ts
      use: { ...devices['iPhone 13'], browserName: 'chromium', defaultBrowserType: 'chromium' },
    },
  ],
});
