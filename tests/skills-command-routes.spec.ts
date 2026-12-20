import type { Page } from '@playwright/test';
import type { AuthenticatedE2ERequest } from './helpers/authenticated-request';
import { expect, test } from './helpers/authenticated-request';

/**
 * What happens to the app once a skill is runnable as a slash command, driven
 * against the REAL skills API.
 *
 * archive#3736: enabling the first command skill took out every route with
 * React error #185. `tests/skills.spec.ts` performs the same toggle and stays
 * green throughout, because it mocks both `**` + `/api/system/skills` and
 * `**` + `/api/skills**` — the registrar never saw a command skill, so the
 * loop it triggers never ran. Nothing here is mocked.
 *
 * `skills-command-surface` owns the composer and the refused command word.
 * What it cannot see is the rest of the app: the loop took out every ROUTE,
 * which is what this covers, desktop and at 390x844.
 */

const SKILL_NAME = 'e2e-command-route-probe';

async function createCommandSkill(request: AuthenticatedE2ERequest) {
  const created = await request.post('/api/skills/local', {
    data: {
      name: SKILL_NAME,
      description: 'Probe for the command-skill route regression.',
      body: 'Probe body.',
    },
  });
  expect(created.ok()).toBe(true);
  const enabled = await request.put(`/api/skills/${SKILL_NAME}`, {
    data: {
      description: 'Probe for the command-skill route regression.',
      body: 'Probe body.',
      command: { enabled: true, global: true },
    },
  });
  expect(enabled.ok()).toBe(true);
}

// The frame title survives a route error. Check the view underneath it
// and the real command Skill that the legacy guidance link should select.
function commandRoutes(page: Page) {
  return [
    {
      path: '/agents',
      view: page.getByRole('region', { name: 'Ready-made', exact: true }),
    },
    {
      path: '/customize/engines',
      view: page.getByRole('button', { name: 'Add engine', exact: true }),
    },
    {
      path: '/guidance?tab=commands',
      view: page.getByRole('button', { name: SKILL_NAME, exact: true }),
    },
  ];
}

async function checkCommandRoutes(
  page: Page,
  request: AuthenticatedE2ERequest,
) {
  test.setTimeout(90_000);
  await createCommandSkill(request);
  try {
    const boundary = page.getByText('This view stopped working.');
    for (const { path, view } of commandRoutes(page)) {
      await page.goto(path);
      await expect(boundary.first().or(view)).toBeVisible({ timeout: 20_000 });
      await expect(boundary).toHaveCount(0);
      await expect(view).toBeVisible();
      if (path === '/guidance?tab=commands') {
        await expect(page).toHaveURL(/\/skills\?filter=command$/);
        await expect(view).toHaveAccessibleDescription(
          new RegExp(`/${SKILL_NAME}`),
        );
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    }
  } finally {
    const removed = await request.delete(`/api/skills/${SKILL_NAME}`);
    expect(removed.ok()).toBe(true);
  }
}

test.describe('a skill runnable as a slash command', () => {
  test('leaves every route working (station#3736)', async ({
    page,
    authenticatedRequest,
  }) => {
    await checkCommandRoutes(page, authenticatedRequest);
  });
});

test.describe('a skill runnable as a slash command, on a phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test('leaves every route working (station#3736)', async ({
    page,
    authenticatedRequest,
  }) => {
    await checkCommandRoutes(page, authenticatedRequest);
  });
});
