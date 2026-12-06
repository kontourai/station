// @vitest-environment jsdom

/**
 * Settings' Pairing section points at the Station page with one inline link,
 * "Open the Station page". On a phone that link is a full 44px touch target:
 * measured in a real Chromium against the real cascade (`index.css`, then the
 * link's, the rows' and the Settings stylesheets), at phone widths and a
 * desktop width, in both themes. The markup is the real section's.
 */

import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { cleanup, render } from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  assertNoImportsSurvive,
  chromiumIsInstalled,
  chromiumRequired,
  resolveCssImports,
} from '../../../../../tests/helpers/css-cascade-fixture';
import { MIN_TOUCH_TARGET_PX } from '../../../../../tests/helpers/touch-target';

vi.mock('../../../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../../../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ isMobile: false, isTauri: false }),
}));
vi.mock('../LanDiscoveryControl', () => ({
  LanDiscoveryControl: () => null,
}));
vi.mock('../OwnAccessTokensPanel', () => ({
  OwnAccessTokensPanel: () => null,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://127.0.0.1:43141' }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
}));

import { PairingSection } from '../PairingSection';

const REPO_ROOT = resolve(import.meta.dirname, '../../../../..');
const css = [
  '../../../index.css',
  '../../../components/InlineLink.css',
  '../../page-layout.css',
  '../../SettingsView.css',
]
  .map((path) => resolveCssImports(resolve(import.meta.dirname, path)))
  .join('\n');
assertNoImportsSurvive(css);

const chromiumAvailable = chromiumIsInstalled(REPO_ROOT);

test.skipIf(chromiumAvailable || !chromiumRequired())(
  'Chromium is installed where this lane requires it',
  () => {
    throw new Error(
      'This lane requires Chromium (STATION_REQUIRE_CHROMIUM=1 or a real PLAYWRIGHT_BROWSERS_PATH), but none is installed.',
    );
  },
);

describe.skipIf(!chromiumAvailable)('the Station page link', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;

  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  afterEach(() => cleanup());

  test.each([
    { theme: 'dark', viewport: { width: 320, height: 640 } },
    { theme: 'dark', viewport: { width: 390, height: 844 } },
    { theme: 'light', viewport: { width: 390, height: 844 } },
    { theme: 'dark', viewport: { width: 412, height: 915 } },
    { theme: 'light', viewport: { width: 1440, height: 900 } },
  ] as const)(
    '"Open the Station page" is a 44px target ($theme, $viewport.width px)',
    async ({ theme, viewport }) => {
      const { container } = render(<PairingSection />);
      const page = await browser.newPage({ viewport });
      try {
        await page.setContent(
          `<!doctype html><html data-theme="${theme}"><head><style>${css}</style></head><body style="margin:0">` +
            `<div class="settings">${container.innerHTML}</div></body></html>`,
        );
        const link = page.getByRole('link', { name: 'Open the Station page' });
        const box = await link.boundingBox();
        if (!box) throw new Error('link not rendered');
        expect(box.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(box.width).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        // The box is the link's own: its centre hits it, not a sibling.
        expect(
          await link.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return element.contains(
              document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2,
              ),
            );
          }),
        ).toBe(true);
        // It stays inside the viewport at this width.
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 0.5);
        const evidence = process.env.STATION_UI_EVIDENCE_DIR;
        if (evidence)
          await page.locator('#station-page').screenshot({
            path: `${evidence}/pairing-station-link-${theme}-${viewport.width}.png`,
          });
      } finally {
        await page.close();
      }
    },
    120_000,
  );
});
