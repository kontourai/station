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
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import type { TaskLeadBindResult, TaskLeadWish } from '../task-lead-binding.js';

/**
 * A chat that will lead a Task is bound to it through the real service and
 * store: at rest, when its reply ends, before its next turn, and when Station
 * starts. The Task store is the only part replaced.
 */
const makeTempDir = trackTempDirs();
const CHAT = 'harbor-chat';
const TASK = { projectId: 'harbor', taskId: 'release-notes' };
const BOUND = { kind: 'bound', sessionId: CHAT };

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
  const connect = (initial?: TaskLeadWish) => {
    wish = initial;
    service.bindTaskLeadWishes({
      pending: () => (wish ? [wish] : []),
      forConversation: (id) => (id === CHAT ? wish : undefined),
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
    service,
    settled,
    /** The Task store recorded the wish; nobody has acted on it yet. */
    record: () => {
      wish = { conversationId: CHAT, ...TASK };
    },
    start: () =>
      service.dispatch({
        type: 'startSession',
        input: { threadId: CHAT, provider: 'claude' },
      }),
    send: () =>
      service.dispatch({
        type: 'sendTurn',
        input: { threadId: CHAT, input: 'work', clientTurnId: randomUUID() },
      }),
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

  test('is refused for a second Task and still answers messages', async () => {
    const station = boot(database());
    station.connect();
    await station.start();
    station.record();
    await station.service.settleTaskLeadWish(CHAT);
    expect(
      await station.service.bindConversationAsTaskLead({
        conversationId: CHAT,
        projectId: 'harbor',
        taskId: 'another',
      }),
    ).toEqual({ kind: 'refused', reason: 'has-led-a-task' });
    expect(station.binding()).toEqual(TASK);
    await station.send();
    expect(station.adapter.turns).toHaveLength(1);
  });
});
