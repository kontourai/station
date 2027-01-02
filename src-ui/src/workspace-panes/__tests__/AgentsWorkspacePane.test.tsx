// @vitest-environment jsdom

/**
 * #2050: the Agents pane over the background-tasks store.
 *
 * Two things it must get right, and both are about NOT inventing: a field
 * the store does not carry renders absent rather than 0 (the #463 class),
 * and the list it shows is the ACTIVE CHAT's rather than anything the
 * instance carries — the pane binds nothing, so a wrong reading would be a
 * pane showing another conversation's work under this one's tab.
 */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { BackgroundTaskEntry } from '../../contexts/background-tasks-store';

const useChatBackgroundTasks = vi.fn();
const useOrchestrationSessionQuery = vi.fn();
const useInterruptDelegatedTaskMutation = vi.fn();
const useStopProviderTaskMutation = vi.fn();
const showSurface = vi.fn();
let activeChat: string | null = 'chat-1';

// `useChatStoreKey` stays REAL: it is the durable-id → store-key resolution
// the pane's list depends on, and stubbing it here would hide the same seam
// this file's `useChatBackgroundTasks` stub already hides. With no chat in
// the store it returns its argument unchanged, so these cases still assert
// the id the pane forwards. The divergent case lives in
// `AgentsWorkspacePane.activeChat.test.tsx`, over the real store.
vi.mock('../../hooks/useBackgroundTasks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/useBackgroundTasks')>()),
  useChatBackgroundTasks: (...args: unknown[]) =>
    useChatBackgroundTasks(...args),
}));
vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: (
    selector: (state: { activeChat: string | null }) => unknown,
  ) => selector({ activeChat }),
}));
vi.mock('../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));
// #2459: the pane registers its QueryClient with the orchestration stream
// (tested in AgentsWorkspacePane.streamRefresh.test.tsx); inert here.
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

import { ChildChatContext } from '../../components/chat-dock/ChildChatNavigationContext';
import { conversationConnection } from '../../components/conversation/__tests__/fixtures';
import { ConversationConnectionProvider } from '../../components/conversation/ConversationConnectionContext';
import { AgentsWorkspacePane } from '../AgentsWorkspacePane';

function entry(overrides: Partial<BackgroundTaskEntry> = {}) {
  return {
    id: 'call-1',
    kind: 'agent' as const,
    source: 'delegate-session' as const,
    chatThreadId: 'chat-1',
    title: 'Investigate flaky test',
    startedAt: Date.now() - 65_000,
    state: 'running' as const,
    ...overrides,
  };
}

function mount(view: {
  running: BackgroundTaskEntry[];
  finished: BackgroundTaskEntry[];
}) {
  useChatBackgroundTasks.mockReturnValue(view);
  return render(<AgentsWorkspacePane />);
}

beforeEach(() => {
  localStorage.clear();
  activeChat = 'chat-1';
  useOrchestrationSessionQuery.mockReturnValue({ data: undefined });
  useInterruptDelegatedTaskMutation.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isSuccess: false,
    isError: false,
  });
  useStopProviderTaskMutation.mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isSuccess: false,
    isError: false,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

test('the pane lists the ACTIVE chat’s running and finished work', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  mount({
    running: [entry()],
    finished: [
      entry({ id: 'call-2', title: 'Rebuild index', state: 'completed' }),
    ],
  });
  // Reverting `useNavigation(s => s.activeChat)` to a constant, or dropping
  // the argument, stops this from being the chat the reader is looking at.
  expect(useChatBackgroundTasks).toHaveBeenCalledWith(
    'chat-1',
    'http://station.test',
  );
  expect(screen.getByRole('button', { name: 'Active · 1' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Finished · 1' })).toBeTruthy();
  expect(
    within(
      screen.getByRole('list', { name: 'Active agents in this chat' }),
    ).getByText('Investigate flaky test'),
  ).toBeTruthy();
  expect(
    within(
      screen.getByRole('list', { name: 'Finished agents in this chat' }),
    ).getByText('Rebuild index'),
  ).toBeTruthy();
  // Elapsed comes from `startedAt`, which IS carried.
  expect(screen.getByText(/1m 5s/)).toBeTruthy();
});

test('no chat shows no work; an empty chat says so rather than showing zeroes', () => {
  activeChat = null;
  mount({ running: [], finished: [] });
  expect(screen.getByText('Nothing here yet')).toBeTruthy();
  expect(useChatBackgroundTasks).toHaveBeenCalledWith(
    null,
    'http://station.test',
  );
  cleanup();
  activeChat = 'chat-1';
  mount({ running: [], finished: [] });
  expect(screen.getByText('No agents yet')).toBeTruthy();
  expect(screen.queryByText(/Running \(/)).toBeNull();
});

test('a task the provider reported no tokens for shows no token clause', () => {
  // The engine reported usage but no token total (ACP reports context
  // occupancy only). Rendering `usageTokens ?? 0` here would print a
  // "0 tokens" nobody measured; the clause is dropped instead and the tool
  // count — which Station itself counts — still prints.
  useOrchestrationSessionQuery.mockReturnValue({
    data: { events: [] },
  });
  // A delegate row opens its chat on this Station; on a peer it cannot, so
  // it expands onto its usage instead.
  useChatBackgroundTasks.mockReturnValue({
    running: [entry({ delegateThreadId: 'delegate-1' })],
    finished: [],
  });
  const { container } = render(
    <AgentsWorkspacePane station={conversationConnection('relay')} />,
  );
  expect(container.textContent).not.toContain('tokens');
  expect(
    screen.queryByRole('button', { name: /^Open Investigate/ }),
  ).toBeNull();
});
test('a running delegate can be stopped; a provider task with no session thread cannot', () => {
  mount({
    running: [
      entry({
        delegateThreadId: 'delegate-1',
        stop: { kind: 'delegate-interrupt' },
      }),
      entry({
        id: 'call-3',
        title: 'Provider subagent',
        source: 'provider-task',
        stop: { kind: 'provider-task-stop' },
      }),
    ],
    finished: [],
  });
  // One Stop: the delegate's. The provider subagent carries no
  // `sessionThreadId`, so there is nothing to send a stop to, and a button
  // that could not act must not be offered.
  expect(screen.getAllByRole('button', { name: /^Stop / })).toHaveLength(1);
});

test('tapping a delegate opens its chat; the row is not a disclosure', () => {
  mount({
    running: [
      entry({
        delegateThreadId: 'delegate-1',
        stop: { kind: 'delegate-interrupt' },
      }),
    ],
    finished: [],
  });
  const open = screen.getByRole('button', {
    name: /^Open Investigate flaky test/,
  });
  expect(open.hasAttribute('aria-expanded')).toBe(false);
  // The row is the way in; its Stop stays.
  expect(screen.queryByText('Open chat')).toBeNull();
  expect(screen.getByRole('button', { name: /^Stop / })).toBeTruthy();
  fireEvent.click(open);
  expect(showSurface).toHaveBeenCalledWith('chat', {
    session: 'delegate-1',
  });
});

test('inside a chat, tapping a delegate opens its own chat', () => {
  const openChild = vi.fn();
  useChatBackgroundTasks.mockReturnValue({
    running: [entry({ delegateThreadId: 'delegate-1' })],
    finished: [],
  });
  const connection = { apiBase: 'http://station.test' };
  render(
    <ChildChatContext.Provider value={openChild}>
      <ConversationConnectionProvider value={connection}>
        <AgentsWorkspacePane />
      </ConversationConnectionProvider>
    </ChildChatContext.Provider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: /^Open Investigate flaky test/ }),
  );
  expect(openChild).not.toHaveBeenCalled();
  expect(showSurface).toHaveBeenCalledWith('chat', { session: 'delegate-1' });
});
vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Fixture Station',
}));

test('a running row’s elapsed time ticks in the row without re-rendering the pane', () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  try {
    const { container } = mount({
      running: [entry({ startedAt: Date.now() - 65_000 })],
      finished: [
        entry({
          id: 'call-2',
          title: 'Earlier work',
          state: 'completed' as never,
          endedAt: Date.now() - 1_000,
        }),
      ],
    });
    const text = () => container.textContent;
    const before = text();
    // Every pane render reads the chat's task list once.
    const paneRenders = useChatBackgroundTasks.mock.calls.length;
    act(() => vi.advanceTimersByTime(3_000));
    expect(text()).not.toBe(before);
    expect(useChatBackgroundTasks.mock.calls.length).toBe(paneRenders);
  } finally {
    vi.useRealTimers();
  }
});
