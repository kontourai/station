// @vitest-environment jsdom

/**
 * #2050 review H2: the Agents pane must list the work the row that opened it
 * COUNTED — the same store, under the same key.
 *
 * Navigation carries a chat's DURABLE id (`activeChatDurableId` =
 * `conversationId ?? sessionId`); the active-chats store is keyed by the
 * SESSION key a reopen mints, which is the conversation id only when the
 * reopen carried a provider execution
 * (`useActiveChatSessionLifecycle`: `${agentSlug}:${Date.now()}` otherwise).
 * Handing `navigation.activeChat` straight to `useChatBackgroundTasks` finds
 * nothing for every other conversation, so the header row says
 * "Background tasks — 1 running" and the pane it opens says "Nothing here
 * yet".
 *
 * The sibling suite mocks `useChatBackgroundTasks`, which is why it could not
 * see this: it asserts a literal is forwarded. Here the STORE is real and the
 * hook is real — only the two inputs the pane cannot own (navigation, and the
 * SDK queries `TaskRow` issues) are stubbed — and the badge's own read is
 * rendered beside the pane from the id the dock passes it, so the assertion
 * is that the two agree rather than that either is a particular string.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const useOrchestrationSessionQuery = vi.fn();
const useInterruptDelegatedTaskMutation = vi.fn();
const useStopProviderTaskMutation = vi.fn();
let activeChat: string | null = null;

vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: (
    selector: (state: { activeChat: string | null }) => unknown,
  ) => selector({ activeChat }),
}));
vi.mock('../../contexts/useShowSurface', () => ({
  useShowSurface: () => vi.fn(),
}));
vi.mock('../../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => () => {},
}));
vi.mock('../../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useQueryClient: () => ({}),
}));
vi.mock('../../hooks/useCatalogModelLabel', async () => {
  const { modelIdentityLabel } = await import('../../utils/modelCapabilities');
  return {
    useCatalogModelLabel: () => ({
      resolveModelLabel: (id: string) => modelIdentityLabel(id),
    }),
  };
});
vi.mock('@kontourai/station-sdk', () => ({
  useOrchestrationSessionActivityQuery: () => ({ data: undefined }),
  useConversationInventoryQuery: () => ({ data: undefined }),
  useOrchestrationSessionsQuery: () => ({ data: [] }),
  useOrchestrationSessionQuery: (...args: unknown[]) =>
    useOrchestrationSessionQuery(...args),
  useInterruptDelegatedTaskMutation: (...args: unknown[]) =>
    useInterruptDelegatedTaskMutation(...args),
  useStopProviderTaskMutation: (...args: unknown[]) =>
    useStopProviderTaskMutation(...args),
}));

import { activeChatsStore } from '../../contexts/active-chats-store';
import { backgroundTasksStore } from '../../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';

/** The Station these events arrive from (the store is partitioned by it). */
const API = 'http://station.test';

import { useChatBackgroundTasksRunningCount } from '../../hooks/useBackgroundTasks';
import { AgentsWorkspacePane } from '../AgentsWorkspacePane';

/**
 * The divergent case, which is the ordinary one: a conversation reopened from
 * the inbox with no provider execution. Its store key is synthetic; its
 * durable id — what navigation holds — is the conversation's.
 */
const SESSION_KEY = 'claude-agent:1700000000000';
const CONVERSATION_ID = 'conv-2050';

/** The dock's own read of the badge, from the id `ChatDock` passes it. */
function BadgeProbe({ sessionId }: { sessionId: string }) {
  const count = useChatBackgroundTasksRunningCount(sessionId, API);
  return <output data-testid="badge">{count}</output>;
}

beforeEach(() => {
  backgroundTasksStore.reset();
  activeChat = CONVERSATION_ID;
  useOrchestrationSessionQuery.mockReturnValue({ data: undefined });
  for (const mutation of [
    useInterruptDelegatedTaskMutation,
    useStopProviderTaskMutation,
  ])
    mutation.mockReturnValue({
      mutate: vi.fn(),
      isPending: false,
      isSuccess: false,
      isError: false,
    });
  activeChatsStore.removeChat(SESSION_KEY);
  activeChatsStore.initChat(SESSION_KEY, {
    agentSlug: 'claude-agent',
    agentName: 'Claude',
    title: 'Reopened from the inbox',
    conversationId: CONVERSATION_ID,
  });
  activeChatsStore.updateChat(SESSION_KEY, {
    backgroundTasks: [
      {
        taskId: 'task-1',
        description: 'Investigate flaky test',
        subagentType: 'general-purpose',
        sessionThreadId: 'exec-1',
        stop: 'provider-task-stop',
      },
    ],
  });
  // The same child as the window-wide registry holds it: its item carries
  // the per-task stop seam the pane's Claude bridge requires (#2459 R1).
  childWorkGlobalStore.reset();
  childWorkGlobalStore.ingest(API, {
    provider: 'claude',
    threadId: 'exec-1',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'extension.notification',
    namespace: 'claude-code',
    type: 'task/registry',
    payload: {
      active: [{ taskId: 'task-1', description: 'Investigate flaky test' }],
    },
  });
  backgroundTasksStore.bindProviderReporter(API, 'exec-1', SESSION_KEY);
});

afterEach(() => {
  cleanup();
  backgroundTasksStore.reset();
  activeChatsStore.removeChat(SESSION_KEY);
  vi.clearAllMocks();
});

/**
 * Reverting the pane to `useChatBackgroundTasks(activeChat ?? null)` fails at
 * "Running (1)": `activeChatsStore.getSnapshot()['conv-2050']` is undefined,
 * so the pane renders its empty state while the badge beside it reads 1.
 */
test('the pane lists the work the badge counts, for a conversation whose store key is not its durable id', () => {
  expect(activeChatsStore.getSnapshot()[CONVERSATION_ID]).toBeUndefined();
  expect(activeChatsStore.getChatKeyForExecutionSession(CONVERSATION_ID)).toBe(
    SESSION_KEY,
  );

  render(
    <>
      <BadgeProbe sessionId={SESSION_KEY} />
      <AgentsWorkspacePane />
    </>,
  );

  expect(screen.getByTestId('badge').textContent).toBe('1');
  expect(
    screen.getByRole('heading', { name: 'Working · 1 agent' }),
  ).toBeTruthy();
  expect(screen.getByText('Investigate flaky test')).toBeTruthy();
  expect(screen.queryByText('No subagents running')).toBeNull();
});

/**
 * The resolution must not invent a chat: with no conversation open the pane
 * still reads the no-chat empty, and an id the store has never seen falls
 * through unchanged rather than binding to some other conversation's work.
 */
test('no chat is still no list, and an unknown id borrows nobody else’s work', () => {
  activeChat = null;
  // All lists every conversation's subagents; this case is about the chat
  // key, so the window-wide registry is empty here.
  childWorkGlobalStore.reset();
  const { unmount } = render(<AgentsWorkspacePane />);
  // #2459: no chat reads the All scope, which borrows no chat's tool calls.
  expect(screen.getByText('No agent work yet')).toBeTruthy();
  expect(screen.queryByText('Investigate flaky test')).toBeNull();
  unmount();

  activeChat = 'conv-nobody-has';
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('No subagents running')).toBeTruthy();
  expect(screen.queryByText('Investigate flaky test')).toBeNull();
});

vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Fixture Station',
}));
