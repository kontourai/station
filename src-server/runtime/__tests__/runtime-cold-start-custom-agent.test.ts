/**
 * Regression test for archive#208: a Station home containing one or more custom
 * agents on disk must cold-boot successfully via `StationRuntime.initialize()`
 * — the real production entry point, not a reimplementation of
 * `initializeRuntime()`'s deps in isolation. See the s208-coldstart-appconfig
 * plan for the full root-cause analysis.
 *
 * Root cause: `StationRuntime` only assigned `this.appConfig`/`this.framework`/
 * `this.modelCatalog` at the *tail* of `initialize()`, but `initializeRuntime()`
 * needs all three, mid-flight, through closures bound at construction time —
 * before that tail assignment ever runs. Every custom agent silently failed to
 * load (soft-swallowed by a per-agent try/catch in `initializeRuntimeAgents`).
 *
 * The VoltAgent mock resolves `ready` on its own; Station starts its own API
 * server after it (#6654). The retry test delays the server's route
 * construction and pins archive#212's invariant that Station awaits the
 * actual server startup operation.
 *
 * All three network surfaces are mocked or replaced below. This keeps the
 * regression hermetic under Vitest file parallelism; advisory "free port"
 * discovery cannot reserve a port and previously raced other test workers.
 *
 * The filesystem-watch surface is replaced for the same reason. `ConfigLoader`
 * opens a real chokidar watcher during boot, and closing it dominated this
 * file's wall time: with every other shutdown step under 20ms, a single
 * `configLoader.dispose()` measured 1.2s idle and 2.9-4.7s with eight suites
 * running, pushing the first test past Vitest's 5s budget. That cost is
 * macOS's, not Station's — every `fs.watch` handle in a process shares one
 * libuv FSEvents stream, so closing one tears that stream down on a CFRunLoop
 * thread and the latency tracks machine load rather than the (three small,
 * empty) directories being watched. Config hot-reload is not part of the archive#208
 * regression and nothing below asserts on it, so the watcher is faked and
 * `ConfigLoader` itself stays real.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import type { ProviderSessionStartInput } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import {
  parseHostedTenantRegistry,
  sessionReadAuthorityFromRequest,
  tenantId,
} from '@kontourai/station-contracts/tenancy';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import { rmDirSyncRetrying } from '@kontourai/station-shared/fs-windows-compat';
import { createStationHomeBackup } from '@kontourai/station-shared/station-home-archive';
import {
  acquireStationHomeMaintenanceLease,
  StationHomeActiveError,
} from '@kontourai/station-shared/station-home-lifecycle';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_AUTHOR } from '../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { adoptNativeEngineConnection } from '../../domain/agent-registry.js';
import { ConfigLoader } from '../../domain/config-loader.js';
import { ensureStationHomeSchema } from '../../domain/home-schema-gate.js';
import { getOrchestrationDatabasePath } from '../../domain/migrations/003-orchestration-events.js';
import {
  emit,
  FakeCodexProcess,
  flushIo,
  repliesTo,
  waitFor,
  withTimeout,
} from '../../providers/__tests__/codex-adapter-wire-harness.js';
import { listProviders } from '../../providers/registries/registry.js';
import * as chatTitleGeneration from '../../routes/chat/chat-title-generation.js';
import type { AccountSharingRuntimeState } from '../../routes/system/account-sharing-routes.js';
import {
  credentialAuthorizedForScope,
  PAIRING_WS_SCOPES,
} from '../../security/pairing-route-scopes.js';
import {
  principalKey,
  UnattendedGrantStore,
} from '../../services/agents/unattended-grant-store.js';
import type { FeaturePreviewRegistry } from '../../services/feature-previews/feature-preview-registry.js';
import {
  type AccountSharingRecord,
  accountSharingSettingPath,
  armStagedAccountSharingChange,
  resolveAccountSharingAtBoot,
  stageAccountSharingChange,
} from '../../services/identity/account-sharing-setting.js';
import type { LoadedLocalAccounts } from '../../services/identity/local-account-runtime.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import type { RegistryTrustPolicyAuthority } from '../../services/plugins/registry-trust-policy.js';
import type { ProjectMembershipService } from '../../services/projects/project-membership-service.js';
import type { ChangeAuthor } from '../../services/projects/task-change-author.js';
import { TaskGraphService } from '../../services/projects/task-graph-service.js';
import { WorktreeProvisioningService } from '../../services/projects/worktree-provisioning-service.js';
import { openRelayEnrollmentJournal } from '../../services/relay/relay-enrollment-journal.js';
import type { RuntimeSearch } from '../../services/search/runtime-search.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import { TelemetryPublisherService } from '../../services/telemetry-publisher-service.js';
import { FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION } from '../../services/usage-telemetry-inventory.js';
import { UsageTelemetryService } from '../../services/usage-telemetry-service.js';
import * as fakeGh from '../../services/work-item-providers/__tests__/fixtures/fake-gh.js';
import type { TaskFollowUpStoreHolder } from '../../services/work-item-providers/task-follow-up-store.js';
import { preToolPolicyLaunchFingerprint } from '../agents/pre-tool-policy-generation.js';
import type { EnginePrerequisitePrimingOptions } from '../bootstrap/engine-prerequisite-priming.js';
import * as background from '../bootstrap/runtime-background-tasks.js';
import { builtinStationControlServerPath } from '../bootstrap/station-control-runtime-env.js';
import { stationControlDisclosureForToken } from '../mcp/station-control-mcp-token.js';
import { installSignedStartupProvider } from './fixtures/signed-provider-startup.js';

const TEST_PORT = 31_141;
const hostedRegistryFileEnv = 'STATION_HOSTED_TENANT_REGISTRY_FILE';
const originalHostedRegistryFile = process.env[hostedRegistryFileEnv];
const hostedSkipReason =
  'Station refuses hosted startup on Windows because it has no ACL-based persistence boundary.';

async function createSchemaHome(prefix: string): Promise<string> {
  const home = mkdtempSync(join(tmpdir(), prefix));
  await ensureStationHomeSchema(home);
  return home;
}

/**
 * Save `codexBoundTools` as the operator would, before a runtime starts, so
 * the write is not a mid-test config change the runtime reloads from disk.
 */
async function saveCodexBoundToolsSetting(home: string): Promise<void> {
  const loader = new ConfigLoader({ projectHomeDir: home, watchFiles: false });
  try {
    await loader.updateAppConfig({ codexBoundTools: true });
  } finally {
    loader.dispose();
  }
}

const routeMocks = vi.hoisted(() => {
  const servicePairs: Array<{
    schedulerService: {
      countRunning: () => number;
      stop: ReturnType<typeof vi.fn>;
    };
    notificationService: { shutdown: ReturnType<typeof vi.fn> };
  }> = [];
  const taskDispatches: Array<Promise<unknown>> = [];
  let announceRoutesConfigured: () => void = () => {};
  const state = {
    servicePairs,
    taskDispatches,
    deferServerFactory: false,
    kitLifecycleReady: Promise.resolve(),
    /**
     * Resolved the moment `configureRuntimeRoutes` below is called (#1791).
     *
     * Route configuration is an event this file's own mock receives, so a
     * case that needs to observe it can await the event. Polling the call
     * count against a fixed deadline instead measured a cold boot's wall
     * time: on a loaded host the boot was still progressing when the
     * deadline expired, and the case failed with `expected "vi.fn()" to be
     * called at least once` for a runtime that had nothing wrong with it.
     */
    routesConfigured: Promise.resolve(),
    /** Re-armed per case, so a resolved promise cannot satisfy the next one. */
    armRoutesConfigured(): void {
      state.routesConfigured = new Promise<void>((resolve) => {
        announceRoutesConfigured = resolve;
      });
    },
    configureRuntimeRoutes: vi.fn((context: any) => {
      announceRoutesConfigured();
      // This crosses the same Dispatcher Interface that task routes and
      // capability bindings receive while `initializeRuntime` is still
      // constructing VoltAgent/routes. Before archive#2528's ordering repair this
      // access crashed because StationRuntime assigned the field only after
      // initializeRuntime returned.
      const dispatch = context.taskDispatcher.dispatch(
        '__cold-start-missing__',
        {},
      );
      taskDispatches.push(dispatch);
      const services = {
        schedulerService: {
          countRunning: () => 0,
          stop: vi.fn(async () => {}),
        },
        notificationService: { shutdown: vi.fn() },
        kitLifecycleReady: routeMocks.kitLifecycleReady,
      };
      servicePairs.push(services);
      return services;
    }),
  };
  state.armRoutesConfigured();
  return state;
});

vi.mock('../routes/runtime-routes.js', () => routeMocks);

// #4005: a Task dispatch's engine start resolves its Agent through Station's
// own HTTP reads, which this file's mocked routes do not serve. The dispatch
// case below observes the brief, not Agent resolution (covered by
// task-dispatch-agent-binding.routes.test.ts), so that one export answers as
// the shared fixture does; the rest of the module is real.
vi.mock('../../tools/station-control-delegation.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../tools/station-control-delegation.js')
    >();
  const { fixtureAgentStartResolver } = await import(
    '../../services/projects/__tests__/task-dispatch-test-helpers.js'
  );
  const resolve = fixtureAgentStartResolver('codex');
  return {
    ...actual,
    resolveTaskDispatchAgentStart: (input: Parameters<typeof resolve>[0]) =>
      resolve(input),
  };
});

// `config-loader.ts` is the only chokidar consumer in the tree, so this
// replaces exactly one thing: the OS handle behind `ConfigLoader`'s config
// hot-reload watcher. See the header note for the measurements.
vi.mock('chokidar', () => ({
  watch: vi.fn(() => ({
    on: vi.fn().mockReturnThis(),
    close: vi.fn(async () => {}),
  })),
}));

// The sandboxed Vitest process cannot always read its OS birth timestamp.
// Runtime homes use the lifecycle lock, so provide the test process an exact,
// deterministic ownership fingerprint without weakening production locking.
vi.mock(
  '@kontourai/station-shared/lifecycle-events',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('@kontourai/station-shared/lifecycle-events')
      >();
    return {
      ...actual,
      // The stores take the ASYNC lock since archive#2646; overriding only the sync
      // twin left this injection inert and the grants store failing with
      // `store infrastructure failure (ENOENT)`.
      acquireFileMutationLockAsync: (
        lock: string,
        options?: Parameters<typeof actual.acquireFileMutationLockAsync>[1],
      ) =>
        actual.acquireFileMutationLockAsync(lock, {
          ...options,
          birthFingerprint: () => 'runtime-cold-start-test',
        }),
    };
  },
);

vi.mock('@voltagent/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@voltagent/core')>();
  return {
    ...actual,
    // Do NOT mock `Agent` — real agent construction inside
    // `framework.createAgent(...)` remains part of the archive#208 proof.
    // #6654: VoltAgent receives no server; Station starts its own after
    // `ready`, which the server mock below records.
    VoltAgent: vi.fn().mockImplementation(function MockVoltAgent(options: any) {
      return {
        agents: options.agents,
        ready: Promise.resolve(),
        shutdown: vi.fn(async () => {}),
        registerAgent: vi.fn(),
      };
    }),
  };
});

vi.mock('../bootstrap/station-http-server.js', () => ({
  stationHttpServer: vi.fn((config: any) => {
    return {
      start: vi.fn(async () => {
        if (routeMocks.deferServerFactory) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        await config.configure(new Hono());
        return { port: 0 };
      }),
      stop: vi.fn(async () => {}),
      isRunning: vi.fn(() => true),
    };
  }),
}));

vi.mock('../../routes/operations/voice.js', () => ({
  attachVoiceWebSocket: vi.fn(),
  pinnedVoiceUpgrade: vi.fn(() => () => undefined),
}));

vi.mock('../../providers/llm/bedrock.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../providers/llm/bedrock.js')>();
  return {
    ...actual,
    // Real implementation races AWS credential-chain resolution against a 2s
    // timeout; avoid the real IMDS probe latency in CI. Keep
    // `createBedrockProvider` real — it's a lazy, non-network construction
    // used by real agent/model creation inside this test's code path.
    checkBedrockCredentials: vi.fn(async () => false),
  };
});

vi.mock('../bootstrap/runtime-startup.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../bootstrap/runtime-startup.js')>();
  return {
    ...actual,
    // Real implementation does a `fetch` to localhost:11434 with a 2s
    // AbortSignal.timeout — unreachable in CI but still adds latency waiting
    // for the timeout/connection-refused round trip on every run.
    checkOllamaAvailability: vi.fn(async () => false),
  };
});

/**
 * archive#3218. Spied, not stubbed away for convenience: the scheduled
 * store verification has one production caller, and every test of the
 * verification module itself injects both its interval and its probe. With
 * nothing asserting this call, deleting it left that whole corpus green — a
 * silently-unwired scheduler, which after archive#3219 removes the boot check
 * would leave the only detector being a user losing their history.
 *
 * The spy does not delegate. What has to hold here is the WIRING — that the
 * runtime hands over the store it opened and its own teardown list — and the
 * behaviour behind it is proven in
 * `bootstrap/__tests__/store-integrity-verification.test.ts`.
 */
const storeIntegrityVerification = vi.hoisted(() => {
  const stop = vi.fn();
  return {
    start: vi.fn(
      (_context: { timers: NodeJS.Timeout[]; databasePath: string }) => stop,
    ),
    stop,
  };
});
vi.mock('../bootstrap/store-integrity-verification.js', () => ({
  startStoreIntegrityVerification: storeIntegrityVerification.start,
}));

/** A person added Amazon Bedrock before this start; nothing adds it by itself. */
function addBedrockConnection(home: string) {
  writeFileSync(
    join(home, 'config', 'providers.json'),
    JSON.stringify([
      {
        id: 'cloud',
        type: 'bedrock',
        name: 'Amazon Bedrock',
        enabled: true,
        capabilities: ['llm'],
        config: { region: 'eu-west-1' },
      },
    ]),
  );
}

/**
 * station#1586 (item 6, fix round M2): boot fires the engine prerequisite
 * priming, and the real thing resolves the host's `claude` and SPAWNS it for
 * a version probe (plus a credentials read) — inside a suite whose whole
 * point is a hermetic cold boot, after its assertions, on whatever the dev
 * machine happens to have installed. Mocked for the same reason
 * `checkOllamaAvailability` and `checkBedrockCredentials` are above; the
 * priming's own behaviour is proven in
 * `bootstrap/__tests__/engine-prerequisite-priming.test.ts`, and the call
 * recorded here is what proves boot actually performs it.
 */
const enginePrerequisitePriming = vi.hoisted(() => ({
  calls: [] as EnginePrerequisitePrimingOptions[],
}));
vi.mock('../bootstrap/engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: (options: EnginePrerequisitePrimingOptions) => {
    enginePrerequisitePriming.calls.push(options);
    return Promise.resolve();
  },
}));

function primingCallsFor(runtime: InstanceType<typeof StationRuntime>) {
  const { enginePrerequisitePrimingAbort } = runtime as unknown as {
    enginePrerequisitePrimingAbort: AbortController;
  };
  // A fire-and-forget prime can reach the mock after its case's teardown.
  return enginePrerequisitePriming.calls.filter(
    ({ signal }) => signal === enginePrerequisitePrimingAbort.signal,
  );
}

/**
 * #1791. Boot also fires native-engine adoption, and the real thing probes
 * the host's PATH for `claude`/`codex`/`muse` (`which` per candidate, on a
 * `[0, 10s, 30s, 90s]` retry schedule) and then WRITES whatever it found into
 * this home's agent registry. Both halves are wrong for a hermetic cold-boot
 * regression:
 *
 *  - the write makes what `initializeRuntimeAgents` finds depend on which
 *    CLIs the dev machine happens to have installed; and
 *  - the window is fire-and-forget and outlives the case that opened it.
 *    `shutdown()` aborts its signal, which ends the retry schedule, but does
 *    not await the promise — so a probe or registry write already running
 *    continues after `afterEach` has removed the home under it. On a loaded
 *    host this file logged exactly that: `Native engine adoption failed
 *    {"engine":"codex"} STATION_HOME_RESET_REQUIRED` and an `ENOENT: rename`
 *    out of `materializeStationAgent`, minutes into the run, attributed to
 *    whichever case happened to be executing.
 *
 * Recorded rather than deleted, for the same reason as the priming above:
 * the call is what proves a cold boot performs the adoption at all, and the
 * behaviour behind it is proven in
 * `bootstrap/__tests__/native-engine-adoption.test.ts`.
 */
const nativeEngineAdoption = vi.hoisted(() => ({
  calls: [] as Array<{ signal?: AbortSignal }>,
  /**
   * Per-case override for the window's own promise (station#1815 round-4).
   *
   * The default settles immediately, which is what every case but the boot
   * one wants. The boot case needs it PENDING, because the seam it pins —
   * the runtime retaining that promise rather than discarding it — is
   * invisible against a promise that is already resolved.
   */
  result: undefined as Promise<{ outcomes: object }> | undefined,
  adoptDetectedNativeEngines: (options: { signal?: AbortSignal }) => {
    nativeEngineAdoption.calls.push(options);
    return nativeEngineAdoption.result ?? Promise.resolve({ outcomes: {} });
  },
}));
vi.mock('../bootstrap/native-engine-adoption.js', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../bootstrap/native-engine-adoption.js')
    >();
  return {
    ...actual,
    adoptDetectedNativeEngines: (options: { signal?: AbortSignal }) =>
      nativeEngineAdoption.adoptDetectedNativeEngines(options),
  };
});

const { StationRuntime } = await import('../bootstrap/station-runtime.js');
const { BedrockAdapter } = await import(
  '../../providers/adapters/bedrock-adapter.js'
);
const { ClaudeAdapter } = await import(
  '../../providers/adapters/claude-adapter.js'
);
const { BedrockModelCatalog } = await import(
  '../../providers/llm/bedrock-models.js'
);
const { OllamaLLMProvider } = await import(
  '../../providers/llm/ollama-provider.js'
);
const { checkBedrockCredentials } = await import(
  '../../providers/llm/bedrock.js'
);
const { stationHttpServer } = await import(
  '../bootstrap/station-http-server.js'
);
const { attachVoiceWebSocket } = await import(
  '../../routes/operations/voice.js'
);

/**
 * The credential-free WebSocket listeners must receive the server's own UI
 * origin set; without it every browser upgrade on loopback is refused.
 */
function stationBrowserOriginsFor(port: number) {
  return {
    browserOrigins: expect.objectContaining({
      admits: expect.any(Function),
      configured: expect.arrayContaining([
        `http://127.0.0.1:${port}`,
        `http://localhost:${port}`,
        'tauri://localhost',
      ]),
    }),
  };
}

const MCPManager = await import('../mcp/mcp-manager.js');

/**
 * Wait for the boot under test to reach route configuration (#1791).
 *
 * Deliberately not `vi.waitFor`: a fixed deadline polled against a call
 * count is a measurement of the host, not of the runtime, and this file
 * cold-boots a real `StationRuntime` — SQLite schema, skills discovery,
 * provider seeding and agent construction — before routes are configured.
 * Under load that boot legitimately takes longer than any deadline worth
 * writing, and the case then failed while the runtime was still making
 * progress. `configureRuntimeRoutes` is this file's own mock, so the event
 * is directly observable and needs no budget at all.
 *
 * The race against the initialization keeps a boot that FAILS before route
 * configuration reporting its own error, instead of parking on a promise
 * that will never resolve until the suite's hang cap.
 */
async function awaitRouteConfiguration(
  initialization: Promise<unknown>,
): Promise<void> {
  // Captured before the wait, deliberately. `configureRuntimeRoutes`'s
  // `mockClear()` shares a teardown block with the deferred's re-arm, so an
  // absolute `toHaveBeenCalled()` would be satisfied by the very stale state
  // it is meant to catch — both survive the same skipped reset. A delta
  // cannot be.
  const callsBeforeWait = routeMocks.configureRuntimeRoutes.mock.calls.length;
  const reachedRoutes = await Promise.race([
    routeMocks.routesConfigured.then(() => true),
    initialization.then(
      () => false,
      () => false,
    ),
  ]);
  if (reachedRoutes) {
    // The deferred is a signal standing in for an event; assert the event
    // too, so a deferred left resolved by a previous case can only ever
    // produce a failure here, never a silent pass in everything after it.
    expect(
      routeMocks.configureRuntimeRoutes.mock.calls.length,
      'route configuration was signalled without this boot configuring routes',
    ).toBeGreaterThan(callsBeforeWait);
    return;
  }
  // A boot that rejects here reports its own error. One that settled to a
  // value reports that value — including a caller that folded its rejection
  // into one, as the Kit-failure case below does, so the message is never
  // just "something ended early".
  const outcome = await initialization;
  throw new Error(
    `initialize() settled before route services were configured: ${String(outcome)}`,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// archive#1019: these cases cold-boot a real StationRuntime (route services, servers,
// terminal/voice seams) — under parallel vitest workers or a sibling agent
// session on the same host, real spawns starve the 5s default budget and this
// file becomes the dominant source of red local gate runs. 30s is a cap on
// hangs, not an expectation; each case normally finishes well under 5s.
describe('StationRuntime.initialize() — cold boot with a custom agent (#208)', {
  timeout: 30_000,
}, () => {
  let home: string;
  let runtime: InstanceType<typeof StationRuntime> | undefined;
  let releaseKitDiscovery: (() => void) | undefined;
  // Created before the afterEach below, so its directories are removed after
  // that hook has shut the runtime down (after-hooks run in reverse order).
  const makeTempDir = trackTempDirs();

  afterEach(async () => {
    releaseKitDiscovery?.();
    releaseKitDiscovery = undefined;
    try {
      if (runtime) {
        await runtime.shutdown();
      }
    } finally {
      // Unconditional, because `shutdown()` REJECTS whenever
      // `shutdownAfterConfigurationDrain` collects a failure — and #1814's
      // 100ms search-reader terminate grace makes that a load-dependent
      // event, not a rare one. Reset that a throwing teardown skipped is
      // how one slow case fails an innocent later one: a `routesConfigured`
      // left resolved lets `awaitRouteConfiguration` return before the next
      // case's routes exist, and an uncleared `nativeEngineAdoption.calls`
      // fails the priming case's `toHaveLength(1)` against a case that did
      // nothing wrong. That misattribution is the whole subject of #1791.
      runtime = undefined;
      storeIntegrityVerification.start.mockClear();
      storeIntegrityVerification.stop.mockClear();
      enginePrerequisitePriming.calls.length = 0;
      routeMocks.configureRuntimeRoutes.mockClear();
      routeMocks.servicePairs.length = 0;
      routeMocks.taskDispatches.length = 0;
      routeMocks.deferServerFactory = false;
      routeMocks.kitLifecycleReady = Promise.resolve();
      routeMocks.armRoutesConfigured();
      nativeEngineAdoption.calls.length = 0;
      nativeEngineAdoption.result = undefined;
      if (originalHostedRegistryFile === undefined)
        delete process.env[hostedRegistryFileEnv];
      else process.env[hostedRegistryFileEnv] = originalHostedRegistryFile;
      // Last, because it is the only statement here that can throw and so
      // the only one that could skip the rest. `rmSync(force: true)`
      // suppresses ENOENT, not EBUSY/EPERM/ENOTEMPTY, and the realistic
      // trigger is #1814's own condition: a search reader still winding
      // down is a live writer under the directory being removed. Every
      // reset above is non-throwing, so the order costs nothing. Belt and
      // braces — `awaitRouteConfiguration`'s call-count delta already turns
      // a skipped re-arm into a loud failure rather than a vacuous pass.
      if (home) {
        rmDirSyncRetrying(home);
      }
    }
  });

  async function startBoundCodex(
    adapter: {
      processFactory: () => FakeCodexProcess;
      startSession(input: ProviderSessionStartInput): Promise<unknown>;
    },
    threadId: string,
  ) {
    const child = new FakeCodexProcess();
    adapter.processFactory = () => child;
    const write = child.stdin._write.bind(child.stdin);
    child.stdin._write = (chunk, encoding, callback) => {
      write(chunk, encoding, callback);
      child.emit('wire-write');
    };
    const wire = async (method: string): Promise<any> => {
      for (;;) {
        const found = child.stdin.lines
          .map((line: string) => JSON.parse(line))
          .find((line: any) => line.method === method);
        if (found) return found;
        await new Promise<void>((resolve) => child.once('wire-write', resolve));
      }
    };
    const promise = adapter.startSession({
      provider: 'codex',
      threadId,
      cwd: home,
      agent: { slug: 'bound-test' },
      metadata: {
        // As every Station start carries it: without it the launch cannot
        // be read again, the session starts unbound, and every call is
        // refused as replaced rather than by the delegation's own policy.
        agentSlug: 'bound-test',
        delegation: {
          mode: 'isolated-child',
          depth: 1,
          maxDepth: 2,
          parentAgentSlug: 'parent',
          rootAgentSlug: 'root',
          blockedTools: ['station-browser_browser_status'],
        },
      },
    });
    const initialize = await wire('initialize');
    await emit(child, { id: initialize.id, result: { userAgent: 'test' } });
    const thread = await wire('thread/start');
    await emit(child, {
      id: thread.id,
      result: { thread: { id: `native-${threadId}` } },
    });
    await promise;
    return { child, params: thread.params };
  }

  it('keeps Codex tools off by default and applies runtime policy before dispatch', async () => {
    home = await createSchemaHome('station-codex-bound-runtime-');
    const agentDir = join(home, 'agents', 'bound-test');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'agent.json'),
      JSON.stringify({
        name: 'Bound Test',
        prompt: 'Test agent.',
        model: 'anthropic.test-model',
      }),
    );
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    let subject = runtime as any;
    let adapter = subject.codexAdapter;
    const { params: off } = await startBoundCodex(adapter, 'preview-off');
    expect(off.dynamicTools).toBeUndefined();
    await adapter.stopSession('preview-off');
    await runtime.shutdown();
    // Off by default; the setting that replaced the preview turns it on for
    // Sessions started after it is saved.
    await saveCodexBoundToolsSetting(home);
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    subject = runtime as any;
    adapter = subject.codexAdapter;
    const policy = vi.spyOn(subject, 'resolveExternalPreToolPolicy');
    const dispatch = vi.spyOn(subject, 'codexToolDispatch');
    const { child, params: enabled } = await startBoundCodex(
      adapter,
      'preview-on',
    );
    expect(
      enabled.dynamicTools.some((tool: any) => tool.name === 'browser_status'),
    ).toBe(true);
    expect(policy).toHaveBeenCalled();
    await expect(policy.mock.results[0].value).resolves.toBeDefined();
    const turn = adapter.sendTurn({ threadId: 'preview-on', input: 'go' });
    await flushIo();
    await emit(child, { id: '3', result: { turn: { id: 'turn' } } });
    await withTimeout(turn, 'runtime turn');
    await emit(child, {
      id: 51,
      method: 'item/tool/call',
      params: {
        threadId: 'native-preview-on',
        turnId: 'turn',
        callId: 'call',
        tool: 'browser_status',
        arguments: {},
      },
    });
    await waitFor(() => repliesTo(child, 51)[0], 'policy denial');
    expect(repliesTo(child, 51)[0].error.message).toBe('Bound tool refused');
    expect(dispatch).not.toHaveBeenCalled();
    await adapter.stopSession('preview-on');
  });

  it('keeps Codex tools off on a hosted runtime', async ({ skip }) => {
    skip(process.platform === 'win32', hostedSkipReason);
    home = await createSchemaHome('station-codex-bound-hosted-');
    const registryPath = join(home, 'hosted-tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.station.test' }],
      }),
    );
    process.env[hostedRegistryFileEnv] = registryPath;
    // A hosted runtime never offers the bound channel, whatever the setting.
    await saveCodexBoundToolsSetting(home);
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    const hosted = runtime as any;
    expect(hosted.codexBoundToolsEnabled()).toBe(false);
    const { params } = await startBoundCodex(hosted.codexAdapter, 'hosted');
    expect(params.dynamicTools).toBeUndefined();
    await hosted.codexAdapter.stopSession('hosted');
  });

  it('offers the Copilot SDK engine on a personal runtime and never on a hosted one', async () => {
    home = await createSchemaHome('station-copilot-sdk-runtime-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    const subject = runtime as any;
    const adapter = subject.copilotSdkAdapter;
    const adoption = await waitFor(
      () => nativeEngineAdoption.calls.at(-1) as any,
      'native adoption window',
    );
    const candidate = adoption.previewCandidates.find(
      (entry: { id: string }) => entry.id === 'copilot-sdk',
    );
    expect(candidate.cli).toBe('copilot');
    // A personal runtime offers it, so native adoption may take it.
    expect(adapter.available()).toBe(true);
    expect(candidate.allowed()).toBe(true);
  });

  it('never offers the Copilot SDK engine on a hosted runtime', async ({
    skip,
  }) => {
    skip(process.platform === 'win32', hostedSkipReason);
    home = await createSchemaHome('station-copilot-sdk-hosted-');
    const registryPath = join(home, 'hosted-tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: 1,
        tenants: [{ id: 'alpha', authority: 'alpha.station.test' }],
      }),
    );
    process.env[hostedRegistryFileEnv] = registryPath;
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    const hosted = runtime as any;
    expect(hosted.copilotSdkAdapter.available()).toBe(false);
    await expect(
      hosted.copilotSdkAdapter.startSession({
        threadId: 'copilot-hosted',
        provider: 'copilot-sdk',
        cwd: home,
      }),
    ).rejects.toMatchObject({ code: 'engine_not_offered' });
  });

  it('codex tool families: a qualified Codex header credential starts at the family index', async () => {
    home = await createSchemaHome('station-codex-tool-families-');
    routeMocks.armRoutesConfigured();
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    await routeMocks.routesConfigured;
    const subject = runtime as any;
    const adapter = subject.codexAdapter;
    // The version gate has its own tests; here the binary qualifies.
    const probe = vi
      .spyOn(adapter.toolFamilyQualification, 'admitted')
      .mockResolvedValue(true);
    let child = new FakeCodexProcess();
    adapter.processFactory = () => child;
    const start = async (threadId: string) => {
      child = new FakeCodexProcess();
      const promise = adapter.startSession({
        provider: 'codex',
        threadId,
        cwd: home,
        agent: {
          toolServers: [
            {
              id: 'station-control',
              displayName: 'Station Control',
              transport: 'stdio',
              command: process.execPath,
              args: [builtinStationControlServerPath()],
            },
          ],
        },
      });
      const wire = (method: string) =>
        waitFor(
          () =>
            child.stdin.lines
              .map((line: string) => JSON.parse(line))
              .find((line: any) => line.method === method),
          method,
        );
      const initialize = await wire('initialize');
      await emit(child, { id: initialize.id, result: { userAgent: 'test' } });
      const thread = await wire('thread/start');
      await emit(child, {
        id: thread.id,
        result: { thread: { id: `native-${threadId}` } },
      });
      await withTimeout(promise, 'families start');
      const token = thread.params.config[
        'mcp_servers.station-control.http_headers'
      ].Authorization.replace('Bearer ', '');
      return { config: thread.params.config, token };
    };
    // The fixture owns these adapter Sessions, so stop them before returning.
    const stopAll = async () => {
      for (const id of ['families-on'])
        await adapter.stopSession(id).catch(() => undefined);
      await new Promise((resolve) => setImmediate(resolve));
    };
    try {
      const on = await start('families-on');
      expect(probe).toHaveBeenCalled();
      expect(on.config).toMatchObject({
        'features.mcp_tool_list_changed': true,
      });
      // The runtime's own mint made this credential start at the index.
      expect(stationControlDisclosureForToken(on.token)?.has('Agents')).toBe(
        false,
      );
      // The composed session resolver asks the same admission question for
      // the instructions' families line.
      const instructions = async () => {
        const resolved =
          await subject.orchestrationService.options.resolveSessionAgent({
            provider: 'codex',
            threadId: 'families-resolve',
            cwd: home,
            metadata: { agentSlug: 'station' },
          });
        return (
          resolved.metadata?.capabilityDelivery?.stationInstructions
            ?.firstTurnText ?? ''
        );
      };
      const withFamilies = await instructions();
      expect(withFamilies).toContain('delegate_task');
      expect(withFamilies).toContain('list_tool_families');
      const disclosure = stationControlDisclosureForToken(on.token);
      expect(disclosure?.load('Agents')).toBe(true);
      expect(disclosure?.has('Agents')).toBe(true);
    } finally {
      await stopAll();
    }
  });

  // The owner's Station, 2026-11-21: a Codex turn's Station tool calls were
  // refused after an `Agents reloaded` nobody caused. Real runtime, real
  // ConfigLoader on a real home, real Codex adapter over a fake process:
  // each reload Station causes by itself lands while a turn runs with a tool
  // call pending, and none may move the session's launch fingerprint.
  it('a reload Station causes by itself leaves a running Codex session, its fingerprint and its tools alone', async () => {
    home = await createSchemaHome('station-codex-no-person-reload-');
    const agentDir = join(home, 'agents', 'station');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'agent.json'),
      JSON.stringify({
        name: 'Reload Test',
        prompt: 'Test agent.',
        model: 'anthropic.test-model',
        tools: { mcpServers: ['github'] },
      }),
    );
    const githubDir = join(home, 'integrations', 'github');
    mkdirSync(githubDir, { recursive: true });
    writeFileSync(
      join(githubDir, 'integration.json'),
      JSON.stringify({
        id: 'github',
        kind: 'mcp',
        displayName: 'GitHub',
        transport: 'stdio',
        command: 'gh-mcp',
        args: ['--stdio'],
        disabledTools: ['delete_repo'],
        probe: {
          ok: true,
          toolCount: 2,
          toolNames: ['list', 'delete_repo'],
          tools: [],
          checkedAt: '2026-11-21T18:50:00.000Z',
        },
      }),
    );
    await saveCodexBoundToolsSetting(home);
    routeMocks.armRoutesConfigured();
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await runtime.initialize();
    await routeMocks.routesConfigured;
    const subject = runtime as any;
    const adapter = subject.codexAdapter;
    const child = new FakeCodexProcess();
    const spawned = vi.fn(() => child);
    adapter.processFactory = spawned;
    const write = child.stdin._write.bind(child.stdin);
    child.stdin._write = (chunk: any, encoding: any, callback: any) => {
      write(chunk, encoding, callback);
      child.emit('wire-write');
    };
    // Event-driven: the start resolves its policy (real config reads)
    // before it writes `thread/start`, longer than a fixed poll allows.
    const wire = async (method: string): Promise<any> => {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const found = child.stdin.lines
          .map((line: string) => JSON.parse(line))
          .find((line: any) => line.method === method);
        if (found) return found;
        if (Date.now() > deadline)
          throw new Error(
            `Never observed: ${method}; wire: ${child.stdin.lines.join(' | ').slice(0, 3000)}`,
          );
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 50);
          child.once('wire-write', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    };
    const threadId = 'no-person-reload';
    const base = {
      provider: 'codex' as const,
      threadId,
      cwd: home,
      metadata: { agentSlug: 'station', conversationId: threadId },
    };
    const input = {
      ...base,
      agent: await subject.orchestrationService.resolveLaunchAgent(base),
    };
    expect(
      input.agent.toolServers.map((server: any) => server.id).sort(),
    ).toEqual(expect.arrayContaining(['github', 'station-control']));
    const started = adapter.startSession(input);
    await emit(child, {
      id: (await wire('initialize')).id,
      result: { userAgent: 'test' },
    });
    await emit(child, {
      id: (await wire('config/read')).id,
      result: { config: { mcp_servers: {} } },
    });
    await emit(child, {
      id: (await wire('thread/start')).id,
      result: { thread: { id: `native-${threadId}` } },
    });
    await withTimeout(started, 'reload start');
    const record = adapter.transport.sessions.get(threadId);
    const fingerprint = async () => {
      const read = await subject.readExternalSessionLaunch(input);
      expect(read.state).toBe('read');
      return preToolPolicyLaunchFingerprint(read);
    };
    const bound = await fingerprint();
    // The turn starts and stays open: no `turn/completed` in this test.
    const turn = adapter.sendTurn({ threadId, input: 'go' });
    await emit(child, {
      id: (await wire('turn/start')).id,
      result: { turn: { id: 'turn-a' } },
    });
    await withTimeout(turn, 'reload turn');
    let callId = 0;
    const toolCall = async (tool = 'browser_status') => {
      callId += 1;
      await emit(child, {
        id: 100 + callId,
        method: 'item/tool/call',
        params: {
          threadId: `native-${threadId}`,
          turnId: 'turn-a',
          callId: `call-${callId}`,
          tool,
          arguments: {},
        },
      });
      return 100 + callId;
    };
    // A call left pending at its approval while every reload lands.
    const pendingCall = await toolCall();
    // Station's orchestration consumes the adapter's events; the adapter's
    // own approval table shows the call waiting for a person.
    const approvals = () => record.boundToolApprovals?.size ?? 0;
    await waitFor(() => approvals() === 1 || undefined, 'pending approval');
    const reload = vi.spyOn(subject, 'reloadConfigurationFromDisk');
    const loadAgent = vi.spyOn(subject.configLoader, 'loadAgent');
    const decide = () =>
      record.launchPolicy(
        { toolName: 'mcp__github__list', toolCallId: 'x', toolArgs: {} },
        { agentSlug: 'station', conversationId: threadId },
        { interaction: 'external' },
      );
    const assertUntouched = async (trigger: string) => {
      const reads = loadAgent.mock.calls.length;
      const decision = await decide();
      // The evaluator re-read the launch inputs under the moved revision.
      expect(loadAgent.mock.calls.length, trigger).toBeGreaterThan(reads);
      expect(decision.behavior, trigger).not.toBe('deny');
      expect(await fingerprint(), trigger).toBe(bound);
      expect(await subject.preToolPolicyGenerations.replaced(threadId)).toBe(
        false,
      );
      expect(adapter.transport.sessions.get(threadId), trigger).toBe(record);
      expect(record.stopped, trigger).toBeFalsy();
    };
    try {
      // (a) The MCP service's probe write: same tools, a new `checkedAt`,
      // through the same writer, then the watcher's reload.
      const revisionBefore = subject.agentConfigurationRevision;
      await subject.configLoader.updateIntegration(
        'github',
        (current: any) => ({
          ...current,
          probe: {
            ok: true,
            toolCount: 2,
            toolNames: ['delete_repo', 'list'],
            tools: [],
            checkedAt: '2026-11-21T18:57:22.000Z',
          },
        }),
      );
      expect(
        (await subject.configLoader.loadIntegration('github')).probe.checkedAt,
      ).toBe('2026-11-21T18:57:22.000Z');
      await subject.reloadAgents();
      expect(subject.agentConfigurationRevision).toBeGreaterThan(
        revisionBefore,
      );
      await assertUntouched('probe write');
      // (b) Another session's tools create an unrelated Agent on disk; the
      // watcher reloads every Agent.
      const otherDir = join(home, 'agents', 'other-agent');
      mkdirSync(otherDir, { recursive: true });
      writeFileSync(
        join(otherDir, 'agent.json'),
        JSON.stringify({ name: 'Other', prompt: 'Something else.' }),
      );
      await subject.reloadAgents();
      // The real reload ran and read the new Agent from disk.
      expect(subject.agentMetadataMap.has('other-agent')).toBe(true);
      await assertUntouched('unrelated agent');
      // (c) A connection refresh that changes no launch input, then the
      // reconciliation rail's full reload.
      await subject.providerService.saveProviderConnection({
        id: 'unrelated-llm',
        type: 'openai-compat',
        name: 'Unrelated',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'https://llm.example/v1', apiKey: 'key' },
      });
      await expect(subject.reconcileAgentConfigurationSources()).resolves.toBe(
        true,
      );
      await assertUntouched('reconciliation');
      expect(reload).toHaveBeenCalledTimes(3);
      // The pending call and a new one still go to the person, not refused.
      const second = await toolCall();
      await waitFor(() => approvals() === 2 || undefined, 'second approval');
      expect(repliesTo(child, pendingCall)).toEqual([]);
      expect(repliesTo(child, second)).toEqual([]);
      expect(spawned).toHaveBeenCalledOnce();
      // Chosen: a probe that finds a genuinely new tool IS a different
      // launch when the session was given the server's tool list (here,
      // because a tool is disabled by name), so it replaces the session, and
      // the engine is told why as the tool's result.
      await subject.configLoader.updateIntegration(
        'github',
        (current: any) => ({
          ...current,
          probe: {
            ...current.probe,
            toolNames: ['list', 'delete_repo', 'merge'],
          },
        }),
      );
      await subject.reloadAgents();
      expect(await fingerprint()).not.toBe(bound);
      expect(await decide()).toMatchObject({ behavior: 'deny' });
      // A Station Control catalog tool, as in the incident.
      const refused = await toolCall('list_wake_ups');
      const reply = await waitFor(() => repliesTo(child, refused)[0], 'reply');
      expect(reply.result.success).toBe(false);
      expect(reply.result.contentItems[0].text).toContain(
        "this agent's configuration changed after this session started",
      );
    } finally {
      await adapter.stopSession(threadId).catch(() => undefined);
    }
  });

  it('rejects an incompatible home before EventStore can create SQLite state', () => {
    home = mkdtempSync(join(tmpdir(), 'station-coldstart-incompatible-'));
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(join(home, 'config', 'app.json'), '{}');

    expect(
      () => new StationRuntime({ projectHomeDir: home, port: TEST_PORT }),
    ).toThrow(/STATION_HOME_RESET_REQUIRED/);
    expect(existsSync(join(home, 'monitoring'))).toBe(false);
    expect(existsSync(join(home, 'config', 'agent-registry.json'))).toBe(false);
  });

  // #4507: a restarted Station finishes Task worktree finalizations the
  // previous process deferred, but only once the sweep that reaps that
  // process's detached engines has settled.
  it('retries deferred Task worktree finalizations at startup, after the orphan engine sweep', async () => {
    home = await createSchemaHome('station-task-worktree-startup-');
    const retry = vi
      .spyOn(
        TaskGraphService.prototype,
        'retryDeferredTaskWorktreeFinalizations',
      )
      .mockResolvedValue(undefined);
    try {
      let settleSweep!: () => void;
      const orphanEngineSweep = new Promise<void>((resolve) => {
        settleSweep = resolve;
      });
      runtime = new StationRuntime({
        projectHomeDir: home,
        port: TEST_PORT,
        host: '127.0.0.1',
        orphanEngineSweep,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(retry).not.toHaveBeenCalled();

      settleSweep();
      await vi.waitFor(() => expect(retry).toHaveBeenCalledTimes(1));
    } finally {
      retry.mockRestore();
    }
  });

  // A history's entry names its Station, so settling needs the identity. The
  // stale claims do not, and must not wait for it or fall with it.
  it('settles the history of the Tasks once Station has read its identity', async () => {
    home = await createSchemaHome('station-task-history-startup-');
    const settle = vi.spyOn(
      TaskGraphService.prototype,
      'settleRecordedChanges',
    );
    const reconcile = vi.spyOn(
      TaskGraphService.prototype,
      'reconcileStaleAssignmentClaims',
    );
    try {
      runtime = new StationRuntime({
        projectHomeDir: home,
        port: TEST_PORT,
        host: '127.0.0.1',
      });
      await vi.waitFor(() => expect(reconcile).toHaveBeenCalledTimes(1));
      expect(settle).not.toHaveBeenCalled();
      await runtime.initialize();
      expect(settle).toHaveBeenCalledTimes(1);
      await expect(settle.mock.results[0]!.value).resolves.toBeUndefined();
    } finally {
      settle.mockRestore();
      reconcile.mockRestore();
    }
  });

  it('joins deferred Task worktree retries before stopping orchestration and claim updates before closing the home', async () => {
    home = await createSchemaHome('station-task-writer-shutdown-');
    const finalization = deferred<void>();
    const retries = vi
      .spyOn(
        TaskGraphService.prototype,
        'retryDeferredTaskWorktreeFinalizations',
      )
      .mockReturnValue(finalization.promise);
    const release = deferred<void>();
    const reconcile = deferred<{ releasedSubjects: string[] }>();
    const releaseClaim = vi
      .spyOn(TaskGraphService.prototype, 'releaseClaimForSession')
      .mockReturnValue(release.promise);
    const reconcileClaims = vi
      .spyOn(TaskGraphService.prototype, 'reconcileStaleAssignmentClaims')
      .mockReturnValue(reconcile.promise);
    runtime = new StationRuntime({ projectHomeDir: home, port: TEST_PORT });
    const { eventBus } = runtime;
    const emitExit = (sessionId: string) =>
      eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
        event: { method: 'session.exited', sessionId, reason: 'ended' },
      });
    const stop = vi.fn(async () => emitExit('during-shutdown'));
    const subject = runtime as unknown as {
      orchestrationService: {
        shutdown: typeof stop;
      };
      orchestrationEventStore: EventStore;
    };
    subject.orchestrationService = { shutdown: stop };
    const outbox = subject.orchestrationEventStore.operationalEventReader();

    try {
      emitExit('before-shutdown');
      await vi.waitFor(() => expect(retries).toHaveBeenCalled());
      const shutdown = runtime.shutdown();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(stop).not.toHaveBeenCalled();

      finalization.resolve();
      await vi.waitFor(() =>
        expect(releaseClaim).toHaveBeenCalledWith('during-shutdown', 'ended'),
      );
      expect(reconcileClaims).toHaveBeenCalledTimes(1);
      expect(outbox.readAfter().kind).toBe('available');
      expect(() => acquireStationHomeMaintenanceLease(home)).toThrow(
        StationHomeActiveError,
      );

      release.resolve();
      // The startup sweep is a separate writer and still has custody.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outbox.readAfter().kind).toBe('available');
      reconcile.resolve({ releasedSubjects: [] });
      await shutdown;
      const maintenance = acquireStationHomeMaintenanceLease(home);
      maintenance.release();
      emitExit('after-shutdown');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(releaseClaim).toHaveBeenCalledTimes(2);
    } finally {
      finalization.resolve();
      release.resolve();
      reconcile.resolve({ releasedSubjects: [] });
      await runtime.shutdown();
      retries.mockRestore();
      releaseClaim.mockRestore();
      reconcileClaims.mockRestore();
    }
  });

  it('settles the real worktree of a terminal Session published during orchestration shutdown', async () => {
    home = await createSchemaHome('station-late-session-exit-');
    const repo = makeTempDir('station-late-session-exit-repo-');
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, windowsHide: true });
    git('init', '-q');
    git(
      '-c',
      'user.name=Station Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--allow-empty',
      '-qm',
      'initial',
    );
    const sessionId = 'claude:late-terminal';
    const metadata = await new WorktreeProvisioningService().provision({
      repoPath: repo,
      threadId: sessionId,
      providerKind: 'claude',
      isolation: { mode: 'worktree', policy: { preserveOnFailure: false } },
    });
    if (!metadata) throw new Error('Expected a provisioned Session worktree');
    expect(existsSync(metadata.path)).toBe(true);

    runtime = new StationRuntime({ projectHomeDir: home, port: TEST_PORT });
    await runtime.initialize();
    const subject = runtime as unknown as {
      orchestrationService: {
        shutdown(): Promise<void>;
        projectAndPublishEvent(event: CanonicalRuntimeEvent): boolean;
        stopEventConsumption(): void;
      };
      orchestrationEventStore: EventStore;
      sessionExitFinalizations: Set<Promise<void>>;
    };
    const orchestra = subject.orchestrationService;
    const store = subject.orchestrationEventStore;
    const base = {
      provider: 'claude' as const,
      threadId: sessionId,
      sessionId,
      createdAt: new Date().toISOString(),
    };
    orchestra.projectAndPublishEvent({
      ...base,
      eventId: 'late-worktree-start',
      method: 'session.started',
      metadata: { userId: 'human:local:operator', worktree: metadata },
    });
    expect(store.listEventPayloads(sessionId, ['session.started'])).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ worktree: metadata }),
      }),
    ]);
    // Git for Windows prints forward slashes even for a native drive path.
    const topLevel = git('rev-parse', '--show-toplevel').toString().trim();
    expect(normalize(topLevel)).toBe(metadata.repoPath);
    const stopConsumption = orchestra.stopEventConsumption.bind(orchestra);
    const stopped = vi
      .spyOn(orchestra, 'stopEventConsumption')
      .mockImplementationOnce(() => {
        stopConsumption();
        orchestra.projectAndPublishEvent({
          ...base,
          eventId: 'late-worktree-exit',
          method: 'session.exited',
          exitCode: 0,
          reason: 'process_exit',
        });
      });
    const entered = deferred<void>();
    const finish = deferred<void>();
    const finalizeOriginal = WorktreeProvisioningService.prototype.finalize;
    const finalize = vi
      .spyOn(WorktreeProvisioningService.prototype, 'finalize')
      .mockImplementation(async function (
        this: WorktreeProvisioningService,
        input,
      ) {
        entered.resolve();
        await finish.promise;
        return finalizeOriginal.call(this, input);
      });

    try {
      const shutdown = runtime.shutdown();
      const state = await Promise.race([
        entered.promise.then(() => 'finalizing'),
        shutdown.then(() => 'closed'),
      ]);
      expect(state).toBe('finalizing');
      expect(stopped).toHaveBeenCalledTimes(1);
      expect(store.listEventPayloads(sessionId, ['session.exited'])).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ eventId: 'late-worktree-exit' }),
        ]),
      );
      expect(() => acquireStationHomeMaintenanceLease(home)).toThrow(
        StationHomeActiveError,
      );
      expect(existsSync(metadata.path)).toBe(true);

      const pending = [...subject.sessionExitFinalizations];
      expect(pending).toHaveLength(1);
      finish.resolve();
      try {
        await shutdown;
      } catch (error) {
        // Real Git can outlast the shared shutdown budget. Only that deadline
        // may leave the home open until the same finalizer finishes.
        if (!(error instanceof AggregateError)) throw error;
        expect(error.errors).toEqual([
          new Error(
            'Station shutdown timed out waiting for Session exit finalizations; the Station home lease remains held.',
          ),
        ]);
        expect(() => acquireStationHomeMaintenanceLease(home)).toThrow(
          StationHomeActiveError,
        );
        await Promise.all(pending);
        await runtime.shutdown();
      }
      expect(existsSync(metadata.path)).toBe(false);
      const maintenance = acquireStationHomeMaintenanceLease(home);
      const reopened = new EventStore(getOrchestrationDatabasePath(home));
      try {
        expect(
          reopened.worktreeOutputSettlementStore().read(sessionId)?.record,
        ).toMatchObject({
          outcome: 'cleaned-up-without-decision',
          state: 'settled',
        });
      } finally {
        reopened.close();
        maintenance.release();
      }
    } finally {
      finish.resolve();
      await runtime.shutdown();
      finalize.mockRestore();
      stopped.mockRestore();
    }
  });

  it('retains the live EventStore and home lease when startup claim reconciliation exceeds the drain deadline', async () => {
    home = await createSchemaHome('station-task-writer-timeout-');
    const reconcile = deferred<{ releasedSubjects: string[] }>();
    const sweep = deferred<void>();
    const reconcileClaims = vi
      .spyOn(TaskGraphService.prototype, 'reconcileStaleAssignmentClaims')
      .mockReturnValue(reconcile.promise);
    const retryWorktrees = vi
      .spyOn(
        TaskGraphService.prototype,
        'retryDeferredTaskWorktreeFinalizations',
      )
      .mockResolvedValue(undefined);
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      orphanEngineSweep: sweep.promise,
    });
    const subject = runtime as unknown as {
      agentConfigurationShutdownDrainGraceMs: number;
      orchestrationEventStore: EventStore;
    };
    subject.agentConfigurationShutdownDrainGraceMs = 20;
    const outbox = subject.orchestrationEventStore.operationalEventReader();

    try {
      await vi.waitFor(() => expect(reconcileClaims).toHaveBeenCalledTimes(1));
      await expect(runtime.shutdown()).rejects.toMatchObject({
        errors: expect.arrayContaining([
          expect.objectContaining({
            message: expect.stringContaining(
              'waiting for assignment claim updates',
            ),
          }),
        ]),
      });
      expect(outbox.readAfter().kind).toBe('available');
      expect(() => acquireStationHomeMaintenanceLease(home)).toThrow(
        StationHomeActiveError,
      );

      sweep.resolve();
      reconcile.resolve({ releasedSubjects: [] });
      await runtime.shutdown();
      const maintenance = acquireStationHomeMaintenanceLease(home);
      maintenance.release();
      expect(retryWorktrees).not.toHaveBeenCalled();
    } finally {
      sweep.resolve();
      reconcile.resolve({ releasedSubjects: [] });
      await runtime.shutdown();
      reconcileClaims.mockRestore();
      retryWorktrees.mockRestore();
    }
  });

  it('fences a late generated conversation title before closing the EventStore', async () => {
    home = await createSchemaHome('station-title-writer-shutdown-');
    const result = deferred<string>();
    const generate = vi
      .spyOn(chatTitleGeneration, 'generateConversationTitle')
      .mockReturnValue(result.promise);
    runtime = new StationRuntime({ projectHomeDir: home, port: TEST_PORT });
    const subject = runtime as unknown as {
      appConfig: { titleModel?: string };
      orchestrationEventStore: EventStore;
      orchestrationService: {
        sessionRecordedOwnerId(threadId: string): string | undefined;
        shutdown(): Promise<void>;
      };
    };
    subject.appConfig = {
      ...subject.appConfig,
      titleModel: 'test-title-model',
    };
    const store = subject.orchestrationEventStore;
    // Orchestration events come from the orchestration service, which the
    // runtime holds before any event is published. This runtime is not
    // initialized, so it holds one that answers the chat's recorded owner
    // from the same store, as the service does.
    subject.orchestrationService = {
      sessionRecordedOwnerId: (id) => store.findSessionOwnerUserId(id),
      shutdown: async () => {},
    };
    const candidate = vi.spyOn(store, 'conversationTitleGenerationCandidate');
    const write = vi.spyOn(store, 'recordGeneratedConversationTitle');
    const threadId = 'claude:title-shutdown';
    const createdAt = '2026-11-18T00:00:00Z';
    const base = { provider: 'claude' as const, threadId, createdAt };
    store.upsertSession({ ...base, status: 'ready', updatedAt: createdAt });
    store.appendEvent({
      ...base,
      eventId: 'title-session-start',
      method: 'session.started',
      sessionId: threadId,
      metadata: { userId: 'human:local:operator', agentSlug: 'claude' },
    });
    store.appendEvent({
      ...base,
      eventId: 'title-turn-start',
      method: 'turn.started',
      turnId: 'title-turn',
      prompt: 'Fix the dark theme contrast',
    });
    const completed = {
      ...base,
      eventId: 'title-turn-complete',
      method: 'turn.completed',
      turnId: 'title-turn',
      outputText: 'Adjusted the theme contrast.',
    } as const;
    store.appendEvent(completed);

    try {
      runtime.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
        event: completed,
      });
      expect(generate).toHaveBeenCalledTimes(1);
      expect(candidate).toHaveBeenCalledTimes(1);

      await runtime.shutdown();
      const maintenance = acquireStationHomeMaintenanceLease(home);
      maintenance.release();
      result.resolve('Improved Dark Theme Contrast');
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(write).not.toHaveBeenCalled();

      runtime.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
        event: { ...completed, threadId: 'claude:post-shutdown' },
      });
      expect(candidate).toHaveBeenCalledTimes(1);
    } finally {
      result.resolve('Improved Dark Theme Contrast');
      await runtime.shutdown();
      generate.mockRestore();
      candidate.mockRestore();
      write.mockRestore();
    }
  });

  it('refuses to construct a runtime when STATION_TRUSTED_CONSENT_ORIGIN is malformed', () => {
    // The field initializer throws before the home is read, so nothing is created.
    const unusedHome = join(tmpdir(), 'station-consent-origin-never-created');
    const previous = process.env.STATION_TRUSTED_CONSENT_ORIGIN;
    try {
      for (const bad of ['http://station.example.ts.net', 'https://10.0.0.1']) {
        process.env.STATION_TRUSTED_CONSENT_ORIGIN = bad;
        expect(
          () =>
            new StationRuntime({ projectHomeDir: unusedHome, port: TEST_PORT }),
        ).toThrow(/STATION_TRUSTED_CONSENT_ORIGIN/);
      }
    } finally {
      if (previous === undefined) {
        delete process.env.STATION_TRUSTED_CONSENT_ORIGIN;
      } else {
        process.env.STATION_TRUSTED_CONSENT_ORIGIN = previous;
      }
    }
  });

  it('refuses listener and VirtualApplication admission when relay recovery cannot revoke a pending provider session', async () => {
    home = await createSchemaHome('station-relay-recovery-failure-');
    const stationIdentity = await new EnvironmentSecurityService({
      homeDir: home,
    }).initialize();
    const journal = openRelayEnrollmentJournal({
      dbPath: join(home, 'authentication', 'relay-enrollment.sqlite'),
      stationId: stationIdentity.environmentId,
    });
    const enrollmentId = 'R'.repeat(43);
    journal.reserveChallenge({
      enrollmentId,
      stationId: stationIdentity.environmentId,
      clientOrigin: 'https://station.example.test',
      keyThumbprint: 'T'.repeat(43),
      publicKey: {
        kty: 'EC',
        crv: 'P-256',
        x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        y: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
      },
      nonce: 'N'.repeat(43),
      expiresAt: Date.now() + 60_000,
    });
    journal.transition({
      enrollmentId,
      expectedStates: ['challenge'],
      nextState: 'provider-creating',
      patch: {
        issuer: 'https://identity.example.test',
        loginJti: 'L'.repeat(22),
      },
    });
    journal.transition({
      enrollmentId,
      expectedStates: ['provider-creating'],
      nextState: 'provider-pending',
      patch: {
        providerSessionId: 'session-from-removed-provider',
        issuer: 'https://identity.example.test',
        subject: 'pending-subject',
      },
    });
    journal.close();

    const virtualReady = vi.fn();
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      virtualApplication: {
        origin: 'https://virtual.example.test',
        ready: virtualReady,
      },
    });
    routeMocks.deferServerFactory = true;

    await expect(runtime.initialize()).rejects.toThrow(
      'Relay enrollment cleanup is unconfirmed',
    );
    expect(routeMocks.configureRuntimeRoutes).not.toHaveBeenCalled();
    expect(virtualReady).not.toHaveBeenCalled();
  });

  it('concurrent shutdown during boot shares one teardown after initialize settles (#1019)', async () => {
    // The cross-test contamination mode: a cancelled/abandoned boot kept
    // initializing after teardown deleted its home, and its rejection
    // surfaced in whichever test ran next ('custom-writer not found at
    // <another test's home>'). shutdown() must settle the in-flight
    // initialize before tearing anything down.
    home = await createSchemaHome('station-coldstart-quit-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: '',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
        region: 'eu-west-1',
      }),
    );
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    routeMocks.deferServerFactory = true;

    let bootSettled = false;
    const boot = runtime
      .initialize()
      .catch(() => {})
      .finally(() => {
        bootSettled = true;
      });

    const store = (
      runtime as unknown as { orchestrationEventStore: EventStore }
    ).orchestrationEventStore;
    const close = vi.spyOn(store, 'close');
    try {
      const outcomes = await Promise.allSettled([
        runtime.shutdown(),
        runtime.shutdown(),
      ]);
      expect(outcomes).toEqual([
        { status: 'fulfilled', value: undefined },
        { status: 'fulfilled', value: undefined },
      ]);
      expect(bootSettled).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
      expect(store.isClosed).toBe(true);
    } finally {
      close.mockRestore();
      await boot;
    }
  });

  it('opens before it finds the built-in engine, without model discovery or commands', async () => {
    // Either can start the engine's program: Claude's catalog probe spawns
    // Claude Code and loads the Agent SDK. The binding reads readiness, which
    // prerequisites decide, so a boot must not pay for either.
    home = await createSchemaHome('station-coldstart-binding-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: '',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
        region: 'eu-west-1',
      }),
    );
    // Registered, so the inspector inspects Claude rather than skipping an
    // engine the registry does not list.
    await expect(
      adoptNativeEngineConnection(
        new ConfigLoader({ projectHomeDir: home }),
        'claude',
      ),
    ).resolves.toBe('adopted');
    // Restored below: this file does not restore spies between cases, and a
    // ready Claude would change every later case's binding.
    const getPrerequisites = vi
      .spyOn(ClaudeAdapter.prototype, 'getPrerequisites')
      .mockResolvedValue([]);
    const listModelCatalog = vi
      .spyOn(ClaudeAdapter.prototype, 'listModelCatalog')
      .mockResolvedValue({ models: [] });
    const getCommands = vi
      .spyOn(ClaudeAdapter.prototype, 'getCommands')
      .mockResolvedValue([]);
    vi.spyOn(OllamaLLMProvider.prototype, 'healthCheck').mockResolvedValue(
      false,
    );
    vi.spyOn(MCPManager, 'loadAgentTools').mockResolvedValue([]);
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const resolveBinding = vi.spyOn(
      runtime as unknown as {
        resolveBuiltinEngineBinding: (...args: unknown[]) => Promise<unknown>;
      },
      'resolveBuiltinEngineBinding',
    );
    const events: string[] = [];
    runtime.eventBus.subscribe((frame) => {
      events.push(frame.event);
    });

    try {
      await expect(runtime.initialize()).resolves.toBeUndefined();

      // Boot chose nothing. Once open, Station finds Claude and says so.
      expect(resolveBinding).toHaveBeenCalled();
      await expect(resolveBinding.mock.results[0]?.value).resolves.toBeNull();
      await runtime.settleBuiltinEngine();
      expect(runtime.builtinEngineUndecided()).toBe(false);
      expect(
        JSON.parse(readFileSync(join(home, 'config', 'app.json'), 'utf8')),
      ).toMatchObject({ builtinAgentEngineConnectionId: 'claude' });
      expect(events).toEqual(
        expect.arrayContaining(['agents:changed', 'config:changed']),
      );
      expect(listModelCatalog).not.toHaveBeenCalled();
      expect(getCommands).not.toHaveBeenCalled();
    } finally {
      getPrerequisites.mockRestore();
      listModelCatalog.mockRestore();
      getCommands.mockRestore();
    }
  });

  it('primes nothing at boot when Claude Code was never added', async () => {
    // The probe runs the program, so a cold boot warms it only for an engine
    // the person added and left on. This home has no Claude Code connection.
    home = await createSchemaHome('station-coldstart-no-prime-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: '',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
        region: 'eu-west-1',
      }),
    );
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    vi.spyOn(
      runtime as unknown as { resolveBuiltinEngineBinding: () => unknown },
      'resolveBuiltinEngineBinding',
    ).mockResolvedValue(null);
    vi.spyOn(OllamaLLMProvider.prototype, 'healthCheck').mockResolvedValue(
      false,
    );
    vi.spyOn(MCPManager, 'loadAgentTools').mockResolvedValue([]);
    // The registry really holds no Claude Code connection, which is what makes
    // the zero below mean "nothing to warm" and not "the check has not run".
    const subject = runtime as unknown as {
      claudeIsAddedAndOn(): Promise<boolean>;
      primeClaudePrerequisitesWhenAddedAndOn(): Promise<void>;
    };
    const added = vi.spyOn(subject, 'claudeIsAddedAndOn');
    const priming = vi.spyOn(subject, 'primeClaudePrerequisitesWhenAddedAndOn');

    await expect(runtime.initialize()).resolves.toBeUndefined();
    expect(priming).toHaveBeenCalledOnce();
    await expect(priming.mock.results[0]?.value).resolves.toBeUndefined();
    await expect(added.mock.results[0]?.value).resolves.toBe(false);
    expect(primingCallsFor(runtime)).toEqual([]);
  });

  it('primes engine prerequisites once at boot when Claude Code is added and on, and a signal shutdown aborts (station#1586)', async () => {
    // The boot wiring itself: the priming module's own suite proves what one
    // prime does, and nothing proved that a real cold boot performs it. It
    // also pins the shutdown coupling — an unsignalled fire-and-forget is
    // what let a boot-time host probe outlive the runtime that started it.
    home = await createSchemaHome('station-coldstart-prime-');
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: '',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
        region: 'eu-west-1',
      }),
    );
    // Held open so the retained promise is observably PENDING after boot and
    // shutdown has something real to wait on. Released below.
    let landAdoption!: () => void;
    nativeEngineAdoption.result = new Promise((resolve) => {
      landAdoption = () => resolve({ outcomes: {} });
    });
    const bootRuntime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    runtime = bootRuntime;
    vi.spyOn(
      runtime as unknown as { resolveBuiltinEngineBinding: () => unknown },
      'resolveBuiltinEngineBinding',
    ).mockResolvedValue(null);
    vi.spyOn(OllamaLLMProvider.prototype, 'healthCheck').mockResolvedValue(
      false,
    );
    vi.spyOn(MCPManager, 'loadAgentTools').mockResolvedValue([]);
    // Claude Code is in the registry and on. The registry read itself is the
    // other case's business (and `station-runtime-prerequisite-priming.test.ts`
    // covers it against fake registries); here it is the boot wiring that
    // matters, so the answer is fixed.
    vi.spyOn(
      runtime as unknown as { claudeIsAddedAndOn: () => Promise<boolean> },
      'claudeIsAddedAndOn',
    ).mockResolvedValue(true);

    await expect(runtime.initialize()).resolves.toBeUndefined();

    // The warm-up starts after an asynchronous registry check.
    const [primed] = await vi.waitFor(
      () => {
        const calls = primingCallsFor(bootRuntime);
        expect(calls).toHaveLength(1);
        return calls;
      },
      { timeout: 15_000 },
    );
    // The adapter the runtime itself constructed and registered — priming a
    // different instance would warm a memo no session ever reads. Typed
    // first: `toEqual([runtime.claudeAdapter])` alone passes when BOTH are
    // undefined, which is exactly what a renamed or removed field looks like.
    expect(primed.adapters[0]).toBeInstanceOf(ClaudeAdapter);
    expect(primed.adapters).toEqual([
      (runtime as unknown as { claudeAdapter: unknown }).claudeAdapter,
    ]);
    // Live at boot…
    expect(primed.signal).toBeInstanceOf(AbortSignal);
    expect(primed.signal?.aborted).toBe(false);
    // Native-engine adoption is the other fire-and-forget window boot opens,
    // and it carries the same signal coupling for the same reason (#1791):
    // it WRITES detected engines into this home's agent registry, so a
    // window nothing bounds keeps writing after the runtime that opened it
    // is gone.
    expect(nativeEngineAdoption.calls).toHaveLength(1);
    const [adoption] = nativeEngineAdoption.calls;
    expect(adoption.signal).toBeInstanceOf(AbortSignal);
    expect(adoption.signal?.aborted).toBe(false);
    // The seam the whole of station#1815 rests on, and the one a verifier
    // found unpinned: boot must RETAIN the window's promise, because
    // `shutdown()` waits on that field before it disposes the loader and
    // releases the home runtime lease. Reverting this one line to
    // `void adoptDetectedNativeEngines({…})` restores the original defect
    // exactly — the settle finds nothing pending and returns at once — and
    // it left all 42 related files green, because every lease case sets the
    // field by hand on a prototype double. This assertion is the one that
    // reds for that reversion; the ordering assertion below is a weaker
    // second look, in one specific way: a teardown SLOWER than its slack
    // hides the defect, because an unfixed shutdown that has not finished yet
    // looks exactly like a fixed one that is waiting.
    const retained = (
      runtime as unknown as { nativeEngineAdoptionSettled?: Promise<unknown> }
    ).nativeEngineAdoptionSettled;
    expect(retained).toBeInstanceOf(Promise);
    // Two controllers are aborted three lines apart in `shutdown()`, so
    // every assertion here stays green if the adoption window is handed the
    // PRIMING controller. Distinguishing them is what makes the pair a
    // coupling proof rather than an "an AbortSignal exists" proof.
    expect(adoption.signal).not.toBe(primed.signal);

    let shutdownSettled: 'pending' | 'fulfilled' | `rejected: ${string}` =
      'pending';
    // Owned here, not left dangling across the assertions below: a shutdown
    // that rejects while nothing is attached is an unhandled rejection with
    // no owner, and this file exists because one case's leftovers get
    // attributed to another. Recorded as a state rather than a boolean so a
    // rejection cannot read as "still waiting", and carrying its reason so
    // that a red reports what went wrong rather than only that something did.
    const shutdown = runtime.shutdown().then(
      () => {
        shutdownSettled = 'fulfilled';
      },
      (error: unknown) => {
        shutdownSettled = `rejected: ${String(error)}`;
      },
    );
    try {
      // The window is held open, so a shutdown that waits for it cannot have
      // settled. A teardown slower than this slack would hide an unfixed
      // shutdown here, which is why the assertion above is what carries the
      // pin and this one is corroboration.
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(shutdownSettled).toBe('pending');
      // Aborted at the top of `shutdown()`, long before the wait. That is
      // what lets the window END; the wait's BOUND comes from
      // `settleNativeEngineAdoption`'s budget, not from the abort.
      expect(adoption.signal?.aborted).toBe(true);
    } finally {
      // In a `finally` because everything above can throw, and the cost of
      // landing it only on the straight-line path was executed. The shutdown
      // started above is already in flight and settles only when the budget
      // expires, which is sufficient on its own — `shutdown()` memoizes, so
      // the teardown's own call joins that same promise and adds nothing
      // observable. It burns the whole budget and emits the PRODUCTION
      // disclosure line into the log a reader is diagnosing the red from,
      // then skips the loader dispose, leaves the lease unreleased, and
      // removes a home whose configuration watcher is still open.
      landAdoption();
    }
    await shutdown;
    expect(shutdownSettled).toBe('fulfilled');
    runtime = undefined;
    // …and closed by shutdown, so the priming cannot wait on work the runtime
    // no longer has a use for. (It does not kill a probe child already
    // spawned — see `enginePrerequisitePrimingAbort`'s doc.)
    expect(primed.signal?.aborted).toBe(true);
    expect(adoption.signal?.aborted).toBe(true);
  });

  it('keeps the home leased when a registry lookup outlasts failed startup and the shutdown deadline', async () => {
    home = await createSchemaHome('station-acp-registry-shutdown-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const failure = new Error('policy refused');
    const authority = runtime['registryTrustPolicyAuthority'];
    if (!authority) throw new Error('Missing startup policy authority');
    const publish = vi
      .spyOn(authority, 'publishApplied')
      .mockRejectedValue(failure);
    const bridge = vi.spyOn(runtime['acpBridge'], 'startAll');
    const dispose = vi.spyOn(runtime['configLoader'], 'dispose');
    const gate = deferred<void>();
    const entered = vi.fn();
    const start = background.startRuntimeACPConnections;
    const preparation = vi
      .spyOn(background, 'startRuntimeACPConnections')
      .mockImplementation((context) =>
        start({
          ...context,
          loadRegisteredRuntimeConnectionIds: async () => {
            entered();
            await gate.promise;
            return context.loadRegisteredRuntimeConnectionIds!();
          },
        }),
      );
    try {
      await expect(runtime.initialize()).rejects.toBe(failure);
      await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
      runtime['agentConfigurationShutdownDrainGraceMs'] = 100;
      await expect(runtime.shutdown()).rejects.toThrow(
        'startup home operations',
      );
      expect(dispose).not.toHaveBeenCalled();
      expect(() => acquireStationHomeMaintenanceLease(home)).toThrow(
        StationHomeActiveError,
      );
    } finally {
      gate.resolve();
      await preparation.mock.results[0]?.value;
      preparation.mockRestore();
      publish.mockRestore();
    }
    await runtime.shutdown();
    runtime = undefined;
    expect(dispose).toHaveBeenCalledOnce();
    expect(bridge).not.toHaveBeenCalled();
    acquireStationHomeMaintenanceLease(home).release();
  });

  it('retains the lease when a startup notice outlasts optional network shutdown', async () => {
    home = await createSchemaHome('station-slow-notice-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const gate = deferred<void>();
    const original = TelemetryPublisherService.prototype.notice;
    const notice = vi
      .spyOn(TelemetryPublisherService.prototype, 'notice')
      .mockImplementation(async function (
        this: TelemetryPublisherService,
        headless,
      ) {
        await gate.promise;
        await original.call(this, headless);
      });
    const started = vi.spyOn(UsageTelemetryService.prototype, 'stationStarted');
    try {
      await runtime.initialize();
      await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
      runtime['agentConfigurationShutdownDrainGraceMs'] = 100;
      await expect(runtime.shutdown()).rejects.toThrow(
        'startup home operations',
      );
      expect(() => acquireStationHomeMaintenanceLease(home)).toThrow(
        StationHomeActiveError,
      );
    } finally {
      gate.resolve();
      try {
        await started.mock.results[0]?.value;
        expect(notice.mock.settledResults).toMatchObject([
          { type: 'fulfilled' },
        ]);
      } finally {
        notice.mockRestore();
        started.mockRestore();
      }
    }
    await runtime.shutdown();
    runtime = undefined;
    acquireStationHomeMaintenanceLease(home).release();
  });

  it('shuts down while the boot-time engine handshake is still pending', async () => {
    home = await createSchemaHome('station-acp-handshake-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const handshake = deferred<void>();
    const bridge = vi
      .spyOn(runtime['acpBridge'], 'startAll')
      .mockReturnValue(handshake.promise);
    try {
      await runtime.initialize();
      await vi.waitFor(() => expect(bridge).toHaveBeenCalledOnce());
      await runtime.shutdown();
      runtime = undefined;
      acquireStationHomeMaintenanceLease(home).release();
    } finally {
      handshake.resolve();
    }
  });

  it.each([
    'applied',
    'failed',
    'canceled',
    'canceled-local',
    'publication-failed',
  ] as const)(
    'restores disclosure and emits completed startup only after policy publication: %s (#2015/#2833)',
    async (outcome) => {
      // This intentionally uses StationRuntime.initialize(), rather than calling
      // UsageTelemetryService.loadDisclosureReceipt() directly: the regression
      // is the production composition edge that invokes that method at boot.
      home = await createSchemaHome('station-telemetry-disclosure-bootstrap-');
      mkdirSync(join(home, 'config'), { recursive: true });
      writeFileSync(
        join(home, 'config', 'usage-telemetry-disclosure.json'),
        JSON.stringify({
          acknowledgedAt: new Date().toISOString(),
          inventoryRevision: FULL_TELEMETRY_ACKNOWLEDGEMENT_REVISION,
        }),
      );
      writeFileSync(
        join(home, 'config', 'app.json'),
        JSON.stringify({
          defaultModel: '',
          invokeModel: '',
          structureModel: '',
          systemPrompt: 'You are {{AGENT_NAME}}.',
          templateVariables: [],
          region: 'eu-west-1',
        }),
      );
      const virtualReady = vi.fn(() => {
        if (outcome === 'publication-failed')
          throw new Error('virtual readiness publication refused');
      });
      runtime = new StationRuntime({
        projectHomeDir: home,
        port: TEST_PORT,
        host: '127.0.0.1',
        virtualApplication:
          outcome === 'canceled-local'
            ? undefined
            : {
                origin: 'https://virtual.example.test',
                ready: virtualReady,
              },
      });
      // This receipt-composition proof does not cover native-engine discovery.
      // Match the existing archive#2365 cold-start harness so unavailable sandbox CLIs
      // cannot consume the test's timeout budget.
      vi.spyOn(
        runtime as unknown as { resolveBuiltinEngineBinding: () => unknown },
        'resolveBuiltinEngineBinding',
      ).mockResolvedValue(null);
      vi.spyOn(OllamaLLMProvider.prototype, 'healthCheck').mockResolvedValue(
        false,
      );
      vi.spyOn(MCPManager, 'loadAgentTools').mockResolvedValue([]);

      const outbox = (
        runtime as unknown as {
          orchestrationEventStore: EventStore;
        }
      ).orchestrationEventStore.operationalEventReader();
      const policyAuthority = (
        runtime as unknown as {
          registryTrustPolicyAuthority: RegistryTrustPolicyAuthority;
        }
      ).registryTrustPolicyAuthority;
      const publishApplied =
        policyAuthority.publishApplied.bind(policyAuthority);
      const publish = vi.spyOn(policyAuthority, 'publishApplied');
      const failure = new Error('final startup policy publication refused');
      if (outcome === 'failed') publish.mockRejectedValue(failure);
      if (outcome === 'canceled' || outcome === 'canceled-local') {
        publish.mockImplementation(async (...args) => {
          const publication = publishApplied(...args);
          const shutdown = runtime!.shutdown();
          void shutdown.catch(() => {});
          return publication;
        });
      }
      let readyWasDurableBeforeStartup = false;
      const stationStarted = UsageTelemetryService.prototype.stationStarted;
      const started = vi
        .spyOn(UsageTelemetryService.prototype, 'stationStarted')
        .mockImplementation(function (this: UsageTelemetryService) {
          const page = outbox.readAfter();
          readyWasDurableBeforeStartup =
            page.kind === 'available' &&
            page.events.some(
              ({ event }) =>
                (event.payload.data as { phase?: string }).phase === 'ready',
            );
          return stationStarted.call(this);
        });
      let readyWasDurableBeforeNotification = false;
      const unsubscribe = runtime.eventBus.subscribe((notification) => {
        if (notification.event !== SERVER_EVENTS.OPERATIONAL_EVENT) return;
        const page = outbox.readAfter();
        readyWasDurableBeforeNotification =
          page.kind === 'available' &&
          page.events?.some(
            ({ event }) =>
              (event.payload.data as { phase?: unknown }).phase === 'ready',
          ) === true;
      });

      try {
        if (outcome !== 'applied') {
          if (outcome === 'failed')
            await expect(runtime.initialize()).rejects.toBe(failure);
          else if (outcome === 'canceled' || outcome === 'canceled-local')
            await expect(runtime.initialize()).rejects.toMatchObject({
              name: 'AbortError',
            });
          else
            await expect(runtime.initialize()).rejects.toThrow(
              'virtual readiness publication refused',
            );
          expect(publish).toHaveBeenCalledOnce();
          expect(started).not.toHaveBeenCalled();
          expect(readyWasDurableBeforeNotification).toBe(false);
          if (outcome === 'canceled' || outcome === 'canceled-local')
            expect(virtualReady).not.toHaveBeenCalled();
          return;
        }
        await expect(runtime.initialize()).resolves.toBeUndefined();
        expect(publish).toHaveBeenCalledOnce();
        expect(started).toHaveBeenCalledOnce();
        expect(readyWasDurableBeforeStartup).toBe(true);
      } finally {
        unsubscribe();
        started.mockRestore();
        publish.mockRestore();
      }

      const runtimeInternals = runtime as unknown as {
        usageTelemetry?: { hasCurrentDisclosureReceipt: boolean };
      };
      expect(
        runtimeInternals.usageTelemetry?.hasCurrentDisclosureReceipt,
        'runtime bootstrap did not restore consent from the saved disclosure receipt',
      ).toBe(true);
      expect(readyWasDurableBeforeNotification).toBe(true);
      await runtime.shutdown();
      runtime = undefined;

      const reopened = new EventStore(getOrchestrationDatabasePath(home));
      const lifecycle = reopened.operationalEventReader().readAfter();
      expect(lifecycle.kind).toBe('available');
      if (lifecycle.kind !== 'available')
        throw new Error('expected operational lifecycle history');
      expect(
        lifecycle.events.map(
          ({ event }) => (event.payload.data as { phase: string }).phase,
        ),
      ).toEqual(['ready', 'stopping']);
      reopened.close();
      // No telemetry endpoint is configured in this home, so this is strictly a
      // local receipt-restoration assertion; it does not obtain consent through
      // the HTTP disclosure route or emit an ingestion request.
    },
  );

  it('loads a custom agent and publishes route services before construction (#208/#212)', async () => {
    home = await createSchemaHome('station-coldstart-');
    const agentDir = join(home, 'agents', 'custom-writer');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'agent.json'),
      JSON.stringify(
        {
          name: 'Custom Writer',
          prompt: 'You are a custom writer agent.',
          model: 'anthropic.test-model',
        },
        null,
        2,
      ),
    );
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: '',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
        region: 'eu-west-1',
      }),
    );
    addBedrockConnection(home);

    const port = TEST_PORT;
    runtime = new StationRuntime({
      projectHomeDir: home,
      port,
      host: '127.0.0.1',
    });
    const resolveModelId = vi
      .spyOn(BedrockModelCatalog.prototype, 'resolveModelId')
      .mockResolvedValue('anthropic.test-model');
    const configureLaunchability = vi.spyOn(
      BedrockAdapter.prototype,
      'configureLaunchability',
    );
    vi.mocked(checkBedrockCredentials).mockResolvedValue(true);

    // Anchor assertion: cold boot must not throw / reject.
    await expect(runtime.initialize()).resolves.toBeUndefined();

    // Load-bearing assertion: the custom agent must actually be loaded, not
    // silently soft-failed inside `initializeRuntimeAgents`'s per-agent
    // try/catch (the archive#208 symptom — pre-fix this list is missing
    // 'custom-writer' because `appConfig`/`framework` were `undefined` when
    // `buildRuntimeAgentInstance` ran for it).
    expect(runtime.listAgents()).toContain('custom-writer');
    expect(resolveModelId).toHaveBeenCalledWith('anthropic.test-model');
    const launchability = configureLaunchability.mock.calls.at(-1)?.[0];
    expect(launchability).toBeDefined();
    expect((launchability!.llm as unknown as { region: string }).region).toBe(
      'eu-west-1',
    );
    await expect(
      (
        launchability!.modelCatalog as unknown as {
          bedrockClient: { config: { region(): Promise<string> } };
        }
      ).bedrockClient.config.region(),
    ).resolves.toBe('eu-west-1');
    expect(stationHttpServer).toHaveBeenCalledWith(
      expect.objectContaining({
        hostname: '127.0.0.1',
        port,
        configure: expect.any(Function),
      }),
      undefined,
      expect.objectContaining({
        bound: expect.any(Function),
        stop: expect.any(Function),
      }),
      // #6048: the Wi-Fi listeners reach the server beside its loopback one.
      expect.objectContaining({
        attach: expect.any(Function),
        configure: expect.any(Function),
      }),
      // #6019: so does the pinned listener for the Station app and CLI.
      expect.objectContaining({
        attach: expect.any(Function),
        detach: expect.any(Function),
      }),
    );
    expect(attachVoiceWebSocket).toHaveBeenCalledWith(
      port + 2,
      expect.anything(),
      '127.0.0.1',
      expect.objectContaining({
        redeemTicket: expect.any(Function),
        limiter: expect.anything(),
        browserOrigins: stationBrowserOriginsFor(port).browserOrigins,
      }),
    );
    expect(routeMocks.configureRuntimeRoutes).toHaveBeenCalledTimes(1);
    expect(routeMocks.configureRuntimeRoutes).toHaveBeenCalledWith(
      expect.objectContaining({
        orchestrationService: expect.objectContaining({
          runConnectionSmoke: expect.any(Function),
        }),
        usageAggregator: expect.objectContaining({
          loadStats: expect.any(Function),
        }),
      }),
    );
    await expect(routeMocks.taskDispatches[0]).resolves.toEqual({
      kind: 'not-found',
      reason: 'Task not found: __cold-start-missing__',
    });
    // The graph reached routes through a fully composed Dispatcher. Its
    // project and sidecar readers were captured before runtime initialization,
    // never installed by a route-time ordering protocol.
    const taskGraphService = (
      runtime as unknown as { taskGraphService: object }
    ).taskGraphService;
    expect('setProjectService' in taskGraphService).toBe(false);
    expect('setWorkflowSidecarReader' in taskGraphService).toBe(false);

    await expect(runtime.shutdown()).resolves.toBeUndefined();
    configureLaunchability.mockRestore();
    resolveModelId.mockRestore();
    runtime = undefined;
  });

  // The fake `gh` is a POSIX shell script.
  it.skipIf(process.platform === 'win32')(
    "dispatch reads the linked item through the runtime's own tracker observer into the Task brief (#4003)",
    async () => {
      // Nothing here injects an observer: the runtime's GitHubWorkItemObserver
      // runs `gh` from PATH, and PATH finds the fake first.
      const ghDir = makeTempDir('station-dispatch-fake-gh-');
      fakeGh.installFakeGh(ghDir);
      const ref = 'github:acme/widgets#42';
      const issuePath = 'repos/acme/widgets/issues/42';
      fakeGh.answer(
        ghDir,
        issuePath,
        fakeGh.issue({ title: 'Widgets jam at dispatch', comments: 2 }),
      );
      fakeGh.answer(ghDir, `${issuePath}/comments?per_page=30&page=1`, [
        fakeGh.comment(1, '2000-01-01T00:00:00Z', 'Older than the Task.'),
        fakeGh.comment(2, '2999-01-01T00:00:00Z', 'Newer than the Task.'),
      ]);
      const originalPath = process.env.PATH;
      process.env.PATH = `${ghDir}:${originalPath ?? ''}`;
      try {
        home = await createSchemaHome('station-dispatch-tracker-');
        runtime = new StationRuntime({
          projectHomeDir: home,
          port: TEST_PORT,
          host: '127.0.0.1',
        });
        // A namespaced workItemRef routes dispatch through the assignment
        // claim; stub that gate (and the workspace it needs) so this case
        // observes the brief. Both are read when the dispatcher is composed.
        Reflect.set(runtime, 'taskDispatchAssignmentClaims', {
          claim: vi.fn(async () => ({
            outcome: 'claimed',
            record: { claimed_at: '2026-10-21T00:00:00.000Z' },
          })),
          release: vi.fn(),
          status: vi.fn(),
        });
        Reflect.set(runtime, 'resolveTaskDispatchWorkspace', () => home);
        await expect(runtime.initialize()).resolves.toBeUndefined();

        // The engine start is the boundary: record what dispatch hands it.
        const orchestration = Reflect.get(runtime, 'orchestrationService') as {
          dispatch(...args: unknown[]): Promise<unknown>;
        };
        const starts: unknown[][] = [];
        const realDispatch = orchestration.dispatch.bind(orchestration);
        vi.spyOn(orchestration, 'dispatch').mockImplementation(
          async (...args: unknown[]) => {
            const command = args[0] as {
              type: string;
              input: { threadId: string };
            };
            if (command.type !== 'startSession') return realDispatch(...args);
            starts.push(args);
            const now = new Date().toISOString();
            return {
              provider: 'codex',
              threadId: command.input.threadId,
              status: 'ready',
              createdAt: now,
              updatedAt: now,
            };
          },
        );

        type Changes = {
          createTask(
            input: object,
            clientOrigin?: undefined,
            taskId?: undefined,
            authorize?: undefined,
            options?: { workItemProvenance?: 'project-board' },
          ): Promise<{ id: string; createdAt: string }>;
        };
        const graph = Reflect.get(runtime, 'taskGraphService') as {
          by(author: ChangeAuthor): Changes;
          readTaskView(id: string): { workItemObservedAt?: string } | null;
          sameProject(a: string, b: string): boolean;
        };
        const projects = Reflect.get(runtime, 'projectService') as {
          createProject(input: object): Promise<{ slug: string; id: string }>;
        };
        const project = await projects.createProject({
          name: 'Tracker project',
          slug: 'tracker-project',
          workingDirectory: home,
        });
        // The runtime's task graph compares Projects as one identity, slug
        // or id (review round 3, F4). A real create resolves the Project by
        // slug, so the comparison is read directly; the runtime wires it.
        expect(project.id).not.toBe(project.slug);
        expect(graph.sameProject(project.slug, project.id)).toBe(true);
        expect(graph.sameProject(project.slug, 'another-project')).toBe(false);
        // As a board-checked `POST /api/tasks` records it (#4003 review F4).
        const task = await graph.by(TEST_AUTHOR).createTask(
          {
            projectId: project.slug,
            title: 'Unjam the widgets',
            sourceProvider: 'github',
            workItemRef: ref,
          },
          undefined,
          undefined,
          undefined,
          { workItemProvenance: 'project-board' },
        );
        // #4508: what the runtime's own follow-up store recorded for the
        // Task reaches the dispatch brief.
        (Reflect.get(runtime, 'taskFollowUps') as TaskFollowUpStoreHolder)
          .forWrite()!
          .recordPage(
            { taskId: task.id, taskCreatedAt: task.createdAt },
            ref,
            {
              items: [
                {
                  kind: 'review',
                  githubId: '7001',
                  author: 'member-reviewer',
                  actorClass: 'member',
                  association: 'MEMBER',
                  occurredAt: '2999-01-01T00:00:00Z',
                  excerpt: 'Ship it after the rebase.',
                  truncated: false,
                  reviewState: 'APPROVED',
                },
              ],
              cursors: {},
            },
            new Date().toISOString(),
          );
        const dispatcher = Reflect.get(runtime, 'taskDispatcher') as {
          dispatch(taskId: string, input: object): Promise<{ kind: string }>;
        };
        await expect(
          dispatcher.dispatch(task.id, {
            author: TEST_AUTHOR,
            agentId: 'tracker-agent',
            ownerUserId: 'human:local:operator',
            fullAccessGrant: null,
            runtimeConfig: { provider: 'codex', cwd: home },
          }),
        ).resolves.toMatchObject({ kind: 'dispatched' });

        expect(starts).toHaveLength(1);
        const internal = starts[0]![2] as {
          taskBrief?: { digest: string; text: string };
        };
        const brief = internal.taskBrief?.text ?? '';
        expect(brief).toContain('Title: Widgets jam at dispatch');
        expect(brief).toContain('Labels: bug, P1');
        // Comments since the Task's creation (it has no earlier read).
        expect(brief).toContain('Newer than the Task.');
        expect(brief).toContain(
          '- Review on github:acme/widgets#42 by member-reviewer (member, MEMBER) at 2999-01-01T00:00:00Z (APPROVED)\n> Ship it after the rebase.',
        );
        expect(brief).not.toContain('Older than the Task.');
        expect(brief).not.toContain('linked item not re-read');
        // The read is the runtime's observer, through gh on PATH.
        expect(fakeGh.calls(ghDir).map((call) => call.split('|')[3])).toEqual([
          `api --hostname github.com -H Accept: application/vnd.github+json ${issuePath}`,
          `api --hostname github.com -H Accept: application/vnd.github+json ${issuePath}/comments?per_page=30&page=1`,
        ]);
        // Dispatch recorded the read as the Task's new "comments since" mark.
        const observedAt = graph.readTaskView(task.id)?.workItemObservedAt;
        expect(observedAt).toBeDefined();
        expect(Date.parse(observedAt!)).toBeGreaterThanOrEqual(
          Date.parse(task.createdAt),
        );
      } finally {
        process.env.PATH = originalPath;
      }
    },
  );

  it('wires the shared unattended-grant resolver into default and persisted agent hooks (#2365)', async () => {
    // This deliberately boots StationRuntime rather than constructing either
    // hook directly: the regression is the two composition forwards from the
    // runtime-owned resolver into bootstrapRuntimeDefaultAgent and
    // runtimeAgentBuilderContext.
    home = await createSchemaHome('station-unattended-grant-composition-');
    const agentDir = join(home, 'agents', 'custom-writer');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'agent.json'),
      JSON.stringify({
        name: 'Custom Writer',
        prompt: 'You are a custom writer agent.',
        model: 'anthropic.test-model',
      }),
    );
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: 'anthropic.test-model',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
        region: 'eu-west-1',
      }),
    );
    addBedrockConnection(home);

    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    // Native-engine readiness probes are unrelated to managed-agent hook
    // composition and can take tens of seconds in the sandbox. Keep the
    // built-in agent on Station's engine, which is the production path this
    // test is exercising.
    vi.spyOn(
      runtime as unknown as { resolveBuiltinEngineBinding: () => unknown },
      'resolveBuiltinEngineBinding',
    ).mockResolvedValue(null);
    vi.mocked(checkBedrockCredentials).mockResolvedValue(true);
    vi.spyOn(BedrockModelCatalog.prototype, 'resolveModelId').mockResolvedValue(
      'anthropic.test-model',
    );
    vi.spyOn(OllamaLLMProvider.prototype, 'healthCheck').mockResolvedValue(
      false,
    );
    // Tool-server process startup is outside this resolver-composition proof;
    // both real agent builders still receive the resulting (empty) tool list.
    vi.spyOn(MCPManager, 'loadAgentTools').mockResolvedValue([]);

    await expect(runtime.initialize()).resolves.toBeUndefined();
    expect(runtime.listAgents()).toEqual(
      expect.arrayContaining(['default', 'custom-writer']),
    );

    const runtimeInternals = runtime as unknown as {
      agentHooksMap: Map<
        string,
        { beforeToolCall?: (tool: any, invocation: any) => Promise<unknown> }
      >;
      unattendedGrantStore: UnattendedGrantStore;
    };
    const principal = { kind: 'scheduled-job' as const, jobId: 'nightly' };
    const grantedTool = {
      toolName: 'station-control_create_project',
      toolCallId: 'granted-tool',
      toolArgs: { name: 'unattended' },
    };
    await runtimeInternals.unattendedGrantStore.grantTool(
      principalKey(principal),
      grantedTool.toolName,
      'operator',
    );

    // With no connected ACP engine, startup skips the default agent reload.
    // Let any configuration work from boot settle before invoking the hooks.
    const configuration = runtime as unknown as {
      agentConfigurationMutationQueue: Promise<void>;
      getStableAgentConfigurationRevision(): number | null;
    };
    await configuration.agentConfigurationMutationQueue;
    expect(configuration.getStableAgentConfigurationRevision()).not.toBeNull();

    for (const agentSlug of ['default', 'custom-writer']) {
      const hooks = runtimeInternals.agentHooksMap.get(agentSlug);
      expect(hooks?.beforeToolCall).toEqual(expect.any(Function));

      await expect(
        hooks!.beforeToolCall!(grantedTool, {
          agentSlug,
          unattendedPrincipal: principal,
        }),
      ).resolves.toBe(true);
      await expect(
        hooks!.beforeToolCall!(
          { ...grantedTool, toolName: 'station-control_delete_project' },
          { agentSlug, unattendedPrincipal: principal },
        ),
      ).resolves.toMatchObject({ allowed: false });
    }
  });

  it('schedules store integrity verification against the store it opened (#3218)', async () => {
    home = await createSchemaHome('station-coldstart-store-integrity-');
    runtime = new StationRuntime({ projectHomeDir: home, port: TEST_PORT });

    await expect(runtime.initialize()).resolves.toBeUndefined();

    expect(storeIntegrityVerification.start).toHaveBeenCalledTimes(1);
    const context = storeIntegrityVerification.start.mock.calls[0]?.[0];
    expect(context).toBeDefined();
    // The store the EventStore actually opened, not a path re-derived at the
    // timer — two seams naming different files is how a verification passes
    // forever against a database nothing writes.
    expect(context?.databasePath).toBe(getOrchestrationDatabasePath(home));
    // Identity, not equality: the runtime's OWN teardown list is what
    // `shutdownRuntimeServices` clears, and handing over a different array
    // would leave the interval running past shutdown.
    expect(context?.timers).toBe(
      (runtime as unknown as { timers: NodeJS.Timeout[] }).timers,
    );

    // And the disposer is reached on the way down. Clearing the interval only
    // stops the NEXT probe; this is what kills a child that is still reading
    // the store when `gracefulShutdown` calls `process.exit`, which would
    // otherwise reparent it to init.
    expect(storeIntegrityVerification.stop).not.toHaveBeenCalled();
    await runtime.shutdown();
    runtime = undefined;
    expect(storeIntegrityVerification.stop).toHaveBeenCalled();
  });

  // #3586 security review: through the real runtime composition, (1) the
  // voice scope check refuses account-bound devices and personal tokens, and (2) loading local accounts installs the account
  // directory on device pairing, and shutdown removes it.
  it('voice refuses account-bound devices and tokens; local accounts install and remove the account directory', async () => {
    home = await createSchemaHome('station-coldstart-account-tokens-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
      projectSharing: true,
      localAccounts: { publicOrigin: `http://localhost:${TEST_PORT}` },
    });
    vi.mocked(attachVoiceWebSocket).mockClear();
    await expect(runtime.initialize()).resolves.toBeUndefined();

    const security = (
      runtime as unknown as {
        environmentSecurityService: EnvironmentSecurityService;
      }
    ).environmentSecurityService;
    const pairing = security.devicePairing;
    const issuer = `urn:station:local-accounts:${
      (await security.initialize()).environmentId
    }`;
    const accountBinding = {
      kind: 'account',
      issuer,
      subject: 'nobody',
      displayName: 'Nobody',
      approvedAt: 1,
      approvalId: 'approval-1',
      approvedBy: 'human:local:operator',
    } as const;
    expect(pairing.canHoldPersonalToken(accountBinding)).toBe(true);

    const pair = (account: boolean) => {
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: 'orchestration:read orchestration:operate terminal:operate',
      });
      const request = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: account ? 'Account laptop' : 'Laptop',
        source: 'same-origin',
        ...(account
          ? {
              requireAccountBinding: true,
              accountCandidate: {
                issuer,
                subject: 'dana',
                displayName: 'Dana',
              },
              accountCandidateSessionId: 'candidate-proof',
            }
          : {}),
      });
      pairing.confirmRequest(
        request.requestId,
        { kind: 'presented-credential' },
        account
          ? { principalId: 'human:deployment:dana', kind: 'account' }
          : undefined,
        { matchNumber: request.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: request.requestId,
      }).credential;
    };
    // What a voice session's request asks before it hands out a ticket.
    const mayUseVoice = (credential: string) =>
      credentialAuthorizedForScope(
        security,
        PAIRING_WS_SCOPES.voice,
        credential,
      );
    await expect(mayUseVoice(pair(false))).resolves.toBe(true);
    await expect(mayUseVoice(pair(true))).resolves.toBe(false);

    await runtime.shutdown();
    runtime = undefined;
    expect(pairing.canHoldPersonalToken(accountBinding)).toBe(false);
  });

  describe('Project sharing from Settings (#4305)', () => {
    const publicOrigin = `http://localhost:${TEST_PORT}`;
    type Internals = {
      localAccounts?: LoadedLocalAccounts;
      featurePreviews: FeaturePreviewRegistry;
      configLoader: Pick<ConfigLoader, 'updateAppConfig'>;
      deploymentAuthentication?: unknown;
      projectMembership?: {
        service: Pick<ProjectMembershipService, 'mayRegister'>;
      };
      environmentSecurityService: EnvironmentSecurityService;
    };
    const internals = () => runtime as unknown as Internals;
    const routeContext = () =>
      routeMocks.configureRuntimeRoutes.mock.calls.at(-1)?.[0] as {
        localAccounts?: unknown;
        deploymentAuthentication?: unknown;
        projectMembership?: unknown;
        accountSharing: () => AccountSharingRuntimeState;
      };
    const record = () =>
      JSON.parse(
        readFileSync(accountSharingSettingPath(home), 'utf8'),
      ) as AccountSharingRecord;
    const boot = async () => {
      routeMocks.armRoutesConfigured();
      runtime = new StationRuntime({
        projectHomeDir: home,
        port: TEST_PORT,
        host: '127.0.0.1',
      });
      await expect(runtime.initialize()).resolves.toBeUndefined();
    };
    const stop = async () => {
      await runtime!.shutdown();
      runtime = undefined;
    };

    it('a staged choice is adopted at boot, reaches the routes, and is committed', async () => {
      home = await createSchemaHome('station-sharing-setting-apply-');
      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      await boot();
      expect(internals().localAccounts).toBeDefined();
      const context = routeContext();
      expect(context.localAccounts).toBe(internals().localAccounts);
      expect(context.projectMembership).toBeDefined();
      expect(context.accountSharing()).toEqual({
        lockedBy: [],
        active: {
          projectSharing: true,
          localAccounts: true,
          externalProvider: false,
          publicOrigin,
        },
      });
      expect(record()).toMatchObject({
        committed: { enabled: true, publicOrigin },
        lastApply: { outcome: 'applied' },
      });
      expect(record().pending).toBeUndefined();
    });

    it('stored sharing passes the live memberPasskeys setting into the actual account provider', async () => {
      home = await createSchemaHome('station-sharing-member-passkeys-');
      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      await boot();
      const accounts = internals().localAccounts;
      expect(accounts).toBeDefined();
      if (!accounts) throw new Error('The account provider was not composed.');
      const offered = () =>
        accounts.service
          .describe()
          .endpoints.some(
            (endpoint) => endpoint.operation === 'passkey-sign-in',
          );
      expect(offered()).toBe(false);
      await internals().configLoader.updateAppConfig({ memberPasskeys: true });
      expect(offered()).toBe(true);
      const options = () =>
        accounts.service.handle(
          new Request(`${publicOrigin}/api/account-auth/passkey/sign-in`, {
            method: 'POST',
            headers: {
              Origin: publicOrigin,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ step: 'options' }),
          }),
          '/passkey/sign-in',
        );
      const enabled = await options();
      expect(enabled.status).toBe(200);
      expect(await enabled.json()).toMatchObject({
        data: { options: { rpId: 'localhost', challenge: expect.any(String) } },
      });
      await internals().configLoader.updateAppConfig({ memberPasskeys: false });
      expect(offered()).toBe(false);
      expect((await options()).status).toBe(404);
    });

    it('a staged choice that fails to load starts the Station with sharing off and rolls back', async () => {
      home = await createSchemaHome('station-sharing-setting-failure-');
      // An account store whose authority secret is gone: loading refuses.
      mkdirSync(join(home, 'authentication'), { mode: 0o700 });
      writeFileSync(join(home, 'authentication', 'local-accounts.sqlite'), '');
      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      await boot();
      expect(internals().localAccounts).toBeUndefined();
      expect(internals().projectMembership).toBeUndefined();
      const state = routeContext().accountSharing();
      expect(state.active).toEqual({
        projectSharing: false,
        localAccounts: false,
        externalProvider: false,
      });
      expect(state.startupFailure).toMatch(/authority is missing/);
      expect(record().pending).toBeUndefined();
      expect(record().committed).toEqual({ enabled: false });
      expect(record().lastApply).toMatchObject({
        outcome: 'rolled-back',
        reason: expect.stringMatching(/authority is missing/),
      });
    });

    it('a change a previous boot tried and never committed is rolled back before use', async () => {
      home = await createSchemaHome('station-sharing-setting-crash-');
      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      // The generation that tried it died before committing.
      resolveAccountSharingAtBoot(home);
      await boot();
      expect(internals().localAccounts).toBeUndefined();
      expect(record()).toMatchObject({
        committed: { enabled: false },
        lastApply: { outcome: 'rolled-back' },
      });
    });

    it('deployment variables win: the stored choice is neither used nor touched', async () => {
      home = await createSchemaHome('station-sharing-setting-locked-');
      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      const previous = process.env.STATION_PROJECT_SHARING;
      process.env.STATION_PROJECT_SHARING = '0';
      try {
        await boot();
      } finally {
        if (previous === undefined) delete process.env.STATION_PROJECT_SHARING;
        else process.env.STATION_PROJECT_SHARING = previous;
      }
      expect(internals().localAccounts).toBeUndefined();
      expect(routeContext().accountSharing().lockedBy).toEqual([
        'STATION_PROJECT_SHARING',
      ]);
      expect(record().pending).toMatchObject({ attempted: false });
    });

    it('turning it off keeps the account store and stops sign-in; turning it on again restores the same sessions', {
      timeout: 120_000,
    }, async () => {
      home = await createSchemaHome('station-sharing-setting-off-');
      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      await boot();
      const membership = internals().projectMembership!;
      vi.spyOn(membership.service, 'mayRegister').mockResolvedValue(true);
      const accounts = internals().localAccounts!;
      const post = (path: string, body: unknown, invitation = false) =>
        accounts.service.handle(
          new Request(`${publicOrigin}/api/account-auth${path}`, {
            method: 'POST',
            headers: {
              Origin: publicOrigin,
              'Content-Type': 'application/json',
              ...(invitation
                ? { 'x-station-invitation': 'owned-test-invitation' }
                : {}),
            },
            body: JSON.stringify(body),
          }),
          path,
        );
      const credentials = {
        username: 'shared.person',
        password: 'Sharing setting password 12345',
      };
      expect((await post('/sign-up/username', credentials, true)).status).toBe(
        200,
      );
      const login = await post('/sign-in/username', credentials);
      expect(login.status).toBe(200);
      const Cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ');
      const sessionRequest = () =>
        new Request(`${publicOrigin}/api/account-auth/session`, {
          headers: { Cookie },
        });
      const before = await accounts.service.authenticate(sessionRequest());
      expect(before.kind).toBe('authenticated');
      const issuer = accounts.accountDirectory.issuer;
      await stop();

      stageAccountSharingChange(home, { enabled: false });
      armStagedAccountSharingChange(home);
      await boot();
      expect(record().committed).toEqual({ enabled: false });
      // Nothing can authenticate an account: no provider reaches the routes.
      expect(internals().localAccounts).toBeUndefined();
      expect(internals().deploymentAuthentication).toBeUndefined();
      expect(routeContext().deploymentAuthentication).toBeUndefined();
      expect(routeContext().projectMembership).toBeUndefined();
      // Account-tied tokens and Devices are refused while it is off.
      expect(
        internals().environmentSecurityService.devicePairing.canHoldPersonalToken(
          {
            kind: 'account',
            issuer,
            subject: 'anyone',
            displayName: 'Anyone',
            approvedAt: 1,
            approvalId: 'approval-1',
            approvedBy: 'human:local:operator',
          },
        ),
      ).toBe(false);
      // The stores are kept.
      expect(
        existsSync(join(home, 'authentication', 'local-accounts.sqlite')),
      ).toBe(true);
      expect(
        existsSync(
          join(home, 'authentication', 'local-account-authority.sqlite'),
        ),
      ).toBe(true);
      await stop();

      stageAccountSharingChange(home, { enabled: true, publicOrigin });
      armStagedAccountSharingChange(home);
      await boot();
      const after = await internals().localAccounts!.service.authenticate(
        sessionRequest(),
      );
      expect(after).toEqual(before);
    });
  });

  it('external-engine-bound agent records (incl. promoted defaults) do not build managed runtime instances and log no errors (station#954)', async () => {
    home = await createSchemaHome('station-coldstart-external-');
    // Byte-for-byte the zero-override shape a promoted default
    // (`004-default-agents.ts`'s `buildPromotedRecord`) writes for a
    // native connected-runtime connection — this is also exactly the shape
    // a user-created External agent has always had on disk. Both must skip
    // the managed-runtime build path cleanly, not error-and-continue.
    const agentDir = join(home, 'agents', 'claude-code');
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, 'agent.json'),
      JSON.stringify(
        {
          name: 'Claude Code',
          prompt: '',
          description:
            'Direct chat using Claude Code with project working directory context when available.',
          execution: { agentConnectionId: 'claude' },
        },
        null,
        2,
      ),
    );
    mkdirSync(join(home, 'config'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'app.json'),
      JSON.stringify({
        defaultModel: '',
        invokeModel: '',
        structureModel: '',
        systemPrompt: 'You are {{AGENT_NAME}}.',
        templateVariables: [],
      }),
    );

    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const logger = (
      runtime as unknown as {
        logger: {
          error: ReturnType<typeof vi.fn>;
          debug: ReturnType<typeof vi.fn>;
        };
      }
    ).logger;
    const errorSpy = vi.spyOn(logger, 'error');
    const debugSpy = vi.spyOn(logger, 'debug');

    await expect(runtime.initialize()).resolves.toBeUndefined();

    // Never attempted as a managed VoltAgent instance — no such build
    // exists to list.
    expect(runtime.listAgents()).not.toContain('claude-code');
    // Cleanly skipped, not error-and-continue: no error log names it.
    expect(errorSpy).not.toHaveBeenCalledWith(
      'Failed to load agent',
      expect.objectContaining({ agent: 'claude-code' }),
    );
    // The skip itself is observable at debug level.
    expect(debugSpy).toHaveBeenCalledWith(
      'Skipping agent record with no instance to build',
      expect.objectContaining({
        agent: 'claude-code',
        agentConnectionId: 'claude',
      }),
    );

    await expect(runtime.shutdown()).resolves.toBeUndefined();
    runtime = undefined;
  });

  it('defers voice when initialization fails, then retries cleanly', async () => {
    home = await createSchemaHome('station-coldstart-retry-');
    await new ConfigLoader({ projectHomeDir: home }).mutateAppConfig(() => ({
      registryTrust: { profiles: [] },
    }));
    const port = TEST_PORT;
    runtime = new StationRuntime({
      projectHomeDir: home,
      port,
      host: '127.0.0.1',
    });
    const policies = (
      runtime as unknown as { orchestrationEventStore: EventStore }
    ).orchestrationEventStore.createRegistryTrustPolicyDecisions();
    const eventLog = (
      runtime as unknown as {
        eventLog: { loadRecentEvents(): Promise<void> };
      }
    ).eventLog;
    const originalLoad = eventLog.loadRecentEvents.bind(eventLog);
    const failure = new Error('deterministic startup failure');
    eventLog.loadRecentEvents = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockImplementation(originalLoad);
    vi.mocked(attachVoiceWebSocket).mockClear();
    routeMocks.deferServerFactory = true;

    await expect(runtime.initialize()).rejects.toBe(failure);
    expect(policies.read()).toBeNull();
    expect(attachVoiceWebSocket).not.toHaveBeenCalled();
    expect(routeMocks.servicePairs).toHaveLength(1);
    const failedVoltAgent = (
      runtime as unknown as {
        voltAgent: { shutdown: ReturnType<typeof vi.fn> };
      }
    ).voltAgent;
    expect(
      routeMocks.servicePairs[0].schedulerService.stop,
    ).toHaveBeenCalledTimes(1);
    expect(
      routeMocks.servicePairs[0].notificationService.shutdown,
    ).toHaveBeenCalledTimes(1);
    expect(failedVoltAgent.shutdown).toHaveBeenCalledTimes(1);
    // #6654: Station, not VoltAgent, owns its API server. A boot that fails
    // after the server started stops it before stopping the framework.
    const failedServer = vi.mocked(stationHttpServer).mock.results.at(-1)!
      .value as {
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    };
    expect(failedServer.start).toHaveBeenCalledTimes(1);
    expect(failedServer.stop).toHaveBeenCalledTimes(1);
    expect(failedServer.stop.mock.invocationCallOrder[0]).toBeLessThan(
      failedVoltAgent.shutdown.mock.invocationCallOrder[0]!,
    );

    await expect(runtime.initialize()).resolves.toBeUndefined();
    const retriedServer = vi.mocked(stationHttpServer).mock.results.at(-1)!
      .value as {
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    };
    expect(retriedServer).not.toBe(failedServer);
    expect(retriedServer.start).toHaveBeenCalledTimes(1);
    expect(policies.read()?.identity.configured).toBe(true);
    expect(attachVoiceWebSocket).toHaveBeenCalledTimes(1);
    expect(attachVoiceWebSocket).toHaveBeenCalledWith(
      port + 2,
      expect.anything(),
      '127.0.0.1',
      expect.objectContaining({
        redeemTicket: expect.any(Function),
        browserOrigins: stationBrowserOriginsFor(port).browserOrigins,
      }),
    );
    expect(retriedServer.stop).not.toHaveBeenCalled();
    await runtime.shutdown();
    runtime = undefined;
    expect(retriedServer.stop).toHaveBeenCalledTimes(1);
  });

  it('failed initialization blocks replacement while search retirement is pending, then a fresh hosted owner really reads', async ({
    skip,
  }) => {
    skip(process.platform === 'win32', hostedSkipReason);
    home = await createSchemaHome('station-search-init-retry-');
    const registry = parseHostedTenantRegistry({
      schemaVersion: 1,
      tenants: [{ id: tenantId('alpha'), authority: 'alpha.station.test' }],
    });
    const registryPath = join(home, 'hosted-tenants.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        schemaVersion: registry.schemaVersion,
        tenants: registry.tenants,
      }),
    );
    process.env[hostedRegistryFileEnv] = registryPath;
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const subject = runtime as unknown as {
      eventLog: { loadRecentEvents(): Promise<void> };
      orchestrationEventStore: EventStore;
      runtimeSearch?: RuntimeSearch;
    };
    const originalLoad = subject.eventLog.loadRecentEvents.bind(
      subject.eventLog,
    );
    let oldSearch!: RuntimeSearch;
    let retirementBlocked = true;
    const failure = new Error('post-routes search retry fixture');
    subject.eventLog.loadRecentEvents = vi
      .fn()
      .mockImplementationOnce(async () => {
        oldSearch = subject.runtimeSearch!;
        const retire =
          oldSearch.retireAfterFailedInitialization.bind(oldSearch);
        vi.spyOn(
          oldSearch,
          'retireAfterFailedInitialization',
        ).mockImplementation(() =>
          retirementBlocked
            ? Promise.resolve({ state: 'winding-down' })
            : retire(),
        );
        throw failure;
      })
      .mockImplementation(originalLoad);
    await expect(runtime.initialize()).rejects.toBeInstanceOf(AggregateError);
    expect(subject.runtimeSearch).toBe(oldSearch);
    expect(routeMocks.configureRuntimeRoutes).toHaveBeenCalledTimes(1);
    await expect(runtime.initialize()).rejects.toThrow('still retiring');
    expect(routeMocks.configureRuntimeRoutes).toHaveBeenCalledTimes(1);
    retirementBlocked = false;
    const store = subject.orchestrationEventStore;
    store.upsertSession({
      provider: 'claude',
      threadId: 'new-hosted-session',
      status: 'ready',
      controlMode: 'read-only-attached',
      createdAt: '2026-09-04T00:00:00Z',
      updatedAt: '2026-09-04T00:00:00Z',
      tenantExecutionContext: {
        tenantId: tenantId('alpha'),
        source: 'session',
      },
    });
    store.appendEvent({
      eventId: 'new-start',
      provider: 'claude',
      threadId: 'new-hosted-session',
      sessionId: 'new-hosted-session',
      createdAt: '2026-09-04T00:00:00Z',
      method: 'session.started',
      metadata: { userId: 'owner' },
    });
    store.appendEvent({
      eventId: 'new-message',
      provider: 'claude',
      threadId: 'new-hosted-session',
      turnId: 'new-turn',
      createdAt: '2026-09-04T00:00:01Z',
      method: 'turn.started',
      prompt: 'cobalt after retry',
    });
    await runtime.initialize();
    expect(oldSearch.inspect().phase).toBe('closed');
    expect(subject.runtimeSearch).not.toBe(oldSearch);
    const context = {
      authority: sessionReadAuthorityFromRequest(
        'owner',
        { tenantId: tenantId('alpha') },
        registry,
      ),
      current: () => true,
    };
    const request = {
      version: UNIFIED_SEARCH_V1,
      query: 'cobalt',
      filters: { kinds: ['message' as const] },
    };
    expect(await subject.runtimeSearch!.search(request, context)).toMatchObject(
      { results: [{ scope: { sessionId: 'new-hosted-session' } }] },
    );
    expect(
      await subject.runtimeSearch!.open(
        {
          kind: 'session-message',
          sessionId: 'new-hosted-session',
          matchedEventId: 'new-message',
        },
        context,
      ),
    ).toMatchObject({ state: 'resolved' });
    expect(await oldSearch.search(request, context)).toMatchObject({
      state: 'unavailable',
      results: [],
    });
    expect(
      await oldSearch.open(
        { kind: 'session', sessionId: 'new-hosted-session' },
        context,
      ),
    ).toEqual({ state: 'unavailable' });
    // Real worker retirement can truthfully return winding-down. Settle this
    // test's reader before the general runtime fixture teardown releases home.
    await expect
      .poll(
        async () =>
          (await subject.runtimeSearch!.retireAfterFailedInitialization())
            .state,
        { timeout: 5_000 },
      )
      .toBe('closed');
  });

  it('settles async route-service readiness before capturing agent configuration', async () => {
    home = await createSchemaHome('station-coldstart-route-ready-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });

    const captureSpy = vi.spyOn(
      runtime as unknown as {
        captureAgentConfigurationRevisions(): {
          provider: number;
          appConfig: number;
        };
      },
      'captureAgentConfigurationRevisions',
    );

    const started = vi.spyOn(UsageTelemetryService.prototype, 'stationStarted');
    try {
      await expect(runtime.initialize()).resolves.toBeUndefined();
      expect(captureSpy).toHaveBeenCalled();
      await runtime.shutdown();
      runtime = undefined;
      // The fixture removes the home immediately after shutdown.
      expect(started.mock.settledResults).toMatchObject([
        { type: 'fulfilled' },
      ]);
    } finally {
      captureSpy.mockRestore();
      started.mockRestore();
    }
  });

  it('applies a changed policy with a pinned provider present and fences its old composition without blocking startup', async () => {
    home = await createSchemaHome('station-coldstart-pinned-policy-');
    const fixture = await installSignedStartupProvider(home);
    await new ConfigLoader({ projectHomeDir: home }).mutateAppConfig(() => ({
      registryTrust: { profiles: [] },
    }));
    const globals = globalThis as typeof globalThis & {
      __stationSignedStartupImports?: number;
    };
    const before = globals.__stationSignedStartupImports ?? 0;
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    await expect(runtime.initialize()).resolves.toBeUndefined();
    expect(globals.__stationSignedStartupImports).toBeGreaterThan(before);
    const internal = runtime as unknown as {
      orchestrationEventStore: EventStore;
      agentConfigurationMutationQueue: Promise<unknown>;
      reconcileAgentConfigurationSources(): Promise<void>;
      getStableAgentConfigurationRevision(): number | null;
    };
    const decision = internal.orchestrationEventStore
      .createRegistryTrustPolicyDecisions()
      .read();
    expect(decision?.epoch).not.toBe(fixture.applied?.epoch);
    expect(decision?.identity.profiles).toEqual([]);
    expect(
      listProviders('branding').some(
        (entry) => entry.source === fixture.pluginName,
      ),
    ).toBe(false);
    const journal =
      internal.orchestrationEventStore.createPackageMcpAdmissionJournal();
    const selected = journal.currentInstallation(fixture.pluginName);
    if (selected.state !== 'observed')
      throw new Error('Missing pinned selection');
    expect(journal.admissionOpen(selected.installation)).toBe(false);
    await internal.agentConfigurationMutationQueue;
    await internal.reconcileAgentConfigurationSources();
    expect(internal.getStableAgentConfigurationRevision()).not.toBeNull();
  });

  it('rejects a foreign selected-package change across startup capture and recovers on retry', async () => {
    home = await createSchemaHome('station-coldstart-selected-generation-');
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const peer = new EventStore(getOrchestrationDatabasePath(home));
    const internal = runtime as any;
    await internal.configLoader.mutateAppConfig(() => ({
      registryTrust: { profiles: [] },
    }));
    const policyDecisions = peer.createRegistryTrustPolicyDecisions();
    expect(policyDecisions.read()).toBeNull();
    const capture = internal.captureAgentConfigurationRevisions.bind(runtime);
    let count = 0;
    const captureSpy = vi
      .spyOn(internal, 'captureAgentConfigurationRevisions')
      .mockImplementation(() => {
        const before = capture();
        if (++count === 1) {
          const selected = peer
            .createPackageMcpAdmissionJournal()
            .recordInstallation({
              pluginId: 'startup-fingerprint-fixture',
              contentDigest: `sha256:${'a'.repeat(64)}`,
              previous: null,
            });
          expect(selected.state).toBe('recorded');
        }
        return before;
      });
    const ready = vi.spyOn(internal, 'recordLoadedConfigurationRevisions');
    try {
      await expect(runtime.initialize()).rejects.toThrow(
        'Runtime configuration changed while startup agents were being constructed',
      );
      expect(captureSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(ready).not.toHaveBeenCalled();
      expect(policyDecisions.read()).toBeNull();
      expect(internal.getStableAgentConfigurationRevision()).toBeNull();
      await expect(runtime.initialize()).resolves.toBeUndefined();
      // Startup may already have queued a normal configuration notification.
      // Observe its owning queue rather than treating in-flight work as ready.
      await internal.agentConfigurationMutationQueue;
      expect(internal.getStableAgentConfigurationRevision()).not.toBeNull();
      expect(policyDecisions.read()?.identity.configured).toBe(true);
    } finally {
      captureSpy.mockRestore();
      ready.mockRestore();
      peer.close();
    }
  });

  it('does not report runtime readiness before Kit lifecycle discovery settles', async () => {
    home = await createSchemaHome('station-coldstart-kit-ready-');
    let releaseDiscovery!: () => void;
    routeMocks.kitLifecycleReady = new Promise<void>((resolve) => {
      releaseDiscovery = resolve;
    });
    releaseKitDiscovery = () => releaseDiscovery();
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });

    let settled = false;
    const initialization = runtime.initialize().finally(() => {
      settled = true;
    });
    await awaitRouteConfiguration(initialization);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    releaseDiscovery();
    await expect(initialization).resolves.toBeUndefined();
  });

  it('fails runtime readiness when Kit lifecycle discovery rejects', async () => {
    home = await createSchemaHome('station-coldstart-kit-failure-');
    let rejectDiscovery!: (error: Error) => void;
    routeMocks.kitLifecycleReady = new Promise<void>((_resolve, reject) => {
      rejectDiscovery = reject;
    });
    releaseKitDiscovery = () =>
      rejectDiscovery(new Error('Kit fixture cleanup'));
    // Observe the intentionally rejected fixture promise immediately. The
    // runtime must still receive the original promise and fail readiness, but
    // route registration can occur before runInitialize reaches its await.
    void routeMocks.kitLifecycleReady.catch(() => undefined);
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });

    const initialization = runtime
      .initialize()
      .catch((error: unknown) => error);
    await awaitRouteConfiguration(initialization);
    rejectDiscovery(new Error('Kit lifecycle discovery failed'));
    const initializationError = await initialization;
    expect(initializationError).toBeInstanceOf(Error);
    expect((initializationError as Error).message).toContain(
      'Kit lifecycle discovery failed',
    );
  });

  it('attempts every route-service cleanup and preserves initialization failures', async () => {
    home = await createSchemaHome('station-coldstart-cleanup-failure-');
    const schedulerFailure = new Error('scheduler cleanup failed');
    const notificationFailure = new Error('notification cleanup failed');
    const services = {
      schedulerService: {
        countRunning: () => 0,
        stop: vi
          .fn()
          .mockRejectedValueOnce(schedulerFailure)
          .mockResolvedValue(undefined),
      },
      notificationService: {
        shutdown: vi
          .fn()
          .mockImplementationOnce(async () => {
            throw notificationFailure;
          })
          .mockResolvedValue(undefined),
      },
      kitLifecycleReady: Promise.resolve(),
    };
    routeMocks.configureRuntimeRoutes.mockImplementationOnce(() => {
      routeMocks.servicePairs.push(services);
      return services;
    });
    runtime = new StationRuntime({
      projectHomeDir: home,
      port: TEST_PORT,
      host: '127.0.0.1',
    });
    const primaryFailure = new Error('initialization failed');
    (
      runtime as unknown as {
        eventLog: { loadRecentEvents: ReturnType<typeof vi.fn> };
      }
    ).eventLog.loadRecentEvents = vi.fn().mockRejectedValue(primaryFailure);

    await expect(runtime.initialize()).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [primaryFailure, schedulerFailure, notificationFailure],
    });
    expect(services.schedulerService.stop).toHaveBeenCalledTimes(1);
    expect(services.notificationService.shutdown).toHaveBeenCalledTimes(1);
    expect(
      (
        runtime as unknown as {
          voltAgent: { shutdown: ReturnType<typeof vi.fn> };
        }
      ).voltAgent.shutdown,
    ).toHaveBeenCalledTimes(1);
  });

  it('preserves an explicit programmatic port 0 without defaulting it', async () => {
    home = await createSchemaHome('station-port-zero-');
    runtime = new StationRuntime({ projectHomeDir: home, port: 0 });

    expect((runtime as unknown as { port: number }).port).toBe(0);

    await runtime.shutdown();
    runtime = undefined;
  });

  it('holds home runtime ownership from construction until clean shutdown', async () => {
    home = await createSchemaHome('station-home-runtime-lease-');
    runtime = new StationRuntime({ projectHomeDir: home, port: TEST_PORT });
    const backupDir = `${home}-backup`;
    try {
      expect(() =>
        createStationHomeBackup({ homeDir: home, outputDir: backupDir }),
      ).toThrow(/must be inactive before backup/);
      await runtime.shutdown();
      runtime = undefined;
      expect(
        createStationHomeBackup({ homeDir: home, outputDir: backupDir })
          .backupDir,
      ).toBe(backupDir);
    } finally {
      rmDirSyncRetrying(backupDir);
    }
  });
});
