/**
 * In the app, Settings says Project sharing cannot restart Station yet.
 *
 * The sentence is public Settings copy. The browser connects first. The marker
 * is then set before opening Settings so the row takes the app path. Stand-in data keeps the row off, with no person and no address.
 */
import { expect, type Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { openHeaderSettings } from './helpers/orchestration';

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
  // Keep the paired browser transport. Only the Settings consent surface
  // sees the app marker. This check never starts a native connection.
  await page.evaluate(() => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {},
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
  await standInSettings(page);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');
      await expect(page.getByRole('main')).toBeVisible();
      await installAppMarker(page);
      await openHeaderSettings(page);
      if (viewport.name === 'phone')
        await page
          .getByRole('combobox', { name: 'Settings section' })
          .selectOption({ label: 'Advanced' });
      else
        await page.getByRole('link', { name: 'Advanced', exact: true }).click();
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
