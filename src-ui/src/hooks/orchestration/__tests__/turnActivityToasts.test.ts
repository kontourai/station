/** @vitest-environment jsdom */
import { expect, test, vi } from 'vitest';
import { activeChatsStore } from '../../../contexts/active-chats-store';
import { toastStore } from '../../../contexts/ToastContext';
import {
  notifyTurnTerminal,
  resetTurnAttentionNotifications,
  STOP_FACT_GRACE_MS,
} from '../turnAttentionNotifications';

test('an ambiguous provider toast names the agent and uses its plain reason once', () => {
  vi.useFakeTimers();
  const chat = 'fixture-provider-toast';
  activeChatsStore.initChat(chat, {
    agentSlug: 'release-helper',
    agentName: 'Release Helper',
    title: 'Check the release',
  });
  try {
    const failure = {
      threadId: chat,
      turnId: 'first-failure',
      provider: 'station-agent',
      kind: 'error',
      providerTurn: false,
      failureCode: 'model_provider_ambiguous',
      reason: 'Internal fixture reason',
    } as const;
    notifyTurnTerminal(failure);
    vi.advanceTimersByTime(STOP_FACT_GRACE_MS);
    notifyTurnTerminal(failure);
    vi.advanceTimersByTime(STOP_FACT_GRACE_MS);
    expect(toastStore.getSnapshot()).toEqual([
      expect.objectContaining({
        message:
          'Release Helper (Station) couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
      }),
    ]);
  } finally {
    toastStore.dismissAll();
    resetTurnAttentionNotifications();
    activeChatsStore.removeChat(chat);
    vi.useRealTimers();
  }
});

const CHAT = 'fixture-quick-answer';
const THREAD = 'fixture-quick-answer-thread';
const finished = {
  threadId: THREAD,
  turnId: 'turn-1',
  provider: 'station-agent',
  kind: 'completed',
  providerTurn: false,
  text: 'Done.',
} as const;
const started = () =>
  toastStore.upsert({
    sessionId: CHAT,
    startsChat: true,
    message: 'Started “Compare the winter prices”',
  });

test.each(['Started first', 'the answer first'])(
  'a chat that was just started has one notice, by its own name: %s',
  (order) => {
    activeChatsStore.initChat(CHAT, {
      agentSlug: 'assistant',
      agentName: 'Station Assistant',
      title: 'New chat',
    });
    activeChatsStore.updateChat(CHAT, {
      conversationId: CHAT,
      currentSessionId: THREAD,
      orchestrationSessionStarted: true,
      messages: [{ role: 'user', content: 'Compare the winter prices' }],
    });
    toastStore.upsert({
      sessionId: 'another-chat',
      startsChat: true,
      message: 'Started “Plan the harbour trip”',
    });
    try {
      if (order === 'Started first') started();
      notifyTurnTerminal(finished);
      if (order !== 'Started first') started();
      expect(toastStore.getSnapshot()).toEqual([
        expect.objectContaining({ sessionId: 'another-chat' }),
        expect.objectContaining({
          type: 'turn-activity',
          sessionId: THREAD,
          conversationTitle: 'Compare the winter prices',
        }),
      ]);
    } finally {
      toastStore.dismissAll();
      resetTurnAttentionNotifications();
      activeChatsStore.removeChat(CHAT);
    }
  },
);
