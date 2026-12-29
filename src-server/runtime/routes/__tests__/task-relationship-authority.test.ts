import { ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type TaskRecord,
  taskProposalBrief,
} from '@kontourai/station-contracts/task-graph';
import {
  type SessionReadAuthority,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { acquireFileMutationLockAsync } from '@kontourai/station-shared/lifecycle-events';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { createTaskHistoryRoutes } from '../../../routes/orchestration/task-history.js';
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
  proposal: Partial<Parameters<typeof createTaskRoutes>[1]> = {},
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
      metadata: {
        userId: owner,
        ...(slug ? { projectSlug: slug } : {}),
        agentSlug: 'station',
      },
    });
  };
  seed('chat');
  seed('private', 'other');
  seed('cross-project', 'owner', 'foreign');
  let live = true;
  const leftOut: Record<string, unknown>[] = [];
  const adapters = createTaskRelationshipAuthority({
    graph,
    warn: (_message, details) => leftOut.push(details),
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
    isOperator: (request) => request.headers.get('operator') === 'yes',
    graph,
    work,
    events: store,
    relationships: adapters,
    projects: () =>
      storage.listProjects().map((p) => storage.getProject(p.slug)),
  });
  const app = new Hono()
    .route(
      '/api/tasks',
      createTaskRelationshipRoutes(graph, () => TEST_AUTHOR, adapters),
    )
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
        chatForNewTask: adapters.chatForNewTask,
        ...proposal,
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
    leftOut,
    revoke: () => {
      live = false;
    },
  };
}

const OFFER = {
  title: 'Send receipts',
  goal: 'Every guest gets one.',
  doneWhen: ['It arrives.'],
  firstStep: 'Read check-out.',
};
/** A chat's answer that offers a Task, and the request a person's yes sends. */
const offered = {
  readAuthorityForRequest: (request: Request) =>
    sessionReadAuthorityFromRequest(
      request.headers.get('principal') ?? 'owner',
      undefined,
      undefined,
    ),
  readAssistantTurn: async ({
    sessionId,
    turnId,
  }: {
    sessionId: string;
    turnId: string;
  }) =>
    ({
      status: 'found',
      sessionId,
      turnId,
      ...(sessionId === 'no-project'
        ? {}
        : {
            projectSlug: sessionId === 'cross-project' ? 'foreign' : 'project',
          }),
      message: {
        id: 'answer',
        role: 'assistant',
        parts: [
          {
            type: 'text',
            text: `\`\`\`station-task-proposal\n${JSON.stringify(OFFER)}\n\`\`\``,
          },
        ],
      },
    }) as never,
  seedProposalBrief: async () => true,
};
async function proposalFixture() {
  let sessions: Awaited<ReturnType<typeof fixture>>['sessions'] | undefined;
  const h = await fixture(undefined, undefined, {
    ...offered,
    canReadSession: (id: string, authority: SessionReadAuthority) =>
      sessions?.canUserReadSession(id, authority) ?? false,
  });
  sessions = h.sessions;
  const accept = async (
    sessionId = 'chat',
    { turnId = 'turn', projectId = h.project.slug, principal = 'owner' } = {},
  ) => {
    const response = await h.app.request('/api/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', principal },
      body: JSON.stringify({
        projectId,
        title: OFFER.title,
        description: OFFER.goal,
        proposalBrief: taskProposalBrief(OFFER),
        shapingSource: { sessionId, turnId },
      }),
    });
    const body = (await response.json()) as { data?: TaskRecord };
    return { status: response.status, task: body.data };
  };
  const chats = async (task: TaskRecord, principal = 'owner') => {
    const response = await h.app.request(
      `/api/tasks/${task.id}/work-chats?taskCreatedAt=${encodeURIComponent(task.createdAt)}`,
      { headers: { principal } },
    );
    return ((await response.json()) as { data: { chats: object[] } }).data
      .chats;
  };
  const row = async (task: TaskRecord, principal = 'owner') => {
    const response = await h.app.request('/api/tasks?projectId=project', {
      headers: { principal },
    });
    return (
      (await response.json()) as {
        data: (TaskRecord & { workChatConversationIds?: string[] })[];
      }
    ).data.find((item) => item.id === task.id);
  };
  return { ...h, accept, chats, row };
}

test('Create Task links the chat it was offered in, and tells nobody else of it', async () => {
  const h = await proposalFixture();
  const { status, task } = await h.accept();
  expect(status).toBe(201);
  ok(task);
  expect(await h.chats(task)).toEqual([
    { conversationId: 'chat', revision: 1 },
  ]);
  expect((await h.row(task))?.workChatConversationIds).toEqual(['chat']);
  // Another person who may see the Task but not the chat learns nothing of it.
  expect(await h.chats(task, 'other')).toEqual([]);
  const seen = await h.row(task, 'other');
  expect(seen?.title).toBe(OFFER.title);
  expect(seen?.workChatConversationIds).toEqual([]);
  expect(JSON.stringify(seen)).not.toMatch(/"chat"|hasDispatched|allWork/);
  // The same answer accepted again is the same Task with the same link.
  expect((await h.accept()).task?.id).toBe(task.id);
  expect(await h.chats(task)).toHaveLength(1);
});

test('a chat outside the Project gets its Task without a link, and a hidden one gets none', async () => {
  const h = await proposalFixture();
  h.seed('no-project', 'owner', '');
  const { status, task } = await h.accept('no-project');
  expect(status).toBe(201);
  ok(task);
  expect(await h.chats(task)).toEqual([]);
  const path = join(h.home, 'task-graph.json');
  const before = readFileSync(path, 'utf8');
  for (const hidden of ['private', 'cross-project'])
    expect((await h.accept(hidden)).status, hidden).toBe(404);
  expect(readFileSync(path, 'utf8')).toBe(before);
  expect(JSON.parse(before).workChats).toEqual([]);
});

test('an unlinked chat stays unlinked when the same offer is accepted again; the next offer links it anew', async () => {
  const h = await proposalFixture();
  const { task } = await h.accept();
  ok(task);
  const unlinked = await h.app.request(`/api/tasks/${task.id}/work-chats`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      operationId: 'unlink',
      task: { taskId: task.id, taskCreatedAt: task.createdAt },
      conversationId: 'chat',
      expectedRevision: 1,
    }),
  });
  expect(unlinked.status, await unlinked.clone().text()).toBe(200);
  expect((await h.accept()).task?.id).toBe(task.id);
  expect(await h.chats(task)).toEqual([]);
  const second = (await h.accept('chat', { turnId: 'later' })).task;
  ok(second);
  expect(second.id).not.toBe(task.id);
  expect(await h.chats(second)).toHaveLength(1);
  expect(await h.chats(task)).toEqual([]);
});

test('a save that fails leaves neither the Task nor the link', async () => {
  const h = await proposalFixture();
  const path = join(h.home, 'task-graph.json');
  const before = readFileSync(path, 'utf8');
  await expect(
    h.graph.createTask(
      { projectId: h.project.id, title: 'Half done' },
      undefined,
      undefined,
      undefined,
      {
        chat: {
          conversationId: 'chat',
          current: () => {
            throw new Error('the store went away');
          },
        },
      },
    ),
  ).rejects.toThrow('the store went away');
  expect(readFileSync(path, 'utf8')).toBe(before);
});

test('a chat that can no longer be opened leaves the list, and the Task stays', async () => {
  const h = await proposalFixture();
  const { task } = await h.accept();
  ok(task);
  vi.spyOn(h.sessions, 'resolveConversationOpen').mockResolvedValue(null);
  expect(await h.chats(task)).toEqual([]);
  expect((await h.row(task))?.workChatConversationIds).toEqual([]);
});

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

test('the history names each reader the linked chats they may open, and no other', async () => {
  const h = await fixture();
  const { task } = h;
  for (const [id, principal] of [
    ['chat', 'owner'],
    ['private', 'other'],
  ] as const) {
    const linked = await h.app.request(`/api/tasks/${task.id}/work-chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', principal },
      body: JSON.stringify({
        operationId: `link-${id}`,
        task: { taskId: task.id, taskCreatedAt: task.createdAt },
        conversationId: id,
        expectedRevision: 0,
      }),
    });
    expect(linked.status, await linked.text()).toBe(200);
  }
  const record = h.store.recordedChangesStore();
  record.finish(
    record.begin('station-1', [
      {
        projectId: h.project.id,
        task: { id: task.id, createdAt: task.createdAt },
        texts: [
          { field: 'chat', after: 'chat' },
          { field: 'chat', after: 'private' },
        ],
        author: TEST_AUTHOR,
      },
    ]),
  );
  const app = new Hono().route(
    '/api/tasks',
    createTaskHistoryRoutes({
      graph: h.graph,
      store: record,
      access: h.adapters,
      chatTitle: (id) => `Title of ${id}`,
      canReadSession: () => false,
      canReadPlan: async () => false,
      readerId: () => 'owner',
      operatorId: 'human:local:operator',
      authorOf: () => TEST_AUTHOR,
      isPersonInClient: () => true,
    }),
  );
  const read = async (principal: string) => {
    const response = await app.request(
      `/api/tasks/${task.id}/history?taskCreatedAt=${encodeURIComponent(task.createdAt)}`,
      { headers: { principal } },
    );
    const text = await response.text();
    expect(response.status, text).toBe(200);
    return { text, texts: JSON.parse(text).data.entries[0].texts };
  };
  const named = (id: string) => ({
    field: 'chat',
    link: 'added',
    opens: { kind: 'chat', conversationId: id, title: `Title of ${id}` },
  });
  const unnamed = { field: 'chat', link: 'added' };
  const owners = await read('owner');
  expect(owners.texts).toEqual([named('chat'), unnamed]);
  expect(owners.text).not.toContain('private');
  expect((await read('other')).texts).toEqual([unnamed, named('private')]);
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
  const open = h.sessions.resolveConversationOpen.bind(h.sessions);
  vi.spyOn(h.sessions, 'resolveConversationOpen').mockImplementationOnce(
    async (...args) => {
      const outcome = await open(...args);
      h.revoke();
      return outcome;
    },
  );
  const revoked = await read('owner');
  expect(revoked.workChatConversationIds).toEqual([]);
  expect(revoked).not.toHaveProperty('hasDispatchedRoomRequest');
});

/**
 * What an engine publishes after the start, when a turn begins or the model
 * changes. None of them names the Project again.
 */
const LATER_SETTINGS: Record<string, object> = {
  'claude, at each turn': {
    provider: 'claude',
    model: 'sonnet',
    metadata: { permissionMode: 'default', approvalMode: 'ask' },
  },
  'codex, at a change of model': {
    provider: 'codex',
    model: 'gpt-5',
    metadata: { modelSelectionReceipt: { appliedModel: 'gpt-5' } },
  },
  'opencode, at a change of model': { provider: 'opencode', model: 'glm' },
  "Station's own agent, at a change of model": {
    provider: 'station-agent',
    model: 'local',
    metadata: { agentId: 'station' },
  },
};
async function listed() {
  const h = await fixture();
  expect((await h.link('chat')).status).toBe(200);
  let count = 0;
  /** A later settings event of a chat; `more` is what it says. */
  const settings = (more: object, id = 'chat') =>
    h.store.appendEvent({
      eventId: `${id}-later-${++count}`,
      threadId: id,
      sessionId: id,
      provider: 'claude',
      method: 'session.configured',
      createdAt: '2026-10-03T00:00:00.000Z',
      ...more,
    } as Parameters<typeof h.store.appendEvent>[0]);
  const inList = async (principal = 'owner') => {
    const { data } = (await (await h.list(principal)).json()) as {
      data: { chats: { conversationId: string }[] };
    };
    return data.chats.map(({ conversationId }) => conversationId);
  };
  /** The chats the Task's row in the Project's list names. */
  const inRow = async (principal = 'owner') => {
    const response = await h.app.request('/api/tasks', {
      headers: { principal },
    });
    const { data } = (await response.json()) as {
      data: { id: string; workChatConversationIds: string[] }[];
    };
    return data.find(({ id }) => id === h.task.id)?.workChatConversationIds;
  };
  expect(await inList()).toEqual(['chat']);
  return { ...h, settings, inList, inRow };
}

test.each(Object.entries(LATER_SETTINGS))(
  'a Task keeps listing its chats after their first answer: %s',
  async (_engine, event) => {
    const h = await listed();
    h.settings(event);
    h.settings(event);
    expect(await h.inList()).toEqual(['chat']);
    expect(await h.inRow()).toEqual(['chat']);
    expect(h.leftOut).toEqual([]);
    // Whoever may not read that chat still gets nothing of it.
    expect(await h.inList('other')).toEqual([]);
    expect(await h.inRow('other')).toEqual([]);
    expect(h.leftOut).toEqual([]);
  },
);

test.each([
  ['another Project', { metadata: { projectSlug: 'foreign' } }],
  ['another Project by its id', { metadata: { localProjectId: 'foreign-id' } }],
  ['a Project that is gone', { metadata: { projectSlug: 'gone' } }],
])(
  'a chat that ever named %s stays out, whatever it names last',
  async (_name, event) => {
    const h = await listed();
    h.settings(event);
    expect(await h.inList()).toEqual([]);
    h.settings({
      metadata: { projectSlug: 'project', localProjectId: 'project-id' },
    });
    h.settings(LATER_SETTINGS['claude, at each turn']!);
    expect(await h.inList()).toEqual([]);
    expect(await h.inRow()).toEqual([]);
  },
);

/** What following a terminal chat publishes when its folder counts anew. */
const recounted = (project: object) => ({
  method: 'session.configured',
  metadata: {
    controlMode: 'read-only-attached',
    attachedProvider: 'claude',
    userId: 'owner',
    ...project,
  },
});
test.each([
  ['no Project', { projectAttribution: 'unattributed' }],
  [
    'one of several',
    {
      projectAttribution: 'ambiguous',
      projectCandidates: ['project', 'foreign'],
    },
  ],
])(
  'a followed chat that now counts for %s is left out until it is this one again',
  async (_name, project) => {
    const h = await listed();
    h.settings(recounted(project));
    expect(await h.inList()).toEqual([]);
    expect(await h.inRow()).toEqual([]);
    h.settings(LATER_SETTINGS['claude, at each turn']!);
    expect(await h.inList()).toEqual([]);
    h.settings(recounted({ projectSlug: 'project' }));
    expect(await h.inList()).toEqual(['chat']);
  },
);

test('a followed chat that counted for another Project first stays out', async () => {
  const h = await listed();
  h.settings(recounted({ projectSlug: 'project' }), 'cross-project');
  expect((await h.link('cross-project')).status).toBe(404);
});

test('a chat that began in another Project, or names none, stays out', async () => {
  const h = await listed();
  h.settings({ metadata: { projectSlug: 'project' } }, 'cross-project');
  expect((await h.link('cross-project')).status).toBe(404);
  h.seed('no-project', 'owner', '');
  h.settings({ metadata: { projectSlug: null } }, 'no-project');
  h.settings({ metadata: { localProjectId: 'project-id' } }, 'no-project');
  expect((await h.link('no-project')).status).toBe(404);
});

test('a chat of a deleted Project stays out of a new one with the same address', async () => {
  const h = await listed();
  await h.storage.deleteProject('project');
  await h.storage.createProject({
    ...h.project,
    createdAt: '2026-10-02T00:00:00.000Z',
  });
  // Newer than the new Project, and still a chat of the old one.
  h.settings({ metadata: { projectSlug: 'project' } });
  expect(await h.inList()).toEqual([]);
  // One that began in the new Project is listed.
  h.store.upsertSession({
    provider: 'claude',
    threadId: 'new-chat',
    status: 'closed',
    createdAt: '2026-10-04T00:00:00.000Z',
    updatedAt: '2026-10-04T00:00:00.000Z',
  });
  h.store.appendEvent({
    eventId: 'new-chat-start',
    threadId: 'new-chat',
    sessionId: 'new-chat',
    provider: 'claude',
    method: 'session.started',
    createdAt: '2026-10-04T00:00:00.000Z',
    metadata: {
      userId: 'owner',
      projectSlug: 'project',
      agentSlug: 'station',
    },
  });
  expect((await h.link('new-chat')).status).toBe(200);
  expect(await h.inList()).toEqual(['new-chat']);
});

test('a chat of which one part names another Project stays out as a whole', async () => {
  const h = await listed();
  h.store.reserveNextConversationSession({
    conversationId: 'chat',
    predecessorSessionId: 'chat',
    proposedSessionId: 'second',
    createdAt: '2026-10-02T00:00:00.000Z',
  });
  h.seed('second');
  h.settings(LATER_SETTINGS['claude, at each turn']!);
  h.settings(LATER_SETTINGS['claude, at each turn']!, 'second');
  expect(await h.inList()).toEqual(['chat']);
  h.settings({ metadata: { projectSlug: 'foreign' } }, 'second');
  expect(await h.inList()).toEqual([]);
});

test('a chat left out for somebody who may open it is noted once, by its id only', async () => {
  const h = await listed();
  h.settings({ metadata: { localProjectId: 'foreign-id' } });
  await h.inList();
  await h.inRow();
  await h.inList('other');
  expect(h.leftOut).toEqual([
    { taskId: h.task.id, conversationId: 'chat', reason: 'project' },
  ]);
  // A chat somebody may not add is refused to their face, not noted.
  expect((await h.link('cross-project')).status).toBe(404);
  expect(h.leftOut).toHaveLength(1);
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

test('only the operator is told that every chat of a Task was read, and only when it was', async () => {
  const h = await fixture();
  const read = async (headers: Record<string, string>) => {
    const response = await h.app.request('/api/tasks', { headers });
    const body = (await response.json()) as {
      data: { id: string; allWorkChatsReadable?: true }[];
    };
    const task = body.data.find((row) => row.id === h.task.id);
    ok(task, 'Task list omitted the requested Task');
    return task.allWorkChatsReadable;
  };
  const operator = { principal: 'owner', operator: 'yes' };
  // A Task without any chat: everyone else is told nothing at all.
  expect(await read(operator)).toBe(true);
  expect(await read({ principal: 'owner' })).toBeUndefined();
  expect((await h.link('chat')).status).toBe(200);
  expect(await read(operator)).toBe(true);
  expect(await read({ principal: 'owner' })).toBeUndefined();
  // Someone who may not read that chat cannot claim to have read them all.
  expect(await read({ principal: 'other', operator: 'yes' })).toBeUndefined();
});
