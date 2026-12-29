import {
  DOCKER_REPAIRS_ON_WINDOWS,
  type IsolatedRepairStop,
} from '@kontourai/station-contracts/isolated-repair';
import type { Page, Route } from '@playwright/test';

/**
 * A repair that cannot work or did not, for the page only: both need a Windows
 * computer or a repair that failed. The Station answers for real, and its
 * answer is altered on its way to the page. That Station writes both is proven
 * by its server tests. Each returns how to end it.
 */
export async function repairsCannotWorkHere(
  page: Page,
): Promise<() => Promise<void>> {
  const url = '**/api/feature-previews';
  const answer = async (route: Route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        data: body.data.map((preview: { id: string }) =>
          preview.id === 'isolated-github-repairs'
            ? { ...preview, unavailable: DOCKER_REPAIRS_ON_WINDOWS }
            : preview,
        ),
      },
    });
  };
  await page.route(url, answer);
  return () => page.unroute(url, answer);
}

export async function repairOfTaskStopped(
  page: Page,
  taskId: string,
): Promise<() => Promise<void>> {
  const url = `**/api/tasks/${taskId}/graph`;
  const stop: IsolatedRepairStop = {
    ran: false,
    reason: 'docker',
    detail:
      'Cannot connect to the Docker daemon at … Is the docker daemon running?',
    at: new Date().toISOString(),
  };
  const answer = async (route: Route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.data.task, { status: 'blocked', repairStop: stop });
    await route.fulfill({ response, json: body });
  };
  await page.route(url, answer);
  return () => page.unroute(url, answer);
}
