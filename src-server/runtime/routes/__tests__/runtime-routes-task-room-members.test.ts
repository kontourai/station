import { hash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '@kontourai/relay';
import {
  AGENT_AUDIENCE_VERSION,
  AGENT_SHARED_TURNS_VERSION,
} from '@kontourai/station-contracts/agent';
import {
  WRITTEN_FOR_HEADER,
  WRITTEN_FOR_SOMEBODY_ELSE_CODE,
} from '@kontourai/station-contracts/application-session';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import type { ProjectSharedTaskPresence } from '@kontourai/station-contracts/project-shared-task';
import {
  isSharedResultRef,
  type SharedResultRef,
  type SharedWorkCapability,
  type SharedWorkRecord,
  TASK_ROOM_SHARED_CONTEXT_VERSION,
  TASK_ROOM_SHARED_WORK_VERSION,
} from '@kontourai/station-contracts/task-room-work';
import { UNIFIED_SEARCH_V1 } from '@kontourai/station-contracts/unified-search';
import type { ProjectWorktreesRead } from '@kontourai/station-contracts/workspace-isolation';
import * as childWorkload from '@kontourai/station-shared/child-workload';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { awaitSessionAttachmentSettled } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { DEFAULT_OLLAMA_BASE_URL } from '../../../constants.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { parseProjectPortableIdentity } from '../../../domain/project-identity-record.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { AgentService } from '../../../services/agents/agent-service.js';
import { GitReviewWorkspaceSource } from '../../../services/evidence/git-review-workspace-source.js';
import { ReviewEvidenceModule } from '../../../services/evidence/review-evidence-module.js';
import { FileReviewReceiptStore } from '../../../services/evidence/review-receipt-store.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { createApplicationSessionRuntime } from '../../../services/identity/application-session-runtime.js';
import { deploymentAccountPrincipal } from '../../../services/identity/deployment-authentication-service.js';
import { loadLocalAccounts } from '../../../services/identity/local-account-runtime.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { FileTreeService } from '../../../services/projects/file-tree-service.js';
import { ProjectManifestStore } from '../../../services/projects/project-manifest-store.js';
import { createProjectMembershipRuntime } from '../../../services/projects/project-membership-runtime.js';
import { ProjectService } from '../../../services/projects/project-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { TaskRoomConversationModule } from '../../../services/projects/task-room-conversation-module.js';
import { WorktreeOutputSettlementService } from '../../../services/projects/worktree-output-settlement-service.js';
import { WorktreeProvisioningService } from '../../../services/projects/worktree-provisioning-service.js';
import { createRuntimeSearch } from '../../../services/search/runtime-search.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import * as gitProcess from '../../../utils/git-exec.js';
import { createLogger } from '../../../utils/logger.js';
import { STATION_OWNER_ONLY_SIGNED_IN } from '../../bootstrap/account-bound-device-gate.js';
import { composeLearningReviewRuntime } from '../../learning-review-runtime.js';
import { createCanonicalTaskSourceReader } from '../../task-source-read-authority.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: stub,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
  };
});

// The gate for other people closes most addresses before their route. Held
// open here, the routes show what they refuse by themselves.
const personGate = vi.hoisted(() => ({ open: false }));
vi.mock(
  '../../bootstrap/account-bound-device-gate.js',
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import('../../bootstrap/account-bound-device-gate.js')
      >();
    return {
      ...actual,
      installPersonGate: (
        app: Parameters<typeof actual.installPersonGate>[0],
        deps: Parameters<typeof actual.installPersonGate>[1],
      ) =>
        actual.installPersonGate(app, {
          ...deps,
          personHeldToProjects: async (request) =>
            !personGate.open && (await deps.personHeldToProjects(request)),
        }),
    };
  },
);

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

const makeTempDir = trackTempDirs();
const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  personGate.open = false;
  for (const close of closers.splice(0).reverse()) await close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const origin = 'https://station.example.test';
const operator = humanPrincipal('fixture', 'operator', 'Operator');
const authority = {
  current: async () => ({ principal: operator, verifiedEmails: [] }),
  operator: async () => {},
};

async function fixture(
  options: {
    codeReviewCheckout?: boolean;
    legacyConversationRead?: () => Promise<unknown[]>;
    keptWorktrees?: boolean;
    sharedAgent?: boolean;
    learning?: boolean;
    /** An Agent run of the owner's own, whose answer the room can publish. */
    ownersRun?: boolean;
    search?: boolean;
  } = {},
) {
  const root = realpathSync(makeTempDir('task-room-members-'));
  const home = join(root, 'data');
  mkdirSync(join(home, 'security'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'home'));
  mkdirSync(join(root, 'root'));
  vi.stubEnv('STATION_HOME', join(root, 'home'));
  vi.stubEnv('STATION_ROOT', join(root, 'root'));
  vi.stubEnv('ALLOWED_ORIGINS', origin);
  const security = new EnvironmentSecurityService({ homeDir: home });
  const { credential: operatorCredential, environmentId: stationId } =
    await security.initialize();
  const logger = createLogger({
    name: 'task-room-members-test',
    level: 'error',
  });
  const featurePreviews = new FeaturePreviewRegistry(home, logger);
  await featurePreviews.setEnabled('task-review', true);
  const checkout = join(root, 'checkout');
  mkdirSync(checkout);
  const git = async (...args: string[]) =>
    (
      await gitProcess.execGit(args, { cwd: checkout, timeout: 5000 })
    ).stdout.trim();
  await git('init', '-b', 'main');
  let base: string | undefined;
  let head: string | undefined;
  if (options.codeReviewCheckout) {
    await git('config', 'user.name', 'Room fixture');
    await git('config', 'user.email', 'room@example.test');
    writeFileSync(join(checkout, 'work.txt'), 'Task source\n');
    await git('add', 'work.txt');
    await git('commit', '-m', 'Task source');
    base = await git('rev-parse', 'HEAD');
    writeFileSync(join(checkout, 'work.txt'), 'Task review change\n');
    await git('commit', '-am', 'Task review change');
    head = await git('rev-parse', 'HEAD');
  }
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  closers.push(() => {
    store.close();
  });
  const generations = options.sharedAgent
    ? store.sharedComputeGenerations()
    : undefined;
  const storage = new FileStorageAdapter(home, undefined, generations);
  const loader = generations
    ? new ConfigLoader({
        projectHomeDir: home,
        sharedComputePublication: generations,
      })
    : undefined;
  if (loader) closers.push(() => loader.dispose());
  const manifests = new ProjectManifestStore(home, storage);
  const projects = new ProjectService(storage, manifests);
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
  const graph = new TaskGraphService(home, {
    resolveProjectWorkspace: () => checkout,
  });
  const app = new Hono();
  const eventBus = new EventBus();
  const orchestration =
    options.keptWorktrees || options.sharedAgent || options.search
      ? new OrchestrationService({
          adapterRegistry: {
            register() {},
            get: () => undefined,
            list: () => [],
          },
          eventBus,
          eventStore: store,
          logger,
        })
      : undefined;
  if (orchestration) closers.push(() => orchestration.shutdown());
  if (options.search && orchestration) {
    orchestration.initialize();
    await awaitSessionAttachmentSettled(orchestration);
  }
  const runtimeSearch =
    options.search && orchestration
      ? createRuntimeSearch({
          stationId,
          tasks: graph,
          transcripts: orchestration,
        })
      : undefined;
  if (runtimeSearch)
    closers.push(async () => {
      await runtimeSearch.close();
    });
  const settlements = options.keptWorktrees
    ? new WorktreeOutputSettlementService({
        store: store.worktreeOutputSettlementStore(),
        worktrees: new WorktreeProvisioningService(),
        pullRequestProviders: () => [],
      })
    : undefined;
  const readSource = createCanonicalTaskSourceReader({
    readTask: (id) => graph.readTaskView(id),
    projects: () => projects.listProjects(),
    shares: membership.sharedTasks,
    membership: membership.service,
    portableProjectId: (slug) =>
      parseProjectPortableIdentity(manifests.readRecord(slug)).id,
  });
  const learningReview = options.learning
    ? composeLearningReviewRuntime(featurePreviews, {
        home,
        authority: 'station:fixture',
        projects: () => projects.listProjects(),
        readTask: (id) => graph.readTaskView(id),
        memory: () => store.taskMemoryStore(),
        mayReadProject: (id, actor) =>
          membership.service
            .admissionsForResolvedPrincipal(actor)
            .some(
              ({ scope, member }) =>
                scope.localProjectId === id &&
                member.status === 'active' &&
                member.actions.includes('view'),
            ),
        mayReadTask: (id, actor, shares) =>
          readSource(id, actor, { operatorInPerson: false, shares }),
        captureRatingEvidence: () => {
          throw new Error('Unexpected private rating lookup');
        },
        messages: async () => {
          throw new Error('Unexpected transcript lookup');
        },
        contributions: () => [],
        projectForSession: () => undefined,
        mayReadSession: () => false,
      })
    : undefined;
  const context = deepStub({
    learningReview,
    app,
    port: 4321,
    host: '127.0.0.1',
    appConfig: {},
    configLoader: loader ?? {
      getProjectHomeDir: () => home,
      loadAppConfig: async () => ({}),
      mutateAppConfig: async (mutate: (value: object) => object) => mutate({}),
    },
    logger,
    featurePreviews,
    agentService: loader
      ? new AgentService(loader, storage, new Map(), new Map(), new Map(), {})
      : deepStub({
          listAgents: async () => [],
          getAgent: async () => ({ name: 'Scout' }),
        }),
    projectMembership: membership.service,
    projectSharedTasks: membership.sharedTasks,
    deploymentAuthentication: accounts,
    localAccounts: accounts,
    applicationSessions,
    storageAdapter: storage,
    knowledgeStoreProvider: new KnowledgeStoreProvider(storage),
    projectService: projects,
    fileTreeService: new FileTreeService(),
    taskGraphService: graph,
    orchestrationEventStore: store,
    ...(runtimeSearch ? { runtimeSearch } : {}),
    environmentSecurityService: security,
    eventBus,
    ...(orchestration
      ? {
          orchestrationService: orchestration,
          worktreeOutputSettlements: () => settlements,
        }
      : options.ownersRun
        ? {
            orchestrationService: deepStub({
              currentConversationSessionId: (id: string) => id,
              readSession: async () => null,
            }),
          }
        : {}),
    activeAgents: new Map(),
    agentMetadataMap: new Map(),
    agentFixedTokens: new Map(),
    agentTools: new Map(),
    agentStats: new Map(),
    agentStatus: new Map(),
    memoryAdapters: new Map(
      options.legacyConversationRead
        ? [['legacy', { queryConversations: options.legacyConversationRead }]]
        : [],
    ),
    metricsLog: [],
    monitoringEvents: [],
  });
  Reflect.set(context, 'buildRuntimeContext', () => context);
  const runtime = configureRuntimeRoutes(
    context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
  );
  await runtime.kitLifecycleReady;
  closers.push(async () => {
    await runtime.projectTaskRoomRuntime?.close();
    await runtime.projectRoomRuntime.close();
  });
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
  const task = await graph.createTask({
    projectId: project.id,
    title: 'Shared task',
  });
  const privateTask = await graph.createTask({
    projectId: project.id,
    title: 'Unshared task',
  });
  const publication = membership.sharedTasks.share({
    scope,
    taskId: task.id,
    taskCreatedAt: task.createdAt,
    sharedBy: operator.id,
  });
  const people: Array<{
    name: string;
    principal: PrincipalRef;
    cookie: string;
    credential: string;
  }> = [];
  for (const [username, name] of [
    ['roomalice', 'Alice'],
    ['roombob', 'Bob'],
  ] as const) {
    const invitation = await membership.service.invite(
      scope,
      {
        email: null,
        role: 'contributor',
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
  /** One of the owner's own devices: tied to nobody else. */
  const pairOwnDevice = () => {
    const pairing = security.devicePairing;
    const offer = pairing.createOffer({
      endpoint: origin,
      scope: 'orchestration:read orchestration:operate',
    });
    const pending = pairing.requestPairing({
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Personal review browser',
      requesterPosition: 'unproven',
      source: 'same-origin',
    });
    pairing.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const paired = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    expect(
      security.identifyDevice(paired.credential)?.principalBinding,
    ).toBeUndefined();
    // Commands on the computer included, so that a refusal is about the
    // person and never about what the device may do.
    pairing.setDeviceScope(
      paired.device.id,
      ['orchestration:read', 'orchestration:operate', 'coding:exec'],
      { kind: 'presented-credential' },
    );
    return paired;
  };
  let ownDevice: ReturnType<typeof pairOwnDevice> | undefined;
  /**
   * The person, signed in to their account on one of the owner's devices. The
   * owner's own proof would make the same request the owner's.
   */
  const requestOnOwnersDevice = (
    person: (typeof people)[number],
    path: string,
    init: RequestInit = {},
  ) => {
    ownDevice ??= pairOwnDevice();
    return request({ ...person, credential: ownDevice.credential }, path, init);
  };
  return {
    app,
    pairOwnDevice,
    requestOnOwnersDevice,
    runtime,
    loader,
    storage,
    learningReview,
    membership,
    security,
    projects,
    project,
    checkout,
    base,
    head,
    operatorCredential,
    home,
    scope,
    task,
    privateTask,
    publication,
    people,
    request,
    graph,
    featurePreviews,
    store,
  };
}

test('member layout reads expose a synthesized Tasks view without a host path', async () => {
  const f = await fixture();
  const visible = `/api/projects/${f.project.slug}/layouts`;
  const member = f.people[0]!;
  const privateProject = await f.projects.createProject({
    name: 'Private Site',
    slug: 'private-site',
  });
  for (const leaf of ['', '/tasks']) {
    const refused = await f.request(
      member,
      `/api/projects/${privateProject.slug}/layouts${leaf}`,
    );
    expect(refused.status).toBe(404);
  }

  const listed = await f.request(member, visible);
  expect(listed.status).toBe(200);
  expect(await listed.json()).toMatchObject({
    data: [{ slug: 'tasks', origin: 'builtin' }],
  });

  const tasks = await f.request(member, `${visible}/tasks`);
  expect(tasks.status).toBe(200);
  const tasksBody = await tasks.json();
  expect(tasksBody).toMatchObject({
    data: { slug: 'tasks', origin: 'builtin', config: {} },
  });
  expect(tasksBody).not.toHaveProperty('data.config.workingDirectory');

  const denied = await f.request(member, `${visible}/tasks`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Other name' }),
  });
  expect(denied.status).toBe(403);
});

test('member Task status writes refuse admitted, other and unknown ids with identical responses', async () => {
  const f = await fixture();
  const outside = await f.projects.createProject({
    name: 'Outside Project',
    slug: 'outside-project',
  });
  const other = await f.graph.createTask({
    projectId: outside.id,
    title: 'Private fixture Task',
  });
  const member = f.people[0]!;
  expect(
    (await f.request(member, `/api/projects/${f.project.slug}`)).status,
  ).toBe(200);
  expect(
    (await f.request(member, `/api/projects/${outside.slug}`)).status,
  ).toBe(404);
  const responses = await Promise.all(
    [f.task.id, other.id, '6a7db0b8-a155-462b-a91a-e9d8617e19ad'].map((id) =>
      f.request(member, `/api/tasks/${id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'in_progress' }),
      }),
    ),
  );
  const headers = [...responses[0]!.headers];
  for (const response of responses) {
    expect.soft(response.status).toBe(403);
    expect.soft([...response.headers]).toEqual(headers);
    expect
      .soft(await response.text())
      .toBe('{"error":{"code":"account_bound_device_route_forbidden"}}');
  }
  expect(f.graph.readTask(f.task.id)?.status).toBe(f.task.status);
  expect(f.graph.readTask(other.id)?.status).toBe(other.status);
});

/** Every Task address of `id`, reading and writing, as [method, path, body]. */
const taskCalls = (task: { id: string; createdAt: string }) => {
  const at = `/api/tasks/${task.id}`;
  const created = `taskCreatedAt=${encodeURIComponent(task.createdAt)}`;
  const identity = { taskId: task.id, taskCreatedAt: task.createdAt };
  const reads = [
    '',
    '/graph',
    '/claim',
    '/work-item',
    '/resume',
    '/basis',
    '/turn-references',
    '/tool-result-references',
    '/kept-pull-requests',
    '/pull-request-watch',
    `/children?${created}`,
    `/work-chats?${created}`,
    '/outputs',
    '/outputs/any-output',
    '/outputs/any-output/content',
    '/room',
    '/room/history',
    '/room/document',
    '/room/events',
    '/room/memory',
    '/room/memory/summary/revisions',
    '/room/attachments/any-attachment',
    '/room/agent-requests/shared',
    '/room/agent-results/shared',
    '/review',
    '/review/captures/any-capture/content',
    '/write-back',
  ].map((leaf) => ['GET', `${at}${leaf}`] as const);
  const writes = [
    ['PATCH', '/title', { title: 'Theirs', expectedCreatedAt: task.createdAt }],
    ['PATCH', '/status', { status: 'canceled' }],
    [
      'POST',
      '/children',
      {
        operationId: 'child',
        parent: identity,
        task: { projectId: 'review-project', title: 'Theirs' },
      },
    ],
    [
      'PUT',
      '/parent',
      { operationId: 'p', child: identity, parent: null, expectedRevision: 0 },
    ],
    [
      'POST',
      '/work-chats',
      {
        operationId: 'chat',
        task: identity,
        conversationId: 'any-chat',
        expectedRevision: 0,
      },
    ],
    [
      'DELETE',
      '/work-chats',
      {
        operationId: 'unlink',
        task: identity,
        conversationId: 'any-chat',
        expectedRevision: 0,
      },
    ],
    ['POST', '/references', { kind: 'turn' }],
    ['POST', '/dispatch', {}],
    ['POST', '/resume', {}],
    ['POST', '/basis/app-read', {}],
    ['POST', '/outputs', { title: 'Theirs' }],
    ['DELETE', '/outputs/any-output'],
    ['POST', '/room/messages', { proposalId: 'theirs', text: 'Theirs' }],
    ['POST', '/room/live', { command: 'join' }],
    [
      'POST',
      '/room/edit-plan',
      {
        intentId: 'theirs',
        desiredText: 'Theirs',
        selection: { anchor: 0, focus: 0 },
      },
    ],
    ['POST', '/room/attachments', {}],
    ['PUT', '/room/memory/summary', { text: 'Theirs', baseRevision: 0 }],
    ['POST', '/review/threads', { text: 'Theirs' }],
    ['POST', '/review/send', {}],
    ['POST', '/write-back', {}],
  ] as const;
  return {
    reads,
    writes: writes.map(
      ([method, leaf, body]) => [method, `${at}${leaf}`, body] as const,
    ),
  };
};

// An account decides what somebody may see, not whose device they hold: on the
// owner's own browser, a person gets no Task they wouldn't get on theirs.
test('a person signed in on the owner’s browser reaches no Task they couldn’t reach on their own device', async () => {
  const f = await fixture({ codeReviewCheckout: true });
  const person = f.people[0]!;
  const theirs = await f.projects.createProject({
    name: 'Theirs alone',
    slug: 'theirs-alone',
    workingDirectory: f.checkout,
  });
  await f.membership.service.enable(theirs.slug, theirs.id, {
    current: async () => ({ principal: person.principal, verifiedEmails: [] }),
    operator: async () => {},
  });
  const foreign = await f.projects.createProject({
    name: 'Foreign',
    slug: 'foreign',
    workingDirectory: f.checkout,
  });
  const make = (projectId: string, title: string) =>
    f.graph.createTask({ projectId, title });
  const tasks = {
    'in a Project of theirs that nobody else is in': await make(
      theirs.id,
      'KEPT-own',
    ),
    'in somebody else’s Project': await make(foreign.id, 'KEPT-foreign'),
    // Tasks outlive their Project.
    'without a Project': await make('project-that-is-gone', 'KEPT-gone'),
    'not shared with them, in a Project they share': f.privateTask,
  };
  type Call = readonly [method: string, path: string, body?: unknown];
  type Send = (path: string, init: RequestInit) => Response | Promise<Response>;
  const ask = async (send: Send, [method, path, body]: Call) => {
    const abort = new AbortController();
    const response = await send(path, {
      method,
      signal: abort.signal,
      ...(body === undefined
        ? {}
        : {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
    });
    // The event stream always answers 200, and says in its first event whether
    // there is anything to follow. An open one never ends by itself.
    let { status } = response;
    let text = '';
    if (response.headers.get('content-type')?.startsWith('text/event-stream')) {
      const reader = response.body!.getReader();
      while (!text.includes('\n\n')) {
        const next = await reader.read();
        if (next.done) break;
        text += new TextDecoder().decode(next.value);
      }
      if (text === 'event: terminal\ndata: {}\n\n') status = 404;
      void reader.cancel().catch(() => {});
    } else text = await response.text();
    abort.abort();
    return { status, text };
  };
  const onTheirDevice: Send = (path, init) => f.request(person, path, init);
  const onOwnersBrowser: Send = (path, init) =>
    f.requestOnOwnersDevice(person, path, init);
  const ownersDevice = f.pairOwnDevice();
  const asOwner: Send = (path, init) =>
    f.app.request(`${origin}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${ownersDevice.credential}`,
        Origin: origin,
      },
    });

  const stored = () => JSON.stringify(f.graph.listTasks());
  const before = stored();
  const reached: string[] = [];
  const compare = async (call: Call, where: string) => {
    const own = await ask(onTheirDevice, call);
    const there = await ask(onOwnersBrowser, call);
    const line = `${call[0]} ${call[1].replace(/\/api\/tasks\/[^/?]+/, '…')} ${where}: ${own.status}, there ${there.status} ${there.text.slice(0, 90)}`;
    // Refused, and by who they are: a 400 would mean the request was let in and
    // only its body was wrong, a 5xx that nobody decided.
    const refused = (status: number) => status > 400 && status < 500;
    if (
      !refused(there.status) ||
      own.status < 400 ||
      /KEPT|Unshared/.test(there.text)
    )
      reached.push(line);
    return { own, there };
  };
  for (const [where, task] of Object.entries(tasks)) {
    const { reads, writes } = taskCalls(task);
    for (const call of [...reads, ...writes]) await compare(call, where);
  }
  expect(reached).toEqual([]);
  expect(stored()).toBe(before);

  // The list of all Tasks names none, asked for with or without a Project.
  for (const query of [
    '',
    `?projectId=${theirs.id}`,
    `?projectId=${foreign.id}`,
  ]) {
    const { status, text } = await ask(onOwnersBrowser, [
      'GET',
      `/api/tasks${query}`,
    ]);
    expect([query, status < 400 ? JSON.parse(text).data : []]).toEqual([
      query,
      [],
    ]);
    expect(text).not.toMatch(/KEPT|Unshared|Shared task/);
  }
  const made = await ask(onOwnersBrowser, [
    'POST',
    '/api/tasks',
    { projectId: theirs.id, title: 'Theirs' },
  ]);
  expect(made.status).toBe(403);
  expect(stored()).toBe(before);

  // The comparison isn't empty: a Task shared with them opens on their device.
  const shared = await ask(onTheirDevice, [
    'GET',
    `/api/tasks/${f.task.id}/room`,
  ]);
  expect(shared.status, shared.text).toBe(200);

  // The same browser without the account is the owner's, as before.
  const refused: string[] = [];
  for (const [where, task] of Object.entries(tasks)) {
    const { reads, writes } = taskCalls(task);
    for (const call of reads) {
      const { status } = await ask(asOwner, call);
      if (status === 401 || status === 403)
        refused.push(`${call[0]} ${call[1]} ${where}: ${status}`);
    }
    const [title, setStatus] = writes;
    for (const call of [
      ['GET', `/api/tasks/${task.id}`],
      ['GET', `/api/tasks/${task.id}/graph`],
      ['GET', `/api/tasks/${task.id}/outputs`],
      title!,
      setStatus!,
    ] as const) {
      const { status, text } = await ask(asOwner, call);
      if (status !== 200)
        refused.push(`${call[0]} ${call[1]} ${where}: ${status} ${text}`);
    }
  }
  expect(refused).toEqual([]);
  const list = await ask(asOwner, ['GET', '/api/tasks']);
  expect(list.status).toBe(200);
  expect(JSON.parse(list.text).data).toHaveLength(f.graph.listTasks().length);
}, 60_000);

// A page and an address that answer the same question must give a member the
// same answer. Each asks by a rule of its own, and once they drifted apart.
test('every address names a member the same Projects, Tasks and brief as the shared pages', async () => {
  const f = await fixture({ search: true });
  const maya = f.people[0]!;
  const outside = await f.projects.createProject({
    name: 'Outside',
    slug: 'outside',
  });
  const make = (projectId: string, title: string) =>
    f.graph.createTask({ projectId, title });
  const child = await make(f.project.id, 'Private child task');
  const parent = await make(f.project.id, 'Private parent task');
  const foreign = await make(outside.id, 'Foreign task');
  const identity = (task: { id: string; createdAt: string }) => ({
    taskId: task.id,
    taskCreatedAt: task.createdAt,
  });
  const jsonHeaders = {
    Authorization: `Bearer ${f.operatorCredential}`,
    Origin: origin,
    'Content-Type': 'application/json',
  };
  for (const [under, above] of [
    [child, f.task],
    [f.task, parent],
  ] as const) {
    const linked = await f.app.request(
      `${origin}/api/tasks/${under.id}/parent`,
      {
        method: 'PUT',
        headers: jsonHeaders,
        body: JSON.stringify({
          operationId: `under-${under.id}`,
          child: identity(under),
          parent: identity(above),
          expectedRevision: 0,
        }),
      },
    );
    expect(linked.status, await linked.clone().text()).toBe(200);
  }
  const get = async (path: string, init?: RequestInit) => {
    const response = await f.request(maya, path, init);
    const text = await response.text();
    return {
      status: response.status,
      text,
      data: response.ok ? JSON.parse(text).data : undefined,
    };
  };
  const post = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const search = (query: string) =>
    get(
      '/api/search',
      post({ version: UNIFIED_SEARCH_V1, query, filters: { kinds: ['task'] } }),
    );

  // Which Projects there are.
  const listed = await get('/api/projects');
  expect(listed.data.map(({ slug }: { slug: string }) => slug)).toEqual([
    f.project.slug,
  ]);
  expect((await get(`/api/projects/${f.project.slug}`)).data).toEqual(
    listed.data[0],
  );
  const path = (slug: string, taskId = '') =>
    `/api/projects/${slug}/shared-work${taskId && `/${taskId}`}`;
  for (const hidden of ['', '/shared-work', '/room', '/channels'])
    expect([
      hidden,
      (await get(`/api/projects/${outside.slug}${hidden}`)).status,
    ]).toEqual([hidden, 404]);

  // Which Tasks there are.
  const tasks = [f.task, f.privateTask, child, parent, foreign];
  const shown = await get(path(f.project.slug));
  const names: Record<string, string[]> = {
    'the page': shown.data.map(({ task }: { task: { id: string } }) => task.id),
    'the list of all Tasks': (await get('/api/tasks')).data ?? [],
    search: (await search('task')).data.results.map(
      ({ id }: { id: string }) => id,
    ),
    'under a shared Task': (
      (
        await get(
          `/api/tasks/${f.task.id}/children?taskCreatedAt=${encodeURIComponent(f.task.createdAt)}`,
        )
      ).data?.children ?? []
    ).map(({ id }: { id: string }) => id),
    'its own chat': [],
    'opening a result': [],
  };
  for (const task of tasks) {
    if ((await get(`/api/tasks/${task.id}/room`)).status === 200)
      names['its own chat']!.push(task.id);
    const opened = await get(
      '/api/search/resolve-open',
      post({ kind: 'task', projectId: task.projectId, taskId: task.id }),
    );
    if (opened.data?.state === 'resolved')
      names['opening a result']!.push(task.id);
  }
  expect(names).toEqual({
    'the page': [f.task.id],
    'the list of all Tasks': [],
    search: [f.task.id],
    'under a shared Task': [],
    'its own chat': [f.task.id],
    'opening a result': [f.task.id],
  });

  // The brief, while it is shared and after.
  const brief = async () => {
    const page = await get(`${path(f.project.slug, f.task.id)}/document`);
    const own = await get(`/api/tasks/${f.task.id}/room/document`);
    return {
      page: [page.status, page.data?.revision, page.data?.text],
      own: [own.status, own.data?.revision, own.data?.text],
    };
  };
  const now = await brief();
  expect(now.page[0]).toBe(200);
  expect(now.own).toEqual(now.page);
  f.membership.sharedTasks.unshare(f.task.id, f.publication.shareId);
  const after = await brief();
  expect([after.page[0], after.own[0]]).toEqual([404, 404]);
  expect((await search('task')).data.results).toEqual([]);
}, 60_000);

test('an admitted member cannot read a stored coding layout working directory', async () => {
  const f = await fixture();
  const path = `/api/projects/${f.project.slug}/layouts`;
  const headers = {
    Authorization: `Bearer ${f.operatorCredential}`,
    Origin: origin,
  };
  const created = await f.app.request(`${origin}${path}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: 'coding', name: 'Coding', type: 'coding' }),
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const operatorRead = await f.app.request(`${origin}${path}/coding`, {
    headers,
  });
  expect(operatorRead.status).toBe(200);
  expect(await operatorRead.json()).toHaveProperty(
    'data.config.workingDirectory',
    f.checkout,
  );
  const memberRead = await f.request(f.people[0]!, `${path}/coding`);
  expect(memberRead.status).toBe(200);
  expect(await memberRead.json()).not.toHaveProperty(
    'data.config.workingDirectory',
  );
});

async function codingFixture() {
  const f = await fixture({ codeReviewCheckout: true });
  const extraCheckouts = makeTempDir('coding-checkouts-');
  const privateCheckout = join(extraCheckouts, 'private');
  const unregisteredCheckout = join(extraCheckouts, 'unregistered');
  cpSync(f.checkout, privateCheckout, { recursive: true });
  cpSync(f.checkout, unregisteredCheckout, { recursive: true });
  const unrelated = await f.projects.createProject({
    name: 'Private Project',
    slug: 'private-project',
    workingDirectory: privateCheckout,
  });
  const targets = [
    { slug: f.project.slug, path: f.checkout },
    { slug: unrelated.slug, path: privateCheckout },
    { slug: 'missing-project', path: unregisteredCheckout },
  ];
  return { ...f, unrelated, targets };
}

const projectNotFound = '{"success":false,"error":"Project not found"}';

async function expectUniformCodingRefusal(
  leaf: string,
  targets: Awaited<ReturnType<typeof codingFixture>>['targets'],
  request: (target: (typeof targets)[number]) => Response | Promise<Response>,
  expectedStatus: number,
  expectedBody: string,
) {
  const responses = await Promise.all(targets.map(request));
  const admittedHeaders = Array.from(responses[0]!.headers);
  for (const [index, response] of responses.entries()) {
    const label = `${leaf} for ${targets[index]!.slug}`;
    expect.soft(response.status, label).toBe(expectedStatus);
    expect.soft(await response.text(), label).toBe(expectedBody);
    if (index > 0) {
      expect.soft(Array.from(response.headers), label).toEqual(admittedHeaders);
    }
  }
}

const ownerOnlySignedIn = JSON.stringify(STATION_OWNER_ONLY_SIGNED_IN);

test('Project coding reads refuse an account session uniformly and preserve operator access', async () => {
  const f = await codingFixture();
  const member = f.people[0]!;
  const authorization = {
    Authorization: `Bearer ${f.operatorCredential}`,
    Origin: origin,
  };
  const admitted = await f.request(member, `/api/projects/${f.project.slug}`);
  expect(admitted.status).toBe(200);
  const notAdmitted = await f.request(
    member,
    `/api/projects/${f.unrelated.slug}`,
  );
  expect(notAdmitted.status).toBe(404);

  for (const [leaf, query] of [
    ['git/status', ''],
    ['git/diff', ''],
    ['git/log', ''],
    ['git/branches', ''],
    ['files/content', '&file=work.txt'],
    ['files/search', '&query=work'],
    ['files', ''],
    ['repos', ''],
  ] as const) {
    const path = (slug: string) =>
      `/api/coding/${leaf}?projectSlug=${slug}${query}`;
    // The owner's own proof, also with somebody's sign-in alongside.
    for (const headers of [
      authorization,
      { ...authorization, Cookie: member.cookie },
    ]) {
      const operatorRead = await f.app.request(
        `${origin}${path(f.project.slug)}`,
        { headers },
      );
      expect(operatorRead.status, leaf).toBe(200);
      expect(await operatorRead.json(), leaf).toMatchObject({ success: true });
    }

    const asMember = ({ slug }: { slug: string }) =>
      f.requestOnOwnersDevice(member, path(slug));
    await expectUniformCodingRefusal(
      `${leaf} at the gate`,
      f.targets,
      asMember,
      403,
      ownerOnlySignedIn,
    );
    personGate.open = true;
    await expectUniformCodingRefusal(
      leaf,
      f.targets,
      asMember,
      404,
      projectNotFound,
    );
    personGate.open = false;
  }
});

test('Project coding uniformly refuses member writes without changing disk or starting processes', async () => {
  const f = await codingFixture();
  const checkouts = f.targets.map(({ path }) => path);
  const checkoutState = (path: string) =>
    Object.fromEntries(
      readdirSync(path, { recursive: true, withFileTypes: true }).map(
        (entry) => {
          const file = join(entry.parentPath, entry.name);
          return [file, entry.isFile() ? readFileSync(file) : null];
        },
      ),
    );
  const before = checkouts.map(checkoutState);
  const runGit = vi.spyOn(gitProcess, 'execGit');
  const runGitSync = vi.spyOn(gitProcess, 'execGitSync');
  const spawnGit = vi.spyOn(gitProcess, 'spawnGit');
  const runCommand = vi
    .spyOn(childWorkload, 'execFileChildWorkload')
    .mockRejectedValue(new Error('Unexpected coding command in refusal test'));

  for (const [leaf, args] of [
    ['files/create', { target: 'new-file.txt', type: 'file' }],
    ['files/rename', { from: 'work.txt', to: 'renamed.txt' }],
    ['files/delete', { target: 'work.txt' }],
    ['git/checkout', { branch: 'new-branch', create: true }],
    ['exec', { command: 'echo coding-fixture' }],
    ['git/commit', { message: 'Fixture commit' }],
    ['git/push', { remote: 'origin', branch: 'main' }],
  ] as const) {
    const operatorAction = leaf === 'git/commit' || leaf === 'git/push';
    const asMember = ({ slug, path }: (typeof f.targets)[number]) =>
      f.requestOnOwnersDevice(f.people[0]!, `/api/coding/${leaf}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectSlug: slug,
          ...(leaf === 'exec' ? { cwd: path } : { path }),
          ...args,
        }),
      });
    await expectUniformCodingRefusal(
      `${leaf} at the gate`,
      f.targets,
      asMember,
      403,
      ownerOnlySignedIn,
    );
    personGate.open = true;
    await expectUniformCodingRefusal(
      leaf,
      f.targets,
      asMember,
      operatorAction ? 403 : 404,
      operatorAction
        ? JSON.stringify({
            success: false,
            error: `Only the Station operator can ${leaf.slice(4)} from Station.`,
          })
        : projectNotFound,
    );
    personGate.open = false;
  }
  expect.soft(runGit).not.toHaveBeenCalled();
  expect.soft(runGitSync).not.toHaveBeenCalled();
  expect.soft(spawnGit).not.toHaveBeenCalled();
  expect.soft(runCommand).not.toHaveBeenCalled();
  expect(checkouts.map(checkoutState)).toEqual(before);
});

test('the owner’s own proof writes Project files, also with a member signed in alongside', async () => {
  const f = await codingFixture();
  for (const [target, cookie] of [
    ['alone.txt', undefined],
    ['alongside.txt', f.people[0]!.cookie],
  ] as const) {
    const created = await f.app.request(`${origin}/api/coding/files/create`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${f.operatorCredential}`,
        Origin: origin,
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: JSON.stringify({
        projectSlug: f.project.slug,
        path: f.checkout,
        target,
        type: 'file',
      }),
    });
    expect(created.status, await created.clone().text()).toBe(200);
    expect(readdirSync(f.checkout)).toContain(target);
  }
});

test('paired devices and personal tokens bound to an account are refused Project coding by the allowlist', async () => {
  const f = await codingFixture();
  const member = f.people[0]!;
  const minted = await f.request(member, '/api/access/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Coding fixture',
      scope: 'orchestration:read',
    }),
  });
  expect(minted.status).toBe(201);
  const { secret } = (await minted.json()) as { secret: string };
  const requestWithToken = (path: string) =>
    f.app.request(`${origin}${path}`, {
      headers: { Authorization: `Bearer ${secret}`, Origin: origin },
    });
  expect(
    (await requestWithToken(`/api/projects/${f.project.slug}`)).status,
  ).toBe(200);
  const body = JSON.stringify({
    error: { code: 'account_bound_device_route_forbidden' },
  });
  for (const [caller, request] of [
    ['paired device', (path: string) => f.request(member, path)],
    ['personal token', requestWithToken],
  ] as const) {
    await expectUniformCodingRefusal(
      `git/status (${caller})`,
      f.targets,
      ({ slug }) => request(`/api/coding/git/status?projectSlug=${slug}`),
      403,
      body,
    );
  }
});

test('a Project member sees their own chat worktree and no cleanup suggestions for other checkouts', async () => {
  const f = await fixture({ codeReviewCheckout: true, keptWorktrees: true });
  for (const [index, person] of f.people.entries()) {
    const threadId = `member-chat-${index}`;
    const path = join(f.checkout, '..', threadId);
    await gitProcess.execGit(
      ['worktree', 'add', '--quiet', '-b', threadId, path],
      { cwd: f.checkout, timeout: 5000 },
    );
    const createdAt = new Date().toISOString();
    f.store.upsertSession({
      threadId,
      provider: 'station-agent',
      status: 'ready',
      cwd: path,
      createdAt,
      updatedAt: createdAt,
    });
    f.store.appendEvent({
      eventId: `${threadId}:started`,
      threadId,
      sessionId: threadId,
      provider: 'station-agent',
      method: 'session.started',
      createdAt,
      initialState: 'created',
      metadata: {
        userId: person.principal.id,
        localProjectId: f.project.id,
        projectSlug: f.project.slug,
        worktree: {
          mode: 'worktree',
          path,
          branch: threadId,
          repoPath: f.checkout,
        },
      },
    });
  }
  await gitProcess.execGit(
    [
      'worktree',
      'add',
      '--quiet',
      '--detach',
      join(f.checkout, '..', 'manual'),
    ],
    { cwd: f.checkout, timeout: 5000 },
  );
  const response = await f.request(
    f.people[0]!,
    `/api/projects/${f.project.slug}/worktrees`,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const { data } = (await response.json()) as { data: ProjectWorktreesRead };
  expect(data.kept).toEqual([
    expect.objectContaining({
      conversationId: 'member-chat-0',
      canDiscard: false,
    }),
  ]);
  expect(data.unrecorded).toEqual([]);
});

test('an account contributor with current shared Task access cannot resume it (#4554)', async () => {
  const f = await fixture();
  await f.featurePreviews.setEnabled('task-resume', true);
  const { task } = await f.graph.createTaskForWorkItem(
    {
      projectId: f.task.projectId,
      title: 'Ended tracker Task',
      workItemRef: 'github:example/widgets#42',
    },
    '2026-11-01T00:00:00.000Z',
  );
  await f.graph.updateTaskStatus(task.id, 'in_progress');
  await f.graph.updateTaskStatus(task.id, 'done');
  const done = f.graph.readTask(task.id)!;
  f.membership.sharedTasks.share({
    scope: f.scope,
    taskId: done.id,
    taskCreatedAt: done.createdAt,
    sharedBy: operator.id,
  });
  const member = f.people[0]!;
  const read = await f.request(member, `/api/tasks/${done.id}/room`);
  expect(read.status, await read.clone().text()).toBe(200);
  for (const method of ['GET', 'POST']) {
    const response = await f.request(member, `/api/tasks/${done.id}/resume`, {
      method,
      ...(method === 'POST'
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              resumeId: 'member-resume',
              expectedCreatedAt: done.createdAt,
              expectedEndedAt: done.endedAt,
              reason: 'A contributor asks for more work',
            }),
          }
        : {}),
    });
    expect(response.status, await response.clone().text()).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: 'account_bound_device_route_forbidden' },
    });
  }
  expect(f.graph.readTask(done.id)).toEqual(done);
});

test('legacy Project conversations stay unavailable without reading unbound records', async () => {
  const legacyRead = vi.fn(async () => [
    { id: 'unbound-conversation', title: 'Private legacy conversation' },
  ]);
  const f = await fixture({ legacyConversationRead: legacyRead });
  const member = f.people[0]!;
  const base = `/api/projects/${f.project.slug}`;
  expect((await f.request(member, base)).status).toBe(200);
  const path = `${base}/conversations`;
  const accountBoundDevice = await f.request(member, path);
  expect(accountBoundDevice.status).toBe(403);

  const operatorHeaders = {
    Authorization: `Bearer ${f.operatorCredential}`,
  };
  expect(
    (await f.app.request(`${origin}${base}`, { headers: operatorHeaders }))
      .status,
  ).toBe(200);
  const response = await f.app.request(`${origin}${path}`, {
    headers: operatorHeaders,
  });
  expect(response.status, await response.clone().text()).toBe(503);
  expect(await response.json()).toMatchObject({
    success: false,
    code: 'project_conversations_unavailable',
    error: 'Project conversation history is unavailable',
  });
  expect(legacyRead).not.toHaveBeenCalled();
});

test('Project readers hide Task reviews from members while preserving ordinary Project evidence', async () => {
  const f = await fixture({ codeReviewCheckout: true });
  if (!f.checkout || !f.base || !f.head)
    throw new Error('Missing real review checkout');
  const store = new FileReviewReceiptStore(
    { workspace: () => f.checkout },
    { coordinationDirectory: join(f.home, '.review-evidence-coordination') },
  );
  const execute = vi.fn(async () => ({
    kind: 'completed' as const,
    workspaceRelease: 'safe' as const,
    output: {
      findings: [
        {
          location: { file: 'work.txt', line: 1 },
          scenario: {
            stateOrInput: 'Task-only review source',
            wrongOutcome: 'Private Task findings reach a Project member',
          },
          severity: 'high',
          confidence: 'high',
          basis: 'reasoned-from-code',
          summary: 'Task-only finding sentinel.',
        },
      ],
      deltaAssessments: [],
    },
  }));
  const reviews = new ReviewEvidenceModule({
    source: new GitReviewWorkspaceSource(
      { workspace: () => f.checkout },
      join(f.home, 'controlled-review-workspaces'),
    ),
    receipts: store,
    submissions: store,
    executor: {
      workspaceAccess: 'read-only',
      execute,
    },
    principals: {
      resolveAgent: async (slug) => ({ actorId: `agent:${slug}` }),
    },
    observer: { record() {}, diagnostic() {} },
  });
  const receipts = [];
  for (const kind of ['task', 'project']) {
    const result = await reviews.run(
      {
        requestId: `${kind}-review`,
        mode: 'initial',
        target: {
          kind: 'git-range',
          projectSlug: f.project.slug,
          baseRevision: f.base,
          headRevision: f.head,
        },
        implementerAgentSlug: 'implementer',
        reviewers: [
          {
            reviewerId: 'reviewer',
            executorAgentSlug: 'reviewer',
            lens: {
              id: 'correctness',
              instructions: 'Inspect controlled fixture source.',
            },
          },
        ],
      },
      {
        requestedBy: { actorId: operator.id },
        ...(kind === 'task'
          ? {
              taskBinding: {
                projectId: f.project.id,
                projectCreatedAt: f.project.createdAt,
                taskId: f.task.id,
                taskCreatedAt: f.task.createdAt,
              },
            }
          : {}),
      },
    );
    expect(result.state).toBe('completed');
    if (!result.result) throw new Error('Controlled reviewer did not publish');
    receipts.push(result.result.receipt);
  }
  const request = (path: string, member: boolean) =>
    member
      ? f.requestOnOwnersDevice(f.people[0]!, path)
      : f.app.request(`${origin}${path}`, {
          headers: {
            Authorization: `Bearer ${f.operatorCredential}`,
            Origin: origin,
          },
        });
  const base = `/api/projects/${f.project.slug}/reviews`;
  // The owner's own proof, also with the member's sign-in alongside.
  for (const cookie of [undefined, f.people[0]!.cookie]) {
    const operatorList = await f.app.request(`${origin}${base}`, {
      headers: {
        Authorization: `Bearer ${f.operatorCredential}`,
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    expect(operatorList.status, await operatorList.clone().text()).toBe(200);
    const operatorPayload = (await operatorList.json()) as {
      data: Array<{ requestId: string }>;
    };
    expect(operatorPayload.data).toHaveLength(2);
  }
  // A Project's reviews aren't among the addresses open to a member.
  for (const path of [
    base,
    '/api/review-evidence',
    ...receipts.flatMap((receipt) => [
      `${base}/${receipt.receiptId}`,
      `${base}/requests/${receipt.requestId}`,
    ]),
  ]) {
    const refused = await request(path, true);
    expect(refused.status, path).toBe(403);
    expect(await refused.text(), path).toBe(ownerOnlySignedIn);
  }
  // What the routes behind the gate show a member.
  personGate.open = true;
  const memberList = await request(base, true);
  expect(memberList.status, await memberList.clone().text()).toBe(200);
  const memberPayload = (await memberList.json()) as {
    data: Array<{ requestId: string }>;
  };
  expect(
    memberPayload.data.map((entry: { requestId: string }) => entry.requestId),
  ).toEqual(['project-review']);
  for (const receipt of receipts) {
    for (const path of [
      `${base}/${receipt.receiptId}`,
      `${base}/requests/${receipt.requestId}`,
    ]) {
      const response = await request(path, true);
      expect(response.status, await response.clone().text()).toBe(
        receipt.requestId === 'task-review' ? 404 : 200,
      );
    }
  }
  const aggregate = await request('/api/review-evidence', true);
  expect(aggregate.status, await aggregate.clone().text()).toBe(200);
  const aggregatePayload = (await aggregate.json()) as {
    data: { receipts: Array<{ requestId: string }> };
  };
  expect(
    aggregatePayload.data.receipts.map(
      (entry: { requestId: string }) => entry.requestId,
    ),
  ).toEqual(['project-review']);
  writeFileSync(join(f.checkout, 'work.txt'), 'Next review change\n');
  await gitProcess.execGit(['commit', '-am', 'Next review change'], {
    cwd: f.checkout,
    timeout: 5000,
  });
  const head = (
    await gitProcess.execGit(['rev-parse', 'HEAD'], {
      cwd: f.checkout,
      timeout: 5000,
    })
  ).stdout.trim();
  const taskReceipt = receipts.find(
    (receipt) => receipt.requestId === 'task-review',
  )!;
  await reviews.run(
    {
      requestId: 'member-delta',
      mode: 'delta',
      target: {
        kind: 'git-range',
        projectSlug: f.project.slug,
        baseRevision: f.head,
        headRevision: head,
      },
      implementerAgentSlug: 'implementer',
      reviewers: [
        {
          reviewerId: 'reviewer',
          executorAgentSlug: 'reviewer',
          lens: {
            id: 'correctness',
            instructions: 'Inspect controlled fixture source.',
          },
        },
      ],
      delta: {
        priorReceiptId: taskReceipt.receiptId,
        claimedFindingIds: taskReceipt.findings.map(
          (finding) => finding.findingId,
        ),
      },
    },
    {
      requestedBy: { actorId: f.people[0]!.principal.id },
      includeTaskReviews: false,
    },
  );
  expect(execute).toHaveBeenCalledTimes(2);
}, 60000);

const codeReviewPath = (f: Awaited<ReturnType<typeof fixture>>) => {
  const path = `/api/tasks/${f.task.id}/review/code`;
  return {
    path,
    readPath: `${path}?projectId=${f.project.id}&taskCreatedAt=${encodeURIComponent(f.task.createdAt)}`,
  };
};

test.each([
  {
    who: 'on a device paired to them',
    gateOpen: false,
    send: 'request',
    refusal: { error: { code: 'account_bound_device_route_forbidden' } },
  },
  {
    who: 'signed in on the owner’s device',
    gateOpen: false,
    send: 'requestOnOwnersDevice',
    refusal: STATION_OWNER_ONLY_SIGNED_IN,
  },
  {
    // The Task board's own guard: a Task's code review is not one of the room
    // or relationship leaves a member reaches (E-29).
    who: 'signed in there, asking past the gate',
    gateOpen: true,
    send: 'requestOnOwnersDevice',
    refusal: { success: false, error: 'Tasks are available in your Projects' },
  },
] as const)(
  'a member can neither read nor request a Task’s code review: $who',
  async ({ gateOpen, send, refusal }) => {
    const f = await fixture({ codeReviewCheckout: true });
    const member = f.people[0]!;
    // The Task is shared with them; its room opens.
    const room = await f[send](member, `/api/tasks/${f.task.id}/room`);
    expect(room.status, await room.clone().text()).toBe(200);
    personGate.open = gateOpen;
    const { path, readPath } = codeReviewPath(f);
    const read = await f[send](member, readPath);
    const requested = await f[send](member, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'member-code-review',
        projectId: f.project.id,
        projectCreatedAt: f.project.createdAt,
        taskCreatedAt: f.task.createdAt,
        baseSha: f.head,
        headSha: f.head,
        reviewerAgentSlug: 'reviewer',
      }),
    });
    for (const response of [read, requested]) {
      expect(response.status, await response.clone().text()).toBe(403);
      expect(await response.json()).toEqual(refusal);
    }
    // Nothing was requested.
    const owner = await f.app.request(`${origin}${readPath}`, {
      headers: { Authorization: `Bearer ${f.operatorCredential}` },
    });
    expect(owner.status, await owner.clone().text()).toBe(200);
    expect(await owner.json()).toMatchObject({ data: { requests: [] } });
  },
  60000,
);

test('the owner reads a Task’s code review at the computer, also with a member signed in there, and on their own device', async () => {
  const f = await fixture({ codeReviewCheckout: true });
  const paired = f.pairOwnDevice();
  const { readPath } = codeReviewPath(f);
  for (const headers of [
    { Authorization: `Bearer ${f.operatorCredential}` },
    {
      Authorization: `Bearer ${f.operatorCredential}`,
      Cookie: f.people[0]!.cookie,
    },
    { Authorization: `Bearer ${paired.credential}` },
  ]) {
    const operatorRead = await f.app.request(`${origin}${readPath}`, {
      headers: { ...headers, Origin: origin },
    });
    expect(operatorRead.status, await operatorRead.clone().text()).toBe(200);
    expect(await operatorRead.json()).toMatchObject({
      success: true,
      data: {
        canRequest: true,
        requestsUnavailable: false,
        workspace: { state: 'available', path: f.checkout, headSha: f.head },
      },
    });
  }
  f.security.devicePairing.setDeviceScope(
    paired.device.id,
    ['orchestration:read'],
    { kind: 'presented-credential' },
  );
  const readOnly = await f.app.request(`${origin}${readPath}`, {
    headers: { Authorization: `Bearer ${paired.credential}`, Origin: origin },
  });
  expect(readOnly.status, await readOnly.clone().text()).toBe(200);
  expect(await readOnly.json()).toMatchObject({
    data: {
      canRequest: false,
      requestUnavailableReason: 'execution-not-authorized',
      workspace: { state: 'available', path: f.checkout, headSha: f.head },
    },
  });
}, 60000);

function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  needle: string,
  timeoutMs: number,
) {
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`SSE did not reach ${needle} within ${timeoutMs}ms`)),
      timeoutMs,
    );
    const decoder = new TextDecoder();
    let output = '';
    const read = async () => {
      try {
        while (!output.includes(needle)) {
          const next = await reader.read();
          if (next.done)
            throw new Error(`SSE ended before ${needle}: ${output}`);
          output += decoder.decode(next.value, { stream: true });
        }
        clearTimeout(timer);
        resolve(output);
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    };
    void read();
  });
}

async function openStream(
  f: Awaited<ReturnType<typeof fixture>>,
  person: Awaited<ReturnType<typeof fixture>>['people'][number],
) {
  const abort = new AbortController();
  const response = await f.request(
    person,
    `/api/tasks/${f.task.id}/room/events`,
    { signal: abort.signal },
  );
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  await readUntil(reader, 'event: snapshot', 5000);
  return { reader, abort };
}

test('shared room names both accounts, refuses a viewer post and closes on revocation', async () => {
  const f = await fixture();
  const [alice, bob] = f.people;
  const base = `/api/tasks/${f.task.id}/room`;
  const opened = await f.request(alice!, base);
  expect(opened.status, await opened.clone().text()).toBe(200);
  for (const expectedMember of [
    { principalId: bob!.principal.id, shareId: f.publication.shareId },
    {
      principalId: alice!.principal.id,
      shareId: 'eeeeeeee-1111-4111-8111-000000000000',
    },
  ]) {
    const result = await f.request(alice!, `${base}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proposalId: 'stale-reply',
        text: 'From the wrong account or publication',
        expectedMember,
      }),
    });
    expect(result.status).toBe(404);
  }
  for (const person of [alice!, bob!]) {
    const result = await f.request(person, `${base}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proposalId: `message-${person.name}`,
        expectedMember: {
          principalId: person.principal.id,
          shareId: f.publication.shareId,
        },
        text: `From ${person.name}`,
      }),
    });
    expect(result.status, await result.clone().text()).toBe(200);
    for (const command of ['join', 'announce']) {
      const live = await f.request(person, `${base}/live`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command }),
      });
      expect(live.status, await live.clone().text()).toBe(200);
      const payload = (await live.json()) as {
        data: {
          result: { outcome: string };
          snapshot: { participants: unknown[] };
        };
      };
      expect(payload.data.result.outcome).toBe(
        command === 'join' ? 'joined' : 'updated',
      );
      if (command === 'announce')
        expect(payload.data.snapshot.participants).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              actor: expect.objectContaining({
                label: person.name,
                standing: 'member',
              }),
              publication: 'published',
            }),
          ]),
        );
    }
  }
  const planDocument = (person: (typeof f.people)[number]) =>
    f.request(person, `${base}/edit-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intentId: `large-plan-${person.name}`,
        desiredText: 'a'.repeat(12_000),
        selection: { anchor: 0, focus: 0 },
      }),
    });
  const contributorPlan = await planDocument(bob!);
  expect(contributorPlan.status, await contributorPlan.clone().text()).toBe(
    200,
  );
  const planned = (await contributorPlan.json()) as {
    data: {
      kind: string;
      intentId: string;
      digest: string;
      operationCount: number;
    };
  };
  expect(planned.data).toMatchObject({
    kind: 'planned',
    intentId: expect.any(String),
    digest: expect.any(String),
  });
  expect(planned.data.operationCount).toBeGreaterThan(0);
  const settlement = await f.request(bob!, `${base}/batches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      intentId: planned.data.intentId,
      intentDigest: planned.data.digest,
    }),
  });
  expect(settlement.status).toBe(403);
  const stream = await openStream(f, bob!);
  try {
    await readUntil(stream.reader, 'event: ping', 20000);
    await f.membership.service.changeMember(
      f.scope,
      bob!.principal.id,
      1,
      { role: 'viewer', status: 'active' },
      authority,
    );
    expect(await readUntil(stream.reader, 'event: terminal', 5000)).toContain(
      'event: terminal',
    );
  } finally {
    stream.abort.abort();
    await stream.reader.cancel();
  }
  for (const person of [alice!, bob!]) {
    const history = await f.request(person, `${base}/history`);
    expect(history.status, await history.clone().text()).toBe(200);
    const body = (await history.json()) as {
      data: {
        records: Array<{ actor: { label: string }; body: { text?: string } }>;
      };
    };
    expect(
      body.data.records
        .filter((record) => record.body.text?.startsWith('From '))
        .map((record) => record.actor.label),
    ).toEqual(['Alice', 'Bob']);
    const shared = await f.request(
      person,
      `/api/projects/${f.project.slug}/shared-work/${f.task.id}/history?share=${f.publication.shareId}`,
    );
    expect(shared.status, await shared.clone().text()).toBe(200);
    expect(await shared.json()).toMatchObject({
      data: {
        kind: 'available',
        records: f.people.map((author) => ({
          actor: {
            kind: 'human',
            label:
              author === person
                ? 'You'
                : expect.stringMatching(/^Participant [a-f0-9]{12}$/),
          },
          body: { text: `From ${author.name}` },
        })),
      },
    });
  }
  const refused = await f.request(bob!, `${base}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ proposalId: 'viewer-post', text: 'Not allowed' }),
  });
  expect(refused.status).toBe(404);
  expect((await planDocument(bob!)).status).toBe(404);
  const viewerRoom = await f.request(bob!, base);
  const viewerPayload = (await viewerRoom.json()) as {
    data: { capabilities: Record<string, boolean> };
  };
  expect(viewerPayload.data.capabilities).toMatchObject({
    messageWrite: false,
    documentWrite: false,
  });
  expect(
    (await f.request(bob!, `/api/tasks/${f.privateTask.id}/room`)).status,
  ).toBe(404);
  const revokedStream = await openStream(f, bob!);
  try {
    await f.membership.service.changeMember(
      f.scope,
      bob!.principal.id,
      2,
      { role: 'viewer', status: 'revoked' },
      authority,
    );
    expect(
      await readUntil(revokedStream.reader, 'event: terminal', 5000),
    ).toContain('event: terminal');
  } finally {
    revokedStream.abort.abort();
    await revokedStream.reader.cancel();
  }
  expect((await planDocument(bob!)).status).toBe(404);
  const aliceDevice = f.security.identifyDevice(alice!.credential);
  if (!aliceDevice) throw new Error('expected paired Alice device');
  f.security.devicePairing.setDeviceScope(
    aliceDevice.id,
    ['orchestration:read'],
    { kind: 'presented-credential' },
  );
  const readOnlyRoom = await f.request(alice!, base);
  const readOnlyPayload = (await readOnlyRoom.json()) as {
    data: { capabilities: Record<string, boolean> };
  };
  expect(readOnlyPayload.data.capabilities).toMatchObject({
    messageWrite: false,
    documentWrite: false,
  });
}, 60000);

// Only a device tied to an account was asked for a role here. Anybody else's
// counted as the owner's.
test.each([
  ['a phone tied to a Tailscale login', 'tailscale'],
  ['an account signed in on a device tied to nobody', 'account'],
] as const)(
  'a Task room asks for the Project role on %s, for each read, write and frame',
  async (_name, way) => {
    const f = await fixture();
    const pairing = f.security.devicePairing;
    const cara = humanPrincipal('tailscale-serve', 'cara@example.test', 'Cara');
    /**
     * A phone: over Tailscale, tied to that login or confirmed as the owner's
     * own ("This is my device"), or paired at the computer and tied to nobody.
     */
    const pair = (
      over: { login: string; whose: 'theirs' | 'mine' } | undefined,
    ) => {
      const offer = pairing.createOffer({
        endpoint: origin,
        scope: 'orchestration:read orchestration:operate',
      });
      const pending = pairing.requestPairing({
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: 'Phone',
        requesterPosition: 'unproven',
        ...(over
          ? {
              source: 'tailnet' as const,
              requester: { provider: 'tailscale-serve', login: over.login },
            }
          : { source: 'same-origin' as const }),
      });
      pairing.confirmRequest(
        pending.requestId,
        { kind: 'presented-credential' },
        // Who approves it: the owner, saying whose it is.
        over?.whose === 'theirs'
          ? {
              principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
              kind: 'verified-ingress',
            }
          : undefined,
        {
          matchNumber: pending.matchNumber,
          mayDeny: true,
          loginAnswer:
            over && (over.whose === 'theirs' ? 'anothers' : 'owners'),
        },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }).credential;
    };
    const credential = pair(
      way === 'tailscale'
        ? { login: 'cara@example.test', whose: 'theirs' }
        : undefined,
    );
    const bob = f.people[1]!;
    const person =
      way === 'tailscale'
        ? { name: 'Cara', principal: cara, cookie: '', credential }
        : { ...bob, credential };
    let revision = 1;
    const setMember = async (
      role: 'viewer' | 'contributor',
      status: 'active' | 'revoked',
    ) => {
      await f.membership.service.changeMember(
        f.scope,
        person.principal.id,
        revision,
        { role, status },
        authority,
      );
      revision += 1;
    };
    const room = (id: string) => `/api/tasks/${id}/room`;
    const say = (
      text: string,
      id = f.task.id,
      headers: Record<string, string> = {},
    ) =>
      f.request(person, `${room(id)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ proposalId: text.replaceAll(' ', '-'), text }),
      });
    /** Refused exactly as a Task that doesn't exist. */
    const expectClosed = async () => {
      const unknown = 'eeeeeeee-1111-4111-8111-000000000000';
      for (const path of ['', '/history', '/document', '/events']) {
        const [refused, missing] = await Promise.all([
          f.request(person, `${room(f.task.id)}${path}`),
          f.request(person, `${room(unknown)}${path}`),
        ]);
        // The live stream has answered 200 by the time it looks, and ends.
        expect(refused.status, path).toBe(path === '/events' ? 200 : 404);
        const text = await refused.text();
        expect([refused.status, text], path).toEqual([
          missing.status,
          await missing.text(),
        ]);
        if (path === '/events')
          expect(text.trim()).toBe('event: terminal\ndata: {}');
      }
      const [refused, missing] = await Promise.all([
        say('Not mine to write'),
        say('Not mine to write', unknown),
      ]);
      expect([refused.status, await refused.text()]).toEqual([
        missing.status,
        await missing.text(),
      ]);
      expect(refused.status).toBe(404);
    };

    // Without a role.
    if (way === 'account') await setMember('viewer', 'revoked');
    await expectClosed();

    // As a member, with what the role allows and no more.
    if (way === 'tailscale') {
      const invitation = await f.membership.service.invite(
        f.scope,
        {
          email: null,
          role: 'viewer',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        },
        authority,
      );
      await f.membership.service.accept(invitation.token, {
        current: async () => ({ principal: cara, verifiedEmails: [] }),
        operator: async () => {},
      });
    } else await setMember('viewer', 'active');
    expect((await f.request(person, room(f.task.id))).status).toBe(200);
    expect((await say('As a viewer')).status).toBe(404);
    // The other Task isn't shared with anybody.
    expect((await f.request(person, room(f.privateTask.id))).status).toBe(404);
    await setMember('contributor', 'active');
    const said = await say('As a contributor');
    expect(said.status, await said.clone().text()).toBe(200);

    // Removed while the live stream is open.
    const stream = await openStream(f, person);
    try {
      await setMember('contributor', 'revoked');
      expect(await readUntil(stream.reader, 'event: terminal', 5000)).toContain(
        'event: terminal',
      );
    } finally {
      stream.abort.abort();
      await stream.reader.cancel();
    }
    await expectClosed();

    // The owner needs no role, at the computer or on their own phone, and
    // reads who wrote.
    for (const [where, own] of [
      ['at the computer', f.operatorCredential],
      ['on their phone', pair({ login: 'owner@example.test', whose: 'mine' })],
    ] as const) {
      const asOwner = (path: string, init: RequestInit = {}) =>
        f.app.request(`${origin}${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${own}`,
            Origin: origin,
            'Content-Type': 'application/json',
          },
        });
      const history = await asOwner(`${room(f.task.id)}/history`);
      expect(history.status, `${where}: ${await history.clone().text()}`).toBe(
        200,
      );
      expect(await history.text()).toContain('As a contributor');
      expect((await asOwner(room(f.privateTask.id))).status).toBe(200);
      const written = await asOwner(`${room(f.task.id)}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          proposalId: crypto.randomUUID(),
          text: 'From the owner',
        }),
      });
      expect(written.status, await written.clone().text()).toBe(200);
    }
    if (way === 'account') {
      // The same device without that account is one of the owner's again.
      const own = await f.app.request(`${origin}${room(f.privateTask.id)}`, {
        headers: { Authorization: `Bearer ${credential}` },
      });
      expect(own.status, await own.clone().text()).toBe(200);
    }
  },
  60000,
);

test('a member reads what people wrote in a shared Task and nothing of the owner’s own Agent runs, whichever address they ask', async () => {
  const f = await fixture({ ownersRun: true });
  const alice = f.people[0]!;
  const secret = 'Answer of the owner’s own run';
  const answers = vi
    .spyOn(TaskRoomConversationModule.prototype, 'answers')
    .mockResolvedValue([
      { turnId: 'turn-1', text: secret, occurredAt: new Date().toISOString() },
    ]);
  const readTask = f.graph.readTaskView.bind(f.graph);
  const task = vi
    .spyOn(f.graph, 'readTaskView')
    .mockImplementation((id: string) => {
      const found = readTask(id);
      return found && id === f.task.id
        ? { ...found, agentId: 'scout', sessionId: 'owner-run' }
        : found;
    });
  try {
    const room = `/api/tasks/${f.task.id}/room`;
    expect((await f.request(alice, room)).status).toBe(200);
    const said = await f.request(alice, `${room}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        proposalId: 'from-alice',
        text: 'What people wrote',
        expectedMember: {
          principalId: alice.principal.id,
          shareId: f.publication.shareId,
        },
      }),
    });
    expect(said.status, await said.clone().text()).toBe(200);
    // Alice has the chat open while the answer arrives.
    const stream = await openStream(f, alice);
    try {
      await f.runtime.projectTaskRoomRuntime!.publishAgentAnswers(
        f.task.id,
        'owner-run',
      );
      const sent = await readUntil(stream.reader, '"type":"history"', 10_000);
      expect(sent).not.toContain(secret);
    } finally {
      stream.abort.abort();
      await stream.reader.cancel();
    }
    // It is there: without this the rest would prove nothing.
    const owner = await f.app.request(`${origin}${room}/history`, {
      headers: { Authorization: `Bearer ${f.operatorCredential}` },
    });
    expect(await owner.text()).toContain(secret);
    for (const path of [
      `${room}/history`,
      `/api/projects/${f.project.slug}/shared-work/${f.task.id}/history?share=${f.publication.shareId}`,
    ]) {
      const answer = await f.request(alice, path);
      const text = await answer.text();
      expect(answer.status, `${path}: ${text}`).toBe(200);
      expect(text, path).toContain('What people wrote');
      expect(text, path).not.toContain(secret);
      expect(text, path).not.toContain('owner-run');
    }
    for (const path of [room, `${room}/document`]) {
      const text = await (await f.request(alice, path)).text();
      expect(text, path).not.toContain(secret);
    }
  } finally {
    task.mockRestore();
    answers.mockRestore();
  }
}, 60_000);

test('idle room recheck closes a revoked reader when membership subscription is absent', async () => {
  const f = await fixture();
  const bob = f.people[1]!;
  const opened = await f.request(bob, `/api/tasks/${f.task.id}/room`);
  expect(opened.status, await opened.clone().text()).toBe(200);
  vi.spyOn(f.membership.service, 'subscribe').mockImplementation(
    () => () => {},
  );
  const stream = await openStream(f, bob);
  try {
    await readUntil(stream.reader, 'event: ping', 20000);
    const started = performance.now();
    await f.membership.service.changeMember(
      f.scope,
      bob.principal.id,
      1,
      { role: 'contributor', status: 'revoked' },
      authority,
    );
    expect(await readUntil(stream.reader, 'event: terminal', 20000)).toContain(
      'event: terminal',
    );
    expect(performance.now() - started).toBeGreaterThan(5000);
  } finally {
    stream.abort.abort();
    await stream.reader.cancel();
  }
}, 60000);

test('two paired contributors publish and refine an approved agent answer through the shared Task HTTP routes', async () => {
  const f = await fixture({ sharedAgent: true });
  const [alice, bob] = f.people;
  if (!alice || !bob || !f.loader)
    throw new Error(
      'Expected two independent accounts and the shared configuration owner',
    );
  expect(alice.principal.id).not.toBe(bob.principal.id);
  const providerId = 'office-model';
  const modelId = 'writer:local';
  await f.storage.saveProviderConnection({
    id: providerId,
    name: 'Office model',
    type: 'ollama',
    enabled: true,
    capabilities: ['llm'],
    config: {},
  });
  const { slug: agentId } = await f.loader.createAgent({
    name: 'Project writer',
    project: f.project.slug,
    prompt: 'Answer briefly in English.',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'view',
    },
    execution: {
      modelConnectionId: providerId,
      sharedTurns: {
        version: AGENT_SHARED_TURNS_VERSION,
        mode: 'model-only',
        allowedModelIds: [modelId],
      },
    },
  });
  let installed = false;
  const sent: string[] = [];
  const transport = vi.fn<typeof fetch>(async (url, init) => {
    if (
      String(url) === `${DEFAULT_OLLAMA_BASE_URL}/api/tags` &&
      init?.method === 'GET'
    )
      return Response.json({
        models: installed ? [{ name: modelId, model: modelId, size: 100 }] : [],
      });
    if (
      String(url) !== `${DEFAULT_OLLAMA_BASE_URL}/v1/chat/completions` ||
      init?.method !== 'POST'
    )
      throw new Error('Unexpected model transport');
    sent.push(String(init.body));
    return Response.json({
      model: modelId,
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: {
            role: 'assistant',
            content: sent.length === 1 ? 'Friday at 10.' : 'Friday at 10 am.',
          },
        },
      ],
    });
  });
  vi.stubGlobal('fetch', transport);
  closers.push(() => {
    vi.unstubAllGlobals();
  });
  const room = `/api/tasks/${f.task.id}/room`;
  const share = `share=${encodeURIComponent(f.publication.shareId)}`;
  const capabilities = `${room}/agent-requests/shared-capabilities?${share}`;
  const requests = `${room}/agent-requests/shared?${share}`;
  const publications = `${room}/agent-results/shared?${share}`;
  const result = (ref: SharedResultRef) =>
    `${room}/agent-results/${encodeURIComponent(ref.sessionId)}/${encodeURIComponent(ref.turnId)}?${share}&sequence=${ref.sequence}&proposalDigest=${ref.proposalDigest}&contentDigest=${ref.contentDigest}`;
  const post = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const read = async <T = unknown>(
    person: typeof alice,
    path: string,
    init?: RequestInit,
  ) => {
    const response = await f.request(person, path, init);
    expect(response.status, `${path} ${await response.clone().text()}`).toBe(
      200,
    );
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const payload = (await response.json()) as { data: T };
    expect(payload).toMatchObject({ success: true });
    return payload.data;
  };
  const disabled = await f.request(alice, capabilities);
  expect(disabled.status).toBe(404);
  expect(await disabled.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: 'shared-task-agents',
  });
  expect(transport).not.toHaveBeenCalled();
  await f.featurePreviews.setEnabled('shared-task-agents', true);
  // No eligible model and no prior publication. No history to offer.
  expect((await f.request(alice, capabilities)).status).toBe(404);
  installed = true;
  const offered = await read<SharedWorkCapability>(alice, capabilities);
  expect(offered).toMatchObject({
    kind: 'available',
    mode: 'model-only',
    definitionBinding: 'required',
    agents: [{ agentId, modelIds: [modelId] }],
    context: { title: f.task.title },
  });
  if (offered.kind !== 'available' || !offered.context)
    throw new Error('No shared Brief');
  const { documentRevision, digest } = offered.context;
  const input = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    operationId: 'plan',
    taskCreatedAt: f.task.createdAt,
    agentId,
    modelId,
    expectedActorId: alice.principal.id,
    expectedDefinitionFingerprint: offered.agents[0]!.definitionFingerprint,
    prompt: 'First private scheduling request',
    target: { kind: 'new-thread' },
    context: {
      version: TASK_ROOM_SHARED_CONTEXT_VERSION,
      brief: { documentRevision, digest },
      results: [],
    },
  } as const;
  expect((await f.request(bob, requests, post(input))).status).toBe(404);
  expect(
    (
      await f.request(
        alice,
        requests,
        post({ ...input, modelId: 'not-approved' }),
      )
    ).status,
  ).toBe(404);
  expect(
    (await f.request(alice, capabilities.replace(f.task.id, f.privateTask.id)))
      .status,
  ).toBe(404);
  expect(sent).toEqual([]);
  const stale = {
    ...input,
    context: {
      ...input.context,
      brief: { documentRevision, digest: '0'.repeat(64) },
    },
  };
  // This prompt fits the wire limit but exceeds the compact journal limit.
  const oversized = { ...input, prompt: '\u0001'.repeat(12000) };
  const { expectedDefinitionFingerprint: _choice, ...legacy } = input;
  for (const [reason, intent] of [
    [
      'definition',
      { ...input, expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}` },
    ],
    ['definition', legacy],
    ['context', stale],
    ['capacity', oversized],
  ] as const)
    expect(await read(alice, requests, post(intent))).toEqual({
      version: TASK_ROOM_SHARED_WORK_VERSION,
      kind: 'not-sent',
      reason,
      expectedActorId: alice.principal.id,
      projectId: f.project.id,
      taskId: f.task.id,
      taskCreatedAt: f.task.createdAt,
      operationId: intent.operationId,
      inputDigest: hash('sha256', canonicalJson(intent)),
    });
  expect(await read(alice, requests)).toMatchObject({ records: [] });
  expect(sent).toEqual([]);
  const accepted = await read<{ record: SharedWorkRecord }>(
    alice,
    requests,
    post(input),
  );
  expect(accepted).toMatchObject({
    kind: 'accepted',
    replayed: false,
    record: { requesterId: alice.principal.id },
  });
  expect(
    (
      await f.request(
        alice,
        requests,
        post({
          ...input,
          expectedDefinitionFingerprint: `sha256:${'b'.repeat(64)}`,
        }),
      )
    ).status,
  ).toBe(404);
  expect(await read(bob, requests)).toMatchObject({ records: [] });
  const published = async (
    reader: typeof alice,
    author: typeof alice,
    count: number,
  ) => {
    const items = await vi.waitFor(
      async () => {
        const values = await read<{ reference: unknown }[]>(
          reader,
          publications,
        );
        expect(values).toHaveLength(count);
        return values;
      },
      { timeout: 15000, interval: 100 },
    );
    const latest = items.at(-1);
    expect(latest).toMatchObject({
      agentId,
      modelId,
      requesterId: author.principal.id,
    });
    const ref = latest?.reference;
    if (!isSharedResultRef(ref))
      throw new Error('Expected an exact result reference');
    return ref;
  };
  const first = await published(bob, alice, 1);
  // A different payload for a reserved operation cannot attest non-acceptance.
  expect((await f.request(alice, requests, post(stale))).status).toBe(404);
  expect(await read(alice, requests, post(input))).toMatchObject({
    kind: 'accepted',
    replayed: true,
    record: { inputDigest: accepted.record.inputDigest },
  });
  expect(await read(bob, result(first))).toEqual({
    reference: first,
    markdown: 'Friday at 10.',
  });
  expect(
    (await f.request(bob, result({ ...first, sequence: first.sequence + 1 })))
      .status,
  ).toBe(404);
  const reviewPath = (reference: SharedResultRef, id?: string) =>
    result(reference).replace(
      '?',
      `/review${id ? `/${encodeURIComponent(id)}` : ''}?`,
    );
  const options = (person: typeof alice, body?: object) => ({
    ...(body ? post(body) : {}),
    headers: {
      'Content-Type': 'application/json',
      'X-Station-Review-Actor': encodeURIComponent(person.principal.id),
    },
  });
  const review = reviewPath(first);
  await f.featurePreviews.setEnabled('task-review', false);
  const disabledComments = await f.request(bob, review, options(bob));
  expect(disabledComments.status).toBe(404);
  expect(await disabledComments.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: 'task-review',
  });
  await f.featurePreviews.setEnabled('task-review', true);
  expect(await read(bob, review, options(bob))).toEqual({
    reference: first,
    threads: [],
  });
  const comment = {
    anchor: {
      kind: 'text-quote',
      start: 10,
      end: 12,
      exact: '10',
      prefix: 'Friday at ',
      suffix: '.',
    },
    operationId: 'clarify-time',
    body: 'Which time zone?',
  };
  for (const [path, init] of [
    [review, options(alice, comment)],
    [review, post(comment)],
    [
      review,
      options(bob, { ...comment, anchor: { ...comment.anchor, exact: '11' } }),
    ],
    [
      reviewPath({ ...first, sequence: first.sequence + 1 }),
      options(bob, comment),
    ],
  ] as const)
    expect((await f.request(bob, path, init)).status).toBe(404);
  const opened = await read<{ thread: { threadId: string } }>(
    bob,
    review,
    options(bob, comment),
  );
  expect(opened).toMatchObject({
    reference: first,
    thread: {
      anchor: comment.anchor,
      state: 'open',
      events: [
        { kind: 'comment', actorId: bob.principal.id, body: comment.body },
      ],
    },
  });
  expect(await read(bob, review, options(bob, comment))).toEqual(opened);
  // Even an admitted response must not escape after a preview cycle.
  const held = await f.request(bob, review, options(bob));
  expect(held.status).toBe(200);
  await f.featurePreviews.setEnabled('task-review', false);
  await f.featurePreviews.setEnabled('task-review', true);
  await expect(held.text()).rejects.toThrow(/authorization ended/);
  const thread = reviewPath(first, opened.thread.threadId);
  const reply = {
    kind: 'reply',
    operationId: 'answer-zone',
    body: 'Denver time.',
  };
  expect(await read(alice, thread, options(alice, reply))).toMatchObject({
    thread: {
      events: [
        { actorId: bob.principal.id },
        { actorId: alice.principal.id, body: reply.body },
      ],
    },
  });
  expect(
    await read(
      bob,
      thread,
      options(bob, {
        kind: 'resolved',
        operationId: 'done',
        reason: 'Confirmed',
      }),
    ),
  ).toMatchObject({ thread: { state: 'resolved' } });
  const selected = {
    threadId: opened.thread.threadId,
    ordinal: 1,
    body: comment.body,
  };
  const requestReview = {
    ...input,
    operationId: 'review-zone',
    prompt: 'Address the selected feedback.',
    target: { kind: 'thread', thread: accepted.record.thread },
    context: { ...input.context, results: [first] },
    review: [selected],
  };
  expect(await read(alice, requests, post(requestReview))).toEqual({
    version: TASK_ROOM_SHARED_WORK_VERSION,
    kind: 'not-sent',
    reason: 'context',
    expectedActorId: alice.principal.id,
    projectId: f.project.id,
    taskId: f.task.id,
    taskCreatedAt: f.task.createdAt,
    operationId: requestReview.operationId,
    inputDigest: hash('sha256', canonicalJson(requestReview)),
  });
  expect(await read(alice, requests)).toMatchObject({
    records: [{ operationId: input.operationId }],
  });
  const reopened = await read(
    alice,
    thread,
    options(alice, { kind: 'reopened', operationId: 'again' }),
  );
  expect(reopened).toMatchObject({ thread: { state: 'open' } });
  expect(sent).toHaveLength(1);
  const next = await read(
    bob,
    requests,
    post({
      ...input,
      expectedActorId: bob.principal.id,
      prompt: 'Add am or pm.',
      target: { kind: 'thread', thread: accepted.record.thread },
      context: { ...input.context, results: [first] },
    }),
  );
  expect(next).toMatchObject({
    kind: 'accepted',
    replayed: false,
    record: { requesterId: bob.principal.id, thread: accepted.record.thread },
  });
  const revised = await published(alice, bob, 2);
  expect(await read(bob, reviewPath(revised), options(bob))).toEqual({
    reference: revised,
    threads: [],
  });
  expect(
    (
      await f.request(
        bob,
        reviewPath(revised, opened.thread.threadId),
        options(bob, reply),
      )
    ).status,
  ).toBe(404);
  expect(await read(alice, review, options(alice))).toMatchObject({
    reference: first,
    threads: [{ threadId: opened.thread.threadId, state: 'open' }],
  });
  expect(sent[1]).not.toContain(comment.body);
  expect(sent[1]).not.toContain(reply.body);
  expect(revised.turnId).not.toEqual(first.turnId);
  expect(revised.sessionId).toBe(first.sessionId);
  expect(await read(alice, result(revised))).toEqual({
    reference: revised,
    markdown: 'Friday at 10 am.',
  });
  expect(sent).toHaveLength(2);
  expect(sent[1]).toContain('Friday at 10.');
  expect(sent[1]).toContain('Add am or pm.');
  expect(sent[1]).not.toContain(input.prompt);
  for (const candidate of [
    { ...requestReview, review: [{ ...selected, body: 'forged' }] },
    { ...requestReview, context: { ...input.context, results: [revised] } },
    { ...requestReview, review: [selected, selected] },
    { ...requestReview, target: { kind: 'new-thread' } },
  ])
    expect((await f.request(alice, requests, post(candidate))).status).toBe(
      404,
    );
  await f.featurePreviews.setEnabled('task-review', false);
  expect((await f.request(alice, requests, post(requestReview))).status).toBe(
    404,
  );
  await f.featurePreviews.setEnabled('task-review', true);
  expect(sent).toHaveLength(2);
  // A lost acceptance followed by a same-key retry can produce only one reply.
  const lost = await f.request(alice, requests, post(requestReview));
  expect(lost.status).toBe(200);
  await lost.body?.cancel();
  expect(await read(alice, requests, post(requestReview))).toMatchObject({
    kind: 'accepted',
    replayed: true,
  });
  const addressed = await published(bob, alice, 3);
  expect(sent).toHaveLength(3);
  const { messages } = JSON.parse(sent[2]!);
  expect(messages).toEqual([
    { role: 'system', content: 'Answer briefly in English.' },
    { role: 'user', content: expect.any(String) },
  ]);
  expect(JSON.parse(messages[1].content)).toEqual({
    brief: {
      title: offered.context.title,
      description: offered.context.description,
      text: offered.context.text,
    },
    selectedAnswers: ['Friday at 10.'],
    selectedComments: 'Selected review comments:\n1. "Which time zone?"',
    request: requestReview.prompt,
  });
  expect(sent[2]).not.toContain(reply.body);
  expect(sent[2]).not.toContain(selected.threadId);
  expect(sent[2]).not.toContain(bob.principal.id);
  for (const person of [alice, bob]) {
    expect(await read(person, review, options(person))).toMatchObject({
      reference: first,
      threads: [
        {
          threadId: selected.threadId,
          agentReplies: [
            {
              reference: addressed,
              agentId,
              requesterId: alice.principal.id,
              ordinals: [1],
            },
          ],
        },
      ],
    });
  }
  expect(await read(bob, reviewPath(revised), options(bob))).toEqual({
    reference: revised,
    threads: [],
  });
  await read(
    bob,
    thread,
    options(bob, {
      kind: 'resolved',
      operationId: 'after-publication',
      reason: 'Time updated',
    }),
  );
  expect(await read(alice, requests, post(requestReview))).toMatchObject({
    kind: 'accepted',
    replayed: true,
    record: { state: 'placed' },
  });
  const decisions = `${room}/agent-decisions/shared?${share}`;
  const approve = (
    reference: SharedResultRef,
    expectedActorId = bob.principal.id,
  ) => f.request(bob, decisions, post({ expectedActorId, reference }));
  expect(await read(bob, decisions)).toEqual({
    canApprove: false,
    accepted: [],
  });
  expect((await approve(addressed)).status).toBe(404);
  await f.membership.service.changeMember(
    f.scope,
    bob.principal.id,
    1,
    { role: 'admin', status: 'active' },
    authority,
  );
  const heldDecisions = await f.request(bob, decisions);
  expect(heldDecisions.status).toBe(200);
  await f.featurePreviews.setEnabled('task-review', false);
  expect((await approve(addressed)).status).toBe(404);
  await f.featurePreviews.setEnabled('task-review', true);
  await expect(heldDecisions.text()).rejects.toThrow(/authorization ended/);
  expect((await approve(first)).status).toBe(404);
  expect((await approve(revised)).status).toBe(404);
  expect(
    (await approve({ ...addressed, contentDigest: first.contentDigest }))
      .status,
  ).toBe(404);
  expect((await approve(addressed, alice.principal.id)).status).toBe(404);
  expect(await read(bob, decisions)).toEqual({
    canApprove: true,
    accepted: [],
  });
  const acceptLatest = () =>
    read(
      bob,
      decisions,
      post({ expectedActorId: bob.principal.id, reference: addressed }),
    );
  const [receipt, replay] = await Promise.all([acceptLatest(), acceptLatest()]);
  expect(receipt).toEqual({
    reference: addressed,
    approverId: bob.principal.id,
    acceptedAt: expect.any(String),
  });
  expect(replay).toEqual(receipt);
  expect(await read(alice, decisions)).toEqual({
    canApprove: false,
    accepted: [receipt],
  });
  expect(
    (await f.request(alice, decisions.replace(share, 'share=old'))).status,
  ).toBe(404);
  const history = {
    version: TASK_ROOM_SHARED_WORK_VERSION,
    kind: 'unavailable',
    reason: 'agent',
  };
  installed = false;
  expect(await read(alice, capabilities)).toEqual(history);
  installed = true;
  await f.loader.updateAgent(agentId, {
    execution: { modelConnectionId: providerId },
  });
  const calls = transport.mock.calls.length;
  expect(await read(bob, capabilities)).toEqual(history);
  expect(await read(bob, publications)).toHaveLength(3);
  expect(await read(alice, decisions)).toEqual({
    canApprove: false,
    accepted: [receipt],
  });
  expect(await read(bob, result(first))).toEqual({
    reference: first,
    markdown: 'Friday at 10.',
  });
  expect(await read(bob, review, options(bob))).toMatchObject({
    reference: first,
    threads: [
      { threadId: selected.threadId, agentReplies: [{ reference: addressed }] },
    ],
  });
  expect(
    (
      await f.request(
        alice,
        requests,
        post({ ...input, operationId: 'after-turn-off' }),
      )
    ).status,
  ).toBe(404);
  expect(transport).toHaveBeenCalledTimes(calls);
  await f.featurePreviews.setEnabled('shared-task-agents', false);
  for (const path of [capabilities, publications, result(first)])
    expect((await f.request(bob, path)).status).toBe(404);
  await f.featurePreviews.setEnabled('shared-task-agents', true);
  const delayed = await f.request(bob, review, options(bob));
  expect(delayed.status).toBe(200);
  await f.membership.service.changeMember(
    f.scope,
    bob.principal.id,
    2,
    { role: 'viewer', status: 'active' },
    authority,
  );
  await expect(delayed.text()).rejects.toThrow(/authorization ended/);
  for (const path of [capabilities, publications])
    expect((await f.request(bob, path)).status).toBe(404);
  expect((await f.request(bob, review, options(bob))).status).toBe(404);
  expect((await f.request(bob, thread, options(bob, reply))).status).toBe(404);
  expect((await approve(addressed)).status).toBe(404);
  expect((await f.request(bob, decisions)).status).toBe(404);
  expect((await f.request(bob, result(revised))).status).toBe(404);
  expect((await f.request(bob, result(addressed))).status).toBe(404);
  // Membership still admits ordinary history. Shared answers must go through
  // the current publication and execute checks even after a role downgrade.
  for (const path of [
    `${room}/history`,
    `/api/projects/${f.project.slug}/shared-work/${f.task.id}/history?${share}`,
  ]) {
    const response = await f.request(bob, path);
    expect(response.status, path).toBe(200);
    const payload = await response.json();
    expect(payload).toMatchObject({
      success: true,
      data: { kind: 'available' },
    });
    expect(JSON.stringify(payload)).not.toContain('Friday at 10');
  }
  await f.membership.service.changeMember(
    f.scope,
    bob.principal.id,
    3,
    { role: 'viewer', status: 'revoked' },
    authority,
  );
  expect((await approve(addressed)).status).toBe(404);
  for (const path of [
    capabilities,
    requests,
    publications,
    decisions,
    result(first),
    result(addressed),
  ]) {
    expect((await f.request(bob, path)).status, path).toBe(404);
  }
  expect(await read(alice, result(first))).toEqual({
    reference: first,
    markdown: 'Friday at 10.',
  });
  expect(sent).toHaveLength(3);
}, 60000);

test('a signed-in Project member can open a published lesson until membership or source sharing ends', async ({
  skip,
}) => {
  skip(process.platform === 'win32', 'Station offers no lessons on Windows');
  const f = await fixture({ learning: true });
  const [alice, bob] = f.people;
  if (!alice || !bob || !f.learningReview)
    throw new Error('Missing lesson fixture');
  const path = `/api/projects/${f.project.slug}/learning`;
  const headers = { 'x-station-learning-project-id': f.project.id };
  const read = (person: typeof alice, query = '') =>
    f.request(person, `${path}/published/lessons${query}`, { headers });
  expect((await read(bob)).status).toBe(404);
  await f.featurePreviews.setEnabled('learning-lifecycle-review', true);
  await f.graph.updateTaskStatus(f.task.id, 'in_progress');
  await f.graph.updateTaskStatus(f.task.id, 'done');
  const source = {
    kind: 'task-standing',
    taskId: f.task.id,
    taskCreatedAt: f.task.createdAt,
    recordKind: 'decision',
    key: 'capacity',
    version: 1,
  } as const;
  expect(
    f.store.taskMemoryStore().writeRecord({
      projectId: f.project.id,
      taskId: f.task.id,
      taskCreatedAt: f.task.createdAt,
      author: { kind: 'person', principalId: alice.principal.id },
      write: {
        kind: 'decision',
        key: source.key,
        text: 'Original private wording',
        importance: 'standing',
      },
    }).kind,
  ).toBe('recorded');
  const scope = { kind: 'project', id: f.project.id } as const;
  const { service } = f.learningReview.forProject(
    scope.id,
    operator.id,
    () => {},
    true,
  );
  const prepared = await service.prepare(scope, source);
  if (prepared.state !== 'available')
    throw new Error('Standing decision missing');
  const publish = async (id: string, shared: boolean) => {
    const audience = shared ? { publishToProject: true as const } : {};
    await service.propose(scope, {
      ...audience,
      intentId: `propose-${id}`,
      learningId: id,
      source,
      expectedSourceRef: prepared.ref,
      kind: 'guideline',
      title: id,
      body: `Guidance for ${id}`,
      expectedEffect: 'Private evaluation',
    });
    await service.apply(scope, id, {
      action: 'evaluate',
      status: 'supported',
      evidence: [prepared.ref],
      expectedRevision: 1,
      intentId: `evaluate-${id}`,
    });
    await service.apply(scope, id, {
      action: 'approve',
      rationale: 'Private rationale',
      expectedRevision: 2,
      intentId: `approve-${id}`,
    });
    await service.apply(scope, id, {
      action: 'activate',
      ...audience,
      expectedRevision: 3,
      intentId: `activate-${id}`,
    });
  };
  await publish('operator-only', false);
  await publish('first', true);
  expect((await f.request(bob, path, { headers })).status).toBe(403);
  const minted = await f.request(bob, '/api/access/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Script', scope: 'orchestration:read' }),
  });
  expect(minted.status).toBe(201);
  const { secret } = (await minted.json()) as { secret: string };
  const script = await f.app.request(`${origin}${path}/published/lessons`, {
    headers: { ...headers, Authorization: `Bearer ${secret}` },
  });
  expect(script.status).toBe(403);
  expect(await script.text()).not.toContain('first');
  const list = await read(bob);
  expect(list.status, await list.clone().text()).toBe(200);
  const index = (await list.json()) as {
    data: { lessons: Array<{ ref: { revision: string } }> };
  };
  expect(index.data.lessons).toHaveLength(1);
  const revision = index.data.lessons[0]!.ref.revision;
  const exact = `?id=first&revision=${revision}`;
  const detail = await (await read(bob, exact)).text();
  expect(detail).toContain('Guidance for first');
  expect(detail).toContain(alice.principal.id);
  expect(detail).not.toMatch(
    /Original private wording|Private evaluation|Private rationale|operator-only/,
  );
  await publish('correction', true);
  const replacement = await service.get(scope, 'correction');
  if (
    replacement.state !== 'available' ||
    replacement.projection.candidate.state !== 'available'
  )
    throw new Error('Correction missing');
  const replacementRevision =
    replacement.projection.candidate.value.proposedRevisionRef!.revision;
  await service.apply(scope, 'first', {
    action: 'supersede',
    replacementId: 'correction',
    replacementRevision,
    expectedRevision: 4,
    intentId: 'replace',
  });
  expect(await (await read(bob, exact)).text()).not.toContain(
    'Guidance for first',
  );
  const corrected = await read(
    bob,
    `?id=correction&revision=${replacementRevision}`,
  );
  expect(await corrected.json()).toMatchObject({
    data: {
      selected: {
        body: 'Guidance for correction',
        replaces: [{ id: 'first', revision }],
      },
    },
  });
  await f.membership.service.changeMember(
    f.scope,
    bob.principal.id,
    1,
    { role: 'contributor', status: 'revoked' },
    authority,
  );
  expect((await read(bob)).status).toBe(403);
  expect(await (await read(alice)).text()).toContain('correction');
  f.membership.sharedTasks.unshare(f.task.id, f.publication.shareId);
  expect(await (await read(alice)).json()).toEqual({
    success: true,
    data: { projectId: f.project.id, lessons: [] },
  });
});

test('shared Task presence starts hidden, requires each guest’s consent and drops revoked people immediately', async () => {
  const f = await fixture();
  const [alice, bob] = f.people;
  if (!alice || !bob) throw new Error('Expected two signed-in people');
  const path = `/api/projects/${f.project.slug}/shared-work/${f.task.id}/presence?share=${f.publication.shareId}`;
  const preview = 'shared-task-presence';
  const presence = (person: typeof alice, command?: object) =>
    f.request(person, path, {
      method: command ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Station-Typing': '1',
        'X-Station-Presence': encodeURIComponent(
          JSON.stringify({
            principalId: person.principal.id,
            project: f.scope,
            task: { id: f.task.id, createdAt: f.task.createdAt },
          }),
        ),
      },
      body: command ? JSON.stringify(command) : undefined,
    });
  const read = async (person: typeof alice, command?: object) => {
    const response = await presence(person, command);
    expect(
      response.status,
      response.ok ? undefined : await response.text(),
    ).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const { data } = (await response.json()) as {
      data: ProjectSharedTaskPresence;
    };
    expect(data.shareId).toBe(f.publication.shareId);
    return data;
  };
  const disabled = await presence(alice);
  expect(disabled.status).toBe(404);
  expect(await disabled.json()).toMatchObject({
    code: 'feature_preview_disabled',
    previewId: preview,
  });
  await f.featurePreviews.setEnabled(preview, true);
  const first = await read(alice);
  expect(first).toMatchObject({ canPublish: true, people: [] });
  expect((await read(bob)).people).toEqual([]);
  const show = {
    command: 'show',
    generation: first.generation,
    visitId: crypto.randomUUID(),
  };
  expect((await presence(bob, show)).status).toBe(404);
  const shown = await read(alice, show);
  expect(shown.leaseId).toBeTruthy();
  const visible = await read(bob);
  expect(visible.people).toEqual([
    { key: expect.any(String), label: first.selfLabel },
  ]);
  expect(JSON.stringify(visible)).not.toContain(alice.principal.id);
  expect(JSON.stringify(visible)).not.toContain(shown.leaseId!);
  expect(shown.canType).toBe(true);
  const signal = {
    ...show,
    command: 'typing',
    leaseId: shown.leaseId,
    typing: true,
    sequence: 1,
  };
  await read(alice, signal);
  expect((await read(bob)).people).toEqual([
    { ...visible.people[0], typing: true },
  ]);
  await read(alice, { ...signal, typing: false, sequence: 2 });
  expect((await presence(alice, signal)).status).toBe(404);
  expect((await read(bob)).people).toEqual(visible.people);
  expect((await read(alice)).people).toEqual([]);
  await read(alice, { ...show, command: 'hide', leaseId: shown.leaseId });
  expect((await read(bob)).people).toEqual([]);
  await read(alice, { ...show, visitId: crypto.randomUUID() });
  expect((await read(bob)).people).toHaveLength(1);
  await f.featurePreviews.setEnabled(preview, false);
  expect((await presence(bob)).status).toBe(404);
  await f.featurePreviews.setEnabled(preview, true);
  expect((await read(bob)).people).toEqual([]);
  expect((await presence(alice, show)).status).toBe(404);
  await read(alice, {
    ...show,
    generation: (await read(alice)).generation,
    visitId: crypto.randomUUID(),
  });
  expect((await read(bob)).people).toHaveLength(1);
  await f.membership.service.changeMember(
    f.scope,
    alice.principal.id,
    1,
    { role: 'contributor', status: 'revoked' },
    authority,
  );
  expect((await read(bob)).people).toEqual([]);
  expect((await presence(alice)).status).toBe(404);
}, 60000);

test('a page’s write reaches only the person it was written for', async () => {
  const f = await fixture();
  const pairing = f.security.devicePairing;
  const offer = pairing.createOffer({
    endpoint: origin,
    scope: 'orchestration:read orchestration:operate',
  });
  const pending = pairing.requestPairing({
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Shared browser',
    requesterPosition: 'unproven',
    source: 'same-origin',
  });
  pairing.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  const browser = pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  }).credential;
  const [alice, bob] = f.people;
  const send = (
    credential: string,
    cookie: string | undefined,
    path: string,
    init: { method?: string; writtenFor?: string; body?: unknown } = {},
  ) =>
    f.app.request(`${origin}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${credential}`,
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(init.writtenFor
          ? { [WRITTEN_FOR_HEADER]: encodeURIComponent(init.writtenFor) }
          : {}),
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });
  /** Whom the page is told, and so names. */
  const told = async (credential: string, cookie?: string) => {
    const seen = await send(credential, cookie, '/api/auth/authority');
    expect(seen.status, await seen.clone().text()).toBe(200);
    const body = (await seen.json()) as {
      data?: { principal: { id: string } };
      principal?: { id: string };
    };
    return (body.data ?? body).principal!.id;
  };
  const codeOf = async (response: Response) => {
    const text = await response.text();
    return text.startsWith('{')
      ? (JSON.parse(text) as { code?: string }).code
      : undefined;
  };
  const room = `/api/tasks/${f.task.id}/room`;
  // Open, so that a message let through would be found in its history.
  expect((await f.request(alice!, room)).status).toBe(200);
  // Chat (sent, queued and kept offline), a steer, the Task's chat, its brief
  // and the preferences.
  const writes = [
    ['POST', '/api/orchestration/chat', { message: 'Alice’s words' }],
    ['POST', '/api/orchestration/chat/chat-1/continue', { message: 'x' }],
    [
      'POST',
      '/api/orchestration/conversations/chat-1/inbox',
      { kind: 'steer' },
    ],
    ['POST', `${room}/messages`, { proposalId: 'p-1', text: 'Let through' }],
    ['POST', `${room}/edit-plan`, { intentId: 'i-1', desiredText: 'x' }],
    ['PATCH', '/api/me/preferences', { theme: 'dark' }],
  ] as const;
  let sent = 0;
  // Another account, and the operator beside an account of their own.
  for (const [credential, first, then] of [
    [browser, alice!.cookie, bob!.cookie],
    [browser, undefined, alice!.cookie],
    [browser, alice!.cookie, undefined],
    [f.operatorCredential, undefined, alice!.cookie],
  ] as const) {
    const writtenFor = await told(credential, first);
    // The operator's own key can stay the operator beside an account.
    const samePerson = (await told(credential, then)) === writtenFor;
    expect(samePerson && credential === browser).toBe(false);
    for (const [method, path, body] of writes) {
      const elsewhere = await send(credential, then, path, {
        method,
        writtenFor,
        // Its own words and number, to be looked for afterwards.
        body:
          !samePerson && path.endsWith('/messages')
            ? { proposalId: `refused-${sent++}`, text: 'Refused words' }
            : body,
      });
      const refused =
        (await codeOf(elsewhere)) === WRITTEN_FOR_SOMEBODY_ELSE_CODE;
      expect(refused, path).toBe(!samePerson);
      if (refused) expect(elsewhere.status, path).toBe(409);
      for (const accepted of [
        await send(credential, first, path, { method, writtenFor, body }),
        await send(credential, then, path, { method, body }),
      ])
        expect(await codeOf(accepted), path).not.toBe(
          WRITTEN_FOR_SOMEBODY_ELSE_CODE,
        );
    }
  }
  // Signed in again, on a new session: still the same person.
  const again = await f.app.request(
    `${origin}/api/account-auth/sign-in/username`,
    {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'roomalice',
        password: 'Room fixture password 12345',
      }),
    },
  );
  expect(again.status, await again.clone().text()).toBe(200);
  const renewed = again.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  expect(await told(browser, renewed)).toBe(await told(browser, alice!.cookie));
  // Refused words are nowhere; the ones for the present person are.
  const text = 'Only as Alice';
  const post = (cookie: string, proposalId: string) =>
    f.request({ ...alice!, cookie }, `${room}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [WRITTEN_FOR_HEADER]: encodeURIComponent(alice!.principal.id),
      },
      body: JSON.stringify({
        proposalId,
        text,
        expectedMember: {
          principalId: alice!.principal.id,
          shareId: f.publication.shareId,
        },
      }),
    });
  const history = async () => {
    const read = await f.request(alice!, `${room}/history`);
    expect(read.status, await read.clone().text()).toBe(200);
    return read.text();
  };
  const posted = await post(renewed, 'as-alice');
  expect(posted.status, await posted.clone().text()).toBe(200);
  expect(await history()).toContain(text);
  expect(await history()).not.toContain('Refused words');
});
