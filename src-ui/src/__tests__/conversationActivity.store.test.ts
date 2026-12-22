/**
 * @vitest-environment jsdom
 *
 * #2309 Phase B: the client reads liveness from the server's
 * `ConversationTurnActivity`, delivered by every carrier, keyed by
 * conversation and kept at the newest `asOfSequence`.
 *
 * Every case drives the real carrier seams (`applyOrchestrationSnapshot`,
 * `handleOrchestrationEvent` with its stream binding) into the real store and
 * reads the real predicates the composer, the Stop control and the streaming
 * row use. Fixtures are the exact wire shapes Phase A emits, typed against
 * the contracts rather than cast.
 */

import type {
  ConversationTurnActivity,
  OrchestrationConversationStreamBinding,
} from '@kontourai/station-contracts/orchestration';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { OrchestrationSnapshotPayload } from '../hooks/orchestration/types';

const API = 'http://station.test';
const CONVERSATION = 'claude:conv-2309';
const CHILD = `${CONVERSATION}:session:child-2`;
const TURN = 'turn-child-7';
const STARTED_AT = '2026-09-22T18:55:25.000Z';

function openActivity(
  asOfSequence: number,
  extra: Partial<ConversationTurnActivity> = {},
): ConversationTurnActivity {
  return {
    conversationId: CONVERSATION,
    asOfSequence,
    openTurn: { turnId: TURN, threadId: CHILD, startedAt: STARTED_AT },
    lastActivityAt: STARTED_AT,
    ...extra,
  };
}

function closedActivity(asOfSequence: number): ConversationTurnActivity {
  return {
    conversationId: CONVERSATION,
    asOfSequence,
    lastActivityAt: '2026-09-22T18:57:44.000Z',
  };
}

/**
 * A reload's connect-time snapshot: the ROOT row (the chat's own key) is
 * idle, and the lineage child running the turn is a different row. Both carry
 * the same conversation activity, as Phase A serializes them.
 */
function reloadSnapshot(
  activity: ConversationTurnActivity | undefined,
): OrchestrationSnapshotPayload {
  return {
    sessions: [
      {
        provider: 'claude',
        threadId: CONVERSATION,
        status: 'running',
        hasActiveTurn: false,
        ...(activity ? { conversationActivity: activity } : {}),
      },
      {
        provider: 'claude',
        threadId: CHILD,
        status: 'running',
        hasActiveTurn: activity?.openTurn !== undefined,
        ...(activity ? { conversationActivity: activity } : {}),
      },
    ],
  };
}

type Client = {
  store: typeof import('../contexts/active-chats-store').activeChatsStore;
  isTurnInFlight: typeof import('../contexts/active-chats-state').isTurnInFlight;
  isTurnStreamLive: typeof import('../utils/execution').isTurnStreamLive;
  liveTurnTarget: typeof import('../utils/conversation-activity').liveTurnTarget;
  applyOrchestrationSnapshot: typeof import('../hooks/orchestration/snapshotHandlers').applyOrchestrationSnapshot;
  handleOrchestrationEvent: typeof import('../hooks/orchestration/eventHandlers').handleOrchestrationEvent;
};

/** A fresh module graph is a fresh client: its own store, its own handlers. */
async function loadClient(): Promise<Client> {
  vi.resetModules();
  const [store, state, execution, activity, snapshot, events] =
    await Promise.all([
      import('../contexts/active-chats-store'),
      import('../contexts/active-chats-state'),
      import('../utils/execution'),
      import('../utils/conversation-activity'),
      import('../hooks/orchestration/snapshotHandlers'),
      import('../hooks/orchestration/eventHandlers'),
    ]);
  const client: Client = {
    store: store.activeChatsStore,
    isTurnInFlight: state.isTurnInFlight,
    isTurnStreamLive: execution.isTurnStreamLive,
    liveTurnTarget: activity.liveTurnTarget,
    applyOrchestrationSnapshot: snapshot.applyOrchestrationSnapshot,
    handleOrchestrationEvent: events.handleOrchestrationEvent,
  };
  // The tab a reload restores: keyed by its conversation, still pointing at
  // the root as its current session (it has not yet learned of the child).
  client.store.initChat(CONVERSATION, {
    agentSlug: 'dev-agent',
    agentName: 'Dev Agent',
    title: 'Lineage',
    conversationId: CONVERSATION,
  });
  client.store.updateChat(CONVERSATION, {
    currentSessionId: CONVERSATION,
    orchestrationSessionStarted: true,
  });
  return client;
}

function binding(
  activity: ConversationTurnActivity,
): OrchestrationConversationStreamBinding {
  return { conversationId: CONVERSATION, currentSessionId: CHILD, activity };
}

function chatOf(client: Client) {
  const chat = client.store.getSnapshot()[CONVERSATION];
  if (!chat) throw new Error('chat missing');
  return chat;
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('#2309 reload mid-turn with the turn in a lineage child', () => {
  test('the snapshot alone makes the turn live and names the child as the Stop target', async () => {
    const client = await loadClient();
    // Premise: before any activity the chat reads idle.
    expect(client.isTurnInFlight(chatOf(client))).toBe(false);

    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(120)));

    const chat = chatOf(client);
    expect(client.isTurnInFlight(chat)).toBe(true);
    expect(client.isTurnStreamLive(chat)).toBe(true);
    expect(client.liveTurnTarget(chat, CONVERSATION)).toEqual({
      threadId: CHILD,
      turnId: TURN,
    });
  });

  test('a client that watched the turn live and one that reloaded agree', async () => {
    // Client A was connected throughout: it saw the binding on turn.started
    // and on tool.started for the child.
    const clientA = await loadClient();
    clientA.handleOrchestrationEvent(
      API,
      {
        eventId: 'evt-turn-started',
        provider: 'claude',
        threadId: CHILD,
        createdAt: STARTED_AT,
        method: 'turn.started',
        turnId: TURN,
      },
      undefined,
      binding(openActivity(118)),
    );
    const withTool = openActivity(119, {
      runningTools: [
        {
          name: 'bash',
          callId: 'call-1',
          startedAt: '2026-09-22T18:56:00.000Z',
        },
      ],
    });
    clientA.handleOrchestrationEvent(
      API,
      {
        eventId: 'evt-tool-started',
        provider: 'claude',
        threadId: CHILD,
        createdAt: '2026-09-22T18:56:00.000Z',
        method: 'tool.started',
        turnId: TURN,
        itemId: 'item-1',
        toolCallId: 'call-1',
        toolName: 'bash',
      },
      undefined,
      binding(withTool),
    );

    // Client B reloads after both: it has only the snapshot.
    const clientB = await loadClient();
    clientB.applyOrchestrationSnapshot(reloadSnapshot(withTool));

    const chatA = chatOf(clientA);
    const chatB = chatOf(clientB);
    expect(chatA.conversationActivity).toEqual(chatB.conversationActivity);
    expect(clientA.isTurnInFlight(chatA)).toBe(true);
    expect(clientB.isTurnInFlight(chatB)).toBe(true);
    expect(clientA.liveTurnTarget(chatA, CONVERSATION)).toEqual(
      clientB.liveTurnTarget(chatB, CONVERSATION),
    );
    expect(chatB.conversationActivity?.runningTools?.[0]?.name).toBe('bash');
  });
});

describe('#2309 keep the newest record', () => {
  test('an older binding frame after a newer snapshot does not regress state', async () => {
    const client = await loadClient();
    // The snapshot says the turn has ENDED (sequence 140)...
    client.applyOrchestrationSnapshot(reloadSnapshot(closedActivity(140)));
    expect(client.isTurnInFlight(chatOf(client))).toBe(false);

    // ...then a buffered frame from before that arrives, carrying the turn
    // open at sequence 120. It must not bring the finished turn back.
    client.handleOrchestrationEvent(
      API,
      {
        eventId: 'evt-late',
        provider: 'claude',
        threadId: CHILD,
        createdAt: '2026-09-22T18:56:00.000Z',
        method: 'tool.progress',
        turnId: TURN,
        itemId: 'item-1',
        toolCallId: 'call-1',
        message: 'still going',
      },
      undefined,
      binding(openActivity(120)),
    );

    const chat = chatOf(client);
    expect(chat.conversationActivity?.asOfSequence).toBe(140);
    expect(chat.conversationActivity?.openTurn).toBeUndefined();
    expect(client.isTurnInFlight(chat)).toBe(false);
    expect(client.isTurnStreamLive(chat)).toBe(false);
  });
});

describe('#2309 deltas never mint liveness', () => {
  test('a turn-less delta with no open turn never makes the turn in flight or the stream live', async () => {
    vi.useFakeTimers();
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(closedActivity(200)));
    const revisionBefore = chatOf(client).orchestrationHistoryRevision ?? 0;

    // The evidence shape (claude:1790098279239): provider output after the
    // turn closed, no turn id, no binding activity on a coalesced delta.
    for (const [index, delta] of [
      'Background ',
      'work ',
      'finished.',
    ].entries()) {
      client.handleOrchestrationEvent(API, {
        eventId: `evt-no-turn-${index}`,
        provider: 'claude',
        threadId: CONVERSATION,
        createdAt: '2026-09-22T19:12:41.000Z',
        method: 'content.text-delta',
        itemId: `${CONVERSATION}:no-turn:msg_1`,
        delta,
      });
    }

    const chat = chatOf(client);
    expect(client.isTurnInFlight(chat)).toBe(false);
    expect(client.isTurnStreamLive(chat)).toBe(false);
    expect(chat.status).not.toBe('sending');
    expect(chat.streamingMessage).toBeUndefined();

    // The output is durable: the bounded window is asked to re-read it.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chatOf(client).orchestrationHistoryRevision).toBe(
      revisionBefore + 1,
    );
  });

  test('a turn-less REASONING delta is refused the shell and re-read, like a text delta', async () => {
    vi.useFakeTimers();
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(closedActivity(210)));
    const revisionBefore = chatOf(client).orchestrationHistoryRevision ?? 0;

    client.handleOrchestrationEvent(API, {
      eventId: 'evt-no-turn-reasoning',
      provider: 'claude',
      threadId: CONVERSATION,
      createdAt: '2026-09-22T19:12:41.000Z',
      method: 'content.reasoning-delta',
      itemId: `${CONVERSATION}:no-turn:thinking_1`,
      delta: 'considering the background result',
    });

    const chat = chatOf(client);
    expect(chat.streamingMessage).toBeUndefined();
    expect(client.isTurnStreamLive(chat)).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chatOf(client).orchestrationHistoryRevision).toBe(
      revisionBefore + 1,
    );
  });

  test('an in-turn delta builds the shell without setting status: sending', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(300)));
    client.store.updateChat(CONVERSATION, { status: 'idle' });

    client.handleOrchestrationEvent(API, {
      eventId: 'evt-delta',
      provider: 'claude',
      threadId: CONVERSATION,
      createdAt: '2026-09-22T18:56:10.000Z',
      method: 'content.text-delta',
      turnId: TURN,
      itemId: 'item-text',
      delta: 'hello',
    });

    const chat = chatOf(client);
    expect(chat.streamingMessage?.content).toBe('hello');
    expect(chat.status).toBe('idle');
  });

  test('#6860 text the engine took back leaves the live reply; its replacement follows what stands', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(300)));
    let id = 0;
    const base = () => ({
      eventId: `evt-retry-${id++}`,
      provider: 'codex' as const,
      threadId: CONVERSATION,
      createdAt: '2026-09-22T18:56:10.000Z',
      turnId: TURN,
    });
    const write = (itemId: string, delta: string) =>
      client.handleOrchestrationEvent(API, {
        ...base(),
        method: 'content.text-delta',
        itemId,
        delta,
      });
    write('note', 'Looking.');
    write('msg_1', '\n\nHALF ');
    write('msg_1', 'WRITTEN');
    client.handleOrchestrationEvent(API, {
      ...base(),
      method: 'content.text-discarded',
      itemId: 'msg_1',
    });
    expect(chatOf(client).streamingMessage?.content).toBe('Looking.');
    write('msg_2', '\n\nDone.');
    const { streamingMessage } = chatOf(client);
    expect(streamingMessage?.content).toBe('Looking.\n\nDone.');
    expect(
      streamingMessage?.contentParts?.map((part) => part.content).join(''),
    ).toBe('Looking.\n\nDone.');

    // Text this client does not hold, or another turn's under the same id:
    // the reply keeps everything, and the history is read again.
    vi.useFakeTimers();
    const revision = chatOf(client).orchestrationHistoryRevision ?? 0;
    for (const discarded of [
      { itemId: 'received-before-this-client-attached' },
      { itemId: 'msg_2', turnId: 'an-earlier-turn' },
    ])
      client.handleOrchestrationEvent(API, {
        ...base(),
        method: 'content.text-discarded',
        ...discarded,
      });
    expect(chatOf(client).streamingMessage).toEqual(streamingMessage);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(chatOf(client).orchestrationHistoryRevision).toBe(revision + 1);
  });

  test('#6860 a plan whose last line never ended goes with its text', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(300)));
    const base = {
      provider: 'codex' as const,
      threadId: CONVERSATION,
      createdAt: '2026-09-22T18:56:10.000Z',
      turnId: TURN,
      itemId: 'msg_1',
    };
    client.handleOrchestrationEvent(API, {
      ...base,
      eventId: 'evt-open-plan',
      method: 'content.text-delta',
      delta: '1. Plan to remove the database',
    });
    client.handleOrchestrationEvent(API, {
      ...base,
      eventId: 'evt-open-plan-discarded',
      method: 'content.text-discarded',
    });
    expect(chatOf(client).planArtifact ?? null).toBeNull();
    expect(chatOf(client).streamingMessage?.content).toBe('');
  });

  test('#6860 text left after a removal belongs to its own message', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(300)));
    let id = 0;
    const send = (event: Record<string, unknown>) =>
      client.handleOrchestrationEvent(API, {
        eventId: `evt-owner-${id++}`,
        provider: 'codex',
        threadId: CONVERSATION,
        createdAt: '2026-09-22T18:56:10.000Z',
        turnId: TURN,
        ...event,
      } as never);
    const write = (itemId: string, delta: string) =>
      send({ method: 'content.text-delta', itemId, delta });
    write('msg_1', 'First');
    write('msg_2', 'Second');
    send({ method: 'content.text-discarded', itemId: 'msg_1' });
    send({
      method: 'content.reasoning-delta',
      itemId: 'thinking',
      delta: 'Think',
    });
    write('msg_1', 'Again');
    expect(
      chatOf(client).streamingMessage?.contentParts?.map((part) => [
        part.type,
        part.content,
      ]),
    ).toEqual([
      ['text', 'Second'],
      ['reasoning', 'Think'],
      ['text', 'Again'],
    ]);
  });

  test('#6860 many other chats streaming in between do not lose track of the text', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(300)));
    let id = 0;
    const send = (event: Record<string, unknown>) =>
      client.handleOrchestrationEvent(API, {
        eventId: `evt-many-${id++}`,
        provider: 'codex',
        threadId: CONVERSATION,
        createdAt: '2026-09-22T18:56:10.000Z',
        turnId: TURN,
        ...event,
      } as never);
    send({ method: 'content.text-delta', itemId: 'note', delta: 'Kept.' });
    send({
      method: 'tool.started',
      toolCallId: 'tool',
      itemId: 'tool',
      toolName: 'Bash',
      arguments: {},
    });
    send({ method: 'content.text-delta', itemId: 'msg_1', delta: 'HALF' });
    for (let other = 0; other < 100; other += 1) {
      client.store.initChat(`codex:other-${other}`, {
        agentSlug: 'other',
        agentName: 'Other',
        title: 'Other',
      });
      send({
        threadId: `codex:other-${other}`,
        turnId: 'other',
        method: 'content.text-delta',
        itemId: 'other',
        delta: 'other',
      });
    }
    send({ method: 'content.text-discarded', itemId: 'msg_1' });
    send({ method: 'content.text-delta', itemId: 'msg_2', delta: 'Done.' });
    send({
      method: 'turn.completed',
      finishReason: 'stop',
      outputText: 'Kept.Done.',
    });
    const answer = chatOf(client).messages?.at(-1);
    expect(answer?.content).toContain('Kept.');
    expect(answer?.content).toContain('Done.');
    expect(answer?.content).not.toContain('HALF');
    expect(answer?.contentParts?.map((part) => part.type)).toEqual([
      'text',
      'tool-invocation',
      'text',
    ]);
  });

  test('#6860 tool updates inside the abandoned text do not leave part of it behind', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(300)));
    let id = 0;
    const send = (event: Record<string, unknown>) =>
      client.handleOrchestrationEvent(API, {
        eventId: `evt-tool-retry-${id++}`,
        provider: 'codex',
        threadId: CONVERSATION,
        createdAt: '2026-09-22T18:56:10.000Z',
        turnId: TURN,
        ...event,
      } as never);
    const write = (itemId: string, delta: string) =>
      send({ method: 'content.text-delta', itemId, delta });
    write('note', 'Kept.');
    send({
      method: 'tool.started',
      toolCallId: 'tool',
      itemId: 'tool',
      toolName: 'Bash',
      arguments: {},
    });
    write('msg_1', '1. Old step\n');
    send({
      method: 'tool.progress',
      toolCallId: 'tool',
      itemId: 'tool',
      message: 'running',
    });
    write('msg_1', '2. Other old step\n');
    expect(chatOf(client).planArtifact?.steps).toHaveLength(2);
    send({ method: 'content.text-discarded', itemId: 'msg_1' });
    expect(chatOf(client).planArtifact ?? null).toBeNull();
    // Lost a second time, after text that stays.
    write('again', '1. Second try\n2. Also gone\n');
    send({ method: 'content.text-discarded', itemId: 'again' });
    expect(chatOf(client).streamingMessage?.content).toBe('Kept.');
    expect(chatOf(client).planArtifact ?? null).toBeNull();
    write('msg_2', 'New.');
    const { streamingMessage } = chatOf(client);
    expect(streamingMessage?.content).toBe('Kept.New.');
    expect(streamingMessage?.contentParts?.map((part) => part.type)).toEqual([
      'text',
      'tool-invocation',
      'text',
    ]);
  });

  test('old server: a delta does not set status: sending, and an explicitly closed fold refuses the shell', async () => {
    const client = await loadClient();
    client.store.updateChat(CONVERSATION, {
      orchestrationTurnOpen: false,
      status: 'idle',
    });
    client.handleOrchestrationEvent(API, {
      eventId: 'evt-legacy-delta',
      provider: 'claude',
      threadId: CONVERSATION,
      createdAt: '2026-09-22T19:12:41.000Z',
      method: 'content.text-delta',
      itemId: 'item-legacy',
      delta: 'late',
    });
    const chat = chatOf(client);
    expect(chat.conversationActivity).toBeUndefined();
    expect(chat.status).toBe('idle');
    expect(chat.streamingMessage).toBeUndefined();
    expect(client.isTurnStreamLive(chat)).toBe(false);
  });
});

describe('#2309 fallback when the server sends no activity (older server)', () => {
  test('the legacy fold and the local send still decide, exactly as before', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(undefined));
    // The row for the chat's own key says idle; with no record there is
    // nothing better to read.
    expect(chatOf(client).conversationActivity).toBeUndefined();
    expect(client.isTurnInFlight(chatOf(client))).toBe(false);

    client.store.updateChat(CONVERSATION, { orchestrationTurnOpen: true });
    expect(client.isTurnInFlight(chatOf(client))).toBe(true);
    expect(client.isTurnStreamLive(chatOf(client))).toBe(true);

    client.store.updateChat(CONVERSATION, {
      orchestrationTurnOpen: false,
      status: 'sending',
    });
    expect(client.isTurnInFlight(chatOf(client))).toBe(true);
    expect(client.liveTurnTarget(chatOf(client), CONVERSATION)).toEqual({
      threadId: CONVERSATION,
    });
  });
});

describe('#2309 the optimistic send window', () => {
  test('is live until the server opens the turn, and a stale sending does not outlive it', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(closedActivity(400)));
    client.store.updateChat(CONVERSATION, {
      status: 'sending',
      sendAwaitingTurnStart: true,
    });
    expect(client.isTurnInFlight(chatOf(client))).toBe(true);

    // The server opens it: the window closes, liveness is the open turn.
    client.store.applyConversationActivity(openActivity(401));
    expect(chatOf(client).sendAwaitingTurnStart).toBeUndefined();
    expect(client.isTurnInFlight(chatOf(client))).toBe(true);

    // The turn ends. `status` still reads 'sending' (the terminal frame was
    // missed), and that must not keep the thread looking active.
    client.store.applyConversationActivity(closedActivity(460));
    expect(chatOf(client).status).toBe('sending');
    expect(client.isTurnInFlight(chatOf(client))).toBe(false);
    expect(client.isTurnStreamLive(chatOf(client))).toBe(false);
  });
});

describe('#2324 a turn the engine opened on its own', () => {
  test('never closes a pending send window, and its start keeps the send’s pre-start window; the send’s own turn does', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(closedActivity(600)));
    client.store.updateChat(CONVERSATION, {
      status: 'sending',
      sendAwaitingTurnStart: true,
      pendingClientTurnId: 'client-turn-1',
    });
    // The engine's own reply opens first, as the record and as the event.
    client.store.applyConversationActivity(
      openActivity(601, {
        openTurn: {
          turnId: 'provider:p',
          threadId: CHILD,
          startedAt: STARTED_AT,
          trigger: 'provider',
        },
      }),
    );
    client.handleOrchestrationEvent(
      API,
      {
        eventId: 'provider-start',
        provider: 'claude',
        threadId: CONVERSATION,
        createdAt: STARTED_AT,
        method: 'turn.started',
        turnId: 'provider:p',
        metadata: { trigger: 'provider' },
      },
      undefined,
    );
    expect(chatOf(client).sendAwaitingTurnStart).toBe(true);
    expect(chatOf(client).pendingClientTurnId).toBe('client-turn-1');
    // The send's own turn opens: both windows close.
    client.store.applyConversationActivity(openActivity(640));
    client.handleOrchestrationEvent(
      API,
      {
        eventId: 'send-start',
        provider: 'claude',
        threadId: CONVERSATION,
        createdAt: STARTED_AT,
        method: 'turn.started',
        turnId: TURN,
        prompt: 'hi',
      },
      undefined,
    );
    expect(chatOf(client).sendAwaitingTurnStart).toBeUndefined();
    expect(chatOf(client).pendingClientTurnId).toBeUndefined();
  });
});

describe('#2324 delta review M-2: a bare abort for a queued send', () => {
  test('leaves the open provider turn streaming, and only ends the waiting send', async () => {
    const client = await loadClient();
    client.applyOrchestrationSnapshot(reloadSnapshot(closedActivity(700)));
    const at = STARTED_AT;
    client.handleOrchestrationEvent(
      API,
      {
        eventId: 'p-start',
        provider: 'claude',
        threadId: CONVERSATION,
        createdAt: at,
        method: 'turn.started',
        turnId: 'provider:p',
        metadata: { trigger: 'provider' },
      },
      undefined,
    );
    client.handleOrchestrationEvent(
      API,
      {
        eventId: 'p-text',
        provider: 'claude',
        threadId: CONVERSATION,
        createdAt: at,
        method: 'content.text-delta',
        turnId: 'provider:p',
        itemId: 'p-item',
        delta: 'finished the job',
      },
      undefined,
    );
    client.store.updateChat(CONVERSATION, {
      sendAwaitingTurnStart: true,
      pendingClientTurnId: 'client-turn-u',
    });
    const before = chatOf(client);
    expect(before.streamingMessage?.content).toContain('finished the job');
    // The queued send is withdrawn: its abort names only it.
    client.handleOrchestrationEvent(
      API,
      {
        eventId: 'u-abort',
        provider: 'claude',
        threadId: CONVERSATION,
        createdAt: at,
        method: 'turn.aborted',
        turnId: 'queued-u',
        reason: 'interrupted',
      },
      undefined,
    );
    const after = chatOf(client);
    expect(after.streamingMessage?.content).toContain('finished the job');
    expect(after.openTurnId).toBe('provider:p');
    expect(after.orchestrationTurnOpen).toBe(true);
    expect(after.status).toBe('sending');
    expect(after.error).toBeUndefined();
    expect(after.sendAwaitingTurnStart).toBeUndefined();
    expect(after.pendingClientTurnId).toBeUndefined();
  });
});

test('the settled Stop clears the active projection for the exact open turn', async () => {
  const client = await loadClient();
  const { isSessionExecutionActive } = await import('../utils/execution');
  client.applyOrchestrationSnapshot(reloadSnapshot(openActivity(500)));
  expect(isSessionExecutionActive(chatOf(client))).toBe(true);
  client.store.updateChat(CONVERSATION, {
    stopSettledTurnId: TURN,
    orchestrationStatus: 'exited',
  });
  expect(isSessionExecutionActive(chatOf(client))).toBe(false);
});
