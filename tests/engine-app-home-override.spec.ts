import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import type { CredentialRecoveryGroupProjection } from '@kontourai/station-contracts/connection-recovery';
import type { AppHomeProfileStatus } from '@kontourai/station-sdk';
import { expect } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { STATION_CHIP_NAME } from './helpers/station-chrome';

const profile: AppHomeProfileStatus = {
  profileDir: '/station/app-homes/claude',
  exists: true,
  seededFrom: 'empty',
  authState: 'unauthenticated',
  keychainAuthPossible: false,
  usage: { sizeBytes: 2048, entryCount: 3, truncated: false },
};

const RECOVERY_PATH = '/api/connections/agent/claude/credential-recovery';

/** No backup account yet, on an engine that can switch accounts. */
const recovery: CredentialRecoveryGroupProjection = {
  profiles: [],
  group: { profileRefs: [], enrolledProfileRefs: [] },
  policy: { automatic: false },
  application: { capability: 'restart_resume' },
};

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark'] as const) {
    test(`Engine App home reflects the saved connection at ${width} ${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.addInitScript((value) => {
        localStorage.setItem('station:onboarding-setup-dismissed', '1');
        localStorage.setItem('theme', value);
        localStorage.setItem(
          'station-device-settings-v1',
          JSON.stringify({ version: 3, values: { theme: value } }),
        );
      }, theme);
      // Reads this journey does not own go to the runner's isolated Station. A
      // write to it (a sign-in, an import, a snapshot, a clear, a save) fails
      // the test by name; the routes below refuse their own.
      await page.route(
        (url) =>
          /^\/(?:acp|agents|api|config|integrations)(?:\/|$)/.test(
            url.pathname,
          ),
        async (route) => {
          if (route.request().method() === 'GET') return route.fallback();
          return rejectUnexpectedFixtureRequest(route);
        },
      );
      // The first signed-in engine becomes the default for new chats without
      // a click. Only that one automatic pick is expected, never a chosen one.
      await page.route('**/config/new-chat-default', async (route) => {
        const pick = { agent: 'claude', reason: 'first-signed-in' };
        const request = route.request();
        if (
          request.method() !== 'POST' ||
          !isDeepStrictEqual(request.postDataJSON(), pick)
        ) {
          return rejectUnexpectedFixtureRequest(route);
        }
        await route.fulfill({ json: { success: true, data: pick } });
      });
      await page.route('**/api/me/preferences', async (route) => {
        if (route.request().method() !== 'GET') {
          return rejectUnexpectedFixtureRequest(route);
        }
        await route.fulfill({
          json: {
            success: true,
            data: {
              schemaVersion: 1,
              values: { theme },
              revision: `engine-app-home-${theme}`,
            } satisfies AccountPreferencesView,
          },
        });
      });
      let configuredHome = true;
      await page.route('**/api/connections/claude', async (route) => {
        if (route.request().method() !== 'GET') {
          return rejectUnexpectedFixtureRequest(route);
        }
        await route.fulfill({
          json: {
            success: true,
            data: agentConnectionFixture({
              id: 'claude',
              name: 'Claude Code',
              config: {
                useAppHome: true,
                ...(configuredHome ? { configHome: '~/.private-claude' } : {}),
              },
            }),
          },
        });
      });
      await page.route(
        '**/api/connections/agent/claude/app-home',
        async (route) => {
          if (route.request().method() !== 'GET') {
            return rejectUnexpectedFixtureRequest(route);
          }
          await route.fulfill({ json: { success: true, data: profile } });
        },
      );
      // The accounts read fails, as the route answers when Station cannot load
      // it, until the journey repairs it.
      let recoveryRepaired = false;
      await page.route(`**${RECOVERY_PATH}`, async (route) => {
        if (route.request().method() !== 'GET') {
          return rejectUnexpectedFixtureRequest(route);
        }
        await route.fulfill(
          recoveryRepaired
            ? { json: { success: true, data: recovery } }
            : {
                status: 500,
                json: {
                  success: false,
                  error: 'Credential recovery could not be loaded.',
                },
              },
        );
      });

      const openAdvanced = async () => {
        recoveryRepaired = false;
        await page.goto('/customize/engines/claude');
        await page.getByText('Advanced', { exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      };
      const capture = async (state: string) => {
        const name = `engine-app-home-${state}-${width}-${theme}.png`;
        // The chip and the account control name the host's Station and person.
        await page.screenshot({
          path: testInfo.outputPath(name),
          mask: [
            page.getByRole('button', { name: STATION_CHIP_NAME }),
            page.getByRole('button', { name: /^Profile and settings: / }),
          ],
          maskColor: '#808080',
        });
        const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
        if (directory) {
          mkdirSync(directory, { recursive: true });
          copyFileSync(testInfo.outputPath(name), resolve(directory, name));
        }
      };
      const appHome = page.getByRole('checkbox', {
        name: 'Run sessions in a Station-managed app home',
      });
      const snapshot = page.getByRole('button', { name: /Import a snapshot/ });
      const clear = page.getByRole('button', { name: 'Clear this app home' });
      const appHomeSection = page.getByRole('group', {
        name: 'App home',
        exact: true,
      });
      const accounts = appHomeSection.getByRole('region', {
        name: 'Accounts',
        exact: true,
      });
      /** The failed accounts read, then its own Retry once Station answers. */
      const recoverAccounts = async () => {
        const failure = appHomeSection.getByText("Couldn't load accounts", {
          exact: true,
        });
        await expect(failure).toBeVisible();
        await expect(
          appHomeSection.getByText('Try again in a moment.', { exact: true }),
        ).toBeVisible();
        // A failed read never passes for an engine with no accounts.
        await expect(accounts).toHaveCount(0);
        const retry = appHomeSection.getByRole('button', {
          name: 'Retry',
          exact: true,
        });
        await expect(retry).toBeEnabled();

        recoveryRepaired = true;
        const answered = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === RECOVERY_PATH &&
            response.request().method() === 'GET' &&
            response.status() === 200,
        );
        await retry.click();
        await answered;

        await expect(failure).toHaveCount(0);
        await expect(retry).toHaveCount(0);
        await expect(
          accounts.getByRole('heading', { name: 'Accounts', exact: true }),
        ).toBeVisible();
        await expect(
          accounts.getByText('Restart and resume', { exact: true }),
        ).toBeVisible();
        await expect(
          accounts.getByText('None added yet.', { exact: true }),
        ).toBeVisible();
        const automatic = accounts.getByRole('checkbox', {
          name: 'Switch to a backup account when this one hits a usage or rate limit',
        });
        await expect(automatic).toBeEnabled();
        await expect(automatic).not.toBeChecked();
        // The account groups are headings and space, not browser-drawn boxes.
        for (const name of ['Import settings', 'Automatic switching']) {
          await expect(
            accounts.getByRole('group', { name, exact: true }),
          ).toHaveCSS('border-top-width', '0px');
        }
      };

      await openAdvanced();
      await page.getByRole('button', { name: 'Manage Claude Code' }).click();
      const turnOff = page.getByRole('menuitem', {
        name: 'Turn off',
        exact: true,
      });
      await expect(turnOff).toBeVisible();
      await expect(turnOff).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(turnOff).toBeHidden();
      const provider = page.getByRole('combobox', {
        name: 'Provider',
        exact: true,
      });
      await expect(provider.locator('option:checked')).toHaveText(
        'Custom connection settings',
      );
      await expect(appHome).toBeDisabled();
      await expect(appHome).not.toBeChecked();
      await expect(page.getByText(/A custom home is configured/)).toBeVisible();
      await expect(page.getByText(/private-claude/)).toHaveCount(0);
      await expect(snapshot).toHaveCount(0);
      await expect(clear).toBeEnabled();
      await recoverAccounts();
      // Recovering the accounts leaves the configured home as it was.
      await expect(appHome).toBeDisabled();
      await expect(snapshot).toHaveCount(0);
      await expect(clear).toBeEnabled();
      await expect(page.getByText('Loading accounts')).toHaveCount(0);
      await appHome.scrollIntoViewIfNeeded();
      await expect(
        accounts.getByRole('heading', { name: 'Accounts', exact: true }),
      ).toBeInViewport();
      await capture('configured');
      await clear.click();
      const confirmation = page.getByRole('alertdialog', {
        name: 'Clear app home',
      });
      await expect(confirmation).toBeVisible();
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await expect(confirmation).toBeHidden();

      configuredHome = false;
      await openAdvanced();
      await expect(appHome).toBeEnabled();
      await expect(appHome).toBeChecked();
      await expect(snapshot).toBeEnabled();
      await expect(clear).toBeDisabled();
      const include = page.getByRole('checkbox', {
        name: 'Include sign-in credentials',
      });
      await expect(include).not.toBeChecked();
      await expect(
        appHomeSection.getByText(/^Contents: empty · Signed out/),
      ).toBeVisible();
      await include.check();
      await expect(include).toBeChecked();
      await recoverAccounts();
      // The unsent sign-in choice survives the Retry beside it.
      await expect(include).toBeChecked();
      await expect(page.getByText('Loading accounts')).toHaveCount(0);
      await appHome.scrollIntoViewIfNeeded();
      await expect(
        accounts.getByRole('heading', { name: 'Accounts', exact: true }),
      ).toBeInViewport();
      await capture('station-managed');
    });
  }
}
