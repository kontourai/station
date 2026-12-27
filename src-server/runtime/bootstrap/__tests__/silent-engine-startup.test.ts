/**
 * A server that accepts connections and never answers must not keep Station
 * from starting, choose an engine for the person, or hide the connection they
 * would turn off. The silent servers here are real sockets, asked by the real
 * Ollama adapter and model provider through the real connection service.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AppConfig } from '@kontourai/station-contracts/config';
import type { Prerequisite } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const bootstrapRuntimeDefaultAgent = vi.hoisted(() => vi.fn());
vi.mock('../../agents/runtime-default-agent.js', async () => ({
  ...(await vi.importActual<
    typeof import('../../agents/runtime-default-agent.js')
  >('../../agents/runtime-default-agent.js')),
  bootstrapRuntimeDefaultAgent,
}));

import { withOperatorPrincipal } from '../../../__test-utils__/operator-principal.js';
import {
  type ProviderAdapterShape,
  setProviderAdapterRegistrationProvenance,
} from '../../../providers/adapter-shape.js';
import { OllamaAdapter } from '../../../providers/adapters/ollama-adapter.js';
import { OllamaLLMProvider } from '../../../providers/llm/ollama-provider.js';
import { createConnectionRoutes } from '../../../routes/connections/connections.js';
import { createConnectionServiceForTest } from '../../../services/connections/__tests__/connection-service-test-helper.js';
import { BuiltinEngineRecheck } from '../builtin-engine-recheck.js';
import { StationRuntime } from '../station-runtime.js';

/** Station's limits run at 1/40 so the suite waits for a real, short one. */
const SCALE = 40;
const requested: number[] = [];
const recheckErrors: unknown[] = [];
/** The machine may be busy; the behaviour is what is timed, not the wait. */
const EVENTUALLY = { timeout: 10_000 };
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
const cleanups: Array<() => unknown> = [];

beforeEach(() => {
  requested.length = 0;
  recheckErrors.length = 0;
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    requested.push(ms);
    return realTimeout(Math.ceil(ms / SCALE));
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  bootstrapRuntimeDefaultAgent.mockReset();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  expect(recheckErrors).toEqual([]);
});

async function silentServer(): Promise<{ url: string; requests(): number }> {
  const sockets = new Set<Socket>();
  let requests = 0;
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('data', () => (requests += 1));
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  );
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}`, requests: () => requests };
}

const READY: Prerequisite[] = [];
const NOT_INSTALLED: Prerequisite[] = [
  {
    id: 'cli',
    name: 'CLI',
    description: '',
    status: 'missing',
    category: 'required',
  },
];

function engine(
  provider: 'codex' | 'claude',
  getPrerequisites: ProviderAdapterShape['getPrerequisites'],
): ProviderAdapterShape {
  const adapter = {
    provider,
    metadata: {
      displayName: provider,
      description: provider,
      capabilities: ['agent-runtime'],
      engineId: provider,
      abortSettlement: 'await',
    },
    getPrerequisites,
  } as unknown as ProviderAdapterShape;
  setProviderAdapterRegistrationProvenance(adapter, 'builtin');
  return adapter;
}

/** Never answers, and ignores being told to stop, until released. */
function stuckEngine(provider: 'codex' | 'claude') {
  let release!: (rows: Prerequisite[]) => void;
  const answer = new Promise<Prerequisite[]>((resolve) => {
    release = resolve;
  });
  return { adapter: engine(provider, () => answer), release };
}

function ollamaAt(url: string): ProviderAdapterShape {
  const adapter = new OllamaAdapter(url) as unknown as ProviderAdapterShape;
  setProviderAdapterRegistrationProvenance(adapter, 'builtin');
  return adapter;
}

function createRuntime(options: {
  adapters: ProviderAdapterShape[];
  chosen?: AppConfig['builtinAgentEngineConnectionId'];
  modelConnections?: unknown[];
}) {
  const stored: Record<string, unknown> =
    'chosen' in options
      ? { builtinAgentEngineConnectionId: options.chosen }
      : {};
  const providerService = {
    listProviderConnections: () => options.modelConnections ?? [],
    saveProviderConnection: vi.fn(async (next: { id: string }) => {
      Object.assign(
        options.modelConnections?.find(
          (saved) => (saved as { id: string }).id === next.id,
        ) ?? {},
        next,
      );
    }),
    deleteProviderConnection: vi.fn(),
    checkHealth: vi.fn(),
  };
  const runtime = Object.create(StationRuntime.prototype) as any;
  runtime.connectionService = createConnectionServiceForTest(
    providerService,
    () => options.adapters,
    async () => [],
    () => ({ connections: [] }),
    async () => ({ ...stored }),
    vi.fn(),
  );
  // The binding reads model connections only from saved settings.
  runtime.providerService = { listProviderConnections: () => [] };
  runtime.timers = [];
  runtime.boundBuiltinEngine = null;
  runtime.logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
  runtime.orchestrationEventStore = {};
  for (const map of [
    'activeAgents',
    'agentFixedTokens',
    'agentHooksMap',
    'agentMetadataMap',
    'agentTools',
    'globalToolRegistry',
    'integrationMetadata',
    'mcpConfigs',
    'mcpConnectionStatus',
    'memoryAdapters',
    'toolNameMapping',
    'toolNameReverseMapping',
  ])
    runtime[map] = new Map();
  runtime.configLoader = {
    getProjectHomeDir: () => '/unused',
    loadAppConfig: async () => ({ ...stored }),
    mutateAppConfig: async (
      mutate: (current: object) => Record<string, unknown>,
    ) => Object.assign(stored, mutate({ ...stored })),
  };
  const reload = vi.fn(async () => {
    const settled = await runtime.settleBuiltinEngineAdoption();
    await runtime.reloadDefaultAgentFromConfig(
      { ...stored },
      undefined,
      settled,
    );
  });
  runtime.builtinEngineRecheck = new BuiltinEngineRecheck({
    awaitsCheck: async () =>
      runtime.builtinEngineAwaitsCheck(
        { ...stored },
        await runtime.listEngineConnections(),
      ),
    reload,
    stopped: () => false,
    onError: (error) => recheckErrors.push(error),
    timers: () => runtime.timers,
    delaysMs: [20],
  });
  cleanups.push(() => runtime.builtinEngineRecheck.update(false));
  return {
    runtime,
    stored,
    reload,
    start: (): Promise<{ connectionId: string } | null> =>
      runtime.resolveBuiltinEngineBinding({ ...stored }),
  };
}

/** Fails, rather than hangs the suite, when a read is not bounded. */
async function within<T>(work: Promise<T>, ms = 3_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`still waiting after ${ms} ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('starting while an engine or model server is silent', () => {
  test('a silent Ollama server does not delay startup past its limit or cost a healthy engine its answer', async () => {
    const silent = await silentServer();
    const { runtime, start, stored } = createRuntime({
      adapters: [ollamaAt(silent.url), engine('codex', async () => READY)],
    });

    const binding = await within(start());

    expect(silent.requests()).toBe(1);
    // The one limit startup waits for is well inside the 60 s it has.
    expect(Math.max(...requested)).toBeLessThanOrEqual(15_000);
    // Ollama can never run the built-in Agent, so it holds nothing up.
    expect(binding?.connectionId).toBe('codex');
    expect(stored.builtinAgentEngineConnectionId).toBe('codex');
    const listed = await within<any[]>(
      runtime.connectionService.listRuntimeConnections({
        checkTimeoutMs: 2_000,
      }),
    );
    expect(
      listed.find(({ config }) => config.provider === 'codex')?.status,
    ).toBe('ready');
  });

  test('two silent engines share one limit, even when one ignores being stopped', async () => {
    const silent = await silentServer();
    const { start } = createRuntime({
      adapters: [
        ollamaAt(silent.url),
        stuckEngine('claude').adapter,
        engine('codex', async () => READY),
      ],
    });
    const startedAt = performance.now();
    await within(start());
    // One scaled 12 s limit and one settlement window, not two of either.
    expect(performance.now() - startedAt).toBeLessThan(1_300);
  });

  test('a silent model connection is not asked at startup, and is listed as unreachable', async () => {
    const silent = await silentServer();
    const { runtime, start } = createRuntime({
      adapters: [engine('codex', async () => READY)],
      modelConnections: [
        {
          id: 'local-models',
          type: 'ollama',
          name: 'Local models',
          enabled: true,
          capabilities: ['llm'],
          config: { baseUrl: silent.url },
        },
      ],
    });
    expect((await within(start()))?.connectionId).toBe('codex');
    expect(silent.requests()).toBe(0);

    const { connections, failures } = await within<any>(
      runtime.connectionService.listModelConnectionInventory(),
    );
    expect(failures).toEqual([]);
    expect(connections).toEqual([
      expect.objectContaining({
        id: 'local-models',
        enabled: true,
        status: 'degraded',
        readinessEvidence: expect.objectContaining({
          check: expect.objectContaining({ status: 'unreachable' }),
        }),
      }),
    ]);
  });

  test.each(['/', '/models', '/agents', '/agents/catalog'])(
    'the Connections list at %s still answers, with the silent connection in it',
    async (path) => {
      const silent = await silentServer();
      const { runtime } = createRuntime({
        adapters: [
          stuckEngine('claude').adapter,
          engine('codex', async () => READY),
        ],
        modelConnections: [
          {
            id: 'local-models',
            type: 'ollama',
            name: 'Local models',
            enabled: true,
            capabilities: ['llm'],
            config: { baseUrl: silent.url },
          },
        ],
      });
      const response = await within(
        Promise.resolve(
          createConnectionRoutes(runtime.connectionService).request(path),
        ),
      );
      expect(response.status).toBe(200);
      const { data } = (await response.json()) as {
        data: Array<{ id: string; status: string }>;
      };
      const status = Object.fromEntries(
        data.map((row) => [row.id, row.status]),
      );
      if (path === '/' || path === '/models')
        expect(status['local-models']).toBe('degraded');
      if (path !== '/models')
        expect(status).toMatchObject({ claude: 'degraded', codex: 'ready' });
      // Checks end before the route's own five seconds do.
      expect(Math.max(...requested)).toBeLessThan(5_000);
    },
  );

  test('turning a silent provider off does not wait for it to answer', async () => {
    const silent = await silentServer();
    const saved = {
      id: 'local-models',
      type: 'ollama',
      name: 'Local models',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: silent.url, defaultModel: 'a' },
    };
    const { runtime } = createRuntime({
      adapters: [engine('codex', async () => READY)],
      modelConnections: [saved],
    });
    const check = vi.spyOn(OllamaLLMProvider.prototype, 'healthCheck');
    const app = withOperatorPrincipal(
      createConnectionRoutes(runtime.connectionService),
    );

    const response = await within(
      Promise.resolve(
        app.request('/local-models', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...saved, kind: 'model', enabled: false }),
        }),
      ),
      6_000,
    );

    expect(await response.json()).toMatchObject({
      success: true,
      data: { id: 'local-models', enabled: false, status: 'disabled' },
    });
    expect(check).not.toHaveBeenCalled();
  });

  test('an engine that did not answer reads as not verified, never as missing', async () => {
    const { runtime } = createRuntime({
      adapters: [
        stuckEngine('claude').adapter,
        engine('codex', async () => NOT_INSTALLED),
      ],
    });
    const listed = await within<any[]>(
      runtime.connectionService.listRuntimeConnections({
        includeModelCatalog: false,
      }),
    );
    const claude = listed.find(({ id }) => id === 'claude');
    expect(claude).toMatchObject({
      status: 'degraded',
      config: { readinessReason: 'Station could not verify claude.' },
      prerequisites: [expect.objectContaining({ status: 'error' })],
    });
    // The control: an engine that answered "not installed" still says so.
    expect(listed.find(({ id }) => id === 'codex')).toMatchObject({
      status: 'missing_prerequisites',
      prerequisites: [expect.objectContaining({ status: 'missing' })],
    });
  });
});

describe('what a silent engine may decide', () => {
  test('nothing is chosen for the person while an engine it could be is silent; its answer decides without a restart', async () => {
    const claude = stuckEngine('claude');
    const { start, stored, reload } = createRuntime({
      adapters: [claude.adapter, engine('codex', async () => READY)],
    });

    expect(await within(start())).toBeNull();
    expect(stored).toEqual({});

    claude.release(NOT_INSTALLED);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce(), EVENTUALLY);
    await vi.waitFor(
      () => expect(stored).toEqual({ builtinAgentEngineConnectionId: 'codex' }),
      EVENTUALLY,
    );
  });

  test.each([
    ['silent', () => stuckEngine('claude').adapter],
    [
      'signed out or not installed',
      () => engine('claude', async () => NOT_INSTALLED),
    ],
  ])(
    'a chosen engine that is %s at the start stays the engine of the built-in Agent',
    async (_state, claude) => {
      const { start, stored, reload } = createRuntime({
        chosen: engineConnectionId('claude'),
        adapters: [claude(), engine('codex', async () => READY)],
      });

      expect((await within(start()))?.connectionId).toBe('claude');
      await within(reload());

      expect(bootstrapRuntimeDefaultAgent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          builtinEngineBinding: expect.objectContaining({
            connectionId: 'claude',
          }),
        }),
      );
      expect(stored).toEqual({ builtinAgentEngineConnectionId: 'claude' });
    },
  );

  test('with a chosen engine neither the start nor a reload asks any engine', async () => {
    const asked = vi.fn(() => new Promise<Prerequisite[]>(() => undefined));
    const { start, reload } = createRuntime({
      chosen: engineConnectionId('claude'),
      adapters: [engine('claude', asked), engine('codex', asked)],
    });
    expect((await within(start()))?.connectionId).toBe('claude');
    await within(reload());
    expect(asked).not.toHaveBeenCalled();
  });

  test('a chosen engine that is turned off or gone is not used, and nothing waits to find out', async () => {
    const asked = vi.fn(() => new Promise<Prerequisite[]>(() => undefined));
    const { start, stored } = createRuntime({
      chosen: engineConnectionId('claude'),
      adapters: [engine('codex', asked)],
    });
    expect(await within(start())).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    expect(stored).toEqual({ builtinAgentEngineConnectionId: 'claude' });
  });

  test('a chosen engine already in use is kept when only its check goes silent', async () => {
    let answers = true;
    const { start, reload } = createRuntime({
      chosen: engineConnectionId('claude'),
      adapters: [
        engine('claude', () =>
          answers ? Promise.resolve(READY) : new Promise(() => undefined),
        ),
      ],
    });
    expect((await within(start()))?.connectionId).toBe('claude');

    answers = false;
    await within(reload());
    expect(bootstrapRuntimeDefaultAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        builtinEngineBinding: expect.objectContaining({
          connectionId: 'claude',
        }),
      }),
    );
  });

  test('a reload waits for a silent engine once, inside its own deadline', async () => {
    // It stops when told to, so only the reload itself can avoid asking again.
    const check = vi.fn(
      (options?: { signal?: AbortSignal }) =>
        new Promise<Prerequisite[]>((_resolve, reject) =>
          options?.signal?.addEventListener('abort', () =>
            reject(options.signal?.reason),
          ),
        ),
    );
    const { reload } = createRuntime({ adapters: [engine('claude', check)] });

    await within(reload());

    expect(check).toHaveBeenCalledOnce();
    expect(Math.max(...requested)).toBeLessThan(10_000);
  });
});
