/**
 * #3628: the runtime composes the `coordinatorChat` setting, off by default,
 * and hands that one switch to the Claude adapter grant, its in-process
 * caller records, `initializeRuntime` and the route composition.
 */
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import {
  createStationControlCallerRecordResolver,
  resolveStationControlCallerFromToken,
} from '../../mcp/station-control-caller.js';
import {
  coordinatorGeneration,
  mintStationControlMcpToken,
} from '../../mcp/station-control-mcp-token.js';
import { StationRuntime } from '../station-runtime.js';

class StopComposition extends Error {}
const composed = vi.hoisted(() => ({
  initialize: undefined as Record<string, unknown> | undefined,
  routes: undefined as Record<string, unknown> | undefined,
  claudeRecords: undefined as (() => unknown) | undefined,
  codexInput: undefined as { resolveRecord?: unknown } | undefined,
}));
vi.mock('../../mcp/station-control-in-process.js', async (original) => {
  const actual =
    await original<typeof import('../../mcp/station-control-in-process.js')>();
  return {
    ...actual,
    claudeInProcessStationControlOptions: (
      resolveRecord: () => unknown,
      ...rest: unknown[]
    ) => {
      composed.claudeRecords = resolveRecord;
      return (
        actual.claudeInProcessStationControlOptions as never as (
          ...args: unknown[]
        ) => object
      )(resolveRecord, ...rest);
    },
    createCodexBoundToolServer: (input: { resolveRecord?: unknown }) => {
      composed.codexInput = input;
      return {};
    },
  };
});
vi.mock('../runtime-initialize-deps.js', async (original) => ({
  ...(await original<typeof import('../runtime-initialize-deps.js')>()),
  createRuntimeInitializationDeps: (context: Record<string, unknown>) => {
    composed.initialize = context;
    throw new StopComposition();
  },
}));
vi.mock('../../routes/runtime-routes.js', async (original) => ({
  ...(await original<typeof import('../../routes/runtime-routes.js')>()),
  configureRuntimeRoutes: (context: Record<string, unknown>) => {
    composed.routes = context;
    throw new StopComposition();
  },
}));

const makeTempDir = trackTempDirs();
const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};
const stores: EventStore[] = [];
const loaders: ConfigLoader[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const loader of loaders.splice(0)) loader.dispose();
});

function runtimeWithDesignation() {
  const home = makeTempDir('station-runtime-coordinator-');
  const registry = new FeaturePreviewRegistry(home, logger);
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  loaders.push(configLoader);
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  stores.push(store);
  store.coordinatorStore().designate({
    conversationId: 'chat-a',
    actor: { userId: 'owner' },
    replace: false,
    now: 1,
  });
  const runtime = Object.create(StationRuntime.prototype) as any;
  runtime.featurePreviews = registry;
  runtime.configLoader = configLoader;
  runtime.logger = logger;
  runtime.orchestrationEventStore = store;
  runtime.orchestrationService = {
    resolveSessionActingPrincipal: () => ({
      id: 'owner',
      source: 'session-owner',
    }),
    firstStartedMetadataOfThread: () => undefined,
  };
  runtime.composeCoordinatorChatSetting();
  const turn = (coordinatorChat: boolean) =>
    configLoader.updateAppConfig({ coordinatorChat });
  return { runtime, registry, store, turn };
}

describe('#3628 the coordinatorChat setting in the runtime', () => {
  test('runtime route composition wraps requests in the real consent publication scope', async () => {
    const runtime = new StationRuntime({
      projectHomeDir: makeTempDir('station-runtime-publication-compose-'),
      port: 43197,
      logLevel: 'error',
    }) as any;
    const app = new Hono();
    const publication = vi.spyOn(runtime.consentChannel, 'withPublication');
    try {
      // A real start has both before it composes the routes.
      runtime.stationEnvironmentId = 'station-test';
      runtime.appConfig = {};
      runtime.runtimeSearch = { stop() {}, close: async () => {} };
      expect(() => runtime.configureRoutes(app)).toThrow(StopComposition);
      app.get('/publication-probe', (context) => context.text('reached'));
      const response = await app.request('/publication-probe');
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('reached');
      expect(publication).toHaveBeenCalledOnce();
    } finally {
      publication.mockRestore();
      runtime.runtimeSearch = undefined;
      await runtime.shutdown();
    }
  });

  test('is off by default, and the Claude adapter treats the designated chat as ordinary until it is on', async () => {
    const { runtime, registry, turn } = runtimeWithDesignation();
    // No switch is offered; clients read graduated entries that follow it.
    expect(registry.list().map(({ id }) => id)).not.toContain(
      'coordinator-session',
    );
    const entries = () =>
      registry
        .graduated()
        .filter(({ id }) =>
          ['coordinator-session', 'project-supervision'].includes(id),
        )
        .map(({ id, enabled }) => [id, enabled]);
    expect(entries()).toEqual([
      ['coordinator-session', false],
      ['project-supervision', false],
    ]);
    expect(runtime.isClaudeCoordinatorSession('chat-a')).toBe(false);
    await turn(true);
    expect(runtime.isClaudeCoordinatorSession('chat-a')).toBe(true);
    expect(entries()).toEqual([
      ['coordinator-session', true],
      ['project-supervision', true],
    ]);
    await turn(false);
    expect(runtime.isClaudeCoordinatorSession('chat-a')).toBe(false);
  });

  test('a designation-derived credential is refused while the setting is off', async () => {
    const { runtime, turn } = runtimeWithDesignation();
    runtime.storageAdapter = {
      getProject: () => {
        throw new Error('no projects');
      },
    };
    // The sources the in-process Claude, Codex and learning callers use.
    const resolver = createStationControlCallerRecordResolver(
      runtime.stationControlRecordSources(),
    );
    const generation = coordinatorGeneration('chat-a');
    const minted = mintStationControlMcpToken(
      'chat-a',
      'url-token',
      undefined,
      undefined,
      undefined,
      'coordinator-control',
      undefined,
      () => coordinatorGeneration('chat-a') === generation,
    );
    expect(resolveStationControlCallerFromToken(minted.token, resolver)).toBe(
      null,
    );
    await turn(true);
    expect(
      resolveStationControlCallerFromToken(minted.token, resolver),
    ).toMatchObject({ sessionId: 'chat-a' });
  });

  test('initializeRuntime and the routes receive the composed switch', async () => {
    const runtime = new StationRuntime({
      projectHomeDir: makeTempDir('station-runtime-coordinator-compose-'),
      port: 43198,
      logLevel: 'error',
    }) as any;
    try {
      const bound = runtime.coordinatorChatSetting;
      expect(bound).toBeDefined();
      // Composition stops at the captured call; the failed-start cleanup
      // that follows is not under test.
      await runtime.runInitialize(undefined).catch(() => {});
      expect(composed.initialize?.coordinatorChatSetting).toBe(bound);
      // A real start has both before it composes the routes.
      runtime.stationEnvironmentId = 'station-test';
      runtime.appConfig = {};
      runtime.runtimeSearch = { stop() {}, close: async () => {} };
      expect(() => runtime.configureRoutes(new Hono())).toThrow(
        StopComposition,
      );
      expect(composed.routes?.coordinatorChatSetting).toBe(bound);
    } finally {
      runtime.runtimeSearch = undefined;
      await runtime.shutdown();
    }
  });

  test('the Claude and Codex in-process callers refuse a coordinator credential while the setting is off', async () => {
    const runtime = new StationRuntime({
      projectHomeDir: makeTempDir('station-runtime-coordinator-callers-'),
      port: 43199,
      logLevel: 'error',
    }) as any;
    const service = runtime.orchestrationService;
    try {
      runtime.orchestrationService = {
        resolveSessionActingPrincipal: () => ({
          id: 'owner',
          source: 'session-owner',
        }),
        firstStartedMetadataOfThread: () => undefined,
      };
      runtime.orchestrationEventStore.coordinatorStore().designate({
        conversationId: 'chat-a',
        actor: { userId: 'owner' },
        replace: false,
        now: 1,
      });
      runtime.codexAdapter.options.createBoundTools({});
      const sites = {
        claude: composed.claudeRecords?.() as never,
        codex: composed.codexInput?.resolveRecord as never,
      };
      expect(sites.claude).toBeTypeOf('function');
      expect(sites.codex).toBeTypeOf('function');
      const generation = coordinatorGeneration('chat-a');
      const { token } = mintStationControlMcpToken(
        'chat-a',
        'url-token',
        undefined,
        undefined,
        undefined,
        'coordinator-control',
        undefined,
        () => coordinatorGeneration('chat-a') === generation,
      );
      for (const resolver of Object.values(sites))
        expect(resolveStationControlCallerFromToken(token, resolver)).toBe(
          null,
        );
      await runtime.configLoader.updateAppConfig({ coordinatorChat: true });
      for (const resolver of Object.values(sites))
        expect(
          resolveStationControlCallerFromToken(token, resolver),
        ).toMatchObject({ sessionId: 'chat-a' });
    } finally {
      runtime.orchestrationService = service;
      await runtime.shutdown();
    }
  });
});
