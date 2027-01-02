import type { ConnectionReadinessEvidence } from '@kontourai/station-contracts/tool';
import { devices, expect, type Page } from '@playwright/test';
import { contrastRatio } from './helpers/color-contrast';
import { stationToolReads } from './helpers/connection-fixtures';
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
    if (method === 'GET' && Object.hasOwn(stationToolReads, path)) {
      await route.fulfill(json(stationToolReads[path]));
      return;
    }
    const auxiliaryToolsRead =
      method === 'GET' &&
      (path === '/api/registry/integrations' ||
        path === '/api/registry/sources');
    if (auxiliaryToolsRead) {
      await route.fulfill(json({ success: true, data: [] }));
      return;
    }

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

    if (method === 'GET' && path === '/api/plugins/visibility') {
      return route.fulfill(
        json({
          success: true,
          data: {
            principals: [
              {
                id: 'local-operator',
                display: 'Operator',
                revoked: false,
                operator: true,
                plugins: [],
              },
            ],
          },
        }),
      );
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
      if (body.config.apiKey) {
        delete body.config.apiKey;
        body.config.apiKeyConfigured = true;
      }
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
      if (
        integrationId === 'fixture-reports' ||
        state.integrations.some((entry) => entry.id === integrationId)
      ) {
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
          check: {
            status: 'passed',
            checkedAt,
            source: 'explicit-test',
            ...(existingModel.config.isProxy
              ? {
                  formatsCheckedAt: checkedAt,
                  formats: {
                    'openai-chat': 'answers',
                    'openai-responses': 'answers',
                    'anthropic-messages': 'answers',
                  },
                }
              : {}),
          },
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

      if (path === '/acp/installation' && route.request().method() === 'GET') {
        await route.fulfill(
          json({
            success: true,
            data: { state: 'none', number: 'fixture.1' },
          }),
        );
        return;
      }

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
        // What the route answers once the engine connected: the connection,
        // and the receipt of the Agent it materialized. The SDK waits for the
        // receipt before it reports success, so the page opens only then.
        await route.fulfill(
          json({
            success: true,
            data: {
              id: 'kiro',
              name: 'Kiro CLI',
              command: 'kiro',
              args: ['--acp'],
              enabled: true,
              status: 'available',
            },
            agent: {
              data: { slug: 'kiro', name: 'Kiro CLI' },
              created: true,
            },
          }),
        );
        return;
      }

      return rejectUnexpectedFixtureRequest(route);
    },
  );
}

async function allowProviderCheck(page: Page) {
  await page.route('**/api/connections/check', async (route) => {
    await route.fulfill(
      json({
        success: true,
        data: {
          status: 'passed',
          checkedAt: new Date().toISOString(),
          models: [{ id: 'llama3.2', name: 'llama3.2' }],
          modelCount: 1,
          testMessage: 'not-sent',
        },
      }),
    );
  });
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
    await expect(page).toHaveURL(
      /\/customize\/providers\/new(?:\?service=ollama)?$/,
    );
    // A detected provider is already known, so this entry skips the catalogue
    // and opens at its check with its local endpoint filled in.
    await expect(
      page.getByRole('textbox', { name: 'Address', exact: true }),
    ).toHaveValue('http://localhost:11434');
    await expect(
      page.getByRole('button', { name: 'Check and add' }),
    ).toBeVisible();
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

  test('keeps the add-provider catalogue tappable above an open mobile chat dock', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers/new?dock=open');

    const dock = page.locator('#chat-dock');
    await expect(dock).toBeVisible();
    // The fixture already holds an Ollama connection, and the catalogue sends
    // an added service to its own page. A proxy is never "added" (each address
    // is its own), so its row always opens the new-provider form.
    const proxy = page
      .getByRole('region', { name: 'One address for many models' })
      .getByRole('button', { name: 'Hub or proxy', exact: true });
    await expect(proxy).toBeVisible();

    // The row's centre must hit the row, not the dock that sits over the page:
    // for the first row, and for one that has to be scrolled above the dock.
    const low = page
      .getByRole('region', { name: 'Many models, one bill' })
      .getByRole('button', { name: 'OpenRouter', exact: true });
    for (const target of [low, proxy]) {
      await target.scrollIntoViewIfNeeded();
      const geometry = await target.evaluate((button) => {
        const row = button.closest('.page-row') ?? button;
        const box = row.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        const dockBox = document
          .querySelector('#chat-dock')
          ?.getBoundingClientRect();
        return {
          height: box.height,
          bottom: box.bottom,
          dockTop: dockBox?.top ?? Infinity,
          hitIsRow: Boolean(hit && row.contains(hit)),
          hitIsDock: Boolean(hit?.closest('#chat-dock')),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        };
      });
      const diagnostics = JSON.stringify(geometry, null, 2);
      expect(geometry.hitIsDock, diagnostics).toBe(false);
      expect(geometry.hitIsRow, diagnostics).toBe(true);
      expect(geometry.height, diagnostics).toBeGreaterThanOrEqual(
        MIN_TOUCH_TARGET_PX,
      );
      expect(geometry.bottom, diagnostics).toBeLessThanOrEqual(
        geometry.dockTop + 1,
      );
      expect(geometry.scrollWidth, diagnostics).toBeLessThanOrEqual(
        geometry.innerWidth,
      );
    }

    await proxy.click();
    // The new-provider form: an empty address to fill, and the check beside it.
    await expect(
      page.getByRole('textbox', { name: 'Address', exact: true }),
    ).toHaveValue('');
    await expect(
      page.getByRole('button', { name: 'Check and add' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/customize\/providers\/new/);
  });

  test('returns mobile Connections focus across browser closes without carrying it into a direct detail', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers');

    // The overview lists a provider as a link row (2.11); opening it moves to
    // the provider's own page.
    const row = page.getByRole('link', { name: /Local Ollama/ });
    await row.focus();
    await row.press('Enter');
    await expect(page).toHaveURL(/\/customize\/providers\/ollama-local$/);
    await page.goBack();
    // The row's own focus return is exercised below; this journey keeps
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
    await expect(
      page.getByRole('heading', { name: 'Add a provider' }),
    ).toBeVisible();
    // The add page has no Cancel or Back of its own at the catalogue: the
    // browser's Back is the way out, and it returns to the list.
    await page.goBack();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(add).toBeVisible();

    // Drive the route authority directly, without activating a row. This is a
    // real SPA history route (as from a deep link/history navigation), so the
    // detail has no semantic opener. Back must fall back to the list, never
    // resurrect the Add chain the close already consumed.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/customize/providers/ollama-local');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page).toHaveURL(/\/customize\/providers\/ollama-local$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(
      page.getByRole('link', { name: /Local Ollama/ }),
    ).toBeVisible();
  });

  test('Back from a provider returns focus to its row on the overview', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers');

    const row = page.getByRole('link', { name: /Local Ollama/ });
    await row.focus();
    await row.press('Enter');
    await expect(page).toHaveURL(/\/customize\/providers\/ollama-local$/);
    await expect(
      page.getByRole('link', { name: 'Providers', exact: true }),
    ).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/customize\/providers$/);
    await expect(row).toBeFocused();

    // On a computer the way back is in the top bar, and takes the focus there.
    await page.setViewportSize({ width: 1440, height: 900 });
    await row.focus();
    await row.press('Enter');
    await expect(page).toHaveURL(/\/customize\/providers\/ollama-local$/);
    await expect(
      page
        .locator('.app-toolbar__breadcrumb-link')
        .filter({ hasText: /^Providers$/ }),
    ).toBeFocused();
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

    // What Station found on this computer comes first, one click from Add.
    const found = page
      .getByRole('heading', { name: /^Found on this computer/ })
      .locator('xpath=ancestor::section[1]');
    await expect(found.getByText('Kiro CLI')).toBeVisible();
    const kiro = found.getByRole('button', { name: 'Add Kiro CLI' });

    // Enter proves the found engine's Add is a keyboard-reachable action.
    const connects: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().includes('/acp/registry/')
      )
        connects.push(new URL(request.url()).pathname.replace(/^\/api/, ''));
    });
    await kiro.focus();
    await kiro.press('Enter');

    // One click adds it, and the engine's own page opens. Exactly one request
    // went out, and it named Kiro.
    await expect(page).toHaveURL(/\/customize\/engines\/kiro$/);
    expect(connects).toEqual(['/acp/registry/kiro/install']);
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
      page.getByRole('heading', {
        name: 'Custom engine',
        level: 1,
        exact: true,
      }),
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

      const kiro = page.getByRole('button', { name: 'Add Kiro CLI' });
      const custom = page.getByRole('button', {
        name: 'Custom engine',
        exact: true,
      });
      for (const control of [kiro, custom]) {
        await control.scrollIntoViewIfNeeded();
        const target = await control.evaluate((button) => {
          const row = button.matches('.page-row__link')
            ? button.closest('.page-row--linked')!
            : button;
          const { x, y, width, height } = row.getBoundingClientRect();
          const hitsButton = [y + 1, y + height - 1].every((sampleY) =>
            button.contains(document.elementFromPoint(x + width / 2, sampleY)),
          );
          return { height, hitsButton };
        });
        expect(target.height).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
        expect(target.hitsButton).toBe(true);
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

      await custom.click();
      await expect(page).toHaveURL(/\/customize\/engines\/new$/);
      const setup = page.getByRole('region', { name: 'Engine setup' });
      const connect = setup.getByRole('button', { name: 'Check engine' });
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
    // An engine that is not on this computer is one to install, not a
    // one-click add: it sits under "Install one" and opens its own setup.
    const install = page
      .getByRole('heading', { name: /^Install one/ })
      .locator('xpath=ancestor::section[1]');
    await expect(
      install.getByRole('button', { name: 'Claude Code', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Add Claude Code' }),
    ).toHaveCount(0);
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
    // empty engine list has no count chip, while the one provider reads 1.
    const customizeList = page.getByRole('navigation', { name: 'Customize' });
    await expect(
      customizeList.getByRole('link', { name: 'Engines', exact: true }),
    ).toBeVisible();
    await expect(
      customizeList.getByRole('link', { name: 'Providers 1', exact: true }),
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

  test('keyboard focus reveals the second engine above the phone dock before and after routing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await installVisualViewportFixture(page);
    await allowProviderCheck(page);
    await page.goto('/customize/providers/new?service=proxy&engine=claude');
    await page.getByLabel('Name', { exact: true }).fill('Team hub');
    await page
      .getByLabel('Address', { exact: true })
      .fill('http://localhost:8317');
    await page
      .getByLabel('Key', { exact: true })
      .fill('placeholder-key-not-real');
    await page.getByRole('button', { name: 'Check and add' }).click();

    const codex = page.getByRole('button', { name: 'Route Codex here' });
    const back = page.getByRole('button', { name: 'Back to Claude Code' });
    async function expectRouteInView() {
      await expect(codex).toBeFocused();
      await expect
        .poll(() =>
          codex.evaluate((button) => {
            const box = button.getBoundingClientRect();
            const style = getComputedStyle(button);
            const ring =
              parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            const x = box.left + box.width / 2;
            const visible = (y: number) =>
              button.contains(document.elementFromPoint(x, y));
            const footer = document
              .querySelector('.add-provider__actions')
              ?.getBoundingClientRect();
            const dock = document
              .querySelector('#chat-dock')
              ?.getBoundingClientRect();
            return (
              ring > 0 &&
              box.top >= ring &&
              box.bottom + ring <=
                Math.min(
                  innerHeight,
                  footer?.top ?? Infinity,
                  dock?.top ?? Infinity,
                ) &&
              visible(box.top + 1) &&
              visible(box.bottom - 1)
            );
          }),
        )
        .toBe(true);
    }
    const route = page.getByRole('button', { name: 'Route Claude Code here' });
    for (const first of [
      route,
      page.getByRole('link', { name: 'Change', exact: true }),
    ]) {
      await first.focus();
      await page.keyboard.press('Tab');
      await expectRouteInView();
      await page.keyboard.press('Tab');
      await expect(back).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expectRouteInView();
      if (first === route) {
        await route.click();
        await page
          .getByRole('dialog')
          .getByRole('button', { name: 'Route Claude Code here' })
          .click();
        await expect(
          page.getByText(
            'Every Claude Code chat on this Station goes through Team hub.',
          ),
        ).toBeVisible();
      }
    }
  });

  test('provider checks, provider creation and runtime saving settle', async ({
    page,
  }, testInfo) => {
    const desktopViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await installVisualViewportFixture(page);
    await page.goto('/customize/providers/ollama-local');
    // The saved provider's page runs its own check; the settings form's Test
    // connection sits under Advanced.
    const retryCheck = page.getByRole('button', {
      name: 'Retry check',
      exact: true,
    });
    await retryCheck.scrollIntoViewIfNeeded();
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
    await retryCheck.click();
    expect((await modelCheck).status()).toBe(200);
    await expect(
      page.getByText('Ready', { exact: true }).first(),
    ).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath('model-check-after-390.png'),
      animations: 'disabled',
    });
    await page.setViewportSize(desktopViewport);

    // `/connections/providers` redirects to Customize › Providers. The add
    // flow is a ROUTE, not a dialog: the frame's action navigates to
    // `/customize/providers/new`, which is the catalogue.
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
      page.getByRole('heading', { name: 'Add a provider' }),
    ).toBeVisible();

    await allowProviderCheck(page);
    // Not Ollama: the fixture already holds one, and its row opens that
    // provider's page. A proxy is never "added", so its row opens the form.
    await page
      .getByRole('region', { name: 'One address for many models' })
      .getByRole('button', { name: 'Hub or proxy', exact: true })
      .click();
    await page
      .getByRole('textbox', { name: 'Address', exact: true })
      .fill('http://localhost:8317/v1');
    await page
      .getByLabel('Key', { exact: true })
      .fill('placeholder-key-not-real');
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    const nameField = page.getByRole('textbox', { name: 'Name' });
    await expect(nameField).toHaveValue('');
    await expect(nameField).toHaveAttribute('placeholder', 'e.g. CLIProxy');
    await nameField.fill('Team Proxy');
    await page
      .getByRole('button', { name: 'Check and add', exact: true })
      .click();
    await expect(page.getByText(/Connected\. Team Proxy/)).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Route Codex here' }),
    ).toBeEnabled();
    await page.getByRole('button', { name: 'Open provider page' }).click();

    // The save settles: the route moves to the persisted id and the page names it.
    await expect(page).toHaveURL(/\/customize\/providers\/[0-9a-f-]{36}$/);
    await expect(
      page.getByRole('heading', { name: /Team Proxy/ }).first(),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Save', exact: true }),
    ).toBeVisible();

    await page.route(
      (url) => url.pathname === '/acp/registry/codex/install-terminal',
      (route) =>
        route.request().method() === 'GET'
          ? route.fulfill(
              json({
                success: true,
                data: {
                  name: 'Codex Runtime',
                  command: 'codex',
                  allowed: false,
                  canStop: false,
                  terminal: null,
                },
              }),
            )
          : rejectUnexpectedFixtureRequest(route),
    );
    await page.goto('/customize/engines/codex');
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    // By accessible name: inside the Advanced disclosure the old
    // `.editor-field .editor-input` also matches the read-only Type/Status/
    // Catalog cells.
    const engineName = page.getByRole('textbox', { name: 'Name' });
    const saveEngine = page.waitForResponse(
      (response) =>
        response.request().method() === 'PUT' &&
        new URL(response.url()).pathname === '/api/connections/codex',
    );
    await engineName.fill('Codex Runtime Updated');
    await engineName.press('Tab');
    expect((await saveEngine).ok()).toBe(true);
    await expect(
      page.getByRole('heading', { name: /^Codex Runtime Updated/, level: 1 }),
    ).toBeVisible();
    await expect(engineName).toHaveValue('Codex Runtime Updated');

    const smoke = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/connections/codex/smoke',
    );
    await page
      .getByRole('button', { name: 'Check connection', exact: true })
      .click();
    // The check sends one short message, so it asks first.
    await page
      .getByRole('dialog', { name: /^Check .*connection$/ })
      .getByRole('button', { name: 'Check', exact: true })
      .click();
    expect((await smoke).postDataJSON()).toEqual({ confirmed: true });
    await expect(
      page.getByText('Connected. Codex Runtime Updated answered.'),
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
      page.getByRole('heading', { name: 'Add a provider' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'OpenRouter', exact: true }).click();

    // The address is the preset's own and sits under Advanced; its presence
    // with the preset's value, beside the preset's name, is the "resolved to
    // openai-compat with its config" claim: it fails if the preset stops
    // carrying its address.
    await page.getByRole('button', { name: 'Advanced', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Name' })).toHaveValue(
      'OpenRouter',
    );
    await expect(page.getByRole('textbox', { name: 'Address' })).toHaveValue(
      'https://openrouter.ai/api/v1',
    );
  });

  test('reviewed local Add starts off and Remove asks first', async ({
    page,
  }) => {
    let saved = false;
    const requests: string[] = [];
    const fixture = {
      id: 'fixture-reports',
      kind: 'mcp',
      displayName: 'Fixture Reports',
      transport: 'stdio',
      command: 'fixture-reports',
      enabled: false,
      executionReview: 'e'.repeat(64),
    };
    await page.route('**/integrations**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace(/^\/api(?=\/)/, '');
      if (request.method() === 'POST' && path === '/integrations/reviewed') {
        requests.push('saved');
        saved = true;
        await route.fulfill({
          status: 201,
          json: { success: true, data: fixture },
        });
      } else if (
        request.method() === 'POST' &&
        path === '/integrations/fixture-reports/reconnect'
      ) {
        requests.push('checked');
        await route.fulfill({
          json: {
            success: true,
            data: { ...fixture, probe: { ok: true, toolCount: 0, tools: [] } },
          },
        });
      } else if (
        request.method() === 'DELETE' &&
        path === '/integrations/fixture-reports'
      ) {
        requests.push('removed');
        saved = false;
        await route.fulfill({ json: { success: true } });
      } else if (request.method() === 'GET' && path === '/integrations') {
        await route.fulfill({
          json: { success: true, data: saved ? [fixture] : [] },
        });
      } else if (
        request.method() === 'GET' &&
        path === '/integrations/fixture-reports'
      ) {
        await route.fulfill({ json: { success: true, data: fixture } });
      } else {
        await route.fallback();
      }
    });
    await page.goto('/customize/tools');
    await expect(
      page.getByRole('heading', { name: 'Tool servers', level: 1 }),
    ).toBeVisible();
    // Station keeps this section off until its release (CustomizeSectionFrame),
    // and does not ask for it either: the fixtures would refuse that request.
    await expect(
      page.getByRole('region', { name: 'MCP access', exact: true }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Add tool server' }).click();
    await page.getByRole('tab', { name: 'Your own' }).click();
    const config = page.getByRole('textbox', { name: 'Config' });
    await expect(config).toHaveValue('');
    await config.fill(
      JSON.stringify({
        mcpServers: { 'fixture-reports': { command: 'fixture-reports' } },
      }),
    );
    await page.getByRole('button', { name: 'Review config' }).click();
    await expect(
      page.getByText(/This program runs on this computer/),
    ).toBeVisible();
    expect(requests).toEqual([]);
    await page.getByRole('button', { name: 'Add and run a check' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add tool server' });
    await expect(
      dialog.getByRole('button', { name: 'Turn on', exact: true }),
    ).toBeVisible();
    expect(requests).toEqual(['saved', 'checked']);
    await page.getByRole('button', { name: 'Close add tool server' }).click();
    await expect(dialog).toBeHidden();
    await page
      .getByRole('button', { name: 'Fixture Reports', exact: true })
      .click();
    await expect(page).toHaveURL(/\/customize\/tools\/fixture-reports$/);
    await page
      .getByRole('button', { name: 'More tool server actions' })
      .click();
    await page.getByRole('menuitem', { name: 'Remove' }).click();
    const confirmation = page.getByRole('alertdialog', {
      name: 'Remove tool server',
    });
    expect(requests).toEqual(['saved', 'checked']);
    await confirmation
      .getByRole('button', { name: 'Remove', exact: true })
      .click();
    await expect.poll(() => requests).toEqual(['saved', 'checked', 'removed']);
    await expect(page).toHaveURL(/\/customize\/tools$/);
    await expect(
      page.getByRole('button', { name: 'Fixture Reports', exact: true }),
    ).toHaveCount(0);
  });

  for (const viewport of [
    { width: 1440, height: 600 },
    { width: 390, height: 844 },
  ]) {
    test(`Sign-in and secrets and Remove stay in reach at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      if (viewport.width === 390) await installVisualViewportFixture(page);
      await page.goto('/customize/tools');
      await page.getByRole('button', { name: /Filesystem Tools/ }).click();
      const secrets = page.getByRole('region', { name: 'Sign-in and secrets' });
      await expect(secrets).toBeVisible();
      expect(
        await secrets.evaluate((el) => getComputedStyle(el).position),
      ).not.toBe('absolute');
      if (viewport.width === 390) {
        const users = await page
          .getByRole('region', { name: 'Used by' })
          .boundingBox();
        const tools = await page
          .getByRole('region', { name: 'Tools it provides' })
          .boundingBox();
        expect(users!.y).toBeLessThan(tools!.y);
      }
      await page
        .getByRole('button', { name: 'More tool server actions' })
        .click();
      await page.getByRole('menuitem', { name: 'Remove' }).click();
      const confirmation = page.getByRole('alertdialog', {
        name: 'Remove tool server',
      });
      await expect(confirmation).toBeVisible();
      const cancel = confirmation.getByRole('button', {
        name: 'Cancel',
        exact: true,
      });
      await expect(cancel).toBeFocused();
      await confirmation.evaluate((panel) =>
        Promise.all(
          panel.getAnimations().map((animation) => animation.finished),
        ),
      );
      const remove = confirmation.getByRole('button', {
        name: 'Remove',
        exact: true,
      });
      const bounds = await remove.boundingBox();
      if (viewport.width === 390)
        expect(bounds?.height ?? 0).toBeGreaterThanOrEqual(MIN_TOUCH_TARGET_PX);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
      expect(
        await remove.evaluate((button) => {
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
      await expect(confirmation).toBeHidden();
      await expect(secrets).toBeVisible();
      const checkNow = page
        .getByRole('region', { name: 'Tools it provides' })
        .getByRole('button', { name: 'Check now', exact: true });
      await page.route(
        '**/integrations/filesystem-tools/reconnect',
        async (route) => {
          if (route.request().method() !== 'POST') {
            await route.fallback();
            return;
          }
          await route.fulfill(json({ success: true }));
        },
      );
      await checkNow.click();
      const review = page.getByRole('dialog', { name: 'Run a check?' });
      await expect(
        review.getByText(/This program runs on this computer/),
      ).toBeVisible();
      const [checked] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname.endsWith(
              '/integrations/filesystem-tools/reconnect',
            ),
        ),
        review
          .getByRole('button', { name: 'Run a check', exact: true })
          .click(),
      ]);
      expect(checked.ok()).toBe(true);
    });
  }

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

    // The page lists libraries of deleted Projects; there are none here.
    await page.route('**/api/knowledge/capabilities', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(
            json({
              success: true,
              data: {
                canManageSources: true,
                canAttachLegacy: true,
                canCheckHostPaths: true,
              },
            }),
          )
        : route.fallback(),
    );
    await page.route('**/api/knowledge/roots', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill(json({ success: true, data: [] }))
        : route.fallback(),
    );

    await page.goto('/customize/knowledge');
    // The view renders inside `CustomizeSectionFrame`'s own
    // `PageHeaderScope`, so the frame's header wins: eyebrow `Customize`,
    // H1 `Knowledge`. The page is named Knowledge, never "Knowledge infrastructure".
    await expect(
      page.getByRole('heading', { name: 'Knowledge', level: 1, exact: true }),
    ).toBeVisible();

    // Where the index is stored sits behind Advanced.
    await page.getByRole('button', { name: /^Advanced/ }).click();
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
