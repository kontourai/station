import { expect, type Page, test } from '@playwright/test';
import { seedDeveloperPreview } from './helpers/developer-previews';
import { seedOrchestrationRoutes } from './helpers/orchestration';

const NOW = new Date().toISOString();

function routeAttention(
  page: import('@playwright/test').Page,
  items: unknown[],
) {
  return page.route('**/api/attention', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { items, pendingCount: items.length },
      }),
    }),
  );
}

function routeEmptyOrdinaryNotifications(
  page: import('@playwright/test').Page,
) {
  return page.route(
    (url) => url.pathname === '/notifications',
    (route) => {
      if (route.request().resourceType() === 'document') {
        return route.fallback();
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      });
    },
  );
}

/** A row in the Inbox list, named by its title. */
function listRow(page: Page, title: string) {
  return page.getByRole('button', { name: title, exact: true });
}

/** Selects a gate's row and returns the details that show it. */
async function selectGate(page: Page, title: string) {
  await listRow(page, title).click({ timeout: 10000 });
  const details = page.getByRole('region', { name: 'Notification details' });
  await expect(details.getByText(title, { exact: true })).toBeVisible();
  return details;
}

test.describe('Attention inbox — gate items (station#612)', () => {
  test('renders all three gate kinds with verdict-vocabulary copy and never the word "approval"', async ({
    page,
  }) => {
    await seedOrchestrationRoutes(page);
    await routeEmptyOrdinaryNotifications(page);

    const items = [
      {
        id: 'gate-route-back:run-1:build-gate',
        kind: 'gate-route-back',
        title: 'Route back: build',
        createdAt: NOW,
        updatedAt: NOW,
        sessionId: 'thread-route-back',
        openHref: '/projects/dev/flow-console?run=run-1',
        source: {
          threadId: 'thread-route-back',
          runId: 'run-1',
          gateId: 'build-gate',
          projectSlug: 'dev',
        },
        routeBackTo: 'implement',
        attempt: 2,
        maxAttempts: 3,
      },
      {
        id: 'gate-blocked:run-2:test-gate',
        kind: 'gate-blocked',
        title: 'Blocked: test',
        createdAt: NOW,
        updatedAt: NOW,
        sessionId: 'thread-blocked',
        openHref: '/projects/dev/flow-console?run=run-2',
        source: {
          threadId: 'thread-blocked',
          runId: 'run-2',
          gateId: 'test-gate',
          projectSlug: 'dev',
        },
      },
      {
        id: 'gate-exception:run-3:verify-gate',
        kind: 'gate-exception',
        title: 'Exception pending: verify',
        createdAt: NOW,
        updatedAt: NOW,
        sessionId: 'thread-exception',
        openHref: '/projects/dev/flow-console?run=run-3',
        source: {
          threadId: 'thread-exception',
          runId: 'run-3',
          gateId: 'verify-gate',
          projectSlug: 'dev',
        },
        limitExceeded: true,
      },
    ];
    await routeAttention(page, items);

    await page.goto('/inbox');

    // The Inbox lists the three gates and shows one at a time beside them.
    for (const title of [
      'Route back: build',
      'Blocked: test',
      'Exception pending: verify',
    ])
      await expect(listRow(page, title)).toBeVisible({ timeout: 10000 });

    // Copy separation: the three gate kinds render distinct badge copy, and
    // none of it uses "approval" — a gate verdict evaluates evidence, it
    // does not allow an action (docs/glossary.md, Evidence, reviews and
    // gates). Route-back and blocked share the same re-evaluate affordance;
    // the exception item only leads to its run, where the decision is made.
    const details = page.getByRole('region', { name: 'Notification details' });
    for (const [title, badge, reEvaluate, openRun] of [
      ['Route back: build', /^Route back$/, 1, 0],
      ['Blocked: test', /^Gate blocked$/, 1, 0],
      ['Exception pending: verify', /^Needs a decision$/, 0, 1],
    ] as const) {
      const gate = await selectGate(page, title);
      await expect(
        gate
          .locator('.attention-item__type, .notification-history__eyebrow')
          .filter({ hasText: badge }),
      ).toBeVisible();
      expect((await details.textContent())?.toLowerCase()).not.toContain(
        'approval',
      );
      await expect(
        gate.getByRole('button', { name: 'Re-evaluate' }),
      ).toHaveCount(reEvaluate);
      await expect(
        gate.getByRole('link', { name: 'Open the run' }),
      ).toHaveCount(openRun);
      await expect(gate.getByRole('button', { name: /accept/i })).toHaveCount(
        0,
      );
    }
  });

  test('re-evaluate posts to the run evaluate endpoint for the gate', async ({
    page,
  }) => {
    await seedOrchestrationRoutes(page);
    await routeEmptyOrdinaryNotifications(page);

    const items = [
      {
        id: 'gate-blocked:run-2:test-gate',
        kind: 'gate-blocked',
        title: 'Blocked: test',
        createdAt: NOW,
        updatedAt: NOW,
        sessionId: 'thread-blocked',
        openHref: '/projects/dev/flow-console?run=run-2',
        source: {
          threadId: 'thread-blocked',
          runId: 'run-2',
          gateId: 'test-gate',
          projectSlug: 'dev',
        },
      },
    ];
    await routeAttention(page, items);

    let evaluateBody: unknown = null;
    await page.route(
      '**/api/projects/dev/flow/runs/run-2/evaluate',
      async (route) => {
        evaluateBody = route.request().postDataJSON();
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ success: true, data: {} }),
        });
      },
    );

    await page.goto('/inbox');

    const gate = await selectGate(page, 'Blocked: test');
    await gate.getByRole('button', { name: 'Re-evaluate' }).click();
    await expect.poll(() => evaluateBody).toEqual({ gate: 'test-gate' });
  });

  test('a stopped run is accepted on its own page, and its entry leaves without a reload', async ({
    page,
  }) => {
    // Two pages, each loaded for the first time.
    test.setTimeout(90_000);
    // The Flow preview stays off: the entry leads to the run all the same.
    await seedOrchestrationRoutes(page);
    await routeEmptyOrdinaryNotifications(page);

    const items: unknown[] = [
      {
        id: 'gate-exception:dev:run-3:verify-gate',
        kind: 'gate-exception',
        title: 'Release checks stopped at “Change and tests”',
        body: 'Missing: The tests pass on the changed files.',
        createdAt: NOW,
        updatedAt: NOW,
        projectSlug: 'dev',
        openHref: '/projects/dev/flow-console?run=run-3',
        source: { runId: 'run-3', gateId: 'verify-gate', projectSlug: 'dev' },
        step: { id: 'verify', label: 'Change and tests' },
        limitExceeded: true,
        viewerCanAccept: true,
      },
    ];
    await routeAttention(page, items);

    const run = {
      run_id: 'run-3',
      definition_id: 'release-checks',
      subject: 'dev',
      status: 'blocked',
      current_step: 'verify',
      updated_at: NOW,
    };
    const answer = (data: unknown, status = 200) => ({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data }),
    });
    await page.route('**/api/projects/dev/flow/runs', (route) =>
      route.fulfill(answer([run])),
    );
    await page.route('**/api/projects/dev/flow/runs/run-3/console', (route) =>
      route.fulfill(
        answer({
          run: { ...run, definition_version: '1' },
          steps: [],
          current_step: 'verify',
          open_gates: ['verify-gate'],
          gates: [
            {
              id: 'verify-gate',
              step_id: 'verify',
              status: 'block',
              summary: 'Failing evidence',
              is_open: true,
              expectations: [
                {
                  id: 'tests',
                  kind: 'trust.bundle',
                  required: true,
                  description: 'The tests pass on the changed files.',
                },
                {
                  id: 'review',
                  kind: 'trust.bundle',
                  required: true,
                  description: 'Someone reviewed the change.',
                },
              ],
              evidence: [],
              missing: ['tests', 'review'],
              limit_exceeded: true,
            },
          ],
          evidence: [],
          exceptions: [],
          route_backs: [],
          next_action: null,
          report: null,
        }),
      ),
    );
    let exceptionBody: Record<string, unknown> | null = null;
    await page.route(
      '**/api/projects/dev/flow/runs/run-3/exception',
      async (route) => {
        exceptionBody = route.request().postDataJSON();
        items.length = 0;
        await route.fulfill(answer({ id: 'ex-1' }, 201));
      },
    );

    await page.goto('/inbox');
    const title = 'Release checks stopped at “Change and tests”';
    const entry = listRow(page, title);
    const gate = await selectGate(page, title);
    await page.evaluate(() => {
      (window as unknown as { sameDocument: boolean }).sameDocument = true;
    });
    await gate.getByRole('link', { name: 'Open the run' }).click();
    await page.waitForURL(
      (url) => url.pathname === '/projects/dev/flow-console',
    );

    const accept = page.getByRole('button', { name: 'Accept exception…' });
    await accept.click();
    const dialog = page.getByRole('dialog', { name: 'Accept exception' });
    await expect(dialog).toContainText(
      '“Change and tests” will count as passed, although this is missing:',
    );
    await expect(dialog.getByRole('listitem')).toHaveText([
      'The tests pass on the changed files.',
      'Someone reviewed the change.',
    ]);
    await dialog.getByLabel('Reason').fill('Ship blocked on a flaky check');
    await dialog
      .getByRole('button', { name: 'Accept exception', exact: true })
      .click();

    await expect(dialog).not.toBeVisible();
    await expect(accept).toHaveCount(0);
    expect(exceptionBody).toEqual({
      gate: 'verify-gate',
      reason: 'Ship blocked on a flaky check',
      authority: 'the owner',
    });

    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await expect(entry).toHaveCount(0);
    expect(
      await page.evaluate(
        () => (window as unknown as { sameDocument?: boolean }).sameDocument,
      ),
    ).toBe(true);
  });

  test('a gate item deep-links into the Flow run console with the run preselected', async ({
    page,
  }) => {
    await seedOrchestrationRoutes(page);
    await seedDeveloperPreview(page, 'experimentalFlowEnabled');
    await routeEmptyOrdinaryNotifications(page);

    const items = [
      {
        id: 'gate-blocked:run-2:test-gate',
        kind: 'gate-blocked',
        title: 'Blocked: test',
        createdAt: NOW,
        updatedAt: NOW,
        sessionId: 'thread-blocked',
        openHref: '/projects/dev/flow-console?run=run-2',
        source: {
          threadId: 'thread-blocked',
          runId: 'run-2',
          gateId: 'test-gate',
          projectSlug: 'dev',
        },
      },
    ];
    await routeAttention(page, items);
    await page.route('**/api/projects/dev/flow/runs', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [
            {
              run_id: 'run-1',
              definition_id: 'different-flow',
              subject: 'dev',
              status: 'running',
              current_step: 'build',
              updated_at: NOW,
            },
            {
              run_id: 'run-2',
              definition_id: 'station-delivery',
              subject: 'dev',
              status: 'running',
              current_step: 'test',
              updated_at: NOW,
            },
          ],
        }),
      }),
    );
    await page.route('**/api/projects/dev/flow/runs/run-2/console', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            run: {
              run_id: 'run-2',
              definition_id: 'station-delivery',
              definition_version: '1',
              subject: 'dev',
              status: 'running',
              current_step: 'test',
              updated_at: NOW,
            },
            steps: [],
            current_step: 'test',
            open_gates: ['test-gate'],
            gates: [
              {
                id: 'test-gate',
                step_id: 'test',
                status: 'block',
                summary: 'Missing evidence',
                is_open: true,
                expectations: [],
                evidence: [],
                missing: [],
              },
            ],
            evidence: [],
            exceptions: [],
            route_backs: [],
            next_action: null,
            report: null,
          },
        }),
      }),
    );

    await page.goto('/inbox');

    const gate = await selectGate(page, 'Blocked: test');
    const exactConsole = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname ===
          '/api/projects/dev/flow/runs/run-2/console',
    );
    await gate.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Open flow console' }).click();
    expect((await exactConsole).ok()).toBe(true);

    await page.waitForURL(
      (url) => url.pathname === '/projects/dev/flow-console',
    );
    expect(new URL(page.url()).searchParams.get('run')).toBe('run-2');

    // The console preselects the run from ?run= rather than defaulting to
    // whatever run happens to sort first.
    await expect(
      page.getByRole('region', { name: 'Gate test-gate', exact: true }),
    ).toContainText('Missing evidence');
  });
});
