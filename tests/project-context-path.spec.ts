import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import type {
  BrowserPaneAccessView,
  BrowserSessionView,
} from '@kontourai/station-contracts/workspace-browser-pane';
import { expect, type Page } from '@playwright/test';
import { agentConnectionFixture } from './helpers/connection-fixtures';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';

/**
 * The leading ~ and / used to move within paths under RTL truncation
 * (archive#304). #4898 moved the dock's Project choice to the start composer.
 * Check that the full resolved folder still reaches that composer in order.
 */

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

const PROJECTS = [
  {
    id: 'home-proj',
    slug: 'home-proj',
    name: 'Home Project',
    workingDirectory: '~/dev/github/kontourai',
    hasWorkingDirectory: true,
    layoutCount: 0,
  },
  {
    id: 'abs-proj',
    slug: 'abs-proj',
    name: 'Abs Project',
    workingDirectory: '/opt/tools/depot',
    hasWorkingDirectory: true,
    layoutCount: 0,
  },
];

// Two ready definitions keep New on the chooser path.
const AGENTS: EnrichedAgentProjection[] = ['claude', 'claude-alternate'].map(
  (slug) => ({
    slug: agentId(slug),
    name: slug === 'claude' ? 'Claude Runtime' : 'Alternate Claude Runtime',
    description: 'Connected Claude test runtime',
    source: 'local',
    model: 'model-selected',
    execution: {
      agentConnectionId: engineConnectionId('claude'),
      modelId: 'model-selected',
    },
  }),
);

async function mockShell(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('station-connect-connections-active', 'ctx');
    localStorage.setItem(
      'station-connect-connections',
      JSON.stringify([{ id: 'ctx', name: 'Ctx', url: location.origin }]),
    );
  });
  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill(
      json({
        schemaVersion: 1,
        environmentId: '11111111-1111-4111-8111-111111111111',
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
      }),
    ),
  );
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/orchestration/sessions/read-model')
      return route.fulfill(json({ success: true, data: [] }));
    if (path === '/api/agents')
      return route.fulfill(
        json({
          success: true,
          data: AGENTS,
        }),
      );
    if (path === '/api/connections/agents')
      return route.fulfill(
        json({
          success: true,
          data: [
            agentConnectionFixture({
              id: 'claude',
              kind: 'agent',
              type: 'claude',
              name: 'Claude Runtime',
              enabled: true,
              capabilities: ['agent-runtime'],
              config: {
                executionClass: 'external',
                defaultModel: 'model-selected',
              },
              status: 'ready',
              runtimeCatalog: {
                source: 'live',
                models: [
                  {
                    id: 'model-selected',
                    name: 'Selected Test Model',
                    originalId: 'model-selected',
                  },
                ],
                builtInModels: [],
              },
              prerequisites: [],
            }),
          ],
        }),
      );
    if (path === '/api/projects')
      return route.fulfill(json({ success: true, data: PROJECTS }));
    const browserAccessProject = PROJECTS.find(
      (project) => path === `/api/browser/projects/${project.slug}/access`,
    );
    if (route.request().method() === 'GET' && browserAccessProject) {
      const access: BrowserPaneAccessView = {
        projectId: browserAccessProject.id,
        role: 'operator',
        principalKey: 'operator',
        operator: true,
        browser: 'not-ready',
      };
      return route.fulfill(json({ success: true, data: access }));
    }
    if (
      route.request().method() === 'GET' &&
      path === '/api/browser/sessions' &&
      PROJECTS.some(
        (project) =>
          project.slug ===
          new URL(route.request().url()).searchParams.get('projectSlug'),
      )
    ) {
      const sessions: BrowserSessionView[] = [];
      return route.fulfill(json({ success: true, data: sessions }));
    }
    if (
      route.request().method() === 'GET' &&
      PROJECTS.some(
        (project) => path === `/api/projects/${project.slug}/chat-defaults`,
      )
    ) {
      return route.fulfill({
        status: 404,
        json: { success: false, error: 'Not found' },
      });
    }
    const projectMatch = path.match(/^\/api\/projects\/([^/]+)$/);
    if (projectMatch) {
      const project = PROJECTS.find((p) => p.slug === projectMatch[1]);
      if (project) return route.fulfill(json({ success: true, data: project }));
    }
    if (path === '/api/system/status')
      return route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          providers: {
            configuredChatReady: true,
            configured: [],
            detected: {},
          },
          capabilities: {
            chat: { ready: true },
            runtime: { ready: false },
            knowledge: { ready: false },
            acp: { ready: false },
          },
          prerequisites: [],
          clis: {},
        }),
      );
    if (path === '/api/system/identity')
      return route.fulfill(
        json({
          environmentId: '11111111-1111-4111-8111-111111111111',
          bootId: 'ctx-boot',
        }),
      );
    if (path === '/api/system/capabilities')
      return route.fulfill(
        json({ voice: { stt: [], tts: [] }, context: { providers: [] } }),
      );
    if (path === '/api/attention')
      return route.fulfill(
        json({ success: true, data: { items: [], pendingCount: 0 } }),
      );
    if (
      route.request().method() === 'GET' &&
      PROJECTS.some(
        (project) => path === `/api/projects/${project.slug}/layouts`,
      )
    )
      return route.fulfill(json({ success: true, data: [] }));
    if (route.request().method() === 'GET' && path === '/api/coding/git/status')
      return route.fulfill({
        status: 503,
        json: {
          success: false,
          error: 'Git status is outside this path-display fixture',
        },
      });
    if (await fulfillStationShellRead(route)) return;
    return rejectUnexpectedFixtureRequest(route);
  });
  await page.route('**/config/app', (route) =>
    route.fulfill(
      json({ success: true, data: { defaultModel: 'test-model' } }),
    ),
  );
  await page.route('**/events', (route) => route.abort());
}

async function bindChatToProject(page: Page, project: string) {
  const dock = page.getByRole('region', { name: 'Dock', exact: true });
  await dock.getByRole('button', { name: 'New chat', exact: true }).click();
  const draft = dock.getByRole('region', { name: 'New chat', exact: true });
  const picker = page.getByRole('dialog', { name: 'Choose project' });
  await draft.getByRole('button', { name: /^Project: / }).click();
  await picker.locator(`[data-context-value="${project}"]`).click();
  await expect(picker).toBeHidden();
  return draft;
}

for (const scenario of [
  {
    label: 'home-relative (~) path keeps its tilde at the start',
    project: 'home-proj',
    name: 'Home Project',
    expected: '~/dev/github/kontourai',
  },
  {
    label: 'absolute path outside $HOME stays absolute',
    project: 'abs-proj',
    name: 'Abs Project',
    expected: '/opt/tools/depot',
  },
]) {
  test(`project context: ${scenario.label}`, async ({ page }) => {
    test.setTimeout(45_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockShell(page);
    await page.goto('/?dock=open');

    const draft = await bindChatToProject(page, scenario.project);
    const project = draft.getByRole('button', {
      name: `Project: ${scenario.name}`,
      exact: true,
    });
    await expect(project).toBeVisible();
    await expect(project).toHaveText(scenario.name);
    const folder = draft.locator('.start-composer__folder');
    await expect(folder).toHaveText(`Runs in ${scenario.expected}`);
    await expect(folder).toHaveAttribute('title', scenario.expected);
    await expect(page.locator('.chat-dock__project-dir')).toHaveCount(0);
  });
}

test('project-context clicks do not toggle the dock (#1064)', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockShell(page);
  await page.goto('/?dock=open');

  const draft = await bindChatToProject(page, 'home-proj');
  const project = draft.getByRole('button', {
    name: 'Project: Home Project',
    exact: true,
  });
  await expect(project).toBeVisible();

  const dock = page.getByRole('region', { name: 'Dock', exact: true });
  const before = (await dock.boundingBox())?.height ?? 0;
  expect(before).toBeGreaterThan(100);
  await project.click();
  await expect(
    page.getByRole('dialog', { name: 'Choose project', exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => (await dock.boundingBox())?.height)
    .toBe(before);
});
