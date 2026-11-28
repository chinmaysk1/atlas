import { defineConfig } from '@playwright/test';

// ATLAS_E2E_PORT / ATLAS_E2E_PG_PORT / ATLAS_E2E_DATA let a second stack run beside the default one.
const port = process.env.ATLAS_E2E_PORT ?? '4173';

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://localhost:${port}`,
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
    { name: 'desktop', testIgnore: /gate\.spec/, use: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', testIgnore: /gate\.spec/, use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true } },
    // the P2 gate opens its own desktop and phone contexts side by side
    { name: 'gate', testMatch: /gate\.spec/ },
  ],
});
