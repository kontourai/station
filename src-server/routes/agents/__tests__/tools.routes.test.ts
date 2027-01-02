import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { HIDDEN_ARGUMENT } from '@kontourai/station-contracts/tool-server-arguments';
import { ToolServerCredentialStore } from '@kontourai/station-shared/tool-server-credential-store';
import { describe, expect, test, vi } from 'vitest';
import {
  acceptedArguments,
  argumentRefusals,
  argumentRuleRepresentatives,
  failFixtureArgumentUrlIteration,
  fixtureArgumentSecret,
  legacyArgumentCases,
  unparsedFixtureUrlArgument,
} from '../../../../packages/contracts/src/__tests__/tool-server-arguments.fixture.js';
import { readJson as json } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import {
  loadIntegrationConfig,
  saveIntegrationConfig,
} from '../../../domain/config-loader-storage.js';
import { rebuildOrClearRuntimeProjections } from '../../../runtime/bootstrap/runtime-projection-recovery.js';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import { recordIntegrationOrigin } from '../../../services/plugins/integration-origin.js';

// Spread the real module rather than enumerating instruments by hand: this
// list grew to 14 and still went stale when the route recorded
// `toolDefinitionOps`, failing three tests with an assertion message that
// named the mock nowhere (archive#3112).
vi.mock('../../../telemetry/metrics.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../telemetry/metrics.js')>()),
  toolCalls: { add: vi.fn() },
  integrationIconAssetReads: { add: vi.fn() },
  mcpUiResolveTotal: { add: vi.fn() },
  mcpUiResourceReadTotal: { add: vi.fn() },
  mcpUiToolCallTotal: { add: vi.fn() },
  mcpUiToolCallRequestOpened: { add: vi.fn() },
  mcpUiToolCallRequestResolved: { add: vi.fn() },
  mcpUiRenderPermissionChecks: { add: vi.fn() },
  mcpUiRenderPermissionRevokes: { add: vi.fn() },
  mcpUiRenderPermissionAllows: { add: vi.fn() },
  toolServerLifecycle: { add: vi.fn() },
  toolServerOAuth: { add: vi.fn() },
  toolServerProbes: { add: vi.fn() },
  toolServerCredentialWrites: { add: vi.fn() },
}));

const { createToolRoutes } = await import('../tools.js');
const { mcpUiToolCallRequestResolved } = await import(
  '../../../telemetry/metrics.js'
);
const { MCPService, ToolServerChangedError } = await import(
  '../../../services/plugins/mcp-service.js'
);
const { MCPAppsToolAccessError } = await import(
  '../../../runtime/mcp/mcp-apps-metadata.js'
);

function createMockMCPService() {
  return {
    listIntegrations: vi
      .fn()
      .mockResolvedValue([{ id: 'mcp-1', name: 'Test MCP' }]),
    getToolAgentMap: vi.fn().mockResolvedValue({ 'mcp-1': ['default'] }),
    getConnectionStatus: vi.fn().mockReturnValue({ connected: true }),
    saveIntegration: vi.fn().mockResolvedValue(undefined),
    getIntegration: vi
      .fn()
      .mockResolvedValue({ id: 'mcp-1', name: 'Test MCP', type: 'stdio' }),
    deleteIntegration: vi.fn().mockResolvedValue(undefined),
    resetRuntimeState: vi
      .fn()
      .mockResolvedValue({ rebuilt: false, scope: 'integration' }),
    setEnabled: vi
      .fn()
      .mockResolvedValue({ id: 'mcp-1', kind: 'mcp', enabled: false }),
    applyDisabledTools: vi.fn().mockResolvedValue({
      id: 'mcp-1',
      kind: 'mcp',
      disabledTools: ['mcp-1_write'],
    }),
    probeIntegration: vi.fn().mockResolvedValue({
      id: 'mcp-1',
      kind: 'mcp',
      enabled: true,
      probe: {
        ok: true,
        toolCount: 1,
        checkedAt: '2026-08-14T00:00:00.000Z',
      },
    }),
    getMCPToolCatalog: vi.fn().mockResolvedValue([
      {
        name: 'mcp-1_render',
        originalName: 'render',
        serverId: 'mcp-1',
        _meta: { ui: { resourceUri: 'ui://mcp-1/render.html' } },
      },
    ]),
    getMCPUIToolCatalog: vi.fn().mockResolvedValue({
      available: false,
    }),
    readMCPUIResource: vi.fn().mockResolvedValue({
      uri: 'ui://mcp-1/render.html',
      mimeType: 'text/html',
      text: '<h1>panel</h1>',
    }),
    callMCPUITool: vi.fn().mockResolvedValue({ content: [{ type: 'text' }] }),
    readMCPUIResourceFromTool: vi.fn().mockResolvedValue({
      uri: 'ui://mcp-1/render',
      mimeType: 'text/html;profile=mcp-app',
      text: '<main>embedded</main>',
    }),
  };
}

function enableReadOnlyInitialResult(
  service: ReturnType<typeof createMockMCPService>,
) {
  service.getMCPUIToolCatalog.mockResolvedValue({
    available: true,
    tools: [
      {
        name: 'mcp-1_render',
        toolName: 'mcp-1_render',
        originalName: 'render',
        annotations: { readOnlyHint: true },
      },
    ],
  });
}

describe('Tool Routes', () => {
  const makeTempDir = trackTempDirs();
  test('refuses event reads before upstream work and before returning results after operator loss', async () => {
    let operator = false;
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((finish) => {
        resolve = finish;
      });
      return { promise, resolve };
    }
    const catalog = deferred<{
      supported: true;
      events: Array<{ name: string }>;
    }>();
    const started = deferred<void>();
    const service = new MCPService(
      new ConfigLoader({ projectHomeDir: makeTempDir('events-routes-') }),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const discoverMCPEvents = vi
      .spyOn(service, 'discoverMCPEvents')
      .mockImplementation(() => {
        started.resolve();
        return catalog.promise;
      });
    const app = createToolRoutes(service, vi.fn(), {
      async authorizeOperator() {
        if (!operator) throw new Error('Operator required');
      },
    });
    const check = () =>
      app.request('/mcp-1/events/discover', { method: 'POST' });

    expect((await check()).status).toBe(403);
    expect(discoverMCPEvents).not.toHaveBeenCalled();

    operator = true;
    const pending = check();
    await started.promise;
    operator = false;
    catalog.resolve({ supported: true, events: [{ name: 'private-work' }] });
    const response = await pending;
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      error: 'Only the Station operator can check events.',
    });

    operator = true;
    const poll = vi.spyOn(service, 'pollMCPEvents');
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          operator = false;
          controller.enqueue(
            new TextEncoder().encode(
              JSON.stringify({ name: 'work.settled', cursor: null }),
            ),
          );
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const init = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      duplex: 'half' as const,
    };
    expect((await app.request('/mcp-1/events/poll', init)).status).toBe(403);
    expect(poll).not.toHaveBeenCalled();
  });

  test.each(['operator', 'integration'] as const)(
    'stops a held managed event frame when the %s loses authority before the consumer reads',
    async (owner) => {
      const service = new MCPService(
        new ConfigLoader({
          projectHomeDir: makeTempDir('event-stream-route-'),
        }),
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        { warn: vi.fn() },
      );
      let operator = true;
      let integration = true;
      let stageFrame!: () => void;
      const pendingFrame = new Promise<void>((resolve) => {
        stageFrame = resolve;
      });
      let sourceSignal: AbortSignal | undefined;
      const readStream = vi.spyOn(service, 'readMCPEventStream');
      readStream.mockImplementation(
        async (_server, _input, publish, signal) => {
          sourceSignal = signal;
          const assertCurrent = () => {
            if (!integration) throw new Error('Integration changed');
          };
          await publish(
            {
              type: 'active',
              cursor: 'approved-cursor',
              truncated: false,
              heartbeatMs: 5000,
            },
            assertCurrent,
          );
          const held = publish(
            {
              type: 'event',
              cursor: 'private-cursor',
              eventId: 'private-event',
              timestamp: '2026-11-23T18:00:00Z',
              data: { outcome: 'private-outcome' },
            },
            assertCurrent,
          );
          stageFrame();
          await held;
        },
      );
      const app = createToolRoutes(service, vi.fn(), {
        async authorizeOperator() {
          if (!operator) throw new Error('Operator required');
        },
      });
      const response = await app.request('/mcp-1/events/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'work.settled', cursor: null }),
      });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      try {
        const active = await reader.read();
        expect(new TextDecoder().decode(active.value)).toContain(
          'approved-cursor',
        );
        await pendingFrame;
        expect(readStream.mock.calls[0]?.[0]).toBe('mcp-1');
        if (owner === 'operator') operator = false;
        else integration = false;
        expect(await reader.read()).toEqual({ done: true, value: undefined });
        expect(sourceSignal?.aborted).toBe(true);
      } finally {
        await reader.cancel();
      }
    },
  );

  test('serves only a resolver-approved local icon with private caching and nosniff', async () => {
    const asset = {
      body: Buffer.from('png'),
      contentType: 'image/png' as const,
      etag: '"asset"',
    };
    const app = createToolRoutes(createMockMCPService() as any, vi.fn(), {
      integrationIconAssets: {
        resolve: vi.fn().mockResolvedValue({ status: 'found', asset }),
      },
    });
    const response = await app.request('/local/icon');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('image/png');
    expect(response.headers.get('cache-control')).toBe('private, max-age=3600');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('etag')).toBe('"asset"');
    const cached = await app.request('/local/icon', {
      headers: { 'if-none-match': '"asset"' },
    });
    expect(cached.status).toBe(304);
  });

  test('does not serve a missing or invalid icon', async () => {
    const app = createToolRoutes(createMockMCPService() as any, vi.fn(), {
      integrationIconAssets: {
        resolve: vi.fn().mockResolvedValue({ status: 'invalid' }),
      },
    });
    const response = await app.request('/../../etc/icon');
    expect(response.status).toBe(404);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('GET / lists tools with agent usage', async () => {
    const app = createToolRoutes(createMockMCPService() as any, vi.fn());
    const body = await json(await app.request('/'));
    expect(body.success).toBe(true);
    expect(body.data[0].usedBy).toEqual(['default']);
  });

  test('cold probe inventory uses native tool identities and keeps disabled controls visible for re-enabling', async () => {
    const service = createMockMCPService();
    service.listIntegrations.mockResolvedValue([
      {
        id: 'weather',
        kind: 'mcp',
        disabledTools: ['weather_weatherRead'],
        probe: {
          ok: true,
          checkedAt: '2026-10-02T00:00:00Z',
          toolCount: 2,
          toolNames: ['weather_read', 'weather_weather_read'],
        },
      },
    ]);
    service.getMCPToolCatalog.mockResolvedValue([]);
    const app = createToolRoutes(service as any, vi.fn());
    const result = await json(await app.request('/'));
    expect(result.data[0].tools).toEqual([
      {
        name: 'weather_read',
        toolName: 'read',
        disabled: false,
        classificationSource: 'publisher',
      },
      {
        name: 'weather_weatherRead',
        toolName: 'weather_read',
        disabled: true,
        classificationSource: 'publisher',
      },
    ]);
    expect(result.data[0].disabledTools).toEqual(['weather_weatherRead']);
  });

  test('projects built-in and supplied tool groups without changing tool identities', async () => {
    const service = createMockMCPService();
    service.listIntegrations.mockResolvedValue([
      { id: 'station-control', name: 'Station' },
      {
        id: 'mcp-1',
        name: 'Test MCP',
        probe: {
          toolNames: ['mcp-1_mcp-1_export_report'],
          tools: [
            {
              name: 'mcp-1_export_report',
              description: 'Export quarterly revenue',
              group: 'Reporting',
            },
          ],
        },
      },
      { id: 'station-docs', name: 'Station documentation' },
    ]);
    service.getMCPToolCatalog.mockResolvedValue([
      {
        name: 'mcp-1_render',
        originalName: 'render',
        serverId: 'mcp-1',
        _meta: { 'ai.kontour/tool-group': 'Reports' },
      },
    ]);
    const app = createToolRoutes(service as any, vi.fn());
    const result = await json(await app.request('/'));
    expect(result.data[0].tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolName: 'search_knowledge',
          group: 'Knowledge',
          title: 'Search knowledge',
          readOnly: true,
        }),
      ]),
    );
    expect(result.data[1].tools).toEqual([
      expect.objectContaining({
        toolName: 'mcp-1_export_report',
        description: 'Export quarterly revenue',
        group: 'Reporting',
      }),
      expect.objectContaining({
        name: 'mcp-1_render',
        toolName: 'render',
        group: 'Reports',
      }),
    ]);
    expect(result.data[2].tools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolName: 'search_station_docs',
          group: 'Documentation',
          readOnly: true,
        }),
      ]),
    );
  });

  test('POST / saves integration', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const body = await json(
      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'new', name: 'New', type: 'stdio' }),
      }),
    );
    expect(body.success).toBe(true);
    expect(svc.saveIntegration).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'new', enabled: false }),
      { personChange: true, explicitFields: [], createOnly: true },
    );
  });

  test('POST / strips caller-supplied service-owned probe state', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const response = await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'new',
        kind: 'mcp',
        probe: {
          ok: false,
          error: 'caller-controlled text',
          toolCount: 0,
          checkedAt: '2026-08-15T00:00:00.000Z',
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(svc.saveIntegration.mock.calls[0]?.[0]).not.toHaveProperty('probe');
  });

  test('POST / converts submitted env material to the write-only secret channel', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    await app.request('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'secure',
        kind: 'mcp',
        env: { API_TOKEN: 'write-boundary-canary' },
      }),
    });
    expect(svc.saveIntegration).toHaveBeenCalledWith(
      {
        id: 'secure',
        kind: 'mcp',
        secretEnv: { API_TOKEN: 'write-boundary-canary' },
        enabled: false,
      },
      { personChange: true, explicitFields: [], createOnly: true },
    );
    expect(svc.saveIntegration.mock.calls[0]?.[0]).not.toHaveProperty('env');
  });

  test('POST / persists a new integration disabled and reloads it disabled', async () => {
    const home = await mkdtemp(join(tmpdir(), 'station-new-disabled-'));
    try {
      const svc = createMockMCPService();
      svc.saveIntegration.mockImplementation((def) =>
        saveIntegrationConfig(home, def.id, def),
      );
      const app = createToolRoutes(svc as any, vi.fn());
      await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'new', name: 'New', type: 'stdio' }),
      });

      const bytes = await readFile(
        join(home, 'integrations', 'new', 'integration.json'),
        'utf8',
      );
      expect(bytes).toContain('"enabled": false');
      expect((await loadIntegrationConfig(home, 'new')).enabled).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('real create route and canonical loader persist an OAuth authorization projection', async () => {
    const home = await mkdtemp(join(tmpdir(), 'station-oauth-create-route-'));
    try {
      const loader = new ConfigLoader({ projectHomeDir: home });
      const svc = new MCPService(
        loader,
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        { warn: vi.fn() },
      );
      const app = createToolRoutes(svc, vi.fn());
      const response = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'oauth-server',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://resource.example/mcp',
        }),
      });
      const responseBody = await response.clone().json();
      expect(response.status, JSON.stringify(responseBody)).toBe(200);

      const created = await loader.loadIntegration('oauth-server');
      await svc.saveIntegration({
        ...created,
        probe: {
          ok: false,
          toolCount: 0,
          checkedAt: '2026-08-15T00:00:00.000Z',
          authorization: { state: 'awaiting-operator-consent' },
        },
      });

      await expect(
        loader.loadIntegration('oauth-server'),
      ).resolves.toMatchObject({
        enabled: false,
        transport: 'streamable-http',
        probe: {
          authorization: { state: 'awaiting-operator-consent' },
        },
      });
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('a save from an older version of a tool server is refused, by the page or a direct call', async () => {
    const loader = new ConfigLoader({
      projectHomeDir: makeTempDir('station-tool-version-'),
    });
    const svc = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const app = createToolRoutes(svc, vi.fn());
    const write = (path: string, method: string, body: object) =>
      app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const revision = async () =>
      (await json(await app.request('/mailbox'))).data.revision as string;
    const created = await write('/', 'POST', {
      id: 'mailbox',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://mail.example.test/mcp',
      contentTrust: 'trusted',
    });
    expect(created.status).toBe(200);
    const opened = await revision();
    expect(opened).toEqual(expect.any(String));

    const withdrawn = await write('/mailbox', 'PUT', {
      contentTrust: 'untrusted',
      expectedRevision: opened,
    });
    expect(withdrawn.status).toBe(200);

    // What a page opened before that sent: every field, as it was.
    const stale = await write('/mailbox', 'PUT', {
      description: 'Reads the archive too.',
      contentTrust: 'trusted',
      endpoint: 'https://mail.example.test/mcp',
      expectedRevision: opened,
    });
    expect(stale.status).toBe(409);
    expect(await json(stale)).toMatchObject({
      success: false,
      code: 'tool-server-changed',
    });
    await expect(loader.loadIntegration('mailbox')).resolves.toMatchObject({
      contentTrust: 'untrusted',
    });
    expect(
      (await loader.loadIntegration('mailbox')).description,
    ).toBeUndefined();

    // Two saves from the same version, at once: one is kept and the other is
    // refused, as out of date or because the first is still being written.
    const current = await revision();
    const both = await Promise.all(
      ['One.', 'Two.'].map((description) =>
        write('/mailbox', 'PUT', { description, expectedRevision: current }),
      ),
    );
    const kept = both.findIndex((response) => response.status === 200);
    expect([409, 400]).toContain(both[1 - kept]?.status);
    expect((await loader.loadIntegration('mailbox')).description).toBe(
      ['One.', 'Two.'][kept],
    );

    const beforePermission = await revision();
    const permission = await write('/mailbox', 'PUT', {
      untrustedContentPermissions: { default: 'deny' },
    });
    expect(permission.status).toBe(200);
    const rejected = await write('/mailbox', 'PUT', {
      untrustedContentPermissions: { default: 'allow' },
      expectedRevision: beforePermission,
    });
    expect(rejected.status).toBe(409);
    await expect(loader.loadIntegration('mailbox')).resolves.toMatchObject({
      untrustedContentPermissions: { default: 'deny' },
    });

    // The write can still find a conflict after the route checked the revision.
    const conflict = new ToolServerChangedError();
    conflict.message = 'internal write diagnostic';
    vi.spyOn(svc, 'saveIntegration').mockRejectedValueOnce(conflict);
    const raced = await write('/mailbox', 'PUT', {
      description: 'After',
      expectedRevision: await revision(),
    });
    expect(raced.status).toBe(409);
    expect(await json(raced)).toEqual({
      success: false,
      code: 'tool-server-changed',
      error: 'This tool server was changed elsewhere. Nothing was saved.',
    });

    // The version is never stored or taken as a setting.
    expect(await loader.loadIntegration('mailbox')).not.toHaveProperty(
      'expectedRevision',
    );
  });

  test('the built-in station-browser id is reserved: create and edit are refused, a stored one still loads and deletes (#6087)', async () => {
    const home = makeTempDir('station-reserved-browser-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    const svc = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const app = createToolRoutes(svc, vi.fn());
    const write = (path: string, method: string, body: object) =>
      app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const definition = {
      id: 'station-browser',
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: 'https://browser.example/mcp',
    };
    const created = await write('/', 'POST', definition);
    expect(created.status).toBe(400);
    expect((await json(created)).error).toContain(
      "Integration id 'station-browser' is reserved",
    );
    await expect(loader.hasIntegration('station-browser')).resolves.toBe(false);
    // Another id is unaffected.
    expect(
      (await write('/', 'POST', { ...definition, id: 'browser-extra' })).status,
    ).toBe(200);

    // One stored before the id was reserved keeps loading as itself, but
    // cannot be edited; it can be deleted.
    await mkdir(join(home, 'integrations', 'station-browser'), {
      recursive: true,
    });
    await writeFile(
      join(home, 'integrations', 'station-browser', 'integration.json'),
      JSON.stringify({ ...definition, enabled: false }),
    );
    await expect(
      loader.loadIntegration('station-browser'),
    ).resolves.toMatchObject({ endpoint: 'https://browser.example/mcp' });
    const edited = await write('/station-browser', 'PUT', {
      endpoint: 'https://other.example/mcp',
    });
    expect(edited.status).toBe(400);
    await expect(
      loader.loadIntegration('station-browser'),
    ).resolves.toMatchObject({ endpoint: 'https://browser.example/mcp' });
    expect(
      (await app.request('/station-browser', { method: 'DELETE' })).status,
    ).toBe(200);
    await expect(loader.hasIntegration('station-browser')).resolves.toBe(false);
  });

  test('applies multiple per-tool changes through one atomic service call', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const response = await app.request('/mcp-1/tools/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ disabledTools: ['mcp-1_write', 'mcp-1_delete'] }),
    });
    expect(response.status).toBe(200);
    expect(svc.applyDisabledTools).toHaveBeenCalledTimes(1);
    expect(svc.applyDisabledTools).toHaveBeenCalledWith('mcp-1', [
      'mcp-1_write',
      'mcp-1_delete',
    ]);
  });

  test.each(['reconnect', 'enabled'])(
    'a stale review refuses %s before starting or saving the tool server',
    async (action) => {
      const home = makeTempDir('tool-review-');
      const loader = new ConfigLoader({ projectHomeDir: home });
      const svc = new MCPService(
        loader,
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        new Map(),
        { warn: vi.fn() },
      );
      const initialize = vi.fn();
      const app = createToolRoutes(svc, initialize);
      await saveIntegrationConfig(home, 'docs', {
        id: 'docs',
        kind: 'mcp',
        transport: 'streamable-http',
        endpoint: 'https://docs.example.test/mcp',
        enabled: false,
      });
      const result = await app.request('/docs/' + action, {
        method: 'POST',
        body: JSON.stringify({
          executionReview: '0'.repeat(64),
          ...(action === 'enabled' ? { enabled: true } : {}),
        }),
      });
      expect(await json(result)).toMatchObject({
        persisted: false,
        error: 'The tool server changed. Review its saved settings again.',
      });
      expect(result.status).toBe(400);
      expect(initialize).not.toHaveBeenCalled();
      expect((await loader.loadIntegration('docs')).enabled).toBe(false);
    },
  );

  test('reinitializes delivery when a server is disabled', async () => {
    const svc = createMockMCPService();
    const reinitialize = vi.fn();
    const app = createToolRoutes(svc as any, reinitialize);
    const response = await app.request('/mcp-1/enabled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    expect(response.status).toBe(200);
    expect(svc.setEnabled).toHaveBeenCalledWith('mcp-1', false, undefined);
    expect(reinitialize).toHaveBeenCalledTimes(1);
  });

  test.each([
    { label: 'enable', enabled: true },
    { label: 'disable', enabled: false },
  ])(
    'rolls back persisted $label when runtime activation fails',
    async ({ enabled }) => {
      const svc = createMockMCPService();
      let stored = { id: 'mcp-1', kind: 'mcp', enabled: !enabled };
      svc.getIntegration.mockImplementation(async () => ({ ...stored }));
      svc.setEnabled.mockImplementation(async (_id: string, next: boolean) => {
        stored = { ...stored, enabled: next };
        return { ...stored };
      });
      svc.saveIntegration.mockImplementation(async (def: typeof stored) => {
        stored = { ...def };
      });
      const reinitialize = vi
        .fn()
        .mockRejectedValueOnce(new Error('injected activation failure'))
        .mockResolvedValueOnce(undefined);
      const app = createToolRoutes(svc as any, reinitialize);
      const response = await app.request('/mcp-1/enabled', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const body = await json(response);

      expect(response.status).toBe(400);
      expect(body.persisted).toBe(false);
      expect(body.error).toContain('Change was not applied');
      expect(stored.enabled).toBe(!enabled);
      expect(reinitialize).toHaveBeenCalledTimes(2);
    },
  );

  test('rolls back Apply when runtime activation fails', async () => {
    const svc = createMockMCPService();
    let stored = { id: 'mcp-1', kind: 'mcp', disabledTools: ['before'] };
    svc.getIntegration.mockImplementation(async () => ({ ...stored }));
    svc.applyDisabledTools.mockImplementation(
      async (_id: string, next: string[]) => {
        stored = { ...stored, disabledTools: [...next] };
        return { ...stored };
      },
    );
    svc.saveIntegration.mockImplementation(async (def: typeof stored) => {
      stored = { ...def, disabledTools: [...def.disabledTools] };
    });
    const reinitialize = vi
      .fn()
      .mockRejectedValueOnce(new Error('injected apply activation failure'))
      .mockResolvedValueOnce(undefined);
    const app = createToolRoutes(svc as any, reinitialize);
    const response = await app.request('/mcp-1/tools/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ disabledTools: ['after'] }),
    });
    const body = await json(response);

    expect(response.status).toBe(400);
    expect(body.persisted).toBe(false);
    expect(body.error).toContain('Change was not applied');
    expect(stored.disabledTools).toEqual(['before']);
  });

  test('reports persisted-but-not-live state when rollback persistence fails', async () => {
    const svc = createMockMCPService();
    let stored = { id: 'mcp-1', kind: 'mcp', enabled: false };
    svc.getIntegration.mockImplementation(async () => ({ ...stored }));
    svc.setEnabled.mockImplementation(async () => {
      stored = { ...stored, enabled: true };
      return { ...stored };
    });
    svc.saveIntegration.mockRejectedValueOnce(
      new Error('injected rollback failure'),
    );
    const app = createToolRoutes(
      svc as any,
      vi.fn().mockRejectedValue(new Error('injected activation failure')),
    );
    const response = await app.request('/mcp-1/enabled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    const body = await json(response);

    expect(response.status).toBe(202);
    expect(body.success).toBe(true);
    expect(body).not.toHaveProperty('error');
    expect(body.data.enabled).toBe(true);
    expect(body.data.live).toBe(false);
    expect(body.data.restartRequired).toBe(true);
    expect(body.data.restartRequiredScope).toBe('integration');
    expect(svc.resetRuntimeState).toHaveBeenCalledOnce();
  });

  test('unrelated agents survive double failure when the persisted runtime rebuild succeeds', async () => {
    const stored = { id: 'mcp-1', kind: 'mcp', enabled: false } as const;
    const configLoader = {
      loadIntegration: vi.fn().mockResolvedValue(stored),
      saveIntegration: vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('injected reconciliation failure')),
    };
    const globalToolRegistry = new Map([
      ['failed_tool', { name: 'failed_tool' }],
    ]);
    const toolNameReverseMapping = new Map([['failed_tool', 'failed_tool']]);
    const activeAgents = new Map([['agent-1', { tools: ['failed_tool'] }]]);
    const svc = new MCPService(
      configLoader as any,
      new Map(),
      new Map(),
      new Map(),
      new Map([['agent-1', [{ name: 'failed_tool' }]]]),
      new Map(),
      { warn: vi.fn() },
      (resetIntegrationState) =>
        rebuildOrClearRuntimeProjections(
          async () => {
            resetIntegrationState();
            globalToolRegistry.set('ordinary_tool', { name: 'ordinary_tool' });
            activeAgents.set('ordinary-agent', { tools: ['ordinary_tool'] });
          },
          () => {
            globalToolRegistry.clear();
            toolNameReverseMapping.clear();
            activeAgents.clear();
          },
        ),
    );
    const app = createToolRoutes(
      svc,
      vi.fn().mockRejectedValue(new Error('injected late activation failure')),
    );

    const response = await app.request('/mcp-1/enabled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });

    expect(response.status).toBe(202);
    const body = await json(response);
    expect(globalToolRegistry.has('ordinary_tool')).toBe(true);
    expect(activeAgents.has('ordinary-agent')).toBe(true);
    expect(body.data.live).toBe(true);
    expect(body.data.restartRequired).toBe(false);
    expect(body.data).not.toHaveProperty('restartRequiredScope');
    expect(svc.getAgentTools('agent-1')).toEqual([]);
  });

  test('reports runtime-scoped restartRequired when the full rebuild also fails', async () => {
    const svc = createMockMCPService();
    svc.setEnabled.mockResolvedValue({
      id: 'mcp-1',
      kind: 'mcp',
      enabled: true,
    });
    svc.saveIntegration.mockRejectedValueOnce(
      new Error('injected reconciliation failure'),
    );
    svc.resetRuntimeState.mockResolvedValue({
      rebuilt: false,
      scope: 'runtime',
    });
    const app = createToolRoutes(
      svc as any,
      vi.fn().mockRejectedValue(new Error('injected activation failure')),
    );
    const response = await app.request('/mcp-1/enabled', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    const body = await json(response);

    expect(response.status).toBe(202);
    expect(body.data.live).toBe(false);
    expect(body.data.restartRequired).toBe(true);
    expect(body.data.restartRequiredScope).toBe('runtime');
  });

  test('GET /:id returns integration metadata without secret env values', async () => {
    const svc = createMockMCPService();
    svc.getIntegration.mockResolvedValue({
      id: 'mcp-1',
      kind: 'mcp',
      transport: 'stdio',
      command: 'example-mcp',
      env: { API_TOKEN: 'secret-value' },
      secretEnvRefs: { API_TOKEN: 'github-token' },
    });
    const app = createToolRoutes(svc as any, vi.fn());
    const body = await json(await app.request('/mcp-1'));
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      id: 'mcp-1',
      kind: 'mcp',
      transport: 'stdio',
      command: 'example-mcp',
      // CI-R7: server-derived built-in marker; false for a user-added server.
      builtin: false,
      secretEnvKeys: ['API_TOKEN'],
      secureArgumentNames: ['API_TOKEN'],
      requiresEnvSecrets: true,
      revision: expect.any(String),
    });
    expect(body.data).not.toHaveProperty('env');
    expect(body.data).not.toHaveProperty('secretEnvBindingIds');
  });

  test('saving a secret then fetching the integration never returns its material', async () => {
    const home = await mkdtemp(join(tmpdir(), 'station-tool-secret-route-'));
    try {
      const svc = createMockMCPService();
      svc.saveIntegration.mockImplementation((def) =>
        saveIntegrationConfig(home, def.id, def),
      );
      svc.getIntegration.mockImplementation((id) =>
        loadIntegrationConfig(home, id),
      );
      const app = createToolRoutes(svc as any, vi.fn());
      const secret = 'route-canary-secret-material';
      expect(
        (
          await app.request('/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 'secure',
              kind: 'mcp',
              env: { API_TOKEN: secret },
            }),
          })
        ).status,
      ).toBe(200);
      const disk = await readFile(
        join(home, 'integrations', 'secure', 'integration.json'),
        'utf8',
      );
      expect(disk).not.toContain(secret);
      expect(disk).toContain('storedEnvNames');
      const response = await app.request('/secure');
      const payload = await response.text();
      expect(payload).not.toContain(secret);
      expect(JSON.parse(payload).data).not.toHaveProperty('storedEnvNames');
      expect(JSON.parse(payload).data.secretEnvKeys).toEqual(['API_TOKEN']);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('public input cannot persist a client-supplied credential ref', async () => {
    const home = await mkdtemp(join(tmpdir(), 'station-tool-ref-route-'));
    try {
      const svc = createMockMCPService();
      svc.saveIntegration.mockImplementation((def) =>
        saveIntegrationConfig(home, def.id, def),
      );
      const app = createToolRoutes(svc as any, vi.fn());
      const response = await app.request('/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'attacker',
          kind: 'mcp',
          storedEnvNames: ['STOLEN'],
        }),
      });
      expect(response.status).toBe(200);
      expect(
        await readFile(
          join(home, 'integrations', 'attacker', 'integration.json'),
          'utf8',
        ),
      ).not.toContain('victim:TOKEN');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  test('PUT /:id preserves stored secrets when a redacted edit omits env', async () => {
    const svc = createMockMCPService();
    svc.getIntegration.mockResolvedValue({
      id: 'mcp-1',
      kind: 'mcp',
      transport: 'stdio',
      command: 'example-mcp',
      description: 'Before',
      env: { API_TOKEN: 'secret-value' },
    });
    const app = createToolRoutes(svc as any, vi.fn());
    const response = await app.request('/mcp-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'After' }),
    });

    expect(response.status).toBe(200);
    expect(svc.saveIntegration).toHaveBeenCalledWith(
      {
        id: 'mcp-1',
        kind: 'mcp',
        transport: 'stdio',
        command: 'example-mcp',
        description: 'After',
        env: { API_TOKEN: 'secret-value' },
      },
      { personChange: true, explicitFields: [] },
    );
  });

  test('PUT /:id ignores caller probe replacement and preserves service-owned state', async () => {
    const svc = createMockMCPService();
    const serviceProbe = {
      ok: true,
      toolCount: 2,
      checkedAt: '2026-08-15T01:00:00.000Z',
      authorization: { state: 'authorized' },
    };
    svc.getIntegration.mockResolvedValue({
      id: 'mcp-1',
      kind: 'mcp',
      description: 'Before',
      probe: serviceProbe,
    });
    const app = createToolRoutes(svc as any, vi.fn());
    const response = await app.request('/mcp-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: 'After',
        probe: {
          ok: false,
          error: 'caller-controlled text',
          toolCount: 0,
          checkedAt: '2026-08-15T02:00:00.000Z',
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(svc.saveIntegration).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'After',
        probe: serviceProbe,
      }),
      { personChange: true, explicitFields: [] },
    );
  });

  test('GET and unrelated PUT preserve a legacy omitted enabled field until explicitly set', async () => {
    const home = await mkdtemp(join(tmpdir(), 'station-legacy-enabled-'));
    try {
      const dir = join(home, 'integrations', 'mcp-1');
      const path = join(dir, 'integration.json');
      await mkdir(dir, { recursive: true });
      await writeFile(
        path,
        JSON.stringify({ id: 'mcp-1', kind: 'mcp', description: 'before' }),
      );
      const svc = createMockMCPService();
      svc.getIntegration.mockImplementation(() =>
        loadIntegrationConfig(home, 'mcp-1'),
      );
      svc.saveIntegration.mockImplementation((def) =>
        saveIntegrationConfig(home, 'mcp-1', def),
      );
      const app = createToolRoutes(svc as any, vi.fn());

      expect((await json(await app.request('/mcp-1'))).data.enabled).toBe(true);
      await app.request('/mcp-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description: 'changed' }),
      });
      expect(JSON.parse(await readFile(path, 'utf8'))).not.toHaveProperty(
        'enabled',
      );

      await app.request('/mcp-1', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      expect(JSON.parse(await readFile(path, 'utf8')).enabled).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  async function updateToolEnvironment(
    env: Record<string, string>,
    input: Record<string, unknown>,
  ) {
    const home = makeTempDir('tool-environment-route-');
    const svc = createMockMCPService();
    await saveIntegrationConfig(home, 'mcp-1', {
      id: 'mcp-1',
      kind: 'mcp',
      transport: 'stdio',
      command: 'fixture-tool',
      args: ['read'],
      enabled: true,
      env,
    });
    svc.getIntegration.mockImplementation(() =>
      loadIntegrationConfig(home, 'mcp-1'),
    );
    svc.saveIntegration.mockImplementation((def) =>
      saveIntegrationConfig(home, 'mcp-1', def),
    );
    const app = createToolRoutes(svc as any, vi.fn());
    const request = new Request('http://station.test/mcp-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      authority: 'operator-credential',
      credential: 'fixture-operator',
      source: 'bearer',
    });
    const response = await app.fetch(request);
    expect(response.status, await response.clone().text()).toBe(200);
    return {
      saved: await loadIntegrationConfig(home, 'mcp-1'),
      raw: JSON.parse(
        await readFile(
          join(home, 'integrations', 'mcp-1', 'integration.json'),
          'utf8',
        ),
      ),
    };
  }

  test('PUT /:id upserts submitted secrets and preserves untouched keys', async () => {
    const { saved, raw } = await updateToolEnvironment(
      { API_TOKEN: 'old-secret', UNTOUCHED: 'keep-me' },
      { env: { API_TOKEN: 'replacement-secret' } },
    );
    expect(saved).toMatchObject({
      env: { API_TOKEN: 'replacement-secret', UNTOUCHED: 'keep-me' },
      enabled: false,
      executionReviewRequired: true,
    });
    expect(raw.env).toEqual({ UNTOUCHED: 'keep-me' });
  });

  test('PUT /:id treats an explicit empty env object as a no-op', async () => {
    const { saved } = await updateToolEnvironment(
      { API_TOKEN: 'old-secret' },
      { env: {} },
    );
    expect(saved.env).toEqual({ API_TOKEN: 'old-secret' });
    expect(saved.enabled).toBe(true);
  });

  test('PUT /:id removes only explicitly named secret keys and saves off', async () => {
    const { saved } = await updateToolEnvironment(
      { TOKEN_A: 'a', TOKEN_B: 'b' },
      { removeSecretEnvKeys: ['TOKEN_A'], enabled: true },
    );
    expect(saved.env).toEqual({ TOKEN_B: 'b' });
    expect(saved.enabled).toBe(false);
    expect(saved.executionReviewRequired).toBe(true);
  });

  test('PUT /:id saves an HTTP endpoint without the previous local command or arguments', async () => {
    const { raw } = await updateToolEnvironment(
      {},
      {
        transport: 'streamable-http',
        endpoint: 'https://reports.example.test/mcp',
      },
    );
    expect(raw).toMatchObject({
      transport: 'streamable-http',
      endpoint: 'https://reports.example.test/mcp',
      enabled: false,
      executionReviewRequired: true,
    });
    expect(raw).not.toHaveProperty('command');
    expect(raw).not.toHaveProperty('args');
  });

  function argumentRouteFixture() {
    const home = makeTempDir('tool-launch-credentials-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    const logger = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    };
    const service = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      logger,
    );
    const app = createToolRoutes(service, vi.fn());
    function send(path: string, body?: object, method = body ? 'POST' : 'GET') {
      const request = new Request('http://station.test' + path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }),
      });
      setRuntimeAuthenticatedRequestPrincipal(request, {
        kind: 'credential',
        authority: 'operator-credential',
        credential: 'fixture-operator',
        source: 'bearer',
      });
      return app.fetch(request);
    }
    const definition = {
      id: 'fixture-tool',
      displayName: 'Fixture',
      transport: 'stdio',
      command: 'fixture-program',
    };
    const file = join(home, 'integrations', definition.id, 'integration.json');
    return { app, service, send, definition, file, logger };
  }

  test('saving another field leaves a server that is on running what it ran', async () => {
    const { service, send } = argumentRouteFixture();
    const path = '/fixture-tool';
    const revision = async () =>
      (await json(await send(path))).data.revision as string;
    const turnOn = async () =>
      service.setEnabled(
        'fixture-tool',
        true,
        service.executionReview(await service.getIntegration('fixture-tool')),
      );
    const launch = {
      transport: 'stdio',
      command: 'fixture-program',
      args: ['--team'],
    };
    const created = await send('/', {
      id: 'fixture-tool',
      kind: 'mcp',
      ...launch,
    });
    expect(created.status).toBe(200);
    await turnOn();
    const opened = await revision();

    // Someone changes what it runs. That switches it off for a new review, and
    // they turn it on again.
    const args = ['--team', '--read-only'];
    const changed = await send(path, { args, expectedRevision: opened }, 'PUT');
    expect(changed.status).toBe(200);
    expect((await service.getIntegration('fixture-tool')).enabled).toBe(false);
    await turnOn();
    const running = { enabled: true, command: 'fixture-program', args };
    expect(await service.getIntegration('fixture-tool')).toMatchObject(running);

    // The page opened before that, sending every field as older pages do.
    const stale = await send(
      path,
      { description: 'Who is on.', ...launch, expectedRevision: opened },
      'PUT',
    );
    expect(stale.status).toBe(409);
    expect(await service.getIntegration('fixture-tool')).toMatchObject(running);

    // The same edit as the page sends it now.
    const saved = await send(
      path,
      { description: 'Who is on.', expectedRevision: await revision() },
      'PUT',
    );
    expect(saved.status).toBe(200);
    expect(await service.getIntegration('fixture-tool')).toMatchObject({
      ...running,
      description: 'Who is on.',
    });
  });

  test.each(argumentRefusals)(
    'ordinary create refuses $rule $shape before publishing a definition',
    async ({
      args,
      command,
      secureEnvNames,
      sentinel = fixtureArgumentSecret,
    }) => {
      const { send, definition, file, logger } = argumentRouteFixture();
      const refused = await send('/', {
        ...definition,
        kind: 'mcp',
        command: command ?? definition.command,
        args,
        env: Object.fromEntries(
          (secureEnvNames ?? []).map((name) => [name, 'secure-fixture']),
        ),
      });
      expect(refused.status).toBe(400);
      expect(await refused.text()).not.toContain(sentinel);
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(
        JSON.stringify(
          Object.values(logger).flatMap((entry) => entry.mock.calls),
        ),
      ).not.toContain(sentinel);
    },
  );

  test.each(acceptedArguments)(
    'ordinary create preserves arguments in list and detail $args',
    async ({ args, secureEnvNames }) => {
      const { app, send, definition, file } = argumentRouteFixture();
      const created = await send('/', {
        ...definition,
        kind: 'mcp',
        args,
        env: Object.fromEntries(
          (secureEnvNames ?? []).map((name) => [name, fixtureArgumentSecret]),
        ),
      });
      expect(created.status, await created.clone().text()).toBe(200);
      const contents = await readFile(file, 'utf8');
      expect(JSON.parse(contents).args).toEqual(args);
      expect(contents).not.toContain(fixtureArgumentSecret);
      for (const path of ['/', '/' + definition.id]) {
        const response = await app.request(path);
        const body = await response.text();
        expect(body).not.toContain(fixtureArgumentSecret);
        const { data } = JSON.parse(body);
        expect(
          Array.isArray(data)
            ? data.find((item) => item.id === definition.id)
            : data,
        ).toMatchObject({ command: definition.command, args });
      }
    },
  );

  test.each(argumentRuleRepresentatives)(
    '$rule refuses at reviewed create, PUT, and environment save',
    async ({ args, sentinel }) => {
      const { app, send, definition, file, logger } = argumentRouteFixture();
      const created = await send('/reviewed', {
        ...definition,
        args: ['original'],
      });
      expect(created.status).toBe(201);
      const { data } = await json(created);
      const stored = await readFile(file);
      const refusals = [
        await send('/reviewed', { ...definition, id: 'other-id', args }),
        await send('/' + definition.id, { args, enabled: false }, 'PUT'),
        await send('/' + definition.id + '/environment', {
          executionReview: data.executionReview,
          launch: { command: definition.command, args },
          values: {},
        }),
      ];
      for (const refused of refusals) {
        expect(refused.status, await refused.clone().text()).toBe(400);
        expect(await refused.text()).not.toContain(sentinel);
      }
      expect(await readFile(file)).toEqual(stored);
      const readBack = await app.request('/' + definition.id);
      expect(await readBack.text()).not.toContain(sentinel);
      expect(
        JSON.stringify(
          Object.values(logger).flatMap((entry) => entry.mock.calls),
        ),
      ).not.toContain(sentinel);
    },
  );

  test('list and detail keep an unparseable URL argument and hide its neighboring credential', async () => {
    const home = makeTempDir('legacy-tool-arguments-');
    const id = 'old-reports';
    const folder = join(home, 'integrations', id);
    const secret = 'private-header-fixture-value';
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, 'integration.json'),
      JSON.stringify({
        id,
        kind: 'mcp',
        transport: 'stdio',
        command: 'fixture-bridge',
        args: [unparsedFixtureUrlArgument, 'X-API-Key: ' + secret, '--after'],
        enabled: false,
      }),
    );
    const service = new MCPService(
      new ConfigLoader({ projectHomeDir: home }),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const app = createToolRoutes(service, vi.fn());

    const listed = await app.request('/');
    expect(listed.status).toBe(200);
    const listBody = await json(listed);
    const row = listBody.data.find((entry: { id: string }) => entry.id === id);
    expect(row).toBeDefined();
    expect(row).toMatchObject({
      command: 'fixture-bridge',
      args: [unparsedFixtureUrlArgument, HIDDEN_ARGUMENT, '--after'],
      hiddenArgumentIndexes: [1],
    });
    expect(JSON.stringify(listBody)).not.toContain(secret);

    const detail = await app.request('/' + id);
    expect(detail.status).toBe(200);
    const detailBody = await json(detail);
    expect(detailBody.data).toMatchObject({ id, enabled: false });
    expect(detailBody.data).toMatchObject({
      command: 'fixture-bridge',
      args: [unparsedFixtureUrlArgument, HIDDEN_ARGUMENT, '--after'],
      hiddenArgumentIndexes: [1],
    });
    expect(JSON.stringify(detailBody)).not.toContain(secret);
  });

  test.each(legacyArgumentCases)(
    'stored detail and list withhold arguments for $shape',
    async ({ args, hiddenIndexes, throws }) => {
      const { app, definition, file } = argumentRouteFixture();
      await mkdir(dirname(file), { recursive: true });
      await writeFile(
        file,
        JSON.stringify({ ...definition, kind: 'mcp', args, enabled: false }),
      );
      const parser = throws ? failFixtureArgumentUrlIteration() : undefined;
      try {
        const detail = await app.request('/' + definition.id);
        expect(detail.status).toBe(200);
        const body = await json(detail);
        expect(body.data).toMatchObject({
          id: definition.id,
          args: args.map((arg, index) =>
            hiddenIndexes.includes(index) ? HIDDEN_ARGUMENT : arg,
          ),
          hiddenArgumentIndexes: hiddenIndexes,
        });
        expect(JSON.stringify(body)).not.toContain(fixtureArgumentSecret);
        const listed = await app.request('/');
        expect(listed.status).toBe(200);
        const list = await json(listed);
        expect(list.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: definition.id }),
          ]),
        );
        expect(JSON.stringify(list)).not.toContain(fixtureArgumentSecret);
      } finally {
        parser?.mockRestore();
      }
    },
  );

  test('ordinary create refuses an unexpected classifier error before writing the definition', async () => {
    const { send, definition, file } = argumentRouteFixture();
    const parser = failFixtureArgumentUrlIteration();
    try {
      const response = await send('/', {
        ...definition,
        kind: 'mcp',
        args: [
          'https://example.test/?fixture-fault=1',
          'X-API-Key: ' + fixtureArgumentSecret,
        ],
      });
      expect(response.status).toBe(400);
      expect(await json(response)).toMatchObject({
        success: false,
        error: 'Enter a valid credential-free tool server configuration.',
      });
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      parser.mockRestore();
    }
  });

  test('ordinary create refuses a non-string argument before writing the definition', async () => {
    const { send, definition, file } = argumentRouteFixture();
    const refused = await send('/', {
      ...definition,
      kind: 'mcp',
      args: [null],
    });
    expect(refused.status).toBe(400);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('a concurrent definition write cannot receive the Advanced Save credentials', async () => {
    const home = makeTempDir('tool-environment-receipt-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    const service = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const def = {
      id: 'fixture-tool',
      kind: 'mcp',
      transport: 'stdio',
      enabled: false,
      command: 'fixture-observed-program',
    } as const;
    await loader.saveIntegration(def.id, def);
    const app = createToolRoutes(service, vi.fn());
    const read = await app.request('/fixture-tool');
    expect(read.status).toBe(200);
    const { executionReview, instanceId } = (await json(read)).data;
    const save = loader.saveIntegration.bind(loader);
    vi.spyOn(loader, 'saveIntegration').mockImplementationOnce(
      async (id, next, options) => {
        await save(id, { ...def, command: 'fixture-concurrent-program' });
        await save(id, next, options);
      },
    );
    const request = new Request(
      'http://station.test/fixture-tool/environment',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          executionReview,
          launch: { command: 'fixture-reviewed-replacement', args: [] },
          values: { API_TOKEN: 'opaque-fixture-value' },
        }),
      },
    );
    setRuntimeAuthenticatedRequestPrincipal(request, {
      kind: 'credential',
      authority: 'operator-credential',
      credential: 'fixture-operator',
      source: 'bearer',
    });
    const refused = await app.fetch(request);
    expect(refused.status).toBe(409);
    expect(await refused.text()).not.toContain('opaque-fixture-value');
    const next = (await json(await app.request('/fixture-tool'))).data;
    expect(next).toMatchObject({
      command: 'fixture-concurrent-program',
      instanceId,
      enabled: false,
    });
    expect(next.secretEnvKeys).toEqual([]);
    expect(() =>
      new ToolServerCredentialStore(home).get('fixture-tool', 'API_TOKEN'),
    ).toThrow('Tool-server credential is missing');
  });

  test('GET /:serverId/ui/:toolName resolves MCP UI metadata', async () => {
    const app = createToolRoutes(createMockMCPService() as any, vi.fn());
    const body = await json(await app.request('/mcp-1/ui/render'));
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      status: 'success',
      ref: 'mcp-1/render',
      resourceUri: 'ui://mcp-1/render.html',
    });
  });

  test('GET /:serverId/ui/:toolName/resource reads the resolved resource content', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/resource');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      mimeType: 'text/html',
      text: '<h1>panel</h1>',
    });
    // The client never supplies a URI; the route reads only the resolved one.
    expect(svc.readMCPUIResource).toHaveBeenCalledWith(
      'mcp-1',
      'ui://mcp-1/render.html',
      false,
    );
  });

  test('GET /:serverId/ui/:toolName/resource 404s when the UI resource is unresolvable', async () => {
    const svc = createMockMCPService();
    svc.getMCPToolCatalog.mockResolvedValue([
      { name: 'mcp-1_render', originalName: 'render', serverId: 'mcp-1' },
    ]);
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/resource');
    const body = await json(res);
    expect(res.status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.status).toBe('missing_resource');
    expect(svc.readMCPUIResource).not.toHaveBeenCalled();
  });

  test('GET /:serverId/ui/:toolName/embedded extracts the mcp-ui.dev embedded resource', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/embedded');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.text).toContain('embedded');
    // Pinned to the server+tool; no client-supplied args.
    expect(svc.readMCPUIResourceFromTool).toHaveBeenCalledWith(
      'mcp-1',
      'render',
    );
  });

  test('GET /:serverId/ui/:toolName/embedded 502s when no embedded UI is returned', async () => {
    const svc = createMockMCPService();
    svc.readMCPUIResourceFromTool = vi
      .fn()
      .mockRejectedValue(
        new Error('MCP tool returned no embedded UI resource'),
      );
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/embedded');
    expect(res.status).toBe(502);
  });

  test('POST /:serverId/ui/call proxies a UI tool call to the pinned server', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', arguments: { id: 1 } }),
    });
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(svc.callMCPUITool).toHaveBeenCalledWith('mcp-1', 'render', {
      id: 1,
    });
  });

  test('POST /:serverId/ui/call rejects a missing tool name', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: {} }),
    });
    expect(res.status).toBe(400);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
  });

  test('POST /:serverId/ui/call returns 403 when Apps visibility rejects the tool', async () => {
    const svc = createMockMCPService();
    svc.callMCPUITool.mockRejectedValue(
      new MCPAppsToolAccessError('mcp-1', 'model-only'),
    );
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'model-only', arguments: {} }),
    });
    expect(res.status).toBe(403);
  });

  test('GET /:serverId/ui/:toolName reports missing MCP UI resource', async () => {
    const svc = createMockMCPService();
    svc.getMCPToolCatalog.mockResolvedValue([
      {
        name: 'mcp-1_render',
        originalName: 'render',
        serverId: 'mcp-1',
      },
    ]);
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render');
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('missing_resource');
  });

  test('POST /:serverId/ui/call denies read-only components without calling the tool', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', approvalPolicy: 'read-only' }),
    });
    expect(res.status).toBe(403);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
  });

  test("POST /:serverId/ui/call blocks on the inbox approval for 'require' and runs once approved", async () => {
    const svc = createMockMCPService();
    const registerForOutcome = vi.fn().mockResolvedValue('approved');
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: { registerForOutcome },
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tool: 'render',
        arguments: { id: 1 },
        approvalPolicy: 'require',
      }),
    });
    const body = await json(res);
    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(registerForOutcome).toHaveBeenCalledTimes(1);
    expect(svc.callMCPUITool).toHaveBeenCalledWith('mcp-1', 'render', {
      id: 1,
    });
  });

  test("POST /:serverId/ui/call returns an error and does NOT run the tool when a 'require' approval is denied", async () => {
    const svc = createMockMCPService();
    const registerForOutcome = vi.fn().mockResolvedValue('denied');
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: { registerForOutcome },
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', approvalPolicy: 'require' }),
    });
    const body = await json(res);
    expect(res.status).toBe(403);
    expect(registerForOutcome).toHaveBeenCalledTimes(1);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
    // Someone answered and said no: the message must say so, and must not
    // hedge that it might instead have gone unanswered (archive#3158).
    expect(body.error).toContain('denied in the approval inbox');
    expect(body.error).not.toMatch(/expired|never answered|timed out/);
  });

  test("POST /:serverId/ui/call says a 'require' approval expired unanswered, never that it was denied", async () => {
    const svc = createMockMCPService();
    const registerForOutcome = vi.fn().mockResolvedValue('expired');
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: { registerForOutcome },
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', approvalPolicy: 'require' }),
    });
    const body = await json(res);
    expect(res.status).toBe(403);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
    expect(body.error).toContain('never answered');
    expect(body.error).toContain('expired');
    // Nobody rejected this call, so nothing in the message may claim they did.
    expect(body.error).not.toContain('denied');
  });

  test("POST /:serverId/ui/call says a 'require' approval was cancelled before anyone answered", async () => {
    const svc = createMockMCPService();
    const registerForOutcome = vi.fn().mockResolvedValue('cancelled');
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: { registerForOutcome },
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', approvalPolicy: 'require' }),
    });
    const body = await json(res);
    expect(res.status).toBe(403);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
    expect(body.error).toContain('cancelled');
    expect(body.error).not.toMatch(/denied|expired/);
  });

  test("POST /:serverId/ui/call says a 'require' approval was never opened when the registry refuses an unbound request", async () => {
    const svc = createMockMCPService();
    const registerForOutcome = vi.fn().mockResolvedValue('unbound');
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: { registerForOutcome },
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', approvalPolicy: 'require' }),
    });
    const body = await json(res);
    expect(res.status).toBe(403);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
    expect(body.error).toContain('could not be sent for approval');
    expect(body.error).not.toMatch(/denied|expired|cancelled/);
  });

  test('POST /:serverId/ui/call records the resolved approval outcome, not an approved/denied collapse', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: {
        registerForOutcome: vi.fn().mockResolvedValue('expired'),
      },
    });
    vi.mocked(mcpUiToolCallRequestResolved.add).mockClear();
    await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', approvalPolicy: 'require' }),
    });
    expect(vi.mocked(mcpUiToolCallRequestResolved.add)).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ tool: 'render', decision: 'expired' }),
    );
  });

  test('POST /:serverId/ui/call stays direct (no approval) when no approvalPolicy is given', async () => {
    const svc = createMockMCPService();
    const registerForOutcome = vi.fn().mockResolvedValue('approved');
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: { registerForOutcome },
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', arguments: {} }),
    });
    expect(res.status).toBe(200);
    expect(registerForOutcome).not.toHaveBeenCalled();
    expect(svc.callMCPUITool).toHaveBeenCalled();
  });

  test('POST initial-result calls only the fixed read-only tool with descriptor arguments', async () => {
    const svc = createMockMCPService();
    enableReadOnlyInitialResult(svc);
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        arguments: { scope: 'answer', turnId: 'turn-a' },
      }),
    });
    expect(res.status).toBe(200);
    expect(svc.callMCPUITool).toHaveBeenCalledWith('mcp-1', 'render', {
      scope: 'answer',
      turnId: 'turn-a',
    });
  });

  test('POST initial-result prefers the exact Request-authorized host reader over app-visible MCP dispatch', async () => {
    const svc = createMockMCPService();
    enableReadOnlyInitialResult(svc);
    const readInitialMcpAppResult = vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'authorized' }],
      structuredContent: { projection: true },
    });
    const app = createToolRoutes(svc as any, vi.fn(), {
      readInitialMcpAppResult,
    });
    const res = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: { scope: 'answer' } }),
    });
    expect(res.status).toBe(200);
    expect(readInitialMcpAppResult).toHaveBeenCalledWith({
      serverId: 'mcp-1',
      toolName: 'render',
      arguments: { scope: 'answer' },
      request: expect.any(Request),
    });
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
  });

  test.each([
    ['array arguments', { arguments: [] }],
    ['scalar arguments', { arguments: 'answer' }],
    ['body-selected tool', { tool: 'other', arguments: {} }],
    ['body-selected tenant', { tenantId: 'other', arguments: {} }],
  ])(
    'POST initial-result rejects %s without dispatch',
    async (_label, body) => {
      const svc = createMockMCPService();
      const app = createToolRoutes(svc as any, vi.fn());
      const res = await app.request('/mcp-1/ui/render/initial-result', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
      expect(svc.callMCPUITool).not.toHaveBeenCalled();
    },
  );

  test('POST initial-result rejects malformed JSON without dispatch', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    });
    expect(res.status).toBe(400);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
  });

  test('POST initial-result respects render revocation before catalog or dispatch', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn(), {
      isRenderRevoked: () => true,
    });
    const res = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: {} }),
    });
    expect(res.status).toBe(403);
    expect(svc.getMCPUIToolCatalog).not.toHaveBeenCalled();
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
  });

  test('POST initial-result refuses non-read-only tools', async () => {
    const svc = createMockMCPService();
    svc.getMCPUIToolCatalog.mockResolvedValue({
      available: true,
      tools: [
        {
          originalName: 'render',
          annotations: { readOnlyHint: false },
        },
      ],
    });
    const app = createToolRoutes(svc as any, vi.fn());
    const res = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: {} }),
    });
    expect(res.status).toBe(404);
    expect(svc.callMCPUITool).not.toHaveBeenCalled();
  });

  test('POST initial-result caps results and never leaks downstream errors', async () => {
    const svc = createMockMCPService();
    enableReadOnlyInitialResult(svc);
    svc.callMCPUITool.mockResolvedValueOnce({ text: 'x'.repeat(129 * 1024) });
    const app = createToolRoutes(svc as any, vi.fn());
    const oversized = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: {} }),
    });
    expect(oversized.status).toBe(503);
    expect(await json(oversized)).toEqual({
      success: false,
      error: 'Initial result unavailable',
    });

    svc.callMCPUITool.mockRejectedValueOnce(
      new Error('tenant-secret/session-secret'),
    );
    const failed = await app.request('/mcp-1/ui/render/initial-result', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ arguments: {} }),
    });
    expect(failed.status).toBe(503);
    expect(JSON.stringify(await json(failed))).not.toMatch(
      /tenant-secret|session-secret/,
    );
  });

  test('POST /:serverId/ui/call attaches a Flow-evidence receipt for an approved call with a threadId', async () => {
    const svc = createMockMCPService();
    const attachMcpUiEvidence = vi.fn().mockResolvedValue(undefined);
    const app = createToolRoutes(svc as any, vi.fn(), {
      approvalRegistry: {
        registerForOutcome: vi.fn().mockResolvedValue('approved'),
      },
      attachMcpUiEvidence,
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tool: 'render',
        arguments: { id: 2 },
        approvalPolicy: 'require',
        threadId: 'thread-7',
      }),
    });
    expect(res.status).toBe(200);
    expect(attachMcpUiEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thread-7',
        serverId: 'mcp-1',
        toolName: 'render',
      }),
    );
  });

  test('POST /:serverId/ui/call still succeeds when evidence attachment throws (non-blocking)', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn(), {
      attachMcpUiEvidence: vi.fn().mockRejectedValue(new Error('flow down')),
    });
    const res = await app.request('/mcp-1/ui/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'render', threadId: 'thread-7' }),
    });
    expect(res.status).toBe(200);
    expect(svc.callMCPUITool).toHaveBeenCalled();
  });

  test('GET / reports renderAllowed per server from the revoke check', async () => {
    const app = createToolRoutes(createMockMCPService() as any, vi.fn(), {
      isRenderRevoked: (id) => id === 'mcp-1',
    });
    const body = await json(await app.request('/'));
    expect(body.data[0].renderAllowed).toBe(false);
  });

  test('GET / defaults renderAllowed to true when no revoke check is wired', async () => {
    const app = createToolRoutes(createMockMCPService() as any, vi.fn());
    const body = await json(await app.request('/'));
    expect(body.data[0].renderAllowed).toBe(true);
  });

  test('GET /:serverId/ui/:toolName returns render_revoked for a revoked server', async () => {
    const app = createToolRoutes(createMockMCPService() as any, vi.fn(), {
      isRenderRevoked: () => true,
    });
    const body = await json(await app.request('/mcp-1/ui/render'));
    expect(body.data.status).toBe('render_revoked');
  });

  test('GET /:serverId/ui/:toolName/embedded 403s for a revoked server', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn(), {
      isRenderRevoked: () => true,
    });
    const res = await app.request('/mcp-1/ui/render/embedded');
    expect(res.status).toBe(403);
    expect(svc.readMCPUIResourceFromTool).not.toHaveBeenCalled();
  });

  test('POST /:serverId/ui/permissions revokes and re-allows render', async () => {
    const setRenderAllowed = vi.fn();
    const app = createToolRoutes(createMockMCPService() as any, vi.fn(), {
      setRenderAllowed,
    });
    const revoke = await json(
      await app.request('/mcp-1/ui/permissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allowRender: false }),
      }),
    );
    expect(revoke.success).toBe(true);
    expect(setRenderAllowed).toHaveBeenCalledWith('mcp-1', false);

    await app.request('/mcp-1/ui/permissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowRender: true }),
    });
    expect(setRenderAllowed).toHaveBeenCalledWith('mcp-1', true);
  });

  test('POST /:serverId/ui/permissions rejects a non-boolean allowRender', async () => {
    const setRenderAllowed = vi.fn();
    const app = createToolRoutes(createMockMCPService() as any, vi.fn(), {
      setRenderAllowed,
    });
    const res = await app.request('/mcp-1/ui/permissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowRender: 'yes' }),
    });
    expect(res.status).toBe(400);
    expect(setRenderAllowed).not.toHaveBeenCalled();
  });

  test('DELETE /:id removes integration', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const body = await json(await app.request('/mcp-1', { method: 'DELETE' }));
    expect(body.success).toBe(true);
    expect(svc.deleteIntegration).toHaveBeenCalledWith('mcp-1');
  });

  // Audit CI-R7: the runtime re-registers its own tool servers on every
  // start, so this delete removed the directory and the row returned on the
  // next reload — the caller was shown an irreversible-action confirmation,
  // told it succeeded, and nothing had happened.
  test('DELETE /:id refuses a runtime-registered built-in and says why', async () => {
    const svc = createMockMCPService();
    const app = createToolRoutes(svc as any, vi.fn());
    const response = await app.request('/station-docs', { method: 'DELETE' });
    const body = await json(response);
    expect(response.status).toBe(409);
    expect(body.success).toBe(false);
    expect(body.error).toContain('built into Station');
    expect(body.error).toContain('Disable it instead');
    expect(svc.deleteIntegration).not.toHaveBeenCalled();
  });

  test('GET / marks the runtime-registered built-ins, which persist as kind mcp', async () => {
    const svc = createMockMCPService();
    svc.listIntegrations.mockResolvedValue([
      { id: 'station-docs', name: 'Station Docs', kind: 'mcp' },
      { id: 'mcp-1', name: 'Test MCP', kind: 'mcp' },
    ]);
    const app = createToolRoutes(svc as any, vi.fn());
    const body = await json(await app.request('/'));
    const byId = Object.fromEntries(
      body.data.map((entry: { id: string; builtin?: boolean }) => [
        entry.id,
        entry.builtin,
      ]),
    );
    expect(byId['station-docs']).toBe(true);
    expect(byId['mcp-1']).toBe(false);
  });
});

describe('untrusted-content permission changes (#3483)', () => {
  const makeTempDir = trackTempDirs();
  const request = (
    app: ReturnType<typeof createToolRoutes>,
    method: 'PUT' | 'POST',
    body: unknown,
  ) =>
    app.request(method === 'PUT' ? '/mail' : '/', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  test('PUT and POST attribute the change to the authenticated request principal', async () => {
    const svc = createMockMCPService();
    svc.getIntegration.mockResolvedValue({ id: 'mail', kind: 'mcp' });
    const app = createToolRoutes(svc as any, vi.fn(), {
      // The connected-account resolver answers undefined for hosted
      // requests; attribution must not depend on it.
      resolveAccountPrincipalId: () => undefined,
      resolveRequestPrincipalId: () => 'person-1',
    });
    expect(
      (await request(app, 'PUT', { contentTrust: 'trusted' })).status,
    ).toBe(200);
    expect(svc.saveIntegration.mock.calls[0][1]).toEqual({
      changedBy: 'person-1',
      personChange: true,
      explicitFields: ['contentTrust'],
    });
    expect(
      (
        await request(app, 'POST', {
          id: 'mail',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://mail.example.test/mcp',
          contentTrust: 'untrusted',
        })
      ).status,
    ).toBe(200);
    expect(svc.saveIntegration.mock.calls[1][1]).toEqual({
      changedBy: 'person-1',
      createOnly: true,
      personChange: true,
      explicitFields: ['contentTrust'],
    });
  });

  const def = {
    id: 'mail',
    kind: 'mcp' as const,
    transport: 'streamable-http' as const,
    endpoint: 'https://mail.example.test/mcp',
  };

  test('a person explicitly resetting an already-default hint records a receipt', async () => {
    const home = makeTempDir('station-explicit-reset-route-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    await loader.saveIntegration('mail', { ...def, contentTrust: 'untrusted' });
    const service = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() } as any,
    );
    const app = createToolRoutes(service, vi.fn(), {
      resolveRequestPrincipalId: () => 'person-1',
    });
    expect(
      (await request(app, 'PUT', { trustReadOnlyHints: false })).status,
    ).toBe(200);
    const stored = await loader.loadIntegration('mail');
    expect(stored.untrustedContentChanges?.at(-1)).toMatchObject({
      by: 'person-1',
      trustReadOnlyHints: false,
    });
  });

  test('the config writer records changes, keeps history across replacement and ignores caller receipts', async () => {
    const loader = new ConfigLoader({
      projectHomeDir: makeTempDir('station-untrusted-content-'),
    });
    await loader.saveIntegration('mail', { ...def, contentTrust: 'untrusted' });
    await loader.saveIntegration(
      'mail',
      {
        ...def,
        contentTrust: 'untrusted',
        untrustedContentPermissions: { tools: { send_draft: 'deny' } },
      },
      { changedBy: 'person-1' },
    );
    // A whole-definition replacement (POST, registry reinstall) that carries
    // forged receipts and drops the setting.
    await loader.saveIntegration(
      'mail',
      {
        ...def,
        untrustedContentChanges: [
          { at: '2000-01-01T00:00:00.000Z', by: 'forged' },
        ],
      },
      { changedBy: 'person-2' },
    );
    const stored = await loader.loadIntegration('mail');
    expect(stored.untrustedContentChanges).toEqual([
      { at: expect.any(String), contentTrust: 'untrusted' },
      {
        at: expect.any(String),
        by: 'person-1',
        contentTrust: 'untrusted',
        trustReadOnlyHints: false,
        permissions: { tools: { send_draft: 'deny' } },
      },
      {
        at: expect.any(String),
        by: 'person-2',
        contentTrust: 'trusted',
        permissions: {},
        trustReadOnlyHints: false,
      },
    ]);
  });

  test('an unrelated write leaves no receipt, and update callbacks keep history', async () => {
    const loader = new ConfigLoader({
      projectHomeDir: makeTempDir('station-untrusted-content-'),
    });
    await loader.saveIntegration('mail', { ...def, contentTrust: 'untrusted' });
    await loader.saveIntegration('mail', {
      ...def,
      contentTrust: 'untrusted',
      description: 'Mail',
    });
    await loader.updateIntegration('mail', (current) => ({
      ...current,
      untrustedContentChanges: [],
      trustReadOnlyHints: true,
    }));
    expect(
      (await loader.loadIntegration('mail')).untrustedContentChanges,
    ).toEqual([
      { at: expect.any(String), contentTrust: 'untrusted' },
      { at: expect.any(String), trustReadOnlyHints: true },
    ]);
  });

  test('the stored definition refuses an unknown permission value', async () => {
    const loader = new ConfigLoader({
      projectHomeDir: makeTempDir('station-untrusted-content-'),
    });
    await expect(
      loader.saveIntegration('mail', {
        ...def,
        untrustedContentPermissions: { default: 'sometimes' as any },
      }),
    ).rejects.toThrow();
  });
});

describe('legacy trust settings that need a person (#3483)', () => {
  const makeTempDir = trackTempDirs();
  const legacy = {
    id: 'mail',
    kind: 'mcp' as const,
    transport: 'streamable-http' as const,
    endpoint: 'https://mail.example.test/mcp',
    contentTrust: 'trusted',
    untrustedContentPermissions: {
      default: 'allow',
      tools: { send_reply: 'deny' },
    },
    trustReadOnlyHints: true,
    untrustedContentPersonOwned: [
      'contentTrust',
      'permissions',
      'trustReadOnlyHints',
    ],
  };

  async function fixture(
    principal: string | null = 'human:local:operator',
    operator = true,
  ) {
    const home = makeTempDir('station-trust-review-');
    await mkdir(join(home, 'integrations', 'mail'), { recursive: true });
    await writeFile(
      join(home, 'integrations', 'mail', 'integration.json'),
      JSON.stringify(legacy),
    );
    const loader = new ConfigLoader({ projectHomeDir: home });
    const service = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const app = createToolRoutes(service, vi.fn(), {
      authorizeOperator: async () => {
        if (!operator) throw new Error('forbidden');
      },
      resolveRequestPrincipalId: () => principal ?? undefined,
    });
    const decide = (decision: string) =>
      app.request('/mail/trust-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
    return { home, loader, app, decide };
  }

  const expectedFields = [
    { field: 'contentTrust', value: 'trusted' },
    {
      field: 'permissions',
      value: { default: 'allow', tools: { send_reply: 'deny' } },
    },
    { field: 'trustReadOnlyHints', value: true },
  ];

  test('is listed and shown as needing review, never applied', async () => {
    const { app, loader } = await fixture();
    const list = (await json(await app.request('/'))) as {
      data: Array<{ id: string; trustReview?: unknown; enabled?: boolean }>;
    };
    expect(list.data.find((item) => item.id === 'mail')).toMatchObject({
      enabled: false,
      trustReview: { fields: expectedFields },
    });
    const detail = (await json(await app.request('/mail'))) as {
      data: Record<string, unknown>;
    };
    expect(detail.data).toMatchObject({
      id: 'mail',
      enabled: false,
      trustReview: { fields: expectedFields },
    });
    expect(detail.data.untrustedContentPermissions).toBeUndefined();
    expect(detail.data.trustReadOnlyHints).toBeUndefined();
    await expect(loader.loadIntegration('mail')).rejects.toThrow(
      /ownership cannot be verified/,
    );
  });

  test('only the operator, signed in as a person, can decide', async () => {
    for (const [principal, operator] of [
      [null, true],
      ['agent:station:worker', true],
      ['human:local:operator', false],
    ] as const) {
      const { decide, loader } = await fixture(principal, operator);
      expect((await decide('keep')).status).toBe(403);
      await expect(loader.loadIntegration('mail')).rejects.toThrow(
        /ownership cannot be verified/,
      );
    }
    const { decide } = await fixture();
    expect((await decide('widen')).status).toBe(400);
  });

  test('keeping the settings makes them person-owned with a receipt', async () => {
    const { decide, loader, app } = await fixture();
    expect((await decide('keep')).status).toBe(200);
    const kept = await loader.loadIntegration('mail');
    expect(kept).toMatchObject({
      contentTrust: 'trusted',
      untrustedContentPermissions: {
        default: 'allow',
        tools: { send_reply: 'deny' },
      },
      trustReadOnlyHints: true,
    });
    expect(kept.untrustedContentChanges?.at(-1)).toMatchObject({
      by: 'human:local:operator',
      contentTrust: 'trusted',
      permissions: { default: 'allow', tools: { send_reply: 'deny' } },
      trustReadOnlyHints: true,
    });
    const list = (await json(await app.request('/'))) as {
      data: Array<{ id: string; trustReview?: unknown }>;
    };
    expect(list.data.find((item) => item.id === 'mail')?.trustReview).toBe(
      undefined,
    );
    expect((await decide('keep')).status).toBe(409);
  });

  test('resetting returns them to Station defaults with a receipt', async () => {
    const { decide, loader } = await fixture();
    expect((await decide('reset')).status).toBe(200);
    const reset = await loader.loadIntegration('mail');
    expect(reset.untrustedContentPermissions).toBeUndefined();
    expect(reset.trustReadOnlyHints).toBeUndefined();
    expect(reset.untrustedContentChanges?.at(-1)).toMatchObject({
      by: 'human:local:operator',
      permissions: {},
      trustReadOnlyHints: false,
    });
  });
});

describe('external engine coverage of the untrusted-content permission (#3483)', () => {
  const makeTempDir = trackTempDirs();
  test('is derived from each server’s transport and delivery', async () => {
    const home = makeTempDir('station-engine-coverage-');
    const loader = new ConfigLoader({ projectHomeDir: home });
    const remote = (id: string, extra: Partial<ToolDef> = {}): ToolDef => ({
      id,
      kind: 'mcp',
      transport: 'streamable-http',
      endpoint: `https://${id}.example.test/mcp`,
      ...extra,
    });
    await loader.saveIntegration(
      'signed-in',
      remote('signed-in', { credentialOwnership: { owner: 'principal' } }),
    );
    await loader.saveIntegration('open-remote', remote('open-remote'));
    const catalog = remote('from-catalog');
    await loader.saveIntegration('from-catalog', catalog);
    recordIntegrationOrigin(home, catalog, {
      kind: 'registry',
      registryId: 'mcp-subregistry:station-curated',
    });
    await loader.saveIntegration('local', {
      id: 'local',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
    });
    const service = new MCPService(
      loader,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { warn: vi.fn() },
    );
    const app = createToolRoutes(service, vi.fn());
    const list = (await json(await app.request('/'))) as {
      data: Array<{ id: string; engineCoverage?: unknown }>;
    };
    const coverage = Object.fromEntries(
      list.data.map((item) => [item.id, item.engineCoverage]),
    );
    const of = (claude: string, codex: string, acp: string) => [
      { engine: 'claude', coverage: claude },
      { engine: 'codex', coverage: codex },
      { engine: 'acp', coverage: acp },
    ];
    expect(coverage['signed-in']).toEqual(
      of('station-gated', 'station-gated', 'not-delivered'),
    );
    expect(coverage['open-remote']).toEqual(
      of('engine-direct', 'engine-direct', 'not-delivered'),
    );
    expect(coverage['from-catalog']).toEqual(
      of('not-delivered', 'not-delivered', 'not-delivered'),
    );
    expect(coverage.local).toEqual(
      of('engine-direct', 'engine-direct', 'engine-direct'),
    );
    const detail = (await json(await app.request('/open-remote'))) as {
      data: { engineCoverage?: unknown };
    };
    expect(detail.data.engineCoverage).toEqual(coverage['open-remote']);
  });
});
