import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page, type TestInfo } from '@playwright/test';
import type { TaskCodeReviewView } from '../packages/contracts/src/task-review';
import { execGit } from '../src-server/utils/git-exec';
import { contrastRatio } from './helpers/color-contrast';
import { test } from './helpers/fixture-audit';
import {
  apiJson,
  createProject,
  createRepository,
} from './helpers/live-station-task';

test.use({ hasTouch: true });

test('repo-free Tasks keep human review available without showing code-specific controls', async ({
  page,
}) => {
  await page.goto('/');
  const slug = `document-task-${Date.now()}`;
  const preview = await apiJson<{ success: boolean }>(
    page,
    '/api/feature-previews/task-review',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    },
  );
  expect(preview.success).toBe(true);
  const project = await apiJson<{ success: boolean }>(page, '/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Shared document work', slug }),
  });
  expect(project.success).toBe(true);
  const task = await apiJson<{ success: boolean; data: { id: string } }>(
    page,
    '/api/tasks',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: slug,
        title: 'Discuss an analysis brief',
        description: 'Agree on the research question.',
      }),
    },
  );
  expect(task.success).toBe(true);
  const [graph] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/tasks/${task.data.id}/graph` &&
        response.request().method() === 'GET',
      { timeout: 15_000 },
    ),
    page.goto(`/tasks/${task.data.id}?taskView=overview`),
  ]);
  expect(graph.ok()).toBe(true);
  await expect(
    page.getByRole('button', { name: 'Edit plan', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'Review', exact: true }),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Details' })).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Code review', exact: true }),
  ).toHaveCount(0);
});

const fixtureGoal = 'Verify the committed feature against the Task plan.';

async function fixture(page: Page, info: TestInfo) {
  const directory = info.outputPath('repository');
  await createRepository(directory, 'main');
  await writeFile(`${directory}/README.md`, 'Committed feature\n');
  await execGit(['commit', '-am', 'feature'], {
    cwd: directory,
    timeout: 5000,
  });
  await page.goto('/');
  const preview = await apiJson<{ success: boolean }>(
    page,
    '/api/feature-previews/task-review',
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    },
  );
  expect(preview.success).toBe(true);
  const slug = `code-review-${Date.now()}`;
  await createProject(page, slug, directory);
  const result = await apiJson<{
    success: boolean;
    data: { id: string; createdAt: string };
  }>(page, '/api/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: slug,
      title: 'Review the committed feature',
      description: fixtureGoal,
      agentId: 'station',
      createdBy: 'user',
      workspaceBinding: {
        workingDirectory: directory,
        repoRoot: directory,
        worktreePath: directory,
        branch: 'main',
        sourceSurface: 'api',
      },
    }),
  }).catch((error) => {
    console.error('Task fixture browser state after setup failure', {
      pageClosed: page.isClosed(),
      browserConnected: page.context().browser()?.isConnected() ?? null,
    });
    throw error;
  });
  expect(result.success).toBe(true);
  const task = result.data;
  const endpoint = `/api/tasks/${task.id}/review/code?taskCreatedAt=${encodeURIComponent(task.createdAt)}`;
  const response = await apiJson<{
    success: boolean;
    data: TaskCodeReviewView;
  }>(page, endpoint);
  expect(response.success).toBe(true);
  expect(response.data).toMatchObject({
    version: 'station.task-code-review/v1',
    requestsUnavailable: false,
    workspace: {
      state: 'available',
      kind: 'project-checkout',
      branch: 'main',
      dirty: false,
    },
  });
  await openReviewTask(page, task.id, `/tasks/${task.id}?taskView=details`);
  const panel = page.getByRole('region', { name: 'Code review', exact: true });
  await expect(panel).toBeVisible();
  return { panel, task, view: response.data, endpoint, directory };
}

async function openReviewTask(
  page: Page,
  taskId: string,
  url: string,
  reviewStatus = 200,
) {
  const [graph, review] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/tasks/${taskId}/graph` &&
        response.request().method() === 'GET',
      { timeout: 15_000 },
    ),
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/tasks/${taskId}/review/code` &&
        response.request().method() === 'GET',
      { timeout: 15_000 },
    ),
    page.goto(url),
  ]);
  expect(graph.ok()).toBe(true);
  await graph.finished();
  expect(review.status()).toBe(reviewStatus);
  await review.finished();
}

async function selectTheme(page: Page, theme: 'light' | 'dark') {
  await page.goto('/appearance');
  const mode = page.getByRole('radiogroup', { name: 'Mode', exact: true });
  const radio = mode.getByRole('radio', {
    name: theme === 'dark' ? 'Dark' : 'Light',
    exact: true,
  });
  if (!(await radio.isChecked())) {
    const [saved] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/me/preferences' &&
          response.request().method() === 'PATCH' &&
          response.request().postDataJSON()?.theme === theme,
      ),
      mode
        .getByText(theme === 'dark' ? 'Dark' : 'Light', { exact: true })
        .click(),
    ]);
    expect(saved.ok()).toBe(true);
    await saved.finished();
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function capture(
  page: Page,
  testInfo: TestInfo,
  taskId: string,
  name: string,
  { unavailable = false, inspectIncomplete = false } = {},
) {
  for (const theme of ['dark', 'light'] as const) {
    const url = page.url();
    await selectTheme(page, theme);
    await openReviewTask(page, taskId, url, unavailable ? 403 : 200);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const panel = unavailable
      ? page.getByText('Code review unavailable', { exact: true })
      : page.getByRole('region', {
          name: inspectIncomplete ? 'Verification evidence' : 'Code review',
          exact: true,
        });
    await expect(panel).toBeVisible();
    const review = inspectIncomplete
      ? panel.getByRole('button', { name: /Review incomplete/ })
      : undefined;
    await review?.press('Enter');
    await expect(page.getByRole('tabpanel', { name: 'Details' })).toBeVisible();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await panel.scrollIntoViewIfNeeded();
      if (!unavailable) {
        for (const button of await panel.getByRole('button').all()) {
          expect(await contrastRatio(button)).toBeGreaterThanOrEqual(4.5);
          if (width === 390)
            expect(
              await button.evaluate((element) => {
                const rect = element.getBoundingClientRect();
                const hitArea = getComputedStyle(element, '::after');
                return Math.max(
                  rect.height,
                  hitArea.content !== 'none'
                    ? Number.parseFloat(hitArea.height) || 0
                    : 0,
                );
              }),
            ).toBeGreaterThanOrEqual(44);
        }
        if (width === 390)
          for (const field of await panel.getByRole('combobox').all()) {
            expect(
              Number.parseFloat(
                await field.evaluate(
                  (element) => getComputedStyle(element).fontSize,
                ),
              ),
            ).toBeGreaterThanOrEqual(16);
          }
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`${name}-${theme}-${width}.png`),
      });
      const exportRoot = process.env.STATION_TASK_CODE_REVIEW_SHOTS;
      if (exportRoot) {
        await mkdir(exportRoot, { recursive: true });
        await copyFile(
          testInfo.outputPath(`${name}-${theme}-${width}.png`),
          join(exportRoot, `${name}-${theme}-${width}.png`),
        );
      }
    }
    await review?.press('Enter');
  }
}

test('actual Task checkout and dirty-file disclosure stay distinct from review outcome', async ({
  page,
}, info) => {
  info.setTimeout(120_000);
  const f = await fixture(page, info);
  await expect(
    f.panel.getByText('Project checkout', { exact: true }),
  ).toBeVisible();
  await f.panel
    .getByRole('button', { name: 'Checkout and comparison' })
    .press('Enter');
  await expect(
    f.panel.getByRole('button', { name: 'Checkout and comparison' }),
  ).toHaveAttribute('aria-expanded', 'true');
  await expect(f.panel.getByText(f.directory, { exact: true })).toBeVisible();
  await writeFile(`${f.directory}/README.md`, 'Uncommitted work\n');
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  await expect(
    f.panel.getByText('Uncommitted changes are outside this review.', {
      exact: true,
    }),
  ).toBeVisible();
  await apiJson(page, '/api/feature-previews/task-review', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false }),
  });
  for (const method of ['GET', 'POST']) {
    const refusal = await page.evaluate(
      async ({ endpoint, method }) => {
        const response = await fetch(endpoint, {
          method,
          ...(method === 'POST'
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: '{invalid',
              }
            : {}),
        });
        return { status: response.status, body: await response.json() };
      },
      { endpoint: f.endpoint, method },
    );
    expect(refusal).toMatchObject({
      status: 404,
      body: {
        success: false,
        code: 'feature_preview_disabled',
        previewId: 'task-review',
        settingsPath:
          '/settings?view=feature-previews&highlight=feature-previews',
      },
    });
  }
  await apiJson(page, '/api/feature-previews/task-review', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: true }),
  });
  await capture(page, info, f.task.id, 'pass-1-location');
  await f.panel
    .getByRole('button', { name: 'Open Agents', exact: true })
    .press('Enter');
  await expect(page).toHaveURL(/\/agents(?:\?|$)/);
});

test('Task inspection keeps the diff and room history usable together and returns to the same Task', async ({
  page,
}, info) => {
  await selectTheme(page, 'light');
  const { directory, task, panel, endpoint, view } = await fixture(page, info);
  const { stdout } = await execGit(['rev-parse', 'HEAD'], {
    cwd: directory,
    encoding: 'utf-8',
  });
  expect(view.workspace.headSha).toBe(stdout.trim());
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await writeFile(join(directory, 'README.md'), 'Uncommitted edit\n');
  await writeFile(join(directory, 'notes.md'), 'Review notes\n');
  await page.getByRole('button', { name: 'Inspect worktree diff' }).click();
  const details = page.getByRole('tabpanel', { name: 'Details', exact: true });
  const history = details.locator('details').filter({
    has: page.getByText('Raw room history', { exact: true }),
  });
  const summary = history.locator('summary');
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await expect(
      details.getByText('Uncommitted edit', { exact: true }),
    ).toBeVisible();
    const notes = details.getByText('Review notes', { exact: true });
    await expect(notes).toBeVisible();
    const counts = details.locator(
      '.diff-file-stat__additions, .diff-file-stat__deletions',
    );
    await expect(counts).toHaveCount(4);
    for (const count of await counts.all()) {
      await expect(count).toBeVisible();
      expect(await contrastRatio(count)).toBeGreaterThanOrEqual(4.5);
    }
    await summary.click();
    await expect(history.locator('pre')).toBeVisible();
    await expect(notes).toBeVisible();
    await summary.press('Enter');
    await expect(history.locator('pre')).toBeHidden();
  }
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/tasks/${task.id}`);
  const overviewGoal = page
    .getByRole('tabpanel', { name: 'Overview', exact: true })
    .getByText(fixtureGoal, { exact: true });
  await expect(overviewGoal).toBeVisible();
  await page.reload();
  await expect(overviewGoal).toBeVisible();
  await page.getByRole('tab', { name: 'Details', exact: true }).click();
  await expect(panel).toContainText(
    'Uncommitted changes are outside this review.',
  );
  const returned = await apiJson<{
    success: boolean;
    data: TaskCodeReviewView;
  }>(page, endpoint);
  expect(returned).toMatchObject({
    success: true,
    data: { workspace: { headSha: stdout.trim(), dirty: true } },
  });
});

test('controlled review transport loss never automatically starts another review and retains freshness and failure states', async ({
  page,
}, info) => {
  info.setTimeout(120_000);
  const f = await fixture(page, info);
  const view: TaskCodeReviewView = {
    ...f.view,
    reviewers: [{ slug: 'reviewer-fixture', name: 'Independent reviewer' }],
  };
  let submissions = 0;
  let submittedRequest: Record<string, string> | undefined;
  await page.route(`**/api/tasks/${f.task.id}/review/code*`, async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { success: true, data: view } });
      return;
    }
    submissions++;
    const body = route.request().postDataJSON();
    if (submittedRequest) expect(body).toEqual(submittedRequest);
    submittedRequest = body;
    if (submissions === 1) {
      await route.abort('failed');
      return;
    }
    view.requests = [
      {
        requestId: body.requestId,
        state: 'running',
        startedAt: '2026-11-06T00:00:00Z',
        updatedAt: '2026-11-06T00:00:00Z',
        freshness: 'unavailable',
        findings: [],
        omittedFindings: 0,
        reviewers: [],
      },
    ];
    await route.abort('failed');
  });
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  const request = f.panel.getByRole('button', {
    name: 'Request review',
    exact: true,
  });
  await expect(request).toBeEnabled();
  await request.press('Enter');
  await expect(
    f.panel.getByText('Confirming review request…', { exact: true }),
  ).toBeVisible();
  // The unknown-outcome message follows three status reads scheduled over 10.5 seconds.
  await expect(
    f.panel.getByText('Request outcome unknown', { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  await page.reload();
  await expect(
    f.panel.getByRole('button', { name: 'Retry request', exact: true }),
  ).toBeEnabled();
  expect(submissions).toBe(1);
  await page.setViewportSize({ width: 390, height: 844 });
  const retry = f.panel.getByRole('button', {
    name: 'Retry request',
    exact: true,
  });
  await retry.tap();
  await expect(f.panel.getByText('Working', { exact: true })).toBeVisible();
  expect(submissions).toBe(2);
  view.requests[0] = {
    ...view.requests[0],
    state: 'completed',
    receiptId: 'a'.repeat(64),
    baseSha: f.view.workspace.baseSha,
    headSha: f.view.workspace.headSha,
    freshness: 'different-revision',
    requirementsFreshness: 'changed',
    reviewers: [{ name: 'Independent reviewer', status: 'failed' }],
  };
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  const evidence = page.getByRole('region', {
    name: 'Verification evidence',
    exact: true,
  });
  const review = evidence.getByRole('button', { name: /Review incomplete/ });
  await review.press('Enter');
  const drawer = evidence.getByRole('region', { name: /Review incomplete/ });
  await expect(
    drawer.getByText('Checkout revision changed', { exact: false }),
  ).toBeVisible();
  await expect(
    drawer.getByText('Independent reviewer: failed', { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText('Task requirements changed after review was requested.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    drawer.getByText('0 findings recorded', { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText('All reviewers finished with no findings.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await capture(page, info, f.task.id, 'pass-2-review', {
    inspectIncomplete: true,
  });
  view.requests[0] = { ...view.requests[0], freshness: 'same-revision' };
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  await review.press('Enter');
  await expect(
    drawer.getByText('Same committed revision', { exact: false }),
  ).toBeVisible();
  await expect(
    drawer.getByText('Task requirements changed after review was requested.', {
      exact: false,
    }),
  ).toBeVisible();
  expect(submissions).toBe(2);
  view.requests = [];
  view.requestsUnavailable = true;
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  await expect(
    f.panel.getByText('Some review history is unavailable', { exact: true }),
  ).toBeVisible();
  await expect(
    f.panel.getByText(
      'Request a review of the committed changes in this checkout.',
      { exact: true },
    ),
  ).toHaveCount(0);
  view.requestsUnavailable = false;
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  await expect(
    f.panel.getByText(
      'Request a review of the committed changes in this checkout.',
      { exact: true },
    ),
  ).toBeVisible();
  await page.unroute(`**/api/tasks/${f.task.id}/review/code*`);
});

test('controlled denied refresh removes cached findings and recovers through the visible action', async ({
  page,
}, info) => {
  info.setTimeout(120_000);
  const f = await fixture(page, info);
  let denied = false;
  const summary = 'A late save overwrites the current draft.';
  const view: TaskCodeReviewView = {
    ...f.view,
    requests: [
      {
        requestId: 'review-with-findings',
        state: 'completed',
        startedAt: '2026-11-06T00:00:00Z',
        updatedAt: '2026-11-06T00:00:01Z',
        headSha: f.view.workspace.headSha,
        baseSha: f.view.workspace.baseSha,
        receiptId: 'a'.repeat(64),
        freshness: 'same-revision',
        omittedFindings: 0,
        reviewers: [{ name: 'Independent reviewer', status: 'completed' }],
        findings: [
          {
            findingId: 'finding-1',
            reviewerId: 'reviewer-1',
            lensId: 'correctness',
            severity: 'high',
            confidence: 'high',
            basis: 'reasoned-from-code',
            summary,
            location: { file: 'src/editor/save.ts', line: 42 },
            scenario: {
              stateOrInput: 'An older save finishes after a newer edit.',
              wrongOutcome: 'The newer draft is replaced with older text.',
            },
          },
        ],
      },
    ],
  };
  await page.route(`**/api/tasks/${f.task.id}/review/code*`, (route) =>
    route.fulfill(
      denied
        ? {
            status: 403,
            json: {
              success: false,
              error: 'Task access changed. Reopen this Task.',
              code: 'forbidden',
            },
          }
        : { json: { success: true, data: view } },
    ),
  );
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  const evidence = page.getByRole('region', {
    name: 'Verification evidence',
    exact: true,
  });
  await evidence
    .getByRole('button', { name: /Review recorded/ })
    .press('Enter');
  await expect(evidence.getByText(summary, { exact: true })).toBeVisible();
  denied = true;
  await f.panel
    .getByRole('button', { name: 'Refresh code review', exact: true })
    .click();
  await expect(
    page.getByText('Code review unavailable', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(summary, { exact: true })).toHaveCount(0);
  await capture(page, info, f.task.id, 'pass-4-denied', { unavailable: true });
  denied = false;
  await page
    .getByRole('button', { name: 'Reload review data', exact: true })
    .click();
  await expect(f.panel).toBeVisible();
  await expect(
    evidence.getByRole('button', { name: /Review recorded/ }),
  ).toBeVisible();
  await page.unroute(`**/api/tasks/${f.task.id}/review/code*`);
});
