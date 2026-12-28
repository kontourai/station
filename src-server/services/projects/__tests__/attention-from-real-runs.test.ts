import { join } from 'node:path';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { isNeedsYouAttentionItem } from '@kontourai/station-contracts/attention';
import { ENGINE_SESSION_BINDING_DEAD_CODE } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { RESTART_INTERRUPTION_SENTENCES } from '@kontourai/station-contracts/session-attention';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  type ClaudeMessageState,
  mapClaudeSdkMessage,
} from '../../../providers/adapters/claude-adapter-events.js';
import { recordClaudeTurnDispatched } from '../../../providers/adapters/claude-sdk-turns.js';
import { NotificationService } from '../../notifications/notification-service.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { EventStore } from '../../orchestration/event-store.js';
import { OrchestrationService } from '../../orchestration/orchestration-service.js';
import { buildOrchestrationSessionSummary } from '../../orchestration/orchestration-session-state.js';
import { orchestrationStreamPresenceSubjectForSession } from '../../orchestration/orchestration-stream-presence.js';
import { wireTurnCompletionNotifications } from '../../orchestration/turn-completion-notifications.js';
import { AttentionProjectionService } from '../attention-projection.js';

/**
 * What the Inbox and the bell are told about a run, from the engine's own
 * messages on: mapped by the engine's adapter, written to the event store and
 * read back, never from a session row written by hand. A run that failed was
 * once on Home and in the chat list, and nowhere here.
 */
const THREAD = 'run-1';
const AT = '2026-12-24T09:00:00.000Z';
const makeTempDir = trackTempDirs();
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const started: CanonicalRuntimeEvent = {
  eventId: 'started',
  provider: 'claude',
  threadId: THREAD,
  turnId: 'turn-1',
  createdAt: AT,
  method: 'turn.started',
  prompt: 'Compare the two price tables',
};

/** The adapter's own events for what Claude Code reports at the end of a turn. */
function runEndedWith(
  result: Record<string, unknown>,
  attemptedResumeCursor?: string,
) {
  const record: ClaudeMessageState = {
    session: {
      provider: 'claude',
      threadId: THREAD,
      status: 'running',
      createdAt: AT,
      updatedAt: AT,
    },
    lastSessionState: 'running',
    ...(attemptedResumeCursor ? { attemptedResumeCursor } : {}),
  };
  recordClaudeTurnDispatched(record, 'turn-1');
  const events: CanonicalRuntimeEvent[] = [started];
  mapClaudeSdkMessage({
    provider: 'claude',
    record,
    message: {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 412,
      duration_api_ms: 380,
      num_turns: 1,
      stop_reason: 'end_turn',
      total_cost_usd: 0,
      usage: { input_tokens: 12, output_tokens: 4 },
      modelUsage: {},
      permission_denials: [],
      uuid: '22222222-2222-4222-8222-000000000103',
      session_id: '11111111-1111-4111-8111-111111111111',
      ...result,
    } as unknown as SDKMessage,
    publish: (event) => events.push(event),
  });
  return { events, status: record.session.status };
}

const openStore = () =>
  new EventStore(join(makeTempDir('real-runs-'), 'orchestration.sqlite'));

/** The attention feed over what the store holds about the run. */
async function feedOf(store: EventStore, status: string) {
  const events = store
    .listSessionProjectionEvents(THREAD)
    .map((row) => row.payload);
  const session = buildOrchestrationSessionSummary({
    persisted: {
      provider: 'claude',
      threadId: THREAD,
      status: status as 'error',
      createdAt: AT,
      updatedAt: AT,
    },
    events,
    answerability: {
      threadAttachment: 'detached',
      providerRegistered: true,
      observedBy: 'serving-process',
      observedAt: AT,
    },
  });
  return new AttentionProjectionService(
    { list: () => [] } as never,
    {
      listSessionReadModel: async () => [
        { ...session, displayTitle: 'Compare the price tables' },
      ],
      readSessionFlowRun: async () => null,
      readSession: async () => ({ session, events }),
    } as never,
    { getRunConsole: async () => ({ gates: [] }) } as never,
  ).list();
}

describe('the Inbox hears of a run that needs the person', () => {
  test.each([
    [
      'failed',
      { api_error_status: 500, result: 'API Error: 500 Internal error' },
      'API Error: 500 Internal error',
    ],
    [
      'found its login expired',
      {
        api_error_status: 401,
        result: 'OAuth token has expired · Please run /login',
      },
      'OAuth token has expired · Please run /login',
    ],
  ])('one that %s is one entry with its reason', async (_, end, reason) => {
    const { events, status } = runEndedWith({
      is_error: true,
      terminal_reason: 'api_error',
      ...end,
    });
    const store = openStore();
    try {
      for (const event of events) store.appendEvent(event);
      const { items, needsYouCount } = await feedOf(store, status);
      expect(items).toEqual([
        expect.objectContaining({
          kind: 'session-failed',
          title: 'Compare the price tables',
          body: reason,
          source: { threadId: THREAD },
          openHref: expect.stringContaining(THREAD),
        }),
      ]);
      expect(needsYouCount).toBe(1);
    } finally {
      store.close();
    }
  });

  test('one whose engine no longer knows the chat is one entry too, with the code its way forward needs', async () => {
    const lost = '33333333-3333-4333-8333-333333333333';
    const { events, status } = runEndedWith(
      {
        subtype: 'error_during_execution',
        is_error: true,
        errors: [`No conversation found with session ID: ${lost}`],
      },
      lost,
    );
    expect(status).toBe('dead');
    const store = openStore();
    try {
      for (const event of events) store.appendEvent(event);
      const { items, needsYouCount } = await feedOf(store, status);
      expect(items).toEqual([
        expect.objectContaining({
          kind: 'session-failed',
          title: 'Compare the price tables',
          failureCode: ENGINE_SESSION_BINDING_DEAD_CODE,
        }),
      ]);
      expect(needsYouCount).toBe(1);
    } finally {
      store.close();
    }
  });

  test('one that a restart interrupted is one entry that says so', async () => {
    const path = join(makeTempDir('real-runs-'), 'orchestration.sqlite');
    // Station dies while the turn runs: its hold on the turn is never settled.
    const dying = new EventStore(path);
    const hold = dying.sessionTurnBoundaryAuthority().claim(THREAD, AT);
    if (hold.kind !== 'owner') throw new Error('expected to own the turn');
    hold.claim.beginInvocation(AT);
    dying.appendEvent(started);
    hold.claim.accepted('turn-1', AT);
    dying.close();

    const store = new EventStore(path);
    try {
      const service = new OrchestrationService({
        adapterRegistry: {
          register() {},
          get: () => undefined,
          list: () => [],
        } as never,
        eventBus: new EventBus(),
        eventStore: store,
        logger,
      });
      await (
        service as unknown as {
          interruptedTurns: { consume(): Promise<void> };
        }
      ).interruptedTurns.consume();
      const { items, needsYouCount } = await feedOf(store, 'closed');
      expect(items).toEqual([
        expect.objectContaining({
          kind: 'needs_input',
          title: 'Compare the price tables',
          body: RESTART_INTERRUPTION_SENTENCES.working,
          interrupted: { conversationId: expect.any(String) },
        }),
      ]);
      expect(needsYouCount).toBe(1);
    } finally {
      store.close();
    }
  });

  test('one that finished is an update, and asks for nothing', async () => {
    const { events, status } = runEndedWith({ result: 'Three rows differ.' });
    const eventBus = new EventBus();
    const notifications = new NotificationService(
      eventBus,
      makeTempDir('real-runs-notices-'),
      logger as never,
    );
    const store = openStore();
    let confirm = () => {};
    const stop = wireTurnCompletionNotifications(
      eventBus,
      {
        isReadOnlyAttachedSession: () => false,
        isEphemeralSession: () => false,
        resolveSessionPresenceSubject: () =>
          orchestrationStreamPresenceSubjectForSession('owner'),
        consumeInternalStopSuppression: () => false,
        isDelegatedChildSession: () => false,
        readFinishedAlertHold: () => [],
      } as never,
      notifications,
      logger as never,
      {
        resolveChatTitle: () => 'Compare the price tables',
        setTimer: (callback) => {
          confirm = callback;
          return () => {};
        },
      },
    );
    try {
      for (const event of events) {
        store.appendEvent(event);
        eventBus.emit('orchestration:event', { event });
      }
      await notifications.drainAsyncDispatch();
      confirm();
      await vi.waitFor(async () => {
        await notifications.drainAsyncDispatch();
        expect(await notifications.list()).toEqual([
          expect.objectContaining({
            category: 'turn-completed',
            metadata: expect.objectContaining({
              threadId: THREAD,
              turnId: 'turn-1',
              chatTitle: 'Compare the price tables',
            }),
          }),
        ]);
      });
      const { items } = await feedOf(store, status);
      expect(items.filter(isNeedsYouAttentionItem)).toEqual([]);
    } finally {
      stop();
      await notifications.shutdown();
      store.close();
    }
  });
});
