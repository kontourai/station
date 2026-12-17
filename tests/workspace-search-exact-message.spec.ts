/** Real owner/runtime/browser proof. Only the managed runner's disposable home is seeded. */
import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { Page } from '@playwright/test';
import { getOrchestrationDatabasePath } from '../src-server/domain/migrations/003-orchestration-events';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../src-server/services/identity/principal-resolver';
import { EventStore } from '../src-server/services/orchestration/event-store';
import { expect, test } from './helpers/authenticated-request';
import { resolveE2EApiBase } from './helpers/e2e-target';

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
