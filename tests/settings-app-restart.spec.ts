/**
 * In the app, Settings says Project sharing cannot restart Station yet.
 *
 * The sentence is public Settings copy. The runtime marker is set before the
 * page loads so the row takes the app path; the rest of Settings is not
 * asserted. Stand-in data keeps the row off, with no person and no address.
 */
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

const APP_SENTENCE =
  'Not possible in the app yet. A Station installed as a service can do it.';
const BROWSER_SENTENCE =
  'Station can’t restart itself here. Start it with station start or as a service first.';
const ROW = 'Project sharing with local accounts';

const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'computer', width: 1440, height: 900 },
] as const;
const THEMES = ['light', 'dark'] as const;

async function installAppMarker(page: Page) {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (data: unknown) => void>();
    let nextCallback = 0;
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {
        invoke: async () => ({}),
        transformCallback(callback: (data: unknown) => void) {
          nextCallback += 1;
          callbacks.set(nextCallback, callback);
          return nextCallback;
        },
        unregisterCallback(id: number) {
          callbacks.delete(id);
        },
        metadata: {
          currentWindow: { label: 'main' },
          currentWebview: { windowLabel: 'main', label: 'main' },
        },
      },
    });
  });
}

async function standInSettings(page: Page) {
  await page.route('**/api/feature-previews', async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: [
          {
            id: 'project-sharing-setting',
            label: 'Project sharing',
            description: 'Stand-in preview for the Settings row.',
            enabled: true,
          },
        ],
      },
    });
  });
  await page.route('**/api/operator/account-sharing', async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: {
        success: true,
        data: {
          source: 'setting',
          lockedBy: [],
          active: {
            projectSharing: false,
            localAccounts: false,
            externalProvider: false,
          },
          stored: { enabled: false },
          origins: [],
          restart: 'unavailable',
        },
      },
    });
  });
  await page.route('**/api/operator/accounts', async (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    return route.fulfill({
      json: { success: true, data: { kind: 'none' } },
    });
  });
}

test('the app restart sentence stays on the Settings row', async ({
  page,
}, testInfo) => {
  await installAppMarker(page);
  await standInSettings(page);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/settings?view=system&highlight=project-sharing');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      const row = page.getByRole('switch', { name: new RegExp(`^${ROW}`) });
      await expect(row).toBeVisible();
      await expect(row).toBeDisabled();
      await expect(page.getByText(APP_SENTENCE, { exact: true })).toBeVisible();
      await expect(page.getByText(BROWSER_SENTENCE)).toHaveCount(0);
      await expect(
        page.getByRole('group', { name: 'Sign-in address' }),
      ).toHaveCount(0);

      await page.locator('.account-sharing').screenshot({
        path: testInfo.outputPath(`${viewport.name}-${theme}.png`),
      });
    }
  }
});
