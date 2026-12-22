/**
 * Private memory graduated on 2026-12-21. Its brief, which goes to the chat's
 * model provider, is now the default-on `privateMemoryBrief` setting, and a
 * home that had the preview saved off starts with it off. This drives the
 * real startup lift and the real `configureRuntimeRoutes` composition, then
 * gives the brief gate the composition built to the real brief provider over
 * a person's confirmed memory: saved off, a new chat gets no brief; saved on,
 * it gets the memory.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  candidate,
  claim,
  OWNER,
} from '../../../knowledge-store/__tests__/memory-claim-fixtures.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { createMemoryBriefProvider } from '../../../knowledge-store/memory-brief-provider.js';
import { MemoryReviewService } from '../../../knowledge-store/memory-review.js';
import { MemoryRootManager } from '../../../knowledge-store/memory-root.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { liftRetiredPreviewChoices } from '../../../services/feature-previews/retired-preview-choices.js';
import { createLogger } from '../../../utils/logger.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

const makeTempDir = trackTempDirs();
const owner = sessionReadAuthorityFromRequest(OWNER, undefined, undefined);
afterEach(() => vi.unstubAllEnvs());

/** The brief gate each composition handed to the brief provider. */
const composed = vi.hoisted(() => ({ gates: [] as (() => boolean)[] }));

vi.mock(
  '../../../knowledge-store/memory-brief-provider.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../../knowledge-store/memory-brief-provider.js')
      >();
    return {
      ...actual,
      createMemoryBriefProvider: (
        deps: Parameters<typeof actual.createMemoryBriefProvider>[0],
      ) => {
        composed.gates.push(deps.enabled);
        return actual.createMemoryBriefProvider(deps);
      },
    };
  },
);

vi.mock('../runtime-route-support.js', () => {
  const runtimeSupportStub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: runtimeSupportStub,
      notificationService: runtimeSupportStub,
      attentionProjection: runtimeSupportStub,
      webPushService: runtimeSupportStub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => runtimeSupportStub,
  };
});

/** Answers every unlisted member with an inert, non-thenable proxy. */
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get(target, property) {
      if (property in target) return Reflect.get(target, property);
      const proxy: unknown = new Proxy(() => undefined, {
        get: (_target, property) => (property === 'then' ? undefined : proxy),
      });
      return proxy;
    },
  }) as T;
}

/** A home whose Private memory preview an older build saved, after the startup lift. */
async function liftedHome(saved: boolean) {
  const home = makeTempDir('station-private-memory-brief-');
  mkdirSync(join(home, 'config'), { recursive: true, mode: 0o700 });
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  const olderBuild = new FeaturePreviewRegistry(
    home,
    createLogger({ name: 'private-memory-brief-test', level: 'error' }),
  );
  olderBuild.bind({
    id: 'private-memory',
    label: 'Private memory',
    description: '',
  });
  await olderBuild.setEnabled('private-memory', saved);
  const configLoader = new ConfigLoader({ projectHomeDir: home });
  await liftRetiredPreviewChoices(home, configLoader, (id, error) => {
    throw new Error(`The ${id} lift failed: ${String(error)}`);
  });
  return { home, configLoader };
}

/** The real composition on a personal host; returns the brief gate it built. */
async function composedBriefGate(home: string, configLoader: ConfigLoader) {
  const before = composed.gates.length;
  const context = deepStub({
    projectMembership: undefined,
    projectSharedTasks: undefined,
    deploymentAuthentication: undefined,
    localAccounts: undefined,
    applicationSessions: undefined,
    app: new Hono(),
    port: 4321,
    appConfig: configLoader.readAppConfigSync(),
    getLiveAppConfig: () => configLoader.readAppConfigSync(),
    configLoader,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    activeAgents: new Map(),
    agentService: { listAgents: () => [] },
    agentMetadataMap: new Map(),
    agentFixedTokens: new Map(),
    agentTools: new Map(),
    agentStats: new Map(),
    agentStatus: new Map(),
    memoryAdapters: new Map(),
    metricsLog: [],
    monitoringEvents: [],
    orchestrationEventStore: deepStub({
      sessionTurnBoundaryAuthority: () => ({
        reconcile: () => ({ kind: 'available', interrupted: [] }),
      }),
    }),
    taskGraphService: { listTasks: () => [] },
    projectService: { listProjects: () => [], getProject: () => undefined },
  });
  Reflect.set(context as object, 'buildRuntimeContext', () => context);
  const result = await configureRuntimeRoutes(
    context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
  );
  await result.kitLifecycleReady;
  await result.deviceToolchainService?.shutdown();
  expect(composed.gates.length).toBe(before + 1);
  return composed.gates.at(-1)!;
}

/** The brief provider over one confirmed memory, behind the composed gate. */
async function briefFor(home: string, gate: () => boolean) {
  vi.stubEnv('STATION_HOME', home);
  const persistence = new FileStorageAdapter(home);
  const manager = new MemoryRootManager(
    new KnowledgeStoreProvider(persistence),
    persistence,
    home,
    () => true,
  );
  const review = new MemoryReviewService({ manager, home });
  const root = await manager.ensureRoot(owner, () => {});
  const memory = claim({
    subject: 'Billing',
    property: 'region',
    value: 'eu-west-1',
    excerpt: 'Billing runs in eu-west-1.',
  });
  await manager.propose(
    owner,
    root,
    () => {},
    candidate(memory),
    { agent: 'dream', proposal: 'Distilled memory' },
    'agent:dream',
    'seed-1',
  );
  await review.decide(
    owner,
    root,
    () => {},
    `memory-change.${memory.id.replace(/^sha256:/, '').slice(0, 32)}`,
    { outcome: 'accept' },
    'human',
  );
  const provider = createMemoryBriefProvider({
    manager,
    review,
    enabled: gate,
    authority: () => owner,
    isRequestCurrent: () => true,
    mayReadRoot: async () => true,
    guardReadResponse: async (_request, _roots, response) => response,
  });
  return provider(new Request('http://station.test/chat'), {
    conversationId: 'new-chat',
  });
}

test('a saved "off" for Private memory keeps the brief out of a new chat', async () => {
  const { home, configLoader } = await liftedHome(false);
  expect(configLoader.readAppConfigSync().privateMemoryBrief).toBe(false);
  const gate = await composedBriefGate(home, configLoader);
  expect(gate()).toBe(false);
  expect(await briefFor(home, gate)).toBeNull();
});

test('a saved "on" for Private memory briefs a new chat with the confirmed memory', async () => {
  const { home, configLoader } = await liftedHome(true);
  expect(configLoader.readAppConfigSync().privateMemoryBrief).toBeUndefined();
  const gate = await composedBriefGate(home, configLoader);
  expect(gate()).toBe(true);
  const brief = await briefFor(home, gate);
  expect(brief?.entries).toBe(1);
  expect(brief?.text).toContain(
    '[stated · confirmed] Billing: region = eu-west-1',
  );
});
