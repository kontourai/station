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
