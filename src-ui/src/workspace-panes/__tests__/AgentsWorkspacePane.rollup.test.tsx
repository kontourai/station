// @vitest-environment jsdom

/**
 * #5780 and the "This chat" rollup, over the real stores. The chat is the
 * ordinary divergent one: its store key, its execution session and its
 * conversation are three different ids. Events arrive as the server stamps
 * them: a tool call on the execution session, a delegate under its parent
 * conversation.
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { ConversationPullRequestLinkObservation } from '@kontourai/station-contracts/conversation-pull-request-links';
import type {
  ConversationListItem,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

let activeChat: string | null = null;
let sessions: Partial<OrchestrationSessionSummary>[] = [];
let inventory: Partial<ConversationListItem>[] = [];
let replies: Record<string, unknown[]> = {};
let copies: Record<string, unknown> = {};
const readCopy = vi.fn();
const showSurface = vi.fn();
const focus = vi.fn();
vi.mock('../../contexts/open-chats-store', () => ({
  openChatsStore: { focus: (detail: unknown) => focus(detail) },
}));
const inventoryConfig = vi.fn();
const refetchActivity = vi.fn();

vi.mock('../../contexts/NavigationContext', () => ({
  useNavigation: (
    selector: (state: { activeChat: string | null }) => unknown,
  ) => selector({ activeChat }),
}));
vi.mock('../../contexts/useShowSurface', () => ({
  useShowSurface: () => showSurface,
}));
vi.mock('../../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => () => {},
}));
vi.mock('../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Fixture Station',
}));
vi.mock('../../contexts/AgentsContext', () => ({
  useAgents: () => [
    { name: 'Release reviewer', slug: 'reviewer', engineId: 'codex' },
  ],
}));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useQueryClient: () => ({}),
}));
vi.mock('../../components/chat-dock/useSessionWorktree', () => ({
  useSessionWorktreeFacts: (threadId: string, options: object) => {
    readCopy(threadId, options);
    return { data: copies[threadId] };
  },
}));
vi.mock('../../hooks/useCatalogModelLabel', async () => {
  const { modelIdentityLabel } = await import('../../utils/modelCapabilities');
  return {
    useCatalogModelLabel: () => ({
      resolveModelLabel: (id: string) => modelIdentityLabel(id),
    }),
  };
});
vi.mock('@kontourai/station-sdk', () => {
  const mutation = () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isSuccess: false,
    isError: false,
  });
  return {
    useOrchestrationSessionActivityQuery: (threadId: string) => ({
      data: replies[threadId]
        ? { events: replies[threadId].map((event) => ({ event })) }
        : undefined,
      refetch: refetchActivity,
    }),
    useOrchestrationSessionsQuery: () => ({ data: sessions }),
    useOrchestrationSessionQuery: () => ({ data: undefined }),
    useConversationInventoryQuery: (config: unknown) => {
      inventoryConfig(config);
      return { data: inventory };
    },
    useInterruptDelegatedTaskMutation: mutation,
    useStopProviderTaskMutation: mutation,
  };
});

import { conversationConnection } from '../../components/conversation/__tests__/fixtures';
import { stationPartitionKey } from '../../connections/station-state';
import { activeChatsStore } from '../../contexts/active-chats-store';
import { backgroundTasksStore } from '../../contexts/background-tasks-store';
import { childWorkGlobalStore } from '../../contexts/child-work-global-store';
import {
  useChatBackgroundTasksLimited,
  useChatBackgroundTasksRunningCount,
} from '../../hooks/useBackgroundTasks';
import { AgentsWorkspacePane } from '../AgentsWorkspacePane';
import { latestReplyText } from '../agents/chatRollup';

const API = 'http://station.test';
const STORE_KEY = 'claude-agent:1700000000000';
const EXECUTION = 'exec-5780';
const CONVERSATION = 'conv-5780';
const OTHER_KEY = 'claude-agent:1800000000000';
const at = (second: number) =>
  new Date(Date.UTC(2026, 11, 20, 0, 0, second)).toISOString();

type Event = Parameters<typeof backgroundTasksStore.ingest>[0];
const ingest = (event: Record<string, unknown>, partition = API) =>
  backgroundTasksStore.ingest(
    { provider: 'codex', createdAt: at(1), ...event } as Event,
    partition,
  );

function tool(threadId: string, toolCallId: string, description: string) {
  ingest({
    threadId,
    method: 'tool.started',
    itemId: toolCallId,
    toolCallId,
    toolName: 'Bash',
    arguments: { description },
  });
}

function delegate(
  id: string,
  title: string,
  end?: 'turn.completed' | 'turn.aborted' | 'runtime.error',
  parentTaskId = CONVERSATION,
) {
  ingest({
    threadId: id,
    method: 'session.started',
    sessionId: id,
    metadata: { taskId: id, parentTaskId, delegationTitle: title },
  });
  if (end)
    ingest({
      threadId: id,
      method: end,
      createdAt: at(30),
      turnId: `${id}-turn`,
      ...(end === 'runtime.error' ? { message: 'Sandbox refused' } : {}),
    });
}

function BadgeProbe() {
  const count = useChatBackgroundTasksRunningCount(STORE_KEY, API);
  const limited = useChatBackgroundTasksLimited(STORE_KEY, API);
  return <output data-testid="badge">{`${count}${limited ? '+' : ''}`}</output>;
}

function openChat(
  key: string,
  ids: { conversationId: string; currentSessionId: string },
) {
  activeChatsStore.initChat(key, {
    agentSlug: 'claude-agent',
    agentName: 'Claude',
    title: key,
    conversationId: ids.conversationId,
  });
  activeChatsStore.updateChat(key, {
    currentSessionId: ids.currentSessionId,
    orchestrationProvider: 'claude',
  });
}

beforeEach(() => {
  localStorage.clear();
  backgroundTasksStore.reset();
  childWorkGlobalStore.reset();
  sessions = [];
  inventory = [];
  replies = {};
  copies = {};
  activeChat = CONVERSATION;
  openChat(STORE_KEY, {
    conversationId: CONVERSATION,
    currentSessionId: EXECUTION,
  });
});

afterEach(() => {
  cleanup();
  activeChatsStore.removeChat(STORE_KEY);
  activeChatsStore.removeChat(OTHER_KEY);
  vi.clearAllMocks();
});

test('#5780: Work counts tools while Agents lists only the delegate when the store key, session and conversation differ', () => {
  tool(EXECUTION, 'call-1', 'Run the focused tests');
  delegate('del-1', 'Audit the dependencies');
  render(
    <>
      <BadgeProbe />
      <AgentsWorkspacePane />
    </>,
  );
  expect(screen.queryByText('No subagents running')).toBeNull();
  expect(screen.queryByText('Run the focused tests')).toBeNull();
  expect(screen.getByText('Audit the dependencies')).toBeTruthy();
  expect(screen.getByTestId('badge').textContent).toBe('2');
});

test('#5780: work of an earlier execution session stays with its chat; another chat’s does not join it', () => {
  // The snapshot binds every session of the conversation to the chat.
  backgroundTasksStore.bindProviderReporter(API, 'exec-earlier', STORE_KEY);
  openChat(OTHER_KEY, {
    conversationId: 'conv-other',
    currentSessionId: 'exec-other',
  });
  tool('exec-earlier', 'call-earlier', 'Still building');
  tool('exec-other', 'call-other', 'Somebody else’s tool');
  delegate('del-other', 'Somebody else’s delegate', undefined, 'conv-other');
  render(
    <>
      <BadgeProbe />
      <AgentsWorkspacePane runningFor={STORE_KEY} />
    </>,
  );
  expect(screen.getByText('Still building')).toBeTruthy();
  expect(screen.queryByText(/Somebody else/)).toBeNull();
  expect(screen.getByTestId('badge').textContent).toBe('1');
});

test('#5780: omitted tool rows are noted for the chat whose session dropped them', () => {
  for (let index = 0; index < 101; index += 1)
    tool(EXECUTION, `call-${index}`, `Tool ${index}`);
  render(
    <>
      <BadgeProbe />
      <AgentsWorkspacePane runningFor={STORE_KEY} />
    </>,
  );
  expect(screen.getByTestId('badge').textContent).toBe('100+');
  expect(screen.getAllByRole('listitem')).toHaveLength(100);
});

const session = (
  threadId: string,
  facts: Partial<OrchestrationSessionSummary> = {},
): Partial<OrchestrationSessionSummary> => ({
  threadId,
  provider: 'codex',
  status: 'running',
  lifecycleState: 'running',
  hasActiveTurn: true,
  controlMode: 'station-owned',
  answerability: { answerable: true },
  lastEventAt: at(40),
  assignedAgentSlug: agentId('reviewer'),
  ...facts,
});

const awaitingApproval = {
  lifecycleState: 'review_pending',
  pendingReview: true,
} as const;

const pullRequest = (
  ref: string,
  checks: 'passing' | 'failing',
): ConversationPullRequestLinkObservation => ({
  provider: 'github',
  host: 'github.com',
  repository: { owner: 'acme', name: 'widgets' },
  ref,
  source: 'explicit',
  observedAt: at(40),
  status: {
    state: 'current',
    title: `Change ${ref}`,
    pullRequestState: 'OPEN',
    checks,
  },
});

const reply = (threadId: string, itemId: string, delta: string) => ({
  threadId,
  method: 'content.text-delta',
  itemId,
  delta,
});

function row(title: string) {
  const item = screen.getByText(title).closest('li');
  if (!item) throw new Error(`Missing agent row for ${title}`);
  return item;
}

test('the rollup counts children by state and puts the one waiting on the reader first', () => {
  delegate('del-run', 'Port the parser');
  delegate('del-ask', 'Publish the package');
  delegate('del-fail', 'Migrate the schema', 'runtime.error');
  delegate('del-done', 'Audit the dependencies', 'turn.completed');
  delegate('del-stop', 'Rename the module', 'turn.aborted');
  tool(EXECUTION, 'call-1', 'Run the focused tests');
  sessions = [
    session('del-run'),
    session('del-ask', awaitingApproval),
    session('del-fail', { lifecycleState: 'failed', hasActiveTurn: false }),
    session('del-done', { lifecycleState: 'idle', hasActiveTurn: false }),
    session('del-stop', { lifecycleState: 'canceled', hasActiveTurn: false }),
  ];
  replies = {
    'del-run': [
      {
        threadId: 'del-run',
        method: 'tool.started',
        turnId: 'turn-1',
        toolName: 'Read',
      },
    ],
  };
  const { container } = render(<AgentsWorkspacePane />);

  expect(row('Port the parser').textContent).toContain('Release reviewer');
  expect(screen.queryByText('Run the focused tests')).toBeNull();
  const active = screen.getByRole('button', {
    name: /Active · 2.*1 needs you/,
  });
  const finished = screen.getByRole('button', {
    name: /Finished · 3.*1 failed/,
  });
  expect(
    within(
      screen.getByRole('list', { name: 'Finished agents in this chat' }),
    ).getByText('Migrate the schema'),
  ).toBeTruthy();
  expect(within(row('Rename the module')).getByText('Canceled')).toBeTruthy();
  fireEvent.click(finished);
  expect(finished.getAttribute('aria-expanded')).toBe('false');
  expect(finished.textContent).toContain('1 failed');
  expect(screen.queryByText('Migrate the schema')).toBeNull();
  expect(active.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(finished);
  expect(screen.getByText('Migrate the schema')).toBeTruthy();
  const ask = row('Publish the package');
  expect(within(ask).getByText('Needs approval')).toBeTruthy();
  expect(within(ask).queryByText('Working')).toBeNull();
  expect(container.querySelector('li')).toBe(ask);
});

test('a delegate row names its agent, its last reply and its pull request’s checks, and opens the child', () => {
  delegate('del-done', 'Audit the dependencies', 'turn.completed');
  sessions = [
    session('del-done', {
      conversationId: 'conv-del-done',
      lifecycleState: 'idle',
      hasActiveTurn: false,
    }),
  ];
  inventory = [
    { id: 'conv-del-done', pullRequests: [pullRequest('42', 'failing')] },
    { id: 'conv-somebody', pullRequests: [pullRequest('7', 'passing')] },
  ];
  replies = {
    'del-done': [
      reply('del-done', 'text-1', 'I will read the lockfile first.'),
      reply('del-done', 'text-2', '**Two** packages '),
      reply('del-done', 'text-2', 'are outdated.\n\nDetails follow.'),
    ],
  };
  render(<AgentsWorkspacePane />);
  const done = row('Audit the dependencies');
  expect(done.textContent).toContain('Release reviewer');
  expect(within(done).getByText('Two packages are outdated.')).toBeTruthy();
  expect(within(done).queryByText(/lockfile/)).toBeNull();
  expect(within(done).getByText('#42')).toBeTruthy();
  expect(within(done).getByText('Checks failing')).toBeTruthy();
  expect(screen.queryByText('#7')).toBeNull();

  const open = within(done).getByRole('button', {
    name: /^Open Audit the dependencies.*Run finished.*Two packages are outdated/i,
  });
  fireEvent.click(open);
  expect(focus).toHaveBeenCalledWith(
    expect.objectContaining({ threadId: 'del-done', agentSlug: 'reviewer' }),
  );
  // Read from the cache the chat list keeps; the pane requests nothing.
  expect(inventoryConfig).toHaveBeenCalled();
  for (const [config] of inventoryConfig.mock.calls)
    expect(config).toMatchObject({ enabled: false });
});

test('a finished delegate whose copy holds work nobody else has says so', () => {
  delegate('del-kept', 'Write the parser', 'turn.completed');
  delegate('del-clean', 'Read the parser', 'turn.completed');
  delegate('del-idle', 'Test the parser', 'turn.completed');
  sessions = ['del-kept', 'del-clean', 'del-idle'].map((id) =>
    session(id, {
      hasActiveTurn: false,
      status: id === 'del-idle' ? 'ready' : 'closed',
      lastEventAt: at(40),
    }),
  );
  copies = {
    'del-kept': {
      preserved: { reason: 'unsaved-work', unsaved: { files: 2, commits: 1 } },
    },
    'del-clean': { settlement: { state: 'settled' } },
  };
  render(<AgentsWorkspacePane />);
  expect(
    within(row('Write the parser')).getByRole('button', {
      name: /^Open Write the parser.*2 files and 1 commit aren’t saved anywhere else/,
    }),
  ).toBeTruthy();
  expect(screen.getAllByText(/saved anywhere else/)).toHaveLength(1);
  expect(readCopy).toHaveBeenCalledWith('del-kept', { endedAt: at(40) });
  // Its Session hasn't ended, so Station hasn't looked at its copy yet.
  expect(readCopy.mock.calls.map(([id]) => id)).not.toContain('del-idle');
});

test('the commits a removed copy left are said under its agent, one press from their changes', () => {
  delegate('del-gone', 'Write the parser', 'turn.completed');
  sessions = [session('del-gone', { hasActiveTurn: false, status: 'closed' })];
  const branch = 'station/session/write-the-parser';
  copies = {
    'del-gone': {
      // An old reason is no longer true once the folder went.
      preserved: { reason: 'unsaved-work', unsaved: { files: 1, commits: 0 } },
      settlement: {
        state: 'settled',
        outcome: 'cleaned-up-without-decision',
        evidence: { branchesLeft: [{ branch, commits: 1 }] },
      },
    },
  };
  render(<AgentsWorkspacePane />);
  const item = row('Write the parser');
  // For a person; the name is there for whoever uses Git.
  const line = within(item).getByText('1 commit is on a branch of its own');
  expect(line.title).toBe(branch);
  expect(item.textContent).not.toContain(branch);
  expect(within(item).queryByText(/saved anywhere else/)).toBeNull();
  const press = within(item).getByRole('button', {
    name: 'Show changes',
  });
  // A control of its own, not one inside the row that opens the chat.
  expect(press.parentElement?.closest('button')).toBeNull();
});

test('one child stays calm: no count line, and facts nobody holds are left out', () => {
  delegate('del-1', 'Audit the dependencies', 'turn.completed');
  const { container } = render(<AgentsWorkspacePane />);
  expect(screen.getByText('Run finished')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Finished ·/ })).toBeNull();
  expect(container.querySelector('.agents-pane__result')).toBeNull();
  expect(container.querySelector('.agents-pane__pull-request')).toBeNull();
});

test('a failed delegate says why, in the words its own chat uses', () => {
  delegate('del-fail', 'Migrate the schema', 'runtime.error');
  sessions = [
    session('del-fail', {
      lifecycleState: 'failed',
      hasActiveTurn: false,
      blockedReason: 'The sandbox refused the write.',
    }),
  ];
  render(<AgentsWorkspacePane />);
  expect(
    within(row('Migrate the schema')).getByText(
      'The sandbox refused the write.',
    ),
  ).toBeTruthy();
});

test('a session list older than a delegate’s end does not still ask for the reader', () => {
  delegate('del-1', 'Publish the package', 'turn.completed');
  sessions = [session('del-1', { ...awaitingApproval, lastEventAt: at(10) })];
  const view = render(<AgentsWorkspacePane />);
  expect(screen.getByText('Run finished')).toBeTruthy();
  view.unmount();
  // A request recorded after that end is current.
  sessions = [session('del-1', { ...awaitingApproval, lastEventAt: at(50) })];
  render(<AgentsWorkspacePane />);
  expect(screen.getByText('Needs approval')).toBeTruthy();
});

test('fifty children keep the ones to act on ahead of the finished ones', () => {
  for (let index = 0; index < 48; index += 1)
    delegate(`del-${index}`, `Finished work ${index}`, 'turn.completed');
  delegate('del-ask-1', 'Approve the release');
  delegate('del-ask-2', 'Answer the question');
  sessions = [
    session('del-ask-1', awaitingApproval),
    session('del-ask-2', {
      lifecycleState: 'needs_input',
      transitionReason: 'input_requested',
    }),
  ];
  const { container } = render(<AgentsWorkspacePane />);
  expect(
    screen.getByRole('button', { name: /Active · 2.*2 need you/ }),
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: /Finished · 48/ })).toBeTruthy();
  const rows = [...container.querySelectorAll('li')];
  expect(rows).toHaveLength(5);
  fireEvent.click(screen.getByRole('button', { name: '45 older results' }));
  expect(container.querySelectorAll('li')).toHaveLength(50);
  expect(rows[0]?.textContent).toContain('Needs approval');
  expect(rows[1]?.textContent).toContain('Question');
});

test('#5780: a peer chat’s sheet, outside its conversation, shows that peer’s work and not this host’s', () => {
  const peer = conversationConnection('relay');
  // The phone sheets mount the pane without the conversation's provider.
  activeChatsStore.initChat(OTHER_KEY, {
    agentSlug: 'claude-agent',
    agentName: 'Claude',
    title: 'Peer chat',
    conversationId: 'conv-peer',
    stationBinding: peer.binding,
  });
  activeChatsStore.updateChat(
    OTHER_KEY,
    { currentSessionId: 'exec-peer', orchestrationProvider: 'claude' },
    peer,
  );
  const started = (toolCallId: string, description: string) => ({
    threadId: 'exec-peer',
    method: 'tool.started',
    itemId: toolCallId,
    toolCallId,
    toolName: 'Bash',
    arguments: { description },
  });
  ingest(started('call-peer', 'Build on the peer'), stationPartitionKey(peer));
  ingest(started('call-host', 'Build on this host'));
  render(<AgentsWorkspacePane station={peer} runningFor="conv-peer" />);
  expect(screen.getByText('Build on the peer')).toBeTruthy();
  expect(screen.queryByText('Build on this host')).toBeNull();
});

test('a delegate that ends while the pane is open is read once more, until its end is held', () => {
  delegate('del-1', 'Audit the dependencies');
  // What the last poll before the end returned.
  const midTurn = reply('del-1', 'text-1', 'Still reading.');
  replies = { 'del-1': [midTurn] };
  const view = render(<AgentsWorkspacePane />);
  expect(refetchActivity).not.toHaveBeenCalled();
  act(() =>
    ingest({
      threadId: 'del-1',
      method: 'turn.completed',
      createdAt: at(30),
      turnId: 'del-1-turn',
    }),
  );
  expect(screen.getByText('Run finished')).toBeTruthy();
  expect(refetchActivity).toHaveBeenCalledTimes(1);
  view.unmount();

  // Once the end is held, opening the pane again asks for nothing more.
  replies = {
    'del-1': [midTurn, { threadId: 'del-1', method: 'turn.completed' }],
  };
  render(<AgentsWorkspacePane />);
  expect(refetchActivity).toHaveBeenCalledTimes(1);
});

test('the last reply is the latest turn’s own message', () => {
  const event = (fields: Record<string, unknown>) =>
    ({ threadId: 'd', createdAt: at(1), ...fields }) as unknown as Parameters<
      typeof latestReplyText
    >[0][number];
  const text = (turnId: string, delta: string, itemId?: string) =>
    event({ method: 'content.text-delta', turnId, delta, itemId });
  // An engine that names no item: only the unbroken run is one message.
  expect(
    latestReplyText(
      [
        text('t1', 'I will look first.'),
        event({ method: 'tool.started', turnId: 't1', toolName: 'Read' }),
        text('t1', 'All '),
        text('t1', 'good.'),
      ],
      'd',
    ),
  ).toBe('All good.');
  // A long reply arrives as its tail only; the turn's end holds the opening.
  const ended = (outputText: string) =>
    event({ method: 'turn.completed', turnId: 't1', outputText });
  expect(
    latestReplyText(
      [
        text('t1', '26 of the work', 'i1'),
        ended('Plan ready. Part 26 of the work'),
      ],
      'd',
    ),
  ).toBe('Plan ready. Part 26 of the work');
  // With an earlier message in the read, the last one is known to be whole.
  expect(
    latestReplyText(
      [
        text('t1', 'I will look first.', 'i1'),
        text('t1', 'All good.', 'i2'),
        ended('I will look first.\n\nAll good.'),
      ],
      'd',
    ),
  ).toBe('All good.');
  // A newer turn that reported only its output outranks older text.
  expect(
    latestReplyText(
      [
        text('t1', 'Old answer', 'i1'),
        event({
          method: 'turn.completed',
          turnId: 't2',
          outputText: 'New answer',
        }),
      ],
      'd',
    ),
  ).toBe('New answer');
});

test('restoring the old all scope shows only this chat’s agents, even after a chat switch', () => {
  localStorage.setItem('station.agents-pane.scope', 'all');
  localStorage.setItem(
    'station.agents-pane.collapsed-chats',
    JSON.stringify([STORE_KEY]),
  );
  delegate('mine', 'Check downloads');
  delegate('other', 'Repair storage', undefined, OTHER_KEY);
  tool(EXECUTION, 'read-file', 'Read package');
  const { rerender } = render(<AgentsWorkspacePane />);
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(row('Check downloads').textContent).toContain('Delegated chat');
  expect(screen.queryByText('Read package')).toBeNull();
  expect(screen.queryByText('Repair storage')).toBeNull();
  activeChat = OTHER_KEY;
  rerender(<AgentsWorkspacePane />);
  expect(screen.getByText('Repair storage')).toBeTruthy();
  expect(screen.queryByText('Check downloads')).toBeNull();
  activeChat = null;
  rerender(<AgentsWorkspacePane />);
  expect(screen.queryByText('Repair storage')).toBeNull();
  expect(screen.getByText(/open a chat/i)).toBeTruthy();
});

test('the pane keeps an active descendant beside its finished parent and promotes the waiting family', () => {
  delegate('other', 'Review wording');
  delegate('root', 'Download maps', 'turn.completed');
  delegate('nested', 'Set the limit', undefined, 'root');
  sessions = [
    session('other'),
    session('root', { lifecycleState: 'idle', hasActiveTurn: false }),
    session('nested', awaitingApproval),
  ];
  const { container } = render(<AgentsWorkspacePane />);
  const rows = [...container.querySelectorAll('li')];
  expect(rows.indexOf(row('Download maps'))).toBe(0);
  expect(rows.indexOf(row('Set the limit'))).toBe(1);
  expect(row('Set the limit').textContent).toMatch(
    /waiting for you|needs approval/i,
  );
  expect(rows.indexOf(row('Review wording'))).toBe(2);
  expect(screen.getAllByText('Download maps')).toHaveLength(1);
});

test('a failure older than the preview stays counted and appears below the newest results', () => {
  delegate('error', 'Read tiles', 'runtime.error');
  for (let index = 1; index <= 3; index++) {
    const threadId = `recent-${index}`;
    delegate(threadId, `Recent ${index}`);
    ingest({
      threadId,
      method: 'turn.completed',
      createdAt: at(40 + index),
      turnId: `${threadId}-turn`,
    });
  }
  render(<AgentsWorkspacePane />);
  expect(
    screen.getByRole('button', { name: /Finished · 4.*1 failed/ }),
  ).toBeTruthy();
  expect(screen.queryByText('Read tiles')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '1 older result' }));
  expect(screen.getAllByRole('listitem').at(-1)?.textContent).toContain(
    'Read tiles',
  );
});

test('three newest results are visible and older results expand without changing the active chat', () => {
  for (let index = 1; index <= 7; index++) {
    const threadId = 'child-' + index;
    delegate(threadId, 'Task ' + index);
    ingest({
      threadId,
      method: 'turn.completed',
      createdAt: at(index + 1),
      turnId: threadId + '-turn',
    });
    replies[threadId] = [reply(threadId, 'result', 'Result ' + index)];
  }
  const { container, rerender } = render(<AgentsWorkspacePane />);
  expect(
    [...container.querySelectorAll('li strong')]
      .map((el) => el.textContent)
      .filter((v) => v?.startsWith('Task ')),
  ).toEqual(['Task 7', 'Task 6', 'Task 5']);
  expect(screen.queryByText('Result 4')).toBeNull();
  expect(screen.getByText('Result 7')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /4 older results/i }));
  expect(screen.getByText('Result 1')).toBeTruthy();
  expect(showSurface).not.toHaveBeenCalled();
  activeChat = OTHER_KEY;
  rerender(<AgentsWorkspacePane />);
  expect(screen.queryByText('Result 1')).toBeNull();
});
