import type { ConnectionReadinessEvidence } from '@kontourai/station-contracts/tool';
import { devices, expect, type Page } from '@playwright/test';
import { contrastRatio } from './helpers/color-contrast';
import { E2E_STATION_COMPATIBILITY } from './helpers/current-station-contract';
import { rejectUnexpectedFixtureRequest, test } from './helpers/fixture-audit';
import { fulfillStationShellRead } from './helpers/station-shell-fixtures';
import { MIN_TOUCH_TARGET_PX } from './helpers/touch-target';
import { installVisualViewportFixture } from './helpers/visual-viewport';

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

type ModelConnection = {
  id: string;
  kind: 'model';
  type: string;
  name: string;
  enabled: boolean;
  capabilities: string[];
  config: Record<string, unknown>;
  status: string;
  prerequisites: unknown[];
  lastCheckedAt: string | null;
  readinessEvidence?: ConnectionReadinessEvidence;
};

type RuntimeConnection = {
  id: string;
  kind: 'agent';
  type: string;
  name: string;
  description: string;
  enabled: boolean;
  capabilities: string[];
  config: Record<string, unknown>;
  status: string;
  prerequisites: unknown[];
  setup: {
    state: 'ready' | 'configured' | 'available';
    detected: boolean;
    configured: boolean;
  };
  runtimeCatalog: {
    source: string;
    reason?: string;
    models: Array<{ id: string; name: string }>;
    builtInModels: Array<{ id: string; name: string }>;
  };
  readinessEvidence?: ConnectionReadinessEvidence;
};

type Integration = {
  id: string;
  kind: 'mcp';
  transport: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  displayName: string;
  description: string;
  connected?: boolean;
};

async function seedConnectionsRoutes(page: Page) {
  await page.addInitScript(() => {
    // The fixture models an already-operating Station. Its focused connection
    // assertions must not be obscured by the unrelated first-run engine picker.
    localStorage.setItem('station:onboarding-setup-dismissed', '1');
  });
  const state: {
    models: ModelConnection[];
    runtimes: RuntimeConnection[];
    integrations: Integration[];
    acpInstalled: boolean;
    customACPConnections: Array<{
      id: string;
      name: string;
      command: string;
      args: string[];
      enabled: boolean;
      status: string;
      source: 'user';
      slashCommands: string[];
    }>;
  } = {
    acpInstalled: false,
    customACPConnections: [],
    models: [
      {
        id: 'ollama-local',
        kind: 'model',
        type: 'ollama',
        name: 'Local Ollama',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'http://localhost:11434' },
        status: 'ready',
        prerequisites: [],
        lastCheckedAt: null,
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'prerequisite-ready',
          observedAt: '2026-11-18T00:00:00.000Z',
          freshness: 'fresh',
          summary: 'Station has not checked these saved model settings.',
          action: 'Choose Test connection to check the saved settings.',
          check: { status: 'not-checked' },
          smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
        },
      },
    ],
    runtimes: [
      {
        id: 'codex',
        kind: 'agent',
        type: 'codex',
        name: 'Codex Runtime',
        description: 'Connected runtime',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: {
          executionClass: 'connected',
          providerLabel: 'Codex Runtime',
          defaultModel: 'codex-mini',
        },
        status: 'ready',
        prerequisites: [],
        setup: { state: 'ready', detected: true, configured: false },
        runtimeCatalog: {
          source: 'static',
          reason: 'Mock runtime catalog',
          models: [{ id: 'codex-mini', name: 'Codex Mini' }],
          builtInModels: [],
        },
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'catalog-ready',
          observedAt: '2026-07-13T12:00:00.000Z',
          freshness: 'fresh',
          summary: 'Live model catalog loaded.',
          smoke: {
            status: 'not-tested',
            freshness: 'unknown',
            turnLimit: 1,
          },
        },
      },
      {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        description: 'Detected locally; login is still required.',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: {
          executionClass: 'connected',
          providerLabel: 'Claude',
          defaultModel: '',
        },
        status: 'missing_prerequisites',
        prerequisites: [
          {
            id: 'claude-cli',
            name: 'Claude CLI',
            status: 'installed',
          },
          {
            id: 'claude-auth',
            name: 'Claude login',
            status: 'missing',
          },
        ],
        setup: { state: 'available', detected: true, configured: false },
        runtimeCatalog: {
          source: 'none',
          models: [],
          builtInModels: [],
        },
      },
    ],
    integrations: [
      {
        id: 'filesystem-tools',
        kind: 'mcp',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@example/filesystem-tools'],
        displayName: 'Filesystem Tools',
        description: 'Local filesystem helpers',
        connected: false,
      },
    ],
  };

  await page.route('**/.well-known/station/v1', (route) =>
    route.fulfill(
      json({
        schemaVersion: 1,
        environmentId: ENVIRONMENT_ID,
        authentication: { scheme: 'bearer', protocolVersion: 1 },
        transports: { http: 1, sse: 1, websocket: 1 },
        compatibility: E2E_STATION_COMPATIBILITY,
      }),
    ),
  );

  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === '/api/system/identity') {
      await route.fulfill(
        json({
          environmentId: ENVIRONMENT_ID,
          instanceId: 'connections-crud-fixture',
          bootId: 'connections-crud-boot',
          sha: '1111111111111111111111111111111111111111',
        }),
      );
      return;
    }

    if (path === '/api/system/status') {
      await route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          developerServices: [
            {
              id: 'git',
              name: 'Git',
              state: 'ready',
              detail: 'Installed on this Station host.',
            },
            {
              id: 'github',
              name: 'GitHub',
              state: 'sign_in_required',
              detail:
                'The command-line tool is installed, but GitHub is not signed in.',
              command: 'gh auth login',
            },
            {
              id: 'gitlab',
              name: 'GitLab',
              state: 'not_installed',
              detail:
                'GitLab needs its command-line tool on this Station host.',
              command: 'Install GitLab CLI: https://gitlab.com/gitlab-org/cli',
            },
          ],
          providers: {
            configuredChatReady: true,
            configured: [
              {
                id: 'ollama-local',
                type: 'ollama',
                enabled: true,
                capabilities: ['llm'],
              },
            ],
            detected: { ollama: true, bedrock: false },
          },
          capabilities: {
            chat: {
              ready: true,
              source: 'ollama-local',
            },
          },
          recommendation: {
            code: 'configured-chat-ready',
            type: 'providers',
            actionLabel: 'Manage Connections',
            title: 'Connections ready',
            detail: 'Mocked connection inventory',
          },
        }),
      );
      return;
    }

    if (path === '/api/system/capabilities') {
      await route.fulfill(
        json({
          runtime: 'voltagent',
          voice: { stt: [], tts: [] },
          context: { providers: [] },
          scheduler: true,
        }),
      );
      return;
    }

    if (path === '/api/auth/status') {
      await route.fulfill(json({ authenticated: true, user: null }));
      return;
    }

    if (path === '/api/branding') {
      await route.fulfill(json({ success: true, data: {} }));
      return;
    }

    if (path === '/config/app') {
      await route.fulfill(
        json({
          success: true,
          data: { defaultModel: 'codex-mini', region: 'us-east-1' },
        }),
      );
      return;
    }

    if (path === '/api/agents') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/projects') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/models') {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

    if (path === '/api/knowledge/status') {
      await route.fulfill(
        json({
          success: true,
          data: {
            vectorDb: null,
            embedding: null,
            stats: { totalDocuments: 0, totalChunks: 0, projectCount: 0 },
          },
        }),
      );
      return;
    }

    if (path === '/api/connections' && method === 'GET') {
      await route.fulfill(
        json({ success: true, data: [...state.models, ...state.runtimes] }),
      );
      return;
    }

    if (path === '/api/connections' && method === 'POST') {
      const body = route.request().postDataJSON() as ModelConnection;
      state.models.push(body);
      await route.fulfill(json({ success: true, data: body }));
      return;
    }

    if (path === '/api/connections/models') {
      await route.fulfill(json({ success: true, data: state.models }));
      return;
    }

    if (path === '/api/connections/agents') {
      await route.fulfill(json({ success: true, data: state.runtimes }));
      return;
    }

    if (path === '/api/connections/agents/catalog' && method === 'GET') {
      return route.fulfill(
        json({
          success: true,
          data: state.runtimes.filter(
            (runtime) => runtime.setup.state === 'available',
          ),
        }),
      );
    }
    if (path === '/api/relay-management/capabilities' && method === 'GET') {
      return route.fulfill(
        json({ data: { canManage: false, configured: false } }),
      );
    }
    if (path === '/api/secret-bindings' && method === 'GET') {
      return route.fulfill(json({ success: true, data: [] }));
    }
    const bindingConsumer =
      /^\/api\/secret-bindings\/integrations\/([^/]+)$/.exec(path);
    if (bindingConsumer && method === 'GET') {
      const integrationId = decodeURIComponent(bindingConsumer[1]);
      if (state.integrations.some((entry) => entry.id === integrationId)) {
        return route.fulfill(
          json({
            success: true,
            data: { integrationId, secretEnvBindingIds: {} },
          }),
        );
      }
    }
    if (path === '/api/connections/agent/codex/app-home' && method === 'GET') {
      return route.fulfill(
        json({
          success: true,
          data: {
            profileDir: '/fixture/engines/codex',
            exists: false,
            seededFrom: null,
            importedAt: null,
            authState: 'unknown',
            keychainAuthPossible: false,
          },
        }),
      );
    }
    if (
      method === 'GET' &&
      (path === '/api/connections/agent/codex/credential-recovery' ||
        path === '/api/connections/agent/codex/accounts')
    ) {
      return route.fulfill(
        json(
          {
            success: false,
            error: 'Credential recovery is not available for this connection.',
          },
          404,
        ),
      );
    }
    if (path === '/api/analytics/usage-rollup' && method === 'GET') {
      return route.fulfill(
        json({ success: false, error: 'Analytics not initialized' }, 500),
      );
    }

    const connectionMatch = path.match(
      /^\/api\/connections\/([^/]+)(?:\/(test|smoke))?$/,
    );
    if (connectionMatch) {
      const id = decodeURIComponent(connectionMatch[1]);
      const operation = connectionMatch[2];
      const existingModel = state.models.find((entry) => entry.id === id);
      const existingRuntime = state.runtimes.find((entry) => entry.id === id);

      if (operation === 'test' && method === 'POST' && existingModel) {
        const checkedAt = '2026-11-18T00:00:00.000Z';
        existingModel.lastCheckedAt = checkedAt;
        existingModel.readinessEvidence = {
          evidenceVersion: 1,
          level: 'catalog-ready',
          observedAt: checkedAt,
          freshness: 'fresh',
          summary: 'The provider answered the last connection check.',
          check: { status: 'passed', checkedAt, source: 'explicit-test' },
          smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
        };
        return route.fulfill(
          json({ success: true, data: { healthy: true, status: 'ready' } }),
        );
      }
      if (
        operation === 'smoke' &&
        method === 'POST' &&
        existingRuntime?.id === 'codex'
      ) {
        const requestBody: unknown = route.request().postDataJSON();
        if (
          !requestBody ||
          typeof requestBody !== 'object' ||
          !('confirmed' in requestBody) ||
          requestBody.confirmed !== true
        )
          return rejectUnexpectedFixtureRequest(route);
        const testedAt = '2026-11-18T00:00:00.000Z';
        existingRuntime.readinessEvidence = {
          evidenceVersion: 1,
          level: 'smoke-passed',
          observedAt: testedAt,
          freshness: 'fresh',
          summary: 'A bounded chat smoke completed successfully.',
          smoke: {
            status: 'passed',
            freshness: 'fresh',
            testedAt,
            provider: 'codex',
            turnLimit: 1,
          },
        };
        return route.fulfill(
          json({ success: true, data: existingRuntime.readinessEvidence }),
        );
      }
      if (operation) return rejectUnexpectedFixtureRequest(route);

      if (method === 'GET') {
        const connection = existingModel ?? existingRuntime;
        if (!connection) {
          await route.fulfill(
            json({ success: false, error: 'Not found' }, 404),
          );
          return;
        }
        await route.fulfill(json({ success: true, data: connection }));
        return;
      }

      if (method === 'PUT') {
        const body = route.request().postDataJSON() as
          | ModelConnection
          | RuntimeConnection;
        if (existingModel) {
          Object.assign(existingModel, body);
          await route.fulfill(json({ success: true, data: existingModel }));
          return;
        }
        if (existingRuntime) {
          Object.assign(existingRuntime, body);
          await route.fulfill(json({ success: true, data: existingRuntime }));
          return;
        }
      }

      if (method === 'DELETE' && existingRuntime) {
        existingRuntime.name = 'Codex Runtime';
        existingRuntime.enabled = true;
        await route.fulfill(json({ success: true, data: existingRuntime }));
        return;
      }

      if (method === 'DELETE' && existingModel) {
        state.models = state.models.filter((entry) => entry.id !== id);
        await route.fulfill(json({ success: true }));
        return;
      }
    }

    if (await fulfillStationShellRead(route, { environmentId: ENVIRONMENT_ID }))
      return;
    return rejectUnexpectedFixtureRequest(route);
  });

  await page.route(
    (url) => /^\/integrations(?:\/|$)/.test(url.pathname),
    async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const method = route.request().method();

      if (path === '/integrations' && method === 'GET') {
        await route.fulfill(json({ success: true, data: state.integrations }));
        return;
      }

      if (path === '/integrations' && method === 'POST') {
        const body = route.request().postDataJSON() as Integration;
        state.integrations.push(body);
        await route.fulfill(json({ success: true, data: body }));
        return;
      }

      const integrationMatch = path.match(
        /^\/integrations\/([^/]+)(?:\/reconnect)?$/,
      );
      if (integrationMatch) {
        const id = decodeURIComponent(integrationMatch[1]);
        const existing = state.integrations.find((entry) => entry.id === id);

        if (path.endsWith('/reconnect') && method === 'POST') {
          if (existing) existing.connected = true;
          await route.fulfill(json({ success: true }));
          return;
        }

        if (method === 'GET') {
          if (!existing) {
            await route.fulfill(
              json({ success: false, error: 'Not found' }, 404),
            );
            return;
          }
          await route.fulfill(json({ success: true, data: existing }));
          return;
        }

        if (method === 'PUT') {
          const body = route.request().postDataJSON() as Integration;
          if (existing) {
            Object.assign(existing, body);
            await route.fulfill(json({ success: true, data: existing }));
            return;
          }
        }

        if (method === 'DELETE') {
          state.integrations = state.integrations.filter(
            (entry) => entry.id !== id,
          );
          await route.fulfill(json({ success: true }));
          return;
        }
      }

      return rejectUnexpectedFixtureRequest(route);
    },
  );

  await page.route(
    (url) => url.pathname.startsWith('/acp/'),
    async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname;

      if (path === '/acp/connections' && route.request().method() === 'GET') {
        await route.fulfill(
          json({
            success: true,
            data: [
              ...(state.acpInstalled
                ? [
                    {
                      id: 'kiro',
                      name: 'Kiro CLI',
                      command: 'kiro',
                      args: ['--acp'],
                      enabled: true,
                      status: 'available',
                      source: 'user' as const,
                      slashCommands: [],
                    },
                  ]
                : []),
              ...state.customACPConnections,
            ],
          }),
        );
        return;
      }

      if (path === '/acp/connections' && route.request().method() === 'POST') {
        const draft = route.request().postDataJSON() as {
          id: string;
          name?: string;
          command: string;
          args?: string[];
        };
        const connection = {
          id: draft.id,
          name: draft.name || draft.id,
          command: draft.command,
          args: draft.args ?? [],
          enabled: true,
          status: 'available',
          source: 'user' as const,
          slashCommands: [],
        };
        state.customACPConnections.push(connection);
        await route.fulfill(json({ success: true, data: connection }));
        return;
      }

      if (
        path === '/acp/connections/unregistered' &&
        route.request().method() === 'GET'
      ) {
        return route.fulfill(json({ success: true, data: [] }));
      }
      if (
        path === '/acp/registry/source' &&
        route.request().method() === 'GET'
      ) {
        return route.fulfill(
          json({
            success: true,
            data: {
              enabled: false,
              origin: 'none',
              fetchedAt: null,
              checkedAt: null,
              lastError: null,
              refreshing: false,
              refused: [],
            },
          }),
        );
      }
      if (path === '/acp/registry' && route.request().method() === 'GET') {
        await route.fulfill(
          json({
            success: true,
            data: [
              {
                id: 'kiro',
                name: 'Kiro CLI',
                command: 'kiro',
                args: ['--acp'],
                description: 'Connect Kiro through ACP',
                installed: state.acpInstalled,
                detected: true,
              },
              {
                id: 'opencode',
                name: 'OpenCode',
                command: 'opencode',
                args: ['acp'],
                description: 'Connect OpenCode through ACP',
                installed: false,
                detected: false,
              },
            ],
          }),
        );
        return;
      }

      if (
        path === '/acp/registry/kiro/install' &&
        route.request().method() === 'POST'
      ) {
        state.acpInstalled = true;
        await route.fulfill(
          json({
            success: true,
            data: {
              id: 'kiro',
              name: 'Kiro CLI',
              command: 'kiro',
              args: ['--acp'],
              enabled: true,
            },
          }),
        );
        return;
      }

      return rejectUnexpectedFixtureRequest(route);
    },
  );
}

async function fillStable(page: Page, selector: string, value: string) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const locator = page.locator(selector).first();
    try {
      await locator.fill(value, { timeout: 1000 });
      if ((await locator.inputValue().catch(() => '')) === value) {
        return;
      }
    } catch {}
    await locator.waitFor({ state: 'visible', timeout: 1000 }).catch(() => {});
  }

  throw new Error(`Failed to fill stable input: ${selector}`);
}

test.describe('Connections CRUD', () => {
  test.beforeEach(async ({ page }) => {
    await seedConnectionsRoutes(page);
  });

  /**
   * `connections hub renders core sections` is deleted, not rewritten: the hub
   * it described is gone. `/connections` is a resolver that redirects into one
   * of five sections (`views/ConnectionsHub.tsx:14-21`,
   * `views/connections-hub/connection-sections.ts`), and
   * `tests/connections-sections.spec.ts` owns what replaced it — the resolver
   * and legacy redirects (`:284`), each section's H1, eyebrow and single add
   * action (`:308`), and the engine rows' names and states (`:491`).
   *
   * Its Developer-services half has no replacement anywhere, because it has no
   * surface: `grep -rn developerServices src-ui` returns nothing, while
   * `src-server/routes/system/system-status-routes.ts:118,705` still computes
   * and serves the field. The probe CLASSIFICATION stays covered by
   * `src-server/routes/system/__tests__/developer-services.test.ts`; the
   * state -> detail/command shaping is a private closure with no reader, and a
   * new export purely to test an unrendered field would be the wrong repair.
   * Recorded as a gap rather than papered over.
   */

  test('offers one detected-server entry on Models, and it routes into the add flow prefilled', async ({
    page,
  }) => {
    // Connections-onboarding §1: detection is for infrastructure, never
    // secrets. A local Ollama server is detected but has no connection yet.
    await page.route('**/api/connections', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    );
    // The detected panel renders only inside the section's empty content and
    // only while no Ollama connection exists (`views/ProviderSettingsView.tsx`),
    // so the MODELS list has to be empty too — the seed still served one here,
    // which is why the old locator matched a list row as well as a card.
    await page.route('**/api/connections/models', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    );
    await page.route('**/api/system/status', (route) =>
      route.fulfill(
        json({
          ready: true,
          acp: { connected: false, connections: [] },
          clis: {},
          prerequisites: [],
          providers: {
            configuredChatReady: false,
            configured: [],
            detected: { ollama: true, bedrock: false },
          },
          capabilities: {
            chat: { ready: false, source: null },
          },
        }),
      ),
    );

    await page.goto('/customize/providers');
    // The Customize item is Providers; it still lists model connections.
    await expect(
      page.getByRole('heading', { name: 'Providers', level: 1, exact: true }),
    ).toBeVisible();

    // Exactly one detected entry, and it names what was detected. A count is
    // the honest form of "detection is for infrastructure only": the empty
    // state legitimately lists key-based providers under Quick Setup, and
    // `detectedActions` can only ever emit Ollama or Bedrock.
    const foundCallout = page.getByRole('region', {
      name: 'Local Ollama found on this computer',
    });
    await expect(foundCallout).toContainText(
      'A local Ollama server is reachable right now.',
    );
    const detected = page
      .getByRole('region', { name: /found on this computer$/ })
      .getByRole('button');
    await expect(detected).toHaveCount(1);
    await expect(detected).toHaveAccessibleName('Add Ollama');

    // Keyboard activation: also pins that the entry is a real button.
    await detected.focus();
    await detected.press('Enter');
    await expect(page).toHaveURL(/\/customize\/providers\/new$/);
    // A detected provider is already known, so this entry skips the generic
    // picker and opens the provider-specific draft with its local endpoint.
    await expect(
      page.getByRole('heading', { name: 'Connect Local Ollama' }),
    ).toBeVisible();
    await expect(page.getByLabel('Name')).toHaveValue('Local Ollama');
    await expect(page.getByLabel('Base URL')).toHaveValue(
      'http://localhost:11434',
    );
  });

  test.describe('Pixel 7 provider overview', () => {
    const { defaultBrowserType: _defaultBrowserType, ...pixel7 } =
      devices['Pixel 7'];
    test.use(pixel7);

    test('keeps every model connection readable, touch-sized, and free of horizontal overflow', async ({
      page,
    }) => {
      await installVisualViewportFixture(page);
      // `?section=` means nothing to the resolver, and `#section-providers` /
      // `[data-provider-id]` have no producer left in `src-ui` at all — the
      // count of 4 was the OLD hub's aggregate of models and runtimes. Models
      // is a `SplitPaneLayout`, so its rows are what a phone user touches.
      await page.goto('/customize/providers');

      const rows = page.locator('.providers-page .page-row--linked');
      await expect(rows).toHaveCount(1);
      await expect(rows.first().getByRole('link')).toHaveAccessibleName(
        /Local Ollama/,
      );
      for (const row of await rows.all()) {
        expect((await row.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
          MIN_TOUCH_TARGET_PX,
        );
      }
      // The document-level scroll claim is `connections-sections.spec.ts:541`'s;
      // what is only asserted here is the LIST's own overflow and right edge.
      // The overview is a flow page now, so the list is the page's own column.
      const geometry = await page
        .locator('.providers-page')
        .evaluate((element) => ({
          overflows: element.scrollWidth > element.clientWidth,
          right: element.getBoundingClientRect().right,
          viewportWidth: document.documentElement.clientWidth,
        }));
      expect(geometry.overflows).toBe(false);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewportWidth + 1);
    });
  });

  test('keeps the add-model catalog tappable above an open mobile chat dock', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.addInitScript(() => {
      const applyLongEntrance = () => {
        for (const transition of document.querySelectorAll<HTMLElement>(
          '.route-transition',
        )) {
          transition.style.setProperty(
            'animation-duration',
            '30s',
            'important',
          );
        }
      };
      const observer = new MutationObserver(applyLongEntrance);
      observer.observe(document, { childList: true, subtree: true });
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent =
          '.route-transition { animation-duration: 30s !important; }';
        document.head.append(style);
        applyLongEntrance();
      });
    });
    await page.goto('/customize/providers/new?dock=open');

    const dock = page.locator('#chat-dock');
    await expect(dock).toBeVisible();
    const back = page.locator('.split-pane__back');
    await expect(back).toBeFocused();

    const ollama = page.getByRole('button', { name: /^Ollama/ });
    await expect(ollama).toBeVisible();
    await ollama.evaluate((tile) => {
      tile.scrollIntoView({ block: 'center', inline: 'nearest' });
      const scrollOwner = tile.closest('.split-pane__right');
      const back = scrollOwner?.querySelector('.split-pane__back');
      if (!scrollOwner || !back) return;
      const tileBox = tile.getBoundingClientRect();
      const scrollBox = scrollOwner.getBoundingClientRect();
      const backBox = back.getBoundingClientRect();
      const usableCenter = (backBox.bottom + scrollBox.bottom) / 2;
      scrollOwner.scrollTop += tileBox.top + tileBox.height / 2 - usableCenter;
    });

    const geometry = await ollama.evaluate((tile) => {
      const tileBox = tile.getBoundingClientRect();
      const scrollOwner = tile.closest('.split-pane__right');
      const back = scrollOwner?.querySelector('.split-pane__back');
      const detail = scrollOwner?.querySelector('.detail-header');
      const dock = document.querySelector('#chat-dock');
      const toolbar = document.querySelector('.app-toolbar');
      const appMain = document.querySelector('.app__main');
      const routeTransition = document.querySelector('.route-transition');
      const pageFrame = document.querySelector('.page-frame');
      const box = (element: Element | null | undefined) => {
        const rect = element?.getBoundingClientRect();
        return rect
          ? {
              top: rect.top,
              bottom: rect.bottom,
              height: rect.height,
              left: rect.left,
              right: rect.right,
            }
          : null;
      };
      const centerX = tileBox.left + tileBox.width / 2;
      const centerY = tileBox.top + tileBox.height / 2;
      const hit = document.elementFromPoint(centerX, centerY);
      return {
        tile: {
          ...box(tile),
          centerX,
          centerY,
        },
        scrollOwner: scrollOwner
          ? {
              ...box(scrollOwner),
              scrollTop: scrollOwner.scrollTop,
              scrollHeight: scrollOwner.scrollHeight,
              clientHeight: scrollOwner.clientHeight,
              scrollPaddingTop: parseFloat(
                getComputedStyle(scrollOwner).scrollPaddingTop,
              ),
            }
          : null,
        back: box(back),
        detail: detail
          ? {
              ...box(detail),
              position: getComputedStyle(detail).position,
            }
          : null,
        toolbar: box(toolbar),
        routeTransition: routeTransition
          ? {
              ...box(routeTransition),
              transform: getComputedStyle(routeTransition).transform,
            }
          : null,
        sheetOutsideRouteTransition: Boolean(
          scrollOwner && !routeTransition?.contains(scrollOwner),
        ),
        pageFrameInert: pageFrame?.hasAttribute('inert') ?? false,
        appMain: box(appMain),
        dock: box(dock),
        hit: {
          isTile: hit === tile || tile.contains(hit),
          isDock: Boolean(hit?.closest('#chat-dock')),
          tag: hit?.tagName ?? null,
          id: hit?.id ?? null,
          className: hit instanceof HTMLElement ? hit.className : null,
          text: hit?.textContent?.trim().slice(0, 80) ?? null,
        },
      };
    });
    const diagnostics = JSON.stringify(geometry, null, 2);

    expect(geometry, diagnostics).toMatchObject({
      scrollOwner: expect.anything(),
      back: expect.anything(),
      detail: { position: 'static' },
      toolbar: expect.anything(),
      routeTransition: expect.anything(),
      appMain: expect.anything(),
      dock: expect.anything(),
      sheetOutsideRouteTransition: true,
      pageFrameInert: true,
      hit: { isDock: false, isTile: true },
    });
    expect(geometry.routeTransition?.transform, diagnostics).not.toBe('none');
    expect(geometry.dock?.height ?? 0, diagnostics).toBeGreaterThan(100);
    expect(
      geometry.scrollOwner?.scrollPaddingTop ?? 0,
      diagnostics,
    ).toBeGreaterThanOrEqual(geometry.back?.height ?? Infinity);
    expect(
      geometry.scrollOwner?.top ?? -Infinity,
      diagnostics,
    ).toBeGreaterThanOrEqual((geometry.toolbar?.bottom ?? -Infinity) - 1);
    expect(geometry.scrollOwner?.bottom ?? 0, diagnostics).toBeCloseTo(
      geometry.dock?.top ?? 0,
      0,
    );
    expect(
      geometry.scrollOwner?.clientHeight ?? 0,
      diagnostics,
    ).toBeGreaterThan(100);
    expect(geometry.scrollOwner?.top ?? 0, diagnostics).toBeLessThanOrEqual(
      geometry.back?.top ?? -Infinity,
    );
    expect(geometry.back?.bottom ?? Infinity, diagnostics).toBeLessThanOrEqual(
      geometry.scrollOwner?.bottom ?? -Infinity,
    );
    expect(geometry.tile.centerY, diagnostics).toBeGreaterThan(
      geometry.back?.bottom ?? Infinity,
    );
    expect(geometry.tile.centerY, diagnostics).toBeLessThan(
      Math.min(
        geometry.scrollOwner?.bottom ?? Infinity,
        geometry.dock?.top ?? Infinity,
      ),
    );

    await ollama.click();
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(
      'Ollama',
    );
  });

  test('returns mobile Connections focus across browser and routed closes without carrying it into a direct detail', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers');

    // The overview lists a provider as a link row (2.11); opening it moves to
    // the editor, which is still a split pane with its own Back.
    const row = page.getByRole('link', { name: /Local Ollama/ });
    await row.focus();
    await row.press('Enter');
    const back = page.getByRole('button', { name: '← Back to list' });
    await expect(back).toBeFocused();
    await page.goBack();
    // The row's own focus return is the `test.fixme` below; this journey keeps
    // the way back and the Add chain, which do run.
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(row).toBeVisible();

    const add = page.getByRole('button', {
      name: 'Add provider',
      exact: true,
    });
    await add.focus();
    await add.press('Enter');
    await expect(page).toHaveURL(/\/customize\/providers\/new$/);
    await expect(back).toBeFocused();
    // The picker owns a real route close, not the split pane's Back button.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(add).toBeFocused();

    // Drive the route authority directly, without activating a row. This is a
    // real SPA history route (as from a deep link/history navigation), so the
    // detail has no semantic opener. Back must fall back to its own list,
    // never resurrect the Add chain the picker close already consumed.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/customize/providers/ollama-local');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL(/\/customize\/providers\/ollama-local$/);
    await expect(back).toBeFocused();
    await back.click();
    // Back falls to the overview, never into the Add chain. The overview is a
    // page of rows now, not a split-pane list, so the destination is asserted.
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(
      page.getByRole('link', { name: /Local Ollama/ }),
    ).toBeVisible();
  });

  // The Providers list used to be a split pane that returned focus to the row
  // it opened. Since 2.11 the overview is a flow page and its rows are links
  // that no longer hand an opener to the frame's return-focus handoff
  // (`SplitPaneReturnFocusProvider`, which only the frame's Add action feeds),
  // and the overview remounts on Back, so the old row element is gone. The
  // Automations list (5.14) has no focus return after Back either, so there is
  // no flow-page mechanism to reuse: restoring it needs shared work (remember
  // the opened row's id across the overview's remount and refocus its link).
  // Tracked with #5818. This is the assertion that mechanism must satisfy.
  test.fixme('Back from a provider returns focus to its row on the overview (flow-page focus return, #5818)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers');

    const row = page.getByRole('link', { name: /Local Ollama/ });
    await row.focus();
    await row.press('Enter');
    await expect(
      page.getByRole('button', { name: '← Back to list' }),
    ).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(row).toBeFocused();
  });

  test('keeps the catalog behind explicit Add and checks a detected provider in one pane', async ({
    page,
  }) => {
    // Add engine is one journey in the Engines detail pane: the frame's one
    // "Add engine" action opens the catalogue at `/customize/engines/new`,
    // and a choice's confirm step, Checking and result all stay in that pane
    // (`EngineAddFlow`) with no route change and no second catalogue.
    await page.goto('/customize/engines');
    await expect(page.getByRole('button', { name: /Kiro CLI/ })).toHaveCount(0);

    // The frame's one add action is the only entry point.
    const add = page
      .locator('.page__actions')
      .getByRole('button', { name: 'Add engine', exact: true });
    await add.click();
    await expect(page).toHaveURL(/\/customize\/engines\/new$/);

    const kiroRow = page
      .locator('.engine-catalog__row')
      .filter({ hasText: 'Kiro CLI' });
    await expect(kiroRow).toContainText(
      'Found on the computer Station runs on — not yet connected.',
    );
    const kiro = kiroRow.getByRole('button', { name: 'Connect Kiro CLI' });

    // Enter proves the catalog choice is a keyboard-reachable action.
    await kiro.focus();
    await kiro.press('Enter');

    // CI-R8: the choice confirms before writing anything, in place.
    await expect(page).toHaveURL(/\/customize\/engines\/new$/);
    const setup = page.getByRole('region', { name: 'Engine setup' });
    await expect(
      setup.getByRole('heading', { name: 'Connect Kiro CLI' }),
    ).toBeVisible();
    await setup.getByRole('button', { name: 'Connect Kiro CLI' }).click();

    await expect(setup.getByRole('status')).toContainText('Ready');
    await setup.getByRole('button', { name: 'Done' }).click();
    await expect(page).toHaveURL(/\/customize\/engines\/kiro$/);
    await expect(setup).toBeHidden();
  });

  test('custom setup checks in the same pane and failures stay repairable', async ({
    page,
  }) => {
    const submissions: unknown[] = [];
    await page.route('**/acp/connections', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.fallback();
        return;
      }
      submissions.push(route.request().postDataJSON());
      await route.fulfill(
        json(
          { success: false, error: 'The command could not be reached.' },
          503,
        ),
      );
    });
    // A deep link to the custom entry opens on its form.
    await page.goto('/customize/engines/new/custom');
    const setup = page.getByRole('region', { name: 'Engine setup' });
    await expect(
      setup.getByRole('heading', { name: 'Custom engine' }),
    ).toBeVisible();
    await setup.getByLabel('Name').fill('Gemini CLI');
    await setup.getByRole('textbox', { name: 'Command' }).fill('gemini');
    await setup.getByRole('button', { name: 'Check engine' }).click();

    await expect(setup.getByRole('alert')).toContainText('Unavailable');
    await expect(setup.getByRole('alert')).toContainText(
      'Try again in a moment.',
    );
    expect(submissions).toEqual([
      expect.objectContaining({ name: 'Gemini CLI', command: 'gemini' }),
    ]);
    await expect(setup.getByText('Ready', { exact: true })).toHaveCount(0);
    await expect(
      setup.getByRole('button', { name: 'Retry', exact: true }),
    ).toBeVisible();
    await setup.getByRole('button', { name: 'Edit setup' }).click();
    await expect(setup.getByLabel('Name')).toHaveValue('Gemini CLI');
    await expect(setup.getByRole('textbox', { name: 'Command' })).toHaveValue(
      'gemini',
    );
  });

  /**
   * Return-focus for a section's add action, moved onto the one add entry the
   * IA guarantees will keep opening a Dialog rather than a route: Computers ->
   * Add computer (`connection-sections.ts:38-45`,
   * `CustomizeSectionFrame.tsx:40-53` — every other section's add action
   * navigates). The claim is unchanged and is not covered elsewhere:
   * `tests/dialog-return-focus.spec.ts` exercises synthetic survivor/inert
   * cases and the connect modal, never a Connections add action.
   *
   * `AddMachineModal` passes no `returnFocusTarget`, so `ResponsiveDialogSurface`
   * captures `document.activeElement` at mount — i.e. the trigger — and
   * restores it on unmount. That is exactly the path a regression would break.
   */
  test('the section add action opens a dialog with keyboard semantics and restores focus to its trigger', async ({
    page,
  }) => {
    await page.goto('/connections/computers');
    await expect(
      page.getByRole('heading', { name: 'Computers', level: 1, exact: true }),
    ).toBeVisible();

    const add = page
      .locator('.page__actions')
      .getByRole('button', { name: 'Add computer', exact: true });
    await add.focus();
    await add.press('Enter');

    const dialog = page.getByRole('dialog', {
      name: 'What do you want to do?',
    });
    await expect(dialog).toBeFocused();
    await dialog.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(add).toBeFocused();
  });

  test.describe('Pixel 7 local provider setup', () => {
    const { defaultBrowserType: _defaultBrowserType, ...pixel7 } =
      devices['Pixel 7'];
    test.use(pixel7);

    // The Add engine catalogue and a choice's confirm step are both page
    // content in the Engines detail pane (`EngineAddFlow`): this measures the
    // catalogue's touch targets and width containment, then the confirm
    // step's once Kiro CLI is chosen.
    test('contains touch-sized Add-engine catalog choices and a legible, contained confirm step', async ({
      page,
    }) => {
      await installVisualViewportFixture(page);
      await page.goto('/customize/engines');
      // On a phone the page's one add action floats rather than taking a
      // header row (PageCreateAction); its name is the same.
      const add = page.getByRole('button', { name: 'Add engine', exact: true });
      // Measured before opening: the trigger itself has to be tappable.
      expect((await add.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      await add.click();
      await expect(page).toHaveURL(/\/customize\/engines\/new$/);

      const kiroRow = page
        .locator('.engine-catalog__row')
        .filter({ hasText: 'Kiro CLI' });
      const kiro = kiroRow.getByRole('button', { name: 'Connect Kiro CLI' });
      const customRow = page
        .locator('.engine-catalog__row')
        .filter({ hasText: 'Custom engine' });
      const custom = customRow.getByRole('button', {
        name: 'Set up custom engine',
      });
      for (const control of [kiro, custom]) {
        expect(
          (await control.boundingBox())?.height ?? 0,
        ).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      }

      const overflowsX = (element: HTMLElement) =>
        element.scrollWidth > element.clientWidth;
      expect(await page.locator('.engine-catalog').evaluate(overflowsX)).toBe(
        false,
      );

      // Buttons animate `color`/`background-color`
      // (accessibility-core.spec.ts documents the hazard this causes: a
      // measurement taken right after the `data-theme` flip can read the
      // PREVIOUS theme's rendered color, and `expect.poll` returns on its
      // first *passing* read, so a broken light-theme ratio can hide behind
      // a still-settling dark-theme one). Killing transitions makes each
      // iteration measure the theme it names.
      await page.addStyleTag({
        content: '*, *::before, *::after { transition: none !important; }',
      });

      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((value) => {
          document.documentElement.setAttribute('data-theme', value);
        }, theme);
        await expect
          .poll(() => contrastRatio(kiro))
          .toBeGreaterThanOrEqual(4.5);
      }

      await kiro.click();
      await expect(page).toHaveURL(/\/customize\/engines\/new$/);
      const setup = page.getByRole('region', { name: 'Engine setup' });
      const connect = setup.getByRole('button', { name: 'Connect Kiro CLI' });
      await expect(connect).toBeVisible();
      expect((await connect.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      expect(await setup.evaluate(overflowsX)).toBe(false);
      const bounds = await connect.boundingBox();
      expect(bounds?.y ?? -1).toBeGreaterThanOrEqual(0);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
        page.viewportSize()!.height,
      );
      expect(
        await connect.evaluate((button) => {
          const box = button.getBoundingClientRect();
          return button.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          );
        }),
      ).toBe(true);
    });
  });

  test('discovery miss remains an honest, truthfully labeled Add entry', async ({
    page,
  }) => {
    await page.route('**/api/connections/agents', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    );
    await page.route('**/api/connections/agents/catalog', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'claude',
              kind: 'agent',
              type: 'claude',
              name: 'Claude Code',
              description: 'Claude Code integration.',
              enabled: true,
              capabilities: ['agent-runtime'],
              config: { executionClass: 'connected' },
              status: 'missing_prerequisites',
              prerequisites: [],
              setup: {
                state: 'available',
                detected: false,
                configured: false,
              },
            },
          ],
        }),
      ),
    );

    await page.goto('/customize/engines');
    // The section's own empty copy (`views/AgentConnectionView.tsx:257`), and
    // its ONE add action, which the frame owns (`CustomizeSectionFrame.tsx`).
    await expect(page.getByText('Add an engine to get started')).toBeVisible();
    await page
      .locator('.page__actions')
      .getByRole('button', { name: 'Add engine', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/engines\/new$/);
    const claudeRow = page.locator('.engine-catalog__row').filter({
      has: page.locator('.engine-catalog__name', {
        hasText: 'Claude Code',
      }),
    });
    await expect(claudeRow).toBeVisible();
    // #592 slice 2: the bespoke Detected/Available chip retired in favor of
    // the same ProviderReadiness vocabulary the rest of Connections uses —
    // `setup.state: 'available', detected: false` reads "Setup required"
    // everywhere else on Connections, not a bespoke "Available".
    await expect(claudeRow.locator('.plugins__cap')).toHaveText(
      'Setup required',
    );
  });

  test('model-only first run does not invent an engine connection', async ({
    page,
  }) => {
    await page.route('**/api/connections', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'ollama-local',
              kind: 'model',
              type: 'ollama',
              name: 'Local Ollama',
              enabled: true,
              capabilities: ['llm'],
              config: {},
              status: 'ready',
              prerequisites: [],
            },
          ],
        }),
      ),
    );
    // A truly model-only machine: no ACP CLIs detected either.
    await page.route('**/acp/registry', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    );

    // The seed's runtimes still answer `/api/connections/agents`, so a
    // model-only machine has to say so on that endpoint too — otherwise this
    // test asserted an absence the fixture itself contradicted.
    await page.route('**/api/connections/agents', (route) =>
      route.fulfill(json({ success: true, data: [] })),
    );
    await page.route('**/api/connections/models', (route) =>
      route.fulfill(
        json({
          success: true,
          data: [
            {
              id: 'ollama-local',
              kind: 'model',
              type: 'ollama',
              name: 'Local Ollama',
              enabled: true,
              capabilities: ['llm'],
              config: {},
              status: 'ready',
              prerequisites: [],
            },
          ],
        }),
      ),
    );

    // The claim is now split across the two sections that own the two halves.
    await page.goto('/customize/providers');
    const modelRows = page.locator('.providers-page .page-row--linked');
    await expect(modelRows).toHaveCount(1);
    await expect(modelRows.first().getByRole('link')).toHaveAccessibleName(
      /^Local Ollama/,
    );
    // The counts come from one derivation
    // (`views/connections-hub/connection-section-signals.ts`), so this also
    // pins that nothing was invented in the Customize list: the loaded,
    // empty engine list reads 0, and Providers carries no number until
    // providers replace model connections.
    const customizeList = page.getByRole('navigation', { name: 'Customize' });
    await expect(
      customizeList.getByRole('link', { name: /^Engines 0\b/ }),
    ).toBeVisible();
    await expect(
      customizeList.getByRole('link', { name: 'Providers', exact: true }),
    ).toBeVisible();

    await page.goto('/customize/engines');
    await expect(page.getByText('Add an engine to get started')).toBeVisible();
    await expect(
      page.locator('.split-pane__list .split-pane__item'),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: /Codex Runtime|Claude Code/ }),
    ).toHaveCount(0);
  });

  test('provider checks, provider creation and runtime saving settle', async ({
    page,
  }, testInfo) => {
    const desktopViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers/ollama-local');
    await expect(
      page.getByText('Choose Test connection to check the saved settings.'),
    ).toBeVisible();
    const testConnection = page.getByRole('button', {
      name: 'Test connection',
      exact: true,
    });
    await testConnection.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath('model-check-before-390.png'),
      animations: 'disabled',
    });
    const modelCheck = page.waitForResponse((response) => {
      const { pathname } = new URL(response.url());
      return (
        pathname === '/api/connections/ollama-local/test' &&
        response.request().method() === 'POST'
      );
    });
    await testConnection.click();
    expect((await modelCheck).status()).toBe(200);
    await expect(page.getByText('Connection healthy')).toBeVisible();
    await expect(
      page
        .locator('.provider-detail__summary')
        .getByText('Ready', { exact: true }),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath('model-check-after-390.png'),
      animations: 'disabled',
    });
    await page.setViewportSize(desktopViewport);

    // `/connections/providers` redirects to Customize › Providers. The add
    // flow is a ROUTE, not a dialog: the frame's action navigates to
    // `/customize/providers/new`, where
    // the split pane's detail is the provider type picker.
    await page.goto('/customize/providers');
    // The Customize item is Providers; it still lists model connections.
    await expect(
      page.getByRole('heading', { name: 'Providers', level: 1, exact: true }),
    ).toBeVisible();

    await page
      .locator('.page__actions')
      .getByRole('button', { name: 'Add provider', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/providers\/new$/);
    await expect(
      page.getByRole('heading', { name: 'Add provider' }),
    ).toBeVisible();

    // Plain clicks, not `forceClickRole`/`fillStable`: those existed to beat
    // the old hub's hover-lift transform, and a synthetic `dispatchEvent`
    // click lands even on a `pointer-events: none` control — which would hide
    // exactly the regression this test is for.
    await page.getByRole('button', { name: /^Ollama/ }).click();

    const nameField = page.getByRole('textbox', { name: 'Name' });
    await expect(nameField).toHaveValue('Ollama');
    await nameField.fill('Team Ollama');
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    // The create settles: the route moves to the persisted id and the primary
    // action becomes Save.
    await expect(page).toHaveURL(/\/customize\/providers\/[0-9a-f-]{36}$/);
    await expect(nameField).toHaveValue('Team Ollama');
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeVisible();

    await page.goto('/customize/engines/codex');
    await page.getByText('Advanced', { exact: true }).click();
    // By accessible name: inside the Advanced disclosure the old
    // `.editor-field .editor-input` also matches the read-only Type/Status/
    // Catalog cells.
    const engineName = page.getByRole('textbox', { name: 'Name' });
    await engineName.fill('Codex Runtime Updated');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(engineName).toHaveValue('Codex Runtime Updated');

    const smoke = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/connections/codex/smoke',
    );
    await page
      .getByRole('button', { name: 'Check connection', exact: true })
      .click();
    expect((await smoke).postDataJSON()).toEqual({ confirmed: true });
    await expect(
      page.getByText('Connected — your engine answered successfully.'),
    ).toBeVisible();
  });

  test('preset click resolves to openai-compat with prefilled config', async ({
    page,
  }) => {
    await page.goto('/customize/providers');
    await page
      .locator('.page__actions')
      .getByRole('button', { name: 'Add provider', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/providers\/new$/);
    await expect(
      page.getByRole('heading', { name: 'Add provider' }),
    ).toBeVisible();

    await page.getByRole('button', { name: /^OpenRouter/ }).click();

    // Server URL renders only for `openai-compat`, so its presence with the
    // preset's own value IS the "resolved to openai-compat" claim: this fails
    // if the preset ever stops mapping to that type.
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(
      'OpenRouter',
    );
    await expect(page.getByRole('textbox', { name: 'Server URL' })).toHaveValue(
      'https://openrouter.ai/api/v1',
    );
  });

  test('tool server create and delete flows settle', async ({ page }) => {
    await page.goto('/customize/tools');

    // The section H1 is "Tools"; the view's own `+ Add Tool Server` was
    // deliberately deleted so the frame owns the section's single add action
    // (`views/IntegrationsView.tsx:246-251`).
    await expect(
      page.getByRole('heading', { name: 'Tools', level: 1, exact: true }),
    ).toBeVisible();
    await page
      .locator('.page__actions')
      .getByRole('button', { name: 'Add tool server', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/tools\/new$/);
    await page.waitForSelector('#int-id', { timeout: 15_000 });
    await fillStable(page, '#int-id', 'browser-tools');
    await fillStable(page, '#int-name', 'Browser Tools');
    await fillStable(page, '#int-cmd', 'npx');
    await fillStable(page, '#int-args', '-y @example/browser-tools');
    await page.locator('.editor-btn--primary').click();

    await expect(page.getByText('Saved')).toBeVisible();
    await expect(page.locator('#int-name')).toHaveValue('Browser Tools');

    await page.getByRole('button', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete' }).last().click();

    await expect(page.locator('#int-name')).not.toBeVisible();
  });

  // The Secret bindings section sits after the split pane in the same column.
  // Opening it used to shrink the pane to zero height and paint the form over
  // the editor, so a click on its buttons landed on the section instead.
  test('the tool server editor stays usable with Secret bindings open', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/connections/tools');
    await page.getByRole('button', { name: /Filesystem Tools/ }).click();
    await page.waitForSelector('#int-name', { timeout: 15_000 });

    const stack = page.locator('.integration-editor-stack');
    await expect(stack).toHaveCount(1);
    const pane = page.locator('.integration-editor-stack > .split-pane');
    const section = page.locator('.editor__expandable');
    const summary = section.locator('summary');
    await expect(section).toBeVisible();
    // Closed: the column adds no scrollbar of its own.
    expect(
      await stack.evaluate((el) => el.scrollHeight - el.clientHeight),
    ).toBeLessThanOrEqual(1);

    // Tall window: both fit, so opening the section must not scroll the
    // editor out of view.
    await summary.click();
    await expect(section).toHaveJSProperty('open', true);
    const tallColumn = (await stack.boundingBox())!;
    const tallPane = (await pane.boundingBox())!;
    expect(tallPane.y).toBeGreaterThanOrEqual(tallColumn.y - 1);
    expect(tallPane.height).toBeGreaterThan(200);
    await summary.click();
    await expect(section).toHaveJSProperty('open', false);

    // Short window: the opened summary is brought into the column's view.
    await page.setViewportSize({ width: 1440, height: 600 });
    await summary.click();
    await expect(section).toHaveJSProperty('open', true);
    await expect
      .poll(
        async () => {
          const box = (await summary.boundingBox())!;
          const column = (await stack.boundingBox())!;
          return box.y < column.y + column.height;
        },
        {
          message:
            'the Secret bindings summary should be scrolled into the column view',
        },
      )
      .toBe(true);
    const paneBox = (await pane.boundingBox())!;
    expect(paneBox.height).toBeGreaterThan(200);
    const sectionBox = (await section.boundingBox())!;
    expect(sectionBox.y).toBeGreaterThanOrEqual(paneBox.y + paneBox.height - 1);

    const reconnect = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        /\/integrations\/filesystem-tools\/reconnect$/.test(request.url()),
    );
    await page.getByRole('button', { name: 'Reconnect' }).click();
    await reconnect;
  });

  // #1180: `connections-tools` is one of the routes where `SplitPaneLayout`'s
  // mobile detail sheet marks `PageFrame`'s route frame `inert`
  // (PageFrame.tsx:155) while it is open. `DeleteIntegrationModal` opens from
  // "Delete" INSIDE `IntegrationEditorPanel` — the exact detail content
  // `SplitPaneLayout` portals into `PageFrame`'s mobile-detail slot once an
  // integration is selected on a phone — so it used to render as a plain
  // sibling of `SplitPaneLayout`, inside the `inert` its own trigger was
  // exempt from: visible, but `.focus()` a no-op and both buttons
  // unclickable. A visibility assertion cannot tell the two states apart —
  // this proves focus and a real click instead (#1131's coverage shape).
  test('the delete confirm stays reachable inside a phone mobile detail sheet', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/tools');

    await page.getByRole('button', { name: /Filesystem Tools/ }).click();
    await page.waitForSelector('#int-name', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Delete' }).click();

    const confirm = page.getByRole('alertdialog', {
      name: 'Delete tool server',
    });
    await expect(confirm).toBeVisible();
    const cancel = confirm.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeFocused();
    const deleteAction = confirm.getByRole('button', {
      name: 'Delete',
      exact: true,
    });
    const bounds = await deleteAction.boundingBox();
    expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(
      page.viewportSize()!.height,
    );
    expect(
      await deleteAction.evaluate((button) => {
        const box = button.getBoundingClientRect();
        return button.contains(
          document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2,
          ),
        );
      }),
    ).toBe(true);
    await cancel.click();
    await expect(confirm).toBeHidden();
    await expect(page.locator('#int-name')).toBeVisible();
  });

  test('knowledge view guards a dirty data-directory edit before navigating away', async ({
    page,
  }) => {
    const vectorDbConnection: ModelConnection = {
      id: 'lancedb-builtin',
      kind: 'model',
      type: 'lancedb',
      name: 'Built-in Vector Store',
      enabled: true,
      capabilities: ['vectordb'],
      config: { dataDir: '/data/lancedb' },
      status: 'ready',
      prerequisites: [],
      lastCheckedAt: null,
    };

    // Overrides the beforeEach seed's empty connection list for this test
    // only (Playwright routes are LIFO — this handler, registered after
    // seedConnectionsRoutes, is checked first; non-GET requests fall back
    // to the shared handler).
    await page.route('**/api/connections', async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fallback();
        return;
      }
      await route.fulfill(json({ success: true, data: [vectorDbConnection] }));
    });

    await page.goto('/customize/knowledge');
    // The view renders inside `CustomizeSectionFrame`'s own
    // `PageHeaderScope`, so the frame's header wins: eyebrow `Customize`,
    // H1 `Knowledge`. Nothing on the page says "Knowledge infrastructure".
    await expect(
      page.getByRole('heading', { name: 'Knowledge', level: 1, exact: true }),
    ).toBeVisible();

    const dataDirInput = page.locator(
      '.knowledge-view__field input.editor-input',
    );
    await expect(dataDirInput).toHaveValue('/data/lancedb');
    await dataDirInput.fill('/data/lancedb-edited');

    // Leaving via the Customize list. `useUnsavedGuard` registers a GLOBAL
    // navigation guard while dirty and `navigationStore.navigate` runs every
    // guard on any pathname change, so the list's link — which navigates in
    // place (`views/customize/CustomizeItemLink.tsx`) — is arbitrated by it
    // exactly as the old rail tab was.
    const breadcrumb = page
      .getByRole('navigation', { name: 'Customize' })
      .getByRole('link', { name: /^Providers\b/ });

    await breadcrumb.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('heading', { name: 'Unsaved Changes' }),
    ).toBeVisible();

    // Cancel keeps the edit and stays on the Knowledge view.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(dataDirInput).toHaveValue('/data/lancedb-edited');
    await expect(page).toHaveURL(/\/customize\/knowledge$/);

    // Discard proceeds with the navigation.
    await breadcrumb.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Discard' })
      .click();
    await expect(page).toHaveURL(/\/customize\/providers$/);
  });
});
