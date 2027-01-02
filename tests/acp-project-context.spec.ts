/**
 * E2E: ACP connections + project context in chat sessions
 *
 * Verifies:
 * 1. ACP connections render from the current Agents surface
 * 2. The persisted engine-default Agent exposes its connection details
 * 3. New chat inherits the active project context
 */
import { expect, type Page, type Route } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';

const STATUS_ACP_CONNECTED = {
  ready: true,
  acp: {
    connected: true,
    connections: [{ id: 'kiro', status: 'available' }],
  },
  clis: { 'kiro-cli': true },
  prerequisites: [],
};

const ACP_CONNECTIONS = [
  {
    id: 'kiro',
    name: 'kiro-cli',
    command: 'kiro-cli',
    args: ['acp'],
    icon: '/kiro-icon.png',
    enabled: true,
    status: 'available',
    modes: [{ id: 'chat', name: 'Chat' }],
    sessionId: 'sess-123',
    mcpServers: [],
    currentModel: 'claude-sonnet-4-20250514',
  },
];

const TEST_PROJECTS = [
  {
    id: 'p1',
    slug: 'my-project',
    name: 'My Project',
    icon: '🚀',
    description: 'Test project',
    hasWorkingDirectory: true,
    workingDirectory: '/tmp/my-project',
    layoutCount: 1,
    hasKnowledge: false,
  },
];

const AGENTS = [
  {
    slug: 'station',
    name: 'Station',
    description: 'System default Agent',
    source: 'local',
    engineId: 'station',
    engineDisplayName: 'Station',
    engineDefault: true,
    available: true,
  },
  {
    slug: 'kiro',
    name: 'Kiro',
    description: 'Kiro engine-default Agent',
    source: 'acp',
    engineId: 'kiro',
    engineDisplayName: 'kiro-cli',
    engineConnectionType: 'acp',
    engineDefault: true,
    available: true,
    execution: { agentConnectionId: 'kiro' },
  },
];

// Ready, but with no sign-in check recorded: Station lists it as "Not checked".
const KIRO_CONNECTION = agentConnectionFixture({
  id: 'kiro',
  type: 'acp',
  name: 'kiro-cli',
});

function seedRoutes(page: Page) {
  // These fixtures model reads only; a write to one of them fails the test.
  const readRoute = (url: string, fulfill: (route: Route) => Promise<void>) =>
    page.route(url, (route) =>
      route.request().method() === 'GET'
        ? fulfill(route)
        : rejectUnexpectedFixtureRequest(route),
    );
  return Promise.all([
    readRoute('**/api/system/status', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(STATUS_ACP_CONNECTED),
      }),
    ),
    readRoute('**/acp/connections', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: ACP_CONNECTIONS }),
      }),
    ),
    readRoute('**/api/projects', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: TEST_PROJECTS }),
      }),
    ),
    readRoute('**/api/projects/my-project', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            ...TEST_PROJECTS[0],
            agents: ['station', 'kiro'],
            workingDirectory: '/tmp/my-project',
          },
        }),
      }),
    ),
    readRoute('**/api/projects/my-project/layouts', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
    readRoute('**/api/agents', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: AGENTS }),
      }),
    ),
    readRoute('**/api/agents/kiro', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: AGENTS[1] }),
      }),
    ),
    readRoute('**/config/app', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { apiBase: '', defaultModel: 'gpt-5.5' },
        }),
      }),
    ),
    page.route('**/events', (r) => r.abort()),
    readRoute('**/api/system/capabilities', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          voice: { stt: [], tts: [] },
          context: { providers: [] },
        }),
      }),
    ),
    readRoute('**/api/conversations**', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ conversations: [] }),
      }),
    ),
    readRoute('**/api/connections/agents', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: [KIRO_CONNECTION],
          failures: [],
        }),
      }),
    ),
    readRoute('**/api/connections/models', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: [] }),
      }),
    ),
  ]);
}

test.describe('ACP + Project Context', () => {
  test('ACP-backed default Agent renders with a clean Engine chip', async ({
    page,
  }) => {
    await seedRoutes(page);
    await page.goto('/agents');
    const readyMade = page.getByRole('region', { name: 'Ready-made' });
    const kiroLink = readyMade.getByRole('link', { name: 'Kiro', exact: true });
    await expect(kiroLink).toBeVisible();
    await expect(kiroLink).toHaveAttribute('href', '/agents/kiro');
    // `has` resolves inside each row, so its link is not scoped to the region.
    const kiroRow = readyMade.locator('.agents-list__row').filter({
      has: page.getByRole('link', { name: 'Kiro', exact: true }),
    });
    await expect(kiroRow.getByText('Kiro', { exact: true })).toHaveCount(1);
    await expect(
      kiroRow.getByText('Not checked', { exact: true }),
    ).toBeVisible();
    await expect(kiroRow.getByText('Ready', { exact: true })).toHaveCount(0);
    await expect(kiroRow).not.toContainText('ACP');
  });

  test('ACP-backed default Agent shows its engine-owned connection', async ({
    page,
  }) => {
    await seedRoutes(page);
    await page.goto('/agents');
    await page
      .getByRole('region', { name: 'Ready-made' })
      .getByRole('link', { name: 'Kiro', exact: true })
      .click();
    await expect(page).toHaveURL(/\/agents\/kiro$/);
    await page
      .getByRole('button', { name: 'Configure in Customize', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/engines\/kiro/);
  });

  test('new chat can explicitly select a project from the current catalog', async ({
    page,
  }) => {
    await seedRoutes(page);
    await page.goto('/');
    // Home's start composer chooses the project on its project chip, from
    // the current catalog.
    const composer = page.getByRole('form', { name: 'Start work' });
    await composer.getByRole('button', { name: /^Project: / }).click();
    await page
      .getByRole('dialog', { name: 'Choose project' })
      .getByRole('button', { name: /My Project|my-project/ })
      .click();
    await expect(
      composer.getByRole('button', {
        name: /^Project: (My Project|my-project)$/,
      }),
    ).toBeVisible();
  });
});
