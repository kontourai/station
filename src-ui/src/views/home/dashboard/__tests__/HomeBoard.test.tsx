/** @vitest-environment jsdom */
import type {
  UsageRollup,
  UsageRollupRow,
} from '@kontourai/station-contracts/usage-rollup';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import { schedulerJobDialogStore } from '../../../../contexts/scheduler-job-dialog-store';
import { readCardSizes, writeCardSizes } from '../../home-card-sizes';
import { guessedRows, useHomeRooms } from '../../useHomeRooms';

const reads = vi.hoisted(() => ({
  usage: vi.fn(),
  jobs: vi.fn(),
  tasks: vi.fn(),
  notices: [] as unknown[],
  attention: { items: [] as unknown[] } as { items: unknown[] } | undefined,
  attentionError: null as Error | null,
  sessions: vi.fn(),
  inventory: vi.fn(),
  previews: [] as { id: string; enabled: boolean }[],
  snoozeAttention: vi.fn(),
}));
const scope = vi.hoisted(() => ({
  apiBase: 'http://station.test',
  authorityKey: 'owner',
  isCurrent: () => true,
}));
vi.mock('../../../../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../contexts/ApiBaseContext')
  >()),
  useHostRequestAuthorityScope: () => scope,
  useApiBase: () => ({ apiBase: scope.apiBase }),
}));
vi.mock('../../../../components/engine-sign-in/useMayNotSignIn', () => ({
  useMayNotSignIn: () => false,
}));
vi.mock('../../../../components/engine-sign-in/ChatSignIn', () => ({
  ChatSignIn: ({ engineName }: { engineName: string }) => (
    <p>The sign-in of {engineName}</p>
  ),
}));
vi.mock('../../../../hooks/useScopedAttention', () => ({
  useScopedAttention: () => ({
    attention: reads.attention,
    query: {
      data: reads.attention,
      error: reads.attentionError,
      isError: reads.attentionError !== null,
      dataUpdatedAt: 0,
      fetchStatus: 'idle',
      refetch: vi.fn(),
    },
  }),
}));
vi.mock('@kontourai/station-sdk/usage-rollup-query', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    fetchUsageRollup: (query: object) => reads.usage(query),
    useUsageRollupQuery: (query: object) =>
      useQuery({
        queryKey: ['usage', query],
        queryFn: () => reads.usage(query),
        retry: false,
      }),
  };
});
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
    useSchedulerJobs: () =>
      useQuery({ queryKey: ['jobs'], queryFn: () => reads.jobs() }),
    useTasksQuery: () =>
      useQuery({ queryKey: ['tasks'], queryFn: () => reads.tasks() }),
    useOrchestrationSessionsQuery: () =>
      useQuery({ queryKey: ['sessions'], queryFn: () => reads.sessions() }),
    useConversationInventoryQuery: () =>
      useQuery({ queryKey: ['inventory'], queryFn: () => reads.inventory() }),
    useNotificationsQuery: () => ({ data: reads.notices }),
    useFeaturePreviewsQuery: () => ({ data: reads.previews }),
    useSnoozeAttentionItemMutation: () => ({ mutate: reads.snoozeAttention }),
  };
});
const navigate = vi.hoisted(() => vi.fn());
vi.mock('../../../../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../contexts/NavigationContext')
  >()),
  useNavigation: () => ({ navigate }),
  useNavigationActions: () => ({ navigate }),
}));
vi.mock('../../../../hooks/useActiveStationName', () => ({
  useActiveStationName: () => 'Studio',
}));

import { loadMenus } from '../../../../components/menu-loader';
import { unsentHere } from '../../../../components/notifications/unsent-here';
import { deviceSettingsStore } from '../../../../lib/device-settings-store';
import { HomeBoardFrame } from '../../HomeBoardFrame';
import type { HomeLaneItem } from '../../home-lane-model';
import { HomeBoard, type HomeBoardProps } from '../HomeBoard';

const window14 = { from: '2026-12-09', to: '2026-12-22' };
const row = (day: string, extra: Partial<UsageRollupRow>): UsageRollupRow => ({
  key: `day:${day}`,
  day,
  stationId: 'local',
  provider: 'claude',
  pricingStatus: 'unpriced',
  receiptCount: 1,
  ...extra,
});
const rollup = (
  rows: UsageRollupRow[],
  coverage: Partial<UsageRollup['coverage'][number]> = {},
): UsageRollup => ({
  window: window14,
  rows,
  receipts: [],
  coverage: [
    {
      stationId: 'local',
      state: 'complete',
      window: window14,
      observedTurnCount: 3,
      usageReportedTurnCount: 3,
      providers: ['claude', 'codex'].map((provider) => ({
        provider,
        state: 'complete' as const,
        window: window14,
        observedTurnCount: 1,
      })),
      ...coverage,
    },
  ],
});
const usageRows = [
  row('2026-12-21', { inputTokens: 1_200 }),
  row('2026-12-22', {
    inputTokens: 3_000,
    outputTokens: 1_000,
    reportedCostBuckets: [
      { currency: 'USD', amount: 4.5 },
      { currency: 'EUR', amount: 2 },
    ],
    estimatedCostBuckets: [
      { currency: 'USD', amount: 9.25, pricingSnapshotId: 'p' },
    ],
  }),
];
const byEngine: Record<string, UsageRollupRow[]> = {
  claude: [
    row('2026-12-21', { inputTokens: 1_200 }),
    row('2026-12-22', {
      inputTokens: 3_000,
      reportedCostBuckets: [
        { currency: 'USD', amount: 4.5 },
        { currency: 'EUR', amount: 12.4 },
      ],
    }),
  ],
  codex: [row('2026-12-22', { outputTokens: 1_000 })],
};

const work = (id: string, extra: Partial<HomeLaneItem> = {}): HomeLaneItem =>
  ({
    id,
    stableId: id,
    kind: 'orchestration',
    kindLabel: 'Session',
    title: id,
    projectLabel: 'Web',
    projectSlug: 'web',
    agentLabel: 'Claude Code',
    modelLabel: '',
    updatedAt: Date.now() - 60_000,
    lifecycleLabel: 'Recent',
    orchestrationThreadId: id,
    ...extra,
  }) as HomeLaneItem;
const task = (id: string, extra = {}) => ({
  id,
  projectId: 'web',
  title: id,
  status: 'todo',
  createdAt: '2026-12-20T00:00:00Z',
  updatedAt: '2026-12-20T00:00:00Z',
  ...extra,
});
const job = (name: string, outcomes: string[], extra = {}) => ({
  name,
  provider: 'built-in',
  enabled: true,
  recentOutcomes: { outcomes, more: false },
  ...extra,
});
const noLanes = {
  childrenById: new Map(),
  needsYou: [],
  running: [],
  idle: [],
  recentlyFinished: [],
  snoozed: [],
  settled: [],
  snoozedUntil: new Map(),
  now: Date.now(),
  isWoken: () => false,
  snooze: () => {},
  wake: () => {},
} as HomeBoardProps['lanes'];

// A row's menu loads when it is first opened; here it is there already.
beforeAll(async () => {
  await loadMenus();
});

const continueWork = vi.fn();
const onNewProject = vi.fn();
function mount(
  lanes: Partial<HomeBoardProps['lanes']> = {},
  model: Record<string, unknown> = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const held = readCardSizes(scope.apiBase);
  function Page(props: Omit<HomeBoardProps, 'held' | 'standing'>) {
    const standing = useHomeRooms(scope.apiBase, {
      ...guessedRows(held),
      elsewhere: held.elsewhere,
    });
    return <HomeBoard {...props} held={held} standing={standing} />;
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Page
        lanes={{ ...noLanes, ...lanes }}
        onNewProject={onNewProject}
        model={
          {
            apiBase: scope.apiBase,
            projects: [{ slug: 'web', name: 'Web' }],
            agents: [],
            workItems: [],
            remoteUnavailable: [],
            remoteAuthenticationRequired: [],
            retryWork: vi.fn(),
            continueWork,
            ...model,
          } as never
        }
      />
    </QueryClientProvider>,
  );
  return { ...view, client };
}
const part = (name: RegExp | string) =>
  within(screen.getByRole('region', { name }));

beforeEach(() => {
  localStorage.clear();
  deviceSettingsStore.reloadFromStorage();
  Element.prototype.scrollIntoView = vi.fn();
  reads.attention = { items: [] };
  reads.attentionError = null;
  reads.notices = [];
  reads.previews = [];
  reads.jobs.mockResolvedValue([]);
  reads.tasks.mockResolvedValue([]);
  reads.sessions.mockResolvedValue([]);
  reads.inventory.mockResolvedValue([]);
  reads.usage.mockImplementation(async ({ provider }: { provider?: string }) =>
    rollup(provider ? (byEngine[provider] ?? []) : usageRows),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  unsentHere.set([]);
});

const asks = (thread: string, extra = {}) => ({
  id: `needs_input:${thread}`,
  kind: 'needs_input',
  title: thread,
  sessionId: thread,
  source: { threadId: thread },
  updatedAt: new Date().toISOString(),
  ...extra,
});

describe('Needs you', () => {
  test('lists what the bell counts, nothing twice, and never offers Allow', async () => {
    const chat = work('Which region?', { lifecycleLabel: 'Needs attention' });
    reads.attention = {
      items: [
        asks('Which region?'),
        asks('triage', {
          id: 'automation-stopped:triage',
          kind: 'automation-stopped',
          sessionId: undefined,
          source: { jobName: 'triage' },
        }),
      ],
    };
    // One failed run is the automations' to show, not a question.
    reads.jobs.mockResolvedValue([
      job('weekly', ['failed'], { consecutiveFailures: 1 }),
    ]);
    mount({ needsYou: [chat] });
    const needs = part('Needs you 2');
    expect(needs.getAllByRole('listitem')).toHaveLength(2);
    expect(needs.getAllByText('Which region?')).toHaveLength(1);
    expect(needs.getByText(/Paused itself after failures/)).toBeTruthy();
    expect(await screen.findByText('weekly')).toBeTruthy();
    expect(needs.queryByText('weekly')).toBeNull();
    expect(screen.queryByRole('button', { name: /Allow/ })).toBeNull();
    fireEvent.click(
      needs.getByRole('button', { name: 'Answer: Which region?' }),
    );
    expect(continueWork).toHaveBeenCalledWith(chat);
  });

  test("putting a chat off is one snooze, the bell's, and only where that is offered", () => {
    const chat = work('Which region?', { lifecycleLabel: 'Needs attention' });
    reads.attention = { items: [asks('Which region?')] };
    const snooze = vi.fn();
    const later = () => {
      const row = part('Needs you 1').getByText('Which region?');
      fireEvent.contextMenu(row.closest('button') as HTMLElement);
      expect(screen.getByRole('menu')).toBeTruthy();
      return screen.queryByRole('menuitem', { name: /in 1 hour/i });
    };
    const view = mount({ needsYou: [chat], snooze });
    expect(later()).toBeNull();
    view.unmount();

    reads.previews = [{ id: 'attention-snooze', enabled: true }];
    mount({ needsYou: [chat], snooze });
    fireEvent.click(later() as HTMLElement);
    expect(snooze).not.toHaveBeenCalled();
    expect(reads.snoozeAttention).toHaveBeenCalledOnce();
    expect(reads.snoozeAttention.mock.calls[0]?.[0]).toMatchObject({
      itemId: 'needs_input:Which region?',
    });
  });

  test('one chat with two open things is one row, and a restart counts its chats', () => {
    const chat = work('Which region?', { lifecycleLabel: 'Needs attention' });
    reads.previews = [{ id: 'attention-snooze', enabled: true }];
    reads.attention = {
      items: [
        asks('Which region?'),
        { ...asks('Which region?'), id: 'second' },
        ...['one', 'two', 'three'].map((id) => ({
          ...asks(id),
          restart: 'r1',
          interrupted: { conversationId: id },
        })),
      ],
    };
    mount({ needsYou: [chat] });
    const needs = part('Needs you 4');
    expect(needs.getAllByRole('listitem')).toHaveLength(2);
    const row = needs.getByText('Which region?').closest('button');
    expect(row?.textContent).toContain('2 questions');
    // Each is put off on its own, in the chat or the Inbox.
    fireEvent.contextMenu(row as HTMLElement);
    expect(screen.queryByRole('menuitem', { name: /in 1 hour/i })).toBeNull();
    fireEvent.click(
      needs.getByRole('button', { name: 'Answer: Which region?' }),
    );
    expect(continueWork).toHaveBeenCalledWith(chat);
  });

  test('a message this device could not send stands at its chat, and counts as at the bell', () => {
    const chat = work('Order the bread', { orchestrationThreadId: 'bread' });
    unsentHere.set([
      {
        id: 'm1',
        sessionId: 'bread',
        text: 'Forty rolls please',
        why: 'Not sent · only on this device',
        at: Date.now(),
      },
    ]);
    mount({ idle: [chat] });
    const needs = part('Needs you 1');
    expect(needs.getByText(/Not sent · only on this device/)).toBeTruthy();
    fireEvent.click(
      needs.getByRole('button', { name: 'Open chat: Order the bread' }),
    );
    expect(continueWork).toHaveBeenCalledWith(chat);
    act(() => unsentHere.set([]));
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
  });

  test('"Nothing needs you" waits for the bell', () => {
    reads.attention = undefined;
    const view = mount();
    expect(screen.queryByText('Nothing needs you')).toBeNull();
    view.unmount();
    reads.attention = { items: [] };
    mount();
    expect(screen.getByText('Nothing needs you')).toBeTruthy();
  });

  test('a read that fails says so and is not called quiet', async () => {
    reads.attention = undefined;
    reads.attentionError = new Error('busy');
    mount();
    const needs = part(/^Needs you/);
    expect((await needs.findByRole('status')).textContent).toBe(
      "Couldn't check everything · Trying again",
    );
    expect(needs.queryByText('Nothing needs you')).toBeNull();
    expect(needs.queryByRole('button')).toBeNull();
  });

  test('two or more past the first three are behind one button, one alone is shown', () => {
    const chats = Array.from({ length: 7 }, (_, index) => `chat ${index}`);
    reads.attention = { items: chats.slice(0, 4).map((id) => asks(id)) };
    const view = mount();
    expect(part('Needs you 4').getAllByRole('listitem')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull();
    view.unmount();

    reads.attention = { items: chats.map((id) => asks(id)) };
    mount({
      needsYou: chats.map((id) =>
        work(id, { lifecycleLabel: 'Needs attention' }),
      ),
    });
    const needs = part('Needs you 7');
    expect(needs.getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(needs.getByRole('button', { name: 'Show all' }));
    expect(needs.getAllByRole('listitem')).toHaveLength(7);
    fireEvent.click(needs.getByRole('button', { name: 'Show fewer' }));
    expect(needs.getAllByRole('listitem')).toHaveLength(3);
  });

  test('what waits on another Station is a quiet line that leads there', () => {
    const there = (id: string) =>
      work(id, {
        kind: 'remote-session',
        environmentId: 'e1',
        environmentLabel: 'Studio Mac',
        lifecycleLabel: 'Needs attention',
      });
    const only = there('a');
    const view = mount({ needsYou: [only] });
    const needs = part('Needs you');
    expect(needs.getByText('Nothing needs you')).toBeTruthy();
    expect(needs.getByText(/^1 waits on/).textContent).toBe(
      '1 waits on Studio Mac',
    );
    fireEvent.click(needs.getByRole('button', { name: 'Studio Mac' }));
    expect(continueWork).toHaveBeenCalledWith(only);
    view.unmount();

    const both = [there('a'), there('b')];
    const alone = mount({ needsYou: both });
    expect(screen.getByText(/^2 wait on/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Studio Mac' }));
    expect(navigate).toHaveBeenLastCalledWith('/chats');
    alone.unmount();

    // Beside what waits here they come on top of it.
    reads.attention = { items: [asks('here')] };
    mount({
      needsYou: [work('here', { lifecycleLabel: 'Needs attention' }), ...both],
    });
    expect(part('Needs you 1').getByText(/^2 more on/).textContent).toBe(
      '2 more on Studio Mac',
    );
  });
});

describe('Working now', () => {
  test('lists what runs and opens it', () => {
    const runs = work('Trim the bundle', { lifecycleLabel: 'Running' });
    mount({ running: [runs] });
    const working = part(/^Working now/);
    fireEvent.click(working.getByText('Trim the bundle'));
    expect(continueWork).toHaveBeenCalledWith(runs);
  });

  test('says when nothing runs', () => {
    mount();
    expect(
      part('Working now').getByText('None of your chats is running'),
    ).toBeTruthy();
  });
});

describe('Finished', () => {
  const finished = (id: string, minutesAgo: number, extra = {}) =>
    work(id, { updatedAt: Date.now() - minutesAgo * 60_000, ...extra });
  const notice = (threadId: string, filesChanged: number) => ({
    id: `n-${threadId}`,
    source: 'turn-completion',
    category: 'turn-completed',
    status: 'expired',
    createdAt: new Date().toISOString(),
    metadata: { threadId, filesChanged },
  });

  test('names the newest three nobody has opened, with what came of them', async () => {
    reads.notices = [notice('one', 3), notice('two', 0)];
    const one = finished('one', 1, { unread: true });
    mount(
      {
        idle: [
          finished('four', 40, { unread: true }),
          one,
          finished('opened', 2, { unread: false }),
          finished('unknown', 2),
        ],
        recentlyFinished: [
          finished('two', 5, { unread: true }),
          finished('three', 9, { unread: true }),
        ],
        settled: [
          finished('old', 900, { unread: true }),
          finished('stopped', 3, { unread: true, lifecycleLabel: 'Stopped' }),
          finished('nightly', 3, { unread: true }),
        ],
      },
      { workFacts: new Map([['nightly', { startedByAutomation: true }]]) },
    );
    const list = part('Finished 5');
    expect(
      list
        .getAllByRole('listitem')
        .map((row) => row.querySelector('.need-row__text')?.textContent),
    ).toEqual([
      'New: oneWeb · 3 files changed',
      'New: twoWeb · Answered',
      'New: threeWeb',
    ]);
    fireEvent.click(list.getByText('one'));
    expect(continueWork).toHaveBeenCalledWith(one);
    fireEvent.click(list.getByRole('link', { name: 'Show all' }));
    expect(navigate).toHaveBeenLastCalledWith('/inbox');
    // Named here too: it is what its Project was last worked on.
    expect(part('Your projects').getByText('one')).toBeTruthy();
  });

  test('a chat that failed is under "Needs you" with its reason, and not finished', () => {
    const broke = finished('broke', 1, {
      unread: true,
      lifecycleLabel: 'Failed',
      failureNotice: 'The engine is signed out',
    });
    reads.attention = {
      items: [
        {
          id: 'session-failed:broke',
          kind: 'session-failed',
          title: 'broke',
          body: 'The engine is signed out',
          source: { threadId: 'broke' },
          openHref: '/?chat=broke',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    mount({ recentlyFinished: [broke] });
    const row = part('Needs you 1').getByRole('listitem');
    expect(row.textContent).toContain('broke');
    expect(row.textContent).toContain('The engine is signed out');
    expect(within(row).getByRole('button', { name: /^See why/ })).toBeTruthy();
    expect(part('Finished').getByText('Nothing new')).toBeTruthy();
  });

  test('chats an ended sign-in stopped are one request to sign in, and nowhere else', async () => {
    const broke = (id: string) =>
      finished(id, 1, {
        unread: true,
        lifecycleLabel: 'Failed',
        orchestrationThreadId: `thread-${id}`,
        failureNotice: 'HTTP 401',
      });
    const refusal = {
      id: 'session-failed:thread-late',
      kind: 'session-failed',
      title: 'late',
      body: 'HTTP 401',
      engine: 'codex',
      failureCode: 'engine-sign-in-required',
      source: { threadId: 'thread-late' },
      earlierFailureCount: 1,
      earlierFailureThreadIds: ['thread-early'],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const chats = { recentlyFinished: [broke('late'), broke('early')] };
    reads.attention = { items: [{ ...refusal, signInNeeded: true }] };
    const view = mount(chats);
    const list = part('Needs you 1');
    expect(list.getByRole('listitem').textContent).toContain(
      "Codex needs a sign-in Agents on it can't work",
    );
    expect(part('Finished').queryByRole('listitem')).toBeNull();
    expect(screen.queryByText(/401/)).toBeNull();
    fireEvent.click(list.getByRole('button', { name: 'Sign in to Codex' }));
    // Right here, as in the chat and in the bell, not on the engine's page.
    expect(await screen.findByText('The sign-in of Codex')).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(continueWork).not.toHaveBeenCalled();
    view.unmount();

    // Somebody else has to sign it in: the chat only says why it failed.
    reads.attention = { items: [refusal] };
    mount(chats);
    expect(part('Needs you 1').getByRole('listitem').textContent).toContain(
      "Codex isn't signed in",
    );
    expect(part('Finished').getByText('Nothing new')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
  });

  test('always has its place, and is remembered', () => {
    const view = mount({ idle: [finished('opened', 2, { unread: false })] });
    expect(part('Finished').getByText('Nothing new')).toBeTruthy();
    expect(part('Finished').queryByRole('listitem')).toBeNull();
    expect(readCardSizes(scope.apiBase).finished).toBe(0);
    view.unmount();
    mount({ idle: [finished('new', 2, { unread: true })] });
    expect(readCardSizes(scope.apiBase).finished).toBe(1);
  });
});

describe('Your projects', () => {
  test('gives open Tasks, recorded turns and the last work, with a way on', async () => {
    reads.tasks.mockResolvedValue([task('a'), task('b', { status: 'done' })]);
    const last = work('Fix the total');
    mount({ idle: [last] });
    const projects = part('Your projects');
    expect(await projects.findByText('1 open')).toBeTruthy();
    expect(
      await projects.findByText('2 turns in the last 14 days'),
    ).toBeTruthy();
    fireEvent.click(projects.getByRole('link', { name: /1 Task open/ }));
    expect(navigate).toHaveBeenLastCalledWith('/projects/web/layouts/tasks');
    fireEvent.click(projects.getByRole('button', { name: /Fix the total/ }));
    expect(continueWork).toHaveBeenCalledWith(last);
    fireEvent.click(projects.getByRole('button', { name: 'New project' }));
    expect(onNewProject).toHaveBeenCalledOnce();
  });

  test('a Task that is blocked or ready for review is open at its Project and asks the person nothing', async () => {
    reads.tasks.mockResolvedValue([
      task('a', { status: 'blocked' }),
      task('b', { status: 'review' }),
      task('c'),
    ]);
    mount({
      needsYou: [
        work('a', {
          kind: 'task',
          kindLabel: 'Task · Blocked',
          lifecycleLabel: 'Needs attention',
        }),
      ],
    });
    const projects = part('Your projects');
    expect(await projects.findByText('3 open')).toBeTruthy();
    // The number beside a Project is the bell's; there is no second one here.
    expect(projects.queryByText(/waiting/)).toBeNull();
    expect(part('Needs you').getByText('Nothing needs you')).toBeTruthy();
  });

  test('what did not load is said in its place, never as nothing', async () => {
    reads.tasks.mockRejectedValue(new Error('busy'));
    reads.usage.mockRejectedValue(new Error('busy'));
    mount();
    const projects = part('Your projects');
    expect(await projects.findByText('Tasks not loaded')).toBeTruthy();
    expect(await projects.findByText('Activity not loaded')).toBeTruthy();
    expect(projects.queryByText('None open')).toBeNull();
    expect(
      projects.queryByRole('button', { name: /Retry|Refresh/ }),
    ).toBeNull();
  });

  test('Projects that could not be read are not called none, and are asked for again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const retryProjects = vi.fn();
    mount(
      {
        idle: [
          work('Fix the total'),
          work('Loose', { projectSlug: undefined }),
        ],
      },
      {
        projects: [],
        projectsPending: true,
        projectsFailed: true,
        retryProjects,
      },
    );
    const projects = part('Your projects');
    expect(projects.getByText('Projects not loaded')).toBeTruthy();
    expect(projects.queryByText('No projects yet')).toBeNull();
    // Whether its Project is gone is not known.
    expect(projects.queryByText('Fix the total')).toBeNull();
    expect(projects.getByText('Loose')).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(retryProjects).toHaveBeenCalled();
  });

  test('a Project with turns but without a chat had work', async () => {
    mount();
    const projects = part('Your projects');
    expect(await projects.findByText('Nothing to continue')).toBeTruthy();
    expect(projects.queryByText('Nothing yet')).toBeNull();
  });

  test('Projects still being read are not called none', () => {
    mount({}, { projects: [], projectsPending: true });
    expect(part('Your projects').queryByText('No projects yet')).toBeNull();
  });

  test('without a Project there is a way to make one', () => {
    mount({}, { projects: [] });
    const projects = part('Your projects');
    expect(projects.getByText('No projects yet')).toBeTruthy();
    fireEvent.click(projects.getByRole('button', { name: 'New project' }));
    expect(onNewProject).toHaveBeenCalledOnce();
  });
});

describe('The last 14 days', () => {
  const tokens = () => part('Tokens');

  test('says one cost for each currency, and which engine it leaves out', async () => {
    mount();
    expect(
      await tokens().findByRole('heading', {
        name: '5.2k tokens · about $4.50 and €12 without Codex',
      }),
    ).toBeTruthy();
  });

  test('nothing reported is said in words, never as zero', async () => {
    reads.usage.mockResolvedValue(rollup([row('2026-12-22', {})]));
    mount();
    expect(
      await tokens().findByText('No tokens reported in this period'),
    ).toBeTruthy();
  });

  test('a partial read says how much it covers', async () => {
    reads.usage.mockResolvedValue(
      rollup(usageRows, {
        state: 'partial',
        observedTurnCount: 52,
        usageReportedTurnCount: 41,
      }),
    );
    mount();
    expect(await tokens().findByText(/^From 41 of 52 turns · /)).toBeTruthy();
  });

  test('usage this device may no longer read is taken away', async () => {
    const { client } = mount();
    await tokens().findByRole('slider', { name: 'Tokens on a day' });
    reads.usage.mockRejectedValue(new StationHttpError(403));
    await act(() => client.refetchQueries({ queryKey: ['usage'] }));
    expect(await tokens().findByText("Couldn't load usage")).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByText(/4\.50/)).toBeNull();
  });

  test('a failed read comes back without anybody pressing anything', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    reads.usage.mockRejectedValue(new Error('busy'));
    mount();
    expect((await tokens().findByRole('status')).textContent).toBe(
      "Couldn't load usage · Trying again",
    );
    expect(tokens().queryByRole('button')).toBeNull();
    reads.usage.mockImplementation(async () => rollup(usageRows));
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(
      await tokens().findByRole('heading', { name: /^5\.2k/ }),
    ).toBeTruthy();
  });

  test('arrow keys move through the days, and a day without a record says so', async () => {
    mount();
    const plot = await screen.findByRole('slider', { name: 'Tokens on a day' });
    await screen.findByRole('list', { name: 'Engines' });
    expect(plot.getAttribute('aria-valuetext')).toMatch(
      /Dec 22: 4k tokens \((?=.*Claude Code 3k)(?=.*Codex 1k)/,
    );
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(plot.getAttribute('aria-valuetext')).toBe(
      'Dec 9: no usage recorded',
    );
  });

  test('each chart has a table behind one switch, and every automation its page', async () => {
    reads.jobs.mockResolvedValue([
      job('nightly', [...Array(4).fill('failed'), ...Array(8).fill('worked')]),
    ]);
    mount();
    const nightly = await screen.findByRole('link', {
      name: /^nightly Last 8 runs: 8 worked/,
    });
    fireEvent.click(nightly);
    expect(navigate).toHaveBeenLastCalledWith('/automations/nightly');
    fireEvent.click(screen.getByRole('button', { name: 'Show tables' }));
    const table = await screen.findByRole('table', {
      name: 'Tokens by engine',
    });
    expect(
      within(table).getByRole('row', { name: /Dec 22 4,000/ }),
    ).toBeTruthy();
    expect(within(table).getAllByText('No record')).toHaveLength(12);
    expect(screen.getByRole('table', { name: 'Automation runs' })).toBeTruthy();
    expect(screen.getByText('All 12 runs: 8 worked, 4 failed')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  test('figures that cannot be drawn leave the rest of Home, and come back by themselves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    reads.usage.mockResolvedValue([]);
    reads.attention = { items: [asks('Which region?')] };
    const { client } = mount({
      needsYou: [work('Which region?', { lifecycleLabel: 'Needs attention' })],
    });
    // The part's own section gives way to one that says so.
    await waitFor(() =>
      expect(part('The last 14 days').getByRole('status').textContent).toBe(
        "Couldn't show this · Trying again",
      ),
    );
    expect(part(/^Needs you/).getByText('Which region?')).toBeTruthy();
    reads.usage.mockImplementation(async () => rollup(usageRows));
    await act(() => client.refetchQueries({ queryKey: ['usage'] }));
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(
      await tokens().findByRole('heading', { name: /^5\.2k/ }),
    ).toBeTruthy();
    report.mockRestore();
  });

  test('without an automation there is a way to make one', async () => {
    const open = vi.spyOn(schedulerJobDialogStore, 'open');
    mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'New automation' }),
    );
    expect(open).toHaveBeenCalledWith({ authority: scope });
    open.mockRestore();
  });
});

describe('an answer that is not what was asked for', () => {
  const waits = () =>
    work('Which region?', { lifecycleLabel: 'Needs attention' });
  beforeEach(() => {
    reads.attention = { items: [asks('Which region?')] };
  });
  const runs = () => work('Trim the bundle', { lifecycleLabel: 'Running' });
  const done = () => work('Write the guide', { unread: true });
  const everything = () => {
    mount({ needsYou: [waits()], running: [runs()], idle: [done()] });
    expect(part(/^Needs you/).getByText('Which region?')).toBeTruthy();
    expect(part(/^Working now/).getByText('Trim the bundle')).toBeTruthy();
    expect(part(/^Finished/).getByText(/Write the guide/)).toBeTruthy();
    expect(part('Your projects').getByText('Web')).toBeTruthy();
    expect(part('The last 14 days').getByText('Tokens')).toBeTruthy();
  };

  test('requests: says not everything was checked', async () => {
    reads.attention = { items: {} as never };
    everything();
    expect(
      await part(/^Needs you/).findByText(/Couldn't check everything/),
    ).toBeTruthy();
  });

  test('automations: neither quiet nor none', async () => {
    reads.jobs.mockResolvedValue({});
    everything();
    expect(
      await part('Automations').findByText(/Couldn't load automations/),
    ).toBeTruthy();
    // The bell says which one paused itself, so its list is still whole.
    expect(
      part('Needs you 1').queryByText(/Couldn't check everything/),
    ).toBeNull();
    expect(screen.queryByText('No automations yet')).toBeNull();
  });

  test('Tasks: not loaded, never none open', async () => {
    reads.tasks.mockResolvedValue({});
    everything();
    const projects = part('Your projects');
    expect(await projects.findByText('Tasks not loaded')).toBeTruthy();
    expect(projects.queryByText('None open')).toBeNull();
  });

  test("notices: costs a finished chat's result and nothing else", () => {
    reads.notices = {} as never;
    everything();
  });

  test("a Project's days: not loaded, never no activity", async () => {
    reads.usage.mockImplementation(
      async ({ projectSlug }: { projectSlug?: string }) =>
        projectSlug ? [] : rollup(usageRows),
    );
    everything();
    expect(
      await part('Your projects').findByText('Activity not loaded'),
    ).toBeTruthy();
  });
});

describe('the page keeps its shape', () => {
  test('charts grow together, and the device remembers what each part held', async () => {
    let answer: (jobs: unknown[]) => void = () => {};
    reads.jobs.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const view = mount({ running: [work('runs')] });
    const full = (name: string) =>
      screen.getByRole('region', { name }).hasAttribute('data-full');
    expect(await screen.findByRole('heading', { name: /^5\.2k/ })).toBeTruthy();
    expect(full('Tokens')).toBe(false);
    await act(async () => answer([]));
    await waitFor(() => expect(full('Tokens')).toBe(true));
    expect(full('Automations')).toBe(false);
    await waitFor(() =>
      expect(readCardSizes(scope.apiBase)).toMatchObject({
        charts: ['tokens'],
        needs: 0,
        working: 1,
        finished: 0,
        projects: 1,
        loose: 0,
      }),
    );
    view.unmount();
    // Next time it is full before anything has answered.
    reads.usage.mockReturnValue(new Promise(() => {}));
    mount();
    expect(full('Tokens')).toBe(true);
  });

  test('a first chat of their own is remembered, a Task or an automation is not', () => {
    const nightly = work('nightly');
    const only = (item: HomeLaneItem) =>
      mount(
        {},
        {
          workItems: [work('a', { kind: 'task' }), item],
          workFacts: new Map([['nightly', { startedByAutomation: true }]]),
        },
      );
    only(nightly).unmount();
    expect(readCardSizes(scope.apiBase).chats).toBe(0);
    only(work('mine')).unmount();
    expect(readCardSizes(scope.apiBase).chats).toBe(1);
  });

  test('an older chat, which only the inventory still knows, counts as well', async () => {
    reads.inventory.mockResolvedValue([{ id: 'long ago' }]);
    mount({}, { workItems: [] });
    await waitFor(() => expect(readCardSizes(scope.apiBase).chats).toBe(1));
  });

  const kept = {
    needs: 2,
    working: 3,
    finished: 4,
    projects: 5,
    loose: 1,
  };
  const out = {
    projects: [],
    projectsPending: true,
    sessionsPending: true,
    unreadPending: true,
  };
  const heldRows = () =>
    [/^Needs you/, /^Working now/, /^Finished/, 'Your projects'].map((name) =>
      screen
        .getByRole('region', { name })
        .querySelector<HTMLElement>('.home-board__room')
        ?.style.getPropertyValue('--rows-narrow'),
    );

  test('"Needs you" is as empty before its code as with it', () => {
    const empty = () =>
      [...document.querySelectorAll('.home-board__needs')].map((section) =>
        section.hasAttribute('data-empty'),
      );
    for (const needs of [0, 2]) {
      const frame = render(
        <HomeBoardFrame
          rooms={{ needs, elsewhere: 0, working: 0, finished: 0, projects: 1 }}
          none={false}
          charts={[]}
        />,
      );
      expect(empty()).toEqual([needs === 0]);
      frame.unmount();
      writeCardSizes(scope.apiBase, { ...kept, needs });
      // Nothing has answered, so the card still has the frame's height.
      reads.sessions.mockReturnValue(new Promise(() => {}));
      const board = mount({}, { ...out, workLoading: true });
      expect(empty()).toEqual([needs === 0]);
      board.unmount();
    }
  });

  test('every list keeps its room while nothing has answered', () => {
    writeCardSizes(scope.apiBase, kept);
    reads.sessions.mockReturnValue(new Promise(() => {}));
    reads.inventory.mockReturnValue(new Promise(() => {}));
    mount({}, { ...out, workLoading: true });
    expect(heldRows()).toEqual(['2', '3', '4', '6']);
    expect(screen.queryByText(/Nothing|not loaded/)).toBeNull();
    expect(readCardSizes(scope.apiBase)).toMatchObject(kept);
  });

  test('a failed read gives no count: no "nothing", no room lost, asked again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    writeCardSizes(scope.apiBase, kept);
    reads.attention = undefined;
    reads.attentionError = new Error('busy');
    for (const read of [reads.sessions, reads.inventory, reads.tasks])
      read.mockRejectedValue(new Error('busy'));
    const retryWork = vi.fn();
    mount(
      {},
      { ...out, projectsFailed: true, retryProjects: vi.fn(), retryWork },
    );
    expect(
      await part('Working now').findByText('Chats not loaded'),
    ).toBeTruthy();
    expect(part('Finished').getByText('Chats not loaded')).toBeTruthy();
    expect(part('Your projects').getByText('Projects not loaded')).toBeTruthy();
    expect(
      part('Needs you').getByText(/Couldn't check everything/),
    ).toBeTruthy();
    expect(screen.queryByText(/^Nothing (needs you|is running)/)).toBeNull();
    expect(heldRows()).toEqual(['2', '3', '4', '6']);
    expect(readCardSizes(scope.apiBase)).toMatchObject(kept);
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(retryWork).toHaveBeenCalled();
  });

  test("chats that fail alone cast no doubt on the bell's answer", async () => {
    reads.sessions.mockRejectedValue(new Error('busy'));
    mount({}, { sessionsPending: true, unreadPending: true });
    expect(
      await part('Working now').findByText('Chats not loaded'),
    ).toBeTruthy();
    expect(part('Needs you').getByText('Nothing needs you')).toBeTruthy();
    expect(screen.queryByText('None of your chats is running')).toBeNull();
  });

  test('what this person may not read holds nothing up', async () => {
    reads.tasks.mockRejectedValue(new StationHttpError(403));
    mount({}, { tasksPending: true });
    expect(await screen.findByText('Nothing needs you')).toBeTruthy();
  });

  test('a read that fails does not forget there were figures', async () => {
    writeCardSizes(scope.apiBase, { charts: ['tokens'] });
    reads.usage.mockRejectedValue(new Error('busy'));
    mount();
    expect(await screen.findByText("Couldn't load usage")).toBeTruthy();
    expect(readCardSizes(scope.apiBase).charts).toEqual(['tokens']);
  });
});
