import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import {
  WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
  WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-coding-panels';
import {
  WORKSPACE_PLAN_PANE_DESCRIPTOR_ID,
  WORKSPACE_READINESS_PANE_DESCRIPTOR_ID,
} from '@kontourai/station-contracts/workspace-evidence-panels';
import type { Page } from '@playwright/test';
import { rejectUnexpectedFixtureRequest } from './fixture-audit';
import { CODING_LAYOUT } from './orchestration';

// The former built-in Coding layout redirects to the Project. A declared
// stack keeps the selected conversation and its evidence in the same host.
export async function seedReviewStack(page: Page) {
  const layout = {
    ...CODING_LAYOUT,
    type: 'review',
    name: 'Review',
    primary: 'chat',
    presentation: 'stack',
    drillIns: [
      WORKSPACE_CODING_FILE_BROWSER_PANE_DESCRIPTOR_ID,
      WORKSPACE_CODING_TERMINAL_PANE_DESCRIPTOR_ID,
      WORKSPACE_PLAN_PANE_DESCRIPTOR_ID,
      WORKSPACE_READINESS_PANE_DESCRIPTOR_ID,
    ],
  };
  for (const [path, data] of [
    ['layouts', [layout]],
    ['layouts/code', layout],
  ] as const) {
    await page.route(`**/api/projects/dev/${path}`, (route) => {
      if (route.request().method() !== 'GET')
        return rejectUnexpectedFixtureRequest(route);
      return route.fulfill({ json: { success: true, data } });
    });
  }
}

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
