import { randomUUID } from 'node:crypto';
import { readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { inspect } from 'node:util';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import { parseProjectTaskRoomBrowserHistory } from '@kontourai/station-contracts/project-task-room-browser';
import type { ProviderSession } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { sessionLifecycleOutcome } from '@kontourai/station-contracts/session-lifecycle';
import type { TaskRoomWorkOutcome } from '@kontourai/station-contracts/task-room-work';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { expect, onTestFinished, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { readJson } from '../../../__test-utils__/read-json.js';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { TEST_AUTHOR } from '../../../__test-utils__/task-change-author.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { keyedTurnRequest } from '../../../__test-utils__/turn-admission-fixture.js';
import type {
  ProviderAdapterMetadata,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
} from '../../../providers/adapter-shape.js';
import { createOrchestrationRoutes } from '../../../routes/orchestration/orchestration.js';
import {
  continueDelegatedTask,
  delegateTask,
} from '../../../tools/station-control-delegation.js';
import { FileDelegationAttemptClaimStore } from '../../orchestration/delegation-attempt-claim-store.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { PROJECT_TASK_ROOM_LIMITS } from '../../orchestration/project-task-room-history.js';
import { ProjectTaskRoomRuntime } from '../../orchestration/project-task-room-runtime.js';
import { projectSessionLifecycle } from '../../orchestration/session-lifecycle-service.js';
import { TaskGraphService } from '../task-graph-service.js';
import { TaskRoomAttachments } from '../task-room-attachments.js';
import { createTaskRoomContext } from '../task-room-context.js';
import { TaskRoomConversationModule } from '../task-room-conversation-module.js';
import { TaskRoomWorkModule } from '../task-room-work-module.js';

// The person asking is the Station's owner: their coding engines run.
testUsesOwnerIds('human:test:alice');

const makeTempDir = trackTempDirs();

class RoomAdapter extends GateTestAdapter {
  override readonly metadata: ProviderAdapterMetadata = {
    displayName: 'Claude Code',
    description: 'Task room image adapter',
    capabilities: ['agent-runtime', 'image-input'],
  };
  readonly sessions = new Map<string, ProviderSession>();
  readonly turns: ProviderSendTurnInput[] = [];
  private readonly invocationByTurn = new Map<string, string>();
  override async startSession(input: ProviderSessionStartInput) {
    const session = {
      ...(await super.startSession(input)),
      cwd: input.cwd,
      model: input.modelId,
    };
    this.sessions.set(input.threadId, session);
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      sessionId: input.threadId,
      method: 'session.started',
      createdAt: session.createdAt,
      metadata: input.metadata,
    });
    return session;
  }
  override async sendTurn(input: ProviderSendTurnInput) {
    this.turns.push(input);
    const turnId = `turn-${this.turns.length}`;
    if (input.invocationId !== undefined)
      this.invocationByTurn.set(
        JSON.stringify([input.threadId, turnId]),
        input.invocationId,
      );
    const createdAt = new Date().toISOString();
    const session = this.sessions.get(input.threadId);
    if (!session) throw new Error('Missing provider session');
    this.sessions.set(input.threadId, {
      ...session,
      status: 'running',
      updatedAt: createdAt,
    });
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: input.threadId,
      turnId,
      ...(input.invocationId !== undefined
        ? { invocationId: input.invocationId }
        : {}),
      method: 'turn.started',
      prompt: input.displayInput ?? input.input,
      createdAt,
    });
    return { threadId: input.threadId, turnId };
  }
  override async hasSession(threadId?: string) {
    return !!threadId && this.sessions.has(threadId);
  }
  override async listSessions() {
    return [...this.sessions.values()];
  }
  fail(threadId: string, turnId: string) {
    const invocationId = this.invocationByTurn.get(
      JSON.stringify([threadId, turnId]),
    );
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId,
      turnId,
      ...(invocationId !== undefined ? { invocationId } : {}),
      createdAt: new Date().toISOString(),
      method: 'runtime.error',
      severity: 'error',
      message: 'The response stream failed.',
      retriable: true,
    });
  }
  answer(threadId: string, turnId: string, text: string) {
    const invocationId = this.invocationByTurn.get(
      JSON.stringify([threadId, turnId]),
    );
    const base = {
      provider: this.provider,
      threadId,
      turnId,
      ...(invocationId !== undefined ? { invocationId } : {}),
      createdAt: new Date().toISOString(),
    };
    const session = this.sessions.get(threadId);
    if (!session) throw new Error('Missing provider session');
    this.sessions.set(threadId, {
      ...session,
      status: 'ready',
      updatedAt: base.createdAt,
    });
    this.events.push({
      ...base,
      eventId: randomUUID(),
      method: 'content.text-delta',
      itemId: `message-${turnId}`,
      delta: text,
    });
    this.events.push({
      ...base,
      eventId: randomUUID(),
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: text,
    });
  }
}

async function fixture(observe = true) {
  const directory = makeTempDir('task-room-conversation-');
  const store = new EventStore(join(directory, 'events.sqlite'));
  const bus = new EventBus();
  const adapter = new RoomAdapter();
  const warnings = vi.fn();
  /** Whether the Task is shared by now. */
  const readers = { others: false };
  const sessions = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: bus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: warnings },
    resolveSessionAgent: async (input) => ({
      ...input,
      agent: { slug: 'researcher' },
    }),
    taskReadByOthers: () => readers.others,
  });
  const graph = new TaskGraphService(directory, {
    resolveProjectWorkspace: async () => directory,
  });
  const principal = humanPrincipal('test', 'alice', 'Alice');
  const task = await graph.createTask({
    projectId: 'project',
    title: 'Make the room',
    createdBy: principal.id,
  });
  const work = new TaskRoomWorkModule(join(directory, 'work.json'));
  let allowed = true;
  let revokeAtProjectRead = false;
  vi.stubEnv('STATION_API_BASE', 'http://task-room-conversation.test');
  vi.stubEnv('STATION_INTERNAL_API_TOKEN', 'task-room-conversation-test');
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (raw) => {
      const url = String(raw);
      const respond = (data: unknown) =>
        new Response(JSON.stringify(data), {
          headers: { 'Content-Type': 'application/json' },
        });
      if (url.endsWith('/.well-known/station/v1'))
        return respond({ environmentId: 'current' });
      if (url.endsWith('/api/agents/researcher'))
        return respond({
          success: true,
          data: {
            slug: 'researcher',
            name: 'Researcher',
            available: true,
            execution: { agentConnectionId: 'claude' },
          },
        });
      if (url.endsWith('/api/connections/claude'))
        return respond({
          success: true,
          data: {
            id: 'claude',
            name: 'Claude',
            kind: 'agent',
            type: 'custom',
            enabled: true,
            status: 'ready',
            capabilities: ['agent-runtime'],
            config: { provider: 'claude' },
          },
        });
      if (url.endsWith('/api/projects/project')) {
        if (revokeAtProjectRead) allowed = false;
        return respond({
          success: true,
          data: { workingDirectory: directory },
        });
      }
      throw new Error(`Unexpected environment read: ${url}`);
    }),
  );
  const scope = {
    projectId: 'project',
    projectSlug: 'project',
    roomProjectId: 'project',
    taskCreatedAt: task.createdAt,
    requesterId: principal.id,
  };
  let roomAway = false;
  const authorize = async () => (allowed && !roomAway ? scope : undefined);
  const brief = createTaskRoomContext(
    { taskId: task.id, projectId: 'project', taskCreatedAt: task.createdAt },
    {
      title: task.title,
      description: task.description,
      documentRevision: 'saved-revision',
      text: `# Goal\nShip the room.\n${'Detailed plan. '.repeat(1400)}`,
    },
  )!;
  let room: ProjectTaskRoomRuntime;
  const historyOpens = vi.fn();
  let heldMessageWrite: { entered(): void; wait: Promise<void> } | undefined;
  let messageWriteChecks = 0;
  let releaseMessageWrite = () => {};
  const holdNextMessageWrite = () => {
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    releaseMessageWrite = release;
    messageWriteChecks = 0;
    heldMessageWrite = { entered: enter, wait };
    return { entered, release };
  };

  const conversation = new TaskRoomConversationModule({
    graph,
    authorOf: () => TEST_AUTHOR,
    work,
    room: () => room,
    authorize,
    sessions,
    authorityForOwner: (id) =>
      sessionReadAuthorityFromRequest(id, undefined, undefined),
    readBinding: (id) => store.readProjectTaskRoomExecutionBinding(id),
    readByOthers: () => readers.others,
  });
  room = new ProjectTaskRoomRuntime({
    attachments: new TaskRoomAttachments(join(directory, 'assets')),
    taskGraph: graph,
    projectForId: (id) => ({ id, slug: id }),
    history: (authority) => {
      const history = store.createProjectTaskRoomHistory({
        ...authority,
        capabilities: {
          resolve: async (input) => {
            const resolution = await authority.capabilities.resolve(input);
            // The first two checks of an append are the main process's own;
            // from the third on the worker asks, ready to write.
            if (
              heldMessageWrite &&
              input.required === 'message-write' &&
              ++messageWriteChecks === 3
            ) {
              const held = heldMessageWrite;
              heldMessageWrite = undefined;
              held.entered();
              await held.wait;
            }
            return resolution;
          },
        },
      });
      return {
        ...history,
        open: (input) => {
          historyOpens(input);
          return history.open(input);
        },
      };
    },
    working: store.createProjectTaskRoomWorkingState(),
    requestAuthority: {
      resolve: async () =>
        allowed
          ? {
              kind: 'granted',
              operatorId: principal.id,
              deviceId: 'device',
              policyRevision: 'test',
              displayName: 'Alice',
            }
          : { kind: 'revoked' },
    },
    readAgentRequests: async () =>
      (
        await work.readPublicationRequests({
          taskId: task.id,
          projectId: 'project',
          roomProjectId: 'project',
          taskCreatedAt: task.createdAt,
          readBinding: (id) => store.readProjectTaskRoomExecutionBinding(id),
        })
      ).map((record) => ({
        sessionId: record.sessionId,
        agentId: record.agentId,
        ownerOperatorId: record.ownerId,
        createdAt: record.createdAt,
        taskCreatedAt: record.taskCreatedAt,
      })),
    readAgentAnswers: (input) => conversation.answers(input),
    readAgentLifecycle: async ({ sessionId }) => {
      const detail = await sessions.readSession(
        sessionId,
        INTERNAL_SESSION_READ_SCOPE,
      );
      return detail
        ? {
            provider: detail.session.provider,
            createdAt: detail.session.createdAt,
            updatedAt: detail.session.updatedAt,
            outcome: sessionLifecycleOutcome(
              projectSessionLifecycle({
                session: detail.session,
                events: detail.events,
              }).lifecycleState,
            ),
          }
        : undefined;
    },
  });
  const starts = new Map<string, () => void>();
  const completions = new Map<string, () => void>();
  const failures: unknown[] = [];
  const publications = new Set<Promise<void>>();
  const unsubscribe = bus.subscribe((frame) => {
    if (frame.event !== SERVER_EVENTS.ORCHESTRATION_EVENT) return;
    const event = frame.data?.event as CanonicalRuntimeEvent;
    if (event.method === 'turn.started' && event.turnId) {
      const key = `${event.threadId}:${event.turnId}`;
      starts.get(key)?.();
      starts.delete(key);
    }
    if (event.method === 'turn.completed' && event.turnId) {
      const key = `${event.threadId}:${event.turnId}`;
      completions.get(key)?.();
      completions.delete(key);
    }
    const pending = (
      observe ? conversation.observe(event) : Promise.resolve()
    ).catch((error) => {
      failures.push(error);
    });
    publications.add(pending);
    void pending.finally(() => publications.delete(pending));
  });
  const request = new Request('http://station.test');
  const discovery = await room.discover({ taskId: task.id, request });
  if (discovery.kind !== 'opened' && discovery.kind !== 'existing') {
    unsubscribe();
    await room.close();
    await sessions.shutdown();
    store.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    throw new Error(
      `Task-room fixture prerequisite failed: ${JSON.stringify(discovery)}`,
    );
  }
  const app = createOrchestrationRoutes(sessions, {
    delegationAttemptClaimStore: new FileDelegationAttemptClaimStore(directory),
    eventBus: bus,
    logger: { debug: vi.fn() },
    resolvePrincipal: () => principal,
    isRequestPrincipalCurrent: () => allowed,
    delegateTask: async (input) => {
      try {
        return await delegateTask(input, sessions);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    },
    continueDelegatedTask: (input) => continueDelegatedTask(input, sessions),
    taskRoomWork: {
      holdPublication: (taskId) => conversation.holdPublication(taskId),
      beforeInvocation: (taskId) => conversation.waitForPublication(taskId),
      continued: (taskId) =>
        observe ? conversation.reconcile(taskId) : Promise.resolve(),
      module: work,
      resolveAttachments: (input) => room.resolveAttachments(input),
      authorize,
      resolveContext: async () => brief,
      conversation: (...args) => conversation.conversation(...args),
      readByOthers: () => readers.others,
      onStarted: (task, request) => conversation.started(task, request),
      onRecorded: (...args) => conversation.recorded(...args),
      onReply: (...args) => conversation.reply(...args),
      admitReply: (...args) => conversation.admission(...args),
    },
  });
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(keyedTurnRequest(body)),
    });
  const history = async () => {
    const result = await room.history({ taskId: task.id, request });
    if (result.kind !== 'available') throw new Error(`History ${result.kind}`);
    return result.records;
  };
  const fStarted = (sessionId: string, turnId: string) =>
    new Promise<void>((resolve) => {
      if (
        store
          .listEvents(sessionId)
          .some(
            (event) =>
              event.payload.method === 'turn.started' &&
              event.payload.turnId === turnId,
          )
      )
        resolve();
      else starts.set(`${sessionId}:${turnId}`, resolve);
    });
  return {
    task,
    readers,
    request,
    graph,
    room,
    adapter,
    started: (sessionId: string, turnId: string) => fStarted(sessionId, turnId),
    complete: (sessionId: string, turnId: string, text: string) =>
      new Promise<void>((resolve) => {
        completions.set(`${sessionId}:${turnId}`, resolve);
        adapter.answer(sessionId, turnId, text);
      }),
    post,
    principal,
    warnings,
    sessions,
    store,
    conversation,
    workFile: join(directory, 'work.json'),
    historyOpens,
    holdNextMessageWrite,
    history,
    failures,
    agentCount: async () => {
      const result = await room.liveActivity({ request });
      if (result.kind !== 'available')
        throw new Error('Live activity unavailable');
      return result.projection.participants.filter(
        (p) => p.actor.kind === 'agent',
      ).length;
    },
    browserHistory: async () =>
      parseProjectTaskRoomBrowserHistory(
        await room.history({ taskId: task.id, request, project: true }),
      ),
    brief,
    loseRoom: () => {
      roomAway = true;
    },
    revoke: () => {
      allowed = false;
    },
    revokeDuringResolution: () => {
      revokeAtProjectRead = true;
    },
    close: async () => {
      releaseMessageWrite();
      unsubscribe();
      await Promise.all(publications);
      await room.close();
      await sessions.shutdown();
      store.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    },
  };
}

test.each(['lineage', 'history', 'query', 'stored'] as const)(
  'the %s conversation title comes from the person rather than the appended brief',
  async (surface) => {
    const started = performance.now();
    const phases: Array<{ phase: string; ms: number }> = [];
    const phase = (name: string) => {
      if (phases.length < 16)
        phases.push({
          phase: name,
          ms: Math.round(performance.now() - started),
        });
    };
    onTestFinished(({ task }) => {
      if (task.result?.state === 'fail')
        console.warn(
          'Task room title timeout phases',
          JSON.stringify({ surface, phases }),
        );
    });
    phase('fixture:start');
    const f = await fixture();
    phase('fixture:ready');
    try {
      const title = 'Where should preference state live?';
      phase('delegation:start');
      const response = await f.post('/delegations', {
        prompt: title,
        target: {
          environment: { kind: 'current' },
          agent: 'researcher',
          workspace: { kind: 'project', projectSlug: 'project' },
        },
        taskRoomRequest: {
          taskId: f.task.id,
          taskCreatedAt: f.task.createdAt,
          operationId: 'human-conversation-title',
          context: { version: f.brief.version, digest: f.brief.digest },
        },
      });
      phase('delegation:response');
      expect(response.status, await response.clone().text()).toBe(200);
      const body = await readJson<{ data: TaskRoomWorkOutcome }>(response);
      if (body.data.kind !== 'recorded')
        throw new Error('Request not recorded');
      const sessionId = body.data.record.sessionId;
      phase('turn-start:wait');
      await f.started(sessionId, 'turn-1');
      phase('turn-start:ready');
      const authority = sessionReadAuthorityFromRequest(
        f.principal.id,
        undefined,
        undefined,
      );
      phase(`title:${surface}:read`);
      let actual: string | undefined;
      if (surface === 'lineage')
        actual = (
          await f.sessions.readSessionConversation(sessionId, authority)
        )?.title;
      else if (surface === 'history')
        actual = (await f.sessions.listAllSessionConversations(authority)).find(
          (r) => r.id === sessionId,
        )?.title;
      else if (surface === 'stored')
        actual = f.store.conversationTitle([sessionId]);
      else {
        const result = await f.sessions.sessionQueries.read(
          { type: 'conversation', threadId: sessionId },
          authority,
        );
        if (result.status !== 'found') throw new Error(result.status);
        actual = result.conversation.title;
      }
      phase('title:read-complete');
      expect(actual).toBe(title);
      expect(f.adapter.turns[0].input).toContain('# Task brief: Make the room');
    } finally {
      phase('cleanup:start');
      await f.close();
      phase('cleanup:complete');
    }
  },
);

test('a terminal runtime error publishes the failed room line without another request', async () => {
  const f = await fixture(false);
  try {
    const response = await f.post('/delegations', {
      prompt: 'Inspect the export',
      target: {
        environment: { kind: 'current' },
        agent: 'researcher',
        workspace: { kind: 'project', projectSlug: 'project' },
      },
      taskRoomRequest: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'fails-in-stream',
        context: { version: f.brief.version, digest: f.brief.digest },
      },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await readJson<{ data: TaskRoomWorkOutcome }>(response);
    if (body.data.kind !== 'recorded') throw new Error('Request not recorded');
    const sessionId = body.data.record.sessionId;
    await f.started(sessionId, 'turn-1');
    await f.conversation.reconcile(f.task.id);
    f.adapter.fail(sessionId, 'turn-1');
    let failure: CanonicalRuntimeEvent | undefined;
    await vi.waitFor(() => {
      failure = f.store
        .listEvents(sessionId)
        .find((e) => e.payload.method === 'runtime.error')?.payload;
      expect(failure).toBeDefined();
    });
    if (failure?.method !== 'runtime.error')
      throw new Error('Canonical failure not persisted');
    const reconciliation = vi.spyOn(f.conversation, 'reconcile');
    await f.conversation.observe({
      ...failure,
      provider: 'codex',
      retriable: true,
    });
    expect(reconciliation).not.toHaveBeenCalled();
    await f.conversation.observe(failure);
    await vi.waitFor(async () => {
      expect(
        (await f.history()).filter((r) => r.body.kind === 'live-work-finished'),
      ).toMatchObject([
        { body: { kind: 'live-work-finished', sessionId, outcome: 'failed' } },
      ]);
    });
    expect(await f.agentCount()).toBe(0);
    expect(f.failures, inspect(f.failures)).toEqual([]);
  } finally {
    await f.close();
  }
});

test('room requests start the Task and publish canonical answers and continued turns into one agent thread', async () => {
  const f = await fixture();
  try {
    const note = async (text: string) => {
      const result = await f.room.message({
        taskId: f.task.id,
        request: f.request,
        proposalId: randomUUID(),
        expectedTaskCreatedAt: f.task.createdAt,
        text,
      });
      expect(result.kind).toBe('committed');
    };
    await note('Decision: Friday.\nCheck with support.');
    const created = await f.post('/delegations', {
      prompt: 'Investigate',
      target: {
        environment: { kind: 'current' },
        agent: 'researcher',
        workspace: { kind: 'project', projectSlug: 'project' },
      },
      taskRoomRequest: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'first',
        context: { version: f.brief.version, digest: f.brief.digest },
      },
    });
    expect(created.status, await created.clone().text()).toBe(200);
    const body = await readJson<{ data: TaskRoomWorkOutcome }>(created);
    if (body.data.kind !== 'recorded')
      throw new Error('Request was not recorded');
    const sessionId = body.data.record.sessionId;
    expect(f.failures, inspect(f.failures)).toEqual([]);
    expect(body.data.record.state, JSON.stringify(body)).toBe('dispatched');
    expect(f.adapter.turns[0].input).toContain('# Task brief: Make the room');
    expect(f.adapter.turns[0].input).toContain('Brief shortened to fit');
    expect(f.adapter.turns[0].input).toContain(
      '> Decision: Friday.\n> Check with support.',
    );
    expect(body.data.record).not.toHaveProperty('throughSeq');
    expect(
      f.store.readProjectTaskRoomExecutionBinding(sessionId),
    ).toMatchObject({
      projectId: 'project',
      taskId: f.task.id,
    });
    expect(f.adapter.turns[0].input).not.toContain('"documentRevision"');
    await vi.waitFor(() =>
      expect(f.graph.readTaskView(f.task.id)?.status).toBe('in_progress'),
    );
    await vi.waitFor(async () =>
      expect(
        (await f.history()).filter(
          (record) => record.correlationId === 'room-status',
        ),
      ).toMatchObject([
        { body: { kind: 'human-message', text: 'Status → In progress' } },
      ]),
    );
    f.adapter.answer(
      sessionId,
      'turn-1',
      '**First answer** from the real event writer.',
    );
    await vi.waitFor(async () =>
      expect(
        (await f.history()).filter(
          (record) => record.correlationId === `room-answer:${sessionId}`,
        ),
      ).toMatchObject([
        {
          principal: { kind: 'agent', agentId: 'researcher' },
          causationId: 'turn-1',
          body: {
            kind: 'human-message',
            text: '**First answer** from the real event writer.',
          },
        },
      ]),
    );
    const projected = await f.browserHistory();
    expect(projected).toMatchObject({
      kind: 'available',
      records: expect.arrayContaining([
        expect.objectContaining({
          actor: expect.objectContaining({
            kind: 'agent',
            label: 'researcher',
          }),
          occurredAt: expect.any(String),
          execution: {
            sessionId,
            turnId: 'turn-1',
            runId: `orchestration:claude:${encodeURIComponent(sessionId)}`,
          },
        }),
        expect.objectContaining({
          actor: expect.objectContaining({ kind: 'human', label: 'Alice' }),
        }),
      ]),
    });
    await note('Update: Monday instead.');
    const reply = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Please refine it',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'reply-1',
      },
    });
    expect(reply.status, await reply.clone().text()).toBe(200);
    expect(f.adapter.turns).toHaveLength(2);
    expect(f.adapter.turns[1].threadId).toBe(sessionId);
    expect(f.adapter.turns[1].input).toContain('Please refine it');
    expect(f.adapter.turns[1].input).toContain('> Update: Monday instead.');
    for (const repeated of [
      '# Task brief:',
      'Decision: Friday.',
      'Investigate',
      'First answer',
      'Status →',
    ])
      expect(f.adapter.turns[1].input).not.toContain(repeated);
    await f.started(sessionId, 'turn-2');
    const continued = await f.sessions.readSession(
      sessionId,
      INTERNAL_SESSION_READ_SCOPE,
    );
    expect(
      continued?.events.find(
        (event) => event.method === 'turn.started' && event.turnId === 'turn-2',
      ),
    ).toMatchObject({
      principal: f.principal,
      clientTurnId: expect.stringMatching(/^room-reply:[0-9a-f-]{36}$/),
    });
    await vi.waitFor(async () => expect(await f.agentCount()).toBe(1));
    f.adapter.answer(
      sessionId,
      'turn-2',
      `Refined answer. ${'Useful detail. '.repeat(900)}`,
    );
    await vi.waitFor(async () =>
      expect(
        (await f.history()).filter(
          (record) => record.correlationId === `room-answer:${sessionId}`,
        ),
      ).toHaveLength(2),
    );
    expect(
      (await f.history()).find(
        (record) => record.correlationId === `room-thread:${sessionId}`,
      ),
    ).toMatchObject({ body: { text: 'Please refine it' } });
    const continuedAnswer = (await f.history()).find(
      (record) => record.causationId === 'turn-2',
    );
    expect(continuedAnswer?.body).toMatchObject({
      kind: 'human-message',
      text: expect.stringContaining('Answer shortened for the room'),
    });
    if (continuedAnswer?.body.kind !== 'human-message')
      throw new Error('Missing continued answer');
    expect(continuedAnswer.body.text.length).toBe(8 * 1024);
    expect(f.adapter.sessions.size).toBe(1);
    await f.room.reconcileAgentLifecycles([f.task.id]);
    expect(
      (await f.history()).filter(
        (record) => record.correlationId === `room-answer:${sessionId}`,
      ),
    ).toHaveLength(2);
    await vi.waitFor(async () => expect(await f.agentCount()).toBe(0));
    const privateReply = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Private dock follow-up',
    });
    expect(privateReply.status, await privateReply.clone().text()).toBe(200);
    expect(f.adapter.turns).toHaveLength(3);
    f.adapter.answer(
      sessionId,
      'turn-3',
      'This private dock answer must stay private',
    );
    await vi.waitFor(async () => {
      const detail = await f.sessions.readSession(
        sessionId,
        INTERNAL_SESSION_READ_SCOPE,
      );
      expect(
        detail?.events.some(
          (event) =>
            event.method === 'turn.completed' && event.turnId === 'turn-3',
        ),
      ).toBe(true);
    });
    await f.conversation.reconcile(f.task.id);
    expect(JSON.stringify(await f.history())).not.toContain(
      'This private dock answer must stay private',
    );
    const shared = await f.room.sharedHistory({
      taskId: f.task.id,
      request: new Request('http://station'),
      current: async () => true,
    });
    expect(JSON.stringify(shared)).not.toContain('Alice');
    expect(JSON.stringify(shared)).not.toContain('Please refine it');
    expect(JSON.stringify(shared)).not.toContain('Status →');
    f.revokeDuringResolution();
    const duringResolution = await f.post(
      `/delegations/${sessionId}/continue`,
      {
        message: 'Should never reach the provider',
        taskRoomReply: {
          taskId: f.task.id,
          taskCreatedAt: f.task.createdAt,
          operationId: 'revoked-at-effect',
          attachBrief: false,
        },
      },
    );
    expect(duringResolution.status).not.toBe(200);
    expect(f.adapter.turns).toHaveLength(3);
    f.revoke();
    const forbidden = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Unauthorized',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'reply-forbidden',
      },
    });
    expect(forbidden.status).toBe(403);
    expect(f.adapter.turns).toHaveLength(3);
    expect(f.failures, inspect(f.failures)).toEqual([]);
  } finally {
    await f.close();
  }
});

test('Task title edits persist for the exact incarnation; room start accepts Ready and preserves later human statuses', async () => {
  const directory = makeTempDir('task-room-title-');
  const graph = new TaskGraphService(directory, {
    resolveProjectWorkspace: async () => directory,
  });
  const task = await graph.createTask({
    projectId: 'project',
    title: 'Original',
  });
  await graph.updateTaskTitle(task.id, 'Revised', task.createdAt);
  const reopened = new TaskGraphService(directory, {
    resolveProjectWorkspace: async () => directory,
  });
  expect(reopened.readTaskView(task.id)?.title).toBe('Revised');
  await expect(
    graph.updateTaskTitle(
      task.id,
      'Wrong incarnation',
      '2026-01-01T00:00:00.000Z',
    ),
  ).rejects.toThrow('Task not found');
  await graph.updateTaskStatus(task.id, 'ready');
  expect(await graph.startTaskRoomWork(task.id, task.createdAt)).toMatchObject({
    changed: true,
    task: { status: 'in_progress' },
  });
  await graph.updateTaskStatus(task.id, 'blocked');
  expect(await graph.startTaskRoomWork(task.id, task.createdAt)).toMatchObject({
    changed: false,
    task: { status: 'blocked' },
  });
});

test('a request the shared history could not take still moves its Task to In progress', async () => {
  const f = await fixture();
  try {
    vi.spyOn(f.room, 'message').mockRejectedValueOnce(
      new Error('database is locked'),
    );
    await requestAgent(f);
    expect(f.graph.readTaskView(f.task.id)?.status).toBe('in_progress');
    expect(f.adapter.turns).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test('a room that cannot be reached right after the start still leaves its Task In progress', async () => {
  const f = await fixture();
  try {
    // The store of the shared history stops answering once the agent runs.
    const send = f.adapter.sendTurn.bind(f.adapter);
    vi.spyOn(f.adapter, 'sendTurn').mockImplementation(async (...args) => {
      const turn = await send(...args);
      f.loseRoom();
      return turn;
    });
    const response = await f.post('/delegations', {
      prompt: 'Investigate',
      target: {
        environment: { kind: 'current' },
        agent: 'researcher',
        workspace: { kind: 'project', projectSlug: 'project' },
      },
      taskRoomRequest: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'request',
      },
    });
    await response.text();
    expect(f.adapter.turns).toHaveLength(1);
    expect(f.graph.readTaskView(f.task.id)?.status).toBe('in_progress');
  } finally {
    await f.close();
  }
});

async function requestAgent(
  f: Awaited<ReturnType<typeof fixture>>,
  operationId = 'request',
) {
  const before = f.adapter.turns.length;
  const response = await f.post('/delegations', {
    prompt: 'Investigate',
    target: {
      environment: { kind: 'current' },
      agent: 'researcher',
      workspace: { kind: 'project', projectSlug: 'project' },
    },
    taskRoomRequest: {
      taskId: f.task.id,
      taskCreatedAt: f.task.createdAt,
      operationId,
    },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await readJson<{ data: TaskRoomWorkOutcome }>(response);
  if (body.data.kind !== 'recorded') throw new Error('Missing request record');
  expect(body.data.record.state, inspect(f.failures)).toBe('dispatched');
  expect(f.adapter.turns).toHaveLength(before + 1);
  await vi.waitFor(() =>
    expect(f.graph.readTaskView(f.task.id)?.status).toBe('in_progress'),
  );
  await f.conversation.waitForPublication(f.task.id);
  return body.data.record.sessionId;
}

test('an exact raw Session with a successor refuses a room reply with 403 before posting or invoking a turn', async () => {
  const f = await fixture();
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Initial answer');
    await f.conversation.reconcile(f.task.id);
    expect(
      (await f.history()).some((record) => record.causationId === 'turn-1'),
      inspect(f.failures),
    ).toBe(true);
    const root = f.store.conversationForSession(sessionId)!;
    const started = f.store
      .listEvents(sessionId)
      .find((event) => event.payload.method === 'session.started');
    const binding =
      started?.payload.method === 'session.started'
        ? started.payload.metadata
        : undefined;
    expect(binding).toMatchObject({
      environmentId: 'current',
      targetId: 'researcher',
    });
    if (!binding || typeof binding.environmentId !== 'string')
      throw new Error(
        'The predecessor must have a verified Environment binding.',
      );
    f.store.reserveNextConversationSession({
      conversationId: root.conversationId,
      predecessorSessionId: sessionId,
      proposedSessionId: 'successor',
      createdAt: new Date().toISOString(),
    });
    await f.sessions.dispatch(
      {
        type: 'startSession',
        input: {
          provider: 'claude',
          threadId: 'successor',
          cwd: f.adapter.sessions.get(sessionId)!.cwd,
          metadata: { ...binding, userId: f.principal.id },
        },
      },
      { userId: f.principal.id },
      {
        conversationIdentity: {
          conversationId: root.conversationId,
          environmentId: binding.environmentId,
        },
      },
    );
    await vi.waitFor(async () =>
      expect(
        await f.sessions.readSession(
          'successor',
          sessionReadAuthorityFromRequest(f.principal.id, undefined, undefined),
        ),
      ).not.toBeNull(),
    );
    await expect(
      f.conversation.admission(
        {
          taskId: f.task.id,
          taskCreatedAt: f.task.createdAt,
          sessionId,
          operationId: 'successor-admission',
        },
        new Request('http://station'),
        f.principal,
      ),
    ).rejects.toThrow('Task authority or agent Session changed');
    const response = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Refused successor reply',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'successor-reply',
        attachBrief: false,
      },
    });
    expect(response.status, await response.clone().text()).toBe(403);
    expect(f.adapter.turns).toHaveLength(1);
    expect(JSON.stringify(await f.history())).not.toContain(
      'Refused successor reply',
    );
    // The continuation command also enforces the exact raw identity, independently of route admission.
    await expect(
      continueDelegatedTask(
        {
          taskId: sessionId,
          message: 'Refused direct continuation',
          userId: f.principal.id,
          principal: f.principal,
          taskRoomInvocationAdmission: {
            expectedSessionId: sessionId,
            roomBinding: { taskId: f.task.id, projectId: 'project' },
            recheck: async () => {},
          },
        },
        f.sessions,
      ),
    ).rejects.toThrow(/room reply.*Session/);
    expect(f.adapter.turns).toHaveLength(1);
    await continueDelegatedTask(
      {
        taskId: sessionId,
        message: 'Private follow-up reaches the owned successor',
        userId: f.principal.id,
        principal: f.principal,
      },
      f.sessions,
    );
    expect(f.adapter.turns).toHaveLength(2);
    expect(f.adapter.turns[1].threadId).toBe('successor');
  } finally {
    await f.close();
  }
});

test('a thread that began while only its owner could read does not go on once the Task is shared', async () => {
  const f = await fixture();
  const reply = (sessionId: string, operationId: string) =>
    f.post(`/delegations/${sessionId}/continue`, {
      message: 'And now?',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId,
        attachBrief: false,
      },
    });
  try {
    const alone = await requestAgent(f);
    await f.complete(alone, 'turn-1', 'Initial answer');
    await f.conversation.reconcile(f.task.id);
    expect(f.sessions.readByOthers(alone)).toBe(false);

    f.readers.others = true;
    expect(
      await f.conversation.conversation(f.task.id, f.request, f.principal),
    ).toBeUndefined();
    const refused = await reply(alone, 'reply-after-sharing');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error:
        'This agent thread can’t go on. Ask the agent again as a new question.',
    });
    expect(f.adapter.turns).toHaveLength(1);

    // A new question starts a session that never held what is private.
    const shared = await requestAgent(f, 'after-sharing');
    expect(f.sessions.readByOthers(shared)).toBe(true);
    await f.complete(shared, 'turn-2', 'Second answer');
    await f.conversation.reconcile(f.task.id);
    const goesOn = await reply(shared, 'reply-in-the-new-one');
    expect(goesOn.status, await goesOn.clone().text()).toBeLessThan(300);
  } finally {
    await f.close();
  }
});

test('a continuation failure after admission posts no human reply', async () => {
  const f = await fixture();
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Initial answer');
    await f.conversation.reconcile(f.task.id);
    expect(
      (await f.history()).some((record) => record.causationId === 'turn-1'),
      inspect(f.failures),
    ).toBe(true);
    const send = vi
      .spyOn(f.adapter, 'sendTurn')
      .mockRejectedValueOnce(new Error('Controlled provider refusal'));
    const response = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Failed delivery',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'failed-delivery',
        attachBrief: false,
      },
    });
    expect(response.status).not.toBe(200);
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.stringify(await f.history())).not.toContain('Failed delivery');
  } finally {
    await f.close();
  }
});

test.each([false, true])(
  'the same reply starts no second turn after the room changes (context %s)',
  async (attachBrief) => {
    const f = await fixture();
    try {
      const sessionId = await requestAgent(f);
      await f.complete(sessionId, 'turn-1', 'Initial answer');
      await f.conversation.reconcile(f.task.id);
      vi.spyOn(f.conversation, 'reply').mockRejectedValueOnce(
        new Error('Controlled history failure'),
      );
      const send = async (message: string) => {
        const response = await f.post(`/delegations/${sessionId}/continue`, {
          message,
          taskRoomReply: {
            taskId: f.task.id,
            taskCreatedAt: f.task.createdAt,
            operationId: 'reply-again',
            attachBrief,
          },
        });
        return { status: response.status, body: await readJson(response) };
      };
      const delivery = async () =>
        (
          (await send('And on Sunday?')).body as {
            data: { taskRoomReplyDelivery: string };
          }
        ).data.taskRoomReplyDelivery;
      const lines = async () =>
        (await f.history()).filter(
          (record) => record.correlationId === `room-thread:${sessionId}`,
        );
      expect(await delivery()).toBe('unpublished');
      expect(await lines()).toHaveLength(0);
      expect(
        (
          await f.room.message({
            taskId: f.task.id,
            request: f.request,
            proposalId: randomUUID(),
            expectedTaskCreatedAt: f.task.createdAt,
            text: 'A note after the first attempt',
          })
        ).kind,
      ).toBe('committed');
      expect(f.adapter.turns[1].input.includes('# Task brief:')).toBe(
        attachBrief,
      );
      // Posted now, and still the same reply however often it is repeated.
      expect(await delivery()).toBe('posted');
      expect(await delivery()).toBe('posted');
      expect(await lines()).toHaveLength(1);
      expect(f.adapter.turns).toHaveLength(2);
      // The same number with another text is a different reply.
      expect(await send('And on Monday?')).toMatchObject({
        status: 409,
        body: { success: false, code: 'client_turn_input_conflict' },
      });
      expect(f.adapter.turns).toHaveLength(2);
      expect(await lines()).toHaveLength(1);
    } finally {
      vi.restoreAllMocks();
      await f.close();
    }
  },
);

test('a continued provider turn remains acknowledged when posting its human reply fails', async () => {
  const f = await fixture();
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Initial answer');
    await f.conversation.reconcile(f.task.id);
    vi.spyOn(f.conversation, 'reply').mockRejectedValueOnce(
      new Error('Controlled history failure'),
    );
    const response = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Accepted but unposted',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'unposted-reply',
        attachBrief: false,
      },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await readJson(response)).toMatchObject({
      data: { taskRoomReplyDelivery: 'unpublished', sessionId },
    });
    expect(f.adapter.turns).toHaveLength(2);
    expect(JSON.stringify(await f.history())).not.toContain(
      'Accepted but unposted',
    );
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});

test.each(['initial', 'reply'] as const)(
  'a fast %s completion before human history publication preserves prompt-before-answer order',
  async (kind) => {
    const f = await fixture();
    const fastCompletions: Promise<void>[] = [];
    try {
      let sessionId: string | undefined;
      if (kind === 'reply') {
        sessionId = await requestAgent(f);
        await f.complete(sessionId, 'turn-1', 'Initial answer');
        await f.conversation.reconcile(f.task.id);
      }
      const send = f.adapter.sendTurn.bind(f.adapter);
      vi.spyOn(f.adapter, 'sendTurn').mockImplementation(async (input) => {
        const turn = await send(input);
        fastCompletions.push(
          f
            .started(input.threadId, turn.turnId)
            .then(() =>
              f.complete(
                input.threadId,
                turn.turnId,
                'Immediate canonical answer',
              ),
            ),
        );
        return turn;
      });
      if (kind === 'initial') {
        const recorded = f.conversation.recorded.bind(f.conversation);
        vi.spyOn(f.conversation, 'recorded').mockImplementation(
          async (...args) => {
            await Promise.all(fastCompletions);
            return recorded(...args);
          },
        );
        sessionId = await requestAgent(f);
      } else {
        const reply = f.conversation.reply.bind(f.conversation);
        vi.spyOn(f.conversation, 'reply').mockImplementation(
          async (...args) => {
            await Promise.all(fastCompletions);
            return reply(...args);
          },
        );
        const response = await f.post(`/delegations/${sessionId}/continue`, {
          message: 'Fast reply prompt',
          taskRoomReply: {
            taskId: f.task.id,
            taskCreatedAt: f.task.createdAt,
            operationId: 'fast-reply',
            attachBrief: false,
          },
        });
        expect(response.status, await response.clone().text()).toBe(200);
      }
      await Promise.all(fastCompletions);
      await f.conversation.reconcile(f.task.id);
      const records = await f.history();
      const prompt = records.find((record) =>
        kind === 'reply'
          ? record.correlationId === `room-thread:${sessionId}`
          : record.body.kind === 'human-message' &&
            record.body.text === '**@researcher** Investigate',
      );
      const answer = records.find(
        (record) =>
          record.body.kind === 'human-message' &&
          record.body.text === 'Immediate canonical answer',
      );
      expect(prompt).toBeDefined();
      expect(answer, inspect(f.failures)).toBeDefined();
      expect(prompt!.envelope.seq).toBeLessThan(answer!.envelope.seq);
    } finally {
      vi.restoreAllMocks();
      await f.close();
    }
  },
);

test('an agent that answers at once, while the request is still being posted, is never reported as failed', async () => {
  const f = await fixture();
  const send = f.adapter.sendTurn.bind(f.adapter);
  vi.spyOn(f.adapter, 'sendTurn').mockImplementation(async (input) => {
    const turn = await send(input);
    // The whole answer is there before the start even returns.
    f.adapter.answer(input.threadId, turn.turnId, 'Instant answer');
    return turn;
  });
  // The request's own message waits for its permission meanwhile.
  const post = f.holdNextMessageWrite();
  let longest = 0;
  let last = performance.now();
  const pulse = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 20);
  try {
    const asked = requestAgent(f);
    asked.catch(() => {});
    await post.entered;
    await vi.waitFor(() =>
      expect(
        f.sessions
          .listActiveTurnThreadIds()
          .filter((id) => id.startsWith('task:')),
      ).toEqual([]),
    );
    post.release();
    const sessionId = await asked;
    await f.conversation.reconcile(f.task.id);
    expect(
      f.store
        .listEvents(sessionId)
        .some((event) => event.payload.method === 'turn.completed'),
    ).toBe(true);
    const records = await f.history();
    const position = (text: string) =>
      records.findIndex(
        ({ body }) => body.kind === 'human-message' && body.text === text,
      );
    expect(position('**@researcher** Investigate')).toBeGreaterThan(-1);
    expect(position('Instant answer')).toBeGreaterThan(
      position('**@researcher** Investigate'),
    );
    expect(JSON.stringify(records)).not.toContain('"failed"');
    expect(inspect(f.warnings.mock.calls, { depth: 6 })).not.toMatch(
      /database is locked/,
    );
    // Nobody else had to wait for it.
    expect(longest).toBeLessThan(2_000);
  } finally {
    clearInterval(pulse);
    post.release();
    vi.restoreAllMocks();
    await f.close();
  }
}, 20_000);

test.each([undefined, 'room-reply:forged-dock-send'])(
  'the second turn from the private dock stays private, including a forged room tag (%s)',
  async (clientTurnId) => {
    const f = await fixture();
    try {
      const sessionId = await requestAgent(f);
      await f.complete(sessionId, 'turn-1', 'Public initial answer');
      await f.conversation.reconcile(f.task.id);
      await f.sessions.dispatch({
        type: 'sendTurn',
        input: {
          threadId: sessionId,
          input: 'Private dock send',
          ...(clientTurnId ? { clientTurnId } : {}),
        },
      });
      await f.started(sessionId, 'turn-2');
      await f.complete(sessionId, 'turn-2', 'Private second-turn answer');
      await f.conversation.reconcile(f.task.id);
      const detail = await f.sessions.readSession(
        sessionId,
        INTERNAL_SESSION_READ_SCOPE,
      );
      expect(detail?.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: 'turn.started',
            turnId: 'turn-2',
            ...(clientTurnId ? { clientTurnId } : {}),
          }),
        ]),
      );
      const history = await f.history();
      expect(
        history.filter(
          (entry) => entry.correlationId === `room-answer:${sessionId}`,
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(history)).toContain('Public initial answer');
      expect(JSON.stringify(history)).not.toContain(
        'Private second-turn answer',
      );
      expect(f.failures, inspect(f.failures)).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

test('one publication pass opens history once for several pending answers and skips already published answers', async () => {
  const f = await fixture(false);
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'First pending answer');
    const response = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Second request',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'second-pending',
        attachBrief: false,
      },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    await f.conversation.waitForPublication(f.task.id);
    const longAnswer = '🧪"\\\n'.repeat(3000);
    await f.complete(sessionId, 'turn-2', longAnswer);
    const answers = await f.conversation.answers({
      sessionId,
      ownerOperatorId: f.principal.id,
    });
    expect(answers).toHaveLength(2);
    f.historyOpens.mockClear();
    await f.room.publishAgentAnswers(f.task.id, sessionId);
    const published = (await f.history()).filter(
      (entry) => entry.correlationId === `room-answer:${sessionId}`,
    );
    expect(published).toHaveLength(2);
    const answer = published.find((entry) => entry.causationId === 'turn-2');
    if (answer?.body.kind !== 'human-message')
      throw new Error('Missing Unicode answer');
    const notice =
      '\n\n_Answer shortened for the room. Open full run for the complete answer._';
    expect(answer.body.text.endsWith(notice)).toBe(true);
    const prefix = answer.body.text.slice(0, -notice.length);
    expect(longAnswer.startsWith(prefix)).toBe(true);
    expect(/[\uD800-\uDFFF]/u.test(prefix)).toBe(false);
    expect(answer.body.text.length).toBeLessThanOrEqual(
      PROJECT_TASK_ROOM_LIMITS.stringBytes,
    );
    expect(Buffer.byteLength(answer.body.text, 'utf8')).toBeLessThanOrEqual(
      PROJECT_TASK_ROOM_LIMITS.stringBytes,
    );
    expect(Buffer.byteLength(JSON.stringify(answer.body))).toBeLessThanOrEqual(
      PROJECT_TASK_ROOM_LIMITS.bodyBytes,
    );
    const next = Array.from(longAnswer)[Array.from(prefix).length];
    const extended = prefix + next + notice;
    expect(
      extended.length > PROJECT_TASK_ROOM_LIMITS.stringBytes ||
        Buffer.byteLength(extended, 'utf8') >
          PROJECT_TASK_ROOM_LIMITS.stringBytes ||
        Buffer.byteLength(
          JSON.stringify({ kind: 'human-message', text: extended }),
        ) > PROJECT_TASK_ROOM_LIMITS.bodyBytes,
    ).toBe(true);

    expect(f.historyOpens).toHaveBeenCalledTimes(1);
    f.historyOpens.mockClear();
    await f.room.publishAgentAnswers(f.task.id, sessionId);
    expect(f.historyOpens).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test('publication holds expire and an expired release cannot release a newer hold', async () => {
  const f = await fixture(false);
  const reconcile = vi
    .spyOn(f.room, 'reconcileAgentLifecycles')
    .mockResolvedValue(undefined);
  let expiredRelease = () => {};
  let release = () => {};
  let pending = Promise.resolve();
  try {
    vi.useFakeTimers();
    expiredRelease = f.conversation.holdPublication(f.task.id);
    pending = f.conversation.reconcile(f.task.id);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(reconcile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reconcile).toHaveBeenCalledOnce();
    await pending;
    release = f.conversation.holdPublication(f.task.id);
    const next = f.conversation.reconcile(f.task.id);
    expiredRelease();
    await vi.advanceTimersByTimeAsync(0);
    expect(reconcile).toHaveBeenCalledOnce();
    release();
    await next;
    expect(reconcile).toHaveBeenCalledTimes(2);
  } finally {
    expiredRelease();
    release();
    await pending;
    vi.useRealTimers();
    reconcile.mockRestore();
    await f.close();
  }
});

test('an unavailable completed answer stays blocked while other Sessions recover, then publishes once on retry', async () => {
  const f = await fixture(false);
  try {
    const unavailableSession = await requestAgent(f);
    await f.complete(unavailableSession, 'turn-1', 'Deferred canonical answer');
    const response = await f.post('/delegations', {
      prompt: 'Independent investigation',
      target: {
        environment: { kind: 'current' },
        agent: 'researcher',
        workspace: { kind: 'project', projectSlug: 'project' },
      },
      taskRoomRequest: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'independent-request',
      },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await readJson<{ data: TaskRoomWorkOutcome }>(response);
    if (body.data.kind !== 'recorded')
      throw new Error('Missing second request');
    const healthySession = body.data.record.sessionId;
    expect(healthySession).not.toBe(unavailableSession);
    await f.complete(healthySession, 'turn-2', 'Independent canonical answer');
    const read = f.sessions.sessionQueries.readAssistantTurn.bind(
      f.sessions.sessionQueries,
    );
    const projection = vi
      .spyOn(f.sessions.sessionQueries, 'readAssistantTurn')
      .mockImplementation((query, authority) =>
        query.threadId === unavailableSession
          ? Promise.resolve({ status: 'unavailable' as const })
          : read(query, authority),
      );

    await f.room.reconcileAgentLifecycles([f.task.id]);
    expect(JSON.stringify(await f.history())).toContain(
      'Independent canonical answer',
    );
    expect(JSON.stringify(await f.history())).not.toContain(
      'Deferred canonical answer',
    );
    expect(
      await f.room.liveActivity({
        request: new Request('http://station.test'),
      }),
    ).toMatchObject({
      kind: 'available',
      projection: {
        participants: [
          expect.objectContaining({
            work: expect.objectContaining({
              sessionId: unavailableSession,
              workState: 'blocked',
              workName: "Answer couldn't be posted",
            }),
          }),
        ],
      },
    });
    projection.mockRestore();
    await f.room.reconcileAgentLifecycles([f.task.id]);
    await f.room.reconcileAgentLifecycles([f.task.id]);
    const answers = (await f.history()).filter(
      (entry) => entry.correlationId === `room-answer:${unavailableSession}`,
    );
    expect(answers).toHaveLength(1);
    expect(JSON.stringify(answers)).toContain('Deferred canonical answer');
    expect(await f.agentCount()).toBe(0);
    expect(f.adapter.turns).toHaveLength(2);
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});

test('a delivered answer becoming unreadable neither blocks its thread nor hides a later reply', async () => {
  const f = await fixture(false);
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Delivered answer');
    await f.conversation.reconcile(f.task.id);
    const answers = async () =>
      (await f.history())
        .filter((entry) => entry.correlationId === `room-answer:${sessionId}`)
        .map((entry) => entry.causationId);
    expect(await answers()).toEqual(['turn-1']);

    const queries = f.sessions.sessionQueries;
    const read = queries.readAssistantTurn.bind(queries);
    vi.spyOn(queries, 'readAssistantTurn').mockImplementation(
      (query, authority) =>
        query.turnId === 'turn-1'
          ? Promise.resolve({ status: 'unavailable' as const })
          : read(query, authority),
    );
    await f.conversation.reconcile(f.task.id);
    expect.soft(await f.agentCount()).toBe(0);

    const reply = await f.post(`/delegations/${sessionId}/continue`, {
      message: 'Follow up',
      taskRoomReply: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'follow-up',
      },
    });
    expect(reply.status, await reply.clone().text()).toBe(200);
    await f.complete(sessionId, 'turn-2', 'Follow-up answer');
    await f.conversation.reconcile(f.task.id);
    await f.conversation.reconcile(f.task.id);
    expect(await answers()).toEqual(['turn-1', 'turn-2']);
    expect(await f.agentCount()).toBe(0);
    expect(f.adapter.turns).toHaveLength(2);
  } finally {
    vi.restoreAllMocks();
    await f.close();
  }
});

test('canonical initial answers remain readable without a reply journal, while corrupt journals fail closed', async () => {
  const f = await fixture(false);
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Initial canonical answer');
    const requests = f.workFile.replace(/\.json$/, '');
    const [journal] = await readdir(requests);
    await rm(join(requests, journal));
    const input = { sessionId, ownerOperatorId: f.principal.id };
    await expect(f.conversation.answers(input)).resolves.toMatchObject([
      { turnId: 'turn-1', text: 'Initial canonical answer' },
    ]);
    await writeFile(join(requests, journal), '{corrupt');
    await expect(f.conversation.answers(input)).rejects.toThrow();
  } finally {
    await f.close();
  }
});

test('Task images reach the provider on requests and same-session replies and remain visible in room history', async () => {
  const f = await fixture();
  try {
    const image = {
      kind: 'image' as const,
      name: 'screen.png',
      mimeType: 'image/png' as const,
      size: 8,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    };
    const attachments = await f.room.storeAttachments({
      taskId: f.task.id,
      taskCreatedAt: f.task.createdAt,
      request: new Request('http://station.test'),
      attachments: [image],
    });
    if (!attachments) throw new Error('Upload refused');
    const body = {
      prompt: 'Inspect this screenshot',
      target: {
        environment: { kind: 'current' },
        agent: 'researcher',
        workspace: { kind: 'project', projectSlug: 'project' },
      },
      taskRoomRequest: {
        taskId: f.task.id,
        taskCreatedAt: f.task.createdAt,
        operationId: 'image-request',
        attachments,
      },
    };
    const unavailable = await f.post('/delegations', {
      ...body,
      taskRoomRequest: {
        ...body.taskRoomRequest,
        attachments: [
          { ...attachments[0], id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
        ],
      },
    });
    expect(unavailable.status).toBe(409);
    expect(await unavailable.json()).toMatchObject({
      success: false,
      code: 'task_room_attachments_unavailable',
    });
    expect(f.adapter.turns).toHaveLength(0);
    const response = await f.post('/delegations', body);
    expect(response.status, await response.clone().text()).toBe(200);
    const result = await readJson<{ data: TaskRoomWorkOutcome }>(response);
    if (result.data.kind !== 'recorded')
      throw new Error('Request not recorded');
    expect(result.data.record.state, inspect(f.failures)).toBe('dispatched');
    expect(f.adapter.turns).toHaveLength(1);
    const sessionId = result.data.record.sessionId;
    await f.started(sessionId, 'turn-1');
    expect(f.adapter.turns[0].attachments).toEqual([image]);
    expect(result.data.record.attachments).toEqual(attachments);
    await vi.waitFor(async () =>
      expect(await f.history()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            body: expect.objectContaining({ attachments }),
          }),
        ]),
      ),
    );
    const changed = await f.room.storeAttachments({
      taskId: f.task.id,
      taskCreatedAt: f.task.createdAt,
      request: new Request('http://station.test'),
      attachments: [{ ...image, name: 'other.png' }],
    });
    expect(
      (
        await f.post('/delegations', {
          ...body,
          taskRoomRequest: { ...body.taskRoomRequest, attachments: changed },
        })
      ).status,
    ).toBe(409);
    expect(f.adapter.turns).toHaveLength(1);
    await f.complete(sessionId, 'turn-1', 'I see the screenshot.');
    const reply = await f.post(
      `/delegations/${encodeURIComponent(sessionId)}/continue`,
      {
        message: 'Look again',
        taskRoomReply: {
          taskId: f.task.id,
          taskCreatedAt: f.task.createdAt,
          operationId: 'image-reply',
          attachBrief: false,
          attachments,
        },
      },
    );
    expect(reply.status, await reply.clone().text()).toBe(200);
    await f.started(sessionId, 'turn-2');
    expect(f.adapter.turns[1]).toMatchObject({
      threadId: sessionId,
      attachments: [image],
    });
    await vi.waitFor(async () =>
      expect(await f.history()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            body: { kind: 'human-message', text: 'Look again', attachments },
          }),
        ]),
      ),
    );
    await rm(join(dirname(f.workFile), 'assets', 'blobs'), { recursive: true });
    const replay = await f.post('/delegations', {
      ...body,
      taskRoomRequest: {
        ...body.taskRoomRequest,
        attachments: attachments.map(({ id, kind, name, mimeType, size }) => ({
          size,
          mimeType,
          name,
          kind,
          id,
        })),
      },
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      data: { kind: 'recorded', replayed: true, record: { sessionId } },
    });
    expect(f.adapter.turns).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('unavailable reply attachments release publication before the hold expires', async () => {
  const f = await fixture(false);
  const reconcile = vi
    .spyOn(f.room, 'reconcileAgentLifecycles')
    .mockResolvedValue(undefined);
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Ready for another image');
    const response = await f.post(
      `/delegations/${encodeURIComponent(sessionId)}/continue`,
      {
        message: 'Missing screenshot',
        taskRoomReply: {
          taskId: f.task.id,
          taskCreatedAt: f.task.createdAt,
          operationId: 'missing-image-reply',
          attachBrief: false,
          attachments: [
            {
              id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
              kind: 'image',
              name: 'missing.png',
              mimeType: 'image/png',
              size: 8,
            },
          ],
        },
      },
    );
    expect(response.ok).toBe(false);
    reconcile.mockClear();
    let reconciled = false;
    const pending = f.conversation.reconcile(f.task.id).then(() => {
      reconciled = true;
    });
    await vi.waitFor(() => expect(reconciled).toBe(true), { timeout: 1000 });
    await pending;
    expect(reconcile).toHaveBeenCalled();
    expect(f.adapter.turns).toHaveLength(1);
  } finally {
    reconcile.mockRestore();
    await f.close();
  }
});

test('an image reply remains durably posted when its room write overlaps provider turn-start publication', async () => {
  const f = await fixture();
  let releaseWrite = () => {};
  let deliverStart: (() => boolean) | undefined;
  let pending: Promise<Response> | undefined;
  const push = f.adapter.events.push.bind(f.adapter.events);
  const events = vi.spyOn(f.adapter.events, 'push');
  try {
    const sessionId = await requestAgent(f);
    await f.complete(sessionId, 'turn-1', 'Initial answer');
    await f.conversation.reconcile(f.task.id);
    const image = {
      kind: 'image' as const,
      name: 'screen.png',
      mimeType: 'image/png' as const,
      size: 8,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    };
    const attachments = await f.room.storeAttachments({
      taskId: f.task.id,
      taskCreatedAt: f.task.createdAt,
      request: new Request('http://station.test'),
      attachments: [image],
    });
    if (!attachments) throw Error('Image binding prerequisite');
    const commit = f.holdNextMessageWrite();
    releaseWrite = commit.release;
    events.mockImplementation((event) => {
      if (event.method === 'turn.started' && event.turnId === 'turn-2')
        deliverStart = () => push(event);
      else return push(event);
      return true;
    });
    pending = Promise.resolve(
      f.post(`/delegations/${sessionId}/continue`, {
        message: 'Look again',
        taskRoomReply: {
          taskId: f.task.id,
          taskCreatedAt: f.task.createdAt,
          operationId: 'overlapping-image-reply',
          attachBrief: false,
          attachments,
        },
      }),
    );
    await commit.entered;
    if (!deliverStart) throw Error('Provider start prerequisite');
    deliverStart();
    deliverStart = undefined;
    // The room write still waits for its permission, and must not hold the
    // database meanwhile: the turn's start is stored before it is released.
    await f.started(sessionId, 'turn-2');
    commit.release();
    const response = await pending;
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      data: { taskRoomReplyDelivery: 'posted' },
    });
    expect(f.adapter.turns[1]?.attachments).toEqual([image]);
    expect(await f.history()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          body: { kind: 'human-message', text: 'Look again', attachments },
        }),
      ]),
    );
  } finally {
    releaseWrite();
    deliverStart?.();
    await pending?.catch(() => {});
    events.mockRestore();
    await f.close();
  }
}, 20_000);
