/** @vitest-environment jsdom */

/**
 * A delegate's Details from the phone's chat actions: Work is fed the
 * delegate's own transcript (not an empty list), Setup names the delegate's
 * own engine and model, and Usage reads the delegate's own conversation.
 */

import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../../../contexts/NavigationContext';
import type { ChatMessage } from '../../../types';

const scope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'host',
  isCurrent: () => true,
}));
const seen = vi.hoisted(() => ({
  work: undefined as { sessionId: string; messages: ChatMessage[] } | undefined,
  usageConversation: undefined as string | undefined,
  transcriptFor: undefined as string | undefined,
  chatDetails: true,
}));
vi.mock('../../../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(seen.chatDetails ? ['chat-workspace'] : []),
}));

vi.mock('../../../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => scope,
}));
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useOrchestrationSessionsQuery: () => ({
    isSuccess: true,
    isFetching: false,
    data: [
      {
        threadId: 'delegate-thread',
        conversationId: 'delegate-conversation',
        provider: 'codex',
        status: 'ready',
        appliedModel: 'gpt-5-codex',
        createdAt: '2026-12-20T12:00:00Z',
        updatedAt: '2026-12-20T12:05:00Z',
      },
    ],
  }),
}));
let n = 0;
const ev = (e: Record<string, unknown>) =>
  ({
    eventId: `e${n++}`,
    provider: 'codex',
    threadId: 'delegate-thread',
    createdAt: '2026-12-20T12:00:00Z',
    ...e,
  }) as unknown as CanonicalRuntimeEvent;
vi.mock('../../../hooks/orchestration/useSessionTranscriptEvents', () => ({
  useSessionTranscriptEvents: (
    _apiBase: string,
    session: { threadId: string },
  ) => {
    seen.transcriptFor = session.threadId;
    return {
      events: [
        ev({ method: 'turn.started', turnId: 't1', prompt: 'audit the docs' }),
        ev({ method: 'content.text-delta', itemId: 'i1', delta: 'Audited.' }),
        ev({
          method: 'turn.completed',
          turnId: 't1',
          finishReason: 'stop',
          outputText: 'Audited.',
        }),
      ],
      settled: true,
    };
  },
}));
vi.mock('../ChatDetailsWork', () => ({
  ChatDetailsWork: (props: { sessionId: string; messages: ChatMessage[] }) => {
    seen.work = props;
    return <div data-testid="work" />;
  },
}));
vi.mock('../../conversation-stats/ChatDetailsUsage', async () => {
  const { useSharedChatUsage } = await import(
    '../../conversation-stats/sharedChatUsage'
  );
  return {
    ChatDetailsUsage: () => {
      seen.usageConversation = useSharedChatUsage()?.source.conversationId;
      return null;
    },
  };
});

const { ChildChatActionsSheet } = await import('../ChildChatActionsSheet');

afterEach(() => {
  cleanup();
  seen.work = undefined;
  seen.usageConversation = undefined;
  seen.transcriptFor = undefined;
  seen.chatDetails = true;
});

async function openDelegateDetails() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NavigationProvider>
        <ChildChatActionsSheet
          entry={{
            title: 'Docs audit',
            threadId: 'delegate-thread',
            connection: { apiBase: scope.apiBase, requestScope: scope },
          }}
          trigger={null}
          onInbox={vi.fn()}
          onClose={vi.fn()}
        />
      </NavigationProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Details' }));
  // The sheet's chunk lands behind a pending "Details" surface; read the
  // dialog once its content has mounted.
  await screen.findByTestId('work');
  return screen.getByRole('dialog', { name: 'Details' });
}

test.each([true, false])(
  'with Chat workspace %s, Details reads the delegate’s own transcript and usage',
  async (chatDetails) => {
    seen.chatDetails = chatDetails;
    await openDelegateDetails();
    expect(seen.transcriptFor).toBe('delegate-thread');
    expect(seen.work?.sessionId).toBe('delegate-thread');
    expect(seen.work?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(seen.work?.messages.at(-1)?.content).toContain('Audited.');
    expect(seen.usageConversation).toBe('delegate-conversation');
  },
);

test('with Chat workspace on, Setup names the delegate’s own engine and model', async () => {
  const details = await openDelegateDetails();
  expect(details.textContent).toContain('gpt-5-codex');
  expect(details.textContent).toContain('Codex');
});

test('with Chat workspace off, the sheet keeps the classic shape: no redesigned Setup', async () => {
  seen.chatDetails = false;
  const details = await openDelegateDetails();
  expect(details.textContent).not.toContain('Agent and model');
  expect(details.textContent).not.toContain('gpt-5-codex');
});
