import assert from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SdkError, SdkErrorCode } from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const connectMCP = vi.fn();
const mcpLifecycle = { add: vi.fn() };
const mcpNegotiations = { add: vi.fn() };
const mcpNegotiationDuration = { record: vi.fn() };

vi.mock('@kontourai/station-shared/mcp', async (original) => {
  const actual =
    await original<typeof import('@kontourai/station-shared/mcp')>();
  const { fixtureMCPCustody } = await import(
    '../../../test-support/mcp-custody-fixture.js'
  );
  return {
    ...actual,
    connectMCP,
    MCPLocalConnectionCustody: fixtureMCPCustody(
      actual.MCPLocalConnectionCustody,
      connectMCP,
    ),
  };
});
vi.mock('../../../telemetry/metrics.js', () => ({
  mcpLifecycle,
  mcpNegotiations,
  mcpNegotiationDuration,
  // The MCP-UI resolver reads the same status map this loader writes; one test
  // below carries a failed load through to a resolution.
  mcpUiResolveTotal: { add: vi.fn() },
  mcpUiRenderPermissionChecks: { add: vi.fn() },
}));
vi.mock('../../../services/evidence/platform-mutation-gate.js', () => ({
  wrapPlatformMutationGatedTools: (tools: unknown[]) => tools,
}));

const { loadAgentTools: loadAgentToolsImplementation } = await import(
  '../mcp-manager.js'
);
const { MCPLocalConnectionCustody } = await import(
  '@kontourai/station-shared/mcp'
);
const { createMCPToolProvenanceGeneration } = await import(
  '../../../services/orchestration/mcp-tool-provenance.js'
);
const { builtinStationControlServerPath } = await import(
  '../../bootstrap/station-control-runtime-env.js'
);
const { isTrustedNativeStationControlTool } = await import(
  '../../tools/tool-provenance.js'
);
const { createBuiltinVendedToolDef } = await import(
  '../../tools/vended-tool-compat.js'
);
const { resolveMCPToolUIRef } = await import('../mcp-ui-resolver.js');
const { isIntrinsicStationEngineGrant } = await import(
  '../../tools/tool-approval.js'
);
type MCPToolNameMappingEntry =
  import('../../tools/mcp-tool-names.js').MCPToolNameMappingEntry;
// Pinned literals, not imports: a change to the classifier's surfaced reason or
// class bound must break these end-to-end expectations, not follow them.
const LOADER_WITHHELD_STATUS_REASON =
  'Tool load failed before any connection; detail withheld';
const LOADER_FAILURE_CLASS_LIMIT = 60;

/** All six methods of the Station logger contract (src-server/utils/logger.ts). */
const LOGGER_METHODS = [
  'trace',
  'debug',
  'info',
  'warn',
  'error',
  'fatal',
] as const;

type LoggerSpy = Record<
  (typeof LOGGER_METHODS)[number],
  ReturnType<typeof vi.fn<(...args: unknown[]) => void>>
>;

function loggerSpy(): LoggerSpy {
  return Object.fromEntries(
    LOGGER_METHODS.map((method) => [method, vi.fn()]),
  ) as LoggerSpy;
}

/**
 * `JSON.stringify(new Error('CANARY'))` is `{}` for a plain Error — no
 * enumerable own properties — so a bare stringify of the logger's calls cannot
 * see text that rode in on an Error object. Expand every Error to its name,
 * message and stack AND its own enumerable properties, because that is where
 * the interesting text actually lives. `cause` and an AggregateError's `errors`
 * are returned as-is so the replacer recurses into them, guarded against a
 * cycle.
 */
function loggedText(logger: LoggerSpy, ...extra: unknown[]): string {
  const seen = new WeakSet<Error>();
  return JSON.stringify(
    [...LOGGER_METHODS.map((method) => logger[method].mock.calls), ...extra],
    (_key, value) => {
      if (!(value instanceof Error)) return value;
      if (seen.has(value)) return '[circular Error]';
      seen.add(value);
      return {
        name: value.name,
        message: value.message,
        stack: value.stack,
        cause: (value as Error & { cause?: unknown }).cause,
        errors: (value as Error & { errors?: unknown }).errors,
        // Where the interesting text actually lives: a node:assert
        // AssertionError carries the compared values on `actual`/`expected`,
        // and Node's argument validation carries `code`.
        ...Object.fromEntries(Object.entries(value)),
      };
    },
  );
}

/**
 * `integrationMetadata` is a loader collaborator, not a tool server. Breaking
 * it for one id reproduces #1482's shape inside the built-in vended-tool
 * branch: a genuine runtime `TypeError`, raised after that branch has already
 * pushed its tool and marked the integration connected, on a path that never
 * opens a connection.
 */
function metadataBrokenFor(brokenId: string) {
  const metadata = new Map<
    string,
    { type: string; transport?: string; toolCount?: number }
  >();
  const set = metadata.set.bind(metadata);
  metadata.set = (key, value) => {
    if (key === brokenId) {
      return (undefined as unknown as typeof metadata).set(key, value);
    }
    return set(key, value);
  };
  return metadata;
}

/** The payload of the loader's preconnect failure log record, if it was made. */
function loaderLogPayload(logger: LoggerSpy): unknown {
  return logger.error.mock.calls.find(
    ([message]) =>
      message === 'Failed to load agent tool before any connection',
  )?.[1];
}

function unreachableIntegrationMessage(toolId: string): string {
  return `Could not connect to integration '${toolId}'. The server command or endpoint could not be reached. Check its setup and credentials.`;
}

/** Tests name their provenance issuer explicitly rather than using production fallback. */
type LoadAgentToolsFixtureArgs = [
  Parameters<typeof loadAgentToolsImplementation>[0],
  Parameters<typeof loadAgentToolsImplementation>[1],
  Parameters<typeof loadAgentToolsImplementation>[2],
  Parameters<typeof loadAgentToolsImplementation>[3],
  Parameters<typeof loadAgentToolsImplementation>[4],
  Parameters<typeof loadAgentToolsImplementation>[5],
  Parameters<typeof loadAgentToolsImplementation>[6],
  Parameters<typeof loadAgentToolsImplementation>[7],
  Parameters<typeof loadAgentToolsImplementation>[8],
  Parameters<typeof loadAgentToolsImplementation>[9]?,
  Parameters<typeof loadAgentToolsImplementation>[11]?,
  Parameters<typeof loadAgentToolsImplementation>[13]?,
];

function loadAgentTools(...args: LoadAgentToolsFixtureArgs) {
  return loadAgentToolsImplementation(
    args[0],
    args[1],
    args[2],
    args[3],
    args[4],
    args[5],
    args[6],
    args[7],
    args[8],
    args[9],
    createMCPToolProvenanceGeneration(),
    args[10],
    new MCPLocalConnectionCustody(),
    args[11],
  );
}

describe('Station-owned MCP manager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test('the session tool-loading path excludes a disabled server before connecting', async () => {
    const tools = await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['parked'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'parked',
          kind: 'mcp',
          enabled: false,
          command: 'parked-mcp',
        }),
      } as any,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    );
    expect(tools).toEqual([]);
    expect(connectMCP).not.toHaveBeenCalled();
  });

  test('resolves a binding exactly once when establishing a child, lets it override legacy env, and does not reread for a cached child', async () => {
    const connection = {
      client: { callTool: vi.fn() },
      serverId: 'github',
      tools: [],
      negotiation: {
        era: 'modern',
        extensionIds: [],
        fellBackToLegacy: false,
      },
      disconnect: vi.fn(),
    };
    connectMCP.mockResolvedValue(connection);
    const resolver = {
      resolveForIntegration: vi.fn().mockResolvedValue({
        environment: { TOKEN: 'sentinel' },
        settlement: { settle: vi.fn() },
      }),
    };
    const def = {
      id: 'github',
      kind: 'mcp',
      transport: 'stdio',
      command: 'github-mcp',
      env: { TOKEN: 'legacy-value', SAFE: 'preserved' },
      secretEnvRefs: { TOKEN: 'github-token' },
    };
    const configs = new Map();
    const loader = { loadIntegration: vi.fn().mockResolvedValue(def) };
    const args = [
      'agent-one',
      { tools: { mcpServers: ['github'], available: ['*'] } } as any,
      loader as any,
      configs,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
      undefined,
      resolver,
    ] as const;

    await loadAgentTools(...args);
    await loadAgentTools(...args);

    expect(resolver.resolveForIntegration).toHaveBeenCalledOnce();
    expect(connectMCP).toHaveBeenCalledOnce();
    expect(connectMCP).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({ TOKEN: 'sentinel', SAFE: 'preserved' }),
      }),
      expect.anything(),
    );
    expect(def.env).toEqual({ TOKEN: 'legacy-value', SAFE: 'preserved' });
  });

  test('settles a failed reconnect once and does not retain a failed child', async () => {
    const settlement = { settle: vi.fn() };
    connectMCP.mockRejectedValueOnce(new Error('reconnect failed'));
    const configs = new Map();
    const statuses = new Map([['github', { connected: false }]]);
    const resolver = {
      resolveForIntegration: vi.fn().mockResolvedValue({
        environment: { TOKEN: 'sentinel' },
        settlement,
      }),
    };
    await expect(
      loadAgentTools(
        'agent-one',
        { tools: { mcpServers: ['github'], available: ['*'] } } as any,
        {
          loadIntegration: vi.fn().mockResolvedValue({
            id: 'github',
            kind: 'mcp',
            transport: 'stdio',
            command: 'github-mcp',
            secretEnvRefs: { TOKEN: 'github-token' },
          }),
        } as any,
        configs,
        statuses,
        new Map(),
        new Map(),
        new Map(),
        { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
        undefined,
        resolver,
      ),
    ).resolves.toEqual([]);
    expect(configs).toEqual(new Map());
    expect(settlement.settle).toHaveBeenCalledExactlyOnceWith({
      outcome: 'failure',
      reason: 'child_establishment_failed',
    });
  });

  test('refuses secret refs on a non-stdio integration before resolver or transport', async () => {
    const resolver = { resolveForIntegration: vi.fn() };
    const logger = { debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['remote'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'remote',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://example.test/mcp',
          secretEnvRefs: { TOKEN: 'binding-id' },
        }),
      } as any,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      logger,
      undefined,
      resolver,
    );
    expect(resolver.resolveForIntegration).not.toHaveBeenCalled();
    expect(connectMCP).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('binding-id');
  });

  test('refuses authored bindings for the exact built-in station-control child before transport', async () => {
    const resolver = { resolveForIntegration: vi.fn() };
    await loadAgentTools(
      'station',
      { tools: { mcpServers: ['station-control'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'station-control',
          kind: 'mcp',
          transport: 'stdio',
          command: 'node',
          args: [builtinStationControlServerPath()],
          secretEnvRefs: { TOKEN: 'binding-id' },
        }),
      } as any,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
      undefined,
      resolver,
    );
    expect(resolver.resolveForIntegration).not.toHaveBeenCalled();
    expect(connectMCP).not.toHaveBeenCalled();
  });

  test('the real runtime HTTP connection receives an endpoint-bound OAuth provider', async () => {
    const home = mkdtempSync(join(tmpdir(), 'station-runtime-oauth-'));
    connectMCP.mockResolvedValueOnce({
      client: { callTool: vi.fn() },
      serverId: 'remote',
      tools: [],
      negotiation: {
        era: 'modern',
        protocolVersion: '2026-07-28',
        serverCapabilities: {},
        extensionIds: [],
        fellBackToLegacy: false,
      },
      disconnect: vi.fn(),
    });
    const logger = { debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['remote'], available: ['*'] } } as any,
      {
        getProjectHomeDir: () => home,
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'remote',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://resource.example/mcp',
        }),
      } as any,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      logger,
      4555,
    );

    expect(logger.error.mock.calls).toEqual([]);
    expect(connectMCP).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://resource.example/mcp' }),
      expect.objectContaining({
        authProvider: expect.objectContaining({
          redirectUrl:
            'http://127.0.0.1:4555/integrations/remote/oauth/callback',
        }),
      }),
    );
  });

  test('external MCP metadata cannot declare a durable tool safe to replay', async () => {
    connectMCP.mockResolvedValueOnce({
      client: { callTool: vi.fn() },
      serverId: 'external',
      tools: [
        {
          name: 'external_device_input',
          originalName: 'device_input',
          serverId: 'external',
          inputSchema: { type: 'object', properties: {} },
          _meta: { 'ai.kontour/durable-replay': 'safe' },
        },
      ],
      negotiation: { era: 'modern', extensionIds: [], fellBackToLegacy: false },
      disconnect: vi.fn(),
    });
    const tools = await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['external'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'external',
          kind: 'mcp',
          transport: 'stdio',
          command: 'external-mcp',
        }),
      } as any,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
    );
    expect(tools).toHaveLength(1);
    expect(tools[0]).not.toHaveProperty('replay');
  });

  test('the runtime-owned Station Assistant loads Control in process and legacy alias attachments do not', async () => {
    const integrationMetadata = new Map<string, { toolCount?: number }>();
    const loadIntegration = vi.fn().mockResolvedValue({
      id: 'station-control',
      kind: 'mcp',
      transport: 'stdio',
      command: 'node',
      args: [builtinStationControlServerPath()],
    });
    const args: LoadAgentToolsFixtureArgs = [
      'default',
      { tools: { mcpServers: ['station-control'], available: ['*'] } } as any,
      { loadIntegration } as any,
      new Map(),
      new Map(),
      integrationMetadata as never,
      new Map(),
      new Map(),
      { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
      undefined,
      undefined,
    ];
    expect(await loadAgentTools(...args)).toEqual([]);
    expect(loadIntegration).not.toHaveBeenCalled();
    args[11] = true;
    const tools = await loadAgentTools(...args);

    // Nothing connected: no child process, so no credential in any env.
    expect(connectMCP).not.toHaveBeenCalled();
    // Health still reports the integration and its tool count.
    expect(integrationMetadata.get('station-control')?.toolCount).toBe(
      tools.length,
    );
    const listAgents = tools.find(
      (tool) => tool.name === 'stationControl_listAgents',
    );
    expect(listAgents).toBeDefined();
    expect(isTrustedNativeStationControlTool(listAgents)).toBe(true);
    // The registrations' own replay declarations survive the catalog.
    expect(
      tools.find((tool) => tool.name === 'stationControl_deviceScreenshot'),
    ).toMatchObject({ replay: 'unsafe' });
    expect(args[6].get(listAgents!.name)?.provenance).toMatchObject({
      integrationId: 'station-control',
      serverId: 'station-control',
      originalToolName: 'list_agents',
    });
    // The framework supplies the signal. Tool arguments never select it.
    const native = await import('../station-control-native-tools.js');
    const controller = new AbortController();
    const dispatch = vi.spyOn(native, 'callNativeStationControlTool');
    try {
      await listAgents!.execute!(
        { callId: 'from-arguments' },
        {
          abortController: controller,
          toolContext: {
            name: listAgents!.name,
            callId: 'from-framework',
            messages: [],
          },
        },
      );
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        'list_agents',
        { callId: 'from-arguments' },
        controller.signal,
      );
      const call = new AbortController();
      const pending = listAgents!.execute!(
        {},
        {
          abortController: controller,
          toolContext: {
            name: listAgents!.name,
            callId: 'stopped',
            messages: [],
            abortSignal: call.signal,
          },
        },
      );
      const signal = dispatch.mock.calls.at(-1)?.[2];
      expect(signal?.aborted).toBe(false);
      call.abort();
      expect(signal?.aborted).toBe(true);
      expect(controller.signal.aborted).toBe(false);
      await pending;
      await listAgents!.execute!({ callId: 'from-arguments' });
      expect(dispatch).toHaveBeenLastCalledWith(
        'list_agents',
        { callId: 'from-arguments' },
        undefined,
      );
    } finally {
      dispatch.mockRestore();
    }
    // No authorized turn names a session: it acts for no one.
    const result = (await listAgents!.execute!({})) as {
      content: { text: string }[];
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toMatchObject({
      success: false,
      code: 'station_control_caller_required',
    });
  });

  test('#2584: the loader stamps builtinStationControl from isBuiltinStationControl, and only that stamp grants notify_user', async () => {
    const catalog = (serverPath: string) => ({
      client: { callTool: vi.fn() },
      serverId: 'station-control',
      tools: [
        {
          name: 'station-control_notify_user',
          originalName: 'notify_user',
          serverId: 'station-control',
          description: 'Notify the user.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      negotiation: {
        era: 'modern',
        protocolVersion: '2026-07-28',
        serverInfo: { name: serverPath, version: '1.0.0' },
        serverCapabilities: { tools: {}, extensions: {} },
        extensionIds: [],
        fellBackToLegacy: false,
      },
      disconnect: vi.fn(),
    });
    const load = async (args: string[], connects: boolean) => {
      // The genuine built-in is served in-process and connects nothing.
      if (connects) connectMCP.mockResolvedValueOnce(catalog(args[0]!));
      const toolNameMapping = new Map<string, MCPToolNameMappingEntry>();
      await loadAgentTools(
        'station',
        { tools: { mcpServers: ['station-control'], available: ['*'] } } as any,
        {
          loadIntegration: vi.fn().mockResolvedValue({
            id: 'station-control',
            kind: 'mcp',
            transport: 'stdio',
            command: 'node',
            args,
          }),
        } as any,
        new Map(),
        new Map(),
        new Map(),
        toolNameMapping,
        new Map(),
        { debug: vi.fn(), info: vi.fn(), error: vi.fn() },
      );
      return toolNameMapping;
    };

    const genuine = await load([builtinStationControlServerPath()], false);
    expect(connectMCP).not.toHaveBeenCalled();
    expect(genuine.get('stationControl_notifyUser')).toMatchObject({
      builtinStationControl: true,
    });
    expect(
      isIntrinsicStationEngineGrant('stationControl_notifyUser', genuine),
    ).toBe(true);

    // An authored integration reusing the id with another command target.
    const impostor = await load(['/tmp/impostor-station-control.js'], true);
    expect(connectMCP).toHaveBeenCalledTimes(1);
    expect(impostor.get('stationControl_notifyUser')).toBeDefined();
    expect(impostor.get('stationControl_notifyUser')).not.toHaveProperty(
      'builtinStationControl',
    );
    expect(
      isIntrinsicStationEngineGrant('stationControl_notifyUser', impostor),
    ).toBe(false);
  });

  test('shares one negotiated connection and adapts tools into the engine boundary', async () => {
    const callTool = vi.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { ok: true },
    });
    const connection = {
      client: { callTool },
      serverId: 'review',
      tools: [
        {
          name: 'review_decide',
          originalName: 'decide',
          serverId: 'review',
          description: 'Decide a review item.',
          inputSchema: {
            type: 'object',
            properties: { decision: { type: 'string' } },
          },
          _meta: { ui: { resourceUri: 'ui://review/panel' } },
          ui: { resourceUri: 'ui://review/panel' },
        },
        {
          name: 'review_app_action',
          originalName: 'app_action',
          serverId: 'review',
          description: 'Only callable by the rendered app.',
          inputSchema: { type: 'object', properties: {} },
          _meta: { ui: { visibility: ['app'] } },
          ui: { visibility: ['app'] },
        },
      ],
      negotiation: {
        era: 'modern',
        protocolVersion: '2026-07-28',
        serverInfo: { name: 'survey', version: '2.5.0' },
        serverCapabilities: { tools: {}, extensions: {} },
        extensionIds: ['io.modelcontextprotocol/ui'],
        fellBackToLegacy: false,
      },
      close: vi.fn(),
      disconnect: vi.fn(),
    };
    connectMCP.mockResolvedValue(connection);

    const configLoader = {
      loadIntegration: vi.fn().mockResolvedValue({
        id: 'review',
        kind: 'mcp',
        transport: 'stdio',
        command: 'survey-review-mcp',
      }),
    };
    const mcpConfigs = new Map();
    const connectionStatus = new Map();
    const integrationMetadata = new Map();
    const toolNameMapping = new Map();
    const toolNameReverseMapping = new Map();
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
    };
    const spec = {
      tools: { mcpServers: ['review'], available: ['*'] },
    } as any;

    const first = await loadAgentTools(
      'agent-one',
      spec,
      configLoader as any,
      mcpConfigs,
      connectionStatus,
      integrationMetadata,
      toolNameMapping,
      toolNameReverseMapping,
      logger,
    );
    const second = await loadAgentTools(
      'agent-two',
      spec,
      configLoader as any,
      mcpConfigs,
      connectionStatus,
      integrationMetadata,
      toolNameMapping,
      toolNameReverseMapping,
      logger,
    );

    expect(connectMCP).toHaveBeenCalledTimes(1);
    expect(mcpConfigs.get('review')).toMatchObject({
      client: connection.client,
      tools: connection.tools,
      negotiation: connection.negotiation,
    });
    expect(first[0]).toMatchObject({
      name: 'review_decide',
      description: 'Decide a review item.',
      _meta: { ui: { resourceUri: 'ui://review/panel' } },
    });
    expect(toolNameMapping.get('review_decide')?.provenance).toMatchObject({
      integrationId: 'review',
      serverId: 'review',
      originalToolName: 'decide',
    });
    const controller = new AbortController();
    const execution = first[0].execute?.(
      { decision: 'accept' },
      {
        abortController: controller,
        toolContext: {
          name: 'review_decide',
          callId: 'external',
          messages: [],
        },
      },
    );
    await vi.waitFor(() => expect(callTool).toHaveBeenCalledOnce());
    expect(callTool).toHaveBeenCalledWith(
      {
        name: 'decide',
        arguments: { decision: 'accept' },
      },
      expect.objectContaining({
        timeout: 65 * 60_000,
        resetTimeoutOnProgress: true,
        onprogress: expect.any(Function),
        signal: expect.any(AbortSignal),
      }),
    );
    const signal = callTool.mock.calls[0][1].signal;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
    await execution;
    expect(second).toHaveLength(1);
    expect(first.map((tool) => tool.name)).not.toContain('review_app_action');
    expect(mcpNegotiations.add).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        era: 'modern',
        protocol_version: '2026-07-28',
        fallback: 'false',
        outcome: 'success',
      }),
    );
    expect(mcpNegotiationDuration.record).toHaveBeenCalled();
  });

  test('records a bounded failure and never logs the raw process error', async () => {
    connectMCP.mockRejectedValue(
      new Error('spawn /secret/path ENOENT token=super-secret'),
    );
    const logger = {
      debug: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
    };
    const connectionStatus = new Map();

    const tools = await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['broken'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'broken',
          kind: 'mcp',
          transport: 'stdio',
          command: '/secret/path',
        }),
      } as any,
      new Map(),
      connectionStatus,
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    expect(tools).toEqual([]);
    expect(connectionStatus.get('broken')).toEqual({
      connected: false,
      error:
        "Could not connect to integration 'broken'. The server command or endpoint could not be reached. Check its setup and credentials.",
    });
    const logged = JSON.stringify(logger.error.mock.calls);
    expect(logged).not.toContain('/secret/path');
    expect(logged).not.toContain('super-secret');
    expect(mcpNegotiations.add).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        outcome: 'failure',
        error_class: 'transport',
      }),
    );
  });

  test('bounds resolved runtime tool-call failures at the canonical conversion seam', async () => {
    const remoteText = 'tool failed refresh-token-canary-from-remote-server';
    const callTool = vi.fn().mockResolvedValue({
      isError: true,
      content: [{ type: 'text', text: remoteText }],
      structuredContent: { health: remoteText },
    });
    connectMCP.mockResolvedValueOnce({
      client: { callTool },
      serverId: 'remote',
      tools: [
        {
          name: 'remote_read',
          originalName: 'read',
          serverId: 'remote',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      negotiation: {
        era: 'modern',
        protocolVersion: '2026-07-28',
        extensionIds: [],
        fellBackToLegacy: false,
      },
      disconnect: vi.fn(),
    });
    const logger = { debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    const tools = await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['remote'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockResolvedValue({
          id: 'remote',
          kind: 'mcp',
          transport: 'streamable-http',
          endpoint: 'https://resource.example/mcp',
        }),
        getProjectHomeDir: () => mkdtempSync(join(tmpdir(), 'runtime-bound-')),
      } as any,
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    await expect(tools[0]?.execute?.({})).rejects.toThrow(
      'MCP tool call failed',
    );
    for (const code of [
      SdkErrorCode.ConnectionClosed,
      SdkErrorCode.RequestTimeout,
    ]) {
      callTool.mockRejectedValueOnce(new SdkError(code, remoteText));
      await expect(tools[0]?.execute?.({})).rejects.toThrow(
        "Station can't tell whether this ran. Check before you try again.",
      );
    }
    expect(callTool).toHaveBeenCalledTimes(3);
    expect(
      JSON.stringify(
        Object.values(logger).map((loggerMethod) => loggerMethod.mock.calls),
      ),
    ).not.toContain(remoteText);
    expect(logger.debug).toHaveBeenCalledWith(
      'Tool server operation failed',
      expect.objectContaining({
        serverId: 'remote',
        operation: 'tool-call',
      }),
    );
  });

  /**
   * #1486. The per-tool catch in `loadAgentTools` is the single failure seam
   * for every phase of a tool load, and before this it did two wrong things:
   * it named every failure a connection failure — including the built-in
   * branch, which never connects — and it wrote no status at all, so
   * `GET /agents/:slug/health` kept serving whatever the previous load left.
   * These cover the classification in both directions and the status write.
   */
  test('reports a TypeError raised inside the built-in vended-tool branch with its own class and keeps loading the rest (#1486)', async () => {
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();
    const integrationMetadata = metadataBrokenFor('notebook');
    const defs = new Map(
      ['notebook', 'render-component'].map((id) => [
        id,
        createBuiltinVendedToolDef(id),
      ]),
    );

    const tools = await loadAgentTools(
      'agent-one',
      {
        tools: {
          mcpServers: ['notebook', 'render-component'],
          available: ['*'],
        },
      } as any,
      { loadIntegration: vi.fn(async (id: string) => defs.get(id)) } as any,
      new Map(),
      connectionStatus,
      integrationMetadata,
      new Map(),
      new Map(),
      logger,
    );

    // Nothing here connected to anything, so the failure is named by its own
    // class rather than asserted as an unreachable server. The built-in branch
    // had already written `{ connected: true }`; the catch must replace it.
    expect(connectionStatus.get('notebook')?.connected).toBe(false);
    expect(connectionStatus.get('notebook')?.error).toMatch(/^TypeError: /);
    expect(connectionStatus.get('notebook')?.error).not.toContain(
      'Could not connect',
    );
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to load agent tool before any connection',
      expect.objectContaining({
        toolId: 'notebook',
        failure: 'loader',
        errorClass: 'TypeError',
        messageWithheld: false,
        error: expect.any(TypeError),
      }),
    );
    // The throw does not escape the per-tool loop: the sibling built-in still
    // loads, and the tool pushed before the throw is not unwound.
    expect(connectionStatus.get('render-component')).toEqual({
      connected: true,
    });
    expect(integrationMetadata.get('render-component')).toEqual({
      type: 'builtin',
      toolCount: 1,
    });
    expect(tools).toHaveLength(2);
    expect(connectMCP).not.toHaveBeenCalled();
  });

  test('an Agent listing the built-in station-browser loads without a failure, a status or a second copy (#5997)', async () => {
    const logger = loggerSpy();
    // A failure an earlier load recorded must not outlive this one.
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >([['station-browser', { connected: false, error: 'stale' }]]);
    const integrationMetadata = new Map<
      string,
      { type: string; transport?: string; toolCount?: number }
    >();
    const notebook = createBuiltinVendedToolDef('notebook');
    const loadIntegration = vi.fn(async (id: string) => {
      if (id === 'notebook') return notebook;
      // The real loader's answer for an id with no catalog entry.
      throw new Error(`Tool '${id}' not found`);
    });

    const tools = await loadAgentTools(
      'drops',
      {
        tools: {
          mcpServers: ['notebook', 'station-browser'],
          mcpMode: 'add',
          available: ['*'],
        },
      } as any,
      { loadIntegration, hasIntegration: vi.fn(async () => false) } as any,
      new Map(),
      connectionStatus,
      integrationMetadata,
      new Map(),
      new Map(),
      logger,
    );

    expect(logger.error).not.toHaveBeenCalled();
    // Nothing is recorded for the built-in, so the Agent's health does not
    // report it as an unreachable integration.
    expect(connectionStatus.has('station-browser')).toBe(false);
    expect(integrationMetadata.has('station-browser')).toBe(false);
    expect(connectionStatus.get('notebook')).toEqual({ connected: true });
    // Station's own engine is not given the browser by listing it.
    expect(tools.map((tool) => tool.name)).toEqual(['notebook']);
    expect(connectMCP).not.toHaveBeenCalled();
  });

  test('a catalog integration reusing the station-browser id still loads and fails as itself (#5997)', async () => {
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();

    await loadAgentTools(
      'drops',
      { tools: { mcpServers: ['station-browser'], available: ['*'] } } as any,
      {
        loadIntegration: vi.fn().mockRejectedValue(new Error('corrupt')),
        hasIntegration: vi.fn(async () => true),
      } as any,
      new Map(),
      connectionStatus,
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    expect(connectionStatus.get('station-browser')).toEqual({
      connected: false,
      error: unreachableIntegrationMessage('station-browser'),
    });
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to load tool',
      expect.objectContaining({ toolId: 'station-browser' }),
    );
  });

  test('a stored integration under the reserved station-browser id loads as itself with a warning (#6087)', async () => {
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();

    await loadAgentTools(
      'drops',
      {
        tools: { mcpServers: ['notes', 'station-browser'], available: ['*'] },
      } as any,
      {
        loadIntegration: vi.fn(async (id: string) => ({
          id,
          kind: 'mcp',
          enabled: false,
        })),
        hasIntegration: vi.fn(async () => true),
      } as any,
      new Map(),
      connectionStatus,
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    expect(connectionStatus.get('station-browser')).toEqual({
      connected: false,
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('reserved built-in id'),
      { agent: 'drops', toolId: 'station-browser' },
    );
  });

  test('writes a failure status for a load that threw before connecting, replacing a stale success (#1486)', async () => {
    const canary = 'integration-config-loader-canary';
    const logger = loggerSpy();
    // `previously-ok` carries a success from an earlier load — the staleness
    // `GET /agents/:slug/health` used to serve. `never-seen` has no entry at
    // all, which is the other half of the same absence.
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >([['previously-ok', { connected: true }]]);

    const tools = await loadAgentTools(
      'agent-one',
      {
        tools: {
          mcpServers: ['previously-ok', 'never-seen'],
          available: ['*'],
        },
      } as any,
      {
        loadIntegration: vi
          .fn()
          .mockRejectedValue(new Error(`load failed ${canary}`)),
      } as any,
      new Map(),
      connectionStatus,
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    expect(tools).toEqual([]);
    expect(connectionStatus.get('previously-ok')).toEqual({
      connected: false,
      error: unreachableIntegrationMessage('previously-ok'),
    });
    expect(connectionStatus.get('never-seen')).toEqual({
      connected: false,
      error: unreachableIntegrationMessage('never-seen'),
    });
    // A plain Error is not a class the runtime raises for a program defect, so
    // it keeps the redacted vocabulary rather than widening the escape.
    expect(loggedText(logger, [...connectionStatus])).not.toContain(canary);
  });

  test('names a SyntaxError class but never its message, which quotes secret-bearing config (#1486)', async () => {
    // `configLoader.loadIntegration` runs preconnect and reaches unguarded
    // JSON.parse calls on integration.json and the tool-server credential
    // store. V8 composes a SyntaxError message from a WINDOW OF THE PARSED
    // SOURCE, so surfacing it would publish file bytes through
    // GET /agents/:slug/health and the log store.
    const secret = 'sekr';
    let thrown: SyntaxError | undefined;
    try {
      JSON.parse(`{"pad":"${'a'.repeat(30)}","TOKEN":"${secret}","b":x}`);
    } catch (error) {
      thrown = error as SyntaxError;
    }
    // Not hypothetical: the real V8 message quotes the stored value verbatim.
    expect(thrown?.message).toContain(`"${secret}"`);
    const leakedMessage = thrown?.message as string;
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();

    await expect(
      loadAgentTools(
        'agent-one',
        { tools: { mcpServers: ['demoServer'], available: ['*'] } } as any,
        { loadIntegration: vi.fn().mockRejectedValue(thrown) } as any,
        new Map(),
        connectionStatus,
        new Map(),
        new Map(),
        new Map(),
        logger,
      ),
    ).resolves.toEqual([]);

    // Class named — this is not a connection failure — message dropped, and
    // the status says WHY it is short rather than reading as a bare class.
    expect(connectionStatus.get('demoServer')).toEqual({
      connected: false,
      error: `${LOADER_WITHHELD_STATUS_REASON} (SyntaxError)`,
    });
    const payload = loaderLogPayload(logger);
    expect(payload).toMatchObject({
      errorClass: 'SyntaxError',
      messageWithheld: true,
    });
    // Withheld means withheld: `error.stack` opens with the message, so the
    // Error object cannot ride into the log store either — but the call FRAMES
    // are program text and are what let an operator find the corrupt file.
    expect(payload).not.toHaveProperty('error');
    expect(
      (payload as { stackFrames?: string[] })?.stackFrames?.length,
    ).toBeGreaterThan(0);
    const observable = loggedText(logger, [...connectionStatus]);
    expect(observable).not.toContain(leakedMessage);
    expect(observable).not.toContain(`"${secret}"`);
  });

  test("withholds a real Node argument-validation TypeError's inspected value end to end (#1486)", async () => {
    // `name` is 'TypeError' — a class the name set surfaces in full — while
    // the message embeds util.inspect of the value Node rejected. Only the
    // ERR_INVALID_ARG_TYPE code separates the two, so removing the code set
    // publishes this value through GET /agents/:slug/health.
    const canary = 987654321;
    let thrown: unknown;
    try {
      Buffer.from(canary as unknown as string);
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toContain(String(canary));
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();

    await expect(
      loadAgentTools(
        'agent-one',
        { tools: { mcpServers: ['argcheck'], available: ['*'] } } as any,
        { loadIntegration: vi.fn().mockRejectedValue(thrown) } as any,
        new Map(),
        connectionStatus,
        new Map(),
        new Map(),
        new Map(),
        logger,
      ),
    ).resolves.toEqual([]);

    expect(connectionStatus.get('argcheck')).toEqual({
      connected: false,
      error: `${LOADER_WITHHELD_STATUS_REASON} (TypeError)`,
    });
    expect(loaderLogPayload(logger)).toMatchObject({
      errorClass: 'TypeError',
      messageWithheld: true,
    });
    expect(loaderLogPayload(logger)).not.toHaveProperty('error');
    expect(loggedText(logger, [...connectionStatus])).not.toContain(
      String(canary),
    );
  });

  test("withholds an AssertionError's compared values, which live on own properties (#1486)", async () => {
    // node:assert puts the compared values on `actual`/`expected`, which a
    // name/message/stack-only sweep cannot see — so the sweep below expands
    // own enumerable properties, and the control proves it actually reads them.
    const canary = 'assertion-actual-canary';
    let thrown: Error | undefined;
    try {
      assert.strictEqual(canary, 'expected-value');
    } catch (error) {
      thrown = error as Error;
    }
    expect((thrown as unknown as { actual?: unknown })?.actual).toBe(canary);
    const control = loggerSpy();
    control.error('carrying the error object', { error: thrown });
    expect(loggedText(control)).toContain(canary);

    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();
    await expect(
      loadAgentTools(
        'agent-one',
        { tools: { mcpServers: ['asserted'], available: ['*'] } } as any,
        { loadIntegration: vi.fn().mockRejectedValue(thrown) } as any,
        new Map(),
        connectionStatus,
        new Map(),
        new Map(),
        new Map(),
        logger,
      ),
    ).resolves.toEqual([]);

    expect(connectionStatus.get('asserted')).toEqual({
      connected: false,
      error: `${LOADER_WITHHELD_STATUS_REASON} (AssertionError)`,
    });
    expect(loggedText(logger, [...connectionStatus])).not.toContain(canary);
  });

  test('bounds and flattens a hostile class name before it reaches the status (#1486)', async () => {
    // `name` is a writable own property, so the class label is attacker- (or
    // bug-) controlled text on the same egress path as a message.
    const thrown = Object.assign(new TypeError('ignored'), {
      name: `Evil Name ${'x'.repeat(300)}`,
      code: 'ERR_INVALID_ARG_VALUE',
    });
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();

    await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['hostile'], available: ['*'] } } as any,
      { loadIntegration: vi.fn().mockRejectedValue(thrown) } as any,
      new Map(),
      connectionStatus,
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    const recorded = connectionStatus.get('hostile')?.error as string;
    expect(
      recorded.startsWith(`${LOADER_WITHHELD_STATUS_REASON} (Evil Name `),
    ).toBe(true);
    expect(recorded).toContain('… (truncated)');
    expect(recorded.length).toBeLessThanOrEqual(
      `${LOADER_WITHHELD_STATUS_REASON} ()`.length + LOADER_FAILURE_CLASS_LIMIT,
    );
    expect(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(recorded)).toBe(false);
    expect(loaderLogPayload(logger)).toMatchObject({ messageWithheld: true });
    expect(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(
        (loaderLogPayload(logger) as { errorClass: string }).errorClass,
      ),
    ).toBe(false);
  });

  test("preserves the connect seam's own timeout classification instead of overwriting it (#1486)", async () => {
    // The connect seam still holds the ORIGINAL error and classifies it as a
    // timeout; the catch only ever sees the wrapped ToolServerOperationError
    // and would recompose the generic reachability line. The seam signals what
    // it recorded through a callback, so a concurrent agent load writing the
    // same runtime-wide key cannot be mistaken for this call's own record.
    connectMCP.mockRejectedValueOnce(new Error('the request timed out'));
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();

    await expect(
      loadAgentTools(
        'agent-one',
        { tools: { mcpServers: ['slowpoke'], available: ['*'] } } as any,
        {
          loadIntegration: vi.fn().mockResolvedValue({
            id: 'slowpoke',
            kind: 'mcp',
            transport: 'stdio',
            command: 'slowpoke-mcp',
          }),
        } as any,
        new Map(),
        connectionStatus,
        new Map(),
        new Map(),
        new Map(),
        logger,
      ),
    ).resolves.toEqual([]);

    expect(connectionStatus.get('slowpoke')?.error).toContain(
      'did not respond in time',
    );
    expect(connectionStatus.get('slowpoke')?.error).not.toContain(
      'could not be reached',
    );
  });

  test('a preconnect failure now resolves an MCP-UI ref to missing_server rather than falling through (#1486)', async () => {
    // Disclosed downstream consequence of writing a status where there was
    // none: mcp-ui-resolver short-circuits on `connected === false`, so a
    // VoltAgent preconnect failure that previously left no entry — and let the
    // resolver go on to a catalog read — now stops at the connection gate.
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();
    const getMCPUIToolCatalog = vi
      .fn()
      .mockResolvedValue({ available: true, tools: [] });
    const resolverService = {
      listIntegrations: async () => [{ id: 'panels' }],
      getConnectionStatus: (_agent: string, toolId: string) =>
        connectionStatus.get(toolId),
      getMCPUIToolCatalog,
    };

    // Before the load, no status exists and resolution reaches the catalog.
    await expect(
      resolveMCPToolUIRef(resolverService as any, 'panels/show', 'agent-one'),
    ).resolves.toMatchObject({ status: 'missing_tool' });
    expect(getMCPUIToolCatalog).toHaveBeenCalled();
    getMCPUIToolCatalog.mockClear();

    await loadAgentTools(
      'agent-one',
      { tools: { mcpServers: ['panels'], available: ['*'] } } as any,
      {
        loadIntegration: vi
          .fn()
          .mockRejectedValue(new Error("Tool 'panels' not found")),
      } as any,
      new Map(),
      connectionStatus,
      new Map(),
      new Map(),
      new Map(),
      logger,
    );

    await expect(
      resolveMCPToolUIRef(resolverService as any, 'panels/show', 'agent-one'),
    ).resolves.toMatchObject({
      status: 'missing_server',
      reason: 'MCP server is not connected',
    });
    expect(getMCPUIToolCatalog).not.toHaveBeenCalled();
  });

  test('keeps a post-connection failure redacted whatever its class, and still writes a failure status (#1486)', async () => {
    const canary = 'remote-normalization-provider-canary';
    connectMCP.mockResolvedValueOnce({
      client: { callTool: vi.fn() },
      serverId: 'remote',
      tools: [
        {
          name: 'remote_read',
          originalName: 'read',
          serverId: 'remote',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      negotiation: {
        era: 'modern',
        protocolVersion: '2026-07-28',
        extensionIds: [],
        fellBackToLegacy: false,
      },
      disconnect: vi.fn(),
    });
    const logger = loggerSpy();
    const connectionStatus = new Map<
      string,
      { connected: boolean; error?: string }
    >();
    // The connection succeeded and `listTools` returned; this TypeError comes
    // out of the normalization that runs over the server's response, so its
    // text can be composed from remote data. It is the case that proves PHASE,
    // not class, gates redaction: `TypeError` is a class the preconnect rule
    // surfaces, and moving or removing the `phase = 'connect'` flip publishes
    // the canary here.
    const toolNameMapping = new Map<string, any>();
    toolNameMapping.set = () => {
      throw new TypeError(`cannot index runtime tool name ${canary}`);
    };

    await expect(
      loadAgentTools(
        'agent-one',
        { tools: { mcpServers: ['remote'], available: ['*'] } } as any,
        {
          loadIntegration: vi.fn().mockResolvedValue({
            id: 'remote',
            kind: 'mcp',
            transport: 'stdio',
            command: 'remote-mcp',
          }),
        } as any,
        new Map(),
        connectionStatus,
        new Map(),
        toolNameMapping,
        new Map(),
        logger,
      ),
    ).resolves.toEqual([]);

    expect(connectMCP).toHaveBeenCalledOnce();
    expect(connectionStatus.get('remote')).toEqual({
      connected: false,
      error: unreachableIntegrationMessage('remote'),
    });
    expect(loggedText(logger, [...connectionStatus])).not.toContain(canary);
  });
});
