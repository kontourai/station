/** Real owner/runtime/browser proof. Only the managed runner's disposable home is seeded. */
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { Page } from '@playwright/test';
import { getOrchestrationDatabasePath } from '../src-server/domain/migrations/003-orchestration-events';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../src-server/services/identity/principal-resolver';
import { EventStore } from '../src-server/services/orchestration/event-store';
import { expect, test } from './helpers/authenticated-request';
import { contrastRatio } from './helpers/color-contrast';
import { resolveE2EApiBase } from './helpers/e2e-target';
import {
  test as fixtureTest,
  rejectUnexpectedFixtureRequest,
} from './helpers/fixture-audit';

function runnerOwnedHome(): string {
  const home = process.env.STATION_E2E_HOME;
  const ui = process.env.STATION_E2E_UI_DIR;
  if (
    process.env.STATION_E2E_RUNNER !== '1' ||
    !home ||
    !isAbsolute(home) ||
    !ui ||
    !isAbsolute(ui)
  )
    throw new Error(
      'Exact search proof requires the managed runner-owned disposable home.',
    );
  const instance = basename(ui).replace(/^dist-ui-/, '');
  if (
    !/^e2e-product-\d+-[a-z0-9]+$/.test(instance) ||
    realpathSync(dirname(ui)) !== realpathSync(process.cwd())
  )
    throw new Error('Exact search proof refused an unowned runner instance.');
  const recordPath = join(
    process.cwd(),
    '.station',
    'instances',
    `${instance}.json`,
  );
  const stat = lstatSync(recordPath);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536)
    throw new Error(
      'Exact search proof requires a bounded launcher registry record.',
    );
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  if (
    record.homeSource !== '--temp-home' ||
    record.instanceId !== instance ||
    realpathSync(record.cwd) !== realpathSync(process.cwd()) ||
    realpathSync(record.baseDir) !== realpathSync(home) ||
    record.uiPort !== Number(new URL(process.env.PW_BASE_URL ?? '').port)
  )
    throw new Error(
      'Exact search proof refused a home not attested by this runner launch.',
    );
  return realpathSync(home);
}

async function checkWorkspaceSearch(
  page: Page,
  needle: string,
  threadId: string,
) {
  const testInfo = test.info();
  await page.goto('/');
  await page
    .getByRole('banner')
    .getByRole('button', { name: /Search or run a command/ })
    .click();
  await page.getByRole('button', { name: 'Search tasks and messages' }).click();
  const workspace = page.getByRole('dialog', { name: 'Search this Station' });
  const field = workspace.getByRole('combobox');
  await field.fill(needle);
  const earlier = workspace.getByRole('option', {
    name: /^Prepare the heliotrope release checklist/,
  });
  const recent = workspace.getByRole('option', {
    name: /^Confirm the heliotrope release date/,
  });
  await expect(recent).toHaveAttribute('aria-selected', 'true');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      for (const option of [recent, earlier]) {
        await expect(option.locator('mark').first()).toBeInViewport({
          ratio: 1,
        });
        expect(
          await option.evaluate((el) => el.getBoundingClientRect().height),
        ).toBeGreaterThanOrEqual(44);
      }
      await test.info().attach(`workspace-${width}-${theme}`, {
        contentType: 'image/png',
        body: await workspace.screenshot({
          path: testInfo.outputPath(`workspace-${width}-${theme}.png`),
        }),
      });
    }
  }
  await earlier.click();
  const reading = page.getByRole('dialog', { name: 'Matched message' });
  const text = reading.getByRole('region', { name: 'Exact matched message' });
  await expect(text).toHaveAttribute(
    'data-search-event-id',
    `${threadId}:exact`,
  );
  await expect(text).toBeFocused();
  await expect(reading.getByText(/Text page 1/)).toBeInViewport({ ratio: 1 });
  await reading.screenshot({ path: testInfo.outputPath('reading.png') });
  await reading.getByRole('button', { name: 'Next page' }).click();
  await expect(text).toContainText('Second canonical text page');
  await reading.getByText('Details', { exact: true }).click();
  const event = reading.getByText(`${threadId}:exact`, { exact: true });
  await expect(event).toBeInViewport({ ratio: 1 });
  expect(
    await reading.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await reading.screenshot({ path: testInfo.outputPath('details.png') });
  await reading.getByRole('button', { name: 'Previous page' }).click();
  await expect(text).toContainText('Prepare the heliotrope release checklist');
  await expect(text).toBeFocused();
  await expect(reading.getByText(/Text page 1/)).toBeInViewport({ ratio: 1 });
  await reading.getByRole('button', { name: 'Back to search' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(needle);
  await expect(earlier).toHaveAttribute('aria-selected', 'true');
  await page.setViewportSize({ width: 1440, height: 900 });
  await field.fill('archived');
  const matches = workspace.getByRole('option');
  await expect(matches.nth(5)).toBeVisible();
  await field.press('ArrowUp');
  const last = matches.last();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeInViewport();
  await field.press('Enter');
  await expect(text).toContainText('archived');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.evaluate(() => {
    document.documentElement.dataset.density = 'compact';
    document.documentElement.style.setProperty('--st-font-scale', '1.25');
  });
  await reading.getByRole('button', { name: 'Back to search' }).click();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(last.locator('mark')).toBeInViewport({ ratio: 1 });
  await workspace.screenshot({ path: testInfo.outputPath('compact.png') });
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--st-font-scale', '0.9'),
  );
  expect(
    await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
  ).toBeGreaterThanOrEqual(16);
  await field.press('Escape');
  await expect(workspace).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('workspace search and Global find restore the selected historical message', async ({
  page,
  authenticatedRequest,
}) => {
  test.setTimeout(60_000);
  const home = runnerOwnedHome();
  const store = new EventStore(getOrchestrationDatabasePath(home));
  const a = `search-a-${randomUUID()}`;
  const b = `search-b-${randomUUID()}`;
  const needle = 'heliotrope release';
  const prefix = 'Prepare the heliotrope release checklist. ';
  const context =
    'Verify the release notes, review the rollback plan and confirm the deployment window with the team. ';
  const body =
    prefix +
    context
      .repeat(Math.ceil(4096 / context.length))
      .slice(0, 4096 - prefix.length) +
    'Second canonical text page from historical A.';
  const seed = (threadId: string, content: string, createdAt: string) => {
    store.upsertSession({
      provider: 'claude',
      threadId,
      status: 'ready',
      controlMode: 'read-only-attached',
      createdAt,
      updatedAt: createdAt,
    });
    store.appendEvent({
      eventId: `${threadId}:start`,
      threadId,
      sessionId: threadId,
      provider: 'claude',
      createdAt,
      method: 'session.started',
      metadata: {
        userId: LOCAL_OPERATOR_PRINCIPAL_ID,
        agentSlug: 'retired-search-agent',
      },
    });
    store.appendEvent({
      eventId: `${threadId}:exact`,
      threadId,
      turnId: `${threadId}:turn`,
      provider: 'claude',
      createdAt,
      method: 'turn.started',
      prompt: content,
    });
  };
  const previewUrl = `${resolveE2EApiBase()}/api/feature-previews/global-find`;
  let original: boolean | undefined;
  async function setPreview(enabled: boolean) {
    const result = await authenticatedRequest.put(previewUrl, {
      data: { enabled },
    });
    expect(result.ok()).toBe(true);
  }
  try {
    const catalog = await authenticatedRequest.get(
      `${resolveE2EApiBase()}/api/feature-previews`,
    );
    expect(catalog.ok()).toBe(true);
    const preview = (await catalog.json()).data.find(
      (entry: { id: string }) => entry.id === 'global-find',
    );
    expect(preview).toBeDefined();
    original = preview.enabled;
    if (original) await setPreview(false);
    seed(a, body, '2026-09-03T00:00:00.000Z');
    store.reserveNextConversationSession({
      conversationId: a,
      predecessorSessionId: a,
      proposedSessionId: b,
      createdAt: '2026-09-04T00:00:00.000Z',
    });
    seed(
      b,
      `Confirm the ${needle} date with Support.`,
      '2026-09-04T00:00:00.000Z',
    );
    for (let index = 0; index < 25; index++)
      store.appendEvent({
        eventId: `${a}:later-${index}`,
        threadId: a,
        turnId: `${a}:later-turn-${index}`,
        provider: 'claude',
        method: 'turn.started',
        createdAt: new Date(Date.UTC(2026, 8, 3, 1, index)).toISOString(),
        prompt: `${'W'.repeat(80)} archived report ${index} ${context.repeat(2)}`,
      });
    expect(store.conversationSessions(a).at(-1)?.sessionId).toBe(b);
    expect(
      store
        .listEventWindowByTurn(a, { turnLimit: 10 })
        .events.some((entry) => entry.payload.eventId === `${a}:exact`),
    ).toBe(false);
    await checkWorkspaceSearch(page, needle, a);
    await setPreview(true);
    const legacyReads: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/conversations/search')
        legacyReads.push(request.url());
    });
    await page.goto('/');
    await page
      .getByRole('banner')
      .getByRole('button', { name: /Search or run a command/ })
      .click();
    const search = page.getByRole('dialog', {
      name: 'Search this Station',
      exact: true,
    });
    const input = search.getByRole('combobox', { name: 'Search', exact: true });
    await expect(input).toBeFocused();
    const [results] = await Promise.all([
      page.waitForResponse(
        (response) => {
          const request = response.request();
          return (
            request.method() === 'POST' &&
            new URL(response.url()).pathname === '/api/search' &&
            request.postDataJSON()?.query === needle
          );
        },
        { timeout: 30_000 },
      ),
      input.fill(needle),
    ]);
    expect(results.ok()).toBe(true);
    const historical = search
      .getByRole('listbox')
      .getByRole('option', { name: /Read matched message/ })
      .filter({
        hasText: prefix.trim(),
        hasNotText: 'Confirm the heliotrope release date',
      });
    await expect(historical).toBeVisible();
    const count = await search.getByRole('listbox').getByRole('option').count();
    for (let step = 0; step < count; step++) {
      if ((await historical.getAttribute('aria-selected')) === 'true') break;
      await input.press('ArrowDown');
    }
    await expect(historical).toHaveAttribute('aria-selected', 'true');
    await input.press('Enter');
    const inspector = page.getByRole('dialog', {
      name: 'Matched message',
    });
    await expect(inspector).toBeVisible();
    const exact = inspector.getByRole('region', {
      name: 'Exact matched message',
    });
    await expect(exact).toHaveAttribute('data-search-event-id', `${a}:exact`);
    await expect(exact).toContainText(prefix.trim());
    await expect(exact).toBeFocused();
    await expect(inspector).not.toContainText(
      'Confirm the heliotrope release date',
    );
    await expect(inspector).toContainText('Agent: retired-search-agent');
    await inspector.getByRole('button', { name: 'Next page' }).click();
    await expect(exact).toContainText(
      'Second canonical text page from historical A.',
    );
    await expect(inspector).not.toContainText(prefix.trim());
    await expect(exact).toBeFocused();
    await inspector
      .getByRole('button', { name: /Back to (search|results)/ })
      .click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(needle);
    expect(legacyReads).toEqual([]);
    await expect(historical).toHaveAttribute('aria-selected', 'true');
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(historical).toBeInViewport();
        const filters = search.getByRole('group', { name: 'Result type' });
        const targets = await filters
          .getByRole('button')
          .evaluateAll((buttons) =>
            buttons.map((button) => {
              const { y, width, height } = button.getBoundingClientRect();
              return { y, width, height };
            }),
          );
        expect(targets).toHaveLength(5);
        expect(new Set(targets.map(({ y }) => y)).size).toBe(1);
        expect(
          targets.every(({ width, height }) => width >= 44 && height >= 44),
        ).toBe(true);
        const current = search.getByRole('option', {
          name: /Confirm the heliotrope release date.*Read matched message/,
        });
        await expect(current).toHaveAccessibleName(
          /^Confirm the heliotrope release date/,
        );
        for (const match of [current, historical]) {
          await expect(match.locator('mark').first()).toBeInViewport({
            ratio: 1,
          });
        }
        await test.info().attach(`global-find-${width}-${theme}`, {
          contentType: 'image/png',
          body: await search.screenshot(),
        });
      }
    }
    await page.setViewportSize({ width: 390, height: 430 });
    await input.press('ArrowUp');
    await input.press('ArrowDown');
    await expect(historical).toHaveAttribute('aria-selected', 'true');
    await expect(historical.getByText('Read matched message')).toBeInViewport();
  } finally {
    try {
      store.deleteThread(b);
      store.deleteThread(a);
      await expect.poll(() => store.close().kind).toBe('closed');
    } finally {
      if (original !== undefined) await setPreview(original);
    }
  }
});

const projectSearchTest = fixtureTest.extend<{ slug: string }>({
  // WebKit can bypass the mocked search responses on a worker-controlled page.
  serviceWorkers: 'block',
  slug: async ({ page, baseURL }, use) => {
    const slug = `search-fixture-${randomUUID().slice(0, 8)}`;
    const headers = { Origin: baseURL! };
    const project = await page.request.post('/api/projects', {
      data: { name: 'Search fixture', slug },
      headers,
    });
    expect(project.status()).toBe(201);
    try {
      await use(slug);
    } finally {
      const url = `/api/projects/${slug}`;
      expect((await page.request.delete(url, { headers })).status()).toBe(200);
      expect((await page.request.get(url)).status()).toBe(404);
    }
  },
});

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark'] as const) {
    projectSearchTest(
      `Project search fits ${width} in ${theme} and reports a removed scope`,
      async ({ page, slug }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        let unavailable = true;
        let attempts = 0;
        // Search asks for `?include=provider` (#4834), so match the path,
        // not the URL.
        await page.route(
          (url) => url.pathname === '/api/search',
          async (route) => {
            if (route.request().method() !== 'POST')
              return rejectUnexpectedFixtureRequest(route);
            const request = route.request().postDataJSON();
            expect(request.filters.projectId).toBe(slug);
            if (request.query === 'removed scope') {
              await route.fulfill({
                status: 400,
                json: {
                  success: false,
                  error: 'Unknown project',
                  code: 'project_not_found',
                },
              });
              return;
            }
            if (request.query === 'unavailable fixture') attempts++;
            if (request.query === 'unavailable fixture' && unavailable) {
              await route.fulfill({
                status: 503,
                json: { success: false, error: 'Search unavailable' },
              });
              return;
            }
            const version = 'station.unified-search/v1';
            const providerId = 'station.tasks';
            const owner = { kind: 'station', stationId: 'fixture-station' };
            await route.fulfill({
              json: {
                success: true,
                data: {
                  version,
                  state:
                    request.query === 'no matches' ? 'complete' : 'partial',
                  sources: [
                    {
                      providerId,
                      owner,
                      state:
                        request.query === 'no matches'
                          ? 'available'
                          : 'partial',
                    },
                  ],
                  results: Array.from(
                    { length: request.query === 'no matches' ? 0 : 12 },
                    (_, index) => ({
                      version,
                      owner,
                      providerId,
                      id: `fixture-task-${index}`,
                      key: `fixture-key-${index}`,
                      kind: 'task',
                      title: `Release checklist ${index + 1}`,
                      snippet:
                        'Review the deployment checklist before shipping.',
                      scope: {
                        projectId: slug,
                        taskId: `fixture-task-${index}`,
                      },
                      matchedFields: ['title'],
                      currentness: {
                        state: 'current',
                        observedAt: '2026-01-01T00:00:00.000Z',
                      },
                      relevance: 1,
                      openIntent: {
                        kind: 'task',
                        projectId: slug,
                        taskId: `fixture-task-${index}`,
                      },
                    }),
                  ),
                },
              },
            });
          },
        );

        await page.goto(`/projects/${slug}`);
        const trigger = page.getByRole('button', {
          name: width === 390 ? 'Search project' : 'Search',
          exact: true,
        });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        if (width === 390) {
          const size = await trigger.boundingBox();
          expect(
            Math.min(size?.width ?? 0, size?.height ?? 0),
          ).toBeGreaterThanOrEqual(44);
        }
        await trigger.click();
        const palette = page.getByRole('dialog', { name: 'Search project' });
        const input = palette.getByRole('combobox');
        await input.fill('release');
        await expect(palette.getByRole('option')).toHaveCount(12);
        await expect(palette.getByText('Partial', { exact: true })).toHaveCount(
          1,
        );
        await expect(
          palette.getByRole('listbox').getByText('Partial'),
        ).toHaveCount(0);
        const selected = palette.getByRole('option', { selected: true });
        const edge = await selected.evaluate((row) => {
          const style = getComputedStyle(row, '::after');
          return {
            content: style.content,
            width: style.borderInlineStartWidth,
          };
        });
        expect(edge).toEqual({ content: '""', width: '2px' });
        await expect(selected).toHaveAccessibleName(
          'Release checklist 1 Task Review the deployment checklist before shipping.',
        );
        const match = selected.locator('mark');
        await expect(match).toHaveText('Release');
        for (const part of [
          selected.locator('.command-palette__option-label'),
          match,
          selected.getByText('Task', { exact: true }),
          selected.getByText(
            'Review the deployment checklist before shipping.',
            { exact: true },
          ),
        ]) {
          expect(
            await contrastRatio(part),
            part.toString(),
          ).toBeGreaterThanOrEqual(5);
        }
        const bounds = await palette.boundingBox();
        expect(bounds!.width).toBeLessThanOrEqual(width);
        if (width === 390) {
          const field = palette.locator('.workspace-search__field');
          const fieldBounds = (await field.boundingBox())!;
          const results = palette.getByRole('listbox');
          await input.press('ArrowUp');
          await expect(palette.getByRole('option').last()).toHaveAttribute(
            'aria-selected',
            'true',
          );
          expect(
            await results.evaluate((list) => list.scrollTop),
          ).toBeGreaterThan(0);
          expect((await field.boundingBox())!.y).toBeCloseTo(fieldBounds.y, 0);
          expect((await results.boundingBox())!.y).toBeGreaterThanOrEqual(
            fieldBounds.y + fieldBounds.height,
          );
        }
        await palette.screenshot({
          path: testInfo.outputPath(`project-search-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await input.fill('removed scope');
        await expect(
          palette.getByText("Can't find that project on this Station."),
        ).toBeVisible();
        await expect(
          palette.getByRole('button', { name: 'Retry' }),
        ).toHaveCount(0);
        await palette.screenshot({
          path: testInfo.outputPath(`search-unknown-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await input.fill('no matches');
        await expect(
          palette.getByText('No matching work in this project'),
        ).toBeVisible();
        await palette.screenshot({
          path: testInfo.outputPath(`search-empty-${width}-${theme}.png`),
          animations: 'disabled',
        });
        await input.fill('unavailable fixture');
        await expect(palette.getByText(/^Couldn't search /)).toBeVisible();
        await expect(
          palette.getByRole('button', { name: 'Retry' }),
        ).toBeVisible();
        await palette.screenshot({
          path: testInfo.outputPath(`search-unavailable-${width}-${theme}.png`),
          animations: 'disabled',
        });

        expect(attempts).toBe(1);
        unavailable = false;
        await palette.getByRole('button', { name: 'Retry' }).click();
        await expect(palette.getByRole('option')).toHaveCount(12);
        expect(attempts).toBe(2);
        await input.press('Escape');
        await expect(palette).toBeHidden();
        await expect(trigger).toBeFocused();

        await page.route('**/api/feature-previews', async (route) => {
          if (route.request().method() !== 'GET')
            return rejectUnexpectedFixtureRequest(route);
          const response = await route.fetch();
          expect(response.ok()).toBe(true);
          const catalog = await response.json();
          const preview = catalog.data.find(
            (item: { id: string }) => item.id === 'global-find',
          );
          expect(preview).toBeDefined();
          preview.enabled = true;
          await route.fulfill({ response, json: catalog });
        });
        const previewCatalog = page.waitForResponse((response) =>
          response.url().endsWith('/api/feature-previews'),
        );
        const [catalog] = await Promise.all([previewCatalog, page.reload()]);
        expect(await catalog.finished()).toBeNull();
        await trigger.click();
        const globalFind = page.getByRole('dialog', { name: 'Search project' });
        const scope = globalFind.getByRole('combobox', {
          name: 'Project scope',
        });
        await expect(
          scope.getByRole('option', { name: 'All projects', exact: true }),
        ).toHaveCount(1);
        await globalFind
          .getByRole('combobox', { name: 'Search' })
          .fill('removed scope');
        await expect(
          globalFind.getByRole('button', { name: 'Search all projects' }),
        ).toBeVisible();
        await globalFind.screenshot({
          path: testInfo.outputPath(
            `global-find-unknown-${width}-${theme}.png`,
          ),
          animations: 'disabled',
        });
      },
    );
  }
}
