/**
 * #3851 review F5: what a server restart would stop is every session with an
 * active turn, ephemeral ones included, which the session read model leaves
 * out. Real EventStore and OrchestrationService.
 */
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  INTERNAL_SESSION_READ_SCOPE,
  sessionReadAuthorityFromRequest,
} from '@kontourai/station-contracts/tenancy';
import { afterEach, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

const makeTempDir = trackTempDirs();
const stores: EventStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function seed(
  store: EventStore,
  threadId: string,
  options: {
    ephemeral?: boolean;
    finished?: boolean;
    cwd?: string;
    /** A chat of another program that Station only watches. */
    watched?: boolean;
  },
) {
  const at = Date.now() - 60_000;
  const iso = (offset: number) => new Date(at + offset).toISOString();
  store.upsertSession({
    provider: 'claude',
    threadId,
    status: 'running',
    createdAt: iso(0),
    updatedAt: iso(1000),
    ...(options.ephemeral ? { ephemeral: true } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.watched ? { controlMode: 'read-only-attached' } : {}),
  } as never);
  store.appendEvent({
    eventId: `${threadId}:start`,
    provider: 'claude',
    threadId,
    createdAt: iso(0),
    method: 'session.started',
    sessionId: threadId,
    metadata: {
      userId: LOCAL_OPERATOR_PRINCIPAL_ID,
      agentSlug: 'claude',
      projectSlug: 'demo',
    },
  } as never);
  store.appendEvent({
    eventId: `${threadId}:turn`,
    provider: 'claude',
    threadId,
    turnId: `${threadId}:t1`,
    createdAt: iso(500),
    method: 'turn.started',
    prompt: 'work',
  } as never);
  if (options.finished)
    store.appendEvent({
      eventId: `${threadId}:done`,
      provider: 'claude',
      threadId,
      turnId: `${threadId}:t1`,
      createdAt: iso(1000),
      method: 'turn.completed',
    } as never);
}

test('lists every session with an active turn, ephemeral ones included', async () => {
  const home = makeTempDir('station-active-turns-');
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  stores.push(store);
  seed(store, 'chat', {});
  seed(store, 'webhook', { ephemeral: true });
  seed(store, 'finished', { finished: true });
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  service.initialize();
  // The runtime events as the service's publish path hands them to its
  // execution coordinator (publishCanonicalEvent is private).
  const coordinator = Reflect.get(service, 'sessionExecutionCoordinator') as {
    observe(event: unknown): void;
  };
  for (const threadId of ['chat', 'webhook', 'finished'])
    coordinator.observe({
      method: 'turn.started',
      threadId,
      turnId: `${threadId}:t1`,
    });
  coordinator.observe({
    method: 'turn.completed',
    threadId: 'finished',
    turnId: 'finished:t1',
  });
  const readModel = (
    await service.listSessionReadModel(INTERNAL_SESSION_READ_SCOPE, {
      purpose: 'session-list',
    })
  ).map((session) => session.threadId);
  // The control: the read model does not list the ephemeral session.
  expect(readModel).not.toContain('webhook');
  expect(service.listActiveTurnThreadIds().sort()).toEqual(['chat', 'webhook']);
  expect(service.reserveIdleRestart()).toEqual({ turns: 2 });
  expect(service.searchIndexActivity()).toBe('busy');
  vi.spyOn(store, 'listOpenRequestIdsByThreads').mockReturnValue(
    new Map([
      ['chat', ['approval']],
      ['webhook', ['question']],
    ]),
  );
  expect(service.searchIndexActivity()).toBe('idle');
});

test('work in a folder is work inside it and around it too', async () => {
  const project = realpathSync(makeTempDir('station-work-in-'));
  const [app, other, gone] = ['app', 'other', 'gone'].map((name) =>
    join(project, name),
  ) as [string, string, string];
  for (const folder of [app, other, gone]) mkdirSync(folder);
  const beside = `${app}-two`;
  mkdirSync(beside);
  const running = (sessions: Record<string, Parameters<typeof seed>[2]>) => {
    const store = new EventStore(
      join(makeTempDir('station-work-in-home-'), 'orchestration.sqlite'),
    );
    stores.push(store);
    for (const [threadId, options] of Object.entries(sessions))
      seed(store, threadId, options);
    const service = new OrchestrationService({
      eventStore: store,
      adoptionLedger: store.createAdoptionLedger(),
      eventBus: new EventBus(),
      adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
      logger: { debug() {}, warn() {} },
    } as never);
    service.initialize();
    const coordinator = Reflect.get(service, 'sessionExecutionCoordinator') as {
      observe(event: unknown): void;
    };
    for (const [threadId, { finished }] of Object.entries(sessions))
      if (!finished)
        coordinator.observe({
          method: 'turn.started',
          threadId,
          turnId: `${threadId}:t1`,
        });
    return service;
  };
  const one = running({ chat: { cwd: app } });
  expect(await one.workInFolder(app)).toBe('somebody');
  expect(await one.workInFolder(project)).toBe('somebody');
  expect(await one.workInFolder(join(app, 'src'))).toBe('somebody');
  expect(await one.workInFolder(other)).toBe('nobody');
  // Its name only begins the same.
  expect(await one.workInFolder(beside)).toBe('nobody');
  const none = running({
    finished: { cwd: app, finished: true },
    watched: { cwd: app, watched: true },
  });
  expect(await none.workInFolder(app)).toBe('nobody');
  const lost = running({ chat: { cwd: gone } });
  rmSync(gone, { recursive: true });
  expect(await lost.workInFolder(other)).toBe('unknown');
});

test('a command that goes on after the turn is work in its folder', async () => {
  const cwd = realpathSync(makeTempDir('station-open-work-in-'));
  const engine = new GateTestAdapter();
  const startSession = engine.startSession.bind(engine);
  const adapter = Object.assign(engine, {
    hasOpenEngineWork: vi.fn(() => true),
    startSession: async (input: Parameters<typeof startSession>[0]) => ({
      ...(await startSession(input)),
      cwd: input.cwd,
    }),
  });
  const store = new EventStore(
    join(makeTempDir('station-open-work-'), 'orchestration.sqlite'),
  );
  stores.push(store);
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  try {
    const started = await service.startSessionInternal(
      {
        type: 'start-session',
        input: { threadId: 'worker', provider: 'claude', cwd },
      },
      { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      { resourceAdmissionIntent: 'delegated_background' },
    );
    expect(started.status).toBe('accepted');
    expect(service.listActiveTurnThreadIds()).toEqual([]);
    expect(await service.workInFolder(cwd)).toBe('somebody');
    adapter.hasOpenEngineWork.mockReturnValue(false);
    expect(await service.workInFolder(cwd)).toBe('nobody');
  } finally {
    await service.shutdown();
  }
});

test('an idle restart waits for preparing work and refuses new starts and sends before invocation', async () => {
  const adapter = Object.assign(new GateTestAdapter(), {
    hasOpenEngineWork: vi.fn(() => false),
  });
  const starts = vi.spyOn(adapter, 'startSession');
  const sends = vi.spyOn(adapter, 'sendTurn');
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  const owner = { userId: LOCAL_OPERATOR_PRINCIPAL_ID };
  const start = (threadId: string) =>
    service.startSessionInternal(
      {
        type: 'start-session',
        input: { threadId, provider: 'claude', metadata: owner },
      },
      owner,
      { resourceAdmissionIntent: 'delegated_background' },
    );
  const send = () =>
    service.dispatchWithReceipt(
      { type: 'sendTurn', input: { threadId: 'worker', input: 'continue' } },
      owner,
    );
  try {
    const starting = start('worker');
    expect(service.reserveIdleRestart()).toEqual({ turns: 0 });
    expect((await starting).status).toBe('accepted');
    adapter.hasOpenEngineWork.mockReturnValueOnce(true);
    expect(service.reserveIdleRestart()).toEqual({ turns: 0 });
    expect(adapter.hasOpenEngineWork).toHaveBeenCalledWith('worker');
    const first = service.reserveIdleRestart();
    if (!('release' in first)) throw new Error('Expected an idle server');
    expect(service.reserveIdleRestart()).toEqual({ turns: 0 });
    first.release();
    const current = service.reserveIdleRestart();
    if (!('release' in current)) throw new Error('Expected a new reservation');
    first.release();
    expect(await start('late')).toMatchObject({
      status: 'rejected',
      failure: { kind: 'busy', retryable: true, failurePhase: 'refused' },
    });
    await expect(send()).rejects.toMatchObject({
      receipt: { status: 'rejected' },
      kind: 'busy',
      retryable: true,
      failurePhase: 'refused',
    });
    expect(starts).toHaveBeenCalledTimes(1);
    expect(sends).not.toHaveBeenCalled();
    current.release();
    const dispatching = send();
    expect(service.listActiveTurnThreadIds()).toEqual([]);
    expect(service.reserveIdleRestart()).toEqual({ turns: 0 });
    await expect(dispatching).resolves.toMatchObject({
      receipt: { status: 'accepted' },
    });
    expect(sends).toHaveBeenCalledTimes(1);
  } finally {
    await service.shutdown();
  }
});

test('running chats see each other in the same folder until one finishes, with no link for a hidden writer', async () => {
  const home = makeTempDir('station-chat-writers-');
  const store = new EventStore(join(home, 'orchestration.sqlite'));
  stores.push(store);
  const service = new OrchestrationService({
    eventStore: store,
    adoptionLedger: store.createAdoptionLedger(),
    eventBus: new EventBus(),
    adapterRegistry: { register() {}, get: () => undefined, list: () => [] },
    logger: { debug() {}, warn() {} },
  } as never);
  for (const id of ['first', 'second', 'elsewhere'])
    seed(store, id, {
      cwd: id === 'elsewhere' ? join(home, 'separate') : home,
    });
  service.initialize();
  const coordinator = Reflect.get(service, 'sessionExecutionCoordinator');
  for (const threadId of ['first', 'second', 'elsewhere'])
    coordinator.observe({
      method: 'turn.started',
      threadId,
      turnId: `${threadId}:t1`,
    });
  const rows = await service.listSessionReadModel(INTERNAL_SESSION_READ_SCOPE, {
    purpose: 'session-list',
  });
  const authority = sessionReadAuthorityFromRequest(
    LOCAL_OPERATOR_PRINCIPAL_ID,
    undefined,
    undefined,
  );
  const read = (visible = rows) =>
    service.workspaceWritersForChats(visible, authority, () => false);
  expect(read().get('first')).toMatchObject([{ kind: 'chat', id: 'second' }]);
  expect(read().get('second')).toMatchObject([{ kind: 'chat', id: 'first' }]);
  expect(read().has('elsewhere')).toBe(false);
  expect(
    read(rows.filter((row) => row.threadId !== 'second')).get('first'),
  ).toEqual([{ kind: 'anonymous' }]);
  const untitled = rows.map((row) =>
    row.threadId === 'second'
      ? {
          ...row,
          assignedAgentSlug: undefined,
          displayTitle: 'Private opening prompt',
        }
      : row,
  );
  expect(read(untitled).get('first')).toEqual([
    { kind: 'chat', id: 'second', name: 'Another agent' },
  ]);
  const conversation = vi
    .spyOn(service, 'canUserReadConversation')
    .mockImplementation((id) => id !== 'second');
  try {
    expect(read().get('first')).toEqual([{ kind: 'anonymous' }]);
  } finally {
    conversation.mockRestore();
  }
  // Being able to read a Session does not grant access to its Task.
  const binding = vi
    .spyOn(service, 'readTaskRoomExecutionBinding')
    .mockImplementation((id) =>
      id === 'second'
        ? { projectId: 'demo', taskId: 'private-task' }
        : undefined,
    );
  try {
    expect(read().get('first')).toEqual([{ kind: 'anonymous' }]);
    const allowed = service.workspaceWritersForChats(
      rows,
      authority,
      (id) => id === 'private-task',
    );
    expect(allowed.get('first')).toMatchObject([
      { kind: 'task', id: 'private-task' },
    ]);
    expect(allowed.has('second')).toBe(false);
    expect(read().get('first')).toEqual([{ kind: 'anonymous' }]);
  } finally {
    binding.mockRestore();
  }
  coordinator.observe({
    method: 'turn.completed',
    threadId: 'second',
    turnId: 'second:t1',
  });
  expect(read().size).toBe(0);
});
