import { ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sessionReadAuthorityFromRequest } from '@kontourai/station-contracts/tenancy';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createTaskRelationshipRoutes } from '../../../routes/orchestration/task-relationships.js';
import { createTaskRoutes } from '../../../routes/orchestration/tasks.js';
import { DeploymentAuthenticationService } from '../../../services/identity/deployment-authentication-service.js';
import { createLocalAccountProvider } from '../../../services/identity/local-account-provider.js';
import { EventBus } from '../../../services/orchestration/event-bus.js';
import { EventStore } from '../../../services/orchestration/event-store.js';
import { OrchestrationService } from '../../../services/orchestration/orchestration-service.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { TaskRoomWorkModule } from '../../../services/projects/task-room-work-module.js';
import { createTaskInboxProjection } from '../task-inbox-projection.js';
import { createTaskRelationshipAuthority } from '../task-relationship-authority.js';

const temp = trackTempDirs();
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});
async function fixture(
  current: () => boolean = () => true,
  readable: () => boolean = () => true,
) {
  const home = temp('relationship-authority-');
  const storage = new FileStorageAdapter(home);
  const project = {
    id: 'project-id',
    slug: 'project',
    name: 'Project',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
  await storage.createProject(project);
  await storage.createProject({
    ...project,
    id: 'foreign-id',
    slug: 'foreign',
  });
  const graph = new TaskGraphService(home, {
    resolveProjectWorkspace: () => undefined,
  });
  const task = await graph.createTask({
    projectId: project.id,
    title: 'Outcome',
  });
  const store = new EventStore(join(home, 'events.sqlite'));
  const sessions = new OrchestrationService({
    eventStore: store,
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  sessions.initialize();
  closers.push(async () => {
    await sessions.shutdown();
    store.close();
  });
  const seed = (id: string, owner = 'owner', slug = project.slug) => {
    store.upsertSession({
      provider: 'claude',
      threadId: id,
      status: 'closed',
      createdAt: project.createdAt,
      updatedAt: project.createdAt,
    });
    store.appendEvent({
      eventId: `${id}-start`,
      threadId: id,
      sessionId: id,
      provider: 'claude',
      method: 'session.started',
      createdAt: project.createdAt,
      metadata: { userId: owner, projectSlug: slug, agentSlug: 'station' },
    });
  };
  seed('chat');
  seed('private', 'other');
  seed('cross-project', 'owner', 'foreign');
  let live = true;
  const adapters = createTaskRelationshipAuthority({
    graph,
    projects: () =>
      storage.listProjects().map((p) => storage.getProject(p.slug)),
    sessions,
    events: store,
    readAuthority: (request) =>
      sessionReadAuthorityFromRequest(
        request.headers.get('principal') ?? 'owner',
        undefined,
        undefined,
      ),
    current: () => live && current(),
    mayRead: () => live && readable(),
    mayEdit: () => live,
  });
  const work = new TaskRoomWorkModule(join(home, 'room-requests.json'));
  const inbox = createTaskInboxProjection({
    graph,
    work,
    events: store,
    relationships: adapters,
    projects: () =>
      storage.listProjects().map((p) => storage.getProject(p.slug)),
  });
  const app = new Hono()
    .route('/api/tasks', createTaskRelationshipRoutes(graph, adapters))
    .route(
      '/api/tasks',
      createTaskRoutes(graph, {
        taskDispatcher: {
          dispatch: async () => ({
            kind: 'failed',
            reason: 'No dispatch in this reader fixture',
          }),
        },
        workChatConversations: inbox,
      }),
    );
  const input = (id: string) => ({
    operationId: `link-${id}`,
    task: { taskId: task.id, taskCreatedAt: task.createdAt },
    conversationId: id,
    expectedRevision: 0,
  });
  const link = (id: string) =>
    app.request(`/api/tasks/${task.id}/work-chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input(id)),
    });
  const list = (principal = 'owner') =>
    app.request(
      `/api/tasks/${task.id}/work-chats?taskCreatedAt=${encodeURIComponent(task.createdAt)}`,
      { headers: { principal } },
    );
  return {
    home,
    work,
    storage,
    project,
    graph,
    task,
    store,
    sessions,
    seed,
    adapters,
    app,
    link,
    list,
    revoke: () => {
      live = false;
    },
  };
}

test('mounted composition uses real Conversation open/read authority, prepares linked targets, and hides another principal or Project', async () => {
  const h = await fixture();
  expect((await h.link('chat')).status).toBe(200);
  const before = readFileSync(join(h.home, 'task-graph.json'), 'utf8');
  expect((await h.link('private')).status).toBe(404);
  expect((await h.link('cross-project')).status).toBe(404);
  expect(readFileSync(join(h.home, 'task-graph.json'), 'utf8')).toBe(before);
  expect(
    ((await (await h.list()).json()) as { data: { chats: unknown[] } }).data
      .chats,
  ).toEqual([{ conversationId: 'chat', revision: 1 }]);
  expect(
    ((await (await h.list('other')).json()) as { data: { chats: unknown[] } })
      .data.chats,
  ).toEqual([]);
  h.store.reserveNextConversationSession({
    conversationId: 'chat',
    predecessorSessionId: 'chat',
    proposedSessionId: 'child',
    createdAt: '2026-10-02T00:00:00.000Z',
  });
  h.seed('child');
  expect((await h.link('child')).status).toBe(404);
});

test.each([
  'revocation',
  'lineage',
  'project replacement',
  'cross-project reconfiguration',
])(
  'mounted lock-wait %s denies without mutating the real graph',
  async (kind) => {
    const h = await fixture();
    const path = join(h.home, 'task-graph.json');
    const before = readFileSync(path, 'utf8');
    const release = await acquireFileMutationLockAsync(`${path}.mutation`);
    let prepared = false;
    const original = h.adapters.authorityForRequest;
    h.adapters.authorityForRequest = async (...args) => {
      const result = await original(...args);
      prepared = true;
      return result;
    };
    const pending = h.link('chat');
    try {
      await vi.waitFor(() => expect(prepared).toBe(true));
      if (kind === 'revocation') h.revoke();
      if (kind === 'lineage') {
        h.store.reserveNextConversationSession({
          conversationId: 'chat',
          predecessorSessionId: 'chat',
          proposedSessionId: 'changed',
          createdAt: '2026-10-02T00:00:00.000Z',
        });
        h.seed('changed');
      }
      if (kind === 'project replacement')
        await h.storage
          .projectRevision(h.project.slug)
          .replace({ ...h.project, createdAt: '2026-10-02T00:00:00.000Z' });
      if (kind === 'cross-project reconfiguration')
        h.store.appendEvent({
          eventId: 'reconfigure',
          threadId: 'chat',
          sessionId: 'chat',
          provider: 'claude',
          method: 'session.configured',
          createdAt: '2026-10-02T00:00:00.000Z',
          metadata: { projectSlug: 'foreign' },
        });
    } finally {
      await release();
    }
    expect((await pending).status).toBe(404);
    expect(readFileSync(path, 'utf8')).toBe(before);
  },
);

test.each([
  'session revoke',
  'account disable',
  'cookie switch',
  'account switch',
])(
  'real local-account %s during graph lock wait refuses the captured authority',
  async (change) => {
    const stateDirectory = temp('relationship-local-account-');
    const origin = 'https://relationship.example.test';
    const provider = await createLocalAccountProvider(
      {
        stationId: 'relationship-test',
        publicOrigin: origin,
        basePath: '/api/account-auth',
        stateDirectory,
      },
      'a'.repeat(64),
      { mayRegister: async () => true, deliver: async () => {} },
      'username-password',
    );
    const service = new DeploymentAuthenticationService(provider);
    closers.push(() => service.close());
    const credentials = [];
    for (const username of ['lockalice', 'lockbob']) {
      const post = (path: string) =>
        service.handle(
          new Request(`${origin}/api/account-auth${path}`, {
            method: 'POST',
            headers: {
              Origin: origin,
              'Content-Type': 'application/json',
              'x-station-invitation': 'valid-invitation',
            },
            body: JSON.stringify({
              username,
              password: 'Relationship password 12345',
            }),
          }),
          path,
        );
      expect((await post('/sign-up/username')).status).toBe(200);
      const login = await post('/sign-in/username');
      expect(login.status).toBe(200);
      credentials.push(
        login.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; '),
      );
    }
    const request = new Request(`${origin}/api/tasks/read`, {
      headers: { Cookie: credentials[0]! },
    });
    const authenticated = await service.authenticate(request);
    if (authenticated.kind !== 'authenticated')
      throw new Error('Missing real local account session');
    const current = service.captureCurrentSession(request);
    expect(current()).toBe(true);
    const h = await fixture(current);
    const path = join(h.home, 'task-graph.json');
    const before = readFileSync(path, 'utf8');
    const release = await acquireFileMutationLockAsync(`${path}.mutation`);
    let prepared = false;
    const original = h.adapters.authorityForRequest;
    h.adapters.authorityForRequest = async (...args) => {
      const result = await original(...args);
      prepared = true;
      return result;
    };
    const pending = h.link('chat');
    try {
      await vi.waitFor(() => expect(prepared).toBe(true));
      if (change === 'session revoke')
        await service.revokeSessionReference(
          authenticated.session.sessionId,
          request.signal,
        );
      if (change === 'account disable')
        provider.administration.setDisabled(
          authenticated.session.subject,
          true,
        );
      if (change === 'cookie switch' || change === 'account switch')
        request.headers.set('Cookie', credentials[1]!);
      if (change === 'account switch')
        expect((await service.authenticate(request)).kind).toBe(
          'authenticated',
        );
      expect(current()).toBe(false);
    } finally {
      await release();
    }
    expect((await pending).status).toBe(404);
    expect(readFileSync(path, 'utf8')).toBe(before);
  },
);

test('Task list groups authorized independent room requests and linked chats without assigning a primary Session', async () => {
  const h = await fixture();
  await h.graph.updateTaskStatus(h.task.id, 'in_progress');
  const graphTask = async (principal: string) => {
    const response = await h.app.request(`/api/tasks/${h.task.id}/graph`, {
      headers: { principal },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { task: { id: string } } };
    expect(body.data.task.id).toBe(h.task.id);
    expect(body.data.task).not.toHaveProperty('workChatConversationIds');
    expect(body.data.task).not.toHaveProperty('sessionId');
    return body.data.task;
  };
  const read = async (principal: string) => {
    const response = await h.app.request('/api/tasks', {
      headers: { principal },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: {
        id: string;
        workChatConversationIds?: string[];
        hasDispatchedRoomRequest?: true;
      }[];
    };
    const task = body.data.find((task) => task.id === h.task.id);
    ok(task, 'Task list omitted the requested Task');
    return task;
  };
  expect((await h.link('chat')).status).toBe(200);
  expect(await graphTask('owner')).not.toHaveProperty(
    'hasDispatchedRoomRequest',
  );
  expect(await read('owner')).not.toHaveProperty('hasDispatchedRoomRequest');
  let starting: Awaited<ReturnType<typeof read>> | undefined;
  const start = vi.fn(async (sessionId: string) => {
    h.seed(sessionId);
    expect(
      await h.store.bindProjectTaskRoomExecution({
        projectId: h.task.projectId,
        taskId: h.task.id,
        sessionId,
      }),
    ).toEqual({ kind: 'bound' });
    starting = await read('owner');
    return { sessionId };
  });
  const result = await h.work.submit(
    h.task.id,
    'owner',
    {
      operationId: 'room-request',
      agentId: 'station',
      prompt: 'Investigate this outcome',
    },
    async () => ({
      projectId: h.project.id,
      projectSlug: h.project.slug,
      roomProjectId: h.task.projectId,
      taskCreatedAt: h.task.createdAt,
      requesterId: 'owner',
    }),
    start,
  );
  if (result.kind !== 'recorded') throw new Error('Request did not dispatch');
  expect(result.record.state).toBe('dispatched');
  expect(starting).toMatchObject({
    workChatConversationIds: expect.arrayContaining([result.record.sessionId]),
  });
  expect(starting).not.toHaveProperty('hasDispatchedRoomRequest');
  expect(await read('owner')).toMatchObject({
    hasDispatchedRoomRequest: true,
    workChatConversationIds: expect.arrayContaining([
      'chat',
      result.record.sessionId,
    ]),
  });
  expect((await read('owner')).workChatConversationIds).toHaveLength(2);
  expect((await read('other')).workChatConversationIds).toEqual([]);
  expect(await read('other')).not.toHaveProperty('hasDispatchedRoomRequest');
  expect(await graphTask('owner')).toMatchObject({
    hasDispatchedRoomRequest: true,
  });
  expect(await graphTask('other')).not.toHaveProperty(
    'hasDispatchedRoomRequest',
  );
  expect(h.graph.readTask(h.task.id)).not.toHaveProperty(
    'hasDispatchedRoomRequest',
  );
  expect(h.graph.readTask(h.task.id)?.sessionId).toBeUndefined();
  expect(start).toHaveBeenCalledOnce();
  const prepare = h.adapters.authorityForRequest;
  vi.spyOn(h.adapters, 'authorityForRequest').mockImplementationOnce(
    async (...args) => {
      const access = await prepare(...args);
      await h.storage
        .projectRevision(h.project.slug)
        .replace({ ...h.project, createdAt: '2026-10-02T00:00:00.000Z' });
      return access;
    },
  );
  const replaced = await read('owner');
  expect(replaced.workChatConversationIds).toEqual([]);
  expect(replaced).not.toHaveProperty('hasDispatchedRoomRequest');
  await h.storage.projectRevision(h.project.slug).replace(h.project);
  expect((await read('owner')).hasDispatchedRoomRequest).toBe(true);
  h.store.reserveNextConversationSession({
    conversationId: result.record.sessionId,
    predecessorSessionId: result.record.sessionId,
    proposedSessionId: 'failed-successor',
    createdAt: '2026-10-02T00:00:00.000Z',
  });
  h.store.appendEvent({
    eventId: 'failed-successor-exit',
    threadId: 'failed-successor',
    sessionId: 'failed-successor',
    provider: 'claude',
    method: 'session.exited',
    createdAt: '2026-10-02T00:00:00.000Z',
    reason: 'stopped',
  });
  expect(h.store.readSessionByThread('failed-successor')).toBeUndefined();
  expect(
    await h.sessions.resolveConversationOpen(
      result.record.sessionId,
      sessionReadAuthorityFromRequest('owner', undefined, undefined),
    ),
  ).toMatchObject({
    status: 'resolved',
    currentSessionId: result.record.sessionId,
  });
  expect((await read('owner')).workChatConversationIds).toEqual(
    expect.arrayContaining(['chat', result.record.sessionId]),
  );
  expect((await read('other')).workChatConversationIds).toEqual([]);
  h.store.upsertSession({
    provider: 'claude',
    threadId: 'failed-successor',
    status: 'closed',
    createdAt: '2026-10-02T00:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
  });
  expect(h.store.readSessionByThread('failed-successor')?.status).toBe(
    'closed',
  );
  expect(
    await h.sessions.resolveConversationOpen(
      result.record.sessionId,
      sessionReadAuthorityFromRequest('owner', undefined, undefined),
    ),
  ).toMatchObject({
    status: 'resolved',
    currentSessionId: result.record.sessionId,
  });
  expect((await read('owner')).workChatConversationIds).toEqual(
    expect.arrayContaining(['chat', result.record.sessionId]),
  );
  h.store.appendEvent({
    eventId: 'failed-successor-reconfigured',
    threadId: 'failed-successor',
    sessionId: 'failed-successor',
    provider: 'claude',
    method: 'session.configured',
    createdAt: '2026-10-02T00:00:00.000Z',
    metadata: { projectSlug: 'foreign' },
  });
  expect((await read('owner')).workChatConversationIds).toEqual(['chat']);
  expect(await graphTask('owner')).not.toHaveProperty(
    'hasDispatchedRoomRequest',
  );
  expect(await read('owner')).not.toHaveProperty('hasDispatchedRoomRequest');
  vi.spyOn(h.adapters, 'authorityForRequest').mockImplementationOnce(
    async (...args) => {
      const access = await prepare(...args);
      h.revoke();
      return access;
    },
  );
  const revoked = await read('owner');
  expect(revoked.workChatConversationIds).toEqual([]);
  expect(revoked).not.toHaveProperty('hasDispatchedRoomRequest');
});

test('a list of many Tasks checks the sign-in and the Projects once per step, not once per question', async () => {
  let checks = 0;
  const h = await fixture(() => {
    checks += 1;
    return true;
  });
  const count = 12;
  for (let n = 0; n < count; n += 1) {
    const task = await h.graph.createTask({
      projectId: h.project.id,
      title: `Mooring ${n}`,
    });
    h.seed(`chat-${n}`);
    const linked = await h.app.request(`/api/tasks/${task.id}/work-chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        operationId: `link-${n}`,
        task: { taskId: task.id, taskCreatedAt: task.createdAt },
        conversationId: `chat-${n}`,
        expectedRevision: 0,
      }),
    });
    expect(linked.status).toBe(200);
  }
  const projects = vi.spyOn(h.storage, 'listProjects');
  const opened = vi.spyOn(h.sessions, 'resolveConversationOpen');
  checks = 0;
  const response = await h.app.request('/api/tasks');
  const { data } = (await response.json()) as {
    data: { workChatConversationIds: string[] }[];
  };
  expect(
    data.filter((task) => task.workChatConversationIds.length),
  ).toHaveLength(count);
  // Each Task pauses for its chat, so each has a reading before and after it.
  expect(checks).toBeLessThanOrEqual(3 * count + 5);
  expect(projects.mock.calls.length).toBeLessThanOrEqual(4 * count + 5);
  // Opening a chat reads all of it. The list must not do that for each.
  expect(opened).not.toHaveBeenCalled();
});

test('a list shows a chat that waits for its next start, and none that is not this person’s or this Project’s', async () => {
  const h = await fixture();
  const chats = async (principal = 'owner') => {
    const response = await h.app.request('/api/tasks', {
      headers: { principal },
    });
    const { data } = (await response.json()) as {
      data: { workChatConversationIds: string[] }[];
    };
    return data[0]!.workChatConversationIds;
  };
  expect((await h.link('chat')).status).toBe(200);
  // Fresh context or a plain continuation: the next Session is reserved, and
  // has not said anything yet.
  h.store.reserveNextConversationSession({
    conversationId: 'chat',
    predecessorSessionId: 'chat',
    proposedSessionId: 'chat-next',
    createdAt: '2026-10-02T00:00:00.000Z',
  });
  expect(await chats()).toEqual(['chat']);
  expect(await chats('other')).toEqual([]);
  // It starts for somebody else, or in another Project: gone for this person.
  h.seed('chat-next', 'other');
  expect(await chats()).toEqual([]);
  expect(await chats('other')).toEqual([]);
});

test('a list shows a chat whose history is in the archive, and leaves it there', async () => {
  const h = await fixture();
  expect((await h.link('chat')).status).toBe(200);
  await h.store.runConversationRetention({
    days: 30,
    now: Date.now() + 40 * 86_400_000,
    runtimeBlocked: () => false,
  });
  expect(h.store.isConversationArchived('chat')).toBe(true);
  for (let reading = 0; reading < 2; reading += 1) {
    const response = await h.app.request('/api/tasks');
    expect(((await response.json()) as { data: unknown[] }).data).toEqual([
      expect.objectContaining({ workChatConversationIds: ['chat'] }),
    ]);
  }
  expect(h.store.isConversationArchived('chat')).toBe(true);
});

test('task list omits chats whose Task admission disappeared and propagates unexpected failures', async () => {
  let readable = true;
  const h = await fixture(
    () => true,
    () => readable,
  );
  expect((await h.link('chat')).status).toBe(200);
  readable = false;
  const response = await h.app.request('/api/tasks');
  expect(response.status).toBe(200);
  expect(((await response.json()) as { data: unknown[] }).data).toEqual([
    expect.objectContaining({ id: h.task.id, workChatConversationIds: [] }),
  ]);
  readable = true;
  const prepare = vi.spyOn(h.adapters, 'authorityForRequest');
  prepare.mockRejectedValueOnce(new Error('store unreadable'));
  expect((await h.app.request('/api/tasks')).status).toBe(500);
  prepare.mockRestore();
  const restored = await h.app.request('/api/tasks');
  expect(restored.status).toBe(200);
  expect(((await restored.json()) as { data: unknown[] }).data).toEqual([
    expect.objectContaining({
      id: h.task.id,
      workChatConversationIds: ['chat'],
    }),
  ]);
});
