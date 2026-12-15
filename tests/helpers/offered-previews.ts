import type { AccountPreferencesView } from '@kontourai/station-contracts/account-preferences';
import { expect, type Page } from '@playwright/test';
import type { AuthenticatedE2ERequest } from './authenticated-request';
import { resolveE2EApiBase } from './e2e-target';

const preferencesPath = '/api/me/preferences';

export async function withOfferedPreviews(
  operator: AuthenticatedE2ERequest,
  page: Page,
  check: () => Promise<void>,
) {
  expect(process.env.STATION_E2E_RUNNER).toBe('1');
  expect(process.env.STATION_E2E_HOME).toBeTruthy();
  const url = `${resolveE2EApiBase()}/api/feature-previews`;
  type Preview = { id: string; enabled: boolean; transitional?: boolean };
  const read = async (): Promise<Preview[]> => {
    const response = await operator.get(url);
    expect(response.ok()).toBe(true);
    return (await response.json()).data.filter(
      (item: Preview) => !item.transitional,
    );
  };
  const set = async (id: string, enabled: boolean) => {
    const response = await operator.put(`${url}/${id}`, { data: { enabled } });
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
    const restored = await operator.patch(preferencesUrl, {
      data: {
        developerToolsEnabled: original.values.developerToolsEnabled ?? null,
      },
    });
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
  await page.goto('/settings?view=feature-previews');
  await expect(
    page.locator('#section-feature-previews [role=switch][aria-checked=true]'),
  ).toHaveCount(previewCount);
  await page.goto('/settings?view=developer-tools');
  const switches = page.locator('#section-developer-tools').getByRole('switch');
  await enableDeveloperTools(page);
  const device = page
    .locator('.settings__experimental-features')
    .getByRole('switch');
  await expect(device.first()).toBeVisible();
  const count = await device.count();
  for (const control of await device.all()) {
    if (!(await control.isChecked())) await control.click();
    await expect(control).toBeChecked();
  }
  await page.reload();
  await expect(switches).toHaveCount(count + 1);
  for (const control of await switches.all())
    await expect(control).toBeChecked();
  console.log(
    `Verified ${previewCount} Station previews and ${count} device previews`,
  );
}
