import { defineConfig, devices } from '@playwright/test';
import { installNodeHttpCompatibility } from './packages/shared/src/node-http-compat.mjs';
import { buildE2EBrowserStorageState } from './tests/helpers/e2e-browser-storage-state';
import { PLAYWRIGHT_DEFAULT_TEST_TIMEOUT_MS } from './tests/helpers/playwright-test-timeout';

installNodeHttpCompatibility();

const baseURL = process.env.PW_BASE_URL || 'http://localhost:3000';
const runnerOwned = process.env.STATION_E2E_RUNNER === '1';
const browserName =
  process.env.STATION_UI_JOURNEY_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const galleryWorkflow =
  process.env.GITHUB_WORKFLOW === 'PR: Gallery' ||
  process.env.GITHUB_WORKFLOW === 'Nightly: Gallery';
const establishedUserStorage = buildE2EBrowserStorageState({
  baseURL,
  establishedUser: process.env.STATION_E2E_ESTABLISHED_USER === '1',
  browserSessionCredential: process.env.STATION_E2E_BROWSER_SESSION_CREDENTIAL,
  operatorCredential: process.env.STATION_E2E_HOST_CREDENTIAL,
  runnerOwned,
});

export default defineConfig({
  testDir: './tests',
  // Each run-e2e-suite invocation supplies an instance-scoped root. The
  // default root preserves direct local Playwright usage.
  outputDir: process.env.STATION_E2E_OUTPUT_DIR || 'test-results',
  timeout: PLAYWRIGHT_DEFAULT_TEST_TIMEOUT_MS,
  use: {
    baseURL,
    // Missing controls should fail independently of a live-provider test's
    // much longer execution budget. Slower actions can opt in explicitly.
    actionTimeout: 15_000,
    headless: true,
    screenshot: 'only-on-failure',
    // Main publishes only counts. Keep traces where a failed run can use them.
    trace:
      process.env.GITHUB_WORKFLOW === 'Main: Browser journeys'
        ? 'off'
        : 'retain-on-failure',
    // A home with no saved theme follows the device (#4407). Specs and
    // captures were written against the dark default; a spec that needs light
    // still saves it or emulates `prefers-color-scheme: light` itself.
    colorScheme: 'dark',
    ...(establishedUserStorage ? { storageState: establishedUserStorage } : {}),
  },
  projects: [
    {
      name: browserName,
      testIgnore: ['**/android/**', 'screenshots.spec.ts'],
      use: {
        browserName,
        ...(browserName === 'webkit' ? { isMobile: true, hasTouch: true } : {}),
      },
    },
    {
      // station#4464: deterministic-rendering Chromium flags scoped to the
      // screenshot/visual-diff bucket ONLY (see tests/screenshots.spec.ts +
      // scripts/screenshot-diff.mjs) — other specs run under the plain
      // 'chromium' project above and must never inherit these launch args.
      // Headless Chromium on this host already renders through a software
      // SwiftShader/Vulkan ANGLE backend by default (measured: `--use-gl=`/
      // `--use-angle=` and `--disable-gpu` all reported the identical
      // `ANGLE (..., Vulkan ... SwiftShader Device ..., SwiftShader driver)`
      // WEBGL_debug_renderer_info string as a no-flag launch), so the GL
      // flags below are a defensive pin against a future Chromium/host
      // default change rather than an observed behavior change here.
      name: 'screenshot',
      testMatch: 'screenshots.spec.ts',
      // Every screen opens a page afresh, and two of 628 were not up after
      // Playwright's 5 seconds (run 52206916314), which leaves the whole
      // capture without a verdict. The Gallery judges how a screen looks, not
      // how fast it comes up.
      expect: { timeout: 15_000 },
      use: {
        browserName: 'chromium',
        // These workflows publish the Gallery, never the Playwright trace.
        // Retaining on failure still records every screen on a passing run.
        trace: galleryWorkflow ? 'off' : 'retain-on-failure',
        launchOptions: {
          args: [
            '--force-color-profile=srgb',
            '--force-device-scale-factor=1',
            '--disable-lcd-text',
            '--font-render-hinting=none',
            '--hide-scrollbars',
            '--disable-partial-raster',
            '--disable-skia-runtime-opts',
            // Keep SVG edge blending on one raster path. Repeated hosted
            // captures otherwise differed by one RGB unit on icon edges.
            '--disable-gpu-rasterization',
            '--use-gl=angle',
            '--use-angle=swiftshader',
          ],
        },
      },
    },
    {
      name: 'android',
      testDir: './tests/android',
      use: {
        ...devices['Pixel 7'],
        browserName: 'chromium',
      },
    },
  ],
});
