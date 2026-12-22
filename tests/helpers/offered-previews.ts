import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { DEVICE_SETTINGS_REGISTRY } from '@kontourai/station-contracts/device-settings';
import { expect, type Page } from '@playwright/test';
import type { AuthenticatedE2ERequest } from './authenticated-request';
import { resolveE2EApiBase } from './e2e-target';
import { writePreviewFixture } from './preview-write';

const preferencesPath = '/api/me/preferences';

export async function withOfferedPreviews(
  operator: AuthenticatedE2ERequest,
  page: Page,
  check: () => Promise<void>,
) {
  expect(process.env.STATION_E2E_RUNNER).toBe('1');
  expect(process.env.STATION_E2E_HOME).toBeTruthy();
  const url = `${resolveE2EApiBase()}/api/feature-previews`;
  type Preview = {
    id: string;
    enabled: boolean;
    transitional?: boolean;
    graduated?: boolean;
  };
  const read = async (): Promise<Preview[]> => {
    const response = await operator.get(url);
    expect(response.ok()).toBe(true);
    return (await response.json()).data.filter(
      (item: Preview) => !item.transitional && !item.graduated,
    );
  };
  const set = async (id: string, enabled: boolean) => {
    const response = await writePreviewFixture(() =>
      operator.put(`${url}/${id}`, { data: { enabled } }),
    );
    expect(response.ok(), id).toBe(true);
  };
  const offered = await read();
  expect(offered.length).toBeGreaterThan(0);
  const preferencesUrl = `${resolveE2EApiBase()}${preferencesPath}`;
  const preferences = await operator.get(preferencesUrl);
  expect(preferences.ok()).toBe(true);
  const { data: original }: { data: AccountPreferencesView } =
    await preferences.json();
  const changed: string[] = [];
  try {
    for (const preview of offered) {
      if (preview.enabled) continue;
      changed.push(preview.id);
      await set(preview.id, true);
    }
    const enabled = await read();
    expect(enabled.filter((item) => !item.enabled)).toEqual([]);
    expect(enabled.map((item) => item.id).sort()).toEqual(
      offered.map((item) => item.id).sort(),
    );
    await enableDevicePreviews(page, enabled.length);
    await check();
  } finally {
    const failures: unknown[] = [];
    for (const id of changed.reverse()) {
      try {
        await set(id, false);
      } catch (error) {
        failures.push(error);
      }
    }
    expect.soft(failures, 'Could not restore Station previews').toEqual([]);
    const restored = await writePreviewFixture(() =>
      operator.patch(preferencesUrl, {
        data: {
          developerToolsEnabled: original.values.developerToolsEnabled ?? null,
        },
      }),
    );
    expect(restored.ok()).toBe(true);
    expect((await restored.json()).data.values.developerToolsEnabled).toBe(
      original.values.developerToolsEnabled,
    );
    expect(await read()).toEqual(offered);
  }
}

async function enableDeveloperTools(page: Page) {
  const master = page.getByRole('switch', {
    name: 'Enable developer tools',
    exact: true,
  });
  await expect(master).toBeVisible();
  if (await master.isChecked()) return;
  const [saved] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' &&
        new URL(response.url()).pathname === preferencesPath &&
        response.request().postDataJSON()?.developerToolsEnabled === true,
    ),
    master.click(),
  ]);
  expect(saved.ok()).toBe(true);
  expect((await saved.json()).data.values.developerToolsEnabled).toBe(true);
}

async function enableDevicePreviews(page: Page, previewCount: number) {
  const [catalog] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === '/api/feature-previews',
    ),
    page.goto('/settings?view=feature-previews'),
  ]);
  expect(catalog.ok()).toBe(true);
  expect(await catalog.finished()).toBeNull();
  await expect(
    page.locator('#section-feature-previews [role=switch][aria-checked=true]'),
  ).toHaveCount(previewCount);
  await page.goto('/settings?view=developer-tools');
  await enableDeveloperTools(page);
  const section = page.locator('#section-developer-tools');
  const previews = DEVICE_SETTINGS_REGISTRY.filter(({ key }) =>
    /^experimental.+Enabled$/.test(key),
  );
  expect(previews.length).toBeGreaterThan(0);
  const switches = previews.map(({ label }) =>
    section.getByRole('switch', { name: label, exact: true }),
  );
  await expect(section.getByRole('switch')).toHaveCount(switches.length + 1);
  for (const control of switches) {
    if (!(await control.isChecked())) await control.click();
    await expect(control).toBeChecked();
  }
  await page.reload();
  await expect(
    section.getByRole('switch', {
      name: 'Enable developer tools',
      exact: true,
    }),
  ).toBeChecked();
  for (const control of switches) await expect(control).toBeChecked();
  console.log(
    `Verified ${previewCount} Station previews and ${switches.length} device previews`,
  );
}
