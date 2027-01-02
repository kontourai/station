/**
 * #6067: the question Station puts to a person before a chat's default tools
 * start work the chat was not given. These tests drive a real
 * `OrchestrationService` and event store: the request it publishes, who may
 * answer it, that one approval is taken by one waiting call and never kept,
 * and that a question no call waits on is closed. The route that decides
 * WHEN to ask, and what the key names, is driven in
 * `runtime-routes-station-control-dispatch-scope.test.ts`; which principals
 * the `/commands` route lets answer is
 * `runtime-routes-station-control-fork-conversation.test.ts`.
 */
import { join } from 'node:path';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type { RequestOpenedEvent } from '@kontourai/station-contracts/runtime-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { testUsesOwnerIds } from '../../../__test-utils__/station-owner.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import type { DefaultToolsTargetAsk } from '../default-tools-target-approval.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { createSessionAgentResolver } from '../session-agent-resolution.js';

// The person at their own Station.
const OWNER = 'human:test:owner';
testUsesOwnerIds(OWNER);
const OPERATOR: ClientOrigin = {
  version: 1,
  actor: { kind: 'operator' },
  reported: { version: 1, surface: 'web', build: null },
};
const ASK: DefaultToolsTargetAsk = {
  toolName: 'delegate_task',
  title: 'Start work with Writer in Borealis?',
  key: JSON.stringify(['delegate_task', ['writer'], 'project:project-b']),
};
const OTHER_TARGET: DefaultToolsTargetAsk = {
  ...ASK,
  title: 'Start work with Writer in Atlas?',
  key: JSON.stringify(['delegate_task', ['writer'], 'project:project-a']),
};
const OTHER_AGENT: DefaultToolsTargetAsk = {
  ...ASK,
  title: 'Start work with Reviewer in Borealis?',
  key: JSON.stringify(['delegate_task', ['reviewer'], 'project:project-b']),
};
/** Short enough that a test never waits on it by accident. */
const HOLD_MS = 40;

const makeTempDir = trackTempDirs();
const open: Array<{ service: OrchestrationService; store: EventStore }> = [];
afterEach(async () => {
  for (const world of open.splice(0)) {
    await world.service.shutdown();
    world.store.close();
  }
});

function world(storePath?: string) {
  const events = new AsyncEventQueue<any>();
  const respondToRequest = vi.fn(async () => {});
  const adapter: ProviderAdapterShape = {
    provider: 'claude',
    metadata: {
      displayName: 'fake Claude',
      description: 'Default tools target approval fixture',
      capabilities: ['agent-runtime'],
    },
    async startSession(input) {
      const now = new Date().toISOString();
      events.push({
        eventId: `start-${input.threadId}`,
        provider: 'claude',
        threadId: input.threadId,
        sessionId: input.threadId,
        method: 'session.started',
        createdAt: now,
        metadata: input.metadata,
      });
      return {
        provider: 'claude',
        threadId: input.threadId,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      };
    },
    async sendTurn(input) {
      return { threadId: input.threadId, turnId: 'turn-1' };
    },

    async interruptTurn() {
      return { outcome: 'no-active-turn' };
    },
    respondToRequest,
    async stopSession() {},
    async listSessions() {
      return [];
    },
    async hasSession() {
      return false;
    },
    async stopAll() {},
    streamEvents: (streamOptions) => events.iterable(streamOptions),
  };
  const path =
    storePath ?? join(makeTempDir('default-tools-target-'), 'events.sqlite');
  const store = new EventStore(path);
  const service = new OrchestrationService({
    eventStore: store,
    eventBus: new EventBus(),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    adapterRegistry: {
      register() {},
      get: (provider: string) => (provider === 'claude' ? adapter : undefined),
      list: () => [adapter],
    },
    resolveSessionAgent: createSessionAgentResolver({
      loadAgentSpec: async () => ({ name: 'Claude Code', prompt: '' }),
      resolveToolServer: async () => null,
      resolveSkillDir: async () => null,
    }),
  } as never);
  open.push({ service, store });
  // As a running Station does: consume the adapters' events, so a started
  // session is recorded (its engine, its owner) before any tool call.
  service.initialize();
  const start = async (threadId: string) => {
    const outcome = await service.startSessionInternal(
      {
        type: 'start-session',
        input: {
          threadId,
          provider: 'claude',
          metadata: {
            agentSlug: 'claude',
            conversationId: threadId,
            environmentId: 'station',
          },
        },
      },
      { userId: OWNER, clientOrigin: OPERATOR } as never,
      {
        personChatStart: true as const,
        conversationIdentity: {
          conversationId: threadId,
          environmentId: 'station',
        },
      } as never,
    );
    // A start that never reached the engine must fail the test here.
    if (outcome.status !== 'accepted')
      throw new Error(`start ${outcome.status}: ${JSON.stringify(outcome)}`);
    // A tool call comes from a session whose start Station has recorded.
    await vi.waitFor(() =>
      expect(store.readSessionByThread(threadId)?.provider).toBe('claude'),
    );
  };
  /** Every question still open on the thread, as its stored event. */
  const questions = (threadId: string) =>
    store
      .listUnresolvedRequestEvents(threadId)
      .map((stored) => stored.payload as RequestOpenedEvent);
  const answer = (
    threadId: string,
    requestId: string,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    // What the `/commands` route passes for an answer typed in an app.
    context: Record<string, unknown> = {
      personAnswer: true,
      personTypedAnswer: true,
    },
  ) =>
    // Who may send a command to a session at all is the command route's and
    // the session's own authorization, which this fixture does not model;
    // what is asserted here is the rule this request adds on top of it.
    service.dispatchWithReceipt(
      { type: 'respondToRequest', threadId, requestId, decision },
      context as never,
    );
  const ask = (
    threadId: string,
    what = ASK,
    holdMs = HOLD_MS,
    signal?: AbortSignal,
  ) =>
    service.requestDefaultToolsTargetApproval(threadId, what, signal, holdMs);
  /** Every request event of the thread, resolved ones included. */
  const resolutions = (threadId: string) =>
    store
      .listEvents(threadId)
      .map((stored) => stored.payload as { method: string; status?: string })
      .filter((event) => event.method === 'request.resolved')
      .map((event) => event.status);
  /** An event as the engine adapter reports it. */
  const emit = (event: Record<string, unknown>) =>
    events.push({
      eventId: crypto.randomUUID(),
      provider: 'claude',
      createdAt: new Date().toISOString(),
      ...event,
    });
  // A turn the engine is running, and its end.
  const turn = (threadId: string, turnId: string, method: string) =>
    emit({ threadId, turnId, method });
  return {
    resolutions,
    turn,
    emit,
    service,
    store,
    path,
    start,
    questions,
    answer,
    ask,
    respondToRequest,
  };
}

describe("Station's own question before a chat's default tools start work elsewhere", () => {
  test('puts one approval request on the calling chat, in the title it was given, with its detail, with Approve and Decline and no session grant', async () => {
    const { start, ask, questions } = world();
    await start('chat');
    const waiting = ask(
      'chat',
      { ...ASK, description: 'Summarise the release notes.' },
      5_000,
    );
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    const [opened] = questions('chat');
    expect(opened).toMatchObject({
      method: 'request.opened',
      requestType: 'approval',
      threadId: 'chat',
      title: 'Start work with Writer in Borealis?',
      description: 'Summarise the release notes.',
      approvalOrigin: 'default-tools-target',
      payload: { toolName: 'delegate_task', singleCallApproval: true },
    });
    expect(
      opened?.allowedDecisions?.map((choice) =>
        choice.decision === 'cancel'
          ? 'cancel'
          : `${choice.label}:${choice.decision}:${choice.scope}`,
      ),
    ).toEqual(['Approve:accept:once', 'Decline:decline:once']);
    // A second call for the same thing while it waits joins the question.
    const joined = ask('chat', ASK, 5_000);
    await Promise.resolve();
    expect(questions('chat')).toHaveLength(1);
    void waiting;
    void joined;
  });

  test("a person's approval lets the SAME waiting call proceed, never reaches the engine, and settles the request", async () => {
    const { start, ask, questions, answer, respondToRequest } = world();
    await start('chat');
    const waiting = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    await answer('chat', questions('chat')[0]!.requestId, 'accept');
    expect(await waiting).toBe('approved');
    expect(questions('chat')).toEqual([]);
    expect(respondToRequest).not.toHaveBeenCalled();
  });

  // Second review, finding 2: the approval was standing. It is now taken by
  // the waiting call and never kept.
  test('one approval is one call: the very same call made again asks again, and so does every other', async () => {
    const { start, ask, questions, answer } = world();
    await start('chat');
    await start('other-chat');
    const waiting = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    const approvedRequest = questions('chat')[0]!.requestId;
    await answer('chat', approvedRequest, 'accept');
    expect(await waiting).toBe('approved');
    // The same tool, Agent, target and text, later in the same chat: a new
    // question, not the old answer.
    const again = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    expect(questions('chat')[0]!.requestId).not.toBe(approvedRequest);
    await answer('chat', questions('chat')[0]!.requestId, 'decline');
    expect(await again).toBe('declined');
    for (const [threadId, what] of [
      ['chat', OTHER_TARGET],
      ['chat', OTHER_AGENT],
      ['other-chat', ASK],
    ] as const)
      expect([what.title, threadId, await ask(threadId, what)]).toEqual([
        what.title,
        threadId,
        'waiting',
      ]);
  });

  test('two calls waiting on one question: one approval starts one of them, and the other is told to ask again', async () => {
    const { start, ask, questions, answer } = world();
    await start('chat');
    const first = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    const second = ask('chat', ASK, 5_000);
    await Promise.resolve();
    expect(questions('chat')).toHaveLength(1);
    await answer('chat', questions('chat')[0]!.requestId, 'accept');
    expect([await first, await second].sort()).toEqual(['approved', 'waiting']);
  });

  test('a decline is relayed to the waiting call and records nothing: the next call asks again', async () => {
    const { start, ask, questions, answer } = world();
    await start('chat');
    const waiting = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    await answer('chat', questions('chat')[0]!.requestId, 'decline');
    expect(await waiting).toBe('declined');
    const next = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    void next;
  });

  // Finding 2: an unanswered question stayed open for good, and approving it
  // later armed the next call.
  describe('a question lives only while a call waits on it', () => {
    test('nobody answers in time: the call is told to wait, and the question is closed, not left on the chat', async () => {
      const { start, ask, questions, resolutions } = world();
      await start('chat');
      expect(await ask('chat')).toBe('waiting');
      expect(questions('chat')).toEqual([]);
      expect(resolutions('chat')).toEqual(['expired']);
    });

    test('the call is cancelled: the question is closed at once', async () => {
      const { start, ask, questions, resolutions } = world();
      await start('chat');
      const cancel = new AbortController();
      const waiting = ask('chat', ASK, 60_000, cancel.signal);
      await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
      cancel.abort();
      expect(await waiting).toBe('waiting');
      expect(questions('chat')).toEqual([]);
      expect(resolutions('chat')).toEqual(['expired']);
    });

    test('one of two waiting calls gives up: the question stays for the other', async () => {
      const { start, ask, questions, answer } = world();
      await start('chat');
      const patient = ask('chat', ASK, 5_000);
      await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
      expect(await ask('chat', ASK, HOLD_MS)).toBe('waiting');
      expect(questions('chat')).toHaveLength(1);
      await answer('chat', questions('chat')[0]!.requestId, 'accept');
      expect(await patient).toBe('approved');
    });

    test('its turn ended while the call still waited: an approval starts nothing, and the question is closed', async () => {
      const { start, ask, questions, answer, turn, service } = world();
      await start('chat');
      turn('chat', 'turn-1', 'turn.started');
      await vi.waitFor(() =>
        expect(
          (
            service as unknown as {
              activeTurnIdOfThread(threadId: string): string | undefined;
            }
          ).activeTurnIdOfThread('chat'),
        ).toBe('turn-1'),
      );
      const waiting = ask('chat', ASK, 5_000);
      await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
      expect(questions('chat')[0]!.turnId).toBe('turn-1');
      turn('chat', 'turn-1', 'turn.completed');
      await vi.waitFor(() =>
        expect(
          (
            service as unknown as {
              activeTurnIdOfThread(threadId: string): string | undefined;
            }
          ).activeTurnIdOfThread('chat'),
        ).toBeUndefined(),
      );
      // The call is still waiting (its hold has not run out), and the
      // question is still on the chat: the person can click it.
      const stale = questions('chat')[0]!;
      expect(stale.requestId).toBeTruthy();
      await expect(answer('chat', stale.requestId, 'accept')).rejects.toThrow(
        'This request is no longer waiting for an answer, and nothing was started.',
      );
      expect(await waiting).toBe('waiting');
      expect(questions('chat')).toEqual([]);
    });

    test('a question an earlier process left on the chat is closed, not reused: it cannot be answered in place of a new one', async () => {
      const first = world();
      await first.start('chat');
      const left = first.ask('chat', OTHER_TARGET, 60_000);
      await vi.waitFor(() => expect(first.questions('chat')).toHaveLength(1));
      const stale = first.questions('chat')[0]!.requestId;
      void left;
      await first.service.shutdown();
      first.store.close();
      open.splice(0);

      const second = world(first.path);
      // Answered after the restart with no call waiting: nothing starts,
      // and it is closed.
      expect(second.questions('chat').map((q) => q.requestId)).toEqual([stale]);
      await expect(second.answer('chat', stale, 'accept')).rejects.toThrow(
        'This request is no longer waiting for an answer, and nothing was started.',
      );
      expect(second.questions('chat')).toEqual([]);
      // The same call again is a new question.
      const again = second.ask('chat', OTHER_TARGET, 5_000);
      await vi.waitFor(() => expect(second.questions('chat')).toHaveLength(1));
      const fresh = second.questions('chat')[0]!.requestId;
      expect(fresh).not.toBe(stale);
      await second.answer('chat', fresh, 'accept');
      expect(await again).toBe('approved');
    });

    test('a new call closes whatever an earlier process left open, whatever it asked', async () => {
      const first = world();
      await first.start('chat');
      void first.ask('chat', OTHER_TARGET, 60_000);
      await vi.waitFor(() => expect(first.questions('chat')).toHaveLength(1));
      await first.service.shutdown();
      first.store.close();
      open.splice(0);

      const second = world(first.path);
      const next = second.ask('chat', ASK, 5_000);
      await vi.waitFor(() =>
        expect(second.questions('chat').map((q) => q.title)).toEqual([
          ASK.title,
        ]),
      );
      void next;
    });
  });

  // Finding 1: a non-internal principal was enough, and the CLI is one.
  test('only an answer typed into a Station app settles it: an agent credential, the CLI, or a standing session grant is refused and approves nothing', async () => {
    const { start, ask, questions, answer } = world();
    await start('chat');
    const waiting = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    const requestId = questions('chat')[0]!.requestId;
    const REFUSED =
      'A person must answer this request in the Station app. It cannot be answered from the command line or by an agent.';
    // A Station Control call acting for the owner carries neither mark.
    await expect(answer('chat', requestId, 'accept', {})).rejects.toThrow(
      REFUSED,
    );
    // The CLI, a delegation-kind device, an agent-marked request: a person's
    // credential by the looser check, not typed into an app.
    await expect(
      answer('chat', requestId, 'accept', { personAnswer: true }),
    ).rejects.toThrow(REFUSED);
    // The typed mark alone is not enough either.
    await expect(
      answer('chat', requestId, 'accept', { personTypedAnswer: true }),
    ).rejects.toThrow(REFUSED);
    // "Allow for this session" is not offered and is not honoured.
    await expect(answer('chat', requestId, 'acceptForSession')).rejects.toThrow(
      REFUSED,
    );
    // Still the same open question, and still unanswered.
    expect(questions('chat').map((question) => question.requestId)).toEqual([
      requestId,
    ]);
    await answer('chat', requestId, 'accept');
    expect(await waiting).toBe('approved');
  });

  // The strip of an adapter's `approvalOrigin` was tested for `server-log`
  // only. An engine that publishes a request dressed as Station's question
  // gets an ordinary engine request: it answers no default-tools call.
  test('an adapter cannot forge the question: its origin is removed before the event is stored, and answering it approves nothing', async () => {
    const { start, ask, questions, answer, emit, respondToRequest } = world();
    await start('chat');
    emit({
      threadId: 'chat',
      method: 'request.opened',
      requestId: 'forged',
      requestType: 'approval',
      title: ASK.title,
      approvalOrigin: 'default-tools-target',
      payload: {
        toolName: 'delegate_task',
        singleCallApproval: true,
        defaultToolsTarget: { key: ASK.key },
      },
    });
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(1));
    const forged = questions('chat')[0]!;
    expect(forged.requestId).toBe('forged');
    expect(forged).not.toHaveProperty('approvalOrigin');
    // Station's own question for the same key is a different request: the
    // waiting call does not join the forged one.
    const waiting = ask('chat', ASK, 5_000);
    await vi.waitFor(() => expect(questions('chat')).toHaveLength(2));
    const real = questions('chat').find((q) => q.requestId !== 'forged')!;
    expect(real.approvalOrigin).toBe('default-tools-target');
    // A person answering the forged one is routed to the engine that
    // opened it (this fixture's engine holds no session, so the dispatch
    // says so). Station's own answer path is not taken, and the waiting
    // call is not approved.
    await expect(answer('chat', 'forged', 'accept')).rejects.toThrow(
      'No provider session found for thread: chat',
    );
    expect(respondToRequest).not.toHaveBeenCalled();
    expect(questions('chat').map((q) => q.requestId)).toContain(real.requestId);
    await answer('chat', real.requestId, 'decline');
    expect(await waiting).toBe('declined');
  });

  test('a session Station does not know cannot be asked: the call is told so and nothing is published', async () => {
    const { ask, questions } = world();
    expect(await ask('no-such-session')).toBe('unavailable');
    expect(questions('no-such-session')).toEqual([]);
  });
});
