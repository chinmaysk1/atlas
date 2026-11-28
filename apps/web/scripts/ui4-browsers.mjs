// Headed browsers for UI4 shots/perf on this PC's GPU, immune to being covered or unfocused (the user
// keeps working while they run). Input is always Playwright's synthetic events, never real OS input.
import { chromium, firefox } from '@playwright/test';

export const FIREFOX_PREFS = {
  'webgl.force-enabled': true,
  'webgl.sanitize-unmasked-renderer': false,
  'gfx.webrender.all': true,
  'layers.acceleration.force-enabled': true,
  'widget.windows.window_occlusion_tracking.enabled': false,
  'dom.min_background_timeout_value': 4,
  'dom.timeout.enable_budget_timer_throttling': false,
};

export const CHROMIUM_ARGS = [
  '--use-angle=d3d11',
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--force_high_performance_gpu',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
];

// ATLAS_LOW_POWER=1: Chromium on the integrated GPU (Firefox follows its exe's Windows GPU preference)
const LOW = !!process.env.ATLAS_LOW_POWER;
const chromiumArgs = () => (LOW ? CHROMIUM_ARGS.map((a) => (a === '--force_high_performance_gpu' ? '--force_low_power_gpu' : a)) : CHROMIUM_ARGS);

export const launch = (name, headless = false) => (name === 'firefox' ? firefox.launch({ headless, firefoxUserPrefs: FIREFOX_PREFS }) : chromium.launch({ headless, args: chromiumArgs() }));
