import { expect } from '@playwright/test';
import type { AuthenticatedE2ERequest } from './authenticated-request';
import { resolveE2EApiBase } from './e2e-target';

export async function withOfferedPreviews(
  operator: AuthenticatedE2ERequest,
  check: (count: number) => Promise<void>,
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
    await check(enabled.length);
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
    expect(await read()).toEqual(offered);
  }
}
