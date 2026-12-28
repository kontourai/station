import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createGateTestRegistry,
  GateTestAdapter,
} from '../../../__test-utils__/orchestration-gate-test-harness.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type {
  ProviderSendTurnInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import type {
  TaskLeadBindResult,
  TaskLeadPermission,
  TaskLeadWish,
} from '../task-lead-binding.js';

/**
 * A chat that will lead a Task is bound to it through the real service and
 * store: at rest, when its reply ends, before its next turn, and when Station
 * starts. The Task store is the only part replaced.
 */
const makeTempDir = trackTempDirs();
const CHAT = 'harbor-chat';
const TASK = { projectId: 'harbor', taskId: 'release-notes' };
const BOUND = { kind: 'bound', sessionId: CHAT };
const GRANTED: TaskLeadPermission = { kind: 'granted', current: () => true };

class ReplyingAdapter extends GateTestAdapter {
  readonly turns: { turnId: string; invocationId?: string }[] = [];
  /** What the store says about the chat at the moment a turn reaches it. */
  readonly bindingAtTurn: unknown[] = [];
  constructor(private readonly readBinding: () => unknown) {
    super();
  }
  override async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    this.bindingAtTurn.push(this.readBinding());
    const turn = {
      turnId: `turn-${this.turns.length + 1}`,
      ...(input.invocationId ? { invocationId: input.invocationId } : {}),
    };
    this.turns.push(turn);
    this.report('turn.started', turn);
    return { threadId: input.threadId, turnId: turn.turnId };
  }
  finishReply(): void {
    this.report('turn.completed', this.turns.at(-1)!);
  }
  private report(method: string, turn: object): void {
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      threadId: CHAT,
      createdAt: new Date().toISOString(),
      method,
      ...turn,
    } as CanonicalRuntimeEvent);
  }
}

const open: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

function boot(database: string) {
  const store = new EventStore(database);
  const binding = () => store.readProjectTaskRoomExecutionBinding(CHAT);
  const adapter = new ReplyingAdapter(binding);
  const service = new OrchestrationService({
    adapterRegistry: createGateTestRegistry(adapter),
    eventBus: new EventBus(),
    eventStore: store,
    logger: { debug: vi.fn(), warn: vi.fn() },
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await service.shutdown();
    adapter.events.close();
    store.close();
  };
  open.push(close);

  let wish: TaskLeadWish | undefined;
  const settled: TaskLeadBindResult[] = [];
  const person = {
    permission: async (): Promise<TaskLeadPermission> => GRANTED,
  };
  const connect = (initial?: TaskLeadWish) => {
    wish = initial;
    service.bindTaskLeadWishes({
      pending: () => (wish ? [wish] : []),
      forConversation: (id) => (id === CHAT ? wish : undefined),
      permission: () => person.permission(),
      settled: async (_wish, result) => {
        settled.push(result);
        wish = undefined;
      },
    });
  };
  return {
    adapter,
    binding,
    close,
    connect,
    person,
    service,
    settled,
    /** The Task store recorded the wish; nobody has acted on it yet. */
    record: () => {
      wish = { conversationId: CHAT, ...TASK };
    },
    start: () =>
      service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId: CHAT,
            provider: 'claude',
            metadata: { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
          },
        },
        { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      ),
    send: () =>
      service.dispatch(
        {
          type: 'sendTurn',
          input: { threadId: CHAT, input: 'work', clientTurnId: randomUUID() },
        },
        { userId: LOCAL_OPERATOR_PRINCIPAL_ID },
      ),
  };
}

const database = () => join(makeTempDir('task-lead-wish-'), 'o.sqlite');

describe('a chat that will lead a Task', () => {
  test('is bound at once when it is at rest', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    station.record();
    await station.service.settleTaskLeadWish(CHAT);
    expect(station.settled).toEqual([BOUND]);
    expect(station.binding()).toEqual(TASK);
  });

  test('keeps its running reply and is bound when the reply ends', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    await station.send();
    station.record();
    await station.service.settleTaskLeadWish(CHAT);
    expect(station.settled).toEqual([]);
    expect(station.binding()).toBeUndefined();

    station.adapter.finishReply();
    await vi.waitFor(() => expect(station.settled).toEqual([BOUND]));
    expect(station.binding()).toEqual(TASK);
    expect(station.adapter.turns).toHaveLength(1);
  });

  test('is bound before its next message reaches the engine', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    station.record();
    await station.send();
    expect(station.adapter.bindingAtTurn).toEqual([TASK]);
    expect(station.settled).toEqual([BOUND]);
  });

  test('is bound after a restart, without anyone asking again', async () => {
    const file = database();
    const before = boot(file);
    await before.start();
    await before.close();

    const after = boot(file);
    after.connect({ conversationId: CHAT, ...TASK });
    after.service.initialize();
    await vi.waitFor(() => expect(after.settled).toEqual([BOUND]));
    expect(after.binding()).toEqual(TASK);
    expect(after.adapter.turns).toEqual([]);
  });

  test('is refused when the person lost access while the reply ran', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    await station.send();
    station.record();
    await station.service.settleTaskLeadWish(CHAT);
    station.person.permission = async () => ({ kind: 'denied' });
    station.adapter.finishReply();
    await vi.waitFor(() =>
      expect(station.settled).toEqual([
        { kind: 'refused', reason: 'not-allowed' },
      ]),
    );
    expect(station.binding()).toBeUndefined();
    // Access that comes back later binds nothing: the wish is settled.
    station.person.permission = async () => GRANTED;
    await station.send();
    expect(station.adapter.bindingAtTurn.at(-1)).toBeUndefined();
    expect(station.settled).toHaveLength(1);
  });

  test('keeps the wish while access can’t be read, and still answers', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    station.record();
    station.person.permission = async () => {
      throw new Error('unreadable');
    };
    await station.send();
    expect(station.adapter.turns).toHaveLength(1);
    expect(station.settled).toEqual([]);
    expect(station.binding()).toBeUndefined();
    station.person.permission = async () => GRANTED;
    station.adapter.finishReply();
    await vi.waitFor(() => expect(station.settled).toEqual([BOUND]));
  });

  test('bound before a crash, it is reported as bound without asking', async () => {
    const file = database();
    const before = boot(file);
    await before.start();
    await before.service.bindConversationAsTaskLead(
      { conversationId: CHAT, ...TASK },
      async () => GRANTED,
    );
    await before.close();
    // Station stopped before the Task store heard of it.
    const after = boot(file);
    after.person.permission = async () => ({ kind: 'denied' });
    after.connect({ conversationId: CHAT, ...TASK });
    after.service.initialize();
    await vi.waitFor(() => expect(after.settled).toEqual([BOUND]));
    expect(after.binding()).toEqual(TASK);
  });

  test('is refused for a second Task and still answers messages', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    station.record();
    await station.service.settleTaskLeadWish(CHAT);
    expect(
      await station.service.bindConversationAsTaskLead(
        { conversationId: CHAT, projectId: 'harbor', taskId: 'another' },
        async () => GRANTED,
      ),
    ).toEqual({ kind: 'refused', reason: 'has-led-a-task' });
    expect(station.binding()).toEqual(TASK);
    await station.send();
    expect(station.adapter.turns).toHaveLength(1);
  });
});
