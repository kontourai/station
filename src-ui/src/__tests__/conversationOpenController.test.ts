/** @vitest-environment jsdom */

import type { ConversationOpenResolution } from '@kontourai/station-contracts/orchestration';
import { describe, expect, test, vi } from 'vitest';
import {
  commitConversationOpen,
  conversationOpenPatch,
} from '../components/chat-dock/conversationOpenController';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  conversationCanMutate,
  conversationOpenPhase,
} from '../contexts/conversation-open-policy';
import { drainQueuedMessageOnTurnCompleted } from '../hooks/orchestration/queueDrain';
import {
  handleRuntimeErrorEvent,
  handleTurnAbortedEvent,
  handleTurnCompletedEvent,
} from '../hooks/orchestration/turnHandlers';

const conversation = {
  id: 'conversation-749',
  source: 'runtime' as const,
  agentSlug: 'codex' as any,
  title: 'Durable answer',
  createdAt: '2026-08-29T00:00:00.000Z',
  updatedAt: '2026-08-29T00:01:00.000Z',
  messageCount: 2,
  projectSlug: 'station',
  mutable: false,
  answerability: { answerable: true as const },
};
const notAnswerable = {
  answerable: false as const,
  qualification: 'past_resume' as const,
  observedBy: 'conversation-open-test',
  observedAt: '2026-08-29T00:02:00.000Z',
};

function resolved(
  canContinue = true,
): Extract<ConversationOpenResolution, { status: 'resolved' }> {
  return {
    status: 'resolved',
    conversation,
    currentSessionId: 'conversation-749:child:2',
    transcript: { available: true, owner: 'runtime', messageCount: 2 },
    canContinue,
    answerability: { answerable: true },
    recoveryActions: [],
  };
}

const freshContext: ConversationOpenResolution = {
  status: 'fresh-context-ready',
  conversation,
  predecessorSessionId: 'old',
  reservedSessionId: 'child',
  transcript: { available: true, owner: 'runtime', messageCount: 2 },
  canContinue: true,
  answerability: { answerable: true },
  recoveryActions: [],
};

test('reopening an unstarted context boundary permits the composer without binding a Session', () => {
  const patch = conversationOpenPatch(freshContext, {
    currentSessionId: 'old',
    orchestrationSessionStarted: true,
    orchestrationStatus: 'closed',
    executionOnCurrentStation: true,
  });
  expect(conversationCanMutate(patch)).toBe(true);
  expect(patch).toMatchObject({
    conversationOpenState: freshContext,
    currentSessionId: undefined,
    orchestrationSessionStarted: false,
    orchestrationStatus: undefined,
    executionOnCurrentStation: undefined,
  });
});

test('the reserved result cannot overwrite a newer binding observed for that child', () => {
  expect(
    conversationOpenPatch(freshContext, {
      currentSessionId: 'child',
      agentConnectionObservedFor: 'child',
      orchestrationSessionStarted: true,
    }),
  ).toEqual({});
});

describe('#749 conversation open controller', () => {
  test.each([true, false])(
    'reopen derives the current Station pin only from the authoritative execution Environment (%s)',
    (current) => {
      const resolution: ConversationOpenResolution = {
        ...resolved(),
        execution: {
          sessionId: 'conversation-749:child:2',
          agentId: conversation.agentSlug,
          provider: 'codex',
          ...(current ? { environment: { kind: 'current' } as const } : {}),
        },
      };
      const patch = conversationOpenPatch(resolution, {
        executionOnCurrentStation: true,
      });
      expect(patch.executionOnCurrentStation).toBe(current ? true : undefined);
    },
  );

  test('superseded request authority refuses hydration before any navigation or tab creation', async () => {
    const open = vi.fn();
    const findTab = vi.fn();
    const outcome = await commitConversationOpen({
      resolution: resolved(),
      open,
      projectName: () => 'Station',
      findTab,
      isCurrent: () => false,
    });
    expect(outcome).toMatchObject({
      kind: 'recovery',
      recovery: { status: 'unavailable' },
    });
    expect(open).not.toHaveBeenCalled();
    expect(findTab).not.toHaveBeenCalled();
  });
  test('a saved fork is writable before first send without establishing a provider Session', async () => {
    const resolution: ConversationOpenResolution = {
      status: 'fork-ready',
      conversation: { ...conversation, source: 'store' },
      transcript: { available: true, owner: 'fork-context', messageCount: 2 },
      canContinue: true,
      answerability: { answerable: true },
      recoveryActions: [],
    };
    const open = vi.fn(async () => true);
    const result = await commitConversationOpen({
      resolution,
      open,
      projectName: () => 'Station',
      findTab: () => 'fork-tab',
    });
    expect(result.kind).toBe('opened');
    const patch = conversationOpenPatch(resolution);
    expect(patch.currentSessionId).toBeUndefined();
    expect(patch.orchestrationSessionStarted).toBe(false);
    expect(conversationOpenPhase({ conversationOpenState: resolution })).toBe(
      'writable',
    );
    expect(
      conversationOpenPhase({
        conversationOpenState: {
          ...resolution,
          canContinue: false,
          continuationPending: true,
        },
      }),
    ).toBe('busy');
  });

  test('one policy gates composer, inventory, Basis, and actions', () => {
    expect(conversationCanMutate({})).toBe(true);
    expect(conversationCanMutate({ conversationOpenPending: true })).toBe(
      false,
    );
    expect(conversationCanMutate({ conversationOpenFailed: true })).toBe(false);
    expect(
      conversationCanMutate({ conversationOpenState: resolved(false) }),
    ).toBe(false);
    expect(
      conversationCanMutate({ conversationOpenState: resolved(true) }),
    ).toBe(true);
  });

  // #1582 E3/B6. The gate above says what may be WRITTEN; the phase says what
  // is KNOWN, and the two answers differ exactly where the defect was: pending
  // and failed both block writes, and only one of them is a failure.
  test('the phase separates a don-t-know-yet from a verdict', () => {
    expect(conversationOpenPhase({})).toBe('writable');
    const busy = { ...resolved(false), continuationPending: true };
    expect(conversationOpenPhase({ conversationOpenState: busy })).toBe('busy');
    expect(conversationCanMutate({ conversationOpenState: busy })).toBe(false);
    expect(conversationOpenPhase({ conversationOpenPending: true })).toBe(
      'resolving',
    );
    // #2424: a failed read is a failed CHECK. It refuses writes like a
    // verdict does, but it is not one.
    expect(conversationOpenPhase({ conversationOpenFailed: true })).toBe(
      'unverified',
    );
    expect(conversationCanMutate({ conversationOpenFailed: true })).toBe(false);
    const unresolved: ConversationOpenResolution = {
      status: 'unavailable',
      conversation,
      transcript: { available: false, owner: 'runtime' },
      canContinue: false,
      answerability: notAnswerable,
      recoveryActions: ['retry', 'start-new'],
    };
    expect(conversationOpenPhase({ conversationOpenState: unresolved })).toBe(
      'unverified',
    );
    expect(conversationCanMutate({ conversationOpenState: unresolved })).toBe(
      false,
    );
    // The verdicts the server derived stay verdicts.
    expect(
      conversationOpenPhase({ conversationOpenState: resolved(false) }),
    ).toBe('read-only');
    expect(
      conversationOpenPhase({
        conversationOpenState: {
          ...unresolved,
          status: 'missing-session',
          transcript: { available: false, owner: 'runtime' },
        },
      }),
    ).toBe('read-only');
    expect(
      conversationOpenPhase({ conversationOpenState: resolved(true) }),
    ).toBe('writable');
    // A resolution left over from a prior read is not an answer about the read
    // now in flight: pending wins over BOTH a stale success and a stale
    // failure, so a re-open of a previously-broken conversation does not paint
    // the old verdict while the new read runs.
    expect(
      conversationOpenPhase({
        conversationOpenPending: true,
        conversationOpenState: resolved(true),
      }),
    ).toBe('resolving');
    expect(
      conversationOpenPhase({
        conversationOpenPending: true,
        conversationOpenFailed: true,
      }),
    ).toBe('resolving');
  });

  test('resolved binding commits the exact current child and established lifecycle', () => {
    expect(conversationOpenPatch(resolved(true))).toMatchObject({
      conversationOpenPending: false,
      conversationOpenFailed: false,
      currentSessionId: 'conversation-749:child:2',
      orchestrationSessionStarted: true,
    });
  });

  test('non-continuable binding clears stale child and established lifecycle', () => {
    const resolution: ConversationOpenResolution = {
      status: 'missing-session',
      conversation,
      transcript: { available: false, owner: 'runtime' },
      canContinue: false,
      answerability: notAnswerable,
      recoveryActions: ['retry', 'start-new'],
    };
    expect(conversationOpenPatch(resolution)).toMatchObject({
      currentSessionId: undefined,
      orchestrationSessionStarted: false,
      conversationOpenState: resolution,
    });
  });

  test('cross-project open finishes before the authoritative child is bound', async () => {
    const order: string[] = [];
    const open = vi.fn(async (...args: unknown[]) => {
      order.push('open');
      expect(args.slice(0, 4)).toEqual([
        conversation.id,
        conversation.agentSlug,
        'station',
        'Station',
      ]);
      return true;
    });
    const outcome = await commitConversationOpen({
      resolution: resolved(true),
      open,
      projectName: () => 'Station',
      findTab: () => {
        order.push('bind');
        return 'conversation-tab';
      },
    });
    expect(order).toEqual(['open', 'bind']);
    expect(outcome).toMatchObject({
      kind: 'opened',
      tabId: 'conversation-tab',
      patch: { currentSessionId: 'conversation-749:child:2' },
    });
  });

  test('missing session never opens a guessed tab', async () => {
    const open = vi.fn();
    const outcome = await commitConversationOpen({
      resolution: {
        status: 'missing-session',
        conversation,
        transcript: { available: false, owner: 'runtime' },
        canContinue: false,
        answerability: notAnswerable,
        recoveryActions: ['retry', 'start-new'],
      },
      open,
      projectName: () => 'Station',
      findTab: () => 'conversation-tab',
    });
    expect(open).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      kind: 'recovery',
      recovery: { status: 'missing-session' },
    });
  });

  // The picker's recovery notice withholds Start new chat on this answer, so
  // the recovery must carry the server's per-caller access through.
  test('a recovery carries the server-reported caller access through', async () => {
    const outcome = await commitConversationOpen({
      resolution: {
        status: 'unavailable',
        conversation,
        transcript: { available: false, owner: 'runtime' },
        canContinue: false,
        answerability: notAnswerable,
        recoveryActions: ['retry', 'start-new'],
        callerAccess: { continue: false, startChat: false },
      },
      open: vi.fn(),
      projectName: () => 'Station',
      findTab: () => 'conversation-tab',
    });
    expect(outcome).toMatchObject({
      kind: 'recovery',
      recovery: {
        status: 'unavailable',
        callerAccess: { continue: false, startChat: false },
      },
    });
  });

  test.each([
    [
      'the open does not take',
      false,
      (): string | undefined => 'conversation-tab',
    ],
    [
      'the opened tab cannot be found',
      true,
      (): string | undefined => undefined,
    ],
  ] as const)(
    'a resolved open that fails because %s keeps the caller access',
    async (_case, opened, findTab) => {
      const outcome = await commitConversationOpen({
        resolution: {
          ...resolved(true),
          callerAccess: { continue: true, startChat: false },
        },
        open: vi.fn(async () => opened),
        projectName: () => 'Station',
        findTab,
      });
      expect(outcome).toMatchObject({
        kind: 'recovery',
        recovery: {
          status: 'unavailable',
          callerAccess: { continue: true, startChat: false },
        },
      });
    },
  );
});

test('restored Codex state adopts the current Claude child without carrying model or permission state', () => {
  const previous = {
    conversationId: conversation.id,
    currentSessionId: 'old-codex',
    agentSlug: 'codex',
    agentName: 'Old Codex',
    provider: 'codex',
    orchestrationModel: 'gpt-sidebar-old',
    agentConnectionId: 'old-codex-connection',
    model: 'gpt-old',
    requestedModel: 'gpt-deliberate',
    requestedProviderOptions: { reasoningEffort: 'high' },
    providerOptions: { fastMode: true },
    input: 'Keep this unsent follow-up',
    queuedMessages: ['Queued follow-up'],
    sessionAutoApprove: ['shell'],
    pendingApprovals: ['old-approval'],
    answeredApprovals: ['old-approval'],
    unacknowledgedDecisions: [
      { requestId: 'old-request', reason: 'no-acknowledgement' as const },
    ],
  };
  const resolution: ConversationOpenResolution = {
    ...resolved(),
    conversation: { ...conversation, agentSlug: 'claude-agent' as any },
    execution: {
      sessionId: 'conversation-749:child:2',
      agentId: 'claude-agent' as any,
      provider: 'claude',
      engineConnectionId: 'claude-connection',
      model: 'sonnet-current',
    },
  };
  const patch = conversationOpenPatch(resolution, previous);
  const actual = { ...previous, ...patch };
  expect(actual).toMatchObject({
    currentSessionId: resolution.currentSessionId,
    agentSlug: 'claude-agent',
    provider: 'claude',
    agentConnectionId: 'claude-connection',
    model: 'sonnet-current',
    orchestrationModel: 'sonnet-current',
    requestedModel: null,
    requestedProviderOptions: {},
    providerOptions: {},
    sessionAutoApprove: [],
    pendingApprovals: [],
    answeredApprovals: [],
    unacknowledgedDecisions: [],
    input: 'Keep this unsent follow-up',
    queuedMessages: ['Queued follow-up'],
  });
  expect(actual.queuedMessageFailure?.message).toContain(
    'Review queued messages',
  );
  expect(conversationCanMutate(actual)).toBe(true);
});

test('a changed child does not inherit the predecessor session status', () => {
  // Round 4 N5: the reset clears turn state; leaving `orchestrationStatus`
  // behind let a reused tab whose previous child ended 'idle' read as a LIVE
  // session (`chatSessionIsLive`) for a child nothing has reported on — and
  // the approval posture a session start should carry was withheld from it.
  const previous = {
    conversationId: conversation.id,
    currentSessionId: 'old-codex',
    agentSlug: 'codex',
    agentName: 'Old Codex',
    provider: 'codex',
    agentConnectionId: 'old-codex-connection',
    orchestrationStatus: 'idle',
    orchestrationSessionStarted: true,
  };
  const resolution: ConversationOpenResolution = {
    ...resolved(),
    execution: {
      sessionId: 'conversation-749:child:2',
      agentId: conversation.agentSlug,
      provider: 'codex',
      engineConnectionId: 'codex-connection',
      model: 'current-model',
    },
  };

  const patch = conversationOpenPatch(resolution, previous);

  expect(patch).toHaveProperty('orchestrationStatus');
  expect(patch.orchestrationStatus).toBeUndefined();
  expect({ ...previous, ...patch }.orchestrationStatus).toBeUndefined();
});

test('same-child deliberate model intent waits for capability evidence and survives only a valid choice', () => {
  const resolution: ConversationOpenResolution = {
    ...resolved(),
    execution: {
      sessionId: 'conversation-749:child:2',
      agentId: conversation.agentSlug,
      provider: 'codex',
      engineConnectionId: 'codex-connection',
      model: 'current-model',
    },
  };
  const previous = {
    conversationId: conversation.id,
    currentSessionId: resolution.currentSessionId,
    agentSlug: conversation.agentSlug,
    provider: 'codex',
    agentConnectionId: 'codex-connection',
    requestedModel: 'chosen-model',
    requestedProviderOptions: { reasoningEffort: 'high' },
    input: 'draft',
  };
  const pending = conversationOpenPatch(resolution, previous);
  expect(pending.conversationOpenPending).toBe(true);
  expect(pending.requestedModel).toBe('chosen-model');
  expect(conversationCanMutate({ ...previous, ...pending })).toBe(false);
  const valid = conversationOpenPatch(resolution, previous, {
    validModelIds: ['chosen-model'],
    provider: 'codex',
    engineConnectionId: 'codex-connection',
    providerOptions: { effort: 'high' },
  });
  expect(valid).toMatchObject({
    conversationOpenPending: false,
    requestedModel: 'chosen-model',
    requestedProviderOptions: { effort: 'high' },
  });
  const invalid = conversationOpenPatch(resolution, previous, {
    validModelIds: [],
  });
  expect(invalid.requestedModel).toBeNull();
  expect(invalid.droppedModel).toBe('chosen-model');
  expect(invalid.error).toBeUndefined();
});

test('a changed child from an older server cannot retain writable predecessor identity', () => {
  const previous = {
    conversationId: conversation.id,
    currentSessionId: 'old-codex',
    agentSlug: conversation.agentSlug,
    provider: 'codex',
    model: 'old-model',
    requestedModel: 'old-model',
    input: 'draft',
  };
  const actual = {
    ...previous,
    ...conversationOpenPatch(resolved(), previous),
  };
  expect(actual.agentSlug).toBeUndefined();
  expect(actual.provider).toBeUndefined();
  expect(actual.requestedModel).toBeNull();
  expect(actual.input).toBe('draft');
  expect(conversationCanMutate(actual)).toBe(false);
});

test('same-child stale connection cannot validate a model using another connection catalog', () => {
  const resolution: ConversationOpenResolution = {
    ...resolved(),
    execution: {
      sessionId: 'conversation-749:child:2',
      agentId: conversation.agentSlug,
      provider: 'codex',
      engineConnectionId: 'connection-new',
      model: 'retained-current',
    },
  };
  const previous = {
    conversationId: conversation.id,
    currentSessionId: resolution.currentSessionId,
    agentSlug: conversation.agentSlug,
    provider: 'codex',
    agentConnectionId: 'connection-old',
    requestedModel: 'old-only-model',
    input: 'draft',
  };
  const patch = conversationOpenPatch(resolution, previous, {
    validModelIds: ['old-only-model'],
    provider: 'codex',
    engineConnectionId: 'connection-old',
  });
  expect(patch).toMatchObject({
    agentConnectionId: 'connection-new',
    requestedModel: null,
    requestedProviderOptions: {},
  });
  const wrongCatalog = conversationOpenPatch(
    resolution,
    { ...previous, agentConnectionId: 'connection-new' },
    {
      validModelIds: ['old-only-model'],
      provider: 'codex',
      engineConnectionId: 'connection-old',
    },
  );
  expect(wrongCatalog.requestedModel).toBeNull();
});

test('same-child native model intent retains its authorized model provider without confusing it with the engine', () => {
  const resolution: ConversationOpenResolution = {
    ...resolved(),
    conversation: { ...conversation, agentSlug: 'station' as any },
    execution: {
      sessionId: 'conversation-749:child:2',
      agentId: 'station' as any,
      provider: 'station-agent',
      model: 'last-observed',
    },
  };
  const previous = {
    currentSessionId: resolution.currentSessionId,
    conversationId: conversation.id,
    agentSlug: 'station',
    executionMode: 'station' as const,
    orchestrationProvider: 'station-agent',
    provider: 'openai',
    providerId: 'model-chosen',
    defaultProviderId: 'model-original',
    requestedModel: 'deliberate-next-model',
    requestedModelSource: 'session override' as const,
    input: 'draft',
  };
  const waiting = conversationOpenPatch(resolution, previous);
  expect(waiting).toMatchObject({
    conversationOpenPending: true,
    provider: 'openai',
    providerId: 'model-chosen',
    requestedModel: 'deliberate-next-model',
  });
  const choice = {
    validModelIds: ['deliberate-next-model'],
    provider: 'station-agent',
    modelProvider: { id: 'model-chosen', type: 'openai' },
    validModelProviderIds: ['model-chosen', 'model-original'],
  };
  const patch = conversationOpenPatch(resolution, previous, choice);
  expect(patch).toMatchObject({
    conversationOpenPending: false,
    orchestrationProvider: 'station-agent',
    provider: 'openai',
    providerId: 'model-chosen',
    defaultProviderId: 'model-original',
    requestedModel: 'deliberate-next-model',
    model: 'last-observed',
  });
  const wrongProvider = conversationOpenPatch(resolution, previous, {
    ...choice,
    modelProvider: { id: 'other-model-connection', type: 'openai' },
    validModelProviderIds: ['other-model-connection'],
  });
  expect(wrongProvider).toMatchObject({
    requestedModel: null,
    providerId: undefined,
    orchestrationProvider: 'station-agent',
  });
});

test('current child live shell survives its authoritative identity refresh', () => {
  const resolution = resolved(false);
  resolution.execution = {
    sessionId: resolution.currentSessionId,
    agentId: conversation.agentSlug,
    provider: 'claude',
    model: 'opus',
  };
  const previous = {
    currentSessionId: resolution.currentSessionId,
    agentSlug: 'codex',
    orchestrationProvider: 'codex' as const,
    orchestrationTurnOpen: true,
    openTurnId: 'new-child-turn',
    streamingMessage: { role: 'assistant' as const, content: 'live answer' },
  };
  const next = { ...previous, ...conversationOpenPatch(resolution, previous) };
  expect(next.orchestrationProvider).toBe('claude');
  expect(next.openTurnId).toBe('new-child-turn');
  expect(next.streamingMessage?.content).toBe('live answer');
  expect(next.orchestrationTurnOpen).toBe(true);
});

test.each(['completed', 'aborted', 'error'] as const)(
  'current %s terminal refreshes a busy open snapshot once',
  (terminal) => {
    const id = `refresh-${terminal}`;
    const resolution = resolved(false);
    activeChatsStore.initChat(id, {
      agentSlug: 'codex',
      title: 'Busy restore',
      agentName: 'Codex',
    });
    activeChatsStore.updateChat(id, {
      conversationId: id,
      currentSessionId: resolution.currentSessionId,
      conversationOpenState: resolution,
      openTurnId: 'current-turn',
      input: 'preserved draft',
    });
    const base = {
      threadId: resolution.currentSessionId,
      provider: 'codex' as const,
      createdAt: '2026-09-06T00:00:00.000Z',
      turnId: 'current-turn',
    };
    const endTurn = (turnId: string) => {
      if (terminal === 'completed') {
        handleTurnCompletedEvent('http://station.test', {
          ...base,
          turnId,
          method: 'turn.completed',
        });
      } else if (terminal === 'error') {
        handleRuntimeErrorEvent({
          ...base,
          turnId,
          method: 'runtime.error',
          severity: 'error',
          message: 'Provider refused',
        });
      } else {
        handleTurnAbortedEvent({
          ...base,
          turnId,
          method: 'turn.aborted',
          reason: 'stopped',
        });
      }
    };
    endTurn('previous-turn');
    expect(activeChatsStore.getSnapshot()[id].conversationOpenPending).not.toBe(
      true,
    );
    endTurn('current-turn');
    expect(activeChatsStore.getSnapshot()[id]).toMatchObject({
      conversationOpenPending: true,
      input: 'preserved draft',
    });
    activeChatsStore.updateChat(id, {
      conversationOpenPending: false,
      conversationOpenState: resolved(true),
    });
    handleTurnCompletedEvent('http://station.test', {
      ...base,
      method: 'turn.completed',
    });
    expect(activeChatsStore.getSnapshot()[id].conversationOpenPending).toBe(
      false,
    );
    activeChatsStore.removeChat(id);
  },
);

test('binding-change queue review blocks automatic and delayed dispatch', async () => {
  vi.useFakeTimers();
  const id = 'reviewed-queue';
  activeChatsStore.initChat(id, {
    agentSlug: 'codex',
    agentName: 'Codex',
    title: 'Queue',
  });
  activeChatsStore.updateChat(id, {
    messages: [],
    queuedMessages: ['keep this exact prompt'],
    queuedMessageFailure: {
      reviewReason: 'execution-binding-changed',
      message: 'Review changed binding',
      at: 1,
    },
  });
  const scheduledBeforeDrain = vi.getTimerCount();
  drainQueuedMessageOnTurnCompleted('http://station.test', id);
  expect(activeChatsStore.getSnapshot()[id].queuedMessages).toEqual([
    'keep this exact prompt',
  ]);
  expect(vi.getTimerCount()).toBe(scheduledBeforeDrain);
  drainQueuedMessageOnTurnCompleted('http://station.test', id, true);
  expect(activeChatsStore.getSnapshot()[id].queuedMessages).toEqual([]);
  const newExecution = resolved(true);
  newExecution.execution = {
    sessionId: newExecution.currentSessionId,
    agentId: conversation.agentSlug,
    provider: 'claude',
    model: 'opus',
  };
  activeChatsStore.updateChat(
    id,
    conversationOpenPatch(newExecution, activeChatsStore.getSnapshot()[id]),
  );
  // There is no stored queue head for the controller to mark at this moment.
  expect(
    activeChatsStore.getSnapshot()[id].queuedMessageFailure,
  ).toBeUndefined();
  await vi.runAllTimersAsync();
  await vi.dynamicImportSettled();
  expect(activeChatsStore.getSnapshot()[id].queuedMessages).toEqual([
    'keep this exact prompt',
  ]);
  expect(activeChatsStore.getSnapshot()[id].messages).toEqual([]);
  expect(
    activeChatsStore.getSnapshot()[id].queuedMessageFailure?.reviewReason,
  ).toBe('execution-binding-changed');
  activeChatsStore.removeChat(id);
  vi.useRealTimers();
});

test('a changed child drops the predecessor engine’s usage and MCP servers', () => {
  const previous = {
    conversationId: conversation.id,
    currentSessionId: 'old-kiro',
    agentSlug: 'kiro',
    provider: 'acp',
    agentConnectionId: 'kiro-kas',
    liveUsage: { contextPercent: 40 },
    engineMcpServers: [
      { name: 'docs', state: 'ready' as const, scope: 'session' as const },
    ],
    engineMcpReconnect: true as const,
    engineMcpComplete: true as const,
  };
  const resolution: ConversationOpenResolution = {
    ...resolved(),
    execution: {
      sessionId: 'conversation-749:child:2',
      agentId: conversation.agentSlug,
      provider: 'codex',
      engineConnectionId: 'codex-connection',
      model: 'current-model',
    },
  };

  const merged = {
    ...previous,
    ...conversationOpenPatch(resolution, previous as never),
  };

  expect(merged.liveUsage).toBeUndefined();
  expect(merged.engineMcpServers).toBeUndefined();
  expect(merged.engineMcpReconnect).toBeUndefined();
  expect(merged.engineMcpComplete).toBeUndefined();
});
