// @vitest-environment jsdom

import type { EngineAccountUsageWindow } from '@kontourai/station-contracts/engine-accounts';
import type { SessionGoalRead } from '@kontourai/station-contracts/session-goal';
import { type ApiRequestScope, getJson } from '@kontourai/station-sdk';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ModelNameContext } from '../../../contexts/ModelNameContext';
import { setShowEstimatedCosts } from '../../../lib/cost-formatting';
import { modelIdentityLabel } from '../../../utils/modelCapabilities';
import {
  ChatTurnPatchContext,
  type ChatTurnPatchTarget,
} from '../../chat/ChatTurnPatchContext';
import { TurnChanges } from '../../chat/TurnChanges';
import { ChatDetailsSetup } from '../../chat-dock/ChatDetailsSetup';
import type { SessionContextCardProps } from '../../chat-dock/SessionContextCard';
import {
  ChatInspectorPanel,
  type ChatInspectorTab,
} from '../ChatCodingInspectorPanel';
import {
  ChatDetailsCustomize,
  ChatDetailsNow,
  ChatDetailsOverview,
  ChatDetailsUsageMore,
} from '../ChatDetailsInspectorBlocks';
import type { ChatInspectorData } from '../ChatInspectorDetails';

// Setup's links navigate inside the app.
vi.mock('../../../contexts/NavigationContext', async (load) => ({
  ...(await load<typeof import('../../../contexts/NavigationContext')>()),
  useNavigation: () => ({ navigate: vi.fn() }),
}));

const models = [{ id: 'gpt-5', name: 'GPT-5' }];
/** The chat's folder was removed (a deleted separate copy). */
const folder = { missing: false };
const modelName = (id: string | null | undefined) =>
  modelIdentityLabel(id, models);

const scope = {
  apiBase: 'https://station.example',
  authorityKey: 'owner',
  isCurrent: () => true,
} satisfies ApiRequestScope & { isCurrent: () => boolean };
const account = vi.hoisted(
  (): {
    windows: EngineAccountUsageWindow[];
    failed?: boolean;
    signedOut?: boolean;
    treeFailed?: boolean;
  } => ({
    windows: [],
  }),
);
const desktop = vi.hoisted(() => ({ enabled: false, invoke: vi.fn() }));
vi.mock('../../../platform/PlatformProfileContext', async (original) => ({
  ...(await original<
    typeof import('../../../platform/PlatformProfileContext')
  >()),
  usePlatformProfile: () => ({
    isDesktop: desktop.enabled,
    isTauri: desktop.enabled,
  }),
}));
vi.mock('../../../platform/native/tauriInvoke', () => ({
  invokeTauri: desktop.invoke,
}));
vi.mock('../FileTreePanel', () => ({
  FileTreePanel: ({ workingDir }: { workingDir: string }) => (
    <p>Browsing {workingDir}</p>
  ),
}));
const onOpen = vi.fn();
const onOpenModel = vi.fn();
const textDiff = [
  'diff --git a/a.ts b/a.ts',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1 +1,2 @@',
  '-before',
  '+after',
  '+added',
].join('\n');
let checkoutDiff: string | undefined;

const goal: SessionGoalRead = {
  state: 'available',
  capability: {
    implementation: 'engine',
    operations: ['read', 'set', 'clear'],
    maxObjectiveChars: 4000,
    tokenBudget: 'enforced-by-implementation',
    completion: 'implementation-reported',
    saveState: 'paused',
  },
  goal: {
    objective: 'Ship the release',
    status: 'budget-limited',
    tokensUsed: 64000,
    tokenBudget: 200000,
  },
};

vi.mock('@kontourai/station-sdk/session-goals', () => ({
  useSessionGoalQuery: () => ({ data: goal }),
  useSessionGoalMutation: () => ({ isPending: false }),
}));

vi.mock('../../chat/CheckpointRestoreButton', () => ({
  CheckpointRestoreButton: () => null,
}));
vi.mock('../DiffPanel', async (original) => ({
  ...(await original<typeof import('../DiffPanel')>()),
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
      engine: 'codex',
      activeProfileRef: 'personal',
      accounts: [
        {
          ref: 'personal',
          label: 'Personal Max',
          authState: account.signedOut ? 'unauthenticated' : 'authenticated',
        },
      ],
    },
  }),
  useEngineAccountUsageQuery: () => ({
    isError: account.failed,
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
          url: 'https://github.com/org/project/pull/57',
          changedFiles: 2,
          additions: 59,
          deletions: 3,
        },
      },
      {
        provider: 'gitlab',
        host: 'gitlab.com',
        repository: { owner: 'org', name: 'project' },
        ref: '42',
        status: {
          state: 'current',
          pullRequestState: 'OPEN',
          checks: 'pending',
          title: 'Update docs',
          url: 'https://gitlab.com/org/project/-/merge_requests/42',
        },
      },
      {
        provider: 'gitlab',
        host: 'gitlab.example',
        repository: { owner: 'org', name: 'infra' },
        ref: '43',
        status: {
          state: 'current',
          pullRequestState: 'MERGED',
          checks: 'failing',
          title: 'Deploy',
          url: 'https://gitlab.example/org/infra/-/merge_requests/43',
        },
      },
    ],
  }),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  getJson: vi.fn(),
  useFeaturePreviewsQuery: () => ({
    data: [
      { id: 'parallel-worktree', enabled: true },
      { id: 'session-goals', enabled: true },
    ],
  }),
  useCodingDiffQuery: (location?: {
    projectSlug: string;
    workingDir: string;
  }) => ({
    data:
      location?.projectSlug === 'station' &&
      location.workingDir === '/repo/station'
        ? checkoutDiff
        : undefined,
  }),
  useConversationUsageTreeQuery: () => ({
    isError: account.treeFailed,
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
          model: 'claude-haiku-4-5',
        },
      },
      {
        sequence: 2,
        event: {
          method: 'session.configured',
          threadId: 'old',
          eventId: 'two',
          model: 'claude-sonnet-5-6',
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
    currentSessionId: 'current',
    sessionLineage: [
      { sessionId: 'old', provider: 'codex', agentDisplayName: 'Original' },
      { sessionId: 'unknown' },
      { sessionId: 'middle', provider: 'claude', agentDisplayName: 'Reviewer' },
      {
        sessionId: 'current',
        provider: 'codex',
        agentDisplayName: 'Release agent',
      },
    ],
    handoffs: [
      {
        sessionId: 'current',
        targetAgentId: 'release',
        targetModelId: 'gpt-5',
      },
    ],
  }),
}));

function Panel({
  conversationId,
  provider,
  inProject,
  changes,
}: {
  conversationId: string;
  provider: 'claude' | 'codex';
  inProject: boolean;
  changes: string[];
}) {
  const [tab, setTab] = useState<ChatInspectorTab>('details');
  const [patch, setPatch] = useState<ChatTurnPatchTarget>();
  const data: ChatInspectorData = {
    conversationId,
    apiBase: scope.apiBase,
    requestScope: scope,
    accountScope: scope,
    connectionId: 'codex',
    agent: 'Coder agent',
    engine: provider === 'codex' ? 'Codex' : 'Claude Code',
    provider,
    model: modelName('gpt-5'),
    modelId: 'gpt-5',
    effort: 'High',
    where: 'Studio',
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
  };
  const card: SessionContextCardProps = {
    workspace: { projectName: 'Station', directory: '/repo/station' },
    gitStatus: folder.missing
      ? { isRepo: false, folderMissing: true }
      : {
          isRepo: true,
          branch: 'release',
          changes,
          staged: 0,
          unstaged: changes.length,
          untracked: 0,
          lastCommit: null,
          ahead: 0,
          behind: 0,
        },
    backgroundTasksRunning: 0,
    conversationId,
    details: {
      redesigned: true,
      approvals: 'Ask first',
      goalSessionId: 'current',
    },
  } as SessionContextCardProps;
  const checkout = inProject
    ? { projectSlug: 'station', workingDir: '/repo/station' }
    : undefined;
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
        project={
          inProject ? { slug: 'station', workingDir: '/repo/station' } : null
        }
        details={{
          ...card,
          details: {
            ...card.details,
            // The blocks ChatDock mounts in Details' one scroll.
            now: (
              <ChatDetailsNow
                data={data}
                details={card}
                checkout={checkout}
                onOpenChanges={() => setTab('changes')}
                onOpenFiles={() => setTab('files')}
              />
            ),
            overview: (
              <ChatDetailsOverview
                data={data}
                details={card}
                checkout={checkout}
                onOpenUsage={() => {}}
                onOpenChanges={() => setTab('changes')}
                onOpenFiles={() => setTab('files')}
              />
            ),
            usageMore: <ChatDetailsUsageMore data={data} details={card} />,
            setup: (
              <ChatDetailsSetup
                agent={data.agent}
                engine={data.engine}
                model={data.model}
                modelId={data.modelId}
                effort={data.effort}
                showNewSession={false}
                onOpenModel={onOpenModel}
                workingDir={card.workspace?.directory}
                folderName={card.workspace?.projectName}
                branch="release"
                sessionId="current"
                provider={provider}
                conversationCanMutate
                toolServers={data.toolServers}
              />
            ),
            customize: <ChatDetailsCustomize />,
          },
        }}
      />
    </ChatTurnPatchContext.Provider>
  );
}

function mount(
  conversationId = 'conv',
  provider: 'claude' | 'codex' = 'codex',
  inProject = false,
  changes = ['a.ts', 'b.ts'],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ModelNameContext.Provider value={modelName}>
        <Panel
          conversationId={conversationId}
          provider={provider}
          inProject={inProject}
          changes={changes}
        />
      </ModelNameContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  desktop.enabled = false;
  desktop.invoke.mockReset();
  account.failed = false;
  account.signedOut = false;
  account.treeFailed = false;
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
  checkoutDiff = textDiff;
  setShowEstimatedCosts(true);
  vi.clearAllMocks();
  vi.mocked(getJson).mockImplementation(async (url) =>
    Response.json({
      success: true,
      // Work's scheduled runs read the chat's agent schedule.
      data: String(url).includes('/api/orchestration/agent-schedule/')
        ? { wakeUps: [], jobProposals: [], jobs: [] }
        : { isRepo: true, projectBase: null },
    }),
  );
});

/** Details opens short: a section's blocks mount once it is unfolded. */
function unfold(section: 'Setup' | 'Usage' | 'Work') {
  const toggle = screen.getByRole('button', { name: section });
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle);
}

/** Usage's own block, inside Details' Usage section of the same name. */
function usageBlock() {
  unfold('Usage');
  return within(screen.getAllByRole('region', { name: 'Usage' }).at(-1)!);
}

test('Details reads the compared base from the inspector checkout on its Station', async () => {
  vi.mocked(getJson).mockResolvedValue(
    Response.json({
      success: true,
      data: {
        isRepo: true,
        projectBase: { ref: 'refs/remotes/origin/main', ahead: 2, behind: 0 },
      },
    }),
  );
  mount('conv', 'codex', true);
  expect(await screen.findByText('origin/main · ↑2 ↓0')).toBeTruthy();
  expect(getJson).toHaveBeenCalledWith(
    'https://station.example/api/coding/git/status?projectSlug=station&path=%2Frepo%2Fstation&compareProjectBase=1',
    expect.objectContaining({ requestScope: scope }),
  );
});

test('a chat whose folder is gone says so where its branch stood, and offers no changed files', () => {
  folder.missing = true;
  try {
    mount('conv', 'codex', true);
    const running = within(screen.getByRole('region', { name: 'Now running' }));
    expect(running.getByText('This chat’s folder is gone')).toBeTruthy();
    expect(running.queryByRole('button', { name: /changed file/ })).toBeNull();
  } finally {
    folder.missing = false;
  }
});

test('the compared base shows only with a value: no Unavailable row and no Retry to press', async () => {
  vi.mocked(getJson).mockRejectedValue(new Error('Couldn’t read Project base'));
  mount('conv', 'codex', true);
  await waitFor(() => expect(getJson).toHaveBeenCalled());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(screen.queryByText('Unavailable')).toBeNull();
  expect(screen.queryByText(/↑\d+ ↓\d+/)).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Retry base comparison' }),
  ).toBeNull();
  // The changed files are a row that opens Changes.
  expect(
    screen.getByRole('button', { name: '2 changed files · +2 −1' }),
  ).toBeTruthy();
});

test('Details shows the active execution, lineage, child-inclusive usage, provider limit and checks', async () => {
  mount('conv', 'codex', true);
  const running = within(screen.getByRole('region', { name: 'Now running' }));
  // The glance names the engine, model and effort; the agent, its Station
  // and approvals are Setup's, where they can be changed (owner, 2026-12-23).
  for (const fact of ['Codex', 'GPT-5', 'High']) {
    expect(running.getByText(fact)).toBeTruthy();
  }
  for (const fact of ['Coder agent · Studio', 'Approvals: ask first']) {
    expect(running.queryByText(fact)).toBeNull();
  }
  expect(
    running.getByRole('button', { name: '2 changed files · +2 −1' }),
  ).toBeTruthy();
  expect(running.getByText('GPT-5').title).toBe('gpt-5');
  unfold('Work');
  const lineage = within(
    screen.getByRole('region', { name: 'Where it came from' }),
  );
  expect(
    (await lineage.findByText('Claude Haiku 4.5 → Claude Sonnet 5.6')).title,
  ).toBe('claude-haiku-4-5 → claude-sonnet-5-6');
  // Delegated work and engine history are listed once, elsewhere.
  expect(lineage.queryByText('Reviewer · Subagent')).toBeNull();
  expect(lineage.queryByText('Release agent · GPT-5')).toBeNull();
  expect(
    await within(screen.getByRole('region', { name: 'Delegated' })).findByText(
      'Reviewer',
    ),
  ).toBeTruthy();
  fireEvent.click(lineage.getByRole('button', { name: 'Transcript polish' }));
  fireEvent.click(lineage.getByRole('button', { name: 'Review the fold' }));
  expect(onOpen.mock.calls).toEqual([['parent'], ['child']]);
  const usage = usageBlock();
  expect(usage.getByText('1,590')).toBeTruthy();
  expect(usage.getByText('$0.25 reported · €0.58 est.')).toBeTruthy();
  try {
    act(() => setShowEstimatedCosts(false));
    expect(usage.getByText('$0.25 reported', { exact: true })).toBeTruthy();
    expect(usage.queryByText(/€0\.58/)).toBeNull();
  } finally {
    act(() => setShowEstimatedCosts(true));
  }
  expect(usage.getByText('Codex · Personal Max')).toBeTruthy();
  expect(usage.getByText('62% left')).toBeTruthy();
  expect(
    usage
      .getByRole('meter', {
        name: 'Weekly limit: 62% left',
      })
      .getAttribute('value'),
  ).toBe('62');
  const checks = within(await screen.findByRole('region', { name: 'Checks' }));
  expect(await checks.findByText('Build docs')).toBeTruthy();
  expect(checks.getByText('Open · CI failing')).toBeTruthy();
  expect(checks.getByText('Open · CI pending')).toBeTruthy();
  expect(
    checks
      .getByRole('link', { name: /^Open merge request !42/ })
      .getAttribute('href'),
  ).toBe('https://gitlab.com/org/project/-/merge_requests/42');
  expect(checks.getByText('!42')).toBeTruthy();
  expect(checks.queryByText('Deploy')).toBeNull();
  fireEvent.click(checks.getByRole('button', { name: 'Show 1 more' }));
  expect(checks.getByText('Merged')).toBeTruthy();
  fireEvent.click(checks.getByRole('button', { name: 'Show fewer' }));
  expect(checks.queryByText('Deploy')).toBeNull();
  expect(checks.getByText(/2 files \+59 −3/)).toBeTruthy();
  expect(
    checks
      .getByRole('link', { name: /^Open pull request #57/ })
      .getAttribute('href'),
  ).toBe('https://github.com/org/project/pull/57');
});

function openSections() {
  fireEvent.click(screen.getByRole('button', { name: /^Chat inspector, / }));
  return within(screen.getByRole('menu', { name: /^Chat inspector/ }));
}

function selectSection(value: string) {
  const picker = openSections();
  fireEvent.click(
    picker.getByRole('menuitemradio', {
      name: new RegExp(`^${value}\\b`, 'i'),
    }),
  );
}

test('the inspector picker holds Details, Files, Changes and Terminal; Setup and Delegated live in Details', async () => {
  mount('conv', 'claude');
  const picker = openSections();
  expect(
    picker.getAllByRole('menuitemradio').map((item) => item.textContent),
  ).toEqual(['Details', 'Files', 'Changes (2)', 'Terminal']);
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(
    picker.getByRole('menuitemradio', { name: 'Details', checked: true }),
  ).toBeTruthy();
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: 'Escape',
  });
  unfold('Setup');
  const setup = within(
    screen.getByRole('button', { name: 'Setup' }).closest('section')!,
  );
  expect(setup.getByText('GPT-5').title).toBe('gpt-5');
  expect(setup.getByText('Linear')).toBeTruthy();
  expect(setup.getByText('Station · release')).toBeTruthy();
  expect(setup.queryByRole('region', { name: 'Session goal' })).toBeNull();
  fireEvent.click(setup.getByRole('button', { name: 'Change model' }));
  expect(onOpenModel).toHaveBeenCalledOnce();
  for (const tab of ['Changes', 'Files', 'Terminal']) {
    selectSection(tab.toLowerCase());
    const panel = within(screen.getByRole('region', { name: tab }));
    expect(panel.getByText('This chat has no project folder')).toBeTruthy();
  }
  selectSection('details');
  unfold('Work');
  expect(
    await within(screen.getByRole('region', { name: 'Delegated' })).findByText(
      'Reviewer',
    ),
  ).toBeTruthy();
});

test('Details’ section choices survive closing and reopening the inspector', () => {
  const first = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Where it came from' }));
  first.unmount();
  mount();
  unfold('Work');
  expect(
    screen.queryByRole('region', { name: 'Where it came from' }),
  ).toBeNull();
  expect(screen.getByRole('region', { name: 'Checks' })).toBeTruthy();
});

test('the empty Delegated section explains which work will appear', async () => {
  mount('empty');
  unfold('Work');
  const panel = within(screen.getByRole('region', { name: 'Delegated' }));
  expect(await panel.findByText('Nothing here yet')).toBeTruthy();
  expect(
    panel.getByText('Work this chat delegates to other agents appears here.'),
  ).toBeTruthy();
});

test('a transcript link opens the selected turn patch in Changes', async () => {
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
    const changes = within(screen.getByRole('region', { name: /^Changes/ }));
    expect(await changes.findByText(patch)).toBeTruthy();
  }
});

test('Details hides stale limits after sign-out even with a cached account response', () => {
  account.signedOut = true;
  mount();
  const usage = usageBlock();
  expect(usage.queryByRole('meter')).toBeNull();
  expect(usage.getByText('1,590')).toBeTruthy();
});

test('Details keeps measured chat totals when only the weekly allowance fails', () => {
  account.failed = true;
  mount();
  const usage = usageBlock();
  expect(usage.getByText('Couldn’t read weekly limit')).toBeTruthy();
  expect(usage.queryByRole('meter')).toBeNull();
  expect(usage.getByText('1,590')).toBeTruthy();
});

test('Details hides cached amounts and allowance after failed refreshes', () => {
  account.failed = true;
  account.treeFailed = true;
  mount();
  const usage = usageBlock();
  expect(usage.getByText('Couldn’t read weekly limit')).toBeTruthy();
  expect(usage.getByText('Couldn’t read usage with children')).toBeTruthy();
  expect(usage.queryByRole('meter')).toBeNull();
  expect(usage.queryByText('1,590')).toBeNull();
  expect(usage.queryByText(/0.25 reported/)).toBeNull();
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
  const usage = usageBlock();
  expect(usage.getByText('With delegated work')).toBeTruthy();
  expect(usage.queryByText('Weekly limit')).toBeNull();
  expect(usage.queryByRole('meter', { name: /Weekly limit/ })).toBeNull();
});

test('Setup shows the engine-reported Codex goal and token budget', () => {
  mount();
  unfold('Setup');
  const setup = within(
    screen.getByRole('button', { name: 'Setup' }).closest('section')!,
  );
  expect(setup.getByText('Budget reached')).toBeTruthy();
  expect(setup.getByText('Ship the release')).toBeTruthy();
  expect(setup.getByText('The engine enforces the budget.')).toBeTruthy();
  const budget = setup.getByRole('meter', { name: 'Token budget' });
  expect(budget.getAttribute('value')).toBe('64000');
  expect(budget.getAttribute('max')).toBe('200000');
  expect(setup.queryByRole('button', { name: 'Resume goal' })).toBeNull();
});

test.each([
  ['the diff is unavailable', undefined],
  [
    'the diff contains only a rename',
    [
      'diff --git a/old.ts b/new.ts',
      'similarity index 100%',
      'rename from old.ts',
      'rename to new.ts',
    ].join('\n'),
  ],
] as const)('Details omits line totals when %s', (_reason, diff) => {
  checkoutDiff = diff;
  mount('conv', 'codex', true, ['new.ts']);
  const running = within(screen.getByRole('region', { name: 'Now running' }));
  expect(running.getByRole('button', { name: '1 changed file' })).toBeTruthy();
});

test('the Changes option has no count when the checkout is clean', () => {
  mount('conv', 'codex', true, []);
  const picker = openSections();
  expect(picker.getByRole('menuitemradio', { name: 'Changes' })).toBeTruthy();
});

test('engine history preserves returns, unknown sessions and earlier pages in Usage', async () => {
  mount('conv', 'codex');
  usageBlock();
  const history = within(
    await screen.findByRole('region', { name: 'Engine history' }),
  );
  expect(history.getAllByRole('listitem')).toHaveLength(3);
  expect(
    history.getByRole('listitem', { current: 'step' }).textContent,
  ).toContain('Codex · Current');
  expect(history.getByText('Unknown engine')).toBeTruthy();
  expect(history.getByText('Claude Code')).toBeTruthy();
  const picker = history.getByRole('button', { name: 'Sessions, 2–4 of 4' });
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole('menuitemradio', { name: '1 of 4' }));
  expect(history.getAllByRole('listitem')).toHaveLength(1);
  expect(history.getByText('Original')).toBeTruthy();
  expect(history.getByText('Codex')).toBeTruthy();
  expect(history.queryByRole('listitem', { current: 'step' })).toBeNull();
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole('menuitemradio', { name: '2–4 of 4' }));
  expect(history.getByText('Release agent · GPT-5').title).toBe('gpt-5');
  // Where it came from, in Work, leaves engine history to Usage.
  unfold('Work');
  expect(
    screen.getAllByRole('region', { name: 'Engine history' }),
  ).toHaveLength(1);
});

test('a web checkout opens Station Files without querying native applications', async () => {
  mount('conv', 'codex', true);
  fireEvent.click(screen.getByRole('button', { name: 'Open files' }));
  expect(await screen.findByText('Browsing /repo/station')).toBeTruthy();
  expect(desktop.invoke).not.toHaveBeenCalled();
});

test('desktop offers only installed destinations and opens the current checkout after selection', async () => {
  desktop.enabled = true;
  desktop.invoke
    .mockResolvedValueOnce([
      { id: 'files', label: 'Finder' },
      { id: 'code', label: 'Visual Studio Code' },
    ])
    .mockResolvedValueOnce(false);
  mount('conv', 'codex', true);
  fireEvent.click(await screen.findByRole('button', { name: 'Open in' }));
  expect(screen.getByRole('menuitem', { name: 'Finder' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'Cursor' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Visual Studio Code' }));
  expect(desktop.invoke).toHaveBeenLastCalledWith('station_checkout_open', {
    request: {
      action: 'open',
      station: scope.apiBase,
      folder: '/repo/station',
      target: 'code',
    },
  });
  await act(async () => {});
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a remote Station or older desktop keeps Files usable when discovery refuses', async () => {
  desktop.enabled = true;
  desktop.invoke.mockRejectedValueOnce(new Error('Local Station required'));
  mount('conv', 'codex', true);
  await act(async () => {});
  expect(desktop.invoke).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Open in' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open files' }));
  expect(await screen.findByText('Browsing /repo/station')).toBeTruthy();
});
