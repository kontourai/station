/** @vitest-environment jsdom */
import type { fetchConversationMessages } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TaskShapingHost } from '../components/chat/DeferredTaskShapingHost';
import { ActiveChatsProvider } from '../contexts/ActiveChatsContext';
import { activeChatsStore } from '../contexts/active-chats-store';
import {
  ConversationsProvider,
  conversationsStore,
} from '../contexts/ConversationsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import {
  requestTaskShaping,
  TASK_SHAPING_INSTRUCTION,
} from '../lib/task-shaping';

const host = vi.hoisted(() => ({
  fetchMessages: vi.fn<typeof fetchConversationMessages>(),
  send: vi.fn(),
  authority: {
    apiBase: 'http://station.test',
    authorityKey: 'station',
    isCurrent: (): boolean => true,
  },
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchConversationMessages: host.fetchMessages,
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [{ slug: 'station', name: 'Station' }],
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: host.authority.apiBase }),
  useHostRequestAuthorityScope: () => host.authority,
}));
vi.mock('../hooks/useActiveChatSessionMessaging', () => ({
  useSendMessage: () => host.send,
}));

type Messages = Awaited<ReturnType<typeof fetchConversationMessages>>;
const transcript: Messages = [
  {
    role: 'user',
    content: 'Make installer progress visible.',
    timestamp: '2026-12-02T12:00:00.000Z',
  },
  {
    role: 'assistant',
    content: 'Show each installation step and its outcome.',
    turnId: 'answer-source',
    timestamp: '2026-12-02T12:00:01.000Z',
  },
];

let history: Promise<Messages>;
let completeHistory: (messages: Messages) => void;
let queryClient: QueryClient;
let conversationSequence = 0;
let conversationId: string;

function hostTree() {
  return (
    <QueryClientProvider client={queryClient}>
      <ConversationsProvider>
        <ActiveChatsProvider>
          <NavigationProvider>
            <TaskShapingHost />
          </NavigationProvider>
        </ActiveChatsProvider>
      </ConversationsProvider>
    </QueryClientProvider>
  );
}

async function beginHydration() {
  const view = render(hostTree());
  const origin = navigationStore.captureLocation();
  act(() =>
    requestTaskShaping({
      source: {
        sessionId: `source-session-${conversationId}`,
        conversationId,
        agentSlug: 'station',
        agentName: 'Station',
        turnId: 'answer-source',
      },
    }),
  );
  await waitFor(() => expect(host.fetchMessages).toHaveBeenCalledTimes(1));
  expect(host.fetchMessages).toHaveBeenCalledWith(
    'station',
    conversationId,
    {},
    undefined,
  );
  const entries = Object.entries(activeChatsStore.getSnapshot());
  expect(entries).toHaveLength(1);
  const [key, chat] = entries[0];
  expect(chat).toMatchObject({
    agentSlug: 'station',
    conversationId,
    conversationOpenPending: true,
    input: '',
  });
  expect(chat.messages ?? []).toEqual([]);
  expect(navigationStore.isCurrentLocation(origin)).toBe(true);
  expect(host.send).not.toHaveBeenCalled();
  expect(
    conversationsStore.getSnapshot().messages[
      `messages:station:${conversationId}`
    ],
  ).toBeUndefined();
  return { view, key };
}

async function resolveHistory() {
  await act(async () => {
    completeHistory(transcript);
    await history;
  });
}

function expectCancelledAt(
  location: ReturnType<typeof navigationStore.captureLocation>,
) {
  expect(navigationStore.isCurrentLocation(location)).toBe(true);
  expect(host.send).not.toHaveBeenCalled();
  expect(
    conversationsStore.getSnapshot().messages[
      `messages:station:${conversationId}`
    ],
  ).toBeUndefined();
}

beforeEach(() => {
  for (const key of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(key);
  toastStore.clear();
  navigationStore.navigate('/activity', {
    chat: null,
    conversation: null,
    dock: null,
    maximize: null,
  });
  conversationId = `task-hydration-${++conversationSequence}`;
  host.authority = {
    apiBase: 'http://station.test',
    authorityKey: 'station',
    isCurrent: () => true,
  };
  history = new Promise<Messages>((resolve) => {
    completeHistory = resolve;
  });
  host.fetchMessages.mockReset();
  host.fetchMessages.mockImplementation(() => history);
  host.send.mockReset();
  host.send.mockResolvedValue(true);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(async () => {
  cleanup();
  await resolveHistory();
  for (const key of Object.keys(activeChatsStore.getSnapshot()))
    activeChatsStore.removeChat(key);
  conversationsStore.forgetConversation('station', conversationId);
  queryClient.clear();
  toastStore.clear();
});

test('hydrates the real conversation before focusing and sending its Task shaping request', async () => {
  const { key, view } = await beginHydration();
  await resolveHistory();
  await waitFor(() => expect(host.send).toHaveBeenCalledTimes(1));
  expect(
    conversationsStore.getSnapshot().messages[
      `messages:station:${conversationId}`
    ],
  ).toEqual(transcript);
  expect(activeChatsStore.getSnapshot()[key]).toMatchObject({
    conversationId,
    taskShaping: true,
    messages: [
      { role: 'user', content: transcript[0].content },
      {
        role: 'assistant',
        content: transcript[1].content,
        turnId: 'answer-source',
      },
    ],
  });
  expect(navigationStore.getSnapshot()).toMatchObject({
    activeChat: key,
    isDockOpen: true,
    isDockMaximized: true,
  });
  expect(host.send).toHaveBeenCalledWith(
    key,
    'station',
    conversationId,
    'Shape this conversation into a Task.',
    [],
    `${TASK_SHAPING_INSTRUCTION}\nFocus on this excerpt from the conversation:\n> ${transcript[1].content}`,
    undefined,
    { preserveComposer: true, queueOnBusy: true },
  );
  act(() => {
    navigationStore.navigate('/customize');
    view.unmount();
  });
  expect(activeChatsStore.getSnapshot()[key]?.taskShaping).toBe(true);
});

test.each(['navigate', 'unmount'] as const)(
  '%s removes an untouched provisional chat before the transport resolves',
  async (cancel) => {
    const { key, view } = await beginHydration();
    act(() => {
      if (cancel === 'navigate') navigationStore.navigate('/customize');
      else view.unmount();
    });
    const location = navigationStore.captureLocation();
    expect(activeChatsStore.getSnapshot()[key]).toBeUndefined();
    await resolveHistory();
    expect(activeChatsStore.getSnapshot()[key]).toBeUndefined();
    expectCancelledAt(location);
  },
);

test('retains an edited draft that was never adopted and ignores the late transcript', async () => {
  const { key } = await beginHydration();
  act(() =>
    activeChatsStore.updateChat(key, { input: 'Keep this unsent thought.' }),
  );
  const edited = activeChatsStore.getSnapshot()[key];
  expect(navigationStore.getSnapshot().activeChat).not.toBe(key);
  act(() => navigationStore.navigate('/customize'));
  const location = navigationStore.captureLocation();
  expect(activeChatsStore.getSnapshot()[key]).toBe(edited);
  await resolveHistory();
  expect(activeChatsStore.getSnapshot()[key]).toBe(edited);
  expect(activeChatsStore.getSnapshot()[key].input).toBe(
    'Keep this unsent thought.',
  );
  expectCancelledAt(location);
});

test.each([
  'chat key',
  'conversation chat alias',
  'execution chat alias',
  'conversation selection',
] as const)(
  'retains a chat adopted through %s even after navigating away',
  async (adoption) => {
    const { key } = await beginHydration();
    if (adoption === 'execution chat alias') {
      act(() =>
        activeChatsStore.updateChat(key, {
          currentSessionId: 'adopted-execution',
        }),
      );
    }
    const provisional = activeChatsStore.getSnapshot()[key];
    act(() => {
      if (adoption === 'conversation selection')
        navigationStore.setConversation(conversationId);
      else
        navigationStore.setActiveChat(
          adoption === 'chat key'
            ? key
            : adoption === 'conversation chat alias'
              ? conversationId
              : 'adopted-execution',
        );
    });
    expect(activeChatsStore.getSnapshot()[key]).toBe(provisional);
    act(() =>
      navigationStore.navigate('/customize', {
        chat: null,
        conversation: null,
      }),
    );
    const location = navigationStore.captureLocation();
    expect(navigationStore.getSnapshot()).toMatchObject({
      activeChat: null,
      activeConversation: null,
    });
    await resolveHistory();
    expect(activeChatsStore.getSnapshot()[key]).toBe(provisional);
    expectCancelledAt(location);
  },
);

test.each(['before cancellation', 'after cancellation'] as const)(
  'protects a new pristine row recreated under the same key %s',
  async (replacementTiming) => {
    const { key } = await beginHydration();
    if (replacementTiming === 'after cancellation') {
      act(() => navigationStore.navigate('/customize'));
      expect(activeChatsStore.getSnapshot()[key]).toBeUndefined();
    }
    act(() => {
      activeChatsStore.removeChat(key);
      activeChatsStore.initChat(key, {
        agentSlug: 'station',
        agentName: 'Station',
        conversationId,
        title: 'Opened independently',
      });
    });
    const replacement = activeChatsStore.getSnapshot()[key];
    expect(replacement.input).toBe('');
    if (replacementTiming === 'before cancellation')
      act(() => navigationStore.navigate('/customize'));
    const location = navigationStore.captureLocation();
    expect(activeChatsStore.getSnapshot()[key]).toBe(replacement);
    await resolveHistory();
    expect(activeChatsStore.getSnapshot()[key]).toBe(replacement);
    expectCancelledAt(location);
  },
);

test('an authority reactivation cannot remove or hydrate the old authority row', async () => {
  let originalCurrent = true;
  host.authority.isCurrent = () => originalCurrent;
  const { key, view } = await beginHydration();
  const provisional = activeChatsStore.getSnapshot()[key];
  act(() => {
    originalCurrent = false;
    host.authority = {
      apiBase: 'http://station.test',
      authorityKey: 'station',
      isCurrent: () => true,
    };
    view.rerender(hostTree());
  });
  act(() => navigationStore.navigate('/customize'));
  const location = navigationStore.captureLocation();
  expect(activeChatsStore.getSnapshot()[key]).toBe(provisional);
  await resolveHistory();
  expect(activeChatsStore.getSnapshot()[key]).toBe(provisional);
  expectCancelledAt(location);
});
