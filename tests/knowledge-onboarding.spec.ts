import { expect, test } from '@playwright/test';
import { openHeaderSettings } from './helpers/orchestration';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.removeItem('station:onboarding-setup-dismissed');
  });
});

/**
 * K4 product coverage (`product` bucket, mocked via `page.route` — mirrors
 * `tests/first-run-zero-provider.spec.ts`'s style): the Obsidian-vault-connect
 * honest-validation-failure path (`ErrorState` rendering the adapter's own
 * `reason` string verbatim, never a generic message), Settings-owned creation,
 * and an empty registry leaving the app toolbar usable.
 */

const CHAT_READY_STATUS = JSON.stringify({
  ready: true,
  acp: { connected: false, connections: [] },
  clis: {},
  prerequisites: [],
  providers: {
    configuredChatReady: true,
    configured: [
      {
        id: 'knowledge-onboarding-mock-runtime',
        type: 'codex',
        enabled: true,
        capabilities: ['llm'],
      },
    ],
    detected: { ollama: false, bedrock: false },
  },
  capabilities: {
    chat: {
      ready: true,
      source: 'knowledge-onboarding-mock-runtime',
    },
  },
});

const ADAPTERS_BODY = JSON.stringify({
  success: true,
  data: [
    { id: 'kit-default-store', displayName: 'Default File Store' },
    { id: 'kit-obsidian-store', displayName: 'Obsidian Vault Store' },
  ],
});

function rootsBody(roots: unknown[]): string {
  return JSON.stringify({ success: true, data: roots });
}

const PERSONAL_ROOT = {
  id: 'root:personal',
  scope: { kind: 'personal' },
  adapterId: 'kit-default-store',
  storeRoot: '/mock/knowledge/personal',
  displayName: 'Personal knowledge store',
  createdAt: '2026-01-01T00:00:00Z',
};

async function mockKnowledgeReadRoutes(
  page: import('@playwright/test').Page,
  options: { status: string; roots: unknown[] },
): Promise<void> {
  await page.route('**/api/**', async (route) => {
    if (await fulfillStationShellRead(route)) return;
    await route.fallback();
  });
  await page.route('**/api/system/status', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: options.status,
    }),
  );
  await page.route('**/api/knowledge/roots', (route) => {
    if (route.request().method() !== 'GET') {
      return route.continue();
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: rootsBody(options.roots),
    });
  });
  await page.route('**/api/knowledge/adapters', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: ADAPTERS_BODY,
    }),
  );
}

test.describe('Knowledge onboarding (product, mocked)', () => {
  test('Obsidian validation tells an adapter rejection from a failed request and recovers with Retry', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const rootWrites: unknown[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (
        request.method() !== 'GET' &&
        pathname.startsWith('/api/knowledge/roots')
      )
        rootWrites.push({ pathname, body: request.postDataJSON() });
    });
    const validation = {
      pathname: '/api/knowledge/roots/validate',
      body: { adapterId: 'kit-obsidian-store', storeRoot: '/mock/not-a-vault' },
    };
    await mockKnowledgeReadRoutes(page, {
      status: CHAT_READY_STATUS,
      roots: [],
    });
    const MOCK_REASON =
      'mock-adapter-reason: this path has no .obsidian/ marker and is not a real vault';
    await page.route('**/api/knowledge/roots/validate', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { ok: false, reason: MOCK_REASON },
        }),
      }),
    );

    await page.goto('/settings?view=knowledge');
    await page.waitForSelector('#section-knowledge', { timeout: 15_000 });
    const section = page.locator('#section-knowledge');

    await section
      .getByRole('button', {
        name: 'Connect an existing Obsidian vault instead',
      })
      .click();
    const vaultPath = section.getByPlaceholder('/path/to/vault');
    await vaultPath.fill('/mock/not-a-vault');
    await section.getByRole('button', { name: 'Check folder' }).click();

    // The adapter's own reason, verbatim — never a generic error message.
    await expect(section.getByText(MOCK_REASON)).toBeVisible({
      timeout: 10_000,
    });
    await expect(section.getByText('Something went wrong.')).toHaveCount(0);
    await expect(
      section.getByRole('button', { name: 'Connect' }),
    ).toBeDisabled();

    const requestFailure = 'The knowledge adapter is temporarily unavailable';
    await page.route('**/api/knowledge/roots/validate', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: requestFailure }),
      }),
    );
    await section.getByRole('button', { name: 'Check folder' }).click();
    const failure = section
      .getByRole('status')
      .filter({ hasText: 'Couldn’t check the folder.' });
    await expect(failure).toContainText('Try again in a moment.');
    await expect(section.getByText(MOCK_REASON)).toHaveCount(0);
    await expect(
      section.getByRole('button', { name: 'Connect' }),
    ).toBeDisabled();
    // The app never repeats a failed check without being asked.
    expect(rootWrites).toEqual([validation, validation]);

    await page.route('**/api/knowledge/roots/validate', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { ok: true } }),
      }),
    );
    await section.getByRole('button', { name: 'Retry' }).click();
    await expect(
      section.getByRole('button', { name: 'Connect' }),
    ).toBeEnabled();
    await expect(failure).toHaveCount(0);
    await expect(vaultPath).toHaveValue('/mock/not-a-vault');
    // Retry sent one more check of the same path and connected nothing.
    expect(rootWrites).toEqual([validation, validation, validation]);
    expect(pageErrors).toEqual([]);
  });

  test('an empty knowledge registry does not block the app toolbar', async ({
    page,
  }) => {
    await mockKnowledgeReadRoutes(page, {
      status: CHAT_READY_STATUS,
      roots: [],
    });

    await page.goto('/');

    await openHeaderSettings(page);
    await expect(page).toHaveURL(/\/settings/);
  });

  test('Settings creates the recommended personal store with one click', async ({
    page,
  }) => {
    await mockKnowledgeReadRoutes(page, {
      status: CHAT_READY_STATUS,
      roots: [],
    });

    let createBody: unknown;
    await page.route('**/api/knowledge/roots', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      createBody = route.request().postDataJSON();
      return route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: PERSONAL_ROOT }),
      });
    });

    await page.goto('/settings?section=knowledge');
    const section = page.locator('#section-knowledge');
    await expect(
      section.getByText('Nothing is added until you choose it.'),
    ).toBeVisible({ timeout: 10_000 });
    await section
      .getByRole('button', { name: 'Create recommended store' })
      .click();
    await expect
      .poll(() => createBody)
      .toEqual({
        scope: { kind: 'personal' },
        adapterId: 'kit-default-store',
      });
  });

  test('Settings shows an existing personal root', async ({ page }) => {
    const rootWrites: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (
        request.method() !== 'GET' &&
        pathname.startsWith('/api/knowledge/roots')
      )
        rootWrites.push(`${request.method()} ${pathname}`);
    });
    await mockKnowledgeReadRoutes(page, {
      status: CHAT_READY_STATUS,
      roots: [PERSONAL_ROOT],
    });

    await page.goto('/settings?section=knowledge');
    const section = page.locator('#section-knowledge');
    await expect(section.getByText(/Personal knowledge is on/)).toBeVisible({
      timeout: 10_000,
    });

    // The location stays folded until asked for, and opens from the keyboard.
    const summary = section.locator('summary', {
      hasText: 'Personal knowledge store · Default File Store',
    });
    const path = section.getByText('/mock/knowledge/personal');
    await expect(summary).toBeVisible();
    await expect(path).toBeHidden();
    // The launch screen keeps the keyboard until it closes over the ready page.
    await expect(
      page.getByRole('dialog', { name: 'Starting Station', exact: true }),
    ).toHaveCount(0);
    await summary.press('Enter');
    await expect(path).toBeVisible();
    await expect(summary).toBeFocused();
    await page.keyboard.press('Space');
    await expect(path).toBeHidden();
    expect(rootWrites).toEqual([]);
  });
});
