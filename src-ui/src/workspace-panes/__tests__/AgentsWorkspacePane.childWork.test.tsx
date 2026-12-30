// @vitest-environment jsdom

/**
 * #2459: the Agents pane over the REAL stores — the chat store, the
 * background-tasks store and the global child-work store — with only
 * navigation, the SDK (queries and mutations) and the stream registration
 * stubbed. The stream's own refresh path is exercised, unstubbed, in
 * `AgentsWorkspacePane.streamRefresh.test.tsx`.
 */

import type { ChildWorkItem } from '@kontourai/station-contracts/child-work';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  ChatWorkspacePreviewContext,
  DEFAULT_CHAT_WORKSPACE_PREVIEW,
} from '../../app-shell/chat-workspace-preview';
import { conversationConnection } from '../../components/conversation/__tests__/fixtures';
import { stationPartitionKey } from '../../connections/station-state';
import type { SessionIconAgent } from '../../utils/sessionDisplay';

let activeChat: string | null = null;
let agents: SessionIconAgent[] = [];
let sessionsResult: {
  data?: Partial<OrchestrationSessionSummary>[];
  isError?: boolean;
  refetch?: () => void;
} = { data: [] };
const showSurface = vi.fn();
const sessionsQueryArgs = vi.fn();
const ensureStream = vi.fn(() => () => {});
const stopProviderTask = vi.fn();

vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: (
    selector: (state: { activeChat: string | null }) => unknown,
  ) => selector({ activeChat }),
}));
vi.mock('../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));
vi.mock('../../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: (...args: unknown[]) =>
    ensureStream(...(args as [])),
}));
vi.mock('../../contexts/AgentsContext', () => ({ useAgents: () => agents }));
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
  useOrchestrationSessionsQuery: (...args: unknown[]) => {
    sessionsQueryArgs(...args);
    return sessionsResult;
  },
  useOrchestrationSessionQuery: () => ({ data: undefined }),
  useInterruptDelegatedTaskMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isSuccess: false,
    isError: false,
  }),
  useStopProviderTaskMutation: () => ({
    mutate: stopProviderTask,
    mutateAsync: stopProviderTask,
    isPending: false,
    isSuccess: false,
    isError: false,
  }),
}));

import { activeChatsStore } from '../../contexts/active-chats-store';
import {
  backgroundTasksStore,
  selectChatBackgroundTasks,
} from '../../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';

/** The Station these events arrive from (the store is partitioned by it). */
const API = 'http://station.test';

import { handleOrchestrationEvent } from '../../hooks/orchestration/eventHandlers';
import { AgentsWorkspacePane } from '../AgentsWorkspacePane';

const CHAT = 'chat-2459';

function openChat(provider: string) {
  activeChatsStore.initChat(CHAT, {
    agentSlug: 'agent',
    agentName: 'Agent',
    title: 'Morning triage',
  });
  activeChatsStore.updateChat(CHAT, {
    orchestrationProvider: provider,
    currentSessionId: 'exec-1',
  });
  activeChat = CHAT;
}

function claudeRegistry(active: unknown[]) {
  childWorkGlobalStore.ingest(API, {
    provider: 'claude',
    threadId: 'exec-1',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'extension.notification',
    namespace: 'claude-code',
    type: 'task/registry',
    payload: { active },
  });
}

beforeEach(() => {
  agents = [];
  localStorage.clear();
  childWorkGlobalStore.reset();
  backgroundTasksStore.reset();
  activeChatsStore.removeChat(CHAT);
  activeChat = null;
  sessionsResult = { data: [] };
});

afterEach(() => {
  cleanup();
  activeChatsStore.removeChat(CHAT);
  vi.clearAllMocks();
});

/** Any per-row Stop: a child row's is named for its work, a card's is "Stop". */
const stopButtons = () => screen.queryAllByRole('button', { name: /^Stop\b/ });

test('without a chat the pane offers a way to get started', () => {
  render(<AgentsWorkspacePane />);
  // No "This chat" to offer: no tabs at all, rather than a disabled one.
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.queryByRole('tab', { name: 'This chat' })).toBeNull();
  expect(screen.queryByRole('tabpanel')).toBeNull();
  expect(screen.getByText('Nothing here yet')).toBeTruthy();
});

test('an engine that may not report subagents is not an engine reporting none', () => {
  // ACP reports per connection (Kiro does, others do not): with nothing
  // from the server, the pane says so instead of "No agents yet".
  openChat('acp');
  render(<AgentsWorkspacePane />);
  expect(
    screen.getByText('Subagents are not shown for this engine'),
  ).toBeTruthy();
  expect(screen.queryByText('No agents yet')).toBeNull();
  cleanup();
  activeChatsStore.removeChat(CHAT);
  openChat('claude');
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('No agents yet')).toBeTruthy();
  expect(
    screen.queryByText('Subagents are not shown for this engine'),
  ).toBeNull();
});

test('a server refusal is shown in the server’s words, and a later report retracts it', () => {
  // The #2458-era case: the server's view said the engine reports subagents
  // but Station did not map them. "Does not report" would contradict it.
  openChat('codex');
  childWorkGlobalStore.reconcileSnapshot(API, [
    {
      threadId: 'exec-1',
      childWork: {
        children: {
          observability: 'not-reported',
          reason:
            'The engine reports subagents, but Station does not map them yet.',
        },
      },
    },
  ]);
  render(<AgentsWorkspacePane />);
  expect(
    screen.getByText('Subagents are not shown for this engine'),
  ).toBeTruthy();
  expect(
    screen.getByText(
      'The engine reports subagents, but Station does not map them yet.',
    ),
  ).toBeTruthy();
  expect(
    screen.queryByText('This engine does not report subagents'),
  ).toBeNull();
  cleanup();

  // The server now reports (it mapped them): no refusal, no silence claim.
  childWorkGlobalStore.reconcileSnapshot(API, [
    {
      threadId: 'exec-1',
      childWork: {
        children: {
          observability: 'reported',
          running: [],
          observedAt: '2026-09-24T00:00:00.000Z',
        },
      },
    },
  ]);
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('No agents yet')).toBeTruthy();
  expect(
    screen.queryByText('Subagents are not shown for this engine'),
  ).toBeNull();
});

test('the chat combines live delegates and its own earlier results', () => {
  openChat('claude');
  // An old delegate of this chat the read model still lists.
  sessionsResult = {
    data: [
      {
        threadId: 'old-delegate',
        childWork: {
          asChild: {
            producer: 'station-delegate',
            reporterThreadId: 'old-delegate',
            childId: 'old-delegate',
            status: 'completed',
            parent: { taskId: CHAT },
            title: 'Last week’s audit',
          },
        },
      },
    ],
  };
  backgroundTasksStore.ingest(
    {
      provider: 'codex',
      threadId: 'del-1',
      createdAt: '2026-09-24T00:00:00.000Z',
      method: 'session.started',
      sessionId: 'del-1',
      metadata: { taskId: 'del-1', parentTaskId: CHAT },
    },
    API,
  );
  backgroundTasksStore.ingest(
    {
      provider: 'codex',
      threadId: 'del-1',
      createdAt: '2026-09-24T00:00:01.000Z',
      method: 'turn.started',
      turnId: 't-1',
      prompt: 'Audit the dependencies',
    },
    API,
  );
  render(<AgentsWorkspacePane />);
  // Main's selection for the same event sequence, read the way the sheet
  // reads it.
  const main = selectChatBackgroundTasks(
    backgroundTasksStore.getSnapshot(API),
    CHAT,
    undefined,
  );
  expect(main.running.map((entry) => entry.title)).toEqual([
    'Audit the dependencies',
  ]);
  expect(
    screen.getByRole('list', { name: 'Active agents in this chat' }),
  ).toBeTruthy();
  expect(screen.getByText('Audit the dependencies')).toBeTruthy();
  // A tap opens the delegate in its own chat.
  fireEvent.click(
    screen.getByRole('button', { name: /^Open Audit the dependencies/ }),
  );
  expect(showSurface).toHaveBeenCalledWith('chat', {
    session: 'del-1',
  });
  expect(screen.getByText('Last week’s audit')).toBeTruthy();

  for (const enabled of [false, true]) {
    cleanup();
    showSurface.mockClear();
    render(
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled }}
      >
        <AgentsWorkspacePane runningFor={CHAT} />
      </ChatWorkspacePreviewContext.Provider>,
    );
    const panel = within(
      screen.getByRole('list', { name: 'Running background tasks' }),
    );
    expect(panel.getByText('Audit the dependencies')).toBeTruthy();
    expect(panel.queryByRole('button', { name: 'Open chat' })).toBeNull();
    if (enabled) {
      const details = panel.getByRole('button', {
        name: 'Details for Audit the dependencies',
      });
      fireEvent.click(details);
      expect(details.getAttribute('aria-expanded')).toBe('true');
      expect(showSurface).not.toHaveBeenCalled();
    }
    expect(panel.queryByText('Last week’s audit')).toBeNull();
    fireEvent.click(
      panel.getByRole('button', {
        name: /^Open.*Audit the dependencies/,
      }),
    );
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'del-1',
    });
  }

  cleanup();
  backgroundTasksStore.ingest(
    {
      provider: 'codex',
      threadId: 'del-1',
      createdAt: '2026-09-24T00:00:05.000Z',
      method: 'turn.completed',
      turnId: 't-1',
    },
    API,
  );
  render(<AgentsWorkspacePane />);
  expect(
    selectChatBackgroundTasks(
      backgroundTasksStore.getSnapshot(API),
      CHAT,
      undefined,
    ).finished.map((entry) => [entry.title, entry.state]),
  ).toEqual([['Audit the dependencies', 'completed']]);
  expect(
    screen.getByRole('list', { name: 'Finished agents in this chat' }),
  ).toBeTruthy();
  expect(screen.getAllByText('Run finished')).toHaveLength(2);
  // Delegate rows do not need the bounded subagent-history qualifier.
  expect(screen.queryByText('subagents: recent history')).toBeNull();
});

test('#2457: a live Claude child with its cell wired shows exactly ONE Stop — its ChildWorkRow, no bridge row, no duplicate', () => {
  openChat('claude');
  // What `childWorkHandlers` derives for the chat from the live delta below.
  activeChatsStore.updateChat(CHAT, {
    backgroundTasks: [
      {
        taskId: 'task-1',
        description: 'Investigate flaky test',
        backgrounded: true,
        sessionThreadId: 'exec-1',
        stop: 'provider-task-stop',
        progress: 'Reading the test logs — Grep',
      },
    ],
  });
  // The live shape since #2457: `child-work.updated`, not the legacy tuple.
  childWorkGlobalStore.ingest(API, {
    provider: 'claude',
    threadId: 'exec-1',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'child-work.updated',
    delta: {
      kind: 'snapshot',
      producer: 'engine-subagent',
      reporterThreadId: 'exec-1',
      running: [
        {
          producer: 'engine-subagent',
          reporterThreadId: 'exec-1',
          childId: 'task-1',
          status: 'running',
          title: 'Investigate flaky test',
          backgrounded: true,
          progress: 'Reading the test logs — Grep',
          controls: { stop: 'provider-task-stop' },
        },
      ],
    },
  });
  const { container } = render(<AgentsWorkspacePane />);
  // Per chat: ONE row, the contract's, with ONE Stop.
  expect(
    screen.getByRole('list', { name: 'Active agents in this chat' }),
  ).toBeTruthy();
  expect(screen.getAllByText('Investigate flaky test')).toHaveLength(1);
  expect(stopButtons()).toHaveLength(1);
  expect(stopButtons()[0]?.getAttribute('aria-label')).toBe(
    'Stop Investigate flaky test',
  );
  expect(container.querySelectorAll('.agent-line')).toHaveLength(1);
  // The TaskRow bridge retired itself: no provider card row at all.
  expect(
    container.querySelectorAll('.background-tasks-sheet__row'),
  ).toHaveLength(0);
});

test.each([false, true])(
  'the chat panel shows live child work and opens its chat with Chat workspace %s',
  (enabled) => {
    openChat('codex');
    const childId = '3f1c9b2e-8d4a-4c11-9e2f-5b7a6c0d1e2f';
    childWorkGlobalStore.ingest(API, {
      provider: 'codex',
      threadId: 'exec-1',
      createdAt: '2026-09-24T00:00:00.000Z',
      method: 'child-work.updated',
      delta: {
        kind: 'upsert',
        item: {
          producer: 'engine-subagent',
          reporterThreadId: 'exec-1',
          childId,
          status: 'running',
          title: 'Review the patch',
          transcript: { kind: 'codex-thread', threadId: childId },
        },
      },
    });
    render(
      <ChatWorkspacePreviewContext.Provider
        value={{ ...DEFAULT_CHAT_WORKSPACE_PREVIEW, enabled }}
      >
        <AgentsWorkspacePane runningFor={CHAT} />
      </ChatWorkspacePreviewContext.Provider>,
    );
    const list = within(
      screen.getByRole('list', { name: 'Running background tasks' }),
    );
    const row = list.getByRole('listitem');
    expect(within(row).getByText('Review the patch')).toBeTruthy();
    expect(within(row).getByText('Working')).toBeTruthy();
    fireEvent.click(
      within(row).getByRole('button', {
        name: /^Open.*Review the patch/,
      }),
    );
    expect(showSurface).toHaveBeenCalledWith('chat', {
      session: 'exec-1',
      childId,
      childTitle: 'Review the patch',
    });
  },
);

test('a Codex child with no stop seam gets no Stop per chat', () => {
  openChat('codex');
  // The chat's derived card: the store gives any card with a session thread
  // a stop kind, so the bridge must not trust the card.
  activeChatsStore.updateChat(CHAT, {
    backgroundTasks: [
      {
        taskId: 'c-1',
        description: 'Survey the repo',
        backgrounded: false,
        sessionThreadId: 'exec-1',
      },
    ],
  });
  childWorkGlobalStore.ingest(API, {
    provider: 'codex',
    threadId: 'exec-1',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'child-work.updated',
    delta: {
      kind: 'upsert',
      item: {
        producer: 'engine-subagent',
        reporterThreadId: 'exec-1',
        childId: 'c-1',
        status: 'running',
        title: 'Survey the repo',
      },
    },
  });
  render(<AgentsWorkspacePane />);
  expect(
    screen.getByRole('list', { name: 'Active agents in this chat' }),
  ).toBeTruthy();
  expect(screen.getAllByText('Survey the repo')).toHaveLength(1);
  expect(stopButtons()).toHaveLength(0);
});

test('a settle the chat registry has not caught up with shows the child once, finished — not also running', () => {
  openChat('claude');
  // The chat's post-guard fold still lists it (a buffered delivery)...
  activeChatsStore.updateChat(CHAT, {
    backgroundTasks: [
      {
        taskId: 'task-1',
        description: 'Investigate flaky test',
        backgrounded: true,
        sessionThreadId: 'exec-1',
        stop: 'provider-task-stop',
      },
    ],
  });
  // ...while the pre-guard registry has already seen it settle.
  claudeRegistry([{ taskId: 'task-1', description: 'Investigate flaky test' }]);
  childWorkGlobalStore.ingest(API, {
    provider: 'claude',
    threadId: 'exec-1',
    createdAt: '2026-09-24T00:00:03.000Z',
    method: 'extension.notification',
    namespace: 'claude-code',
    type: 'task/settled',
    payload: { taskId: 'task-1', status: 'success', summary: 'Found it' },
  });
  render(<AgentsWorkspacePane />);
  expect(screen.queryByRole('heading', { name: /^Running/ })).toBeNull();
  expect(
    screen.getByRole('list', { name: 'Finished agents in this chat' }),
  ).toBeTruthy();
  expect(screen.getAllByText('Investigate flaky test')).toHaveLength(1);
  expect(stopButtons()).toHaveLength(0);
});

test('a reconnect snapshot shows retained finished subagents without a window-local time claim', () => {
  activeChat = 'exec-x';
  childWorkGlobalStore.reconcileSnapshot(API, [
    {
      threadId: 'exec-x',
      childWork: {
        children: {
          observability: 'reported',
          observedAt: '2026-10-23T00:00:00.000Z',
          running: [],
          settled: [
            {
              producer: 'engine-subagent',
              reporterThreadId: 'exec-x',
              childId: 'c-1',
              status: 'unresolved',
              title: 'Lost child',
              endedAt: '2026-09-24T00:00:00.000Z',
            },
          ],
        },
      },
    },
  ]);
  render(<AgentsWorkspacePane />);

  expect(screen.getByText('Lost child')).toBeTruthy();
  expect(screen.queryByText('subagents: recent history')).toBeNull();
  expect(
    screen.queryByText('subagents: since this window connected'),
  ).toBeNull();
  expect(screen.getByText('No result')).toBeTruthy();
});

test('The pane does not read an unanswered session list as "no agent work"', () => {
  activeChat = 'exec-x';
  sessionsResult = { data: undefined };
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('Loading agent work')).toBeTruthy();
  expect(screen.queryByText('No agents yet')).toBeNull();
  cleanup();

  const refetch = vi.fn();
  sessionsResult = { data: undefined, isError: true, refetch };
  render(<AgentsWorkspacePane />);
  expect(screen.getByText("Couldn't load agent work")).toBeTruthy();
  expect(screen.queryByText('No agents yet')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalled();
  cleanup();

  // With subagents on screen, the failure is a note, not a blank.
  childWorkGlobalStore.ingest(API, {
    provider: 'codex',
    threadId: 'exec-x',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'child-work.updated',
    delta: {
      kind: 'upsert',
      item: {
        producer: 'engine-subagent',
        reporterThreadId: 'exec-x',
        childId: 'c-1',
        status: 'running',
        title: 'Still here',
      },
    },
  });
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('Still here')).toBeTruthy();
  expect(screen.getByText(/Couldn't load agent work/)).toBeTruthy();
});

test('The pane shows only this Station’s subagents — another Station’s stream feeds its own partition', () => {
  activeChat = 'exec-elsewhere';
  childWorkGlobalStore.ingest('http://other-station.test', {
    provider: 'codex',
    threadId: 'exec-elsewhere',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'child-work.updated',
    delta: {
      kind: 'upsert',
      item: {
        producer: 'engine-subagent',
        reporterThreadId: 'exec-elsewhere',
        childId: 'c-elsewhere',
        status: 'running',
        title: 'Another Station’s work',
      },
    },
  });
  render(<AgentsWorkspacePane />);
  expect(screen.queryByText('Another Station’s work')).toBeNull();
  expect(screen.getByText('No agents yet')).toBeTruthy();
});

test('a failed refresh behind a cached list says the list may be stale', () => {
  activeChat = 'root';
  const refetch = vi.fn();
  sessionsResult = {
    data: [
      {
        threadId: 'delegate-cached',
        childWork: {
          asChild: {
            producer: 'station-delegate',
            reporterThreadId: 'delegate-cached',
            childId: 'delegate-cached',
            status: 'running',
            title: 'Cached delegate',
            parent: { taskId: 'root' },
          },
        },
      },
    ],
    isError: true,
    refetch,
  };
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('Cached delegate')).toBeTruthy();
  expect(screen.getByText(/Could not refresh agent work/)).toBeTruthy();
  refetch.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalled();
  cleanup();

  // Cached but empty: not "no agent work" either.
  sessionsResult = { data: [], isError: true, refetch };
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('Could not refresh agent work')).toBeTruthy();
  expect(screen.queryByText('No agents yet')).toBeNull();
});

test('a continuation session’s server refusal counts for its conversation’s chat', () => {
  openChat('codex');
  activeChatsStore.updateChat(CHAT, { conversationId: 'conv-2459' });
  // The continuation child: not the chat's current session, found only
  // through its durable conversation — the rule the child list uses.
  sessionsResult = {
    data: [{ threadId: 'exec-continuation', conversationId: 'conv-2459' }],
  };
  childWorkGlobalStore.reconcileSnapshot(API, [
    {
      threadId: 'exec-continuation',
      conversationId: 'conv-2459',
      childWork: {
        children: {
          observability: 'not-reported',
          reason: 'Continuation sessions do not report subagents yet.',
        },
      },
    } as never,
  ]);
  render(<AgentsWorkspacePane />);
  expect(
    screen.getByText('Continuation sessions do not report subagents yet.'),
  ).toBeTruthy();
});

test('a refusal from a conversation two open chats share is attributed to neither', () => {
  openChat('codex');
  activeChatsStore.updateChat(CHAT, { conversationId: 'conv-shared' });
  activeChatsStore.initChat('chat-other', {
    agentSlug: 'agent',
    agentName: 'Agent',
    title: 'Other',
    conversationId: 'conv-shared',
  });
  try {
    sessionsResult = {
      data: [{ threadId: 'exec-continuation', conversationId: 'conv-shared' }],
    };
    childWorkGlobalStore.reconcileSnapshot(API, [
      {
        threadId: 'exec-continuation',
        childWork: {
          children: {
            observability: 'not-reported',
            reason: 'Belongs to one of the two chats.',
          },
        },
      },
    ]);
    render(<AgentsWorkspacePane />);
    expect(screen.queryByText('Belongs to one of the two chats.')).toBeNull();
  } finally {
    activeChatsStore.removeChat('chat-other');
  }
});

test('the pane resolves a delegate child from its Station-scoped ingress binding', () => {
  openChat('codex');
  handleOrchestrationEvent(API, {
    provider: 'codex',
    threadId: 'delegate-parent',
    sessionId: 'delegate-parent',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'session.started',
    metadata: { taskId: 'delegate-parent', parentTaskId: CHAT },
  });
  handleOrchestrationEvent(API, {
    provider: 'codex',
    threadId: 'delegate-parent',
    createdAt: '2026-09-24T00:00:01.000Z',
    method: 'child-work.updated',
    delta: {
      kind: 'upsert',
      item: {
        producer: 'engine-subagent',
        reporterThreadId: 'delegate-parent',
        childId: 'nested-child',
        status: 'running',
        title: 'Station-scoped nested work',
      },
    },
  });
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('Station-scoped nested work')).toBeTruthy();
});

vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Fixture Station',
}));

const rowTitles = (root: ParentNode) =>
  Array.from(
    root.querySelectorAll('.agent-line strong'),
    (el) => el.textContent,
  );
const reportedChild = (overrides: Partial<ChildWorkItem>): ChildWorkItem => ({
  producer: 'engine-subagent',
  reporterThreadId: 'exec-1',
  childId: 'sub-reported',
  status: 'running',
  title: 'Reported only by the session',
  ...overrides,
});

/**
 * The bug: a chat opened after its subagents started (a reload, a phone
 * joining late) saw "3 running" on its pill and "No agents yet" here,
 * because only the pill read the session's own `childWork.children` report.
 */
test('a subagent only the session read model reports is listed under This chat', () => {
  openChat('claude');
  sessionsResult = {
    data: [
      {
        threadId: 'exec-1',
        childWork: {
          children: {
            observability: 'reported',
            observedAt: '2026-09-24T00:00:00.000Z',
            running: [
              reportedChild({ childId: 'sub-a', title: 'Map the stores' }),
              reportedChild({ childId: 'sub-b', title: 'Read the handlers' }),
            ],
            settled: [
              reportedChild({
                childId: 'sub-c',
                status: 'completed',
                title: 'Survey the tests',
              }),
            ],
          },
        },
      },
    ],
  };
  // The live registry never saw any of them.
  expect(childWorkGlobalStore.getPartition(API).registry.items).toEqual({});
  const { container } = render(<AgentsWorkspacePane />);
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.queryByText('No agents yet')).toBeNull();
  expect(
    screen.getByRole('list', { name: 'Active agents in this chat' }),
  ).toBeTruthy();
  expect(rowTitles(container)).toEqual(
    expect.arrayContaining([
      'Map the stores',
      'Read the handlers',
      'Survey the tests',
    ]),
  );
  expect(rowTitles(container)).toHaveLength(3);
});

test('with a peer Station the pane reads that Station, and its rows cannot stop work here', () => {
  const station = conversationConnection('relay');
  openChat('claude');
  activeChatsStore.updateChat(CHAT, {
    backgroundTasks: [
      {
        taskId: 'task-peer',
        description: 'Peer investigation',
        backgrounded: true,
        sessionThreadId: 'exec-1',
        stop: 'provider-task-stop',
      },
    ],
  });
  childWorkGlobalStore.ingest(stationPartitionKey(station), {
    provider: 'claude',
    threadId: 'exec-1',
    createdAt: '2026-09-24T00:00:00.000Z',
    method: 'child-work.updated',
    delta: {
      kind: 'snapshot',
      producer: 'engine-subagent',
      reporterThreadId: 'exec-1',
      running: [
        {
          producer: 'engine-subagent',
          reporterThreadId: 'exec-1',
          childId: 'task-peer',
          status: 'running',
          title: 'Peer investigation',
          backgrounded: true,
          controls: { stop: 'provider-task-stop' },
        },
      ],
    },
  });
  sessionsResult = { data: [{ threadId: 'exec-1', provider: 'claude' }] };
  render(<AgentsWorkspacePane chatId="exec-1" station={station} />);
  // The session list is that Station's, and its own dock owns the stream.
  expect(sessionsQueryArgs).toHaveBeenCalledWith({ readTarget: station });
  expect(ensureStream).not.toHaveBeenCalled();
  expect(screen.getAllByText('Peer investigation')).toHaveLength(1);
  const stop = screen.getByRole('button', {
    name: 'Open on Receiver to stop this work',
  }) as HTMLButtonElement;
  expect(stop.disabled).toBe(true);
  fireEvent.click(stop);
  expect(stopProviderTask).not.toHaveBeenCalled();
  expect(stopButtons()).toHaveLength(0);
});

test('without a Station the pane reads this host and streams it', () => {
  childWorkGlobalStore.ingest(
    stationPartitionKey(conversationConnection('relay')),
    {
      provider: 'codex',
      threadId: 'exec-peer',
      createdAt: '2026-09-24T00:00:00.000Z',
      method: 'child-work.updated',
      delta: {
        kind: 'upsert',
        item: {
          producer: 'engine-subagent',
          reporterThreadId: 'exec-peer',
          childId: 'c-peer',
          status: 'running',
          title: 'Peer-only work',
        },
      },
    },
  );
  render(<AgentsWorkspacePane />);
  expect(sessionsQueryArgs).toHaveBeenCalledWith(undefined);
  expect(screen.queryByText('Peer-only work')).toBeNull();
});
