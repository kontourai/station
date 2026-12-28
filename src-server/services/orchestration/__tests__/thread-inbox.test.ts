/**
 * #3568: a follow-up queued while a turn runs is sent once, by Station, when
 * that turn ends, across a restart.
 *
 * The real pieces: an on-disk EventStore (the inbox's Monument tables and the
 * turn-dedup claims share its connection), a real OrchestrationService whose
 * `sendTurn` claims the follow-up's key before it calls the engine, and a
 * counting engine adapter. A "restart" closes every piece and opens new ones
 * on the same file, as a new process with a new birth: the old owner's
 * claims then read as dead. The start port is the service's own `sendTurn`
 * with the entry's key, which is where the production continuation ends.
 */

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  APICallError,
  type LanguageModelV3,
  type LanguageModelV3StreamPart,
} from '@ai-sdk/provider';
import {
  createAgentRuntime,
  openSqliteAgentJournal,
  runWithAgentTurn,
} from '@kontourai/agent-runtime';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import { coordinatorWakeClientTurnId } from '@kontourai/station-contracts/coordinator';
import {
  EXTERNAL_ENGINE_DURABILITY,
  STEERING_ENGINE_DURABILITY,
} from '@kontourai/station-contracts/engine-capability-matrix';
import { OWNER_ANSWERS_FIRST_MESSAGE } from '@kontourai/station-contracts/orchestration';
import {
  CLIENT_ORIGIN_STANDING_METADATA_KEY,
  type ProviderDurabilityProfile,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { INTERNAL_SESSION_READ_SCOPE } from '@kontourai/station-contracts/tenancy';
import { Memory } from '@voltagent/core';
import type { PrepareStepFunction, UIMessage } from 'ai';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GateTestAdapter } from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileMemoryAdapter } from '../../../adapters/file/memory-adapter.js';
import type {
  ProviderAdapterMetadata,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { ClientTurnInputConflictError } from '../../../providers/adapter-shape.js';
import { AcpAdapter } from '../../../providers/adapters/acp-adapter.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { isForegroundIndeterminateShape } from '../../../routes/orchestration/orchestration.js';
import {
  durableAgentMemory,
  flushDurableAgentMemory,
  persistDurableAuthoredMessage,
} from '../../../runtime/agents/durable-agent-memory.js';
import { runWithAuthorizedTurnCorrelation } from '../../../runtime/conversation/authorized-turn-correlation.js';
import { createInboxStepPreparation } from '../../../runtime/conversation/inbox-model-step.js';
import { VoltAgentFramework } from '../../../runtime/frameworks/voltagent-adapter.js';
import { ACPProcess } from '../../acp/acp-process.js';
import { AgentCatalogRefreshingError } from '../../execution-target/execution-target-resolver.js';
import { registerOperatorOwnerSource } from '../../identity/operator-owner.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { DevicePairingService } from '../../ssh/device-pairing-service.js';
import { EnvironmentSecurityService } from '../../ssh/environment-security-service.js';
import {
  ACCESS_ENDED_REASON,
  ENGINE_OWNER_ONLY_REASON,
  EngineOwnerOnlyError,
} from '../coding-engine-for-others.js';
import { CoordinatorWakeDelivery } from '../coordinator-session.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import {
  deliverPostToolInbox,
  type PostToolSteerInput,
} from '../post-tool-inbox.js';
import { ACTIVE_TURN_FOLD_METHODS } from '../session-lifecycle-service.js';
import { evaluateSessionWait } from '../session-turn-wait.js';
import { TURN_DEDUP_MAX_ENTRIES } from '../station-turn-dedup-bindings.js';
import {
  createSqliteThreadInboxStore,
  decodePayload,
  heldCheckDelay,
  inboxEntryClientOrigin,
  inboxTurnDispatchOrigin,
  ThreadInboxDelivery,
  type ThreadInboxDeliveryPorts,
  type ThreadInboxPayload,
  type ThreadInboxStore,
  writersOf,
} from '../thread-inbox.js';

const OWNER = 'human:local:owner';
const THREAD = 'conversation-1';
const FOLLOW_UP = 'and then summarize it';

const makeTempDir = trackTempDirs();

/** Every engine send across every incarnation, in order. */
let sends: string[] = [];
/** What the next engine send does instead of answering. */
let nextSend: 'answer' | 'hang' = 'answer';
let incarnation = 0;
/** Who may send to the conversation now (the live send rule's answer). */
const permitted = new Set<string>([OWNER]);
/** Paired devices still holding the scope to send. */
const devicesAllowed = new Set<string>();
let sequence = 0;

type OwningTurn = Readonly<{
  threadId: string;
  invocationId?: string;
  request: Readonly<ProviderSendTurnInput>;
}>;
class CountingAdapter extends GateTestAdapter {
  override readonly metadata: ProviderAdapterMetadata = {
    displayName: 'Scripted Claude',
    description: 'Scripted native steer for inbox delivery',
    capabilities: ['agent-runtime'],
    durability: STEERING_ENGINE_DURABILITY,
  };
  constructor(
    durability: ProviderDurabilityProfile = STEERING_ENGINE_DURABILITY,
  ) {
    super();
    this.metadata = { ...this.metadata, durability };
  }
  readonly entered: OwningTurn[] = [];
  nextProviderTurnId?: string;
  private readonly liveSessions = new Set<string>();
  override async startSession(input: ProviderSessionStartInput) {
    const session = await super.startSession(input);
    this.liveSessions.add(input.threadId);
    return session;
  }
  override async hasSession(threadId?: string): Promise<boolean> {
    return threadId !== undefined && this.liveSessions.has(threadId);
  }
  readonly steers: string[] = [];
  async steerTurn(
    _threadId: string,
    input: string,
    _turnId: string,
  ): Promise<void> {
    this.steers.push(input);
  }
  override async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    sends.push(input.input);
    this.entered.push(
      Object.freeze({
        threadId: input.threadId,
        invocationId: input.invocationId,
        request: Object.freeze({ ...input }),
      }),
    );
    if (nextSend === 'hang') {
      nextSend = 'answer';
      return new Promise(() => {});
    }
    const turnId = this.nextProviderTurnId ?? `turn-${sends.length}`;
    this.nextProviderTurnId = undefined;
    return { threadId: input.threadId, turnId };
  }
}

interface World {
  adapter: CountingAdapter;
  registry: IProviderAdapterRegistry;
  store: EventStore;
  bus: EventBus;
  service: OrchestrationService;
  inbox: ThreadInboxDelivery;
  /** How the start port behaves after the service answered. */
  afterStart: { hang: boolean };
}

const open: World[] = [];

/** One "process": its own birth, so the previous one's claims read as dead. */
function boot(
  path: string,
  ports: Partial<ThreadInboxDeliveryPorts> = {},
  wrapStore?: (store: ThreadInboxStore) => ThreadInboxStore,
  suppliedAdapter?: CountingAdapter,
) {
  incarnation += 1;
  const birth = `boot-${incarnation}`;
  const store = new EventStore(path, TURN_DEDUP_MAX_ENTRIES, {
    exact: () => ({ pid: process.pid, start: birth }),
    probe: () => ({
      state: 'exact',
      identity: { pid: process.pid, start: birth },
    }),
  });
  const bus = new EventBus();
  const adapter = suppliedAdapter ?? new CountingAdapter();
  const registry: IProviderAdapterRegistry = {
    register() {},
    get: (provider) => (provider === adapter.provider ? adapter : undefined),
    list: () => [adapter],
  };
  const service = new OrchestrationService({
    adapterRegistry: registry,
    eventBus: bus,
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  const afterStart = { hang: false };
  const inbox = new ThreadInboxDelivery({
    store: wrapStore
      ? wrapStore(store.threadInboxStore())
      : store.threadInboxStore(),
    foldEvents: (threadId) =>
      store
        .listEventsByMethods(threadId, ACTIVE_TURN_FOLD_METHODS)
        .map((stored) => ({
          sequence: stored.sequence,
          event: stored.payload,
        })),
    headSequence: (threadId) => store.readSessionInventoryHighWater(threadId),
    readInputlessTurnDisposition: (threadId) =>
      store.readInputlessTurnDisposition(threadId),
    readInvocationTerminal: (threadId, invocationId, turnId) =>
      store.readInvocationTerminal(threadId, invocationId, turnId),
    coordinatorBusy: (threadId) => service.hasActiveTurn(threadId),
    hasPossibleEffect: (threadId) =>
      store.sessionTurnBoundaryAuthority().hasPossibleEffect(threadId),
    conversationOf: (threadId) => threadId,
    currentSessionId: (conversationId) => conversationId,
    mayContinue: (_conversationId, userId) => permitted.has(userId),
    deviceMaySend: (deviceId) => devicesAllowed.has(deviceId),
    inspectDelivery: (conversationId, clientTurnId) =>
      service.inspectTurnDelivery(
        conversationId,
        clientTurnId,
        INTERNAL_SESSION_READ_SCOPE,
      ),
    start: async ({ threadId, payload, clientTurnId }) => {
      try {
        const result = (await service.dispatch({
          type: 'sendTurn',
          input: { threadId, input: payload.message, clientTurnId },
        })) as ProviderTurnStartResult;
        if (afterStart.hang) return new Promise(() => {});
        return {
          outcome: 'started',
          conversationId: threadId,
          sessionId: threadId,
          turnId: result.turnId,
        };
      } catch (error) {
        if (isForegroundIndeterminateShape(error))
          return { outcome: 'indeterminate' };
        throw error;
      }
    },
    subscribe: (listener) =>
      bus.subscribe((frame) => {
        const event = (frame.data as { event?: CanonicalRuntimeEvent })?.event;
        if (frame.event === 'orchestration:event' && event)
          listener({ threadId: event.threadId, method: event.method });
      }),
    logger: { warn: vi.fn() },
    // The production schedule, scaled down: a busy flag that outlives its
    // terminal is looked at again.
    retryDelaysMs: [5, 10, 20, 40],
    recordPostToolSteer: (input) => service.recordPostToolSteer(input),
    postToolMaySteer: (threadId, turnId) =>
      service.canSteerAtPostToolBoundary(threadId, turnId),
    // As the runtime composes it (`runtime-routes.ts`).
    narrowForPostToolSteer: (threadId, queued) =>
      service.narrowRunningTurnFor(threadId, {
        clientOrigin: inboxEntryClientOrigin(queued),
        ownerAttribution: queued.actor.ownerAttribution,
      }),
    ...ports,
  });
  inbox.start();
  const world: World = {
    adapter,
    registry,
    store,
    bus,
    service,
    inbox,
    afterStart,
  };
  open.push(world);
  return world;
}

/** The process dies: nothing it had in flight settles, nothing more runs. */
async function crash(world: World) {
  world.inbox.stop();
  open.splice(open.indexOf(world), 1);
  world.store.close();
}

/**
 * An engine event, through the engine's own stream: the service projects it,
 * persists it, then publishes it, which is what the inbox listens to.
 */
async function emit(
  world: World,
  method: string,
  fields: Record<string, unknown>,
  owner?: OwningTurn,
) {
  sequence += 1;
  world.adapter.events.push({
    eventId: `inbox-event-${sequence}`,
    provider: 'claude',
    threadId: THREAD,
    createdAt: new Date().toISOString(),
    method,
    ...fields,
    ...(owner === undefined ? {} : { invocationId: owner.invocationId }),
  } as unknown as CanonicalRuntimeEvent);
  await new Promise((resolve) => setTimeout(resolve, 5));
}

async function startSession(world: World) {
  await world.service.dispatch({
    type: 'startSession',
    input: {
      threadId: THREAD,
      provider: 'claude',
      metadata: { userId: OWNER },
    },
  });
  // The owner a real start records, read back as `sessionRecordedOwnerId`.
  await emit(world, 'session.started', {
    sessionId: THREAD,
    metadata: { userId: OWNER },
  });
}

/** The first turn: sent by the user, and running. */
async function runningFirstTurn(world: World) {
  await startSession(world);
  await world.service.dispatch({
    type: 'sendTurn',
    input: { threadId: THREAD, input: 'read the file', clientTurnId: 'first' },
  });
  const firstTurn = world.adapter.entered[0];
  if (!firstTurn?.invocationId)
    throw new Error('actual initial send context prerequisite');
  await emit(
    world,
    'turn.started',
    {
      turnId: 'turn-1',
      prompt: 'read the file',
    },
    firstTurn,
  );
  return firstTurn;
}

/**
 * RD-1 cases: the operator starts the chat and its first turn at their
 * computer, as the runtime's routes record them (the start without a sender
 * the other cases use is Station's own, which the engine rule refuses).
 */
async function operatorFirstTurn(world: World) {
  const atComputer = { userId: OWNER, clientOrigin: FROM_COMPUTER };
  await world.service.dispatch(
    { type: 'startSession', input: { threadId: THREAD, provider: 'claude' } },
    atComputer,
  );
  await emit(world, 'session.started', {
    sessionId: THREAD,
    metadata: { userId: OWNER },
  });
  await world.service.dispatch(
    {
      type: 'sendTurn',
      input: {
        threadId: THREAD,
        input: 'read the file',
        clientTurnId: 'first',
      },
    },
    atComputer,
  );
  const firstTurn = world.adapter.entered[0];
  if (!firstTurn?.invocationId)
    throw new Error('actual initial send context prerequisite');
  await emit(
    world,
    'turn.started',
    { turnId: 'turn-1', prompt: 'read the file' },
    firstTurn,
  );
  return firstTurn;
}

async function replaceRunningTurn(
  world: World,
  original: OwningTurn,
  turnId: string,
) {
  await emit(world, 'turn.completed', { turnId: 'turn-1' }, original);
  world.adapter.nextProviderTurnId = turnId;
  await world.service.dispatch({
    type: 'sendTurn',
    input: { threadId: THREAD, input: 'new work', clientTurnId: 'second' },
  });
  const successor = world.adapter.entered[1];
  if (!successor?.invocationId) throw new Error('The next turn did not start.');
  await emit(world, 'turn.started', { turnId, prompt: 'new work' }, successor);
  expect(
    world.store.listEventPayloads(THREAD, ['turn.started']).at(-1),
  ).toMatchObject({
    turnId,
    invocationId: successor.invocationId,
  });
}

const payload: ThreadInboxPayload = {
  message: FOLLOW_UP,
  actor: { userId: OWNER },
};

/** What the server stamps for the operator at the computer. */
const FROM_COMPUTER: ClientOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: null },
};
/** And for the operator's paired tablet without owner standing (RD-1). */
const FROM_TABLET: ClientOrigin = {
  version: 1,
  actor: { kind: 'device', deviceId: 'kitchen-tablet', standing: 'narrowed' },
  reported: { version: 1, surface: 'web', build: null },
};

function queueFollowUp(world: World, key = 'follow-up-1') {
  return world.inbox.submit({
    conversationId: THREAD,
    clientTurnId: key,
    payload,
  });
}

function queueLegacySteer(world: World, clientTurnId: string) {
  const expectedHead = world.inbox.currentHead(THREAD);
  return world.store.threadInboxStore().submit({
    conversationId: THREAD,
    clientTurnId,
    kind: 'steer',
    payload,
    expectedHead,
    now: Date.now(),
    readHead: () => world.inbox.currentHead(THREAD),
  });
}

/** Wait for `check`; a timeout fails the test rather than passing quietly. */
async function eventuallyTrue(check: () => boolean, timeoutMs: number) {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started >= timeoutMs)
      throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Let a drive that a submit, an event or a re-check started finish. */
async function settle(world: World) {
  await new Promise((resolve) => setTimeout(resolve, 100));
  await world.inbox.idle();
}

/** Actual owner images retained before assertions, including failed runs. */
function recoveryImage(
  file: string,
  world: World,
  original: OwningTurn,
  stage: string,
) {
  const db = new DatabaseSync(file);
  try {
    const events = world.store
      .listEventsByMethods(THREAD, ACTIVE_TURN_FOLD_METHODS)
      .map((row) => ({ sequence: row.sequence, event: row.payload }));
    const image = {
      stage,
      original,
      boundary: db
        .prepare(
          'SELECT * FROM orchestration_turn_boundaries WHERE thread_id=?',
        )
        .all(THREAD),
      audit: db
        .prepare('SELECT * FROM orchestration_prepared_turns WHERE thread_id=?')
        .all(THREAD),
      dedup: db.prepare('SELECT * FROM orchestration_turn_dedup').all(),
      events,
      durable: world.store
        .sessionTurnBoundaryAuthority()
        .hasPossibleEffect(THREAD),
      local: world.service.hasActiveTurn(THREAD),
      wait: evaluateSessionWait(
        {
          foldEvents: () => events,
          headSequence: () => world.store.readSessionInventoryHighWater(THREAD),
          coordinatorBusy: () => world.service.hasActiveTurn(THREAD),
          readInvocationTerminal: (...args) =>
            world.store.readInvocationTerminal(...args),
          readInputlessTurnDisposition: (...args) =>
            world.store.readInputlessTurnDisposition(...args),
        },
        THREAD,
        'turn-settled',
        0,
      ),
    };
    appendFileSync(
      '/tmp/3566-host-r4-restart-owner-images-final-selection-20261018.jsonl',
      `${JSON.stringify(image)}\n`,
    );
    return image;
  } finally {
    db.close();
  }
}

const followUpSends = () => sends.filter((input) => input === FOLLOW_UP);

afterEach(async () => {
  for (const world of open.splice(0)) {
    world.inbox.stop();
    await world.inbox.idle();
    await world.service.shutdown();
    world.store.close();
  }
  sends = [];
  nextSend = 'answer';
  permitted.clear();
  permitted.add(OWNER);
  devicesAllowed.clear();
});

// OWNER is one of the Station owner's own ids: a coding engine starts for
// nobody else (`coding-engine-for-others.ts`).
beforeEach(() =>
  registerOperatorOwnerSource({
    isOperatorOwned: (principalId) => principalId === OWNER,
    operatorOwnedIds: () => [LOCAL_OPERATOR_PRINCIPAL_ID, OWNER],
  }),
);
afterEach(() => registerOperatorOwnerSource(undefined));

describe('thread inbox (#3568)', () => {
  const path = () => join(makeTempDir('thread-inbox-'), 'orchestration.sqlite');

  test('edits a queued message in place and sends the saved multiline text', async () => {
    const world = boot(path());
    const turn = await runningFirstTurn(world);
    queueFollowUp(world, 'editable');
    queueFollowUp(world, 'next');
    const revised = 'Check the timeout.\nThen add a regression test.';
    expect(
      world.inbox.editQueued(
        THREAD,
        'editable',
        FOLLOW_UP,
        revised,
        'another-user',
        FROM_COMPUTER,
      ),
    ).toBe(false);
    expect(
      world.inbox.editQueued(
        THREAD,
        'editable',
        FOLLOW_UP,
        revised,
        OWNER,
        FROM_COMPUTER,
      ),
    ).toBe(true);
    expect(
      world.inbox.editQueued(
        THREAD,
        'editable',
        FOLLOW_UP,
        'stale edit',
        OWNER,
        FROM_COMPUTER,
      ),
    ).toBe(false);
    expect(world.inbox.list(THREAD, OWNER)).toMatchObject([
      { clientTurnId: 'editable', position: 1, message: revised },
      { clientTurnId: 'next', position: 2, message: FOLLOW_UP },
    ]);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, turn);
    await settle(world);
    expect(sends).toContain(revised);
    expect(
      world.inbox.editQueued(
        THREAD,
        'editable',
        revised,
        'late edit',
        OWNER,
        FROM_COMPUTER,
      ),
    ).toBe(false);
  });

  // RD-1: an edited entry carries its editors. A limited device's words in
  // an entry the operator queued at the computer run narrowed, and a later
  // edit at the computer never widens it again.
  // Full access applies to an edited entry only if its sender and every
  // editor may use it: the entry sends as the first editor who may not, so
  // that editor's own standing decides full access and tools.
  test('an edited entry sends as the first editor who may not use full access, and an edit at the computer afterwards keeps it so', () => {
    const PHONE: ClientOrigin = {
      version: 1,
      actor: { kind: 'device', deviceId: 'phone-without-full-access' },
      reported: { version: 1, surface: 'web', build: null },
    };
    const mayUseFullAccess = (origin: ClientOrigin) =>
      origin.actor.kind === 'operator';
    const fromComputer: ThreadInboxPayload = {
      ...payload,
      clientOrigin: FROM_COMPUTER,
    };
    // Nobody edited it: the sender alone decides.
    expect(inboxEntryClientOrigin(fromComputer, mayUseFullAccess)).toEqual(
      FROM_COMPUTER,
    );
    // The phone edited it, then the owner at the computer: the phone decides.
    const edited: ThreadInboxPayload = {
      ...fromComputer,
      editors: [PHONE, FROM_COMPUTER],
    };
    expect(inboxEntryClientOrigin(edited, mayUseFullAccess)).toEqual(PHONE);
    // An editor whose answer cannot be had counts as one who may not.
    expect(
      inboxEntryClientOrigin({ ...fromComputer, editors: [PHONE] }, () => {
        throw new Error('unavailable');
      }),
    ).toEqual(PHONE);
  });

  test('a limited device that edits a queued message makes it run narrowed, and an edit at the computer keeps it so', async () => {
    const sentWith: ClientOrigin[] = [];
    const world: World = boot(path(), {
      // As the runtime's placement sends: with the entry's own origin.
      start: async ({ threadId, payload: queued, clientTurnId }) => {
        const clientOrigin = inboxEntryClientOrigin(queued);
        sentWith.push(clientOrigin);
        const result = (await world.service.dispatch(
          {
            type: 'sendTurn',
            input: { threadId, input: queued.message, clientTurnId },
          },
          { userId: queued.actor.userId, clientOrigin },
        )) as ProviderTurnStartResult;
        return {
          outcome: 'started',
          conversationId: threadId,
          sessionId: threadId,
          turnId: result.turnId,
        };
      },
    });
    const turn = await operatorFirstTurn(world);
    devicesAllowed.add('kitchen-tablet');
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'from-computer',
        payload: { ...payload, clientOrigin: FROM_COMPUTER },
      }).outcome,
    ).toBe('queued');
    expect(
      world.inbox.editQueued(
        THREAD,
        'from-computer',
        FOLLOW_UP,
        'the tablet’s words',
        OWNER,
        FROM_TABLET,
      ),
    ).toBe(true);
    expect(
      world.inbox.editQueued(
        THREAD,
        'from-computer',
        'the tablet’s words',
        'the computer’s words',
        OWNER,
        FROM_COMPUTER,
      ),
    ).toBe(true);
    const stored = decodePayload(
      world.store.threadInboxStore().read(THREAD, 'from-computer')!.payload,
    )!;
    // Both editors are recorded on the entry, for what asks each of them.
    expect(stored.editors).toEqual([FROM_TABLET, FROM_COMPUTER]);
    expect(inboxEntryClientOrigin(stored).actor).toMatchObject({
      standing: 'narrowed',
    });

    await emit(world, 'turn.completed', { turnId: 'turn-1' }, turn);
    await settle(world);
    expect(sends).toContain('the computer’s words');
    // Sent as the tablet, whose words they are.
    expect(sentWith.at(-1)).toEqual(FROM_TABLET);
    // The turn it started runs without the operator's powers.
    expect(world.service.isTurnNarrowed(THREAD)).toBe(true);
  });

  // RD-1: a steer given at a tool boundary narrows the running turn before
  // the engine has it, and is recorded so that a restart reads the same.
  test('a post-tool steer a limited device queued narrows the running turn before the engine has it, and after a restart', async () => {
    const file = path();
    const world = boot(file, { steerFidelity: () => 'emulated' });
    const original = await operatorFirstTurn(world);
    expect(world.service.isTurnNarrowed(THREAD)).toBe(false);
    devicesAllowed.add('kitchen-tablet');
    expect(
      world.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'tablet-post-tool',
        payload: { ...payload, clientOrigin: FROM_TABLET },
        expectedHead: world.inbox.currentHead(THREAD),
      }).outcome,
    ).toBe('queued');
    await world.inbox.idle();
    const narrowedWhenHandedOver: boolean[] = [];
    let handed: PostToolSteerInput | undefined;
    deliverPostToolInbox(THREAD, 'turn-1', (input) => {
      narrowedWhenHandedOver.push(world.service.isTurnNarrowed(THREAD));
      handed = input;
    });
    if (!handed) throw new Error('The live turn did not claim the steer.');
    expect(narrowedWhenHandedOver).toEqual([true]);
    await handed.onDispatched(async () => {});
    expect(
      world.store
        .listEventPayloads(THREAD, ['turn.started'])
        .find(
          (event) => (event as { inputKind?: string }).inputKind === 'steer',
        ),
    ).toMatchObject({
      clientOrigin: { actor: { kind: 'device', deviceId: 'kitchen-tablet' } },
      metadata: {
        [CLIENT_ORIGIN_STANDING_METADATA_KEY]: { standing: 'narrowed' },
      },
    });
    void original;
    await crash(world);
    const restarted = boot(file, { steerFidelity: () => 'emulated' });
    expect(restarted.service.isTurnNarrowed(THREAD)).toBe(true);
  });

  test('a phone Station can’t place yet goes on in person: it steers the running turn and queues, and only what it queued waits', async () => {
    const world = boot(path(), {
      steerFidelity: () => 'emulated',
      deviceMaySend: (_deviceId, _since, inPerson) => (inPerson ? true : null),
      ownLoginWanted: () => true,
    });
    const turn = await operatorFirstTurn(world);
    const fromPhone = { ...payload, clientOrigin: FROM_TABLET };
    expect(
      world.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'phone-steer',
        payload: fromPhone,
        expectedHead: world.inbox.currentHead(THREAD),
      }).outcome,
    ).toBe('queued');
    await world.inbox.idle();
    let handed: PostToolSteerInput | undefined;
    deliverPostToolInbox(THREAD, 'turn-1', (input) => {
      handed = input;
    });
    if (!handed) throw new Error('The live turn did not claim the steer.');
    await handed.onDispatched(async () => {});
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'phone-queued',
        payload: fromPhone,
      }).outcome,
    ).toBe('queued');
    const before = sends.length;
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, turn);
    await settle(world);
    expect(sends.slice(before)).toEqual([]);
    expect(world.inbox.list(THREAD)).toContainEqual(
      expect.objectContaining({
        state: 'queued',
        reasonCode: 'own_login_waiting',
      }),
    );
  });

  test.each([
    ['nobody typed, steered by a person', undefined, undefined, undefined],
    ['a person typed, steered as it is', 'person', undefined, 'person'],
    ['a person typed and changed by typing', 'person', true, 'person'],
    ['a person typed and an Agent changed', 'person', false, undefined],
    ['nobody typed and a person changed', undefined, true, undefined],
  ] as const)(
    'the mark “typed by a person” belongs to the words: one %s',
    async (_what, authoredBy, typedChange, mark) => {
      const world = boot(path(), { steerFidelity: () => 'emulated' });
      await operatorFirstTurn(world);
      const own = { ...payload, clientOrigin: FROM_COMPUTER };
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: 'waiting',
          payload: { ...own, ...(authoredBy ? { authoredBy } : {}) },
        }).outcome,
      ).toBe('queued');
      const message = typedChange === undefined ? FOLLOW_UP : 'Changed';
      if (typedChange !== undefined)
        expect(
          world.inbox.editQueued(
            THREAD,
            'waiting',
            FOLLOW_UP,
            message,
            OWNER,
            FROM_COMPUTER,
            typedChange,
          ),
        ).toBe(true);
      const store = world.store.threadInboxStore();
      const markOf = (key: string) =>
        decodePayload(store.read(THREAD, key)!.payload)!.authoredBy;
      expect(markOf('waiting')).toBe(mark);
      expect(
        (
          await world.inbox.promoteQueued(
            {
              conversationId: THREAD,
              clientTurnId: 'steer',
              // The composer's own press is always a person's.
              payload: { ...own, message, authoredBy: 'person' },
              expectedTurn: world.inbox.currentSteerTarget(THREAD)!,
            },
            'waiting',
          )
        ).outcome,
      ).toBe('queued');
      expect(markOf('steer')).toBe(mark);
    },
  );

  test('“Steer” keeps what belongs to the words, and takes only the way from whoever presses', async () => {
    const world = boot(path(), { steerFidelity: () => 'emulated' });
    await operatorFirstTurn(world);
    const store = world.store.threadInboxStore();
    expect(
      store.submit({
        conversationId: THREAD,
        clientTurnId: 'run',
        payload: {
          ...payload,
          actor: { ...payload.actor, ownerAttribution: 'unattributed-agent' },
          clientOrigin: FROM_COMPUTER,
          dispatchOrigin: 'automation',
          ambientContext: 'Sent on Monday',
        },
        now: Date.now(),
      }).kind,
    ).toBe('accepted');
    expect(
      (
        await world.inbox.promoteQueued(
          {
            conversationId: THREAD,
            clientTurnId: 'steer',
            payload: {
              ...payload,
              actor: { ...payload.actor, ownerAttribution: 'verified-bound' },
              clientOrigin: FROM_COMPUTER,
              dispatchOrigin: 'interactive',
              ambientContext: 'Pressed on Friday',
              inputDigest: 'the-press',
            },
            expectedTurn: world.inbox.currentSteerTarget(THREAD)!,
          },
          'run',
        )
      ).outcome,
    ).toBe('queued');
    expect(decodePayload(store.read(THREAD, 'steer')!.payload)).toMatchObject({
      actor: { ownerAttribution: 'unattributed-agent' },
      dispatchOrigin: 'automation',
      ambientContext: 'Sent on Monday',
      inputDigest: 'the-press',
    });
  });

  test('“Steer” on the owner’s own waiting message goes on with everything the owner may do', async () => {
    const world = boot(path(), { steerFidelity: () => 'emulated' });
    await operatorFirstTurn(world);
    const own = { ...payload, clientOrigin: FROM_COMPUTER };
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'own',
        payload: own,
      }).outcome,
    ).toBe('queued');
    expect(
      (
        await world.inbox.promoteQueued(
          {
            conversationId: THREAD,
            clientTurnId: 'steer-own',
            payload: own,
            expectedTurn: world.inbox.currentSteerTarget(THREAD)!,
          },
          'own',
        )
      ).outcome,
    ).toBe('queued');
    const taken = decodePayload(
      world.store.threadInboxStore().read(THREAD, 'steer-own')!.payload,
    )!;
    expect(taken.actor.standing).toBeUndefined();
    const mayUseFullAccess = ({ actor }: ClientOrigin) =>
      actor.kind === 'operator';
    expect(inboxEntryClientOrigin(taken, mayUseFullAccess)).toEqual(
      FROM_COMPUTER,
    );
  });

  test.each(['the phone queued it', 'the phone changed it'] as const)(
    '“Steer” on a waiting message keeps everybody on record: %s',
    async (how) => {
      let asked: boolean | null = null;
      const world = boot(path(), {
        steerFidelity: () => 'emulated',
        deviceMaySend: (_id, _since, inPerson) => (inPerson ? true : asked),
      });
      await operatorFirstTurn(world);
      const queued = how === 'the phone queued it';
      const waiting = (key: string) => {
        asked = true;
        expect(
          world.inbox.submit({
            conversationId: THREAD,
            clientTurnId: key,
            payload: {
              ...payload,
              clientOrigin: queued ? FROM_TABLET : FROM_COMPUTER,
              ...(queued
                ? { actor: { ...payload.actor, standing: 'narrowed' } }
                : {}),
            },
          }).outcome,
        ).toBe('queued');
        if (!queued)
          expect(
            world.inbox.editQueued(
              THREAD,
              key,
              FOLLOW_UP,
              'Changed',
              OWNER,
              FROM_TABLET,
            ),
          ).toBe(true);
        asked = null;
      };
      const steer = async (key: string) =>
        (
          await world.inbox.promoteQueued(
            {
              conversationId: THREAD,
              clientTurnId: `steer-${key}`,
              payload: {
                ...payload,
                message: queued ? FOLLOW_UP : 'Changed',
                clientOrigin: FROM_COMPUTER,
              },
              expectedTurn: world.inbox.currentSteerTarget(THREAD)!,
            },
            key,
          )
        ).outcome;
      const store = world.store.threadInboxStore();
      const handed = async () => {
        await world.inbox.idle();
        const given: PostToolSteerInput[] = [];
        deliverPostToolInbox(THREAD, 'turn-1', (input) => given.push(input));
        return given.length;
      };

      // Not answered yet: pressing at the computer answers for nobody else.
      waiting('open');
      expect(await steer('open')).toBe('not-permitted');
      expect(store.read(THREAD, 'open')?.state).toBe('queued');

      // The owner's: it goes, and its limits with it.
      asked = true;
      expect(await steer('open')).toBe('queued');
      const taken = decodePayload(store.read(THREAD, 'steer-open')!.payload)!;
      expect(writersOf(taken).map(({ actor }) => actor.kind)).toEqual(
        queued ? ['device', 'operator'] : ['operator', 'device', 'operator'],
      );
      expect(taken.actor.standing).toBe('narrowed');
      expect(inboxEntryClientOrigin(taken).actor).toMatchObject({
        kind: 'device',
        standing: 'narrowed',
      });

      // Somebody else's, answered before the engine took it: not sent.
      asked = false;
      expect(await handed()).toBe(0);
      expect(store.read(THREAD, 'steer-open')).toMatchObject({
        state: 'refused',
      });
    },
  );

  test('a refused sign-in holds what waits, lets one message try, and keeps the order', async () => {
    const world = boot(path());
    const first = await runningFirstTurn(world);
    for (const message of ['second', 'third'])
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: `waiting-${message}`,
        payload: { ...payload, message },
      });
    const before = sends.length;
    await emit(
      world,
      'runtime.error',
      {
        turnId: 'turn-1',
        kind: 'auth',
        severity: 'error',
        code: 'engine-sign-in-required',
        message: 'Failed to authenticate: OAuth session expired',
      },
      first,
    );
    await settle(world);
    // Each of them would only be refused as well.
    expect(sends.slice(before)).toEqual([]);
    // “Send again” of the refused message doesn't line up behind them.
    expect(world.inbox.mustQueue(THREAD)).toBe(false);

    world.adapter.nextProviderTurnId = 'turn-again';
    await world.service.dispatch({
      type: 'sendTurn',
      input: { threadId: THREAD, input: 'first again', clientTurnId: 'again' },
    });
    const again = world.adapter.entered.at(-1);
    await emit(
      world,
      'turn.started',
      { turnId: 'turn-again', prompt: 'first again' },
      again,
    );
    expect(world.inbox.mustQueue(THREAD)).toBe(true);
    expect(sends.slice(before)).toEqual(['first again']);
    world.adapter.nextProviderTurnId = 'turn-second';
    await emit(
      world,
      'turn.completed',
      { turnId: 'turn-again', finishReason: 'stop' },
      again,
    );
    await eventuallyTrue(() => sends.slice(before).length > 1, 5_000);
    expect(sends.slice(before)).toEqual(['first again', 'second']);
  });

  test.each([
    ['the same Agent and folder', true, {}, 'placed'],
    ['another Agent or folder', false, {}, 'refused'],
    [
      'the same, for an automation step',
      true,
      { serverAutomationIntentId: 'a'.repeat(64) },
      'refused',
    ],
  ] as const)(
    'a message written for a session whose sign-in was refused, in a successor with %s',
    async (_name, same, extra, state) => {
      let current = THREAD;
      const compared: string[][] = [];
      const started: string[][] = [];
      const world = boot(path(), {
        currentSessionId: () => current,
        sameSessionBinding: (...pair) => {
          compared.push(pair);
          return same;
        },
        automation: undefined,
        start: async ({ threadId, payload: sent }) => {
          started.push([threadId, sent.message]);
          return {
            outcome: 'started',
            conversationId: THREAD,
            sessionId: threadId,
            turnId: 'turn-waiting',
          };
        },
      });
      const first = await runningFirstTurn(world);
      world.store.threadInboxStore().submit({
        conversationId: THREAD,
        clientTurnId: 'waiting',
        payload: { ...payload, expectedInboxSessionId: THREAD, ...extra },
        now: Date.now(),
      });
      await emit(
        world,
        'runtime.error',
        {
          turnId: 'turn-1',
          kind: 'auth',
          severity: 'error',
          code: 'engine-sign-in-required',
          message: 'Failed to authenticate: OAuth session expired',
        },
        first,
      );
      await settle(world);
      expect(world.inbox.entry(THREAD, 'waiting')).toMatchObject({
        state: 'queued',
      });
      // Signed in: the engine goes on in a new Session.
      current = 'successor-session';
      expect(world.inbox.keyBindingChanged(THREAD, 'waiting', OWNER)).toBe(
        state === 'refused',
      );
      world.inbox.nudge(THREAD);
      await world.inbox.idle();
      expect(world.inbox.entry(THREAD, 'waiting')).toMatchObject({
        state: state === 'placed' ? 'sent' : 'refused',
      });
      expect(started).toEqual(
        state === 'placed' ? [['successor-session', payload.message]] : [],
      );
      if (!('serverAutomationIntentId' in extra))
        expect(compared[0]).toEqual([THREAD, 'successor-session']);
    },
  );

  test('after a turn failed, everything that waited goes on in the new Session, in order', async () => {
    let current = THREAD;
    const started: string[][] = [];
    const world = boot(path(), {
      currentSessionId: () => current,
      sameSessionBinding: () => true,
      start: async ({ threadId, payload: sent }) => {
        // The failed Session takes no more turns: the first message opens a
        // new one, and what waits behind it was written for the old one.
        if (current === THREAD) current = 'successor-session';
        started.push([threadId, sent.message]);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: current,
          turnId: `turn-${started.length + 1}`,
        };
      },
    });
    const first = await runningFirstTurn(world);
    for (const message of ['One', 'Two', 'Three'])
      world.store.threadInboxStore().submit({
        conversationId: THREAD,
        clientTurnId: message,
        payload: { ...payload, message, expectedInboxSessionId: THREAD },
        now: Date.now(),
      });
    await emit(
      world,
      'runtime.error',
      {
        turnId: 'turn-1',
        kind: 'provider_error',
        severity: 'error',
        code: 'station_agent_turn_unavailable',
        message: 'The Station agent could not finish this turn.',
      },
      first,
    );
    await vi.waitFor(() => {
      world.inbox.nudge(THREAD);
      expect(started.map(([, message]) => message)).toEqual([
        'One',
        'Two',
        'Three',
      ]);
    });
    await world.inbox.idle();
    for (const key of ['One', 'Two', 'Three'])
      expect(world.inbox.entry(THREAD, key)).toMatchObject({ state: 'sent' });
  });

  test('an error that a turn got over does not let a message follow into another Session', async () => {
    let current = THREAD;
    const started: string[] = [];
    const world = boot(path(), {
      currentSessionId: () => current,
      sameSessionBinding: () => true,
      start: async ({ threadId, payload: sent }) => {
        started.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: threadId,
          turnId: 'turn-waiting',
        };
      },
    });
    const first = await runningFirstTurn(world);
    await emit(
      world,
      'runtime.error',
      {
        turnId: 'turn-1',
        kind: 'provider_error',
        severity: 'error',
        code: 'station_agent_turn_failed',
        message: 'The model provider returned an error (HTTP 500).',
      },
      first,
    );
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, first);
    await world.inbox.idle();
    world.store.threadInboxStore().submit({
      conversationId: THREAD,
      clientTurnId: 'waiting',
      payload: { ...payload, expectedInboxSessionId: THREAD },
      now: Date.now(),
    });
    // The conversation went on elsewhere for a reason of its own.
    current = 'another-session';
    world.inbox.nudge(THREAD);
    await settle(world);
    expect(world.inbox.entry(THREAD, 'waiting')).toMatchObject({
      state: 'refused',
      reasonCode: 'conversation_binding_changed',
    });
    expect(started).toEqual([]);
  });

  test('a competing edit after the idle check begins needs a fresh placement decision', async () => {
    const file = path();
    let edit: (() => void) | undefined;
    const world = boot(file, {
      retryDelaysMs: [],
      coordinatorBusy: () => {
        edit?.();
        return false;
      },
    });
    await startSession(world);
    await world.inbox.idle();
    const store = world.store.threadInboxStore();
    const created = store.submit({
      conversationId: THREAD,
      clientTurnId: 'editing',
      payload,
      now: 1,
    });
    if (created.kind !== 'accepted')
      throw new Error('Expected a queued request.');
    const second = new DatabaseSync(file);
    try {
      const other = createSqliteThreadInboxStore(second);
      const revised = { ...payload, message: 'Revised while waiting' };
      const observed: string[] = [];
      world.store.observeCommits({
        inboxChanged: () => observed.push(other.list(THREAD)[0]!.state),
      });
      edit = () => {
        edit = undefined;
        other.edit(created.entry, revised, created.entry.updatedAt);
      };
      world.inbox.nudge(THREAD);
      await world.inbox.idle();
      expect(store.read(THREAD, 'editing')).toMatchObject({
        state: 'queued',
        digest: created.entry.digest,
        updatedAt: created.entry.updatedAt,
        payload: JSON.stringify(revised),
      });
      expect(
        store.refuseQueued(created.entry, { reasonCode: 'old' }, 2),
      ).toEqual({ kind: 'stale' });
      expect(observed).toEqual([]);
      expect(sends).toEqual([]);
      world.inbox.nudge(THREAD);
      await world.inbox.idle();
      expect(observed).toEqual(['placing', 'placed']);
      expect(sends).toEqual([revised.message]);
    } finally {
      second.close();
    }
  });

  test.each([FOLLOW_UP, 'an edited request'])(
    'Send again retains the original ambient context with %s',
    async (message) => {
      const placed: ThreadInboxPayload[] = [];
      const world = boot(path(), {
        placementRefusal: ({ clientTurnId }) =>
          clientTurnId === 'old'
            ? { reasonCode: 'engine_disabled', reason: 'Off' }
            : undefined,
        start: async ({ payload: sent }) => {
          placed.push(sent);
          return {
            outcome: 'started',
            conversationId: THREAD,
            sessionId: THREAD,
            turnId: 'turn-2',
          };
        },
      });
      await startSession(world);
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'old',
        payload: { ...payload, ambientContext: 'Selected route: ferry' },
      });
      await world.inbox.idle();
      expect(world.inbox.entry(THREAD, 'old')?.state).toBe('refused');
      expect(
        world.inbox.resendRefused(
          {
            conversationId: THREAD,
            clientTurnId: 'old',
            payload: { ...payload, message },
          },
          FOLLOW_UP,
        ).kind,
      ).toBe('accepted');
      await world.inbox.idle();
      expect(placed).toMatchObject([
        { message, ambientContext: 'Selected route: ferry' },
      ]);
    },
  );

  test('Send again keeps the chosen model and goes to the end, once however often it is pressed', async () => {
    let off = true;
    const world = boot(path(), {
      placementRefusal: () =>
        off ? { reasonCode: 'engine_disabled', reason: 'Off' } : undefined,
    });
    await startSession(world);
    const chosen = { ...payload, model: { override: 'harbour-small' } };
    world.inbox.submit({
      conversationId: THREAD,
      clientTurnId: 'old',
      payload: chosen,
    });
    await world.inbox.idle();
    expect(world.inbox.entry(THREAD, 'old')?.state).toBe('refused');
    off = false;
    // Another turn runs, so what is queued now waits behind it.
    await world.service.dispatch({
      type: 'sendTurn',
      input: { threadId: THREAD, input: 'read', clientTurnId: 'running' },
    });
    await emit(
      world,
      'turn.started',
      { turnId: 'turn-1', prompt: 'read' },
      world.adapter.entered[0],
    );
    for (const key of ['first', 'second', 'third']) queueFollowUp(world, key);
    const again = () =>
      world.inbox.resendRefused(
        { conversationId: THREAD, clientTurnId: 'old', payload },
        FOLLOW_UP,
      );
    expect(again().kind).toBe('accepted');
    again();
    const waiting = world.inbox
      .list(THREAD, OWNER)
      .filter((entry) => entry.state === 'queued');
    expect(waiting.map((entry) => entry.position)).toEqual([1, 2, 3, 4]);
    expect(waiting.slice(0, 3).map((entry) => entry.clientTurnId)).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect(waiting[3]).toMatchObject({ model: 'harbour-small' });
  });

  test('moving another message ahead of a paused start lets it go at once without retrying the failed message', async () => {
    const attempts: string[] = [];
    const world = boot(path(), {
      retryDelaysMs: [60000],
      start: async ({ clientTurnId }) => {
        attempts.push(clientTurnId);
        if (clientTurnId === 'first') throw new Error('not ready');
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-2',
        };
      },
    });
    await startSession(world);
    queueFollowUp(world, 'first');
    await world.inbox.idle();
    queueFollowUp(world, 'second');
    await world.inbox.idle();
    expect(attempts).toEqual(['first']);
    expect(world.inbox.moveQueued(THREAD, 'second', 'first', 'up', OWNER)).toBe(
      true,
    );
    await world.inbox.idle();
    expect(attempts).toEqual(['first', 'second']);
  });

  test('moves adjacent queued messages and rejects a stale repeat', async () => {
    const world = boot(path());
    await runningFirstTurn(world);
    queueFollowUp(world, 'first');
    queueFollowUp(world, 'second');
    const store = world.store.threadInboxStore();
    const beforeMove = store.list(THREAD);
    expect(beforeMove.map((row) => row.key)).toEqual(['first', 'second']);
    expect(world.inbox.moveQueued(THREAD, 'second', 'first', 'up', OWNER)).toBe(
      true,
    );
    for (const row of beforeMove) {
      expect(store.claimExpected(row, THREAD, Date.now())).toEqual({
        kind: 'stale',
      });
      expect(
        store.refuseQueued(row, { reasonCode: 'old' }, Date.now()),
      ).toEqual({ kind: 'stale' });
    }
    expect(world.inbox.moveQueued(THREAD, 'second', 'first', 'up', OWNER)).toBe(
      false,
    );
    expect(
      world.inbox
        .list(THREAD, OWNER)
        .map((entry) => [entry.clientTurnId, entry.position]),
    ).toEqual([
      ['second', 1],
      ['first', 2],
    ]);
  });

  test('keeps the queued message on a stale steer and withdraws it on acceptance', async () => {
    let fidelity: 'none' | 'native' = 'none';
    const world = boot(path(), { steerFidelity: () => fidelity });
    const turn = await runningFirstTurn(world);
    queueFollowUp(world, 'waiting');
    const input = {
      conversationId: THREAD,
      clientTurnId: 'promoted',
      payload,
      expectedTurn: world.inbox.currentSteerTarget(THREAD)!,
    };
    expect(
      (
        await world.inbox.promoteQueued(
          { ...input, expectedTurn: 'stale' },
          'waiting',
        )
      ).outcome,
    ).toBe('stale-head');
    expect(world.store.threadInboxStore().read(THREAD, 'waiting')?.state).toBe(
      'queued',
    );
    expect((await world.inbox.promoteQueued(input, 'waiting')).outcome).toBe(
      'steering-unavailable',
    );
    expect(world.store.threadInboxStore().read(THREAD, 'waiting')?.state).toBe(
      'queued',
    );
    const earlierHead = world.inbox.currentHead(THREAD);
    await emit(
      world,
      'content.text-delta',
      { turnId: 'turn-1', delta: 'still working' },
      turn,
    );
    expect(world.inbox.currentHead(THREAD)).not.toBe(earlierHead);
    fidelity = 'native';
    expect((await world.inbox.promoteQueued(input, 'waiting')).outcome).toBe(
      'queued',
    );
    expect(world.store.threadInboxStore().read(THREAD, 'waiting')?.state).toBe(
      'cancelled',
    );
    expect(world.store.threadInboxStore().read(THREAD, 'promoted')?.kind).toBe(
      'steer',
    );
    expect((await world.inbox.promoteQueued(input, 'waiting')).outcome).toBe(
      'conflict',
    );
    world.store.threadInboxStore().submit({
      conversationId: THREAD,
      clientTurnId: 'advance-retention',
      kind: 'display',
      payload,
      now: Date.now() + 8 * 24 * 60 * 60 * 1000,
    });
    expect(queueFollowUp(world, 'waiting').outcome).toBe('conflict');
    expect(() =>
      world.service.readPendingConversationSubmission(
        THREAD,
        'waiting',
        INTERNAL_SESSION_READ_SCOPE,
        OWNER,
      ),
    ).toThrow(ClientTurnInputConflictError);
  });

  test.each(['none', 'missing', 'missing-metadata'] as const)(
    'steer dispatch refuses %s steering declaration even for a native-named provider',
    async (declaration) => {
      const world = boot(path());
      await runningFirstTurn(world);
      const metadata = world.adapter.metadata;
      if (declaration === 'missing-metadata')
        Reflect.deleteProperty(world.adapter, 'metadata');
      else
        metadata.durability =
          declaration === 'missing' ? undefined : EXTERNAL_ENGINE_DURABILITY;
      try {
        const result = await world.service.dispatchWithReceipt({
          type: 'steerTurn',
          threadId: THREAD,
          turnId: 'turn-1',
          input: 'must not steer',
          clientInputId: 'profile-none',
        });
        expect(result.result).toMatchObject({ outcome: 'unsupported-engine' });
        expect(world.adapter.steers).toEqual([]);
      } finally {
        Reflect.set(world.adapter, 'metadata', metadata);
      }
    },
  );

  test('an absent adapter or Session remains unknown and refuses steering before effect', async () => {
    const world = boot(path());
    expect(
      world.service.durabilityProfileForProvider('missing-engine'),
    ).toBeUndefined();
    expect(await world.service.steerFidelityForThread('missing-session')).toBe(
      'none',
    );
    // A person's steer into a Session nobody can read is refused as not
    // found, and one with no sender by the engine rule; both before any
    // effect.
    await expect(
      world.service.dispatchWithReceipt(
        {
          type: 'steerTurn',
          threadId: 'missing-session',
          input: 'must not steer',
        },
        { userId: OWNER },
      ),
    ).rejects.toThrow('Session not found: missing-session');
    await expect(
      world.service.dispatchWithReceipt({
        type: 'steerTurn',
        threadId: 'missing-session',
        input: 'must not steer',
      }),
    ).rejects.toMatchObject({ code: 'engine_owner_only' });
    expect(world.adapter.steers).toEqual([]);
  });

  test('a removed adapter refuses steering a recorded live Session without replay or a crash', async () => {
    const world = boot(path());
    await runningFirstTurn(world);
    vi.spyOn(world.registry, 'get').mockReturnValue(undefined);
    expect(
      world.service.durabilityProfileForProvider('claude'),
    ).toBeUndefined();
    const result = await world.service.dispatchWithReceipt({
      type: 'steerTurn',
      threadId: THREAD,
      turnId: 'turn-1',
      input: 'must not steer',
    });
    expect(result.result).toMatchObject({ outcome: 'unsupported-engine' });
    expect(world.adapter.steers).toEqual([]);
  });

  test('a completed Session read without an adapter declaration refuses queued steering', async () => {
    let world: World;
    world = boot(path(), {
      steerFidelity: (threadId) =>
        world.service.steerFidelityForThread(threadId),
      inspectSteer: (input) => world.store.readSteerInput(input),
      steer: async ({ threadId, turnId, clientInputId, payload }) => {
        const result = await world.service.dispatchWithReceipt(
          {
            type: 'steerTurn',
            threadId,
            turnId,
            clientInputId,
            input: payload.message,
          },
          { userId: payload.actor.userId },
        );
        if (!result.result || !('outcome' in result.result))
          throw new Error('Steer dispatch did not return a placement outcome.');
        return result.result;
      },
    });
    await runningFirstTurn(world);
    delete world.adapter.metadata.durability;
    world.inbox.submitSteer({
      conversationId: THREAD,
      clientTurnId: 'missing-profile',
      payload,
      expectedHead: world.inbox.currentHead(THREAD),
    });
    await world.inbox.idle();
    expect(world.inbox.list(THREAD)).toMatchObject([
      {
        state: 'refused',
        reasonCode: 'unsupported-engine',
        message: FOLLOW_UP,
      },
    ]);
    expect(world.adapter.steers).toEqual([]);
    world.adapter.metadata.durability = STEERING_ENGINE_DURABILITY;
    await world.inbox.reconcile();
    expect(world.adapter.steers).toEqual([]);
  });

  test.each(['follow-up first', 'steer first'] as const)(
    'a steer reaches the open turn before its queued follow-up (%s)',
    async (order) => {
      let world: World;
      let allowSteer!: () => void;
      let steerIsWaiting!: () => void;
      const waiting = new Promise<void>((resolve) => {
        steerIsWaiting = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        allowSteer = resolve;
      });
      world = boot(path(), {
        steerFidelity: (threadId) =>
          world.service.steerFidelityForThread(threadId),
        inspectSteer: (input) => world.store.readSteerInput(input),
        steer: async ({ threadId, turnId, clientInputId, payload }) => {
          steerIsWaiting();
          await ready;
          const dispatched = await world.service.dispatchWithReceipt(
            {
              type: 'steerTurn',
              threadId,
              turnId,
              clientInputId,
              input: payload.message,
            },
            { userId: payload.actor.userId },
          );
          if (!dispatched.result || !('outcome' in dispatched.result))
            throw new Error('Steer dispatch did not return an outcome.');
          return dispatched.result;
        },
      });
      const turn = await runningFirstTurn(world);
      const steerText = 'Keep using the current turn';
      const expectedHead = world.inbox.currentSteerHead(THREAD);
      if (!expectedHead) throw new Error('The first turn has no steering head');
      await emit(
        world,
        'content.text-delta',
        { turnId: 'turn-1', delta: 'streaming' },
        turn,
      );
      if (order === 'follow-up first') {
        expect(queueFollowUp(world).outcome).toBe('queued');
      }
      try {
        expect(
          world.inbox.submitSteer({
            conversationId: THREAD,
            clientTurnId: 'priority-steer',
            payload: { ...payload, message: steerText },
            expectedHead,
          }).outcome,
        ).toBe('queued');
        await waiting;
        if (order === 'steer first') {
          expect(queueFollowUp(world).outcome).toBe('queued');
        }
        expect(
          world.store.threadInboxStore().read(THREAD, 'follow-up-1')?.state,
        ).toBe('queued');
        expect(world.adapter.steers).toEqual([]);
        expect(sends).toEqual(['read the file']);
      } finally {
        allowSteer();
      }
      await world.inbox.idle();
      expect(world.adapter.steers).toEqual([steerText]);
      expect(sends).toEqual(['read the file']);
      expect(
        world.store.readSteerInput({
          threadId: THREAD,
          turnId: 'turn-1',
          clientInputId: 'priority-steer',
          input: steerText,
        }),
      ).toMatchObject({ outcome: 'steered' });
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, turn);
      await settle(world);
      expect(sends).toEqual(['read the file', FOLLOW_UP]);
      expect(world.adapter.steers).toEqual([steerText]);
    },
  );

  test('the inbox drives a scripted adapter through the real receipted orchestration dispatch', async () => {
    const file = path();
    let world: World;
    const ports: Partial<ThreadInboxDeliveryPorts> = {
      steerFidelity: (threadId) =>
        world.service.steerFidelityForThread(threadId),
      inspectSteer: (input) => world.store.readSteerInput(input),
      steer: async ({ threadId, turnId, clientInputId, payload }) => {
        const dispatched = await world.service.dispatchWithReceipt(
          {
            type: 'steerTurn',
            threadId,
            turnId,
            clientInputId,
            input: payload.message,
          },
          { userId: payload.actor.userId },
        );
        return dispatched.result as { outcome: string; turnId?: string };
      },
    };
    world = boot(file, ports);
    await runningFirstTurn(world);
    const expectedHead = world.inbox.currentHead(THREAD);
    const input = {
      conversationId: THREAD,
      clientTurnId: 'real-dispatch-steer',
      payload,
      expectedHead,
    };
    expect(world.inbox.submitSteer(input).outcome).toBe('queued');
    await world.inbox.idle();
    expect(world.adapter.steers).toEqual([FOLLOW_UP]);
    expect(
      world.store.readSteerInput({
        threadId: THREAD,
        clientInputId: input.clientTurnId,
        input: FOLLOW_UP,
        turnId: 'turn-1',
      }),
    ).toMatchObject({ outcome: 'steered' });
    await crash(world);
    world = boot(file, ports);
    await world.inbox.reconcile();
    expect(world.inbox.submitSteer(input).outcome).toBe('queued');
    await world.inbox.idle();
    expect(world.adapter.steers).toEqual([]);
  });

  test('rejects a stale expected head without writing an inbox entry', async () => {
    const world = boot(path());
    await runningFirstTurn(world);
    const currentHead = world.inbox.currentHead(THREAD);
    expect(currentHead).not.toBe(JSON.stringify([THREAD, 0]));
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'stale-head',
        payload,
        expectedHead: JSON.stringify([THREAD, 0]),
      }),
    ).toEqual({ outcome: 'stale-head', currentHead });
    expect(world.inbox.list(THREAD)).toEqual([]);
  });

  test.each(['steer', 'steer with a turn head', 'follow-up'] as const)(
    '%s cannot reuse a predecessor head with the same sequence',
    async (kind) => {
      let current = THREAD;
      const world = boot(path(), {
        currentSessionId: () => current,
        headSequence: () => 1,
      });
      await runningFirstTurn(world);
      const expectedHead =
        kind === 'steer with a turn head'
          ? world.inbox.currentSteerHead(THREAD)
          : world.inbox.currentHead(THREAD);
      if (!expectedHead) throw new Error('The predecessor has no head');
      current = 'successor-session';
      expect(
        (kind !== 'follow-up'
          ? world.inbox.submitSteer.bind(world.inbox)
          : world.inbox.submit.bind(world.inbox))({
          conversationId: THREAD,
          clientTurnId: 'old-session-head',
          payload,
          expectedHead,
        }),
      ).toEqual({
        outcome: 'stale-head',
        currentHead: world.inbox.currentHead(THREAD),
      });
      expect(world.inbox.list(THREAD)).toEqual([]);
    },
  );

  test('replays the same keyed submission after the conversation head advances', async () => {
    const world = boot(path());
    const turn = await runningFirstTurn(world);
    const expectedHead = world.inbox.currentHead(THREAD);
    const input = {
      conversationId: THREAD,
      clientTurnId: 'head-retry',
      payload,
      expectedHead,
    };
    expect(world.inbox.submit(input)).toMatchObject({ outcome: 'queued' });
    expect(
      JSON.parse(
        world.store.threadInboxStore().read(THREAD, input.clientTurnId)!
          .payload,
      ),
    ).toMatchObject({ expectedHead });
    await emit(
      world,
      'turn.started',
      { turnId: 'turn-1', prompt: 'later', inputKind: 'steer' },
      turn,
    );
    expect(world.inbox.currentHead(THREAD)).not.toBe(expectedHead);
    expect(world.inbox.submit(input)).toMatchObject({ outcome: 'queued' });
    expect(
      world.inbox.submit({ ...input, expectedHead: `${expectedHead}-changed` }),
    ).toEqual({ outcome: 'conflict' });
    expect(world.inbox.list(THREAD)).toHaveLength(1);
  });

  test.each([
    'deliver',
    'conflict',
    'hold',
    'wrong-turn',
    'ambiguous',
    'policy-throw',
    'dispatch-error',
    'turn-end',
    'ended-before-model',
    'compacted',
    'duplicate',
    'crash-replay',
    'stream-restart',
  ] as const)(
    'the Station post-tool loop applies the durable steer decision %s',
    async (mode) => {
      const conflict = mode === 'conflict';
      const held = ['hold', 'wrong-turn', 'ambiguous'].includes(mode);
      const refused = mode === 'policy-throw';
      const requestFailed = mode === 'dispatch-error';
      const ended = mode === 'turn-end';
      const endedBeforeModel = mode === 'ended-before-model';
      const file = path();
      let receiptReads = 0;
      const world = boot(file, {
        steerFidelity: () => 'emulated',
        ...(endedBeforeModel
          ? { subscribe: () => () => {}, retryDelaysMs: [60_000] }
          : {}),
        ...(mode === 'hold' ? { postToolMaySteer: () => false } : {}),
        ...(refused
          ? {
              placementRefusal: () => {
                throw new Error('policy unavailable');
              },
            }
          : {}),
        inspectSteer: () => {
          if (conflict && ++receiptReads > 1)
            throw new ClientTurnInputConflictError();
          return undefined;
        },
      });
      const owner = await runningFirstTurn(world);
      const other =
        mode === 'ambiguous'
          ? boot(path(), { steerFidelity: () => 'emulated' })
          : undefined;
      if (other) await runningFirstTurn(other);
      const memoryHome = makeTempDir('station-inbox-memory-');
      const memory = new FileMemoryAdapter({ projectHomeDir: memoryHome });
      const acknowledgementMemory = [
        'duplicate',
        'crash-replay',
        'stream-restart',
      ].includes(mode)
        ? new Memory({
            storage:
              mode === 'crash-replay' ? durableAgentMemory(memory) : memory,
          })
        : undefined;
      const memoryWrites = acknowledgementMemory
        ? vi.spyOn(acknowledgementMemory, 'addMessages')
        : undefined;
      let nestedPreparation: PrepareStepFunction | undefined;
      const capturedSteps: Array<{
        step: Parameters<PrepareStepFunction>[0];
        messages: unknown;
      }> = [];
      const database =
        mode === 'crash-replay'
          ? new DatabaseSync(join(memoryHome, 'steers.sqlite'))
          : undefined;
      database?.exec(
        'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON',
      );
      const journal = database && openSqliteAgentJournal({ database });
      let dead = false;
      const identity = {
        id: 'steer-original',
        pid: 123,
        birth: 'original',
        identityKind: 'exact' as const,
      };
      const liveness = (candidate: { id: string }) =>
        dead && candidate.id === identity.id
          ? ('dead' as const)
          : ('live' as const);
      const key = {
        scopeId: 'station',
        conversationId: THREAD,
        invocationId: 'steer-replay',
      };
      const lease =
        journal &&
        (await createAgentRuntime({
          journal,
          owner: identity,
          liveness,
          implementation: 'steer-proof/1',
        }).start({ key, input: 'original', implementation: 'steer-proof/1' }));
      if (lease) {
        await memory.createConversation({
          id: THREAD,
          userId: OWNER,
          resourceId: 'inbox-proof',
          title: 'Crash replay',
          metadata: {},
        });
        await persistDurableAuthoredMessage(
          lease,
          memory,
          'read the file',
          OWNER,
        );
      }
      let repeatedModel: LanguageModelV3 | undefined;
      let entered!: () => void;
      let resume!: () => void;
      const requestEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const requestResumed = new Promise<void>((resolve) => {
        resume = resolve;
      });
      let calls = 0;
      const usage = {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 0, reasoning: 0 },
      };
      const model = new MockLanguageModelV3({
        doStream: async () => {
          const round = calls++;
          if (round === 1 && !held && !conflict && !refused) {
            expect(world.inbox.list(THREAD)).toMatchObject([
              { state: 'sending' },
            ]);
            if (ended) {
              entered();
              await requestResumed;
            }
            if (requestFailed)
              throw new APICallError({
                message: 'model request failed before acknowledgement',
                url: 'https://model.fixture',
                requestBodyValues: {},
                isRetryable: true,
              });
          }
          return {
            stream: simulateReadableStream<LanguageModelV3StreamPart>({
              chunks:
                round < 2
                  ? [
                      {
                        type: 'tool-call' as const,
                        toolCallId: `tool-${round}`,
                        toolName: 'inspect',
                        input: '{}',
                      },
                      {
                        type: 'finish' as const,
                        finishReason: {
                          unified: 'tool-calls' as const,
                          raw: 'tool_calls',
                        },
                        usage,
                      },
                    ]
                  : [
                      { type: 'text-start' as const, id: 'answer' },
                      {
                        type: 'text-delta' as const,
                        id: 'answer',
                        delta: 'done',
                      },
                      { type: 'text-end' as const, id: 'answer' },
                      {
                        type: 'finish' as const,
                        finishReason: { unified: 'stop' as const, raw: 'stop' },
                        usage,
                      },
                    ],
            }),
          };
        },
      });
      let tools = 0;
      const agent = await new VoltAgentFramework().createTempAgent({
        purpose: 'agent-run',
        name: 'inbox-proof',
        memoryAdapter: memory,
        hooks: { beforeToolCall: async () => true },
        instructions: 'Use inspect.',
        model,
        maxSteps: 3,
        tools: [
          {
            name: 'inspect',
            description: 'Inspect',
            parameters: { type: 'object', properties: {} },
            execute: async () => {
              if (tools++ === 0) {
                world.inbox.submitSteer({
                  conversationId: THREAD,
                  clientTurnId: 'post-tool',
                  payload: { ...payload, authoredBy: 'person' },
                  expectedHead: world.inbox.currentHead(THREAD),
                });
                await world.inbox.idle();
                expect(world.inbox.list(THREAD)).toMatchObject([
                  { state: 'queued' },
                ]);
              }
              return 'result';
            },
          },
        ],
      });
      const invoke = () =>
        runWithAuthorizedTurnCorrelation(
          {
            accountId: OWNER,
            sessionId: THREAD,
            turnId: mode === 'wrong-turn' ? 'old-turn' : 'turn-1',
            correlationId: 'post-tool-proof',
          },
          async () => {
            const result = await agent.streamText('read the file', {
              conversationId: THREAD,
              userId: OWNER,
              prepareStep: (async (step) => {
                if (endedBeforeModel) {
                  nestedPreparation ??= createInboxStepPreparation();
                  const prepared = await nestedPreparation(step);
                  if (step.stepNumber === 1)
                    await replaceRunningTurn(world, owner, 'turn-1');
                  return prepared;
                }
                if (
                  ['duplicate', 'crash-replay', 'stream-restart'].includes(mode)
                ) {
                  nestedPreparation ??= createInboxStepPreparation(undefined, {
                    memory: acknowledgementMemory,
                    userId: OWNER,
                    conversationId: THREAD,
                  });
                  const prepared = await nestedPreparation(step);
                  capturedSteps.push({
                    step: { ...step, messages: structuredClone(step.messages) },
                    messages: prepared?.messages ?? step.messages,
                  });
                  const candidate = prepared?.model;
                  if (
                    candidate &&
                    typeof candidate !== 'string' &&
                    candidate.specificationVersion === 'v3'
                  )
                    repeatedModel ??= candidate;
                  return prepared;
                }
                if (mode === 'compacted' && step.stepNumber >= 2) {
                  const reply = step.messages.findIndex(
                    (message) =>
                      message.role === 'assistant' &&
                      Array.isArray(message.content) &&
                      message.content.some(
                        (part) =>
                          part.type === 'tool-call' &&
                          part.toolCallId === 'tool-1',
                      ),
                  );
                  if (reply < 0)
                    throw new Error(
                      'The compaction fixture has no later model reply.',
                    );
                  return {
                    messages: [
                      ...step.messages.filter(
                        (message) => message.role === 'system',
                      ),
                      ...step.messages.slice(reply),
                    ],
                  };
                }
                return undefined;
              }) satisfies PrepareStepFunction,
            });
            for await (const _chunk of result.fullStream) {
              /* Drain the real loop. */
            }
            await Promise.all([result.text, result.usage, result.finishReason]);
          },
        );
      const run = lease ? runWithAgentTurn(lease, invoke) : invoke();
      if (endedBeforeModel) {
        await run;
        expect(calls).toBe(1);
        expect(world.inbox.list(THREAD)).toMatchObject([
          { state: 'refused', reasonCode: 'steer_turn_ended' },
        ]);
        return;
      }
      if (ended) {
        await requestEntered;
        try {
          await emit(
            world,
            'turn.completed',
            {
              turnId: 'turn-1',
              outputText: 'ended before dispatch acknowledgement',
            },
            owner,
          );
          await world.inbox.idle();
          expect(world.inbox.list(THREAD)).toMatchObject([
            { state: 'unconfirmed' },
          ]);
        } finally {
          resume();
          await run;
        }
      } else await run;
      other?.inbox.stop();
      if (requestFailed || ended) {
        expect(calls).toBe(requestFailed ? 2 : 3);
        expect(world.inbox.list(THREAD)).toMatchObject([
          { state: 'unconfirmed', reasonCode: 'may_have_been_sent' },
        ]);
        expect(
          world.store
            .listEventPayloads(THREAD, ['turn.started'])
            .filter(
              (event) =>
                event.method === 'turn.started' && event.inputKind === 'steer',
            ),
        ).toEqual([]);
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: 'F2',
          payload: { ...payload, message: 'follow-up F2' },
        });
        if (!ended)
          await emit(
            world,
            'turn.completed',
            { turnId: 'turn-1', outputText: 'model request failed' },
            owner,
          );
        await world.inbox.idle();
        expect(followUpSends()).toEqual([]);
        expect(world.inbox.cancel(THREAD, 'post-tool', OWNER).kind).toBe(
          'cancelled',
        );
        await settle(world);
        expect(sends).toEqual(['read the file', 'follow-up F2']);
        expect(world.inbox.list(THREAD)).toContainEqual(
          expect.objectContaining({ clientTurnId: 'F2', state: 'sent' }),
        );
        return;
      }
      expect(calls).toBe(3);
      if (mode === 'stream-restart') {
        expect(nestedPreparation).toBeDefined();
        const beforeRestart = capturedSteps.length;
        await invoke();
        expect(calls).toBe(4);
        const restarted = capturedSteps[beforeRestart]!;
        expect(restarted.step.stepNumber).toBe(0);
        expect(restarted.messages).toEqual(restarted.step.messages);
      }
      if (mode === 'crash-replay') {
        expect(journal).toBeDefined();
        lease!.pause();
        dead = true;
        await journal!.close();
        const reopened = openSqliteAgentJournal({ database: database! });
        const successor = createAgentRuntime({
          journal: reopened,
          owner: { ...identity, id: 'steer-successor', birth: 'successor' },
          liveness,
          implementation: 'steer-proof/1',
        });
        const recovered = await successor.recover(key);
        if (typeof recovered === 'string')
          throw new Error(`Recovery refused: ${recovered}`);
        try {
          nestedPreparation = undefined;
          await persistDurableAuthoredMessage(
            recovered,
            memory,
            'read the file',
            OWNER,
          );
          await runWithAgentTurn(recovered, invoke);
          expect(capturedSteps).toHaveLength(6);
          expect(
            capturedSteps.slice(3).map((captured) => captured.messages),
          ).toEqual(
            capturedSteps.slice(0, 3).map((captured) => captured.messages),
          );
          await flushDurableAgentMemory(recovered);
          expect(
            (await memory.getMessages(OWNER, THREAD)).filter(
              (message) =>
                message.role === 'user' &&
                message.parts.some(
                  (part: UIMessage['parts'][number]) =>
                    part.type === 'text' && part.text === FOLLOW_UP,
                ),
            ),
          ).toHaveLength(1);
          expect(model.doStreamCalls).toHaveLength(3);
        } finally {
          await reopened.close();
          database!.close();
        }
      }
      if (mode === 'duplicate') {
        if (!repeatedModel)
          throw new Error(
            'The fixture did not capture a carrying model request.',
          );
        await expect(
          repeatedModel.doStream(model.doStreamCalls[1]),
        ).rejects.toThrow('already attempted');
        expect(model.doStreamCalls).toHaveLength(3);
        expect(memoryWrites).toHaveBeenCalledTimes(1);
      }
      if (!held && !conflict && !refused) {
        expect(
          world.store.listEventPayloads(THREAD, ['turn.started']),
        ).toContainEqual(
          expect.objectContaining({
            inputKind: 'steer',
            prompt: FOLLOW_UP,
            authoredBy: 'person',
          }),
        );
        expect(await memory.getMessages(OWNER, THREAD)).toContainEqual(
          expect.objectContaining({
            role: 'user',
            parts: [{ type: 'text', text: FOLLOW_UP }],
          }),
        );
      }
      for (const call of model.doStreamCalls.slice(1)) {
        expect(
          call.prompt.filter(
            (message) =>
              message.role === 'user' &&
              message.content.some(
                (part) => part.type === 'text' && part.text === FOLLOW_UP,
              ),
          ),
        ).toHaveLength(conflict || held || refused ? 0 : 1);
        if (!conflict && !held && !refused) {
          const steer = call.prompt.findIndex(
            (message) =>
              message.role === 'user' &&
              message.content.some(
                (part) => part.type === 'text' && part.text === FOLLOW_UP,
              ),
          );
          const anchor = call.prompt.findIndex(
            (message) =>
              message.role === 'tool' &&
              message.content.some(
                (part) =>
                  part.type === 'tool-result' && part.toolCallId === 'tool-0',
              ),
          );
          const reply = call.prompt.findIndex(
            (message) =>
              message.role === 'assistant' &&
              message.content.some(
                (part) =>
                  part.type === 'tool-call' && part.toolCallId === 'tool-1',
              ),
          );
          if (anchor >= 0) expect(steer).toBe(anchor + 1);
          else expect(mode).toBe('compacted');
          if (reply >= 0) expect(steer).toBeLessThan(reply);
        }
      }
      expect(world.inbox.list(THREAD)).toMatchObject([
        held
          ? { state: 'queued' }
          : conflict
            ? { state: 'refused', reasonCode: 'client_turn_input_conflict' }
            : refused
              ? { state: 'refused', reasonCode: 'placement_policy_failed' }
              : { state: 'sent', turnId: 'turn-1' },
      ]);
      expect(world.adapter.steers).toEqual([]);
      await crash(world);
      const second = boot(file, { steerFidelity: () => 'emulated' });
      await second.inbox.reconcile();
      expect(second.inbox.list(THREAD)).toMatchObject([
        { state: held ? 'queued' : conflict || refused ? 'refused' : 'sent' },
      ]);
      if (!held && !conflict && !refused) {
        const later = await new VoltAgentFramework().createTempAgent({
          purpose: 'agent-run',
          name: 'inbox-proof',
          instructions: 'Reply.',
          model,
          maxSteps: 1,
          memoryAdapter: new FileMemoryAdapter({ projectHomeDir: memoryHome }),
        });
        const response = await later.streamText('next turn', {
          conversationId: THREAD,
          userId: OWNER,
        });
        for await (const _chunk of response.fullStream) {
          /* Drain the next memory-backed request. */
        }
        expect(model.doStreamCalls.at(-1)?.prompt).toContainEqual(
          expect.objectContaining({
            role: 'user',
            content: [{ type: 'text', text: FOLLOW_UP }],
          }),
        );
      }
      if (held) {
        await startSession(second);
        await settle(second);
        expect(second.inbox.list(THREAD)).toMatchObject([
          { state: 'refused', reasonCode: 'steer_turn_ended' },
        ]);
      }
      expect(followUpSends()).toEqual([]);
    },
  );

  test.each(['admission', 'native-race', 'fallback-race'] as const)(
    'a typed steer conflict at %s cannot become another engine effect',
    async (phase) => {
      const steer = vi.fn(async () => {
        throw new ClientTurnInputConflictError();
      });
      const world = boot(path(), {
        steerFidelity: () =>
          phase === 'fallback-race' ? 'emulated' : 'native',
        inspectSteer: () => {
          if (phase !== 'native-race') throw new ClientTurnInputConflictError();
          return undefined;
        },
        steer,
      });
      const owner = await runningFirstTurn(world);
      const submit = () =>
        world.inbox.submitSteer({
          conversationId: THREAD,
          clientTurnId: 'typed-conflict',
          payload,
          expectedHead: world.inbox.currentHead(THREAD),
        });
      if (phase === 'admission') {
        expect(submit).toThrow(ClientTurnInputConflictError);
        expect(world.inbox.list(THREAD)).toEqual([]);
      } else {
        if (phase === 'fallback-race')
          expect(queueLegacySteer(world, 'typed-conflict').kind).toBe(
            'accepted',
          );
        else expect(submit().outcome).toBe('queued');
        await world.inbox.idle();
        if (phase === 'fallback-race') {
          await emit(
            world,
            'turn.completed',
            { turnId: 'turn-1', outputText: 'done' },
            owner,
          );
          await settle(world);
        }
        expect(world.inbox.list(THREAD)).toMatchObject([
          { state: 'refused', reasonCode: 'client_turn_input_conflict' },
        ]);
      }
      expect(followUpSends()).toEqual([]);
      expect(steer).toHaveBeenCalledTimes(phase === 'native-race' ? 1 : 0);
    },
  );

  test('session reads project the registered adapter declaration without a provider-name default', async () => {
    const declaration: ProviderDurabilityProfile = {
      ...STEERING_ENGINE_DURABILITY,
      steerPlacement: {
        state: 'none',
        detail: 'This registered adapter cannot steer.',
      },
    };
    const world = boot(path(), {}, undefined, new CountingAdapter(declaration));
    await runningFirstTurn(world);
    const sessions = await world.service.listSessionReadModel(
      INTERNAL_SESSION_READ_SCOPE,
      { purpose: 'session-list' },
    );
    expect(sessions).toContainEqual(
      expect.objectContaining({ provider: 'claude', durability: declaration }),
    );
    expect(
      (await world.service.readSession(THREAD, INTERNAL_SESSION_READ_SCOPE))
        ?.session.durability,
    ).toEqual(declaration);
  });

  test.each(['native', 'emulated'] as const)(
    'session reads and inbox fidelity use the observed %s transport',
    async (state) => {
      const observed: ProviderDurabilityProfile = {
        ...STEERING_ENGINE_DURABILITY,
        steerPlacement: {
          state,
          boundary: 'engine-defined',
          detail: 'Observed live transport.',
        },
      };
      const adapter = Object.assign(
        new CountingAdapter(EXTERNAL_ENGINE_DURABILITY),
        { sessionDurability: () => observed },
      );
      const world = boot(path(), {}, undefined, adapter);
      await runningFirstTurn(world);
      expect(
        (await world.service.readSession(THREAD, INTERNAL_SESSION_READ_SCOPE))
          ?.session.durability,
      ).toEqual(observed);
      expect(await world.service.steerFidelityForThread(THREAD)).toBe(
        state === 'native' ? 'native' : 'interrupting',
      );
    },
  );

  test.each(['native', 'none'] as const)(
    'cancelling a steer during %s fidelity resolution never claims its successor',
    async (result) => {
      let resolveFidelity!: (value: typeof result) => void;
      const fidelity = new Promise<typeof result>((resolve) => {
        resolveFidelity = resolve;
      });
      const steer = vi.fn(async () => ({
        outcome: 'steered',
        turnId: 'turn-1',
      }));
      let observed!: () => void;
      const reading = new Promise<void>((resolve) => {
        observed = resolve;
      });
      const world = boot(path(), {
        steerFidelity: () => {
          observed();
          return fidelity;
        },
        inspectSteer: () => undefined,
        steer,
      });
      await runningFirstTurn(world);
      world.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'S',
        payload,
        expectedHead: world.inbox.currentHead(THREAD),
      });
      await reading;
      world.inbox.cancel(THREAD, 'S', OWNER);
      queueFollowUp(world, 'F');
      const changes = vi.fn();
      world.store.observeCommits({ inboxChanged: changes });
      resolveFidelity(result);
      await world.inbox.idle();
      expect(changes).not.toHaveBeenCalled();
      expect(steer).not.toHaveBeenCalled();
      expect(world.inbox.list(THREAD)).toContainEqual(
        expect.objectContaining({
          clientTurnId: 'F',
          state: 'queued',
          kind: 'follow-up',
        }),
      );
    },
  );

  test('an unsupported steer goes directly from queued to refused', async () => {
    const world = boot(path(), { steerFidelity: () => 'none' });
    await runningFirstTurn(world);
    const observed: string[] = [];
    const store = world.store.threadInboxStore();
    world.store.observeCommits({
      inboxChanged: () => observed.push(store.list(THREAD)[0]!.state),
    });
    world.inbox.submitSteer({
      conversationId: THREAD,
      clientTurnId: 'unsupported',
      payload,
      expectedHead: world.inbox.currentHead(THREAD),
    });
    await world.inbox.idle();
    expect(observed).toEqual(['queued', 'refused']);
    expect(store.read(THREAD, 'unsupported')?.placement).toBeNull();
    expect(world.inbox.list(THREAD)).toMatchObject([
      { state: 'refused', reasonCode: 'unsupported-engine' },
    ]);
  });

  test('a post-tool steer withdrawn during the capability check leaves the next request untouched', async () => {
    const check = vi.fn(() => {
      world.store.threadInboxStore().cancel(THREAD, 'S', Date.now());
      return true;
    });
    const world = boot(path(), {
      postToolMaySteer: check,
      steerFidelity: () => 'emulated',
      retryDelaysMs: [],
    });
    await runningFirstTurn(world);
    world.inbox.submitSteer({
      conversationId: THREAD,
      clientTurnId: 'S',
      payload,
      expectedHead: world.inbox.currentHead(THREAD),
    });
    queueFollowUp(world, 'F');
    await world.inbox.idle();
    const store = world.store.threadInboxStore();
    const before = store.read(THREAD, 'F');
    expect(before?.state).toBe('queued');
    const changes = vi.fn();
    world.store.observeCommits({ inboxChanged: changes });
    const capture = vi.fn();
    deliverPostToolInbox(THREAD, 'turn-1', capture);
    expect(check).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
    expect(changes).toHaveBeenCalledOnce();
    expect(store.read(THREAD, 'S')?.state).toBe('cancelled');
    expect(store.read(THREAD, 'F')).toEqual(before);
  });

  test.each([
    { boundary: 'engine profile', turnId: 'turn-2', newInput: undefined },
    { boundary: 'engine profile', turnId: 'turn-1', newInput: undefined },
    { boundary: 'adapter resolution', turnId: 'turn-1', newInput: undefined },
    {
      boundary: 'adapter resolution',
      turnId: 'turn-1',
      newInput: 'other input under the same key',
    },
  ])(
    'a steer awaiting $boundary keeps its accepted target and key for $turnId ($newInput)',
    async ({ boundary, turnId, newInput }) => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let observed!: () => void;
      const waiting = new Promise<void>((resolve) => {
        observed = resolve;
      });
      const pause = async () => {
        observed();
        await held;
      };
      const world = boot(path(), {
        steerFidelity: async (): Promise<'native'> => {
          if (boundary === 'engine profile') await pause();
          return 'native';
        },
        inspectSteer: (input) => world.store.readSteerInput(input),
        steer: async ({
          threadId,
          turnId,
          clientInputId,
          payload,
          targetIsCurrent,
        }) => {
          const dispatched = await world.service.dispatchWithReceipt(
            {
              type: 'steerTurn',
              threadId,
              turnId,
              clientInputId,
              input: payload.message,
            },
            { userId: payload.actor.userId },
            { steerTargetIsCurrent: targetIsCurrent },
          );
          if (!dispatched.result || !('outcome' in dispatched.result))
            throw new Error('Steer dispatch did not return an outcome.');
          return dispatched.result;
        },
      });
      const original = await runningFirstTurn(world);
      if (boundary === 'adapter resolution')
        vi.spyOn(world.adapter, 'hasSession').mockImplementationOnce(
          async () => {
            await pause();
            return true;
          },
        );
      const accepted = world.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'old-turn-steer',
        payload,
        expectedHead: world.inbox.currentHead(THREAD),
      });
      try {
        expect(accepted.outcome).toBe('queued');
        await waiting;
        if (newInput) {
          const competing = await world.service.dispatchWithReceipt({
            type: 'steerTurn',
            threadId: THREAD,
            turnId,
            clientInputId: 'old-turn-steer',
            input: newInput,
          });
          expect(competing.result).toMatchObject({ outcome: 'steered' });
        } else {
          await replaceRunningTurn(world, original, turnId);
        }
      } finally {
        release();
      }
      await settle(world);
      expect(world.adapter.steers).toEqual(newInput ? [newInput] : []);
      if (!newInput) {
        expect(
          world.store.readSteerInput({
            threadId: THREAD,
            clientInputId: 'old-turn-steer',
            input: payload.message,
            turnId: 'turn-1',
          }),
        ).toBeUndefined();
      }
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          state: 'refused',
          kind: 'steer',
          reasonCode: newInput
            ? 'client_turn_input_conflict'
            : 'steer_turn_ended',
        },
      ]);
    },
  );

  test('a late post-tool acknowledgement cannot record a steer in a successor with the same ID', async () => {
    const world = boot(path(), {
      steerFidelity: () => 'emulated',
      subscribe: () => () => {},
      retryDelaysMs: [60_000],
    });
    const original = await runningFirstTurn(world);
    const record = vi.spyOn(world.service, 'recordPostToolSteer');
    expect(
      world.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'post-tool-late',
        payload,
        expectedHead: world.inbox.currentHead(THREAD),
      }).outcome,
    ).toBe('queued');
    await world.inbox.idle();
    const capture = vi.fn<(input: PostToolSteerInput) => void>();
    deliverPostToolInbox(THREAD, 'turn-1', capture);
    const input = capture.mock.calls[0]?.[0];
    if (!input) throw new Error('The live turn did not claim the steer.');
    expect(input.canDispatch()).toBe(true);
    let releaseMemory!: () => void;
    const pendingMemory = new Promise<void>((resolve) => {
      releaseMemory = resolve;
    });
    const writeMemory = vi.fn(() => pendingMemory);
    const acknowledgement = input.onDispatched(writeMemory);
    try {
      expect(writeMemory).toHaveBeenCalledOnce();
      await replaceRunningTurn(world, original, 'turn-1');
      expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'sending' }]);
      expect(input.canDispatch()).toBe(false);
    } finally {
      releaseMemory();
      await acknowledgement;
    }
    expect(world.inbox.list(THREAD)).toMatchObject([
      { state: 'unconfirmed', reasonCode: 'may_have_been_sent' },
    ]);
    expect(record).not.toHaveBeenCalled();
    expect(
      world.store.listEventPayloads(THREAD, ['turn.started']),
    ).not.toContainEqual(
      expect.objectContaining({ inputKind: 'steer', prompt: payload.message }),
    );
  });

  test.each(['before-claim', 'after-claim'] as const)(
    'native steer restart at %s preserves text and head without replaying a claim',
    async (point) => {
      const file = path();
      let world: World;
      let handoffs = 0;
      const ports: Partial<ThreadInboxDeliveryPorts> = {
        steerFidelity: () => 'native',
        inspectSteer: (input) => world.store.readSteerInput(input),
        steer: async ({ threadId, clientInputId, payload, turnId }) => {
          const input = {
            threadId,
            clientInputId,
            input: payload.message,
            turnId,
          };
          if (!world.store.claimSteerInput(input))
            return world.store.readSteerInput(input)!;
          handoffs += 1;
          world.store.confirmSteerInput(input, turnId);
          return { outcome: 'steered', turnId };
        },
      };
      world = boot(file, ports, (store) => ({
        ...store,
        claimExpected: (...args) => {
          if (point === 'after-claim') store.claimExpected(...args);
          throw new Error('power lost at handoff claim');
        },
      }));
      await runningFirstTurn(world);
      const expectedHead = world.inbox.currentHead(THREAD);
      world.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'crash-point',
        payload,
        expectedHead,
      });
      await world.inbox.idle();
      expect(handoffs).toBe(0);
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          message: FOLLOW_UP,
          expectedHead,
          state: point === 'before-claim' ? 'queued' : 'sending',
        },
      ]);
      await crash(world);
      world = boot(file, ports);
      await world.inbox.reconcile();
      expect(handoffs).toBe(point === 'before-claim' ? 1 : 0);
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          message: FOLLOW_UP,
          expectedHead,
          state: point === 'before-claim' ? 'sent' : 'unconfirmed',
        },
      ]);
      await crash(world);
      world = boot(file, ports);
      await world.inbox.reconcile();
      expect(handoffs).toBe(point === 'before-claim' ? 1 : 0);
    },
  );

  test.each(['native', 'interrupting'] as const)(
    'a %s steer is handed off once and survives a restart',
    async (fidelity) => {
      const file = path();
      let world: World;
      let handoffs = 0;
      const ports: Partial<ThreadInboxDeliveryPorts> = {
        steerFidelity: () => fidelity,
        inspectSteer: (input) => world.store.readSteerInput(input),
        steer: async ({ threadId, clientInputId, payload, turnId }) => {
          const input = {
            threadId,
            clientInputId,
            input: payload.message,
            turnId,
          };
          if (!world.store.claimSteerInput(input))
            return world.store.readSteerInput(input)!;
          handoffs += 1;
          world.store.confirmSteerInput(input, turnId);
          return { outcome: 'steered', turnId };
        },
      };
      world = boot(file, ports);
      await runningFirstTurn(world);
      queueFollowUp(world);
      const expectedHead = world.inbox.currentHead(THREAD);
      const input = {
        conversationId: THREAD,
        clientTurnId: 'steer-native',
        payload,
        expectedHead,
      };
      expect(world.inbox.submitSteer(input).outcome).toBe('queued');
      await world.inbox.idle();
      expect(handoffs).toBe(1);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { kind: 'follow-up', state: 'queued', position: 1 },
        { kind: 'steer', state: 'sent' },
      ]);
      await crash(world);
      world = boot(file, ports);
      await world.inbox.reconcile();
      expect(world.inbox.submitSteer(input).outcome).toBe('queued');
      await world.inbox.idle();
      expect(handoffs).toBe(1);
    },
  );

  test.each(['captured turn', 'legacy row'] as const)(
    'emulated steering with a %s across restart',
    async (binding) => {
      const file = path();
      const ports: Partial<ThreadInboxDeliveryPorts> = {
        steerFidelity: () => 'emulated',
        inspectSteer: () => undefined,
        steer: vi.fn(async () => ({ outcome: 'steered', turnId: 'wrong' })),
      };
      const first = boot(file, ports);
      await runningFirstTurn(first);
      const expectedHead = first.inbox.currentHead(THREAD);
      const input = {
        conversationId: THREAD,
        clientTurnId: 'steer-fallback',
        payload,
        expectedHead,
      };
      if (binding === 'legacy row') {
        expect(queueLegacySteer(first, input.clientTurnId).kind).toBe(
          'accepted',
        );
      } else {
        expect(first.inbox.submitSteer(input).outcome).toBe('queued');
      }
      await first.inbox.idle();
      expect(followUpSends()).toEqual([]);
      await crash(first);
      const second = boot(file, ports);
      await second.inbox.reconcile();
      expect(followUpSends()).toEqual([]);
      await startSession(second);
      await settle(second);
      expect(ports.steer).not.toHaveBeenCalled();
      if (binding === 'legacy row') {
        expect(followUpSends()).toEqual([FOLLOW_UP]);
        expect(second.inbox.list(THREAD)).toMatchObject([
          { state: 'sent', kind: 'steer' },
        ]);
      } else {
        expect(followUpSends()).toEqual([]);
        expect(second.inbox.list(THREAD)).toMatchObject([
          { state: 'refused', kind: 'steer', reasonCode: 'steer_turn_ended' },
        ]);
      }
    },
  );

  test('a possibly handed-off steer checks for a late receipt after restart without sending again', async () => {
    const file = path();
    let world: World;
    let handoffs = 0;
    const ports: Partial<ThreadInboxDeliveryPorts> = {
      steerFidelity: () => 'native',
      retryDelaysMs: [50],
      inspectSteer: (input) => world.store.readSteerInput(input),
      steer: async ({ threadId, clientInputId, payload, turnId }) => {
        const input = {
          threadId,
          clientInputId,
          input: payload.message,
          turnId,
        };
        expect(world.store.claimSteerInput(input)).toBe(true);
        handoffs += 1;
        throw new Error('acknowledgement lost');
      },
    };
    world = boot(file, ports);
    await runningFirstTurn(world);
    const expectedHead = world.inbox.currentHead(THREAD);
    world.inbox.submitSteer({
      conversationId: THREAD,
      clientTurnId: 'uncertain-steer',
      payload,
      expectedHead,
    });
    await world.inbox.idle();
    expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'unconfirmed' }]);
    await crash(world);
    world = boot(file, ports);
    await world.inbox.reconcile();
    expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'unconfirmed' }]);
    world.store.confirmSteerInput(
      {
        threadId: THREAD,
        turnId: 'turn-1',
        clientInputId: 'uncertain-steer',
        input: payload.message,
      },
      'turn-1',
    );
    await vi.waitFor(
      () => expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]),
      { timeout: 5_000 },
    );
    expect(handoffs).toBe(1);
  });

  test.each(
    [false, true].flatMap((surfaced) =>
      (['confirmed', 'conflict'] as const).map((receiptOutcome) => ({
        surfaced,
        receiptOutcome,
      })),
    ),
  )(
    'interrupted steer placement with $receiptOutcome receipt (already surfaced=$surfaced)',
    async ({ surfaced, receiptOutcome }) => {
      const file = path();
      const first = boot(file, { steerFidelity: () => 'emulated' });
      await runningFirstTurn(first);
      const expectedHead = first.inbox.currentHead(THREAD);
      first.inbox.submitSteer({
        conversationId: THREAD,
        clientTurnId: 'confirmed-steer',
        payload,
        expectedHead,
      });
      await first.inbox.idle();
      const receipt = {
        threadId: THREAD,
        clientInputId: 'confirmed-steer',
        input: payload.message,
        turnId: 'turn-1',
      };
      expect(
        first.store
          .threadInboxStore()
          .claimNext(
            THREAD,
            JSON.stringify({ threadId: THREAD, turnId: 'turn-1' }),
            Date.now(),
          ).kind,
      ).toBe('claimed');
      expect(first.store.claimSteerInput(receipt)).toBe(true);
      if (receiptOutcome === 'confirmed')
        first.store.confirmSteerInput(receipt, 'turn-1');
      if (surfaced) {
        const entry = first.store
          .threadInboxStore()
          .read(THREAD, 'confirmed-steer')!;
        first.store
          .threadInboxStore()
          .settle(
            entry,
            'unconfirmed',
            { reasonCode: 'may_have_been_sent' },
            Date.now(),
          );
      }
      await crash(first);
      let second: World;
      const steer = vi.fn(async () => ({
        outcome: 'steered',
        turnId: 'turn-1',
      }));
      second = boot(file, {
        steerFidelity: () => 'native',
        inspectSteer: (input) => {
          if (receiptOutcome === 'conflict')
            throw new ClientTurnInputConflictError();
          return second.store.readSteerInput(input);
        },
        steer,
      });
      await second.inbox.reconcile();
      expect(steer).not.toHaveBeenCalled();
      expect(second.inbox.list(THREAD)).toMatchObject([
        receiptOutcome === 'confirmed'
          ? { state: 'sent', turnId: 'turn-1' }
          : { state: 'unconfirmed', reasonCode: 'may_have_been_sent' },
      ]);
    },
  );

  test('a follow-up queued during a turn, then a restart before its terminal, is sent exactly once', async () => {
    const file = path();
    const first = boot(file);
    const firstTurn = await runningFirstTurn(first);
    recoveryImage(file, first, firstTurn, 'distinct:before-crash');
    const queued = queueFollowUp(first);
    expect(queued).toMatchObject({
      outcome: 'queued',
      entry: { state: 'queued', position: 1, message: FOLLOW_UP },
    });
    await settle(first);
    // The turn is still running: nothing was sent.
    expect(followUpSends()).toEqual([]);
    await crash(first);

    const second = boot(file);
    // Before the restarted Station reattaches the Session, its log still
    // shows the turn open: recovery leaves the follow-up waiting.
    await second.inbox.reconcile();
    recoveryImage(file, second, firstTurn, 'distinct:before-disposal');
    expect(followUpSends()).toEqual([]);
    expect(second.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);

    // Reattaching ends the turn the restart interrupted (`turn.aborted`), and
    // that terminal places the follow-up.
    await startSession(second);
    recoveryImage(
      file,
      second,
      firstTurn,
      'distinct:after-start-session-before-settle',
    );
    await settle(second);
    const disposed = recoveryImage(
      file,
      second,
      firstTurn,
      'distinct:after-placement',
    );
    expect(
      disposed.boundary.some(
        (row) => row.invocation_id === firstTurn.invocationId,
      ),
    ).toBe(false);
    expect(
      disposed.audit.find(
        (row) => row.invocation_id === firstTurn.invocationId,
      ),
    ).toMatchObject({ terminal_retirement: null });
    expect(disposed.wait.satisfied).toBe(false);
    expect(sends.filter((input) => input === 'read the file')).toHaveLength(1);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(second.inbox.list(THREAD)).toMatchObject([
      { state: 'sent', turnId: expect.any(String), sessionId: THREAD },
    ]);

    // The interrupted turn's own completion arriving late, the follow-up's
    // turn ending, and another startup send nothing more.
    await emit(second, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await emit(second, 'turn.started', { turnId: 'turn-follow-up' });
    await emit(second, 'turn.completed', { turnId: 'turn-follow-up' });
    await second.inbox.reconcile();
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    await crash(second);
    const third = boot(file);
    await third.inbox.reconcile();
    await startSession(third);
    await settle(third);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('the same key submitted twice across a restart is one entry, and is sent once', async () => {
    const file = path();
    const first = boot(file);
    const firstTurn = await runningFirstTurn(first);
    expect(queueFollowUp(first).outcome).toBe('queued');
    recoveryImage(file, first, firstTurn, 'same-key:before-crash');
    await crash(first);

    const second = boot(file);
    const again = queueFollowUp(second);
    expect(again).toMatchObject({ outcome: 'queued', entry: { position: 1 } });
    expect(second.inbox.list(THREAD)).toHaveLength(1);
    // The same key with another message is refused, and changes nothing.
    expect(
      second.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'follow-up-1',
        payload: { ...payload, message: 'something else' },
      }),
    ).toEqual({ outcome: 'conflict' });

    recoveryImage(file, second, firstTurn, 'same-key:before-disposal');
    await startSession(second);
    recoveryImage(
      file,
      second,
      firstTurn,
      'same-key:after-start-session-before-settle',
    );
    await emit(second, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(second);
    const disposed = recoveryImage(
      file,
      second,
      firstTurn,
      'same-key:after-placement',
    );
    expect(
      disposed.boundary.some(
        (row) => row.invocation_id === firstTurn.invocationId,
      ),
    ).toBe(false);
    expect(
      disposed.audit.find(
        (row) => row.invocation_id === firstTurn.invocationId,
      ),
    ).toMatchObject({ terminal_retirement: null });
    expect(disposed.wait.satisfied).toBe(false);
    expect(sends.filter((input) => input === 'read the file')).toHaveLength(1);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(second.inbox.list(THREAD)).toHaveLength(1);
    await crash(second);

    // Once it was sent, the same submission after another restart answers
    // the sent entry: it is never queued, or sent, again.
    const third = boot(file);
    expect(queueFollowUp(third)).toMatchObject({
      outcome: 'queued',
      entry: { state: 'sent' },
    });
    await startSession(third);
    await third.inbox.reconcile();
    await settle(third);
    expect(third.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test.each(['missing', 'unavailable', 'local-uncertain', 'active'] as const)(
    'fresh placement holds without current durable/local disposition: %s',
    async (mode) => {
      const file = path();
      const world = boot(file);
      const firstTurn = await runningFirstTurn(world);
      if (mode !== 'active')
        await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      world.inbox.stop();
      const ports: Partial<ThreadInboxDeliveryPorts> =
        mode === 'missing'
          ? { hasPossibleEffect: undefined }
          : mode === 'unavailable'
            ? { hasPossibleEffect: () => ({ kind: 'unavailable' }) }
            : mode === 'local-uncertain'
              ? { coordinatorBusy: () => true }
              : { coordinatorBusy: () => false };
      const held = boot(file, ports);
      queueFollowUp(held);
      await settle(held);
      expect(followUpSends()).toEqual([]);
      expect(held.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);
    },
  );

  test('failed guarded interrupted disposal keeps fresh input queued and supplies no terminal ACK', async () => {
    const file = path();
    const first = boot(file);
    const original = await runningFirstTurn(first);
    queueFollowUp(first);
    const originalRow = first.store['db']
      .prepare(
        'SELECT boundary_id FROM orchestration_turn_boundaries WHERE thread_id=? AND invocation_id=?',
      )
      .get(THREAD, original.invocationId) as
      | { boundary_id: string }
      | undefined;
    if (!originalRow) throw new Error('actual captured boundary prerequisite');
    await crash(first);
    const second = boot(file);
    const resolve = vi.spyOn(second.store, 'resolveInterruptedTurnBoundary');
    const db = new DatabaseSync(file);
    db.exec(`CREATE TRIGGER retain_interrupted_boundary BEFORE DELETE ON orchestration_turn_boundaries
      WHEN OLD.thread_id='conversation-1'
      AND OLD.invocation_id='${original.invocationId!.replace(/'/g, "''")}'
      AND OLD.boundary_id='${originalRow.boundary_id.replace(/'/g, "''")}' BEGIN SELECT RAISE(ABORT, 'guarded disposal unavailable'); END`);
    try {
      const started = await second.service.dispatch({
        type: 'startSession',
        input: {
          threadId: THREAD,
          provider: 'claude',
          metadata: { userId: OWNER },
        },
      });
      await eventuallyTrue(
        () =>
          resolve.mock.calls.some(
            ([input]) => input.boundaryId === originalRow.boundary_id,
          ),
        1_000,
      );
      await settle(second);
      const image = recoveryImage(
        file,
        second,
        original,
        'guarded-disposal-failure',
      );
      expect(started).toMatchObject({
        threadId: THREAD,
        provider: 'claude',
        status: 'ready',
      });
      expect(resolve).toHaveBeenCalled();
      expect(resolve).toHaveBeenCalledWith(
        expect.objectContaining({ boundaryId: originalRow.boundary_id }),
      );
      expect(image.boundary).toMatchObject([
        {
          boundary_id: originalRow.boundary_id,
          invocation_id: original.invocationId,
          state: 'accepted',
        },
      ]);
      expect(image.durable).toEqual({ kind: 'available', active: true });
      expect(image.wait.satisfied).toBe(false);
      expect(image.audit).toMatchObject([{ terminal_retirement: null }]);
      expect(
        image.events.some(
          ({ event }) =>
            event.method === 'turn.aborted' &&
            event.recoveryTerminal === true &&
            event.invocationId === undefined,
        ),
      ).toBe(true);
      expect(followUpSends()).toEqual([]);
      expect(second.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);
    } finally {
      db.exec('DROP TRIGGER retain_interrupted_boundary');
      db.close();
    }
  });

  test('a newer genuine provider start blocks stale structured placement override even with inactive durable/local reads', async () => {
    const world = boot(path(), {
      coordinatorBusy: () => false,
      hasPossibleEffect: () => ({ kind: 'available', active: false }),
    });
    const original = await runningFirstTurn(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, original);
    await emit(world, 'turn.started', {
      turnId: 'new-provider-N',
      metadata: { trigger: 'provider' },
    });
    queueFollowUp(world);
    await settle(world);
    expect(followUpSends()).toEqual([]);
    expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);
  });

  test('an actual provider-opened legacy turn holds fresh placement until its terminal', async () => {
    const world = boot(path());
    await startSession(world);
    await emit(world, 'turn.started', {
      turnId: 'provider-N',
      metadata: { trigger: 'provider' },
    });
    queueFollowUp(world);
    await settle(world);
    expect(world.service.hasActiveTurn(THREAD)).toBe(true);
    expect(
      world.store.sessionTurnBoundaryAuthority().hasPossibleEffect(THREAD),
    ).toEqual({ kind: 'available', active: true });
    expect(followUpSends()).toEqual([]);
    await emit(world, 'turn.completed', {
      turnId: 'provider-N',
      metadata: { trigger: 'provider' },
    });
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a follow-up submitted after its turn already ended is placed at once', async () => {
    const world = boot(path());
    const firstTurn = await runningFirstTurn(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    queueFollowUp(world);
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('follow-ups go one per turn, in the order they were queued', async () => {
    const world = boot(path());
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'a');
    world.inbox.submit({
      conversationId: THREAD,
      clientTurnId: 'b',
      payload: { ...payload, message: 'second follow-up' },
    });
    expect(world.inbox.list(THREAD).map((entry) => entry.position)).toEqual([
      1, 2,
    ]);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    // The first follow-up started a turn; the second waits for it to end.
    expect(sends.slice(1)).toEqual([FOLLOW_UP]);
    const followUp = world.adapter.entered[1];
    if (!followUp?.invocationId)
      throw new Error('actual follow-up request prerequisite');
    await emit(world, 'turn.started', { turnId: 'turn-2' }, followUp);
    await emit(world, 'turn.completed', { turnId: 'turn-2' }, followUp);
    await settle(world);
    expect(sends.slice(1)).toEqual([FOLLOW_UP, 'second follow-up']);
  });

  test('an entry claimed but never handed to the engine before a crash is sent once after recovery', async () => {
    const file = path();
    const first = boot(file);
    const firstTurn = await runningFirstTurn(first);
    await emit(first, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(first);
    // The crash lands after the placement was recorded, before the start.
    const store = first.store.threadInboxStore();
    store.submit({
      conversationId: THREAD,
      clientTurnId: 'follow-up-1',
      payload,
      now: Date.now(),
    });
    expect(store.claimNext(THREAD, THREAD, Date.now()).kind).toBe('claimed');
    await crash(first);

    const second = boot(file);
    await startSession(second);
    await second.inbox.reconcile();
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(second.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]);
  });

  test('an entry the engine accepted before the crash settles sent after it, with no second send', async () => {
    const file = path();
    const first = boot(file);
    const firstTurn = await runningFirstTurn(first);
    first.afterStart.hang = true;
    queueFollowUp(first);
    await emit(first, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The engine has it; the process dies before the inbox heard back.
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(first.inbox.list(THREAD)).toMatchObject([{ state: 'sending' }]);
    await crash(first);

    const second = boot(file);
    await startSession(second);
    await second.inbox.reconcile();
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(second.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]);
  });

  test('an entry handed to the engine with an unknown outcome is surfaced after a restart, never re-sent', async () => {
    const file = path();
    const first = boot(file);
    const firstTurn = await runningFirstTurn(first);
    nextSend = 'hang';
    queueFollowUp(first, 'a');
    first.inbox.submit({
      conversationId: THREAD,
      clientTurnId: 'b',
      payload: { ...payload, message: 'behind it' },
    });
    await emit(first, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The engine call began and never answered.
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    await crash(first);

    const second = boot(file);
    await startSession(second);
    await second.inbox.reconcile();
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(second.inbox.list(THREAD)).toMatchObject([
      { clientTurnId: 'a', state: 'unconfirmed', position: 1 },
      { clientTurnId: 'b', state: 'queued', position: 2 },
    ]);
    expect(second.inbox.deliveryOutcome(THREAD, 'a', OWNER)).toBe(
      'indeterminate',
    );
    expect(sends).not.toContain('behind it');

    // Dismissing it lets the one behind it go, and never re-sends it.
    expect(second.inbox.cancel(THREAD, 'a', OWNER).kind).toBe('cancelled');
    await settle(second);
    expect(sends.filter((input) => input === 'behind it')).toEqual([
      'behind it',
    ]);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a start refused before any effect settles refused, and the next entry still goes', async () => {
    const world = boot(path(), {
      start: async ({ payload: sent }) => {
        if (sent.message === FOLLOW_UP)
          throw Object.assign(new Error('The session has ended.'), {
            code: 'session_ended',
          });
        sends.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-next',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'a');
    world.inbox.submit({
      conversationId: THREAD,
      clientTurnId: 'b',
      payload: { ...payload, message: 'second follow-up' },
    });
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(world.inbox.list(THREAD)).toMatchObject([
      {
        clientTurnId: 'a',
        state: 'refused',
        reasonCode: 'session_ended',
        reason: 'Station could not send this message. Nothing was sent.',
      },
      { clientTurnId: 'b', state: 'sent' },
    ]);
    expect(world.inbox.deliveryOutcome(THREAD, 'a', OWNER)).toBeUndefined();
  });

  describe('a queued message whose model is gone', () => {
    const typed = (message: string, model = 'opus'): ThreadInboxPayload => ({
      ...payload,
      message,
      model: { override: model, options: { effort: 'high' } },
      authoredBy: 'person',
    });
    const queue = (world: World, key: string, input: ThreadInboxPayload) =>
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: key,
        payload: input,
      });
    const sent: Array<{ key: string; message: string; model?: string }> = [];
    const gone = new Set<string>();
    const ports = (
      extra: Partial<ThreadInboxDeliveryPorts> = {},
    ): Partial<ThreadInboxDeliveryPorts> => ({
      modelOffered: async (_conversationId, model) => !gone.has(model),
      start: async ({ payload: input, clientTurnId }) => {
        sent.push({
          key: clientTurnId,
          message: input.message,
          ...(input.model?.override ? { model: input.model.override } : {}),
        });
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: `turn-${clientTurnId}`,
        };
      },
      ...extra,
    });
    let leaving: string[] = [];
    async function noted(
      world: World,
      messages: Array<[string, ThreadInboxPayload]>,
    ) {
      const store = world.store.threadInboxStore();
      await vi.waitFor(() => {
        for (const [key, input] of messages)
          if (input.authoredBy && !gone.has(input.model!.override!))
            expect(store.read(THREAD, key)?.payload).toContain('offeredModel');
      });
    }
    /** A finished first turn with these messages queued behind it. */
    async function held(
      world: World,
      ...messages: Array<[string, ThreadInboxPayload]>
    ) {
      const firstTurn = await runningFirstTurn(world);
      for (const [key, input] of messages) queue(world, key, input);
      // Offered when they were queued, and gone when their turn comes.
      await noted(world, messages);
      for (const model of leaving) gone.add(model);
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      await settle(world);
    }
    beforeEach(() => {
      sent.length = 0;
      gone.clear();
      leaving = ['opus'];
    });

    test('waits first in line, holds what is behind it, and is not sent on another model', async () => {
      const world = boot(path(), ports());
      await held(
        world,
        ['a', typed('First.')],
        ['b', typed('Second.', 'sonnet')],
      );
      expect(sent).toEqual([]);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { clientTurnId: 'a', state: 'queued', heldModel: 'opus', position: 1 },
        { clientTurnId: 'b', state: 'queued', model: 'sonnet', position: 2 },
      ]);
      expect(world.inbox.list(THREAD)[1]).not.toHaveProperty('heldModel');
      // A message typed now waits behind both.
      queue(world, 'c', typed('Third.', 'sonnet'));
      await settle(world);
      expect(sent).toEqual([]);
      expect(world.inbox.list(THREAD).at(-1)).toMatchObject({
        clientTurnId: 'c',
        state: 'queued',
        position: 3,
      });
    });

    test('is still held after a restart, and a pick then sends it once', async () => {
      const file = path();
      const first = boot(file, ports());
      await held(first, ['a', typed('First.')]);
      await crash(first);
      const world = boot(file, ports());
      await world.inbox.reconcile();
      await settle(world);
      expect(sent).toEqual([]);
      expect(world.inbox.list(THREAD)).toMatchObject([{ heldModel: 'opus' }]);
      const pick = {
        conversationId: THREAD,
        key: 'a',
        held: 'opus',
        model: 'sonnet',
      };
      // Two devices answer; one releases it.
      expect(world.inbox.chooseQueuedModel(pick, OWNER)).toBe(true);
      expect(world.inbox.chooseQueuedModel(pick, OWNER)).toBe(false);
      await settle(world);
      expect(sent).toEqual([{ key: 'a', message: 'First.', model: 'sonnet' }]);
      expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]);
    });

    test('goes by itself, in order, once the engine offers the model again', async () => {
      const world = boot(path(), { ...ports(), heldCheckMs: 5 });
      await held(
        world,
        ['a', typed('First.')],
        ['b', typed('Second.', 'sonnet')],
      );
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(sent).toEqual([]);
      gone.clear();
      await vi.waitFor(() =>
        expect(sent).toEqual([
          { key: 'a', message: 'First.', model: 'opus' },
          { key: 'b', message: 'Second.', model: 'sonnet' },
        ]),
      );
      expect(world.inbox.list(THREAD)[0]).not.toHaveProperty('heldModel');
    });

    test('pressed into a turn that runs now, it goes there and is not held any more', async () => {
      const steered: string[] = [];
      const world = boot(
        path(),
        ports({
          steerFidelity: () => 'native',
          inspectSteer: () => undefined,
          steer: async ({ payload: input }) => {
            steered.push(input.message);
            return { outcome: 'indeterminate' };
          },
        }),
      );
      await runningFirstTurn(world);
      queue(world, 'a', typed('First.'));
      const store = world.store.threadInboxStore();
      const waiting = store.read(THREAD, 'a')!;
      expect(
        store.edit(
          waiting,
          { ...typed('First.'), heldModel: 'opus', heldConnection: 'studio' },
          Date.now(),
        ).kind,
      ).toBe('applied');
      const pressed = await world.inbox.promoteQueued(
        {
          conversationId: THREAD,
          clientTurnId: 'now',
          payload: { ...payload, message: 'First.' },
          expectedTurn: world.inbox.currentSteerTarget(THREAD)!,
        },
        'a',
      );
      expect(pressed.outcome).toBe('queued');
      const passed = JSON.parse(store.read(THREAD, 'now')!.payload);
      expect(passed).toMatchObject({ model: { override: 'opus' } });
      expect(passed).not.toHaveProperty('heldModel');
      expect(passed).not.toHaveProperty('heldConnection');
      await vi.waitFor(() => expect(steered).toEqual(['First.']));
    });

    test('a quick list is asked every 15 s for five minutes, any other every two minutes', () => {
      expect(heldCheckDelay(true, 0)).toBe(15_000);
      expect(heldCheckDelay(true, 19)).toBe(15_000);
      expect(heldCheckDelay(true, 20)).toBe(120_000);
      expect(heldCheckDelay(false, 0)).toBe(120_000);
    });

    test('a list that cannot be read does not bring the model back', async () => {
      let readable = true;
      const world = boot(path(), {
        ...ports({
          modelOffered: async (_conversationId, model) =>
            readable ? !gone.has(model) : undefined,
        }),
        heldCheckMs: 5,
      });
      await held(world, ['a', typed('First.')]);
      readable = false;
      gone.clear();
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(sent).toEqual([]);
      expect(world.inbox.list(THREAD)).toMatchObject([{ heldModel: 'opus' }]);
    });

    test('a pick for all of them moves every message its sender has waiting', async () => {
      const world = boot(path(), ports());
      await held(
        world,
        ['a', typed('First.')],
        ['b', typed('Second.', 'opus')],
        ['c', { ...payload, message: 'Station wake.' }],
      );
      expect(
        world.inbox.chooseQueuedModel(
          {
            conversationId: THREAD,
            key: 'a',
            held: 'opus',
            model: 'sonnet',
            all: true,
          },
          OWNER,
        ),
      ).toBe(true);
      const waiting = world.inbox.list(THREAD);
      expect(waiting.map((entry) => entry.model)).toEqual([
        'sonnet',
        'sonnet',
        undefined,
      ]);
    });

    test('removing it lets the next one go', async () => {
      const world = boot(path(), ports());
      await held(
        world,
        ['a', typed('First.')],
        ['b', typed('Second.', 'sonnet')],
      );
      expect(world.inbox.cancel(THREAD, 'a', OWNER).kind).toBe('cancelled');
      await settle(world);
      expect(sent).toEqual([{ key: 'b', message: 'Second.', model: 'sonnet' }]);
    });

    test('only a message a person queued is held; any other is refused as before', async () => {
      const refusal = () => {
        throw Object.assign(new Error('not offered'), {
          code: 'model_not_advertised',
        });
      };
      const world = boot(
        path(),
        ports({
          start: async ({ payload: input, clientTurnId }) => {
            if (input.model?.override === 'opus') refusal();
            return ports().start!({
              payload: input,
              clientTurnId,
            } as never);
          },
        }),
      );
      const { authoredBy: _person, ...wake } = typed('A wake.');
      await held(world, ['a', wake], ['b', typed('Second.', 'sonnet')]);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { state: 'refused', reasonCode: 'model_not_advertised' },
        { state: 'sent' },
      ]);
    });

    test('a name the engine never listed is sent, whatever the list says', async () => {
      gone.add('claude-opus-4-1');
      const world = boot(path(), ports());
      await held(world, ['a', typed('First.', 'claude-opus-4-1')]);
      expect(sent).toMatchObject([{ key: 'a', model: 'claude-opus-4-1' }]);
    });

    test('a message that names no model waits for the chat’s own, and goes unnamed again', async () => {
      const world = boot(path(), {
        ...ports({ onlyListedModels: () => true, chatModel: () => 'opus' }),
        heldCheckMs: 5,
      });
      const firstTurn = await runningFirstTurn(world);
      gone.add('opus');
      const { model: _unnamed, ...unnamed } = typed('First.');
      queue(world, 'a', unnamed);
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      await vi.waitFor(() =>
        expect(world.inbox.list(THREAD)).toMatchObject([
          { state: 'queued', heldModel: 'opus' },
        ]),
      );
      expect(sent).toEqual([]);
      gone.clear();
      await vi.waitFor(() =>
        expect(sent).toEqual([{ key: 'a', message: 'First.' }]),
      );
    });

    test('a dropout that is over at the second try is never shown', async () => {
      const asked: (boolean | undefined)[] = [];
      let silent = false;
      const world = boot(path(), {
        ...ports({
          onlyListedModels: () => true,
          modelOffered: async (_conversation, _model, patient) => {
            asked.push(patient);
            if (!silent) return true;
            silent = false;
            return { unreachable: 'Ollama' };
          },
        }),
        heldCheckMs: 30,
      });
      const firstTurn = await runningFirstTurn(world);
      queue(world, 'a', typed('First.'));
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      silent = true;
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      const seen: unknown[] = [];
      await vi.waitFor(() => {
        seen.push(world.inbox.list(THREAD)[0]);
        expect(sent).toMatchObject([{ key: 'a' }]);
      });
      expect(silent).toBe(false);
      // The second try gives a computer that is waking up longer to answer.
      expect(asked).toEqual([false, false, true]);
      expect(JSON.stringify(seen)).not.toContain('heldConnection');
    });

    test('while nobody answers at the connection nothing is sent, and it goes by itself after', async () => {
      let silent = true;
      const world = boot(path(), {
        ...ports({
          onlyListedModels: () => true,
          modelOffered: async () => (silent ? { unreachable: 'Ollama' } : true),
        }),
        heldCheckMs: 5,
      });
      const firstTurn = await runningFirstTurn(world);
      queue(world, 'a', typed('First.'));
      queue(world, 'b', typed('Second.'));
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      await vi.waitFor(() =>
        expect(world.inbox.list(THREAD)).toMatchObject([
          { state: 'queued', heldConnection: 'Ollama' },
          { state: 'queued' },
        ]),
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(sent).toEqual([]);
      // Nobody has to choose anything.
      expect(world.inbox.list(THREAD)[0]).not.toHaveProperty('heldModel');
      silent = false;
      await vi.waitFor(() =>
        expect(sent.map(({ key }) => key)).toEqual(['a', 'b']),
      );
      expect(world.inbox.list(THREAD)[0]).not.toHaveProperty('heldConnection');
    });

    test('a connection that takes only listed models holds a message it had no time to note', async () => {
      const world = boot(path(), ports({ onlyListedModels: () => true }));
      const firstTurn = await runningFirstTurn(world);
      // Gone before the message was queued: no list ever named it for this one.
      gone.add('opus');
      queue(world, 'a', typed('First.'));
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      await settle(world);
      expect(sent).toEqual([]);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { state: 'queued', heldModel: 'opus' },
      ]);
    });

    test.each([
      { listed: false, expected: { state: 'queued', heldModel: 'opus' } },
      { listed: true, expected: { state: 'refused' } },
      { listed: undefined, expected: { state: 'refused' } },
    ])(
      'an engine refusal holds it only when the list says so too ($listed)',
      async ({ listed, expected }) => {
        let refused = false;
        leaving = [];
        const world = boot(
          path(),
          ports({
            modelOffered: async () => (refused ? listed : true),
            start: async () => {
              refused = true;
              throw Object.assign(new Error('not offered'), {
                code: 'model_not_advertised',
              });
            },
          }),
        );
        await held(world, ['a', typed('First.')]);
        expect(world.inbox.list(THREAD)).toMatchObject([expected]);
      },
    );

    test('a check that fails sends the message', async () => {
      let reads = 0;
      const world = boot(
        path(),
        ports({
          modelOffered: async () => {
            reads += 1;
            if (reads > 1) throw new Error('list unavailable');
            return true;
          },
        }),
      );
      await held(world, ['a', typed('First.')]);
      expect(reads).toBe(2);
      expect(sent).toMatchObject([{ key: 'a', model: 'opus' }]);
    });
  });
  test.each<
    [
      code: 'access_ended' | 'owner_answers_first' | undefined,
      reasonCode: string,
      reason: string,
      said?: string,
    ]
  >([
    [undefined, 'engine_owner_only', ENGINE_OWNER_ONLY_REASON],
    ['access_ended', 'access_ended', ACCESS_ENDED_REASON],
    ['owner_answers_first', 'owner_answers_first', OWNER_ANSWERS_FIRST_MESSAGE],
    // Another caller's own words stay out of what others read.
    [
      undefined,
      'not_permitted',
      'This message isn’t allowed. Check the chat settings.',
      'Sam’s laptop is not theirs.',
    ],
  ])(
    'a message refused because of who it is for says so in the queue (%s: %s)',
    async (code, reasonCode, reason, said) => {
      const world = boot(path(), {
        start: async () => {
          throw new EngineOwnerOnlyError(said ?? reason, code);
        },
      });
      const firstTurn = await runningFirstTurn(world);
      queueFollowUp(world, 'a');
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      await settle(world);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { clientTurnId: 'a', state: 'refused', reasonCode, reason },
      ]);
    },
  );

  test('a start refused because the session is busy goes back to the queue, and goes at the next terminal', async () => {
    let refuseOnce = true;
    const world = boot(path(), {
      // No re-checks: only the next terminal can place it.
      retryDelaysMs: [],
      start: async ({ payload: sent }) => {
        if (refuseOnce) {
          refuseOnce = false;
          throw Object.assign(new Error('busy'), {
            code: 'provider_turn_in_progress',
          });
        }
        sends.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-next',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);
    expect(followUpSends()).toEqual([]);
    // The engine's own turn ends.
    await emit(world, 'turn.started', { turnId: 'turn-engine' });
    await emit(world, 'turn.completed', { turnId: 'turn-engine' });
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  describe('scheduled delivery while a device awaits its owner', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function queueFromDevice(world: World, clientTurnId = 'one') {
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId,
          payload: { ...payload, clientOrigin: FROM_TABLET },
        }).outcome,
      ).toBe('queued');
    }

    test('Station’s own continuation waits as long as nobody can say who it is for, and goes out once', async () => {
      let waits = true;
      const starts: string[] = [];
      const world = boot(path(), {
        retryDelaysMs: [5],
        accessWaits: () => waits,
        start: async ({ clientTurnId }) => {
          starts.push(clientTurnId);
          return {
            outcome: 'started',
            conversationId: THREAD,
            sessionId: THREAD,
            turnId: `turn-${clientTurnId}`,
          };
        },
      });
      await startSession(world);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: 'go-on',
          payload: {
            ...payload,
            clientOrigin: {
              version: 1,
              actor: { kind: 'internal' },
              reported: { version: 1, surface: 'unknown', build: null },
            },
          },
        }).outcome,
      ).toBe('queued');
      for (let tick = 0; tick < 100; tick++)
        await vi.advanceTimersByTimeAsync(5);
      expect(starts).toEqual([]);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { state: 'queued', reasonCode: 'device_waiting' },
      ]);
      // Waiting opens the queue to nobody who may not send there anyway.
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: 'stranger',
          payload: {
            ...payload,
            actor: { ...payload.actor, userId: 'somebody-without-access' },
          },
        }).outcome,
      ).toBe('not-permitted');
      waits = false;
      for (let tick = 0; tick < 100; tick++)
        await vi.advanceTimersByTimeAsync(5);
      expect(starts).toEqual(['go-on']);
    });

    test('after a long wait for the owner, a catalog refresh leaves both messages moving in order', async () => {
      let busy = true;
      let confirmed: boolean | null = true;
      let checks = 0;
      const attempts: string[] = [];
      const world = boot(path(), {
        retryDelaysMs: [5],
        coordinatorBusy: () => busy,
        deviceMaySend: () => {
          if (confirmed === null) checks++;
          return confirmed;
        },
        start: async ({ clientTurnId }) => {
          attempts.push(clientTurnId);
          if (attempts.length === 1) throw new AgentCatalogRefreshingError();
          busy = true;
          return {
            outcome: 'started',
            conversationId: THREAD,
            sessionId: THREAD,
            turnId: `turn-${clientTurnId}`,
          };
        },
      });
      await startSession(world);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      queueFromDevice(world);
      queueFromDevice(world, 'two');
      await world.inbox.idle();
      confirmed = null;
      busy = false;
      await vi.advanceTimersByTimeAsync(5 * 35);
      expect(checks).toBeGreaterThan(30);
      expect(attempts).toEqual([]);

      // The owner confirms the device. Only the timer can resume the queue.
      confirmed = true;
      await vi.advanceTimersByTimeAsync(5);
      expect(attempts).toEqual(['one']);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { clientTurnId: 'one', state: 'queued' },
        { clientTurnId: 'two', state: 'queued' },
      ]);
      await vi.advanceTimersByTimeAsync(5);
      expect(attempts).toEqual(['one', 'one']);
      busy = false;
      await vi.advanceTimersByTimeAsync(5);
      expect(attempts).toEqual(['one', 'one', 'two']);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { clientTurnId: 'one', state: 'sent' },
        { clientTurnId: 'two', state: 'sent' },
      ]);
    });

    test.each(['owners', 'anothers'] as const)(
      'a message that waits for the answer holds up nobody else, and whoever is asked about keeps their order (%s)',
      async (answer) => {
        let busy = true;
        let asked: boolean | null = null;
        const starts: string[] = [];
        permitted.add('asked-person');
        const world = boot(path(), {
          retryDelaysMs: [5],
          coordinatorBusy: () => busy,
          deviceMaySend: (_id, _since, inPerson) => (inPerson ? true : asked),
          accessWaits: (userId) => userId === 'asked-person' && asked === null,
          start: async ({ clientTurnId }) => {
            starts.push(clientTurnId);
            busy = true;
            return {
              outcome: 'started',
              conversationId: THREAD,
              sessionId: THREAD,
              turnId: `turn-${clientTurnId}`,
            };
          },
        });
        await startSession(world);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const submit = (key: string, over: Partial<ThreadInboxPayload>) =>
          expect(
            world.inbox.submit({
              conversationId: THREAD,
              clientTurnId: key,
              payload: { ...payload, message: key, ...over },
            }).outcome,
          ).toBe('queued');
        const device = (deviceId: string): ClientOrigin => ({
          ...FROM_TABLET,
          actor: { kind: 'device', deviceId },
        });
        const phone = { clientOrigin: device('phone') };
        submit('phone-1', phone);
        submit('owner-1', {});
        submit('phone-for-another-session', {
          ...phone,
          expectedInboxSessionId: 'another-session',
        });
        submit('phone-2', phone);
        submit('second-phone', { clientOrigin: device('second-phone') });
        submit('owner-2', { clientOrigin: FROM_COMPUTER });
        submit('station-for-phone', {
          actor: { ...payload.actor, userId: 'asked-person' },
          clientOrigin: { ...FROM_TABLET, actor: { kind: 'internal' } },
        });
        submit('owner-3', {});
        const turnsEnd = async (times: number) => {
          for (let turn = 0; turn < times; turn++) {
            busy = false;
            await vi.advanceTimersByTimeAsync(50);
          }
        };
        // Not past what Station queued itself: that holds everybody, as before.
        await turnsEnd(6);
        expect(starts).toEqual(['owner-1', 'owner-2']);

        // The answer comes while a turn runs.
        busy = true;
        asked = answer === 'owners';
        await vi.advanceTimersByTimeAsync(50);
        expect(starts).toHaveLength(2);
        await turnsEnd(8);
        const theirs = ['phone-1', 'phone-2', 'second-phone'];
        expect(starts.slice(2)).toEqual(
          asked
            ? [...theirs, 'station-for-phone', 'owner-3']
            : ['station-for-phone', 'owner-3'],
        );
        const listed = new Map(
          world.inbox
            .list(THREAD)
            .map((entry) => [entry.clientTurnId, entry] as const),
        );
        expect(listed.get('phone-for-another-session')).toMatchObject({
          state: 'refused',
          reasonCode: asked
            ? 'conversation_binding_changed'
            : 'device_not_permitted',
        });
        for (const key of theirs)
          expect(listed.get(key)?.state, key).toBe(asked ? 'sent' : 'refused');
      },
    );

    test.each([
      ['the owner’s', true],
      ['somebody else’s', false],
    ] as const)(
      'a message queued at the computer and changed on a phone waits for the answer about the phone; the phone is %s',
      async (_whose, answer) => {
        let busy = true;
        // It could change this before the owner was asked about it.
        let asked: boolean | null = true;
        const sent: string[] = [];
        const world = boot(path(), {
          retryDelaysMs: [5],
          coordinatorBusy: () => busy,
          deviceMaySend: (_id, _since, inPerson) => (inPerson ? true : asked),
          start: async ({ payload: { message }, clientTurnId }) => {
            sent.push(message);
            return {
              outcome: 'started',
              conversationId: THREAD,
              sessionId: THREAD,
              turnId: `turn-${clientTurnId}`,
            };
          },
        });
        await startSession(world);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        for (const [key, message] of [
          ['changed', FOLLOW_UP],
          ['untouched', 'The owner’s own words'],
        ] as const)
          expect(
            world.inbox.submit({
              conversationId: THREAD,
              clientTurnId: key,
              payload: { ...payload, message, clientOrigin: FROM_COMPUTER },
            }).outcome,
          ).toBe('queued');
        const edit = (before: string, after: string, by: ClientOrigin) =>
          expect(
            world.inbox.editQueued(THREAD, 'changed', before, after, OWNER, by),
          ).toBe(true);
        edit(FOLLOW_UP, 'The phone’s words', FROM_TABLET);
        asked = null;
        // An edit at the computer afterwards doesn't take the phone off it.
        edit('The phone’s words', 'The phone’s words.', FROM_COMPUTER);
        busy = false;
        await vi.advanceTimersByTimeAsync(100);
        expect(sent).toEqual(['The owner’s own words']);
        expect(world.inbox.list(THREAD)).toContainEqual(
          expect.objectContaining({
            clientTurnId: 'changed',
            state: 'queued',
            reasonCode: 'device_waiting',
          }),
        );

        asked = answer;
        await vi.advanceTimersByTimeAsync(100);
        expect(sent.slice(1)).toEqual(answer ? ['The phone’s words.'] : []);
        expect(world.inbox.list(THREAD)).toContainEqual(
          expect.objectContaining({
            clientTurnId: 'changed',
            ...(answer
              ? { state: 'sent' }
              : { state: 'refused', reasonCode: 'device_not_permitted' }),
          }),
        );
      },
    );

    test('a phone the owner is asked about changes its own waiting message, and nobody else’s', async () => {
      const world = boot(path(), {
        coordinatorBusy: () => true,
        deviceMaySend: (_id, _since, inPerson) => (inPerson ? true : null),
      });
      await startSession(world);
      expect(queueFollowUp(world, 'owners').outcome).toBe('queued');
      queueFromDevice(world, 'phones');
      const edit = (key: string, by: ClientOrigin) =>
        world.inbox.editQueued(THREAD, key, FOLLOW_UP, 'Changed', OWNER, by);
      expect(edit('owners', FROM_TABLET)).toBe(false);
      expect(edit('phones', FROM_TABLET)).toBe(true);
      expect(edit('owners', FROM_COMPUTER)).toBe(true);
      // Moving changes the place of both.
      const held = (keys: string[], by: ClientOrigin) =>
        world.inbox.heldToItsOwn(THREAD, keys, by);
      expect(held(['phones'], FROM_TABLET)).toBe(false);
      expect(held(['phones', 'owners'], FROM_TABLET)).toBe(true);
      expect(held(['nothing'], FROM_TABLET)).toBe(true);
      expect(held(['phones', 'owners'], FROM_COMPUTER)).toBe(false);
    });

    test('and so it is after a restart: the owner’s goes, the phone’s wait and then go in order', async () => {
      const file = path();
      let asked: boolean | null = null;
      let busy = true;
      const starts: string[] = [];
      const ports = {
        retryDelaysMs: [5],
        coordinatorBusy: () => busy,
        deviceMaySend: (_id: string, _since: number, inPerson: boolean) =>
          inPerson ? true : asked,
        start: async ({ clientTurnId }: { clientTurnId: string }) => {
          starts.push(clientTurnId);
          return {
            outcome: 'started' as const,
            conversationId: THREAD,
            sessionId: THREAD,
            turnId: `turn-${clientTurnId}`,
          };
        },
      };
      const first = boot(file, ports);
      await startSession(first);
      queueFromDevice(first, 'phone-1');
      queueFromDevice(first, 'phone-2');
      queueFollowUp(first, 'owner');
      await first.inbox.idle();
      await crash(first);
      busy = false;
      const again = boot(file, ports);
      await again.inbox.reconcile();
      await vi.waitFor(() => expect(starts).toEqual(['owner']));
      await crash(again);
      asked = true;
      const answered = boot(file, ports);
      await answered.inbox.reconcile();
      await vi.waitFor(() =>
        expect(starts).toEqual(['owner', 'phone-1', 'phone-2']),
      );
    });

    test.each([
      ['no device wait', false],
      ['alternating device waits and catalog refreshes', true],
    ] as const)('retries stop with %s', async (_, alternate) => {
      let waiting = false;
      let attempts = 0;
      const world = boot(path(), {
        retryDelaysMs: [5],
        deviceMaySend: () => (waiting ? null : true),
        start: async () => {
          attempts++;
          throw new AgentCatalogRefreshingError();
        },
      });
      await startSession(world);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      queueFromDevice(world);
      await world.inbox.idle();
      expect(attempts).toBe(1);
      for (let tick = 1; tick <= 100; tick++) {
        waiting = alternate && tick % 2 === 1;
        await vi.advanceTimersByTimeAsync(5);
      }
      // One initial attempt and 30 retries. With alternating answers the
      // first return gets a fresh 30 checks, of which 15 can try to send.
      expect(attempts).toBe(alternate ? 17 : 31);
      expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);
    });
  });

  test('a follow-up keeps its place while Station reads its Agents again, and goes out once they are back', async () => {
    let reading = true;
    let refused = 0;
    let turn = 0;
    const world = boot(path(), {
      retryDelaysMs: [5],
      start: async ({ payload: sent, clientTurnId }) => {
        // What a start answers when it waited for them in vain.
        if (reading) {
          refused += 1;
          throw new AgentCatalogRefreshingError();
        }
        sends.push(`${clientTurnId}: ${sent.message}`);
        turn += 1;
        const turnId = `turn-of-${clientTurnId}`;
        await emit(world, 'turn.started', { turnId });
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId,
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'one');
    queueFollowUp(world, 'two');
    sends = [];
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await vi.waitFor(() => expect(refused).toBeGreaterThan(2));
    // Between two tries it waits in the queue, in front as before.
    await vi.waitFor(() =>
      expect(world.inbox.list(THREAD)).toMatchObject([
        { clientTurnId: 'one', state: 'queued' },
        { clientTurnId: 'two', state: 'queued' },
      ]),
    );
    expect(sends).toEqual([]);
    reading = false;
    await vi.waitFor(() => expect(sends).toEqual([`one: ${FOLLOW_UP}`]));
    await emit(world, 'turn.completed', { turnId: 'turn-of-one' });
    await vi.waitFor(() => expect(turn).toBe(2));
    await settle(world);
    expect(sends).toEqual([`one: ${FOLLOW_UP}`, `two: ${FOLLOW_UP}`]);
  });

  test('a follow-up refused busy during a rewind goes when the rewind ends, not at its timed re-check', async () => {
    let refuseOnce = true;
    const world = boot(path(), {
      // No re-checks: only a trigger can place it.
      retryDelaysMs: [],
      start: async ({ payload: sent }) => {
        if (refuseOnce) {
          refuseOnce = false;
          throw Object.assign(
            new Error(
              'Station is rewinding this conversation; send again when it finishes.',
            ),
            { code: 'provider_turn_in_progress' },
          );
        }
        sends.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-next',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'queued' }]);
    expect(followUpSends()).toEqual([]);
    // The rewind ends with no turn event.
    world.inbox.nudge(THREAD);
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a busy flag that outlives the terminal is looked at again, and the follow-up goes', async () => {
    let coordinatorHolds = true;
    const world = boot(path(), { coordinatorBusy: () => coordinatorHolds });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    expect(followUpSends()).toEqual([]);
    // No further event arrives; only the bounded re-check can see this.
    coordinatorHolds = false;
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('an entry claimed on a session the conversation has left, but never sent, is sent once', async () => {
    const file = path();
    const first = boot(file);
    await runningFirstTurn(first);
    const store = first.store.threadInboxStore();
    store.submit({
      conversationId: THREAD,
      clientTurnId: 'follow-up-1',
      payload,
      now: Date.now(),
    });
    store.claimNext(THREAD, 'an-earlier-session', Date.now());
    await crash(first);

    // No Session of the conversation holds the key: nothing reached an
    // engine, so sending it where the conversation is now is the one send.
    const second = boot(file);
    await startSession(second);
    await second.inbox.reconcile();
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect(second.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]);
  });

  test('a sender who may no longer send to the conversation is refused at placement, and nothing is sent', async () => {
    const world = boot(path());
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    permitted.delete(OWNER);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(followUpSends()).toEqual([]);
    expect(world.inbox.list(THREAD)).toMatchObject([
      { state: 'refused', reasonCode: 'not_permitted' },
    ]);
  });

  test('a sender placement would refuse is never accepted', async () => {
    const world = boot(path());
    await runningFirstTurn(world);
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'stranger',
        payload: { ...payload, actor: { userId: 'human:local:stranger' } },
      }),
    ).toEqual({ outcome: 'not-permitted' });
    expect(world.inbox.list(THREAD)).toEqual([]);
  });

  test.each([
    ['phone', 'ben@example.test', 'anothers', 'late'],
    ['phone', 'second@example.test', 'owners', 'late'],
    ['phone', 'ben@example.test', 'anothers', 'never'],
    ['phone', 'second@example.test', 'owners', 'never'],
    ['token', 'ben@example.test', 'anothers', 'late'],
    ['token', 'second@example.test', 'owners', 'late'],
    ['token', 'second@example.test', 'owners', 'never'],
    ['token', 'narrowed@example.test', 'narrowed', 'late'],
  ] as const)(
    'a message queued by a %s under %s (%s) keeps its place until the owner answers, with this computer’s own sign-in read %s',
    async (sender, login, whose, when) => {
      const homeDir = makeTempDir('inbox-phone-');
      const { environmentId } = await new EnvironmentSecurityService({
        homeDir,
      }).initialize();
      const old = new DevicePairingService({ homeDir, environmentId });
      const offer = old.createOffer({
        endpoint: 'https://station.example.test',
      });
      const code = { offerId: offer.offerId, proof: offer.challenge };
      const request = old.requestPairing({
        ...code,
        deviceName: 'Phone',
        requesterPosition: 'off-box',
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login },
      });
      old.confirmRequest(
        request.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: request.matchNumber, mayDeny: true },
      );
      const { device } = old.exchange({
        ...code,
        requestId: request.requestId,
      });
      const security = new EnvironmentSecurityService({ homeDir });
      await security.initialize();
      const credentialId =
        sender === 'token'
          ? (
              await security.devicePairing.mintPersonalToken({
                name: 'Phone script',
                ownerPrincipalId: 'human:local:operator',
                madeByDevice: device.id,
                scope: 'orchestration:read orchestration:operate',
                expiresAt: null,
              })
            ).token.id
          : device.id;
      // In person it goes on; what it leaves behind waits.
      expect(security.deviceMaySendChat(credentialId, undefined, true)).toBe(
        true,
      );
      expect(security.deviceMaySendChat(credentialId)).toBeNull();
      const world = boot(path(), {
        deviceMaySend: (id, since, inPerson) =>
          security.deviceMaySendChat(id, since, inPerson),
        ownLoginWanted: () => security.devicePairing.ownLoginWanted(),
      });
      const turn = await runningFirstTurn(world);
      const fromSender: ThreadInboxPayload = {
        ...payload,
        clientOrigin: {
          version: 1,
          actor: { kind: 'device', deviceId: credentialId },
          reported: { version: 1, surface: 'web', build: null },
        },
      };
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: 'waiting-phone',
          payload: fromSender,
        }).outcome,
      ).toBe('queued');
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: 'second',
          payload: { ...fromSender, message: 'Next message' },
        }).outcome,
      ).toBe('queued');
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          state: 'queued',
          reasonCode: 'own_login_waiting',
          reason: expect.stringContaining('turn on Tailscale'),
        },
        { state: 'queued', message: 'Next message' },
      ]);
      if (whose === 'narrowed')
        security.devicePairing.setDeviceScope(device.id, ['access:approve'], {
          kind: 'presented-credential',
        });
      if (when === 'late')
        security.devicePairing.ownLoginRead('owner@example.test');
      expect(security.devicePairing.deviceOwner(device.id)?.kind).toBe(
        when === 'late' ? 'unconfirmed' : 'operator',
      );
      if (sender === 'token' && when === 'late')
        expect(security.devicePairing.listPersonalTokens()).toMatchObject([
          { id: credentialId, waiting: 'maker-unconfirmed' },
        ]);
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, turn);
      await settle(world);
      expect(followUpSends()).toEqual([]);
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          state: 'queued',
          message: FOLLOW_UP,
          reasonCode: when === 'late' ? 'device_waiting' : 'own_login_waiting',
        },
        { state: 'queued', message: 'Next message' },
      ]);
      security.devicePairing.answerLogin(
        login,
        whose === 'narrowed' ? 'owners' : whose,
      );
      if (whose === 'narrowed')
        expect(security.devicePairing.listPersonalTokens()).toMatchObject([
          { id: credentialId, waiting: 'maker-narrowed' },
        ]);
      if (whose === 'owners') {
        await vi.waitFor(() => expect(followUpSends()).toEqual([FOLLOW_UP]));
        expect(sends).not.toContain('Next message');
      } else {
        await vi.waitFor(() =>
          expect(world.inbox.list(THREAD).map(({ state }) => state)).toEqual([
            'refused',
            'refused',
          ]),
        );
        expect(sends).not.toContain('Next message');
        expect(followUpSends()).toEqual([]);
        expect(world.inbox.list(THREAD)).toContainEqual(
          expect.objectContaining({
            state: 'refused',
            message: FOLLOW_UP,
            reasonCode: 'device_not_permitted',
            reason:
              'A device or token that queued or changed this was removed, or may no longer send.',
          }),
        );
      }
    },
  );

  test('a device revoked or narrowed after it queued is refused at placement', async () => {
    const world = boot(path());
    const firstTurn = await runningFirstTurn(world);
    devicesAllowed.add('phone');
    const fromPhone = {
      ...payload,
      clientOrigin: {
        version: 1 as const,
        actor: { kind: 'device' as const, deviceId: 'phone' },
        reported: { version: 1 as const, surface: 'web' as const, build: null },
      },
    };
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'from-phone',
        payload: fromPhone,
      }).outcome,
    ).toBe('queued');
    devicesAllowed.delete('phone');
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(followUpSends()).toEqual([]);
    expect(world.inbox.list(THREAD)).toMatchObject([
      { state: 'refused', reasonCode: 'device_not_permitted' },
    ]);
    // And a device without the scope cannot queue at all.
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'from-phone-again',
        payload: fromPhone,
      }),
    ).toEqual({ outcome: 'not-permitted' });
  });

  test("anyone who may send dismisses another person's unconfirmed entry; only the sender withdraws a waiting one", async () => {
    const READER = 'human:local:reader';
    const file = path();
    const first = boot(file);
    const firstTurn = await runningFirstTurn(first);
    permitted.add(READER);
    nextSend = 'hang';
    first.inbox.submit({
      conversationId: THREAD,
      clientTurnId: 'reader-1',
      payload: { message: 'reader note', actor: { userId: READER } },
    });
    queueFollowUp(first, 'owner-1');
    await emit(first, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await crash(first);
    const second = boot(file);
    permitted.add(READER);
    await startSession(second);
    await second.inbox.reconcile();
    await settle(second);
    expect(second.inbox.list(THREAD)).toMatchObject([
      { clientTurnId: 'reader-1', state: 'unconfirmed' },
      { clientTurnId: 'owner-1', state: 'queued' },
    ]);
    // The reader cannot withdraw the owner's waiting message.
    expect(second.inbox.cancel(THREAD, 'owner-1', READER)).toEqual({
      kind: 'forbidden',
    });
    // A stranger cannot dismiss anything.
    expect(
      second.inbox.cancel(THREAD, 'reader-1', 'human:local:stranger'),
    ).toEqual({ kind: 'forbidden' });
    // The owner dismisses the reader's unconfirmed one, and its own goes.
    expect(second.inbox.cancel(THREAD, 'reader-1', OWNER).kind).toBe(
      'cancelled',
    );
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a start that stays refused while the session starts, with no event, is sent once it is ready', async () => {
    let refusals = 7;
    const world = boot(path(), {
      start: async ({ payload: sent }) => {
        if (refusals > 0) {
          refusals -= 1;
          throw Object.assign(new Error('starting'), {
            code: 'provider_session_starting',
          });
        }
        sends.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-next',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // More refusals than the four-step schedule: the last delay repeats.
    await eventuallyTrue(() => followUpSends().length === 1, 3_000);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a session becoming ready places a waiting entry without any re-check', async () => {
    let refuseOnce = true;
    const world = boot(path(), {
      retryDelaysMs: [],
      start: async ({ payload: sent }) => {
        if (refuseOnce) {
          refuseOnce = false;
          throw Object.assign(new Error('starting'), {
            code: 'provider_session_starting',
          });
        }
        sends.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-next',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(followUpSends()).toEqual([]);
    await emit(world, 'session.state-changed', {
      sessionId: THREAD,
      state: 'ready',
    });
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a start that never answers is unconfirmed at its deadline, and the inbox is not wedged', async () => {
    const world = boot(path(), {
      placementDeadlineMs: 50,
      start: async () => new Promise(() => {}),
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'a');
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(world.inbox.list(THREAD)).toMatchObject([
      { clientTurnId: 'a', state: 'unconfirmed', reasonCode: 'start_deadline' },
    ]);
    // Dismissable, so the inbox can move on.
    expect(world.inbox.cancel(THREAD, 'a', OWNER).kind).toBe('cancelled');
  });

  test('a settle that fails after the engine took it is re-driven to sent, with no second send', async () => {
    let failOnce = true;
    const flaky = boot(path(), {}, (inner) => ({
      ...inner,
      settle: (...args: Parameters<typeof inner.settle>) => {
        if (failOnce && args[1] === 'placed') {
          failOnce = false;
          throw new Error('disk full');
        }
        return inner.settle(...args);
      },
    }));
    const firstTurn = await runningFirstTurn(flaky);
    queueFollowUp(flaky);
    await emit(flaky, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await eventuallyTrue(
      () => flaky.inbox.list(THREAD)[0]?.state === 'sent',
      3_000,
    );
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('a head met twice in one drive is looked at again later, not left waiting', async () => {
    let sabotage = true;
    // A store whose first settle puts the entry back in the queue, as if it
    // never moved: the drive meets the same head twice, and no event follows.
    const stuck = boot(
      path(),
      {
        start: async () => {
          throw Object.assign(new Error('The session has ended.'), {
            code: 'session_ended',
          });
        },
      },
      (inner) => ({
        ...inner,
        settle: (...args: Parameters<typeof inner.settle>) => {
          if (sabotage) {
            sabotage = false;
            return inner.release(args[0], false, Date.now());
          }
          return inner.settle(...args);
        },
      }),
    );
    const firstTurn = await runningFirstTurn(stuck);
    // Queued once the turn has ended, so no busy wait left a re-check
    // pending: only the one the guard schedules can settle it now.
    await emit(stuck, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(stuck);
    queueFollowUp(stuck);
    await eventuallyTrue(
      () => stuck.inbox.list(THREAD)[0]?.state === 'refused',
      3_000,
    );
  });

  test('a session id of the conversation names the same inbox as the conversation', async () => {
    const world = boot(path(), {
      conversationOf: (threadId) =>
        threadId === 'later-session' ? THREAD : threadId,
    });
    await runningFirstTurn(world);
    world.inbox.submit({
      conversationId: 'later-session',
      clientTurnId: 'via-session',
      payload,
    });
    expect(world.inbox.list(THREAD)).toMatchObject([
      { clientTurnId: 'via-session', conversationId: THREAD },
    ]);
    expect(world.inbox.mustQueue('later-session')).toBe(true);
    // The finished-alert hold asks by session id too, independent of busy.
    expect(world.inbox.hasWaitingFollowUp('later-session')).toBe(true);
  });

  test('a waiting follow-up is reported until it is placed', async () => {
    const world = boot(path());
    const firstTurn = await runningFirstTurn(world);
    expect(world.inbox.hasWaitingFollowUp(THREAD)).toBe(false);
    queueFollowUp(world);
    expect(world.inbox.hasWaitingFollowUp(THREAD)).toBe(true);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(world.inbox.hasWaitingFollowUp(THREAD)).toBe(false);
  });

  test('the lookup answers queued only to the sender, and only while it waits', async () => {
    const world = boot(path());
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    expect(world.inbox.deliveryOutcome(THREAD, 'follow-up-1', OWNER)).toBe(
      'queued',
    );
    expect(
      world.inbox.deliveryOutcome(THREAD, 'follow-up-1', 'human:local:other'),
    ).toBeUndefined();
    expect(world.inbox.mustQueue(THREAD)).toBe(true);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    // Sent: the turn ledger answers for it now.
    expect(
      world.inbox.deliveryOutcome(THREAD, 'follow-up-1', OWNER),
    ).toBeUndefined();
  });

  test("a store that never opened its inbox still forgets a deleted conversation's entries", async () => {
    const file = path();
    const first = boot(file);
    await runningFirstTurn(first);
    queueFollowUp(first);
    await crash(first);
    // A new process deletes the conversation before anything opened the inbox.
    const fresh = new EventStore(file, TURN_DEDUP_MAX_ENTRIES);
    try {
      fresh.deleteThread(THREAD);
      expect(fresh.threadInboxStore().list(THREAD)).toEqual([]);
    } finally {
      fresh.close();
    }
  });

  test('a deleted conversation takes its queued follow-ups with it', async () => {
    const world = boot(path());
    await runningFirstTurn(world);
    queueFollowUp(world);
    world.store.deleteThread(THREAD);
    expect(world.inbox.list(THREAD)).toEqual([]);
  });

  test('R2-3a: an entry abandoned at its deadline that the engine did take settles sent at the next drive', async () => {
    const world = boot(path(), { placementDeadlineMs: 50 });
    const firstTurn = await runningFirstTurn(world);
    // The engine takes it, and the answer never reaches the inbox.
    world.afterStart.hang = true;
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // The start never answers, so only the deadline (`unconfirmed`,
    // `start_deadline`) and a later drive reading the ledger can make it
    // `sent`.
    await eventuallyTrue(
      () => world.inbox.list(THREAD)[0]?.state === 'sent',
      3_000,
    );
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('R2-3b: an entry abandoned at its deadline whose start was then refused cleanly is queued and sent once', async () => {
    let calls = 0;
    const world = boot(path(), {
      placementDeadlineMs: 50,
      start: async ({ payload: sent }) => {
        calls += 1;
        if (calls === 1) {
          // Answers only after the deadline, with a clean refusal: nothing
          // reached the engine and no Session took the key.
          await new Promise((resolve) => setTimeout(resolve, 150));
          throw Object.assign(new Error('starting'), {
            code: 'provider_session_starting',
          });
        }
        sends.push(sent.message);
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'turn-next',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await eventuallyTrue(
      () => world.inbox.list(THREAD)[0]?.state === 'sent',
      3_000,
    );
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test('R2-4: the re-check budget counts firings, and a call past it schedules nothing more', async () => {
    let calls = 0;
    const world = boot(path(), {
      retryDelaysMs: [5],
      maxRetries: 3,
      start: async () => {
        calls += 1;
        throw Object.assign(new Error('starting'), {
          code: 'provider_session_starting',
        });
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // The terminal's drive, then exactly three timer firings. Waits on the
    // firings themselves (#4500): a fixed settle missed the last one on a
    // loaded runner.
    await vi.waitFor(() => expect(calls).toBe(4), { timeout: 5_000 });
    await settle(world);
    // The budget is spent: nothing further fires.
    expect(calls).toBe(4);
    // A later event drives once; its refusal schedules no further re-check.
    await emit(world, 'session.state-changed', {
      sessionId: THREAD,
      state: 'ready',
    });
    await vi.waitFor(() => expect(calls).toBe(5), { timeout: 5_000 });
    await settle(world);
    expect(calls).toBe(5);
  });

  test('R2-1: a key whose claim expired on some Session is unconfirmed, and nothing is sent', async () => {
    const world = boot(path(), {
      // The ledger's answer for a claim that outlived its window: it may
      // have been sent, so it must never be sent again.
      inspectDelivery: () => ({ outcome: 'expired' }),
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(followUpSends()).toEqual([]);
    expect(world.inbox.list(THREAD)).toMatchObject([
      { state: 'unconfirmed', reasonCode: 'may_have_been_sent' },
    ]);
  });

  test.each([
    [
      'conversation_start_unconfirmed',
      "Station can't tell if this chat is still starting. Your new message wasn't sent.",
    ],
    [
      'conversation_continuation_unstarted',
      "This chat hasn't finished starting. Your new message wasn't sent.",
    ],
  ])(
    'a refused continuation (%s) keeps the message and never redrives it',
    async (code, reason) => {
      const start = vi.fn(async () => {
        throw Object.assign(new Error('internal detail'), { code });
      });
      const db = path();
      const world = boot(db, { start });
      await startSession(world);
      queueFollowUp(world, 'one');
      await world.inbox.idle();
      expect(world.inbox.list(THREAD, OWNER)).toMatchObject([
        { state: 'refused', message: FOLLOW_UP, reasonCode: code, reason },
      ]);
      expect(world.inbox.list(THREAD, OWNER)[0]).not.toHaveProperty(
        'canResend',
      );
      world.inbox.stop();
      const restarted = boot(db, { start });
      await restarted.inbox.reconcile();
      await restarted.inbox.idle();
      expect(start).toHaveBeenCalledTimes(1);
      expect(restarted.inbox.list(THREAD)).toMatchObject([
        { state: 'refused', reasonCode: code },
      ]);
    },
  );

  test('after two minutes of clean start failures the sender gets help and can still manage the queue', async () => {
    const start = vi.fn(async () => {
      throw new Error('internal detail');
    });
    const world = boot(path(), {
      start,
      retryDelaysMs: [2000, 10000, 30000, 120000],
    });
    await startSession(world);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      queueFollowUp(world, 'first');
      queueFollowUp(world, 'next');
      await world.inbox.idle();
      await vi.advanceTimersByTimeAsync(119999);
      const initial =
        'Station couldn’t send this message yet. It will try again.';
      expect(world.inbox.list(THREAD, OWNER)[0]?.reason).toBe(initial);
      expect(start).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(world.inbox.list(THREAD, OWNER)).toMatchObject([
        {
          state: 'queued',
          reasonCode: 'start_waiting',
          reason:
            'Station will keep trying. You can edit or remove this message.',
        },
        { state: 'queued', position: 2 },
      ]);
      expect(world.inbox.list(THREAD, 'another-user')[0]?.reason).toBe(initial);
      expect(
        world.inbox.editQueued(
          THREAD,
          'next',
          FOLLOW_UP,
          'updated',
          OWNER,
          undefined,
        ),
      ).toBe(true);
      expect(world.inbox.cancel(THREAD, 'next', OWNER).kind).toBe('cancelled');
      await world.inbox.idle();
      expect(start).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([undefined, 'some_internal_code', 'provider_session_start_failed'])(
    'R2-9: a temporary or unknown start error (%s) waits for a change without leaking details',
    async (code) => {
      let wake!: () => void;
      let available = false;
      const world = boot(path(), {
        retryDelaysMs: [],
        engineReadiness: {
          check: () => undefined,
          subscribe(listener) {
            wake = listener;
            return () => {};
          },
        },
        start: async ({ payload, threadId }) => {
          if (!available) {
            const error = new Error('secret internal detail');
            throw code ? Object.assign(error, { code }) : error;
          }
          sends.push(payload.message);
          return {
            outcome: 'started',
            conversationId: THREAD,
            sessionId: threadId,
            turnId: 'turn-1',
          };
        },
      });
      await startSession(world);
      queueFollowUp(world, 'one');
      await world.inbox.idle();
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          state: 'queued',
          position: 1,
          message: FOLLOW_UP,
          reasonCode: 'start_waiting',
          reason: 'Station couldn’t send this message yet. It will try again.',
        },
      ]);
      available = true;
      expect(
        world.inbox.editQueued(
          THREAD,
          'one',
          FOLLOW_UP,
          'revised',
          OWNER,
          undefined,
        ),
      ).toBe(true);
      wake();
      wake();
      await world.inbox.idle();
      expect(sends).toEqual(['revised']);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { state: 'sent', message: 'revised' },
      ]);
    },
  );

  test.each([
    ['engine-sign-in-required', 'refused', 'engine-sign-in-required'],
    ['resource_engine_start_cancelled', 'refused', 'start_refused'],
    ['client_turn_input_conflict', 'refused', 'client_turn_input_conflict'],
    ['SESSION_START_INDETERMINATE', 'unconfirmed', 'may_have_been_sent'],
  ])(
    'a known stop or uncertain start (%s) never replays on reconciliation',
    async (code, state, reasonCode) => {
      let attempts = 0;
      const world = boot(path(), {
        start: async () => {
          attempts++;
          throw Object.assign(new Error('internal'), { code });
        },
      });
      await startSession(world);
      queueFollowUp(world);
      await world.inbox.idle();
      await world.inbox.reconcile();
      expect(attempts).toBe(1);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { state, reasonCode, message: FOLLOW_UP },
      ]);
      if (code === 'resource_engine_start_cancelled')
        expect(world.inbox.list(THREAD)[0]?.reason).toBe(
          'The start was canceled. Send this message again when you’re ready.',
        );
    },
  );

  test('R3-1: a start abandoned at its deadline but still running is never started again alongside it', async () => {
    let calls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    let world: World | undefined;
    world = boot(path(), {
      placementDeadlineMs: 50,
      // A cold start: nothing claims the key until the Session is there, so
      // for the first 400 ms the ledger reads `not-received`.
      start: async ({ threadId, payload: sent, clientTurnId }) => {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (calls === 1)
            await new Promise((resolve) => setTimeout(resolve, 400));
          const result = (await world!.service.dispatch({
            type: 'sendTurn',
            input: { threadId, input: sent.message, clientTurnId },
          })) as ProviderTurnStartResult;
          return {
            outcome: 'started',
            conversationId: threadId,
            sessionId: threadId,
            turnId: result.turnId,
          };
        } finally {
          inFlight -= 1;
        }
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // Past the deadline, then drives while the abandoned start is still held.
    // (Without the guard the first of these can re-queue it at once, so the
    // `unconfirmed` state is not waited for here.)
    await new Promise((resolve) => setTimeout(resolve, 120));
    for (let index = 0; index < 3; index += 1) {
      await emit(world, 'session.state-changed', {
        sessionId: THREAD,
        state: 'ready',
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    expect(maxInFlight).toBe(1);
    expect(calls).toBeLessThanOrEqual(1);
    await eventuallyTrue(
      () => world!.inbox.list(THREAD)[0]?.state === 'sent',
      3_000,
    );
    await settle(world);
    expect(maxInFlight).toBe(1);
    expect(calls).toBe(1);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
  });

  test("R3-4: someone else's unconfirmed entry is listed without its key, and its key reads as held", async () => {
    const READER = 'human:local:reader';
    permitted.add(READER);
    const world = boot(path(), {
      placementDeadlineMs: 50,
      start: async () => new Promise(() => {}),
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'owner-key');
    expect(world.inbox.heldByOther(THREAD, 'owner-key', READER)).toBe(true);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(world.inbox.list(THREAD, OWNER)).toMatchObject([
      { clientTurnId: 'owner-key', state: 'unconfirmed' },
    ]);
    const asReader = world.inbox.list(THREAD, READER);
    expect(asReader).toMatchObject([{ state: 'unconfirmed' }]);
    expect(asReader[0]).not.toHaveProperty('clientTurnId');
    expect(world.inbox.heldByOther(THREAD, 'owner-key', READER)).toBe(true);
    expect(world.inbox.heldByOther(THREAD, 'owner-key', OWNER)).toBe(false);
    // Dismissed, it may never be sent, and the key is no longer held.
    expect(world.inbox.cancel(THREAD, 'owner-key', READER).kind).toBe(
      'cancelled',
    );
    expect(world.inbox.heldByOther(THREAD, 'owner-key', READER)).toBe(false);
  });

  test.each([
    'continuation_workspace_project_context_missing',
    'continuation_workspace_corrupt_worktree_binding',
    'continuation_workspace_worktree_gone',
    'continuation_workspace_different_project',
    'continuation_workspace_worktree_moved',
  ])(
    'R3-5: a continuation workspace refusal keeps its code %s',
    async (code) => {
      const world = boot(path(), {
        start: async () => {
          throw Object.assign(new Error('workspace detail'), { code });
        },
      });
      const firstTurn = await runningFirstTurn(world);
      queueFollowUp(world);
      await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
      await settle(world);
      expect(world.inbox.list(THREAD)).toMatchObject([
        {
          state: 'refused',
          reasonCode: code,
          reason: 'Station could not send this message. Nothing was sent.',
        },
      ]);
    },
  );

  test('R3-6: a newly accepted message gets the re-check budget again; a resubmit does not', async () => {
    let calls = 0;
    const world = boot(path(), {
      retryDelaysMs: [5],
      maxRetries: 3,
      start: async () => {
        calls += 1;
        throw Object.assign(new Error('starting'), {
          code: 'provider_session_starting',
        });
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'a');
    // Reaches `expected`, then stays there: nothing more is scheduled.
    const callsSettleAt = async (expected: number) => {
      await eventuallyTrue(() => calls >= expected, 3_000);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await world.inbox.idle();
      expect(calls).toBe(expected);
    };
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // The terminal's drive and three firings: the budget is spent.
    await callsSettleAt(4);
    // The same submission again is not a new message: one drive, no firing.
    expect(queueFollowUp(world, 'a').outcome).toBe('queued');
    await callsSettleAt(5);
    // A new key: its submit's drive, then three firings again.
    expect(queueFollowUp(world, 'b').outcome).toBe('queued');
    await callsSettleAt(9);
  });

  test('R3-3: a device is judged at placement against the time its message was queued', async () => {
    let clock = Date.UTC(2026, 9, 20, 12);
    const asked: number[] = [];
    const world = boot(path(), {
      now: () => clock,
      deviceMaySend: (deviceId, since) => {
        asked.push(since);
        return deviceId === 'phone';
      },
    });
    const firstTurn = await runningFirstTurn(world);
    const queuedAt = clock;
    expect(
      world.inbox.submit({
        conversationId: THREAD,
        clientTurnId: 'from-phone',
        payload: {
          ...payload,
          clientOrigin: {
            version: 1,
            actor: { kind: 'device', deviceId: 'phone' },
            reported: { version: 1, surface: 'web', build: null },
          },
        },
      }).outcome,
    ).toBe('queued');
    clock += 60_000;
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    await settle(world);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    // At submit and at placement, both against the time it was queued.
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(new Set(asked)).toEqual(new Set([queuedAt]));
  });

  test('R5-4: a key is in flight from its start until it answers, and a dismissal does not end that', async () => {
    const READER = 'human:local:reader';
    permitted.add(READER);
    let answer!: () => void;
    const world = boot(path(), {
      placementDeadlineMs: 50,
      start: () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              outcome: 'started',
              conversationId: THREAD,
              sessionId: THREAD,
              turnId: 'turn-late',
            });
        }),
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'owner-key');
    expect(world.inbox.inFlight(THREAD, 'owner-key')).toBe(false);
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // Before its deadline: started, not answered.
    await eventuallyTrue(() => answer !== undefined, 1_000);
    expect(world.inbox.list(THREAD)).toMatchObject([{ state: 'sending' }]);
    expect(world.inbox.inFlight(THREAD, 'owner-key')).toBe(true);
    // Past it, and dismissed: the send already under way still runs.
    await eventuallyTrue(
      () => world.inbox.list(THREAD)[0]?.state === 'unconfirmed',
      1_000,
    );
    expect(world.inbox.cancel(THREAD, 'owner-key', READER).kind).toBe(
      'cancelled',
    );
    expect(world.inbox.heldByOther(THREAD, 'owner-key', READER)).toBe(false);
    expect(world.inbox.inFlight(THREAD, 'owner-key')).toBe(true);
    answer();
    await eventuallyTrue(
      () => !world.inbox.inFlight(THREAD, 'owner-key'),
      1_000,
    );
  });

  test('R8-1: a head whose key a live owner holds past the in-flight bound (age-only) stays queued, is never sent, and its sender can withdraw it', async () => {
    let starts = 0;
    const world = boot(path(), {
      retryDelaysMs: [5],
      maxRetries: 3,
      // #3660: a live or unknown owner's claim this old may still deliver.
      inspectDelivery: () => ({
        outcome: 'indeterminate',
        ageOnly: true,
        sessionId: THREAD,
      }),
      start: async () => {
        starts += 1;
        return {
          outcome: 'started',
          conversationId: THREAD,
          sessionId: THREAD,
          turnId: 'never',
        };
      },
    });
    const firstTurn = await runningFirstTurn(world);
    queueFollowUp(world, 'a');
    queueFollowUp(world, 'b');
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
    // The terminal's drive and the bounded re-checks, all spent.
    await new Promise((resolve) => setTimeout(resolve, 300));
    await world.inbox.idle();
    expect(starts).toBe(0);
    expect(world.inbox.list(THREAD)).toMatchObject([
      { clientTurnId: 'a', state: 'queued' },
      { clientTurnId: 'b', state: 'queued' },
    ]);
    // It holds the queue until it resolves or is withdrawn.
    expect(world.inbox.cancel(THREAD, 'a', OWNER).kind).toBe('cancelled');
    expect(world.inbox.list(THREAD)[0]).toMatchObject({
      clientTurnId: 'a',
      state: 'cancelled',
    });
  });

  test('a real ACP child exiting before initialize stops at 30 failed attempts', async () => {
    const home = makeTempDir('inbox-exiting-');
    const claude = join(home, 'claude');
    const codex = join(home, 'codex');
    mkdirSync(claude);
    mkdirSync(codex);
    const adapter = new AcpAdapter({
      managedWorkspaceHomeDir: home,
      getConnections: async () => [
        {
          id: 'exiting',
          name: 'Exiting',
          enabled: true,
          command: process.execPath,
          args: [
            '-e',
            "require('fs').appendFileSync('starts', 'x');process.exit(1)",
          ],
        },
      ],
      logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      processFactory: (options) =>
        new ACPProcess({
          ...options,
          credentialEnv: undefined,
          spawnEnv: () => ({
            HOME: home,
            USERPROFILE: home,
            USER: 'station-test',
            LOGNAME: 'station-test',
            CLAUDE_CONFIG_DIR: claude,
            CODEX_HOME: codex,
            ...(process.platform === 'win32'
              ? { SystemRoot: process.env.SystemRoot }
              : {}),
          }),
        }),
    });
    const failures: unknown[] = [];
    const world = boot(path(), {
      retryDelaysMs: [5],
      start: async () => {
        try {
          await adapter.startSession({
            provider: 'acp',
            threadId: THREAD,
            cwd: home,
            metadata: { connectionId: 'exiting' },
          });
          return { outcome: 'indeterminate' };
        } catch (error) {
          failures.push(error);
          throw error;
        }
      },
    });
    try {
      await startSession(world);
      queueFollowUp(world);
      await vi.waitFor(
        () => {
          expect({
            attempts: failures.length,
            last: failures.at(-1),
            state: world.inbox.list(THREAD)[0]?.state,
          }).toMatchObject({
            attempts: 30,
            state: 'refused',
          });
        },
        { timeout: 30000, interval: 100 },
      );
      expect(world.inbox.list(THREAD)[0]?.reasonCode).toBe('start_retry_limit');
      expect(readFileSync(join(home, 'starts'), 'utf8')).toBe('x'.repeat(30));
      expect(failures).toHaveLength(30);
      for (const failure of failures)
        expect(failure).toMatchObject({
          name: 'SessionStartRefusedError',
          code: 'provider_session_start_failed',
          failurePhase: 'refused',
        });
    } finally {
      await adapter.stopAll();
    }
  }, 60000);

  test.each(['session.exited', 'engine change', 'later engine change'])(
    'a failed start that reports %s respects the pause and stops at the attempt limit',
    async (event) => {
      let changed!: () => void;
      let sessionEvent!: () => void;
      let attempts = 0;
      const world = boot(path(), {
        retryDelaysMs: [2000, 10000, 30000, 120000],
        maxRetries: 5,
        subscribe(listener) {
          sessionEvent = () =>
            listener({ threadId: THREAD, method: 'session.exited' });
          return () => {};
        },
        engineReadiness: {
          check: () => undefined,
          subscribe(listener) {
            changed = listener;
            return () => {};
          },
        },
        start: async () => {
          if (++attempts <= 5) {
            sessionEvent();
            if (event === 'engine change') changed();
          }
          throw new Error('start failed');
        },
      });
      await startSession(world);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      try {
        queueFollowUp(world);
        await world.inbox.idle();
        await vi.advanceTimersByTimeAsync(1999);
        expect(attempts).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(attempts).toBe(2);
        const later = event === 'later engine change';
        const pauses = later ? [4000, 6000, 8000] : [10000, 30000, 120000];
        for (const [index, pause] of pauses.entries()) {
          sessionEvent();
          if (later) changed();
          await vi.advanceTimersByTimeAsync(pause - 1);
          expect(attempts).toBe(2 + index);
          await vi.advanceTimersByTimeAsync(1);
          expect(attempts).toBe(3 + index);
        }
        changed();
        sessionEvent();
        await vi.advanceTimersByTimeAsync(120000);
        expect(attempts).toBe(5);
        expect(world.inbox.list(THREAD)).toMatchObject([
          {
            state: 'refused',
            reasonCode: 'start_retry_limit',
            message: FOLLOW_UP,
          },
        ]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test.each([
    ['with the event every start writes', true],
    ['without an event', false],
  ])(
    'a start that keeps failing for an unknown reason waits for its next pause, %s',
    async (_name, writes) => {
      let attempts = 0;
      const world = boot(path(), {
        retryDelaysMs: [60_000],
        start: async () => {
          attempts++;
          // Ends a loop, so that this test can say how often it was tried.
          if (attempts > 25)
            throw Object.assign(new Error('internal'), {
              code: 'engine-sign-in-required',
            });
          if (writes)
            await emit(world, 'session.started', {
              sessionId: THREAD,
              metadata: { userId: OWNER },
            });
          throw Object.assign(new Error('internal'), {
            code: 'some_internal_code',
          });
        },
      });
      await startSession(world);
      queueFollowUp(world);
      await settle(world);
      expect(attempts).toBe(1);
      expect(world.inbox.list(THREAD)).toMatchObject([
        { state: 'queued', reasonCode: 'start_waiting' },
      ]);
    },
  );
});

describe('withdrawing several entries, and a sender placement policy (#3628)', () => {
  const path = () =>
    join(makeTempDir('thread-inbox-withdraw-'), 'orchestration.sqlite');

  /**
   * Two of the owner's entries queued while the conversation read busy, then
   * the conversation goes idle with no event to drive it: the moment a
   * withdrawal meets.
   */
  async function twoQueuedOnAnIdleTarget(
    extra: Partial<ThreadInboxDeliveryPorts> = {},
  ) {
    const held = { busy: true };
    let world!: World;
    world = boot(path(), {
      coordinatorBusy: (threadId) =>
        held.busy || world.service.hasActiveTurn(threadId),
      // No re-check inside the test: only a drive can place them.
      retryDelaysMs: [60 * 60_000],
      maxRetries: 1,
      ...extra,
    });
    await startSession(world);
    for (const key of ['wake-1', 'wake-2'])
      expect(
        world.inbox.submit({
          conversationId: THREAD,
          clientTurnId: key,
          payload: { message: `message ${key}`, actor: { userId: OWNER } },
        }),
      ).toMatchObject({ outcome: 'queued' });
    await settle(world);
    expect(sends).toEqual([]);
    held.busy = false;
    return world;
  }

  test.each([
    'before subscription',
    'during the first check',
    'after the check',
  ])(
    'startup sends once when the engine becomes ready %s, without a timer',
    async (order) => {
      const file = path();
      const first = boot(file, { coordinatorBusy: () => true });
      await startSession(first);
      queueFollowUp(first);
      await first.inbox.idle();
      await crash(first);
      let wake: (() => void) | undefined;
      let ready = false;
      const connect = () => {
        ready = true;
        wake?.();
      };
      if (order === 'before subscription') connect();
      const second = boot(file, {
        // Only startup and the engine notification can drive this queue.
        subscribe: () => () => {},
        retryDelaysMs: [],
        engineReadiness: {
          subscribe(listener) {
            wake = listener;
            return () => {
              wake = undefined;
            };
          },
          check: async () => {
            if (ready) return;
            if (order === 'during the first check') connect();
            return { kind: 'waiting', reason: 'Waiting for goose to start' };
          },
        },
      });
      await startSession(second);
      await second.inbox.reconcile();
      if (order === 'after the check') {
        expect(sends).toEqual([]);
        expect(second.inbox.list(THREAD)[0]?.reasonCode).toBe(
          'engine_starting',
        );
        connect();
        await second.inbox.idle();
      }
      expect(sends).toEqual([FOLLOW_UP]);
      expect(second.inbox.list(THREAD)).toMatchObject([{ state: 'sent' }]);
    },
  );

  test('a slow engine gets help after two minutes and still wakes automatically', async () => {
    let ready = false;
    let wake!: () => void;
    const changed = vi.fn();
    const world = boot(path(), {
      engineReadiness: {
        check: async () =>
          ready
            ? undefined
            : {
                kind: 'waiting',
                reason: 'Waiting for goose to start',
                slowReason: 'goose still hasn’t started. Check it in Engines.',
              },
        subscribe(listener) {
          wake = listener;
          return () => {};
        },
        changed,
      },
      retryDelaysMs: [2000, 10000, 30000, 120000],
      maxRetries: 4,
    });
    await startSession(world);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      queueFollowUp(world);
      await world.inbox.idle();
      await vi.advanceTimersByTimeAsync(119999);
      expect(world.inbox.list(THREAD)[0]?.reason).toBe(
        'Waiting for goose to start',
      );
      expect(changed).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(world.inbox.list(THREAD)[0]).toMatchObject({
        state: 'queued',
        reason: 'goose still hasn’t started. Check it in Engines.',
      });
      expect(changed).toHaveBeenCalledTimes(2);
      expect(sends).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    ready = true;
    wake();
    await world.inbox.idle();
    expect(sends).toEqual([FOLLOW_UP]);
  });

  test('a failed engine configuration read retries while another chat goes ahead', async () => {
    let readable = false;
    let reads = 0;
    const world = boot(path(), {
      engineReadiness: {
        check(threadId) {
          if (threadId !== THREAD) return;
          reads++;
          return readable
            ? Promise.resolve(undefined)
            : Promise.reject(new Error('configuration not readable'));
        },
        subscribe: () => () => {},
      },
      retryDelaysMs: [50],
    });
    await startSession(world);
    const other = 'conversation-2';
    await world.service.dispatch({
      type: 'startSession',
      input: {
        threadId: other,
        provider: 'claude',
        metadata: { userId: OWNER },
      },
    });
    await emit(world, 'session.started', {
      threadId: other,
      sessionId: other,
      metadata: { userId: OWNER },
    });
    queueFollowUp(world);
    world.inbox.submit({
      conversationId: other,
      clientTurnId: 'independent',
      payload: { ...payload, message: 'independent' },
    });
    await world.inbox.idle();
    expect(reads).toBeGreaterThan(0);
    expect(world.inbox.list(THREAD)).toMatchObject([
      { state: 'queued', message: FOLLOW_UP },
    ]);
    expect(sends).toEqual(['independent']);
    readable = true;
    await eventuallyTrue(
      () => world.inbox.list(THREAD)[0]?.state === 'sent',
      3000,
    );
    expect(reads).toBeGreaterThan(1);
    expect(sends).toEqual(['independent', FOLLOW_UP]);
  });

  test('a second restart still waits, then sends only the edited message once on duplicate engine events', async () => {
    const file = path();
    const first = boot(file, { coordinatorBusy: () => true });
    await startSession(first);
    for (const key of ['discard', 'keep']) queueFollowUp(first, key);
    await first.inbox.idle();
    await crash(first);

    let ready = false;
    const listeners = new Set<() => void>();
    const ports: Partial<ThreadInboxDeliveryPorts> = {
      retryDelaysMs: [],
      engineReadiness: {
        check: async () =>
          ready
            ? undefined
            : { kind: 'waiting', reason: 'Waiting for Notes helper to start' },
        subscribe(wake) {
          listeners.add(wake);
          return () => listeners.delete(wake);
        },
      },
    };
    const second = boot(file, ports);
    await startSession(second);
    await second.inbox.reconcile();
    expect(second.inbox.list(THREAD)).toMatchObject([
      { state: 'queued', position: 1, reasonCode: 'engine_starting' },
      { state: 'queued', position: 2 },
    ]);
    expect(second.inbox.cancel(THREAD, 'discard', OWNER).kind).toBe(
      'cancelled',
    );
    expect(
      second.inbox.editQueued(
        THREAD,
        'keep',
        FOLLOW_UP,
        'edited',
        OWNER,
        undefined,
      ),
    ).toBe(true);
    await second.inbox.idle();
    await crash(second);
    expect(listeners.size).toBe(0);

    const third = boot(file, ports);
    await startSession(third);
    await third.inbox.reconcile();
    expect(third.inbox.list(THREAD)).toMatchObject([
      { state: 'cancelled' },
      {
        state: 'queued',
        position: 1,
        message: 'edited',
        reason: 'Waiting for Notes helper to start',
      },
    ]);
    expect(sends).toEqual([]);
    ready = true;
    for (const wake of listeners) {
      wake();
      wake();
    }
    await third.inbox.idle();
    expect(sends).toEqual(['edited']);
    expect(third.inbox.list(THREAD)).toMatchObject([
      { state: 'cancelled' },
      { state: 'sent' },
    ]);
  });

  test('a waiting automation enters placement only after the person’s earlier turn ends', async () => {
    let ready = false;
    let wake!: () => void;
    const placed: string[] = [];
    const world = boot(path(), {
      retryDelaysMs: [],
      engineReadiness: {
        check: async () =>
          ready
            ? undefined
            : { kind: 'waiting', reason: 'Waiting for the engine to start' },
        subscribe(listener) {
          wake = listener;
          return () => {};
        },
      },
      automation: {
        placementRefusal: () => undefined,
        runPlacement: async (input, start) => {
          placed.push(input.clientTurnId);
          return start();
        },
      },
    });
    await startSession(world);
    queueFollowUp(world, 'person');
    world.inbox.submit({
      conversationId: THREAD,
      clientTurnId: 'rule',
      payload: {
        ...payload,
        message: 'scheduled',
        serverAutomationIntentId: 'a'.repeat(64),
      },
    });
    await world.inbox.idle();
    expect(sends).toEqual([]);
    expect(placed).toEqual([]);
    ready = true;
    wake();
    await world.inbox.idle();
    expect(sends).toEqual([FOLLOW_UP]);
    expect(placed).toEqual([]);
    const owner = world.adapter.entered[0];
    if (!owner) throw new Error('The person’s turn never reached the engine');
    await emit(
      world,
      'turn.started',
      { turnId: 'turn-1', prompt: FOLLOW_UP },
      owner,
    );
    await emit(world, 'turn.completed', { turnId: 'turn-1' }, owner);
    await settle(world);
    expect(sends).toEqual([FOLLOW_UP, 'scheduled']);
    expect(placed).toEqual(['rule']);
  });

  test('an engine turned off while waiting explains the refusal and retains the text', async () => {
    let off = false;
    let wake!: () => void;
    const world = await twoQueuedOnAnIdleTarget({
      engineReadiness: {
        check: async () =>
          off
            ? {
                kind: 'refused',
                reasonCode: 'engine_disabled',
                reason: 'Turn it on in Engines.',
              }
            : { kind: 'waiting', reason: 'Waiting for Notes helper to start' },
        subscribe(listener) {
          wake = listener;
          return () => {};
        },
      },
    });
    await world.inbox.reconcile();
    expect(world.inbox.list(THREAD)[0]).toMatchObject({
      state: 'queued',
      reasonCode: 'engine_starting',
    });
    off = true;
    wake();
    await world.inbox.idle();
    expect(world.inbox.list(THREAD)).toMatchObject(
      ['wake-1', 'wake-2'].map((key) => ({
        message: `message ${key}`,
        state: 'refused',
        reasonCode: 'engine_disabled',
        reason: 'Turn it on in Engines.',
      })),
    );
    expect(sends).toEqual([]);
  });

  test('cancelling one at a time drives in between: the other entry is placed', async () => {
    const world = await twoQueuedOnAnIdleTarget();
    expect(world.inbox.cancel(THREAD, 'wake-1', OWNER)).toMatchObject({
      kind: 'cancelled',
    });
    await settle(world);
    expect(sends).toEqual(['message wake-2']);
  });

  test('cancelQueued withdraws every entry before driving: nothing is placed', async () => {
    const world = await twoQueuedOnAnIdleTarget();
    expect(
      world.inbox.cancelQueued(THREAD, ['wake-1', 'wake-2'], OWNER),
    ).toEqual(['wake-1', 'wake-2']);
    await settle(world);
    expect(sends).toEqual([]);
    expect(world.inbox.list(THREAD).map((entry) => entry.state)).toEqual([
      'cancelled',
      'cancelled',
    ]);
  });

  test('cancelQueued leaves another sender’s entry and an unknown key alone', async () => {
    const world = await twoQueuedOnAnIdleTarget();
    expect(
      world.inbox.cancelQueued(THREAD, ['wake-1', 'missing'], 'someone-else'),
    ).toEqual([]);
  });

  test('a placement policy refusal settles the entry refused and sends nothing', async () => {
    const asked: string[] = [];
    const world = await twoQueuedOnAnIdleTarget({
      placementRefusal: ({ clientTurnId, queuedAt }) => {
        asked.push(clientTurnId);
        expect(typeof queuedAt).toBe('number');
        return clientTurnId === 'wake-1'
          ? { reasonCode: 'coordinator_retired', reason: 'Not the target.' }
          : undefined;
      },
    });
    // An event drives the idle conversation.
    await emit(world, 'session.state-changed', { state: 'ready' });
    await settle(world);
    expect(sends).toEqual(['message wake-2']);
    expect(world.inbox.list(THREAD)).toEqual([
      expect.objectContaining({
        clientTurnId: 'wake-1',
        state: 'refused',
        reasonCode: 'coordinator_retired',
      }),
      expect.objectContaining({ clientTurnId: 'wake-2', state: 'sent' }),
    ]);
    expect(asked).toEqual(['wake-1', 'wake-2']);
  });
});

test('restart preserves delivery proof before applying coordinator policy', async () => {
  const file = join(
    makeTempDir('review-policy-recovery-'),
    'orchestration.sqlite',
  );
  const first = boot(file);
  const firstTurn = await runningFirstTurn(first);
  const cs = first.store.coordinatorStore();
  cs.designate({
    conversationId: THREAD,
    actor: { userId: OWNER },
    replace: false,
    now: Date.now(),
  });
  for (const sessionId of ['source-a', 'source-b'])
    cs.recordItem(
      OWNER,
      { kind: 'finished', sessionId, itemKey: sessionId, title: sessionId },
      Date.now(),
    );
  const claim = cs.claimWake({
    designation: cs.designation(OWNER)!,
    now: Date.now(),
    compose: () => FOLLOW_UP,
  });
  if (claim.outcome !== 'claimed') throw new Error('claim prerequisite');
  const key = coordinatorWakeClientTurnId(claim.wake.id);
  first.afterStart.hang = true;
  first.inbox.submit({ conversationId: THREAD, clientTurnId: key, payload });
  await emit(first, 'turn.completed', { turnId: 'turn-1' }, firstTurn);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(followUpSends()).toEqual([FOLLOW_UP]);
  expect(first.inbox.entry(THREAD, key)?.state).toBe('sending');
  await crash(first);

  let policy: CoordinatorWakeDelivery | undefined;
  const second = boot(file, {
    placementRefusal: ({ conversationId, clientTurnId, payload, queuedAt }) =>
      policy?.placementRefusal({
        conversationId,
        clientTurnId,
        userId: payload.actor.userId,
        queuedAt,
      }),
  });
  policy = new CoordinatorWakeDelivery({
    store: second.store.coordinatorStore(),
    enabled: () => true,
    mayRead: (_userId, sessionId) => sessionId !== 'source-b',
    conversationOf: (id) => id,
    delegatedBy: () => undefined,
    submit: (input) => second.inbox.submit(input),
    withdrawQueuedWakes: () => 0,
    logger: { warn: vi.fn() },
    setTimer: () => () => {},
  });
  try {
    await startSession(second);
    await second.inbox.reconcile();
    await settle(second);
    expect(followUpSends()).toEqual([FOLLOW_UP]);
    expect({
      entry: second.inbox.entry(THREAD, key)?.state,
      nonDelivery: second.inbox.nonDeliveryReason(THREAD, key),
      released: second.store
        .coordinatorStore()
        .waitingItems(OWNER)
        .map((item) => item.sessionId),
    }).toEqual({ entry: 'sent', nonDelivery: undefined, released: [] });
  } finally {
    policy.stop();
  }
});

describe('inbox turn dispatch origin (#4512)', () => {
  const by = (
    actor: { kind: string; deviceId?: string },
    sender?: { kind: string; sessionId: string },
  ) => ({
    clientOrigin: {
      version: 1,
      actor,
      reported: { version: 1, surface: 'unknown' },
      ...(sender ? { sender } : {}),
    } as never,
  });
  test.each([
    // An Automation's entry is automation, whatever sends it.
    [
      { serverAutomationIntentId: 'a'.repeat(64), ...by({ kind: 'internal' }) },
      true,
      'automation',
    ],
    [by({ kind: 'operator' }), true, 'interactive'],
    [by({ kind: 'device', deviceId: 'phone' }), false, 'interactive'],
    [by({ kind: 'internal' }), true, 'task-dispatch'],
    // A delegated child's result into a Task's Session is delegation; off a
    // Task, with nothing known of the parent, it says nothing.
    [
      by({ kind: 'internal' }, { kind: 'delegation-result', sessionId: 'c' }),
      true,
      'delegation',
    ],
    [
      by({ kind: 'internal' }, { kind: 'delegation-result', sessionId: 'c' }),
      false,
      'unknown',
    ],
    // A scheduled Automation run says so itself; never Task work.
    [
      { dispatchOrigin: 'automation', ...by({ kind: 'internal' }) },
      true,
      'automation',
    ],
    // Station's own entry with no Task behind the Session says nothing.
    [by({ kind: 'internal' }), false, 'unknown'],
    [by({ kind: 'unknown' }), true, 'unknown'],
    [{}, true, 'unknown'],
  ] as const)('%o (Task-bound %s) is %s', (payload, taskBound, expected) => {
    expect(inboxTurnDispatchOrigin(payload, taskBound)).toBe(expected);
  });

  // The parent decides a delegated result off a Task (#4512 review).
  const result = by(
    { kind: 'internal' },
    { kind: 'delegation-result', sessionId: 'c' },
  );
  test("a delegated result into a person's chat stays the person's", () => {
    expect(
      inboxTurnDispatchOrigin(result, false, {
        delegatedChild: false,
        priorOrigin: () => 'interactive',
      }),
    ).toBe('interactive');
  });
  test('a delegated result into a delegated child Station derived is delegation', () => {
    expect(
      inboxTurnDispatchOrigin(result, false, {
        delegatedChild: true,
        priorOrigin: () => 'interactive',
      }),
    ).toBe('delegation');
  });
});
