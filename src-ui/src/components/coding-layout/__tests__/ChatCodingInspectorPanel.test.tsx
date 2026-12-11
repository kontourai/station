// @vitest-environment jsdom

import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import type { ApiRequestScope } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { setShowEstimatedCosts } from '../../../lib/cost-formatting';
import {
  ChatTurnPatchContext,
  type ChatTurnPatchTarget,
} from '../../chat/ChatTurnPatchContext';
import { TurnChanges } from '../../chat/TurnChanges';
import {
  ChatInspectorPanel,
  type ChatInspectorTab,
} from '../ChatCodingInspectorPanel';

const scope = {
  apiBase: 'https://station.example',
  authorityKey: 'owner',
  isCurrent: () => true,
} satisfies ApiRequestScope & { isCurrent: () => boolean };
const account = vi.hoisted((): { windows: EngineAccountUsageWindow[] } => ({
  windows: [],
}));
const onOpen = vi.fn();
const onOpenModel = vi.fn();

vi.mock('../../chat/CheckpointRestoreButton', () => ({
  CheckpointRestoreButton: () => null,
}));
vi.mock('../DiffPanel', () => ({
  DiffPanel: () => <p>Working tree</p>,
  ObservedDiffPanel: ({ diff }: { diff: string }) => <pre>{diff}</pre>,
}));
vi.mock('@kontourai/station-sdk/client/checkpoint-restore', () => ({
  readCheckpointTurnDiff: async (
    _apiBase: string,
    session: string,
    turn: string,
  ) =>
    new Map([
      ['old:first', '+First patch'],
      ['current:second', '+Second patch'],
    ]).get(`${session}:${turn}`),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.example' }),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'https://station.example',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({
    data: {
      activeProfileRef: 'personal',
      accounts: [{ ref: 'personal', label: 'Personal Max' }],
    },
  }),
  useEngineAccountUsageQuery: () => ({
    data: {
      status: 'ok',
      windows: account.windows,
    },
  }),
}));
vi.mock('@kontourai/station-sdk/conversation-pull-request-links', () => ({
  getConversationPullRequestLinks: async () => ({
    links: [
      {
        provider: 'github',
        host: 'github.com',
        repository: { owner: 'org', name: 'project' },
        ref: '57',
        status: {
          state: 'current',
          pullRequestState: 'OPEN',
          checks: 'failing',
          title: 'Build docs',
        },
      },
    ],
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({
    data: [{ id: 'parallel-worktree', enabled: true }],
  }),
  useConversationUsageTreeQuery: () => ({
    data: {
      total: {
        tokens: { totalTokens: 1590, complete: true },
        cost: {
          complete: true,
          reportedCost: [{ currency: 'USD', amount: 0.25 }],
          estimatedCost: [{ currency: 'EUR', amount: 0.58 }],
        },
        partialReasons: [],
      },
    },
  }),
  fetchOrchestrationConversationEventWindow: async (id: string) => ({
    events: [
      {
        sequence: 1,
        event: {
          method: 'session.configured',
          threadId: 'old',
          eventId: 'one',
          model: 'Haiku',
        },
      },
      {
        sequence: 2,
        event: {
          method: 'session.configured',
          threadId: 'old',
          eventId: 'two',
          model: 'Sonnet',
        },
      },
      {
        sequence: 3,
        event: {
          method: 'child-work.updated',
          threadId: 'current',
          provider: 'codex',
          eventId: 'three',
          delta: {
            kind: 'upsert',
            item: {
              producer: 'engine-subagent',
              reporterThreadId: 'current',
              childId: 'reviewer',
              status: 'running',
              parent: { turnId: 'review-turn' },
              title: 'Reviewer',
            },
          },
        },
      },
    ].filter(
      ({ event }) => id !== 'empty' || event.method !== 'child-work.updated',
    ),
    sessionLineage: [
      { sessionId: 'old' },
      { sessionId: 'current', agentDisplayName: 'Release agent' },
    ],
    handoffs: [
      {
        sessionId: 'current',
        targetAgentId: 'release',
        targetModelId: 'GPT-5',
      },
    ],
  }),
}));

function Panel({ conversationId }: { conversationId: string }) {
  const [tab, setTab] = useState<ChatInspectorTab>('details');
  const [patch, setPatch] = useState<ChatTurnPatchTarget>();
  return (
    <ChatTurnPatchContext.Provider
      value={(target) => {
        setPatch(target);
        setTab('changes');
      }}
    >
      <article aria-label="First answer">
        <TurnChanges sessionId="old" turnId="first" hasChanges />
      </article>
      <article aria-label="Second answer">
        <TurnChanges sessionId="current" turnId="second" hasChanges />
      </article>
      <ChatInspectorPanel
        chatWorkspace
        patch={patch}
        id="chat"
        inline
        anchorRef={{ current: null }}
        onClose={() => {}}
        tab={tab}
        onSelect={setTab}
        onClearPatch={() => {}}
        project={null}
        data={{
          conversationId,
          apiBase: scope.apiBase,
          requestScope: scope,
          accountScope: scope,
          connectionId: 'codex',
          agent: 'Coder agent',
          engine: 'codex',
          model: 'GPT-5',
          effort: 'High',
          where: 'Anderson',
          since: '2026-12-09T11:31:00Z',
          toolServers: [
            { name: 'Linear', state: 'needs-auth', scope: 'engine-config' },
          ],
          onOpenModel,
          lineage: {
            parent: 'parent',
            children: ['child'],
            inventory: new Map([
              ['parent', { title: 'Transcript polish' }],
              ['child', { title: 'Review the fold' }],
            ]),
            onOpen,
          },
        }}
        details={{
          workspace: { projectName: 'Station', directory: null },
          gitStatus: null,
          status: null,
          backgroundTasksRunning: 0,
          pendingMessages: 0,
          conversationId,
          details: { approvals: 'Ask first' },
        }}
      />
    </ChatTurnPatchContext.Provider>
  );
}

function mount(conversationId = 'conv') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Panel conversationId={conversationId} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  account.windows = [
    {
      id: 'five-hour',
      label: 'Five hours',
      scope: 'account',
      usedPercent: 92,
      durationSeconds: 18000,
    },
    { id: 'seven-day', label: 'Weekly', scope: 'account', usedPercent: 38 },
  ];
  localStorage.clear();
  setShowEstimatedCosts(true);
  vi.clearAllMocks();
});

test('Details shows the active execution, lineage, child-inclusive usage, provider limit and checks', async () => {
  mount();
  const running = within(screen.getByRole('region', { name: 'Now running' }));
  for (const fact of [
    'Coder agent',
    'Codex',
    'GPT-5',
    'High',
    'Anderson',
    'Ask first',
    'Since',
  ]) {
    expect(running.getByText(fact)).toBeTruthy();
  }
  const lineage = within(screen.getByRole('region', { name: 'Lineage' }));
  expect(await lineage.findByText('Haiku → Sonnet')).toBeTruthy();
  expect(
    lineage.getByText('Release agent · GPT-5 · Model or agent switched'),
  ).toBeTruthy();
  expect(lineage.getByText('Reviewer · Subagent')).toBeTruthy();
  fireEvent.click(lineage.getByRole('button', { name: 'Transcript polish' }));
  fireEvent.click(lineage.getByRole('button', { name: 'Review the fold' }));
  expect(onOpen.mock.calls).toEqual([['parent'], ['child']]);
  const usage = within(screen.getByRole('region', { name: 'Usage' }));
  expect(usage.getByText('1,590')).toBeTruthy();
  expect(usage.getByText('$0.25 reported · €0.58 est.')).toBeTruthy();
  try {
    act(() => setShowEstimatedCosts(false));
    expect(usage.getByText('$0.25 reported', { exact: true })).toBeTruthy();
    expect(usage.queryByText(/€0\.58/)).toBeNull();
  } finally {
    act(() => setShowEstimatedCosts(true));
  }
  expect(usage.getByText('62% week left')).toBeTruthy();
  const checks = within(screen.getByRole('region', { name: 'Checks' }));
  expect(
    await checks.findByText(
      '#57 Build docs · org/project · Open, checks failing',
    ),
  ).toBeTruthy();
});

test('the inspector switches between chat-owned tabs, including Setup and Delegated', async () => {
  mount();
  expect(
    screen.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected'),
  ).toBe('true');
  fireEvent.click(screen.getByRole('tab', { name: 'Setup' }));
  const setup = within(screen.getByRole('tabpanel', { name: 'Setup' }));
  expect(setup.getByText('Personal Max')).toBeTruthy();
  expect(setup.getByText('Linear')).toBeTruthy();
  fireEvent.click(setup.getByRole('button', { name: 'Change model' }));
  expect(onOpenModel).toHaveBeenCalledOnce();
  for (const tab of ['Changes', 'Files', 'Terminal']) {
    fireEvent.click(screen.getByRole('tab', { name: tab }));
    const panel = within(screen.getByRole('tabpanel', { name: tab }));
    expect(panel.getByText('This chat has no project folder')).toBeTruthy();
  }
  fireEvent.click(screen.getByRole('tab', { name: 'Delegated' }));
  expect(
    await within(
      screen.getByRole('tabpanel', { name: 'Delegated' }),
    ).findByText('Reviewer'),
  ).toBeTruthy();
});

test('section visibility and order survive closing and reopening the inspector', () => {
  const first = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Lineage' }));
  fireEvent.click(screen.getByRole('button', { name: 'Move Checks up' }));
  first.unmount();
  mount();
  expect(
    screen
      .getAllByRole('region')
      .map((region) => region.getAttribute('aria-label')),
  ).toEqual(['Now running', 'Checks', 'Usage']);
});

test('the empty Delegated tab explains which work will appear', async () => {
  mount('empty');
  fireEvent.click(screen.getByRole('tab', { name: 'Delegated' }));
  const panel = within(screen.getByRole('tabpanel', { name: 'Delegated' }));
  expect(await panel.findByText('Nothing here yet')).toBeTruthy();
  expect(
    panel.getByText('Work this chat delegates to other agents appears here.'),
  ).toBeTruthy();
});

test('a transcript link opens the selected turn patch in the Changes tab', async () => {
  mount();
  for (const [answer, patch] of [
    ['First answer', '+First patch'],
    ['Second answer', '+Second patch'],
  ]) {
    fireEvent.click(
      within(screen.getByRole('article', { name: answer })).getByRole(
        'button',
        { name: 'Open turn patch' },
      ),
    );
    const changes = within(screen.getByRole('tabpanel', { name: 'Changes' }));
    expect(await changes.findByText(patch)).toBeTruthy();
  }
});

test('Details omits the weekly row for five-hour and Opus-only limits', () => {
  account.windows = [
    account.windows[0],
    {
      id: 'seven_day_opus',
      label: 'Weekly · Opus',
      durationSeconds: 604800,
      usedPercent: 20,
    },
  ];
  mount();
  const usage = within(screen.getByRole('region', { name: 'Usage' }));
  expect(usage.getByText('Tokens with children')).toBeTruthy();
  expect(usage.queryByText('Weekly limit')).toBeNull();
});
