import { copyFile } from 'node:fs/promises';
import { expect, type Locator } from '@playwright/test';
import { installE2EMockedStationConnection } from './helpers/current-station-contract';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { LAZY_CHUNK_ALLOWANCE_MS } from './helpers/lazy-chunk-allowance';
import {
  LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS,
  waitForLocalUiAccessReadiness,
} from './helpers/local-ui-access-readiness';
import { STATUS_READY } from './helpers/orchestration';
import { captureSchedule } from './helpers/schedule-screenshots';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

type MonitorFixture = Pick<
  import('@kontourai/station-contracts/scheduler').SchedulerJob,
  'monitor' | 'monitorState' | 'unattendedPrincipal'
>;

const runId = 'schedule:built-in:daily-report:log-1';
const outputRef = {
  source: 'schedule',
  providerId: 'built-in',
  runId,
  artifactId: 'log-1',
  kind: 'output',
};

// Each full navigation boots the shell and loads the Automations view.
// Keep those waits separate from the URL, focus and action assertions.
async function openScheduleRoute(
  page: import('@playwright/test').Page,
  url: string,
  target: import('@playwright/test').Locator,
) {
  test.setTimeout(
    test.info().timeout +
      LOCAL_UI_ACCESS_READINESS_TIMEOUT_MS +
      LAZY_CHUNK_ALLOWANCE_MS,
  );
  await page.goto(url);
  await waitForLocalUiAccessReadiness(page);
  await expect(target).toBeVisible({ timeout: LAZY_CHUNK_ALLOWANCE_MS });
}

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

/** The runs on an automation's own page. */
const runList = (page: import('@playwright/test').Page) =>
  page.getByRole('list', { name: 'Runs', exact: true });
/** A run's button says which run it belongs to: "…, worked, output". */
const OUTPUT = { name: /, output$/ };

/**
 * Presses the way to a run's output. On a phone the whole row is that button
 * and the button has no box of its own, so the press goes to the row's middle,
 * and the button has to be what it hits.
 */
async function pressOutput(row: Locator, options?: { trial: boolean }) {
  const output = row.getByRole('button', OUTPUT);
  const phone = (row.page().viewportSize()?.width ?? 1280) <= 640;
  if (!phone) return output.click(options);
  const box = await row.boundingBox();
  if (!box) throw new Error('The run has no box');
  expect(
    await output.evaluate(
      (button, [x, y]) =>
        button.ownerDocument.elementFromPoint(x, y) === button,
      [box.x + box.width / 2, box.y + box.height / 2] as const,
    ),
    'what a press in the middle of the row hits',
  ).toBe(true);
  return row.click(options);
}

async function mockScheduleRunsApi(
  page: import('@playwright/test').Page,
  runOverrides: Record<string, unknown> = {},
  monitor: MonitorFixture = {},
) {
  await page.route('**/api/**', async (route) => {
    if (await fulfillStationShellRead(route)) return;
    await rejectUnexpectedFixtureRequest(route);
  });
  // The mocked connection owns these origin-root reads too. Sending its
  // fixture credential to the real host returned 401 and remounted the
  // shell just after the reader opened Run output.
  await page.route(
    (url) =>
      [
        '/notifications',
        '/integrations',
        '/acp/connections',
        '/acp/registry',
      ].includes(url.pathname),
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
  await page.route(
    (url) => url.pathname === '/config/app',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            json: { success: true, data: { defaultModel: 'test-model' } },
          })
        : rejectUnexpectedFixtureRequest(route),
  );
  await page.route(
    (url) => ['/events', '/scheduler/events'].includes(url.pathname),
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            contentType: 'text/event-stream',
            body: ': no live events in this history fixture\n\n',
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
      body: JSON.stringify({ success: true, data: [{ ...job, ...monitor }] }),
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
        data: [
          {
            ...job,
            ...monitor,
            weekOccurrences: { times: [], truncated: false },
          },
        ],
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
  // The rows name a time zone only when it is not the viewer's.
  test.use({ timezoneId: 'America/Denver' });

  test('opens the automation page and reads output through the runs API', async ({
    page,
  }) => {
    await mockScheduleRunsApi(page);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const row = page.getByTestId('job-row-daily-report');
      await openScheduleRoute(page, '/automations', row);

      await expect(
        page.getByRole('heading', {
          name: 'Automations',
          exact: true,
          level: 1,
        }),
      ).toBeVisible();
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
      // Tab, and a press anywhere in the 44px around its centre hits it.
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
      expect(box.width).toBeGreaterThanOrEqual(44);
      // The row is not drawn that tall: a finger still gets 44px around it.
      expect(
        await name.evaluate((link) => {
          const bounds = link.getBoundingClientRect();
          return [-21.5, 0, 21.5].map((y) => {
            const hit = link.ownerDocument.elementFromPoint(
              bounds.x + bounds.width / 2,
              bounds.y + bounds.height / 2 + y,
            );
            return hit === link || (hit !== null && link.contains(hit));
          });
        }),
      ).toEqual([true, true, true]);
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
      const runs = runList(page);
      await expect(runs).toBeVisible();
      await waitForDockToSettle(page);
      const attempt = runs.locator(`[data-run-id="${runId}"]`);
      await attempt.scrollIntoViewIfNeeded();
      // On a phone, too, all of the run is in view: how it ended, that a
      // person started it, how long it took, and its output.
      await expect(attempt).toBeInViewport({ ratio: 0.99 });
      for (const fact of ['Worked · run now', '3 sec'])
        await expect(attempt.getByText(fact, { exact: true })).toBeInViewport({
          ratio: 0.99,
        });
      const step = attempt.getByRole('button', OUTPUT);
      await expect(step).toBeInViewport({ ratio: 0.99 });
      await pressOutput(attempt);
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
    const runs = runList(page);
    await openScheduleRoute(
      page,
      `/schedule?run=${encodeURIComponent(runId)}`,
      runs,
    );

    // The link lands on that automation's page, with the run focused.
    await expect(page).toHaveURL(/\/automations\/daily-report\?run=/);
    const focusedRun = runs.locator(`[data-run-id="${runId}"]`);
    await expect(focusedRun).toBeFocused();
    await waitForDockToSettle(page);
    await pressOutput(focusedRun);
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
    const row = page.getByTestId('job-row-daily-report');
    await openScheduleRoute(page, '/automations', row);
    // The shape a starter-work receipt links to: the list's URL with a
    // qualified run id, which names the automation's page.
    await openScheduleRoute(
      page,
      `/automations?run=${encodeURIComponent(runId)}`,
      runList(page),
    );
    await expect(page).toHaveURL(/\/automations\/daily-report\?run=/);
    // The redirect replaced the qualified entry: Back leaves, and stays left
    // (a pushed entry would be redirected forward again).
    await page.goBack();
    await expect(page).toHaveURL(/\/automations$/);
    await expect(row).toBeVisible();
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
      const row = runList(page).locator(`[data-run-id="${runId}"]`);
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
      const output = row.getByRole('button', OUTPUT);
      await expect(output).toBeInViewport({ ratio: 1 });
      const bounds = await row.boundingBox();
      const dockBounds = await dock.boundingBox();
      if (!bounds || !dockBounds) throw new Error('Missing run or dock bounds');
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(dockBounds.y);
      await pressOutput(row, { trial: true });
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
    const runs = runList(page);
    await openScheduleRoute(page, '/automations/daily-report?run=log-1', runs);
    const focusedRun = runs.locator(`[data-run-id="${runId}"]`);
    await expect(focusedRun).toBeFocused();
    await waitForDockToSettle(page);
    await pressOutput(focusedRun);
    await expect(
      page.getByText('Daily report output from opaque run ref'),
    ).toBeVisible();
  });

  test('a phone monitor keeps missing usage unknown through a refused resolution, reads the exact Task totals after retry and restarts the observed job once', async ({
    page,
  }) => {
    const fingerprint = 'a'.repeat(64);
    const taskId = `task-${'b'.repeat(48)}`;
    const monitor: MonitorFixture = {
      unattendedPrincipal: { kind: 'scheduled-job', jobId: 'observed-job' },
      monitor: {
        kind: 'github-pull-request',
        objective: 'review-ready',
        target: `https://github.com/example/${'long-repository-'.repeat(5)}/pull/42`,
        projectId: 'example',
        agentId: 'reviewer',
        budget: {
          maxTurns: 4,
          maxTokens: 1000000,
          maxRuntimeMs: 900000,
          maxWallRuntimeMs: 1200000,
        },
      },
      monitorState: {
        lastOutcome: 'terminal',
        lastTriggeredFingerprint: fingerprint,
        triggeredTaskId: taskId,
        triggerId: 'receipt-1',
        completedTurns: 1,
        consumedTokens: 0,
        consumedRuntimeMs: 0,
        usageKnown: false,
      },
    };
    await mockScheduleRunsApi(page, {}, monitor);
    let attempts = 0;
    await page.route(
      '**/scheduler/jobs/daily-report/monitor/resolve',
      (route) => {
        const request = route.request();
        if (request.method() !== 'POST')
          return rejectUnexpectedFixtureRequest(route);
        expect(request.postDataJSON()).toEqual({
          triggerId: 'receipt-1',
          action: 'resolve',
        });
        attempts++;
        if (attempts === 1)
          return route.fulfill({
            status: 409,
            json: {
              success: false,
              error: 'Monitor Task has no authoritative terminal usage yet',
            },
          });
        monitor.monitorState = {
          ...monitor.monitorState,
          usageKnown: true,
          consumedTokens: 0,
          consumedRuntimeMs: 375,
        };
        return route.fulfill({
          json: {
            success: true,
            data: { output: 'Resolved from Task evidence' },
          },
        });
      },
    );
    const restarts: string[] = [];
    await page.route(
      (url) => url.pathname === '/scheduler/jobs/daily-report/monitor/restart',
      (route) => {
        const request = route.request();
        if (request.method() !== 'POST')
          return rejectUnexpectedFixtureRequest(route);
        restarts.push(new URL(request.url()).search);
        // The scheduler lists a reset monitor with confirmed zero usage.
        monitor.monitorState = {
          completedTurns: 0,
          consumedTokens: 0,
          consumedRuntimeMs: 0,
          usageKnown: true,
        };
        return route.fulfill({
          json: { success: true, data: { output: 'Monitor restarted' } },
        });
      },
    );
    await page.setViewportSize({ width: 320, height: 640 });
    const panel = page.getByRole('region', { name: 'Monitor', exact: true });
    await openScheduleRoute(page, '/automations/daily-report', panel);
    await page.evaluate(() => {
      document.documentElement.dataset.density = 'compact';
      document.documentElement.style.setProperty('--st-font-scale', '1.25');
    });
    async function captureMonitor(state: string) {
      if (!process.env.STATION_S4_SHOT_DIR) return;
      for (const [width, height] of [
        [320, 640],
        [390, 844],
        [1440, 900],
      ]) {
        await page.setViewportSize({ width, height });
        await captureSchedule(test.info(), `monitor-${state}`, panel);
      }
      await page.setViewportSize({ width: 320, height: 640 });
    }
    await expect(panel).toContainText('Not reported');
    const details = panel.getByRole('button', { name: 'Probe details' });
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await captureMonitor('unknown');
    await details.press('Enter');
    await expect(panel.getByText(fingerprint)).toBeVisible();
    await expect(details).toBeFocused();
    expect(
      await panel.evaluate(
        (section) => section.scrollWidth - section.clientWidth,
      ),
    ).toBe(0);
    const resolve = panel.getByRole('button', {
      name: 'Resolve from Task evidence',
    });
    await resolve.click();
    await expect(panel.getByRole('alert')).toContainText('Couldn’t resolve');
    await expect(panel).toContainText('Not reported');
    await captureMonitor('refused');
    await resolve.click();
    const restart = panel.getByRole('button', { name: 'Restart monitor' });
    await expect(restart).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel).toContainText('0 of 1,000,000');
    await expect(panel).toContainText('375 ms');
    expect(attempts).toBe(2);
    const task = panel.getByRole('link', { name: taskId, exact: true });
    await expect(task).toBeVisible();
    await captureMonitor('resolved');
    await restart.click();
    // The page reads the job again: zero usage, no earlier Task and no action.
    await expect(panel).toContainText('0 of 4');
    await expect(panel).toContainText('0 ms of 15 min');
    await expect(task).toHaveCount(0);
    await expect(restart).toHaveCount(0);
    expect(restarts).toEqual(['?jobId=observed-job']);
  });

  test('says in the run why it failed, and offers no output there is none of', async ({
    page,
  }) => {
    await mockScheduleRunsApi(page, {
      status: 'failed',
      outputRef: undefined,
      failureMessage: 'Agent connection was refused',
    });
    const row = page.getByTestId('job-row-daily-report');
    await openScheduleRoute(page, '/automations', row);
    await expect(
      row.getByRole('img', { name: 'One run: 1 failed' }),
    ).toBeVisible();
    await waitForDockToSettle(page);
    await row.getByRole('link', { name: 'daily-report', exact: true }).click();
    await expect(page).toHaveURL(/\/automations\/daily-report$/);
    const run = runList(page).locator(`[data-run-id="${runId}"]`);
    await expect(
      run.getByText('Failed · run now', { exact: true }),
    ).toBeVisible();
    await expect(
      run.getByText('Agent connection was refused', { exact: true }),
    ).toBeVisible();
    await expect(run.getByRole('button')).toHaveCount(0);
  });
});
