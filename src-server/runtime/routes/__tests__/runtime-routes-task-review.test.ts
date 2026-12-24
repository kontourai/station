/** Real runtime composition, TaskGraph, room worker and SQLite; inert unrelated services. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';
import * as reviewContracts from '@kontourai/station-contracts/task-review';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { createTaskReviewCaptureRoutes } from '../../../routes/orchestration/task-review-captures.js';
import * as auth from '../../../routes/system/auth.js';
import { __resetStationServerSelfAttestationForTests } from '../../../security/station-server-scope.js';
import type { CdpTransport } from '../../../services/browser/browser-host.js';
import { ChromiumAcquisition } from '../../../services/browser/chromium-acquisition.js';
import { ChromiumServerHost } from '../../../services/browser/hosts/chromium-server-host.js';
import { FeaturePreviewRegistry } from '../../../services/feature-previews/feature-preview-registry.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { NotificationService } from '../../../services/notifications/notification-service.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { TaskCaptureBlobStore } from '../../../services/projects/task-capture-blob-store.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { TaskOutputModule } from '../../../services/projects/task-output-module.js';
import { TASK_REVIEW_ITEM_MAX_BYTES } from '../../../services/projects/task-review-module.js';
import { EnvironmentSecurityService } from '../../../services/ssh/environment-security-service.js';
import {
  STATION_CONTROL_ORIGIN_AGENT_TOOL,
  STATION_CONTROL_ORIGIN_HEADER,
} from '../../../tools/station-control-shared.js';
import { execGit } from '../../../utils/git-exec.js';
import { createLogger } from '../../../utils/logger.js';
import { configureRuntimeRoutes } from '../runtime-routes.js';

const support = vi.hoisted(() => ({
  notificationService: undefined as unknown,
}));

vi.mock('../runtime-route-support.js', () => {
  const stub = new Proxy({}, { get: () => () => undefined });
  return {
    configureRuntimeSupportServices: () => ({
      schedulerService: stub,
      notificationService: support.notificationService,
      attentionProjection: stub,
      webPushService: stub,
      webPushEnabled: false,
    }),
    createRuntimeSystemRouteDeps: () => stub,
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

const OPERATOR_CREDENTIAL = 'test-only-operator-credential-task-review';
const REVOKED_CREDENTIAL = 'test-only-revoked-person-task-review';
const PROJECT = 'project-alpha';
const OTHER_PROJECT = 'project-beta';
const PROJECT_ID = randomUUID();
const OTHER_PROJECT_ID = randomUUID();
const AT = '2026-10-04T00:00:00.000Z';
const makeTempDir = trackTempDirs();

test('Task capture refuses operator-device Browser view standing', async () => {
  const listSessions = vi.fn(() => []);
  const app = createTaskReviewCaptureRoutes({
    logger: { warn() {} },
    runtime: {
      personTaskReviewAccess: async () => ({
        kind: 'granted',
        staleOutcome: { kind: 'not-found' },
        write: {
          projectId: 'alpha',
          taskId: 'task',
          taskCreatedAt: '2026-01-01',
          author: { kind: 'human', principalId: 'person' },
          beforeCommit: () => true,
        },
      }),
    } as never,
    captures: {} as never,
    registry: { listSessions } as never,
    localProjectIdFor: () => 'alpha',
    authorizeProject: async () => ({ kind: 'operator-device' }),
    isStationInternalRequest: () => false,
    isAgentRequest: () => false,
    isRequestPrincipalCurrent: () => true,
  });
  const response = await app.request('/task/review/capture-sessions');
  expect(response.status).toBe(403);
  expect(listSessions).not.toHaveBeenCalled();
});

describe('Task review through configureRuntimeRoutes', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    const failures: unknown[] = [];
    for (const close of closers.splice(0)) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    vi.restoreAllMocks();
    if (failures.length)
      throw new AggregateError(failures, 'Task review teardown failed');
  });

  async function setup(
    options: {
      projectInHomeRepository?: boolean;
      captureWorkspace?: boolean;
      codeReview?: boolean;
      operatorDisplay?: string;
    } = {},
  ) {
    const homeDir = makeTempDir('station-task-review-');
    const projectDir = options.projectInHomeRepository
      ? join(homeDir, 'project')
      : options.captureWorkspace
        ? realpathSync(makeTempDir('station-review-workspace-'))
        : homeDir;
    if (options.projectInHomeRepository || options.captureWorkspace) {
      if (options.projectInHomeRepository) mkdirSync(projectDir);
      for (const args of [
        ['init'],
        [
          '-c',
          'user.name=Station test',
          '-c',
          'user.email=station-test@example.invalid',
          'commit',
          '--allow-empty',
          '-m',
          'fixture',
        ],
      ])
        await execGit(args, {
          cwd: options.projectInHomeRepository ? homeDir : projectDir,
          windowsHide: true,
        });
    }
    const notifications = new NotificationService(
      new EventBus(),
      homeDir,
      999_999,
    );
    closers.push(() => notifications.shutdown());
    support.notificationService = notifications;
    __resetStationServerSelfAttestationForTests();

    const store = new EventStore(join(homeDir, 'orchestration.sqlite'));
    closers.push(async () => {
      await store.close();
    });
    const orchestration = new OrchestrationService({
      adapterRegistry: {
        register() {},
        get: () => undefined,
        list: () => [],
      } as never,
      eventBus: new EventBus(),
      eventStore: store,
      logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn() } as never,
    });
    closers.unshift(async () => {
      await orchestration.shutdown();
    });
    const projectService = {
      listProjects: () => [
        { id: PROJECT_ID, slug: PROJECT },
        { id: OTHER_PROJECT_ID, slug: OTHER_PROJECT },
      ],
      getProject: (slug: string) => {
        if (![PROJECT, OTHER_PROJECT].includes(slug))
          throw new Error('missing project');
        return {
          id: slug === PROJECT ? PROJECT_ID : OTHER_PROJECT_ID,
          slug,
          workingDirectory: projectDir,
          name: 'Project alpha',
          createdAt: AT,
          updatedAt: AT,
        };
      },
    };
    const taskGraph = new TaskGraphService(homeDir, {
      projectService: projectService as never,
    });

    // The room's revision evidence is signed by the real security service;
    // without it every edit after the first waits on an undrained publication.
    const security = new EnvironmentSecurityService({
      homeDir: join(homeDir, 'security-home'),
    });
    await security.initialize();

    const app = new Hono();
    let resolvePort!: (port: number) => void;
    const listening = new Promise<number>((resolve) => {
      resolvePort = resolve;
    });
    const server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (info) => resolvePort((info as AddressInfo).port),
    );
    closers.unshift(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const port = await listening;
    const runtimeLogger = {
      debug() {},
      info() {},
      warn: vi.fn(),
      error: vi.fn(),
    };
    let revokedGrant = false;
    let operatorGrant = true;
    const featurePreviews = options.codeReview
      ? new FeaturePreviewRegistry(
          homeDir,
          createLogger({ name: 'task-review-test' }),
        )
      : undefined;
    await featurePreviews?.setEnabled('task-review', true);
    const context = deepStub({
      ...(featurePreviews ? { featurePreviews } : {}),
      eventBus: new EventBus(),
      projectSharedTasks: undefined,
      deploymentAuthentication: undefined,
      localAccounts: undefined,
      applicationSessions: undefined,
      app,
      port,
      appConfig: {},
      configLoader: {
        getProjectHomeDir: () => homeDir,
        loadAppConfig: () => ({}),
      },
      logger: runtimeLogger,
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
      orchestrationEventStore: store,
      orchestrationService: orchestration,
      storageAdapter: deepStub({
        getProject: (slug: string) => {
          if (slug !== PROJECT) throw new Error('no project');
          return { id: PROJECT_ID };
        },
      }),
      projectMembership: undefined,
      taskGraphService: taskGraph,
      projectService,
      environmentSecurityService: deepStub({
        devicePairing: deepStub({
          listKnownPrincipals: () => [
            {
              id: LOCAL_OPERATOR_PRINCIPAL_ID,
              display: options.operatorDisplay ?? 'Test owner',
            },
            { id: 'private-owner', display: 'Private starter' },
          ],
          listDevices: () => [],
        }),
        verifyCredential: (credential: string) =>
          [OPERATOR_CREDENTIAL, REVOKED_CREDENTIAL].includes(credential),
        authorizeCredential: (credential: string) =>
          [OPERATOR_CREDENTIAL, REVOKED_CREDENTIAL].includes(credential),
        verifyOperatorCredential: (credential: string) => {
          if (credential === OPERATOR_CREDENTIAL) return operatorGrant;
          if (credential !== REVOKED_CREDENTIAL) return false;
          // Accepted with a resolved operator identity at ingress, then revoked
          // before the room's separate person-grant lookup.
          const current = !revokedGrant;
          revokedGrant = true;
          return current;
        },
        resolveGrantedScope: (credential: string) =>
          [OPERATOR_CREDENTIAL, REVOKED_CREDENTIAL].includes(credential)
            ? 'orchestration:read orchestration:operate terminal:operate'
            : undefined,
        identifyDevice: () => undefined,
        signRevisionEvidenceAuthorityBinding: (
          ...args: Parameters<
            EnvironmentSecurityService['signRevisionEvidenceAuthorityBinding']
          >
        ) => security.signRevisionEvidenceAuthorityBinding(...args),
      }),
    });
    Reflect.set(context as object, 'buildRuntimeContext', () => context);
    const createWorking = store.createProjectTaskRoomWorkingState.bind(store);
    let working!: ReturnType<typeof createWorking>;
    vi.spyOn(store, 'createProjectTaskRoomWorkingState').mockImplementation(
      (options) => (working = createWorking(options)),
    );
    const configured = configureRuntimeRoutes(
      context as unknown as Parameters<typeof configureRuntimeRoutes>[0],
    );
    closers.unshift(() => configured.projectRoomRuntime.close());
    closers.unshift(async () => {
      // The room workers share the orchestration SQLite file.
      const closed = await configured.projectTaskRoomRuntime?.close();
      expect(closed?.kind).toBe('closed');
    });
    if (configured.browserService)
      closers.unshift(() => configured.browserService!.shutdown());
    await configured.kitLifecycleReady;
    const base = `http://127.0.0.1:${port}`;

    const asOperator = async (
      method: string,
      path: string,
      body?: unknown,
      credential = OPERATOR_CREDENTIAL,
    ): Promise<{ status: number; json: any }> => {
      if (credential === REVOKED_CREDENTIAL) revokedGrant = false;
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${credential}`,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      expect(
        response.status,
        JSON.stringify(runtimeLogger.error.mock.calls),
      ).not.toBe(500);
      let json: any;
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
      return { status: response.status, json };
    };

    const task = await taskGraph.createTask({
      projectId: PROJECT,
      title: 'Review the plan',
    });
    const reviewPath = `/api/tasks/${task.id}/review`;
    const edit = async (desiredText: string) => {
      const planned = await asOperator(
        'POST',
        `/api/tasks/${task.id}/room/edit-plan`,
        {
          intentId: `edit-${crypto.randomUUID()}`,
          desiredText,
          selection: { anchor: 0, focus: 0 },
        },
      );
      expect(planned.status, JSON.stringify(planned.json)).toBe(200);
      expect(planned.json.data.kind).toBe('planned');
      const settled = await asOperator(
        'POST',
        `/api/tasks/${task.id}/room/batches`,
        {
          intentId: planned.json.data.intentId,
          intentDigest: planned.json.data.digest,
        },
      );
      expect(settled.status, JSON.stringify(settled.json)).toBe(200);
      expect(settled.json.data.kind).toBe('committed');
    };
    const createThread = async () => {
      const view = await asOperator('GET', reviewPath);
      expect(view.status, JSON.stringify(view.json)).toBe(200);
      const plan = view.json.data.items.find(
        (item: any) => item.kind === 'plan',
      );
      const response = await asOperator('POST', `${reviewPath}/threads`, {
        artifact: plan.artifact,
        anchor: {
          kind: 'text-quote',
          start: 0,
          end: 10,
          exact: 'First plan',
          prefix: '',
          suffix: '',
        },
        body: 'Please explain this.',
        operationId: 'thread-create',
      });
      expect(response.status, JSON.stringify(response.json)).toBe(200);
      return response.json.data.thread;
    };
    const evidence = () => {
      const db = new DatabaseSync(join(homeDir, 'orchestration.sqlite'), {
        readOnly: true,
      });
      try {
        return db
          .prepare(
            'SELECT * FROM revision_evidence_receipts ORDER BY revision_id',
          )
          .all();
      } finally {
        db.close();
      }
    };
    return {
      asOperator,
      base,
      revokePerson: () => {
        operatorGrant = false;
      },
      runtimeLogger,
      orchestration,
      homeDir,
      runtime: configured.projectTaskRoomRuntime!,
      task,
      taskGraph,
      store,
      working,
      edit,
      reviewPath,
      createThread,
      evidence,
    };
  }

  test('code review lists five distinct readable writer conversations and rechecks access after reading details', async () => {
    const e = await setup({ captureWorkspace: true, codeReview: true });
    function session(id: string, owner = LOCAL_OPERATOR_PRINCIPAL_ID) {
      e.store.upsertSession({
        provider: 'claude',
        threadId: id,
        status: 'closed',
        createdAt: AT,
        updatedAt: AT,
      });
      e.store.appendEvent({
        eventId: randomUUID(),
        threadId: id,
        sessionId: id,
        provider: 'claude',
        method: 'session.started',
        createdAt: AT,
        metadata: { userId: owner },
      });
    }
    function continueChat(id: string, owner: string) {
      const child = `${id}:child`;
      e.store.reserveNextConversationSession({
        conversationId: id,
        predecessorSessionId: id,
        proposedSessionId: child,
        createdAt: AT,
      });
      session(child, owner);
      return child;
    }
    const visible = [
      'lead',
      'reviewer',
      'writer-a',
      'writer-b',
      'writer-c',
      'writer-d',
    ];
    for (const id of visible) session(id);
    session('private', 'another-person');
    session('mixed-access');
    continueChat('mixed-access', 'another-person');
    const leadContinuation = continueChat('lead', LOCAL_OPERATOR_PRINCIPAL_ID);
    expect(
      await e.store.bindProjectTaskRoomExecution({
        projectId: PROJECT,
        taskId: e.task.id,
        sessionId: 'lead',
      }),
    ).toMatchObject({ kind: 'bound' });
    vi.spyOn(e.orchestration, 'findActiveWorkspaceWriters').mockReturnValue([
      'private',
      'mixed-access',
      'lead',
      leadContinuation,
      ...visible.slice(1),
    ]);
    const read = async () => {
      const result = await e.asOperator(
        'GET',
        `${e.reviewPath}/code?taskCreatedAt=${encodeURIComponent(e.task.createdAt)}`,
      );
      expect(result.status, JSON.stringify(result.json)).toBe(200);
      expect(result.json.data.workspace.state).toBe('available');
      return result.json.data.workspace.writers as Array<{
        conversationId: string;
        title: string;
      }>;
    };
    const before = await read();
    expect(before.map((writer) => writer.conversationId)).toEqual(
      visible.slice(0, 5),
    );
    expect(before[0].title).toBe(e.task.title);

    const readSession = e.orchestration.readSession.bind(e.orchestration);
    vi.spyOn(e.orchestration, 'readSession').mockImplementation(
      async (...args) => {
        const result = await readSession(...args);
        if (args[0] === 'reviewer') continueChat('reviewer', 'another-person');
        return result;
      },
    );
    expect((await read()).map((writer) => writer.conversationId)).toEqual([
      'lead',
      'writer-a',
      'writer-b',
      'writer-c',
    ]);
  });

  test('Task write-back reads use the real Task room authority and do not cross Tasks', async () => {
    const e = await setup();
    const other = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Another Task',
    });
    const target = {
      kind: 'chat' as const,
      system: 'discord',
      destination: 'channel',
      action: 'message',
    };
    const add = (task: typeof e.task) =>
      e.store.taskWriteBackStore().start({
        projectId: PROJECT,
        taskId: task.id,
        taskCreatedAt: task.createdAt,
        initiatedBy: { kind: 'person', id: 'owner' },
        beforeCommit: () => true,
        target,
      });
    expect(add(e.task).ok).toBe(true);
    expect(add(other).ok).toBe(true);
    const path = `/api/tasks/${e.task.id}/write-back`;
    const result = await e.asOperator('GET', path);
    expect(result.status).toBe(200);
    expect(result.json.data.entries).toHaveLength(1);
    expect(result.json.data.entries[0]).toMatchObject({
      taskId: e.task.id,
      state: 'pending',
      target,
    });
    expect(
      (await e.asOperator('GET', path, undefined, REVOKED_CREDENTIAL)).status,
    ).not.toBe(200);
    expect(
      (await e.asOperator('GET', '/api/tasks/no-such-task/write-back')).status,
    ).toBe(404);
  });

  test('author labels preserve profile names and use Teammate for unknown people', async () => {
    const identity = vi
      .spyOn(auth, 'getCachedUser')
      .mockReturnValue({ alias: 'brian' });
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const unknown = { kind: 'person' as const, principalId: 'unknown-person' };
    expect(
      e.store.taskReviewStore().appendReviewEvent({
        projectId: PROJECT,
        taskId: e.task.id,
        taskCreatedAt: e.task.createdAt,
        author: unknown,
        beforeCommit: () => true,
        threadId: thread.threadId,
        event: {
          kind: 'reply',
          body: 'From a former teammate',
          operationId: 'unknown-person',
        },
      }).success,
    ).toBe(true);
    const labels = async () =>
      (await e.asOperator('GET', e.reviewPath)).json.data.authors;
    // The directory's Test owner display wins over an alias when no profile name exists.
    expect(await labels()).toContainEqual({
      author: thread.author,
      name: 'Test owner',
    });
    identity.mockReturnValue({ alias: 'Test owner' });
    expect(await labels()).toEqual(
      expect.arrayContaining([
        { author: thread.author, name: 'Test owner' },
        { author: unknown, name: 'Teammate' },
      ]),
    );
    identity.mockReturnValue({ alias: 'brian', name: 'brian mcDonald' });
    expect(await labels()).toContainEqual({
      author: thread.author,
      name: 'brian mcDonald',
    });
  });

  test('author labels capitalize the local alias when the directory only supplies that alias', async () => {
    vi.spyOn(auth, 'getCachedUser').mockReturnValue({ alias: 'test owner' });
    const e = await setup({ operatorDisplay: 'test owner' });
    await e.edit('First plan');
    const thread = await e.createThread();
    expect(
      (await e.asOperator('GET', e.reviewPath)).json.data.authors,
    ).toContainEqual({
      author: thread.author,
      name: 'Test owner',
    });
  });

  test('author labels hide engine and starter from a viewer without Session read access', async () => {
    const e = await setup();
    await e.edit('First plan');
    const opening = await e.createThread();
    const author = {
      kind: 'session' as const,
      sessionId: 'private-review-session',
    };
    e.store.appendEvent({
      eventId: randomUUID(),
      threadId: author.sessionId,
      sessionId: author.sessionId,
      provider: 'claude',
      method: 'session.started',
      createdAt: AT,
      metadata: { userId: 'private-owner' },
    });
    const reviewStore = e.store.taskReviewStore();
    const write = {
      projectId: PROJECT,
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
      author: {
        kind: 'person' as const,
        principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
      },
      beforeCommit: () => true,
    };
    expect(
      reviewStore.recordSend({
        ...write,
        threadIds: [opening.threadId],
        deliveryKey: 'identity-delivery',
        operationId: 'identity-send',
      }).success,
    ).toBe(true);
    expect(
      reviewStore.appendReviewEvent({
        ...write,
        author,
        threadId: opening.threadId,
        event: {
          kind: 'agent-reply',
          body: 'Private reply',
          deliveryKey: 'identity-delivery',
          operationId: 'identity-reply',
        },
      }).success,
    ).toBe(true);
    const labels = async () =>
      (await e.asOperator('GET', e.reviewPath)).json.data.authors;
    expect(await labels()).toContainEqual({ author, name: 'Agent' });
    // The allowed control proves the engine/starter facts exist behind the read gate.
    const admission = vi
      .spyOn(e.orchestration, 'canUserReadSession')
      .mockReturnValue(true);
    expect(await labels()).toContainEqual({
      author,
      name: 'Claude Code',
      startedBy: { name: 'Private starter' },
    });
    admission.mockReturnValue(false);
    expect(await labels()).toContainEqual({ author, name: 'Agent' });
    const missing = {
      kind: 'session' as const,
      sessionId: 'unknown-engine-session',
    };
    expect(
      reviewStore.appendReviewEvent({
        ...write,
        author: missing,
        threadId: opening.threadId,
        event: {
          kind: 'agent-reply',
          body: 'Unknown engine',
          deliveryKey: 'identity-delivery',
          operationId: 'unknown-engine',
        },
      }).success,
    ).toBe(true);
    admission.mockReturnValue(true);
    expect(await labels()).toContainEqual({ author: missing, name: 'Agent' });
  });

  test('review ordinal work is sparse, cached across polls and selected reads, and refreshed after saves', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    await e.edit('First plan plus second save');
    await e.edit('First plan plus third save');
    const ordinalOwner = vi.spyOn(e.runtime, 'readPlanOrdinalsForReview');
    const entries = vi.spyOn(e.store.taskReviewStore(), 'listThreadEntries');
    const readPlan = async (path = e.reviewPath) => {
      const response = await e.asOperator('GET', path);
      expect(response.status).toBe(200);
      return path === e.reviewPath
        ? response.json.data.items.find((item: any) => item.kind === 'plan')
        : response.json.data;
    };
    entries.mockClear();
    const first = await readPlan();
    expect(entries).toHaveBeenCalledTimes(1);
    const latest = first.artifact.revision;
    expect(first.revisionOrdinals).toEqual({
      [thread.artifact.revision]: 1,
      [latest]: 3,
    });
    expect(
      Buffer.byteLength(JSON.stringify(first.revisionOrdinals), 'utf8'),
    ).toBeLessThan(300);
    expect(ordinalOwner).toHaveBeenCalledTimes(1);
    expect(ordinalOwner.mock.calls[0]![3]).toEqual([
      latest,
      thread.artifact.revision,
    ]);
    for (let poll = 0; poll < 3; poll++)
      expect((await readPlan()).revisionOrdinals).toEqual(
        first.revisionOrdinals,
      );
    const selected = await readPlan(
      `${e.reviewPath}/items/plan/${encodeURIComponent(first.id)}`,
    );
    expect(selected.revisionOrdinals).toEqual(first.revisionOrdinals);
    expect(ordinalOwner).toHaveBeenCalledTimes(1);
    await e.edit('First plan plus fourth save');
    const fourth = await readPlan();
    expect(fourth.revisionOrdinals).toEqual({
      [thread.artifact.revision]: 1,
      [fourth.artifact.revision]: 4,
    });
    expect(ordinalOwner).toHaveBeenCalledTimes(2);
    expect(ordinalOwner.mock.calls[1]![3]).toEqual([
      fourth.artifact.revision,
      thread.artifact.revision,
    ]);
    await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/resolve`,
      { reason: 'Done', operationId: 'sparse-resolve' },
    );
    const filtered = await e.asOperator('GET', `${e.reviewPath}?state=open`);
    expect(filtered.status).toBe(200);
    expect(filtered.json.data.threads).toEqual([]);
    expect(
      filtered.json.data.items.find((item: any) => item.kind === 'plan')
        .revisionOrdinals,
    ).toEqual({ [fourth.artifact.revision]: 4 });
    expect(ordinalOwner).toHaveBeenCalledTimes(2);
  });

  test('plan edits relocate quotes before marking Outdated, retain the original quote, and resolve/reopen without changing room state or Task status', async () => {
    const e = await setup();
    await e.edit('First plan\nDetails.');
    const documentBefore = await e.asOperator(
      'GET',
      `/api/tasks/${e.task.id}/room/document`,
    );
    expect(documentBefore.status).toBe(200);
    expect(e.evidence()).toHaveLength(0);
    const thread = await e.createThread();
    const evidenceBefore = e.evidence();
    expect(evidenceBefore).toHaveLength(1);
    expect(JSON.parse(String(evidenceBefore[0]!.record_json))).toMatchObject({
      sharedRevision: thread.artifact.revision,
      text: 'First plan\nDetails.',
    });
    const historyBefore = await e.asOperator(
      'GET',
      `/api/tasks/${e.task.id}/room/history`,
    );
    expect(historyBefore.status).toBe(200);
    const reply = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'More detail?', operationId: 'reply' },
    );
    expect(reply.json.data.thread).toMatchObject({
      baseState: 'open',
      outdated: false,
      events: [{ kind: 'comment' }, { kind: 'reply' }],
    });
    expect(
      (await e.asOperator('GET', `/api/tasks/${e.task.id}/room/document`)).json,
    ).toEqual(documentBefore.json);
    expect(
      (await e.asOperator('GET', `/api/tasks/${e.task.id}/room/history`)).json,
    ).toEqual(historyBefore.json);
    expect(e.evidence()).toEqual(evidenceBefore);
    await e.edit('Intro.\nFirst plan\nDetails.');
    let read = await e.asOperator('GET', e.reviewPath);
    const planItem = read.json.data.items.find(
      (item: { kind: string }) => item.kind === 'plan',
    );
    expect(planItem.revisionOrdinals[thread.artifact.revision]).toBe(1);
    expect(planItem.revisionOrdinals[planItem.artifact.revision]).toBe(2);

    expect(read.json.data.threads[0]).toMatchObject({
      state: 'open',
      outdated: false,
    });
    expect(read.json.data.threads[0].currentRevision).not.toBe(
      thread.artifact.revision,
    );
    await e.edit('Replacement plan\nDetails.');
    read = await e.asOperator('GET', `${e.reviewPath}?state=outdated`);
    expect(read.json.data).toMatchObject({
      counts: { open: 0, outdated: 1, resolved: 0 },
      threads: [
        { threadId: thread.threadId, state: 'outdated', quote: 'First plan' },
      ],
    });
    const documentAfterEdit = await e.asOperator(
      'GET',
      `/api/tasks/${e.task.id}/room/document`,
    );
    const historyAfterEdit = await e.asOperator(
      'GET',
      `/api/tasks/${e.task.id}/room/history`,
    );
    const evidenceAfterEdit = e.evidence();
    const resolved = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/resolve`,
      { operationId: 'resolve' },
    );
    expect(resolved.json.data.thread).toMatchObject({
      state: 'resolved',
      outdated: false,
    });
    const reopened = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/reopen`,
      { operationId: 'reopen' },
    );
    expect(reopened.json.data.thread).toMatchObject({
      state: 'outdated',
      baseState: 'open',
      outdated: true,
    });
    expect(
      (await e.asOperator('GET', `/api/tasks/${e.task.id}/room/document`)).json,
    ).toEqual(documentAfterEdit.json);
    expect(
      (await e.asOperator('GET', `/api/tasks/${e.task.id}/room/history`)).json,
    ).toEqual(historyAfterEdit.json);
    expect(e.evidence()).toEqual(evidenceAfterEdit);
    expect(e.taskGraph.readTaskView(e.task.id)?.status).toBe(e.task.status);
  });

  test('cross-Task 404 includes another Task id and a previous incarnation of the current Task', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const other = await e.taskGraph.createTask({
      projectId: PROJECT,
      title: 'Other Task',
    });
    const refused = await e.asOperator(
      'POST',
      `/api/tasks/${other.id}/review/threads/${thread.threadId}/replies`,
      { body: 'Wrong Task', operationId: 'cross-task' },
    );
    expect(refused.status).toBe(404);
    // Durable historical rows remain after a Task id is reused; this fixture
    // leaves the real current TaskGraph untouched and writes its predecessor.
    const old = e.store.taskReviewStore().createThread({
      projectId: PROJECT,
      taskId: e.task.id,
      taskCreatedAt: '2026-01-01T00:00:00.000Z',
      author: { kind: 'person', principalId: 'past-owner' },
      beforeCommit: () => true,
      artifact: thread.artifact,
      anchor: thread.anchor,
      body: 'Historical',
      operationId: 'historical',
    });
    if (!old.success) throw new Error(old.error);
    for (const action of ['replies', 'resolve', 'reopen']) {
      const response = await e.asOperator(
        'POST',
        `${e.reviewPath}/threads/${old.data.threadId}/${action}`,
        action === 'replies'
          ? { body: 'Wrong incarnation', operationId: `old-${action}` }
          : { operationId: `old-${action}` },
      );
      expect(response.status).toBe(404);
    }
    expect(
      (await e.asOperator('GET', e.reviewPath)).json.data.threads.map(
        (t: any) => t.threadId,
      ),
    ).toEqual([thread.threadId]);
  });

  test('a real unavailable document worker returns unknown freshness and still allows review replies', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    await e.working.close();
    const read = await e.asOperator('GET', e.reviewPath);
    expect(read.status, JSON.stringify(read.json)).toBe(200);
    expect(read.json.data.threads[0]).toMatchObject({
      threadId: thread.threadId,
      outdated: 'unknown',
      state: 'open',
    });
    const replied = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'Still retained', operationId: 'after-unavailable' },
    );
    expect(replied.status).toBe(200);
    expect(replied.json.data.thread.events).toHaveLength(2);
  });

  test('new anchors require the current revision and matching quote; strict route validation refuses extra keys', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    for (const change of [
      { artifact: { ...thread.artifact, revision: 'stale' } },
      { anchor: { ...thread.anchor, exact: 'Wrong text' } },
      { anchor: { ...thread.anchor, extra: true } },
    ]) {
      const response = await e.asOperator('POST', `${e.reviewPath}/threads`, {
        artifact: thread.artifact,
        anchor: thread.anchor,
        body: 'No',
        operationId: crypto.randomUUID(),
        ...change,
      });
      expect([400, 409]).toContain(response.status);
    }
    const repeated = await e.asOperator('POST', `${e.reviewPath}/threads`, {
      artifact: thread.artifact,
      anchor: thread.anchor,
      body: 'Please explain this.',
      operationId: 'thread-create',
    });
    expect(repeated.status).toBe(200);
    expect(repeated.json.data.thread.threadId).toBe(thread.threadId);
    expect(
      (await e.asOperator('GET', e.reviewPath)).json.data.threads,
    ).toHaveLength(1);
  });
  test('invalid reopen and double resolve return 409 invalid-transition without consuming an event slot', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const path = `${e.reviewPath}/threads/${thread.threadId}`;
    const reopened = await e.asOperator('POST', `${path}/reopen`, {
      operationId: 'invalid-reopen',
    });
    expect(reopened).toMatchObject({
      status: 409,
      json: { code: 'invalid-transition' },
    });
    const resolved = await e.asOperator('POST', `${path}/resolve`, {
      operationId: 'resolve',
    });
    expect(resolved.status).toBe(200);
    expect(
      (
        await e.asOperator('POST', `${path}/resolve`, {
          operationId: 'resolve',
        })
      ).status,
    ).toBe(200);
    const duplicate = await e.asOperator('POST', `${path}/resolve`, {
      operationId: 'double-resolve',
    });
    expect(duplicate).toMatchObject({
      status: 409,
      json: { code: 'invalid-transition' },
    });
    expect(
      e.store
        .taskReviewStore()
        .readThread({
          taskId: e.task.id,
          taskCreatedAt: e.task.createdAt,
          threadId: thread.threadId,
        })
        ?.events.map((event) => event.kind),
    ).toEqual(['comment', 'resolved']);
  });

  test('an invalid stored transition returns invalid-event as HTTP 400 without appending', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const db = new DatabaseSync(join(e.homeDir, 'orchestration.sqlite'));
    try {
      db.prepare(`INSERT INTO task_review_events(thread_id, ordinal, kind, author_kind, author_id, operation_id, created_at)
        VALUES (?, 2, 'reopened', 'person', ?, 'invalid-history', ?)`).run(
        thread.threadId,
        LOCAL_OPERATOR_PRINCIPAL_ID,
        AT,
      );
    } finally {
      db.close();
    }
    const result = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'Cannot append', operationId: 'after-invalid' },
    );
    expect(result).toMatchObject({
      status: 400,
      json: { code: 'invalid-event' },
    });
    expect(
      e.store.taskReviewStore().readThread({
        taskId: e.task.id,
        taskCreatedAt: e.task.createdAt,
        threadId: thread.threadId,
      })?.events,
    ).toHaveLength(2);
  });

  test('a credential whose person grant is revoked gets 404 and no write; another Project cannot reply to this thread', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const before = e.store.taskReviewStore().listThreadEntries({
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
    });
    const revoked = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'Forbidden', operationId: 'revoked' },
      REVOKED_CREDENTIAL,
    );
    expect(revoked).toMatchObject({ status: 404, json: { code: 'not-found' } });
    expect(
      (await e.asOperator('GET', e.reviewPath, undefined, REVOKED_CREDENTIAL))
        .status,
    ).toBe(404);
    const other = await e.taskGraph.createTask({
      projectId: OTHER_PROJECT,
      title: 'Other Project',
    });
    const cross = await e.asOperator(
      'POST',
      `/api/tasks/${other.id}/review/threads/${thread.threadId}/replies`,
      { body: 'Cross Project', operationId: 'cross-project' },
    );
    expect(cross).toMatchObject({ status: 404, json: { code: 'not-found' } });
    expect(
      e.store.taskReviewStore().listThreadEntries({
        taskId: e.task.id,
        taskCreatedAt: e.task.createdAt,
      }),
    ).toEqual(before);
    expect(
      e.store.taskReviewStore().listThreadEntries({
        taskId: other.id,
        taskCreatedAt: other.createdAt,
      }),
    ).toEqual([]);
    const allowed = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'Allowed', operationId: 'owner' },
    );
    expect(allowed.status).toBe(200);
    expect(allowed.json.data.thread.events).toHaveLength(2);
  });

  test('lists contain metadata only, item text is capped, and mutations read only their artifact', async () => {
    const e = await setup();
    await e.edit('First plan');
    expect(TASK_REVIEW_ITEM_MAX_BYTES).toBe(1048576);
    for (const [name, size] of [
      ['small', 1048576],
      ['large', 1048577],
    ] as const) {
      writeFileSync(join(e.homeDir, `${name}.txt`), 'x'.repeat(size));
      const saved = await e.asOperator(
        'POST',
        `/api/tasks/${e.task.id}/outputs`,
        { relativePath: `${name}.txt`, title: name, operationId: name },
      );
      expect(saved.status, JSON.stringify(saved.json)).toBe(201);
    }
    const listOutputs = vi.spyOn(TaskOutputModule.prototype, 'list');
    const content = vi.spyOn(TaskOutputModule.prototype, 'readContent');
    const read = await e.asOperator('GET', e.reviewPath);
    expect(read.status).toBe(200);
    expect(read.json.data.items.every((item: any) => !('text' in item))).toBe(
      true,
    );
    expect(listOutputs).toHaveBeenCalledTimes(1);
    expect(content).not.toHaveBeenCalled();
    const small = read.json.data.items.find(
      (item: any) => item.kind === 'output' && item.label === 'small',
    );
    const large = read.json.data.items.find(
      (item: any) => item.kind === 'output' && item.label === 'large',
    );
    const selected = await e.asOperator(
      'GET',
      `${e.reviewPath}/items/output/${small.id}`,
    );
    expect(selected.status).toBe(200);
    expect(selected.json.data.text).toHaveLength(TASK_REVIEW_ITEM_MAX_BYTES);
    expect(content).toHaveBeenCalledTimes(1);
    const refused = await e.asOperator(
      'GET',
      `${e.reviewPath}/items/output/${large.id}`,
    );
    expect(refused).toMatchObject({
      status: 503,
      json: { code: 'artifact-unavailable' },
    });
    expect(refused.json.error).toContain(String(TASK_REVIEW_ITEM_MAX_BYTES));
    expect(content).toHaveBeenCalledTimes(1);
    listOutputs.mockClear();
    content.mockClear();
    const thread = await e.createThread();
    expect(listOutputs).toHaveBeenCalledTimes(1);
    expect(content).not.toHaveBeenCalled();
    listOutputs.mockClear();
    const reply = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'Next', operationId: 'only-plan' },
    );
    expect(reply.status).toBe(200);
    expect(listOutputs).not.toHaveBeenCalled();
    expect(content).not.toHaveBeenCalled();
    await e.edit('First plan changed');
    const plan = (await e.asOperator('GET', e.reviewPath)).json.data.items.find(
      (item: any) => item.kind === 'plan',
    );
    const updated = await e.asOperator(
      'GET',
      `${e.reviewPath}/items/plan/${encodeURIComponent(plan.id)}`,
    );
    expect(updated.json.data.text).toBe('First plan changed');
    expect(
      (await e.asOperator('GET', `${e.reviewPath}/items/output/missing`))
        .status,
    ).toBe(404);
  });

  test('whitespace block anchors retain their exact lines and whole anchors do not store full-body quotes', async () => {
    const e = await setup();
    await e.edit('First plan\n   \nEnd');
    const plan = (await e.asOperator('GET', e.reviewPath)).json.data.items.find(
      (item: any) => item.kind === 'plan',
    );
    for (const [operationId, anchor] of [
      ['blank-block', { kind: 'block', startLine: 2, endLine: 2 }],
      ['whole', { kind: 'whole' }],
    ] as const) {
      const saved = await e.asOperator('POST', `${e.reviewPath}/threads`, {
        artifact: plan.artifact,
        anchor,
        ...(anchor.kind === 'block'
          ? { quote: '   ' }
          : { quote: 'First plan\n   \nEnd' }),
        body: 'Comment',
        operationId,
      });
      expect(saved.status, JSON.stringify(saved.json)).toBe(200);
      expect(saved.json.data.thread.quote).toBe(
        operationId === 'whole' ? undefined : '   ',
      );
    }
  });
  test('person follow-ups preserve Sent delivery; keyed repeated agent replies and late send failures round-trip without reopening Resolved', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const store = e.store.taskReviewStore();
    const write = {
      projectId: PROJECT,
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
      author: {
        kind: 'person',
        principalId: LOCAL_OPERATOR_PRINCIPAL_ID,
      } as const,
      beforeCommit: () => true,
    };
    expect(
      store.recordSend({
        ...write,
        threadIds: [thread.threadId],
        deliveryKey: 'delivery-one',
        operationId: 'send',
      }).success,
    ).toBe(true);
    const replied = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'And this', operationId: 'follow-up' },
    );
    expect(replied.json.data.thread).toMatchObject({
      baseState: 'sent',
      deliveryKey: 'delivery-one',
      pendingFollowUp: true,
    });
    const session = {
      ...write,
      author: { kind: 'session', sessionId: 'lead' } as const,
    };
    expect(
      store.appendReviewEvent({
        ...session,
        threadId: thread.threadId,
        event: {
          kind: 'agent-reply',
          deliveryKey: 'wrong-delivery',
          body: 'Wrong',
          operationId: 'wrong',
        },
      }),
    ).toMatchObject({ success: false, code: 'invalid-transition' });
    for (const operationId of ['agent-one', 'agent-two'])
      expect(
        store.appendReviewEvent({
          ...session,
          threadId: thread.threadId,
          event: {
            kind: 'agent-reply',
            deliveryKey: 'delivery-one',
            body: 'Done',
            operationId,
          },
        }).success,
      ).toBe(true);
    expect(
      (
        await e.asOperator(
          'POST',
          `${e.reviewPath}/threads/${thread.threadId}/resolve`,
          { operationId: 'resolve' },
        )
      ).status,
    ).toBe(200);
    expect(
      store.recordSendFailed({
        ...session,
        threadIds: [thread.threadId],
        deliveryKey: 'delivery-one',
        reason: 'Late failure',
        operationId: 'late-failure',
      }),
    ).toMatchObject({ success: false, code: 'invalid-request' });
    expect(
      store.recordSendFailed({
        ...write,
        threadIds: [thread.threadId],
        deliveryKey: 'delivery-one',
        reason: 'Late failure',
        operationId: 'late-failure',
      }).success,
    ).toBe(true);
    const read = await e.asOperator('GET', e.reviewPath);
    expect(read.json.data.threads[0]).toMatchObject({
      baseState: 'resolved',
      deliveryKey: 'delivery-one',
      pendingFollowUp: true,
    });
    expect(
      (
        await e.asOperator('GET', `${e.reviewPath}/threads/${thread.threadId}`)
      ).json.data.thread.events.map((event: any) => event.kind),
    ).toEqual([
      'comment',
      'sent',
      'reply',
      'agent-reply',
      'agent-reply',
      'resolved',
      'send-failed',
    ]);
    expect(read.json.data.counts).toEqual({
      open: 0,
      outdated: 0,
      resolved: 1,
    });
  });
  test('a grant revoked after access resolution is rechecked inside the write transaction', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const original = e.runtime.personTaskReviewAccess.bind(e.runtime);
    vi.spyOn(e.runtime, 'personTaskReviewAccess').mockImplementation(
      async (input) => {
        const access = await original(input);
        expect(access.kind).toBe('granted');
        e.revokePerson();
        return access;
      },
    );
    const result = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${thread.threadId}/replies`,
      { body: 'Forbidden', operationId: 'mid-request-revoked' },
    );
    expect(result).toMatchObject({ status: 404, json: { code: 'not-found' } });
    expect(
      e.store.taskReviewStore().readThread({
        taskId: e.task.id,
        taskCreatedAt: e.task.createdAt,
        threadId: thread.threadId,
      })?.events,
    ).toEqual(thread.events);
  });

  test('a corrupt stored event is unavailable while healthy summaries and detail still list', async () => {
    const e = await setup();
    await e.edit('First plan');
    const thread = await e.createThread();
    const healthy = e.store.taskReviewStore().createThread({
      projectId: PROJECT,
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
      author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
      beforeCommit: () => true,
      artifact: thread.artifact,
      anchor: thread.anchor,
      body: 'Healthy',
      operationId: 'healthy',
    });
    expect(healthy.success).toBe(true);
    if (!healthy.success) throw new Error(healthy.error);
    expect((await e.asOperator('GET', e.reviewPath)).status).toBe(200);
    const db = new DatabaseSync(join(e.homeDir, 'orchestration.sqlite'));
    try {
      // Simulate historical corruption despite the current CHECK backstop.
      db.exec('PRAGMA ignore_check_constraints=ON');
      db.prepare(`INSERT INTO task_review_events(thread_id, ordinal, kind, author_kind, author_id, body, evidence_json, operation_id, created_at)
        VALUES (?, 2, 'reply', 'person', ?, 'Invalid reply evidence', '{}', 'corrupt', ?)`).run(
        thread.threadId,
        LOCAL_OPERATOR_PRINCIPAL_ID,
        AT,
      );
    } finally {
      db.close();
    }
    const list = await e.asOperator('GET', e.reviewPath);
    expect(list.status, JSON.stringify(list.json)).toBe(200);
    expect(list.json.data.threads).toEqual([
      {
        threadId: thread.threadId,
        ordinal: 1,
        eventCount: 2,
        status: 'unavailable',
        state: 'unavailable',
        artifact: thread.artifact,
      },
      expect.objectContaining({
        threadId: healthy.data.threadId,
        status: 'available',
        eventCount: 1,
        lastEvent: expect.objectContaining({ body: 'Healthy' }),
      }),
    ]);
    expect(list.json.data.counts).toEqual({
      open: 1,
      outdated: 0,
      resolved: 0,
    });
    expect(e.runtimeLogger.warn).toHaveBeenCalledWith(
      'task review thread unavailable',
      expect.objectContaining({ threadId: thread.threadId }),
    );
    const filteredLists = await Promise.all(
      ['outdated', 'resolved', 'open'].map(async (state) => ({
        state,
        result: await e.asOperator('GET', `${e.reviewPath}?state=${state}`),
      })),
    );
    for (const { state, result } of filteredLists) {
      expect(result.status).toBe(200);
      expect
        .soft(
          result.json.data.threads,
          `unavailable entry through state=${state}`,
        )
        .toContainEqual(list.json.data.threads[0]);
    }
    expect(
      e.runtimeLogger.warn.mock.calls.filter(
        ([message]) => message === 'task review thread unavailable',
      ),
    ).toHaveLength(1);
    expect(list.json.data.threads.every((t: any) => !('events' in t))).toBe(
      true,
    );
    expect(
      (await e.asOperator('GET', `${e.reviewPath}/threads/${thread.threadId}`))
        .status,
    ).toBe(503);
    expect(
      (
        await e.asOperator(
          'GET',
          `${e.reviewPath}/threads/${healthy.data.threadId}`,
        )
      ).json.data.thread.events,
    ).toHaveLength(1);
    const growing = new DatabaseSync(join(e.homeDir, 'orchestration.sqlite'));
    try {
      growing.exec('PRAGMA ignore_check_constraints=ON');
      growing
        .prepare(`INSERT INTO task_review_events(thread_id, ordinal, kind, author_kind, author_id, body, evidence_json, operation_id, created_at)
        VALUES (?, 3, 'reply', 'person', ?, 'Still invalid', '{}', 'corrupt-again', ?)`)
        .run(thread.threadId, LOCAL_OPERATOR_PRINCIPAL_ID, AT);
    } finally {
      growing.close();
    }
    for (let poll = 0; poll < 2; poll++) {
      const result = await e.asOperator('GET', e.reviewPath);
      expect(result.json.data.threads[0]).toMatchObject({
        status: 'unavailable',
        eventCount: 3,
      });
    }
    expect(
      e.runtimeLogger.warn.mock.calls.filter(
        ([message]) => message === 'task review thread unavailable',
      ),
    ).toHaveLength(2);
  });

  test('500 relocating threads do zero freshness derivations or text preparations on an unchanged poll', async () => {
    const e = await setup();
    await e.edit('First plan');
    const first = await e.createThread();
    const db = new DatabaseSync(join(e.homeDir, 'orchestration.sqlite'));
    try {
      const threadRow = db.prepare('SELECT * FROM task_review_threads').get()!;
      const eventRow = db.prepare('SELECT * FROM task_review_events').get()!;
      const insert = (table: string, row: Record<string, any>) =>
        db
          .prepare(
            `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(
              row,
            )
              .map(() => '?')
              .join(',')})`,
          )
          .run(...Object.values(row));
      db.exec('BEGIN');
      for (let n = 2; n <= 500; n++) {
        insert('task_review_threads', {
          ...threadRow,
          thread_id: `benchmark-${n}`,
          ordinal: n,
          operation_id: `open-${n}`,
        });
        insert('task_review_events', {
          ...eventRow,
          thread_id: `benchmark-${n}`,
          operation_id: `open-${n}`,
        });
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    // Fixture only the artifact-owner boundary; HTTP, access, module and SQLite are real.
    // The room edit command has smaller write bounds than this reader workload.
    const planOwner = vi.spyOn(e.runtime, 'readPlanForReview');
    planOwner.mockResolvedValue({
      kind: 'available',
      documentId: first.artifact.id,
      revision: 'benchmark-v2',
      text: `${'x'.repeat(200_000)}\nFirst plan`,
    });
    const derive = vi.spyOn(reviewContracts, 'deriveThreadView');
    const prepare = vi.spyOn(reviewContracts, 'prepareTaskReviewDocument');
    let list = await e.asOperator('GET', e.reviewPath);
    expect(list.status).toBe(200);
    expect(list.json.data.threads).toHaveLength(500);
    expect(list.json.data.counts).toEqual({
      open: 500,
      outdated: 0,
      resolved: 0,
    });
    expect(derive).toHaveBeenCalledTimes(500);
    expect(prepare).toHaveBeenCalledTimes(1);
    derive.mockClear();
    prepare.mockClear();
    for (let poll = 0; poll < 2; poll++) {
      list = await e.asOperator('GET', e.reviewPath);
      expect(list.status).toBe(200);
      expect(
        list.json.data.threads.every(
          (t: any) => t.outdated === false && !('events' in t),
        ),
      ).toBe(true);
    }
    expect(derive).toHaveBeenCalledTimes(0);
    expect(prepare).toHaveBeenCalledTimes(0);
    const reply = await e.asOperator(
      'POST',
      `${e.reviewPath}/threads/${first.threadId}/replies`,
      { body: 'One changed history', operationId: 'benchmark-reply' },
    );
    expect(reply.status).toBe(200);
    expect(derive).toHaveBeenCalledTimes(1);
    derive.mockClear();
    await e.asOperator('GET', e.reviewPath);
    expect(derive).toHaveBeenCalledTimes(0);
    planOwner.mockResolvedValue({
      kind: 'available',
      documentId: first.artifact.id,
      revision: 'benchmark-v3',
      text: 'Replacement without the quote',
    });
    list = await e.asOperator('GET', e.reviewPath);
    expect(list.json.data.counts).toEqual({
      open: 0,
      outdated: 500,
      resolved: 0,
    });
    expect(derive).toHaveBeenCalledTimes(500);
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  test('linked answers require an explicit matching Project, including on selected-item reads', async () => {
    const e = await setup();
    const ref = {
      kind: 'turn' as const,
      sessionId: 'answer-session',
      turnId: 'answer-turn',
    };
    await e.taskGraph.createTaskReference(e.task.id, ref);
    const answer = {
      status: 'found' as const,
      sessionId: ref.sessionId,
      turnId: ref.turnId,
      message: {
        id: 'message',
        role: 'assistant' as const,
        parts: [{ type: 'text' as const, text: 'An answer' }],
        timestamp: Date.now(),
      },
    };
    const reader = vi.spyOn(
      e.orchestration.sessionQueries,
      'readAssistantTurn',
    );
    // This boundary fixture varies only the canonical reader's Project provenance.
    reader.mockResolvedValue({ ...answer, projectSlug: PROJECT });
    const accepted = await e.asOperator('GET', e.reviewPath);
    const item = accepted.json.data.items.find(
      (item: any) => item.kind === 'answer',
    );
    expect(item).toBeDefined();
    for (const projectSlug of [undefined, OTHER_PROJECT]) {
      reader.mockResolvedValue({ ...answer, projectSlug });
      expect(
        (await e.asOperator('GET', e.reviewPath)).json.data.items.some(
          (item: any) => item.kind === 'answer',
        ),
      ).toBe(false);
      expect(
        (
          await e.asOperator(
            'GET',
            `${e.reviewPath}/items/answer/${encodeURIComponent(item.id)}`,
          )
        ).status,
      ).toBe(404);
    }
  });

  test('composed capture resolves a Task slug to the browser Project UUID and publishes readable bytes', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=',
      'base64',
    );
    // Only Chromium is doubled: composition, registry, routes, Git and storage are real.
    const cdp: CdpTransport = {
      send: async <T>(method: string) =>
        (method === 'Page.captureScreenshot'
          ? { data: png.toString('base64') }
          : {}) as T,
      on: () => () => {},
      close: async () => {},
      closed: new Promise(() => {}),
    };
    vi.spyOn(ChromiumAcquisition.prototype, 'status').mockReturnValue({
      state: 'found-system',
      browser: 'chromium',
      executablePath: '/fixture/chromium',
    });
    vi.spyOn(
      ChromiumAcquisition.prototype,
      'resolveExecutable',
    ).mockReturnValue('/fixture/chromium');
    vi.spyOn(ChromiumServerHost.prototype, 'openTarget').mockResolvedValue({
      targetId: 'T1',
      cdpSessionId: 'S1',
    });
    vi.spyOn(ChromiumServerHost.prototype, 'cdp').mockReturnValue(cdp);
    vi.spyOn(ChromiumServerHost.prototype, 'onExit').mockReturnValue(() => {});
    vi.spyOn(ChromiumServerHost.prototype, 'shutdown').mockResolvedValue();
    const e = await setup({ captureWorkspace: true });
    expect(e.task.projectId).toBe(PROJECT);
    const opened = await e.asOperator('POST', '/api/browser/sessions', {
      projectSlug: PROJECT,
      url: 'https://example.test/capture',
    });
    expect(opened.status, JSON.stringify(opened.json)).toBe(201);
    const session = opened.json.data;
    expect(session.projectId).toBe(PROJECT_ID);
    // It may be given to a chat of one's own, and to nobody else's.
    for (const [chat, owner] of [
      ['my-chat', LOCAL_OPERATOR_PRINCIPAL_ID],
      ['their-chat', 'another-person'],
    ] as const) {
      e.store.upsertSession({
        provider: 'claude',
        threadId: chat,
        status: 'closed',
        createdAt: AT,
        updatedAt: AT,
      });
      e.store.appendEvent({
        eventId: randomUUID(),
        threadId: chat,
        sessionId: chat,
        provider: 'claude',
        method: 'session.started',
        createdAt: AT,
        metadata: { userId: owner },
      });
    }
    const giveTo = async (conversationId: string | null) => {
      const answer = await e.asOperator(
        'PUT',
        `/api/browser/sessions/${session.browserSessionId}/chat`,
        { conversationId },
      );
      return [answer.status, answer.json.code ?? answer.json.data.threadId];
    };
    expect(await giveTo('their-chat')).toEqual([404, 'chat-not-found']);
    expect(await giveTo('my-chat')).toEqual([200, 'my-chat']);
    expect(await giveTo(null)).toEqual([200, undefined]);
    const picker = await e.asOperator(
      'GET',
      `${e.reviewPath}/capture-sessions`,
    );
    expect(picker.json.data.sessions).toEqual([
      expect.objectContaining({ browserSessionId: session.browserSessionId }),
    ]);
    // An agent tool's request is refused here.
    const marked = await fetch(`${e.base}${e.reviewPath}/capture-sessions`, {
      headers: {
        authorization: `Bearer ${OPERATOR_CREDENTIAL}`,
        [STATION_CONTROL_ORIGIN_HEADER]: STATION_CONTROL_ORIGIN_AGENT_TOOL,
      },
    });
    expect(marked.status).toBe(404);
    expect(await marked.text()).not.toContain(session.browserSessionId);
    const saved = await e.asOperator('POST', `${e.reviewPath}/captures`, {
      sourceKind: 'browser',
      sourceSessionId: session.browserSessionId,
      operationId: 'composed-capture',
    });
    expect(saved.status, JSON.stringify(saved.json)).toBe(201);
    const capture = saved.json.data.capture;
    expect(capture).toMatchObject({
      projectId: PROJECT,
      digest: `sha256:${createHash('sha256').update(png).digest('hex')}`,
      sourceSessionId: session.browserSessionId,
      commit: expect.stringMatching(/^[a-f0-9]{40}$/),
    });
    expect(
      e.store.taskReviewStore().listCaptures({
        taskId: e.task.id,
        taskCreatedAt: e.task.createdAt,
      }),
    ).toEqual([capture]);
    const content = await fetch(
      `${e.base}${e.reviewPath}/captures/${capture.captureId}/content`,
      {
        headers: { authorization: `Bearer ${OPERATOR_CREDENTIAL}` },
      },
    );
    expect(content.status).toBe(200);
    expect(Buffer.from(await content.arrayBuffer())).toEqual(png);
  });

  test('capture content refuses a registered Task repository containing home outside the Project directory', async () => {
    const e = await setup({ projectInHomeRepository: true });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=',
      'base64',
    );
    // Import existing bytes/metadata; only the composed reader owns this refusal.
    const blob = await new TaskCaptureBlobStore({
      homeDir: e.homeDir,
      forbiddenProjectRoots: [],
    }).put(png, 'image/png');
    const captured = e.store.taskReviewStore().createCapture({
      projectId: PROJECT,
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
      author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
      beforeCommit: () => true,
      sourceKind: 'browser',
      sourceSessionId: 'browser-one',
      commit: 'a'.repeat(40),
      mediaType: 'image/png',
      ...blob,
      operationId: 'import-capture',
    });
    expect(captured.success).toBe(true);
    if (!captured.success) throw new Error(captured.error);
    expect(e.task.workspaceBinding).toMatchObject({
      workingDirectory: realpathSync(join(e.homeDir, 'project')),
      repoRoot: realpathSync(e.homeDir),
    });
    const result = await e.asOperator(
      'GET',
      `${e.reviewPath}/captures/${captured.data.captureId}/content`,
    );
    expect(result).toEqual({
      status: 503,
      json: {
        success: false,
        code: 'capture-unavailable',
        error:
          'Capture storage is unavailable or its bytes failed verification.',
      },
    });
    expect(e.runtimeLogger.warn).toHaveBeenCalledWith(
      'task review capture request failed',
      { taskId: e.task.id, errorName: 'TaskCaptureBlobStoreError' },
    );
  });

  test('captures retain commit revisions, selected counts and bounded summaries with the delivery overlay', async () => {
    const e = await setup();
    const capture = e.store.taskReviewStore().createCapture({
      projectId: PROJECT,
      taskId: e.task.id,
      taskCreatedAt: e.task.createdAt,
      author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
      beforeCommit: () => true,
      sourceKind: 'browser',
      sourceSessionId: 'browser-one',
      commit: 'a'.repeat(40),
      mediaType: 'image/png',
      byteLength: 100,
      digest: `sha256:${'b'.repeat(64)}`,
      operationId: 'capture',
    });
    expect(capture.success).toBe(true);
    const list = await e.asOperator('GET', e.reviewPath);
    const item = list.json.data.items.find(
      (item: any) => item.kind === 'capture',
    );
    expect(item.artifact.revision).toBe('a'.repeat(40));
    const opening = 'Screen comment '.repeat(50);
    const saved = await e.asOperator('POST', `${e.reviewPath}/threads`, {
      artifact: item.artifact,
      anchor: { kind: 'region', x: 0, y: 0, w: 0.5, h: 0.5 },
      body: opening,
      operationId: 'region',
    });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    expect(saved.json.data.thread.currentRevision).toBe('a'.repeat(40));
    expect(
      e.store.taskReviewStore().recordSend({
        projectId: PROJECT,
        taskId: e.task.id,
        taskCreatedAt: e.task.createdAt,
        author: { kind: 'person', principalId: LOCAL_OPERATOR_PRINCIPAL_ID },
        beforeCommit: () => true,
        threadIds: [saved.json.data.thread.threadId],
        deliveryKey: 'capture-delivery',
        operationId: 'capture-send',
      }).success,
    ).toBe(true);
    const review = await e.asOperator('GET', e.reviewPath);
    expect(review.json.data.items).toContainEqual(
      expect.objectContaining({
        kind: 'capture',
        id: item.id,
        artifact: item.artifact,
      }),
    );
    const summary = review.json.data.threads[0];
    expect(summary).toMatchObject({
      status: 'available',
      eventCount: 2,
      openingEvent: {
        kind: 'comment',
        body: opening.slice(0, 500),
      },
      lastDeliveryEvent: { kind: 'sent', deliveryKey: 'capture-delivery' },
      deliveryStatus: 'unconfirmed',
    });
    expect(summary).not.toHaveProperty('events');
    const selected = await e.asOperator(
      'GET',
      `${e.reviewPath}/items/capture/${item.id}`,
    );
    expect(selected.json.data.counts).toEqual({
      open: 1,
      outdated: 0,
      resolved: 0,
    });
  });
});
