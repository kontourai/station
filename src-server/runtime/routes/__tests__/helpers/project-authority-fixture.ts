import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import { Hono } from 'hono';
import { afterEach, expect, vi } from 'vitest';
import { trackTempDirs } from '../../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../../domain/file-storage-adapter.js';
import { KnowledgeStoreProvider } from '../../../../knowledge-store/knowledge-store-provider.js';
import { LanceDBProvider } from '../../../../providers/lancedb-provider.js';
import { FeaturePreviewRegistry } from '../../../../services/feature-previews/feature-preview-registry.js';
import type { FlowRunService } from '../../../../services/flow/flow-run-service.js';
import type { FlowRunProject } from '../../../../services/flow/stopped-flow-runs.js';
import { createApplicationSessionRuntime } from '../../../../services/identity/application-session-runtime.js';
import { deploymentAccountPrincipal } from '../../../../services/identity/deployment-authentication-service.js';
import { loadLocalAccounts } from '../../../../services/identity/local-account-runtime.js';
import { KnowledgeService } from '../../../../services/knowledge/knowledge-service.js';
import { EventBus } from '../../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../../services/orchestration/event-store.js';
import { FileTreeService } from '../../../../services/projects/file-tree-service.js';
import { ProjectManifestStore } from '../../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../../services/projects/project-service.js';
import { stationShortNames } from '../../../../services/projects/project-short-names.js';
import { TaskGraphService } from '../../../../services/projects/task-graph-service.js';
import { EnvironmentSecurityService } from '../../../../services/ssh/environment-security-service.js';
import * as gitProcess from '../../../../utils/git-exec.js';
import { createLogger } from '../../../../utils/logger.js';
import { configureRuntimeRoutes } from '../../runtime-routes.js';

/** A test that needs the real Inbox composes it here, from the real options. */
export const fixtureSupport: {
  attention?: (
    flowRunService: FlowRunService,
    options: { flowRunProjects?: () => readonly FlowRunProject[] },
  ) => unknown;
} = {};

vi.mock('../../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: (
      _context: unknown,
      flowRunService: FlowRunService,
      options: Parameters<NonNullable<typeof fixtureSupport.attention>>[1],
    ) => ({
      schedulerService: stub,
      notificationService: stub,
      attentionProjection:
        fixtureSupport.attention?.(flowRunService, options) ?? stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
  };
});

function deepCallable(): unknown {
  return new Proxy(() => undefined, {
    get: (_target, property) =>
      property === 'then' ? undefined : deepCallable(),
    apply: () => deepCallable(),
  });
}
function deepStub<T extends object>(overrides: T): T {
  return new Proxy(overrides, {
    get: (target, key) =>
      key in target ? Reflect.get(target, key) : deepCallable(),
  });
}

export const fixtureOrigin = 'https://station.example.test';
const makeTempDir = trackTempDirs();
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
  fixtureSupport.attention = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const origin = fixtureOrigin;
const operator = humanPrincipal('fixture', 'operator', 'Operator');
const authority = {
  current: async () => ({ principal: operator, verifiedEmails: [] }),
  operator: async () => {},
};

/** The Station's operator, for the membership service itself. */
export const operatorAuthority = authority;

export async function projectAuthorityFixture() {
  const root = realpathSync(makeTempDir('project-operator-boundary-'));
  const home = join(root, 'data');
  mkdirSync(join(home, 'security'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'home'));
  mkdirSync(join(root, 'root'));
  vi.stubEnv('STATION_HOME', join(root, 'home'));
  vi.stubEnv('STATION_ROOT', join(root, 'root'));
  vi.stubEnv('ALLOWED_ORIGINS', origin);
  const security = new EnvironmentSecurityService({ homeDir: home });
  await security.initialize();
  // One Station, one id: channels, membership and accounts all name it.
  const stationId = security.devicePairing.environmentId();
  const logger = createLogger({
    name: 'project-operator-boundary-test',
    level: 'error',
  });
  const featurePreviews = new FeaturePreviewRegistry(home, logger);

  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  const git = async (...args: string[]) =>
    (
      await gitProcess.execGit(args, { cwd: checkout, timeout: 5000 })
    ).stdout.trim();
  await git('init', '-b', 'main');
  const storage = new FileStorageAdapter(home);
  const manifests = new ProjectManifestStore(home, storage);
  /** What the choice of a short name put into the log. */
  const reports: { message: string; meta: object }[] = [];
  const projects = new ProjectService(
    storage,
    manifests,
    undefined,
    stationShortNames({
      homeDir: home,
      events: {
        chatProjects: () => store.chatProjects(),
      },
      tasks: () => graph.listTasks(),
      report: (message, meta) => reports.push({ message, meta }),
    }),
  );
  const membership = createProjectMembershipRuntime(home, stationId, storage);
  closers.push(() => membership.close());
  const accounts = await loadLocalAccounts(
    { publicOrigin: origin },
    { stationId, homeDirectory: home },
    membership.service,
  );
  security.devicePairing.setAccountDirectory(accounts.accountDirectory);
  closers.push(() => accounts.service.close());
  const applicationSessions = createApplicationSessionRuntime(
    home,
    stationId,
    accounts,
    (value) => security.devicePairing.identifyDevice(value),
  );
  if (applicationSessions) closers.push(() => applicationSessions.close());
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  closers.push(() => {
    store.close();
  });
  const graph = new TaskGraphService(home, {
    resolveProjectWorkspace: () => checkout,
  });
  let app = new Hono();
  const eventBus = new EventBus();
  // Its folder lies in this Station's home, so no other Station uses it.
  vi.stubEnv('STATION_HOME', home);
  const searchIndex = new LanceDBProvider({ dataDir: join(home, 'vectordb') });
  vi.stubEnv('STATION_HOME', join(root, 'home'));
  const scopedTerminals: { sessions?: { dispose(): Promise<void> } } = {};
  closers.push(() => scopedTerminals.sessions?.dispose());
  const context = deepStub({
    app,
    port: 4321,
    host: '127.0.0.1',
    appConfig: {},
    configLoader: {
      getProjectHomeDir: () => home,
      loadAppConfig: async () => ({}),
      mutateAppConfig: async (mutate: (value: object) => object) => mutate({}),
    },
    logger,
    featurePreviews,
    agentService: deepStub({ listAgents: async () => [] }),
    projectMembership: membership.service,
    projectSharedTasks: membership.sharedTasks,
    deploymentAuthentication: accounts,
    localAccounts: accounts,
    applicationSessions,
    storageAdapter: storage,
    knowledgeService: new KnowledgeService(
      () => searchIndex,
      () => null,
      home,
      storage,
    ),
    knowledgeStoreProvider: new KnowledgeStoreProvider(storage),
    projectService: projects,
    fileTreeService: new FileTreeService(),
    taskGraphService: graph,
    orchestrationEventStore: store,
    // The routes put real terminals here. A stub would claim to have history.
    scopedTerminals,
    // No chat is running. Left to the stub, the active-turn read answers a
    // proxy whose length is never 0, so Delete would wait on invented chats.
    orchestrationService: deepStub({
      listActiveTurnThreadIds: () => [],
      // Nor did one reach an engine: the stub's answer would count as yes.
      mayHaveReachedEngine: () => false,
    }),
    environmentSecurityService: security,
    eventBus,
    activeAgents: new Map(),
    agentMetadataMap: new Map(),
    agentFixedTokens: new Map(),
    agentTools: new Map(),
    agentStats: new Map(),
    agentStatus: new Map(),
    memoryAdapters: new Map(),
    metricsLog: [],
    monitoringEvents: [],
  });
  Reflect.set(context, 'buildRuntimeContext', () => context);
  const compose = async () => {
    const composed = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    await composed.kitLifecycleReady;
    return composed;
  };
  let runtime = await compose();
  const closeRooms = async () => {
    await runtime.projectTaskRoomRuntime?.close();
    await runtime.projectRoomRuntime.close();
  };
  closers.push(closeRooms);
  /** The routes and rooms once more over the same home, as after a stop. */
  const restart = async () => {
    await closeRooms();
    app = new Hono();
    Reflect.set(context, 'app', app);
    runtime = await compose();
  };
  const project = await projects.createProject({
    name: 'Review Project',
    slug: 'review-project',
    workingDirectory: checkout,
  });
  const { scope } = await membership.service.enable(
    project.slug,
    project.id,
    authority,
  );
  const people: Array<{
    name: string;
    principal: PrincipalRef;
    cookie: string;
    credential: string;
  }> = [];
  for (const [username, name, role] of [
    ['fixturecontributor', 'Contributor fixture', 'contributor'],
    ['fixtureadmin', 'Admin fixture', 'admin'],
  ] as const) {
    const invitation = await membership.service.invite(
      scope,
      {
        email: null,
        role,
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      },
      authority,
    );
    const credentials = { username, password: 'Room fixture password 12345' };
    const signup = await accounts.service.handle(
      new Request(`${origin}/api/account-auth/sign-up/username`, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'x-station-invitation': invitation.token,
        },
        body: JSON.stringify({ ...credentials, name }),
      }),
      '/sign-up/username',
    );
    expect(signup.status, await signup.clone().text()).toBe(200);
    const login = await accounts.service.handle(
      new Request(`${origin}/api/account-auth/sign-in/username`, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      }),
      '/sign-in/username',
    );
    expect(login.status, await login.clone().text()).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    const authenticated = await accounts.service.authenticate(
      new Request(origin, { headers: { Cookie: cookie } }),
    );
    if (authenticated.kind !== 'authenticated')
      throw new Error(`local login: ${authenticated.kind}`);
    await membership.service.accept(invitation.token, {
      current: async () => ({
        principal: authenticated.principal,
        verifiedEmails: [],
      }),
      operator: async () => {},
    });
    const pairing = security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: origin,
      scope: 'orchestration:read orchestration:operate',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
      requesterPosition: 'unproven',
      source: 'same-origin',
      accountCandidate: {
        issuer: accounts.service.describe().issuer,
        subject: authenticated.session.subject,
        displayName: name,
      },
      accountCandidateSessionId: 'candidate-proof',
      requireAccountBinding: true,
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      {
        principalId: deploymentAccountPrincipal(
          accounts.service.describe().issuer,
          authenticated.session.subject,
          name,
        ).id,
        kind: 'account',
      },
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const paired = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    people.push({
      name,
      principal: authenticated.principal,
      cookie,
      credential: paired.credential,
    });
  }
  const request = (
    person: (typeof people)[number],
    path: string,
    init: RequestInit = {},
  ) =>
    app.request(`${origin}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${person.credential}`,
        Cookie: person.cookie,
        Origin: origin,
        ...(init.headers ?? {}),
      },
    });
  const owner = security.devicePairing.mintDeviceSession({
    endpoint: origin,
    deviceName: 'Owner fixture',
    locality: 'home-possession',
    mintKind: 'local-grant',
  });
  const operatorRequest = (path: string, init: RequestInit = {}) =>
    app.request(`${origin}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${owner.credential}`,
        Origin: origin,
        ...(init.headers ?? {}),
      },
    });
  return {
    restart,
    app,
    store,
    membership,
    scope,
    security,
    storage,
    projects,
    project,
    home,
    people,
    request,
    operatorRequest,
    featurePreviews,
    checkout,
    graph,
    reports,
    events: store,
  };
}
