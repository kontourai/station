import { expect, type Page, test } from '@playwright/test';
import { assertFirstRunEngineChoice } from './helpers/first-run-engine-choice';
import { firstRunEngines } from './helpers/first-run-engines-fixture';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

const SEED_STORAGE = `
  window.localStorage.setItem('station-connect-connections', JSON.stringify([
    { id: 'c1', name: 'Dev Server', url: window.location.origin, lastConnected: ${Date.now()} }
  ]));
  window.localStorage.setItem('station-connect-connections-active', 'c1');
`;

/** A Station that is not ready for chat and has nothing configured. */
const UNCONFIGURED_STATUS = {
  ready: false,
  prerequisites: [],
  acp: { connected: false, connections: [] },
  providers: {
    configuredChatReady: false,
    configured: [],
    detected: { ollama: false, bedrock: false },
  },
  recommendation: {
    code: 'unconfigured',
    type: 'connections',
    actionLabel: 'Open Customize',
    title: 'No usable AI path is configured yet',
    detail:
      'Start Ollama locally or add a provider/runtime connection to make Station ready for first-run chat.',
  },
  clis: {},
};

/**
 * Opens Home and waits for the system status read, so what is absent is the
 * status's answer rather than a page that has not asked yet.
 */
async function gotoWithStatusRead(page: Page): Promise<void> {
  const status = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/system/status',
  );
  await page.goto('/');
  await status;
}

/**
 * `engines` are the connections Station found. With none, first-run Home is
 * the engine choice (`first-run-05`) and offers no "Add a project"; with one,
 * Home lists it and the plain ways on come back.
 */
async function mockUnconfiguredStation(
  page: Page,
  engines: readonly unknown[] = [],
): Promise<void> {
  await page.route('**/api/**', async (route) => {
    if (await fulfillStationShellRead(route)) return;
    await route.fallback();
  });
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(UNCONFIGURED_STATUS),
    }),
  );
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: [] }),
    }),
  );
  await page.route('**/api/connections/agents', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: engines }),
    }),
  );
}

test.describe('Home on a Station that needs setup', () => {
  test('runtime availability keeps the app usable without a setup overlay', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(SEED_STORAGE);

    await page.route('**/api/system/status', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...UNCONFIGURED_STATUS,
          recommendation: {
            code: 'runtime-only',
            type: 'runtimes',
            actionLabel: 'Review runtimes',
            title: 'A runtime is available before chat is configured',
            detail:
              'Connected runtimes are detectable, but there is still no explicit chat-capable model connection configured.',
          },
          clis: { codex: true },
        }),
      }),
    );
    await page.route('**/api/connections/agents', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    );

    await gotoWithStatusRead(page);
    await expect(page.getByRole('button', { name: 'Toggle menu' })).toBeVisible(
      { timeout: 10000 },
    );
    await expect(page.getByTestId('setup-launcher')).toHaveCount(0);
  });

  test('a zero-project first run shows Home, not a launcher or the New Project modal', async ({
    page,
  }) => {
    await page.addInitScript(SEED_STORAGE);
    await mockUnconfiguredStation(page);

    await gotoWithStatusRead(page);

    // No engine found: Home is the engine choice, not a launcher or a dialog.
    await assertFirstRunEngineChoice(page, { timeout: 10000 });
    await expect(page.getByTestId('setup-launcher')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toHaveCount(0);
  });

  test('opens New Project only on an explicit request', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(SEED_STORAGE);
    // An engine is found, so Home offers "Add a project" beside it.
    await mockUnconfiguredStation(page, firstRunEngines);

    await gotoWithStatusRead(page);

    const addProject = page
      .getByRole('navigation', { name: 'Next steps' })
      .getByRole('button', { name: 'Add a project' });
    await expect(addProject).toBeVisible({ timeout: 10000 });
    await addProject.click();
    await expect(
      page.getByRole('heading', { name: 'New Project' }),
    ).toBeVisible({ timeout: 10000 });
  });
});
