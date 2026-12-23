import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import type { Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest } from './fixture-audit';

type DeveloperPreview =
  | 'experimentalFlowEnabled'
  | 'experimentalReadinessEnabled'
  | 'experimentalSheetGesturesEnabled'
  | 'experimentalTrustEnabled';

export async function seedDeveloperPreview(
  page: Page,
  ...previews: DeveloperPreview[]
) {
  await page.addInitScript((keys) => {
    localStorage.setItem(
      'station-device-settings-v1',
      JSON.stringify({
        version: 2,
        values: {
          developerToolsEnabled: true,
          ...Object.fromEntries(keys.map((key) => [key, true])),
        },
      }),
    );
  }, previews);
  await page.route('**/api/me/preferences', (route) => {
    if (route.request().method() !== 'GET')
      return rejectUnexpectedFixtureRequest(route);
    const preferences: AccountPreferencesView = {
      schemaVersion: 1,
      values: { developerToolsEnabled: true },
      revision: 'developer-preview-fixture',
    };
    return route.fulfill({ json: { success: true, data: preferences } });
  });
}
