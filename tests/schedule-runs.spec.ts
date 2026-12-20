import { copyFile } from 'node:fs/promises';
import { expect } from '@playwright/test';
import { installE2EMockedStationConnection } from './helpers/current-station-contract';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { STATUS_READY } from './helpers/orchestration';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

const runId = 'schedule:built-in:daily-report:log-1';
const outputRef = {
  source: 'schedule',
  providerId: 'built-in',
  runId,
  artifactId: 'log-1',
  kind: 'text',
};

/**
 * Wait for the Chat dock to finish loading before pressing a control on the
 * page. While the dock's module loads, the shell reserves a taller dock
 * (RegionShells.tsx's "Loading Chat" skeleton, 178px) and then collapses it to
 * 54px, which grows the page's scroll viewport and moves the content under the
 * pointer (measured: a list row's link 99px, an Output button 124px, between
 * pointer-down and pointer-up; on this page and on Settings, Customize and the
 * Automations list alike). A press that straddles that move lands on whatever
 * is now under the pointer. The skeleton is part of the dock region, so wait
 * for the region to exist (it is the Suspense boundary's host) and then for
 * its exact skeleton to be gone: a skeleton that appears late is still waited
 * out, because the region is what has to be there first.
 */
async function waitForDockToSettle(page: import('@playwright/test').Page) {
  const dock = page.getByRole('region', { name: 'Dock', exact: true });
  await expect(dock).toBeAttached();
  await expect(dock.getByLabel('Loading Chat', { exact: true })).toHaveCount(0);
}

async function mockScheduleRunsApi(
  page: import('@playwright/test').Page,
  runOverrides: Record<string, unknown> = {},
) {
  await page.route('**/api/**', async (route) => {
    if (await fulfillStationShellRead(route)) return;
    await rejectUnexpectedFixtureRequest(route);
  });
  await page.route(
    (url) =>
      ['/integrations', '/acp/connections', '/acp/registry'].includes(
        url.pathname,
      ),
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ json: { success: true, data: [] } })
        : rejectUnexpectedFixtureRequest(route),
  );
  // Unmodeled scheduler API requests are refused. Anchored at the API's own
  // mount (the origin root), so a dev server's source modules under
  // /src/components/scheduler/ are not mistaken for API traffic.
  await page.route(
    (url) => url.pathname.startsWith('/scheduler/'),
    rejectUnexpectedFixtureRequest,
  );
  await installE2EMockedStationConnection(page);
  await page.route('**/api/system/status', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          contentType: 'application/json',
          body: STATUS_READY,
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  await page.route('**/scheduler/events', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          contentType: 'text/event-stream',
          body: ': no scheduler events in this history fixture\n\n',
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  const job = {
    name: 'daily-report',
    provider: 'built-in',
    cron: '0 9 * * *',
    prompt: 'Generate the daily report',
    enabled: true,
    lastRun: '2026-04-25T15:00:00.000Z',
    nextRun: '2026-04-26T15:00:00.000Z',
    recentOutcomes: {
      outcomes: [runOverrides.status === 'failed' ? 'failed' : 'worked'],
      more: false,
    },
  };

  const run = {
    runId,
    source: 'schedule',
    sourceId: 'daily-report',
    providerId: 'built-in',
    status: 'completed',
    startedAt: '2026-04-25T15:00:00.000Z',
    updatedAt: '2026-04-25T15:00:03.000Z',
    completedAt: '2026-04-25T15:00:03.000Z',
    attempt: 1,
    maxAttempts: 1,
    retryEligible: false,
    eventCount: 1,
    outputRef,
    metadata: {
      durationSecs: 3,
      manual: true,
      legacyLogId: 'log-1',
    },
    ...runOverrides,
  };

  await page.route('**/scheduler/providers', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: [{ id: 'built-in', displayName: 'Built-in Scheduler' }],
      }),
    }),
  );
  await page.route('**/scheduler/jobs', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [job] }),
    }),
  );
  // The automation page's next runs: the schedule preview's answer for its
  // rule (a GET, as the page reads it).
  await page.route('**/scheduler/jobs/preview-schedule**', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            data: ['2026-04-26T15:00:00.000Z', '2026-04-27T15:00:00.000Z'],
          }),
        })
      : rejectUnexpectedFixtureRequest(route),
  );
  // The Next 7 days strip's week forecasts: nothing due in these weeks.
  await page.route('**/scheduler/jobs?*', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: [{ ...job, weekOccurrences: { times: [], truncated: false } }],
      }),
    }),
  );
  await page.route('**/scheduler/stats', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          providers: {
            'built-in': {
              jobs: [
                {
                  name: 'daily-report',
                  total: 1,
                  successes: 1,
                  failures: 0,
                  success_rate: 100,
                },
              ],
            },
          },
          summary: { totalJobs: 1, totalRuns: 1, successRate: 100 },
        },
      }),
    }),
  );
  await page.route('**/scheduler/status', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          providers: {
            'built-in': {
              running: true,
              healthy: true,
              lastTickAt: '2026-04-25T15:01:00.000Z',
            },
          },
        },
      }),
    }),
  );
  const fulfillRuns = (route: import('@playwright/test').Route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [run] }),
    });
  await page.route('**/api/runs', fulfillRuns);
  await page.route('**/api/runs?*', fulfillRuns);
  await page.route('**/api/runs/output', async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual(outputRef);
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { content: 'Daily report output from opaque run ref' },
      }),
    });
  });
}

test.describe('Schedule run history', () => {
  test('opens the automation page and reads output through the runs API', async ({
    page,
  }) => {
    await mockScheduleRunsApi(page);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/automations');

      await expect(
        page.getByRole('heading', {
          name: 'Automations',
          exact: true,
          level: 1,
        }),
      ).toBeVisible({
        timeout: 15_000,
      });
      const row = page.getByTestId('job-row-daily-report');
      // The list's own facts: the rule as a sentence, the next run, the run
      // strip and the state word.
      await expect(
        row.getByText('Every day at 9:00 AM, UTC', { exact: true }),
      ).toBeVisible();
      await expect(row).toContainText(/Next: /);
      await expect(
        row.getByRole('img', { name: 'One run: 1 worked' }),
      ).toBeVisible();
      await expect(row.locator('.automations-row__status')).toHaveText(
        'Active',
      );

      // The name is a link to the automation's own page. It is reached by
      // Tab, is at least 44px each way, and its centre hits the link itself.
      await waitForDockToSettle(page);
      const name = row.getByRole('link', { name: 'daily-report', exact: true });
      for (
        let step = 0;
        step < 40 &&
        !(await name.evaluate(
          (link) => link === link.ownerDocument.activeElement,
        ));
        step += 1
      ) {
        await page.keyboard.press('Tab');
      }
      await expect(name).toBeFocused();
      const box = await name.boundingBox();
      expect(box).not.toBeNull();
      if (!box) throw new Error('Automation name link has no box');
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(
        await name.evaluate((link) => {
          const bounds = link.getBoundingClientRect();
          const hit = link.ownerDocument.elementFromPoint(
            bounds.x + bounds.width / 2,
            bounds.y + bounds.height / 2,
          );
          return hit === link || (hit !== null && link.contains(hit));
        }),
      ).toBe(true);
      // Enter follows it to the automation's page…
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/automations\/daily-report$/);
      await expect(page.getByText('Generate the daily report')).toBeVisible();
      // …and so does a pointer click at its centre, from the list again.
      await page.goBack();
      await expect(name).toBeVisible();
      const again = await name.boundingBox();
      if (!again) throw new Error('Automation name link has no box');
      await page.mouse.click(
        again.x + again.width / 2,
        again.y + again.height / 2,
      );
      await expect(page).toHaveURL(/\/automations\/daily-report$/);
      const runs = page.getByRole('table');
      await expect(runs).toBeVisible();
      await waitForDockToSettle(page);
      await runs.getByRole('button', { name: 'Output' }).click();
      const output = page.getByRole('dialog', {
        name: 'Run output',
        exact: true,
      });
      await expect(
        output.getByText('daily-report', { exact: true }),
      ).toBeVisible();
      await expect(
        output.getByText('Daily report output from opaque run ref', {
          exact: true,
        }),
      ).toBeVisible();
    }
  });

  test('deep-links to the exact run and opens its output', async ({ page }) => {
    await mockScheduleRunsApi(page);
    await page.goto(`/schedule?run=${encodeURIComponent(runId)}`);

    // The link lands on that automation's page, with the run focused.
    await expect(page).toHaveURL(/\/automations\/daily-report\?run=/);
    const runs = page.getByRole('table');
    await expect(runs).toBeVisible();
    const focusedRun = runs.locator(`[data-run-id="${runId}"]`);
    await expect(focusedRun).toBeFocused();
    await waitForDockToSettle(page);
    await focusedRun.getByRole('button', { name: 'Output' }).click();
    const output = page.getByRole('dialog', {
      name: 'Run output',
      exact: true,
    });
    await expect(
      output.getByText('daily-report', { exact: true }),
    ).toBeVisible();
    await expect(
      output.getByText('Daily report output from opaque run ref', {
        exact: true,
      }),
    ).toBeVisible();
  });

  test('a qualified run link opens the automation page and one Back returns to where it was followed from', async ({
    page,
  }) => {
    await mockScheduleRunsApi(page);
    await page.goto('/automations');
    await expect(page.getByTestId('job-row-daily-report')).toBeVisible();
    // The shape a starter-work receipt links to: the list's URL with a
    // qualified run id, which names the automation's page.
    await page.goto(`/automations?run=${encodeURIComponent(runId)}`);
    await expect(page).toHaveURL(/\/automations\/daily-report\?run=/);
    await expect(page.getByRole('table')).toBeVisible();
    // The redirect replaced the qualified entry: Back leaves, and stays left
    // (a pushed entry would be redirected forward again).
    await page.goBack();
    await expect(page).toHaveURL(/\/automations$/);
    await expect(page.getByTestId('job-row-daily-report')).toBeVisible();
    await expect(page).toHaveURL(/\/automations$/);
  });

  for (const { width, typing } of [
    { width: 1440, typing: false },
    { width: 390, typing: false },
    { width: 1440, typing: true },
  ]) {
    test(`a delayed run link ${typing ? 'keeps typing in the dock' : 'takes focus before the resting dock'} at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await mockScheduleRunsApi(page);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const runs = /\/api\/runs(?:\?|$)/;
      const requested = page.waitForRequest(runs);
      // An early dock mounts under the inert launch dialog. Exercise a
      // slower dock, which can take focus before the history read returns.
      const chunk =
        width === 390
          ? /\/MobileInboxPanel(?:-[^/]+\.js|\.tsx)(?:\?.*)?$/
          : /\/DockStartComposer(?:-[^/]+\.js|\.tsx)(?:\?.*)?$/;
      const loading = page.waitForRequest(chunk);
      await page.route(chunk, async (route) => {
        await page
          .locator('.station-startup-frame')
          .waitFor({ state: 'detached' });
        await route.continue();
      });
      await page.route(runs, async (route) => {
        await held;
        await route.fallback();
      });
      const dock = page.locator('#chat-dock');
      const draft = dock.getByRole('textbox', {
        name: 'What would you like done?',
      });
      const row = page.getByRole('table').locator(`[data-run-id="${runId}"]`);
      try {
        await page.goto('/automations/daily-report?run=log-1&dock=open');
        await Promise.all([requested, loading]);
        // Force the order that exposes the race. The empty dock has mounted
        // its focus target while the linked row is still unavailable.
        const target =
          width === 390
            ? dock.getByRole('region', { name: 'Chats', exact: true })
            : draft;
        await expect(target).toBeVisible();
        await expect(row).toHaveCount(0);
        if (typing) {
          await draft.click();
          await page.keyboard.type('Keep this');
        }
      } finally {
        release();
      }
      await expect(row).toBeVisible();
      if (typing) {
        await expect(draft).toBeFocused();
        await page.keyboard.type(' draft');
        await expect(draft).toHaveValue('Keep this draft');
        return;
      }
      await expect(row).toBeFocused();
      const output = row.getByRole('button', { name: 'Output' });
      await expect(output).toBeInViewport({ ratio: 1 });
      const bounds = await row.boundingBox();
      const dockBounds = await dock.boundingBox();
      if (!bounds || !dockBounds) throw new Error('Missing run or dock bounds');
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(dockBounds.y);
      await output.click({ trial: true });
      const directory = process.env.STATION_UI_REVIEW_SCREENSHOT_DIR;
      if (!directory) return;
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          colorScheme,
        );
        const name = `run-focus-${width}-${colorScheme}.png`;
        await page.screenshot({
          path: testInfo.outputPath(name),
          animations: 'disabled',
        });
        await copyFile(testInfo.outputPath(name), `${directory}/${name}`);
      }
    });
  }

  test('focuses the run named by the log id a scheduler toast carries', async ({
    page,
  }) => {
    await mockScheduleRunsApi(page);
    await page.goto('/automations/daily-report?run=log-1');
    const focusedRun = page
      .getByRole('table')
      .locator(`[data-run-id="${runId}"]`);
    await expect(focusedRun).toBeFocused();
    await waitForDockToSettle(page);
    await focusedRun.getByRole('button', { name: 'Output' }).click();
    await expect(
      page.getByText('Daily report output from opaque run ref'),
    ).toBeVisible();
  });

  test('renders a failed run reason and keeps Output enabled without an artifact', async ({
    page,
  }) => {
    await mockScheduleRunsApi(page, {
      status: 'failed',
      outputRef: undefined,
      failureMessage: 'Agent connection was refused',
    });
    await page.goto('/automations');

    const row = page.getByTestId('job-row-daily-report');
    await expect(
      row.getByRole('img', { name: 'One run: 1 failed' }),
    ).toBeVisible();
    await waitForDockToSettle(page);
    await row.getByRole('link', { name: 'daily-report', exact: true }).click();
    await expect(page).toHaveURL(/\/automations\/daily-report$/);
    const runs = page.getByRole('table');
    const runRow = runs.locator(`[data-run-id="${runId}"]`);
    await expect(
      runRow.getByRole('cell', { name: 'Failed', exact: true }),
    ).toBeVisible();
    await expect(
      runRow.locator('xpath=following-sibling::tr[1]').getByRole('cell', {
        name: 'Agent connection was refused',
        exact: true,
      }),
    ).toBeVisible();
    const output = runRow.getByRole('button', { name: 'Output', exact: true });
    await expect(output).toBeEnabled();
    await output.click();
    const dialog = page.getByRole('dialog', {
      name: 'Run output',
      exact: true,
    });
    await expect(
      dialog.getByText('daily-report', { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByText('Agent connection was refused', { exact: true }),
    ).toBeVisible();
  });
});
