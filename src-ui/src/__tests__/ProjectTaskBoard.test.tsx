/** @vitest-environment jsdom */
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  deriveTaskLane,
  partitionTaskBoard,
  type TaskPullRequestFact,
  type TaskPullRequestFactsProjection,
} from '@kontourai/station-contracts/task-lane';
import { StationHttpError } from '@kontourai/station-sdk';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as renderUI,
  screen,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadMenus } from '../components/menu-loader';

beforeAll(async () => {
  await loadMenus();
});

const sdk = vi.hoisted(() => ({
  // The board model reads the previews (#5869); none is on here.
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useOrchestrationSessionActivityQuery: vi.fn(),
  useOrchestrationSessionsQuery: vi.fn(),
  useTaskPullRequestFactsQuery: vi.fn(),
  useUpdateTaskStatusMutation: vi.fn(),
}));
const writeStatus = vi.hoisted(() => vi.fn());
const copyLink = vi.hoisted(() => vi.fn(async () => true));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...sdk,
}));

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
    isCurrent: () => true,
  }),
}));
vi.mock('../lib/clipboard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  copyToClipboard: copyLink,
}));

import { ProjectTaskBoard } from '../components/ProjectTaskBoard';
import { activeChatsStore } from '../contexts/active-chats-store';
import { useTaskBoardModel } from '../views/project-page/useTaskBoardModel';

function render(node: ReactElement) {
  const client = new QueryClient();
  return renderUI(node, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const NOW = Date.parse('2026-11-15T12:00:00.000Z');

function task(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    projectId: 'demo',
    title: `Work ${id}`,
    description: '',
    status: 'in_progress',
    priority: 'normal',
    createdBy: 'user',
    agentId: 'claude',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
    ...overrides,
  };
}

/** The read-model summary shape. */
function session(
  threadId: string,
  overrides: Partial<OrchestrationSessionSummary> = {},
): OrchestrationSessionSummary {
  return {
    threadId,
    provider: 'claude',
    status: 'ready',
    controlMode: 'station-owned',
    answerability: { answerable: true },
    isLoaded: true,
    isPersisted: true,
    eventCount: 4,
    createdAt: '2026-11-15T10:00:00.000Z',
    updatedAt: '2026-11-15T11:00:00.000Z',
    ...overrides,
  };
}

function pr(
  ref: string,
  status: Partial<
    Extract<TaskPullRequestFact['status'], { state: 'current' }>
  > = {},
): TaskPullRequestFact {
  return {
    provider: 'github',
    host: 'github.com',
    repository: { owner: 'acme', name: 'app' },
    ref,
    url: `https://github.com/acme/app/pull/${ref}`,
    observedAt: '2026-11-15T11:30:00.000Z',
    status: {
      state: 'current',
      pullRequestState: 'OPEN',
      mergeability: 'mergeable',
      ...status,
    },
  };
}

function facts(
  tasks: TaskRecord[],
  byTask: Record<string, TaskPullRequestFact[]>,
): TaskPullRequestFactsProjection {
  return {
    observedAt: '2026-11-15T11:30:00.000Z',
    tasks: Object.fromEntries(
      tasks
        .filter((t) => t.status !== 'done' && t.status !== 'canceled')
        .map((t) => [
          t.id,
          { taskCreatedAt: t.createdAt, pullRequests: byTask[t.id] ?? [] },
        ]),
    ),
  };
}

function Harness({
  tasks,
  onAction = vi.fn(),
  onOpenTask = vi.fn(),
  readPullRequests = true,
  pendingTaskIds,
  live = false,
}: {
  tasks: TaskRecord[];
  onAction?: React.ComponentProps<typeof ProjectTaskBoard>['onAction'];
  onOpenTask?: React.ComponentProps<typeof ProjectTaskBoard>['onOpenTask'];
  readPullRequests?: boolean;
  pendingTaskIds?: ReadonlySet<string>;
  live?: boolean;
}) {
  const model = useTaskBoardModel({
    projectSlug: 'demo',
    tasks,
    tasksSettled: true,
    agents: [],
    readPullRequests,
    live,
  });
  if (model.status === 'loading') return <p>loading</p>;
  return (
    <ProjectTaskBoard
      partition={model.partition}
      derivations={model.derivations}
      presentations={model.presentations}
      tasks={new Map(tasks.map((t) => [t.id, t]))}
      settled={model.pullRequests.settled}
      pendingTaskIds={pendingTaskIds}
      delivery={model.delivery}
      onOpenPullRequest={vi.fn()}
      onAction={onAction}
      onOpenTask={onOpenTask}
    />
  );
}

function given({
  sessions = [],
  pullRequests = {},
  tasks,
  factsPending = false,
}: {
  sessions?: OrchestrationSessionSummary[];
  pullRequests?: Record<string, TaskPullRequestFact[]>;
  tasks: TaskRecord[];
  /** The facts read has not answered yet. */
  factsPending?: boolean;
}) {
  sdk.useOrchestrationSessionsQuery.mockReturnValue({
    data: sessions,
    isError: false,
    refetch: vi.fn(),
  });
  sdk.useTaskPullRequestFactsQuery.mockReturnValue({
    data: factsPending ? undefined : facts(tasks, pullRequests),
    isError: false,
    refetch: vi.fn(),
  });
}

const lane = (name: string) =>
  screen.getByRole('region', { name: new RegExp(`^${name}`) });
const cardTitles = (name: string) =>
  within(lane(name))
    .queryAllByRole('article')
    .map((card) => within(card).getByRole('link').textContent);

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  writeStatus.mockReset().mockResolvedValue({});
  copyLink.mockClear();
  sdk.useUpdateTaskStatusMutation.mockReturnValue({ mutateAsync: writeStatus });
  sdk.useOrchestrationSessionActivityQuery.mockReset();
  sdk.useOrchestrationSessionActivityQuery.mockReturnValue({ data: undefined });
});

describe('ProjectTaskBoard', () => {
  test('each task appears once in its status lane, including a running task with a clean PR', () => {
    const tasks = [
      task('running', { sessionId: 'run' }),
      task('review', { status: 'review' }),
    ];
    given({
      tasks,
      sessions: [
        session('run', { lifecycleState: 'running', hasActiveTurn: true }),
      ],
      pullRequests: { running: [pr('12', { readiness: 'clean' })] },
    });
    render(<Harness tasks={tasks} />);
    expect(cardTitles('In progress')).toEqual(['Work running']);
    expect(cardTitles('In review')).toEqual(['Work review']);
    expect(screen.getAllByRole('link', { name: 'Work running' })).toHaveLength(
      1,
    );
    const card = within(lane('In progress')).getByRole('article');
    expect(within(card).getByText('Claude Code is working')).toBeTruthy();
    expect(within(card).queryByText(/^(Active|Updated) /)).toBeNull();
    const title = within(card).getByRole('link', { name: 'Work running' });
    const pullRequest = within(card).getByRole('button', {
      name: 'PR #12 · Ready to merge',
    });
    expect(title.tabIndex).toBe(0);
    expect(pullRequest.tabIndex).toBe(-1);
    title.focus();
    fireEvent.keyDown(title, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(pullRequest);
  });

  // #4834: a GitLab merge request is "MR !n" on the card's chip, worded MR.
  test('a GitLab merge request reads MR !n on its card', () => {
    const tasks = [task('review', { status: 'review' })];
    given({
      tasks,
      pullRequests: {
        review: [
          {
            ...pr('42', { readiness: 'unknown' }),
            provider: 'gitlab',
            host: 'gitlab.com',
          },
        ],
      },
    });
    render(<Harness tasks={tasks} />);
    const card = within(lane('In review')).getByRole('article');
    expect(
      within(card).getByRole('button', { name: 'MR !42 · MR open' }),
    ).toBeTruthy();
    expect(card.textContent).not.toMatch(/#42|\bPR\b/);
  });

  test('a pending approval flags its status lane and a closed Blocked shelf counts waiting work', () => {
    const pending = session('run', {
      lifecycleState: 'review_pending',
      pendingReview: true,
      hasActiveTurn: true,
      updatedAt: new Date(NOW).toISOString(),
    });
    const tasks = [
      task('approval', { sessionId: 'run' }),
      task('blocked', { status: 'blocked' }),
    ];
    given({ tasks, sessions: [pending] });
    render(<Harness tasks={tasks} />);
    expect(cardTitles('In progress')).toEqual(['Work approval']);
    expect(
      within(lane('In progress')).getByText('Claude Code needs your approval'),
    ).toBeTruthy();
    expect(
      within(lane('In progress')).queryByText(/^(Active |Updated |Working)/),
    ).toBeNull();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    const shelf = screen.getByRole('button', {
      name: 'Blocked · 1 waiting on you',
    });
    expect(shelf.getAttribute('aria-expanded')).toBe('false');
    // A shelf on which nothing waits still says how many it holds.
    expect(screen.getByRole('button', { name: 'Backlog · 0' })).toBeTruthy();
    fireEvent.click(shelf);
    expect(screen.getByRole('link', { name: 'Work blocked' })).toBeTruthy();
  });

  test('an unconfirmed delivery on the Task session adds only the delivery flag', () => {
    const tasks = [task('running', { sessionId: 'run' })];
    given({
      tasks,
      sessions: [
        session('run', { lifecycleState: 'running', hasActiveTurn: true }),
      ],
    });
    activeChatsStore.initChat('delivery-chat', {
      currentSessionId: 'run',
      agentSlug: 'fixture-agent',
      agentName: 'Agent',
      title: 'Task execution',
    });
    activeChatsStore.updateChat('delivery-chat', {
      outboundQueuedTurns: [
        {
          clientTurnId: 'turn',
          createdAt: NOW,
          status: 'may-have-started',
          content: 'private fixture message',
        },
      ],
    });
    const view = render(<Harness tasks={tasks} live />);
    const card = within(lane('In progress')).getByRole('article');
    expect(
      within(card).getByText('Last message may not have arrived'),
    ).toBeTruthy();
    expect(
      within(card).getByRole('button', { name: /Check delivery/ }),
    ).toBeTruthy();
    expect(within(card).getByText('Claude Code is working')).toBeTruthy();
    expect(card.textContent).not.toContain('private fixture message');
    view.unmount();
    activeChatsStore.removeChat('delivery-chat');
  });

  test('continuing a Task run reads the current execution and ignores the old result', () => {
    const tasks = [task('continued', { sessionId: 'root' })];
    given({
      tasks,
      sessions: [
        session('root', {
          lifecycleState: 'failed',
          currentSessionId: 'current',
        }),
        session('current', { lifecycleState: 'running', hasActiveTurn: true }),
      ],
    });
    render(<Harness tasks={tasks} />);
    expect(
      within(lane('In progress')).getByText('Claude Code is working'),
    ).toBeTruthy();
    expect(screen.queryByText('Failed')).toBeNull();
  });

  test('a newly waiting Task is announced once while it stays in its lane', () => {
    const tasks = [task('approve', { sessionId: 'run' })];
    given({
      tasks,
      sessions: [
        session('run', { lifecycleState: 'running', hasActiveTurn: true }),
      ],
    });
    const { rerender } = render(<Harness tasks={tasks} />);
    expect(screen.queryByText('Work approve is waiting on you')).toBeNull();
    given({
      tasks,
      sessions: [
        session('run', {
          lifecycleState: 'review_pending',
          pendingReview: true,
        }),
      ],
    });
    rerender(<Harness tasks={tasks} />);
    expect(screen.getAllByText('Work approve is waiting on you')).toHaveLength(
      1,
    );
    expect(cardTitles('In progress')).toEqual(['Work approve']);
  });

  test('on a phone the filter goes to a lane with a match, once', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
    const review = task('review', { status: 'review' });
    const derivation = deriveTaskLane({
      task: review,
      session: undefined,
      pullRequests: [],
    });
    const board = (filtered: boolean) => (
      <ProjectTaskBoard
        partition={partitionTaskBoard([derivation])}
        derivations={new Map([[review.id, derivation]])}
        presentations={new Map()}
        tasks={new Map([[review.id, review]])}
        settled
        filtered={filtered}
        onOpenTask={vi.fn()}
        onAction={vi.fn()}
      />
    );
    const pressed = (name: string) =>
      screen.getByRole('button', { name }).getAttribute('aria-pressed');
    try {
      const { rerender } = render(board(false));
      expect(pressed('To do · 0')).toBe('true');
      rerender(board(true));
      expect(pressed('In review · 1')).toBe('true');
      // An empty lane can still be chosen while the filter is on.
      fireEvent.click(screen.getByRole('button', { name: 'To do · 0' }));
      rerender(board(true));
      expect(pressed('To do · 0')).toBe('true');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a kept PR shows its own status and its refresh never dates the Task', () => {
    const tasks = [task('kept')];
    given({
      tasks,
      pullRequests: { kept: [pr('12', { readiness: 'clean' })] },
    });
    render(<Harness tasks={tasks} />);
    expect(
      screen.getByRole('button', { name: 'PR #12 · Ready to merge' }),
    ).toBeTruthy();
    expect(screen.queryByText('Not started')).toBeNull();
    expect(screen.getByText('Updated 5d ago')).toBeTruthy();
  });

  test('a PR waiting for another reviewer names the wait once without a date', () => {
    const tasks = [task('review')];
    given({
      tasks,
      pullRequests: {
        review: [
          pr('12', { readiness: 'blocked', reviewDecision: 'review_required' }),
        ],
      },
    });
    render(<Harness tasks={tasks} />);
    expect(
      screen.getByRole('button', { name: 'PR #12 · Waiting for review' }),
    ).toBeTruthy();
    expect(screen.queryByText(/^(Active |Updated |Waiting on you)/)).toBeNull();
  });

  test('run waits stay visible without a second activity line', () => {
    const tasks = ['engine', 'limit', 'scheduled', 'peer'].map((id) =>
      task(id, { sessionId: id }),
    );
    given({
      tasks,
      sessions: [
        session('engine', {
          lifecycleState: 'running',
          hasActiveTurn: true,
          engineStartWait: { since: '2026-11-15T11:59:50Z' },
        }),
        session('limit', {
          lifecycleState: 'failed',
          lastEventMethod: 'runtime.error',
          lastRuntimeErrorUsageLimit: true,
        }),
        session('scheduled', {
          lifecycleState: 'idle',
          nextWakeUpAt: '2026-11-15T12:30:00Z',
        }),
        session('peer', {
          lifecycleState: 'canceled',
          ownedWork: {
            state: 'waiting-on-peer',
            ownLifecycleState: 'canceled',
            runningChildCount: 0,
            pendingStopCount: 1,
            pendingStops: [{ custody: 'peer', reason: 'pending', count: 1 }],
          },
        }),
      ],
    });
    render(<Harness tasks={tasks} />);
    const card = (id: string) =>
      within(
        screen.getByRole('link', { name: `Work ${id}` }).closest('article')!,
      );
    expect(
      card('engine').getByText('Waiting for another engine to start'),
    ).toBeTruthy();
    expect(
      card('limit').getByText('Failed · Usage limit reached'),
    ).toBeTruthy();
    expect(card('scheduled').getByText('Waiting')).toBeTruthy();
    expect(
      card('peer').getByText('Waiting on another Station process'),
    ).toBeTruthy();
    expect(screen.queryByText(/^(Active |Updated |Working)/)).toBeNull();
  });

  test('idle cards date the update even when it just happened', () => {
    const tasks = [
      task('old', { status: 'done', updatedAt: '2026-11-03T12:00:00Z' }),
      task('current', { updatedAt: new Date(NOW).toISOString() }),
      task('hour', { updatedAt: '2026-11-15T11:00:00Z' }),
      task('recent', { status: 'review', updatedAt: '2026-11-15T11:40:00Z' }),
    ];
    given({ tasks });
    render(<Harness tasks={tasks} />);
    expect(within(lane('Done')).getByText(/^Updated /)).toBeTruthy();
    expect(within(lane('In review')).getByText('Updated 20m ago')).toBeTruthy();
    expect(screen.getByText('Updated just now')).toBeTruthy();
    expect(screen.getByText('Updated 1h ago')).toBeTruthy();
    expect(screen.queryByText(/^Active /)).toBeNull();
    expect(screen.queryByText('Not started')).toBeNull();
  });

  function stubPhoneViewport() {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  }

  test('a phone selects the requested lane and exposes the lane picker counts', () => {
    stubPhoneViewport();
    const review = task('review', { status: 'review' });
    const derivation = deriveTaskLane({
      task: review,
      session: undefined,
      pullRequests: [],
    });
    try {
      render(
        <ProjectTaskBoard
          partition={partitionTaskBoard([derivation])}
          derivations={new Map([[review.id, derivation]])}
          presentations={new Map()}
          tasks={new Map([[review.id, review]])}
          settled
          selectedLane="in_review"
          onOpenTask={vi.fn()}
          onAction={vi.fn()}
        />,
      );
      expect(
        screen
          .getByRole('button', { name: 'In review · 1' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(lane('In review').hasAttribute('inert')).not.toBe(true);
      expect(lane('To do').hasAttribute('inert')).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Done · 0' }));
      expect(lane('Done').hasAttribute('inert')).not.toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('swiping selects the visible lane and rotation keeps the chosen lane interactive', () => {
    stubPhoneViewport();
    vi.useFakeTimers({
      toFake: ['requestAnimationFrame', 'cancelAnimationFrame'],
    });
    let resize!: () => void;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: () => void) {}
        observe(target: Element) {
          if (target.classList.contains('project-task-board__lanes'))
            resize = this.callback;
        }
        disconnect() {}
      },
    );
    try {
      const tasks = [task('finished', { status: 'done' })];
      given({ tasks });
      const { rerender } = render(<Harness tasks={tasks} />);
      const labels = ['To do', 'In progress', 'In review', 'Done'];
      const lanes = labels.map(lane);
      const strip = lanes[0].parentElement!;
      let width = 360;
      vi.spyOn(strip, 'getBoundingClientRect').mockImplementation(
        () => new DOMRect(16, 0, width, 200),
      );
      lanes.forEach((element, index) => {
        vi.spyOn(element, 'getBoundingClientRect').mockImplementation(
          () =>
            new DOMRect(16 + index * width - strip.scrollLeft, 0, width, 200),
        );
      });
      function scroll(left: number) {
        strip.scrollLeft = left;
        fireEvent.scroll(strip);
      }
      function expectLane(index: number) {
        act(() => {
          vi.advanceTimersToNextFrame();
        });
        expect(
          screen.getByRole('button', {
            pressed: true,
            name: new RegExp(`^${labels[index]} ·`),
          }),
        ).toBeTruthy();
        expect(
          lanes.filter((element) => !element.hasAttribute('inert')),
        ).toEqual([lanes[index]]);
      }

      scroll(0);
      expectLane(0);
      scroll(0);
      // The last snap point can be just beyond the scroll limit.
      scroll(3 * width - 1);
      expectLane(3);
      scroll(1.6 * width);
      expectLane(2);
      scroll(1.5 * width);
      expectLane(2);

      // A queued scroll must read the position after a later press.
      scroll(0);
      fireEvent.click(screen.getByRole('button', { name: 'Done · 1' }));
      expect(strip.scrollLeft).toBe(3 * width);
      expectLane(3);
      scroll(width);
      expectLane(1);

      // Resizing can leave the previous pixel offset in place or clamp
      // it to the end. Either way it is not a swipe to a different lane.
      for (const index of [0, 1, 2, 3]) {
        scroll(index * width);
        expectLane(index);
        for (const nextWidth of [668, 358, 668, 358]) {
          width = nextWidth;
          if (strip.scrollLeft > 3 * width) {
            scroll(3 * width);
            expectLane(index);
          }
          resize();
          expectLane(index);
          expect(strip.scrollLeft).toBe(index * width);
        }
      }
      scroll(2 * width);
      expectLane(2);
      const moved = [task('finished', { status: 'review' })];
      given({ tasks: moved });
      rerender(<Harness tasks={moved} />);
      expectLane(2);
      expect(cardTitles('In review')).toEqual(['Work finished']);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('a card’s right-click', () => {
  const menuRows = () =>
    within(screen.getByRole('menu'))
      .getAllByRole('menuitem')
      .map((row) => row.textContent);

  const rightClick = (name: string) =>
    fireEvent.contextMenu(screen.getByRole('link', { name }), {
      button: 2,
      clientX: 9,
      clientY: 9,
    });
  const choose = (name: string) =>
    fireEvent.click(screen.getByRole('menuitem', { name }));

  test('a Task with no agent offers Copy link and only the moves its status allows', async () => {
    const tasks = [task('todo', { status: 'todo', agentId: undefined })];
    given({ tasks });
    const onOpenTask = vi.fn();
    render(<Harness tasks={tasks} onOpenTask={onOpenTask} />);
    rightClick('Work todo');
    expect(menuRows()).toEqual([
      'Open Task',
      'Open in a new tab',
      'Copy link',
      'In progress',
      'Blocked',
      'Backlog',
      'Canceled',
    ]);
    expect(screen.getByText('Move to')).toBeTruthy();
    const newTab = vi.spyOn(window, 'open').mockReturnValue(null);
    try {
      choose('Open in a new tab');
      expect(newTab).toHaveBeenCalledWith(
        `${window.location.origin}/tasks/todo`,
        '_blank',
        'noopener,noreferrer',
      );
    } finally {
      newTab.mockRestore();
    }
    rightClick('Work todo');
    choose('Copy link');
    expect(copyLink).toHaveBeenCalledWith(
      `${window.location.origin}/tasks/todo`,
    );
    rightClick('Work todo');
    choose('In progress');
    await vi.waitFor(() =>
      expect(writeStatus).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 'todo', status: 'in_progress' }),
      ),
    );
    expect(onOpenTask).not.toHaveBeenCalled();
  });

  test('Canceled asks first, and changes nothing until it is confirmed', async () => {
    const tasks = [task('todo', { status: 'todo' })];
    given({ tasks });
    render(<Harness tasks={tasks} />);
    rightClick('Work todo');
    choose('Canceled');
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Cancel this Task?',
    });
    expect(writeStatus).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirm).getByRole('button', { name: 'Cancel Task' }),
    );
    await vi.waitFor(() =>
      expect(writeStatus).toHaveBeenCalledWith(
        expect.objectContaining({ taskId: 'todo', status: 'canceled' }),
      ),
    );
  });

  test('a refused move says so on the card', async () => {
    writeStatus.mockRejectedValue(
      new StationHttpError(409, 'refused', {
        code: 'task_status_locked',
        persisted: false,
        details: {},
      }),
    );
    const tasks = [task('todo', { status: 'todo' })];
    given({ tasks });
    render(<Harness tasks={tasks} />);
    rightClick('Work todo');
    choose('Blocked');
    const card = screen.getByRole('article');
    await vi.waitFor(() => expect(card.textContent).toContain('Not moved'));
    expect(card.textContent).toContain('Not moved: still starting.');
    writeStatus.mockResolvedValue({});
    rightClick('Work todo');
    choose('Blocked');
    await vi.waitFor(() => expect(card.textContent).not.toContain('Not moved'));
    expect(writeStatus).toHaveBeenCalledTimes(2);
  });

  test('a refusal goes once the Task has started, and once it moves', async () => {
    writeStatus.mockRejectedValue(
      new StationHttpError(409, 'refused', {
        code: 'task_status_locked',
        persisted: false,
        details: {},
      }),
    );
    const show = (overrides: Partial<TaskRecord>) => {
      const tasks = [task('todo', overrides)];
      given({ tasks });
      return <Harness tasks={tasks} />;
    };
    const { rerender } = render(show({ status: 'todo' }));
    const says = () => screen.getByRole('article').textContent;
    const refuse = async () => {
      rightClick('Work todo');
      choose('Blocked');
      await vi.waitFor(() => expect(says()).toContain('Not moved'));
    };
    await refuse();
    // The page learns that it is starting: that is what the notice says.
    rerender(show({ status: 'todo', statusLocked: true }));
    expect(says()).toContain('Not moved');
    rerender(show({ status: 'todo' }));
    expect(says()).not.toContain('Not moved');
    await refuse();
    rerender(show({ status: 'in_progress' }));
    expect(says()).not.toContain('Not moved');
  });

  test('after a refusal the board fetches the Task as it is, and its card goes there', async () => {
    writeStatus.mockRejectedValue(
      new StationHttpError(409, 'refused', {
        code: 'task_status_transition_refused',
        persisted: false,
        details: { from: 'in_progress', to: 'blocked' },
      }),
    );
    let stored = [task('todo', { status: 'todo' })];
    given({ tasks: stored });
    const answers: (() => void)[] = [];
    const read = vi.fn(async () => {
      if (read.mock.calls.length > 1)
        await new Promise<void>((answer) => void answers.push(answer));
      return stored;
    });
    function Page() {
      const { data } = useQuery({ queryKey: ['tasks', 'demo'], queryFn: read });
      return data ? <Harness tasks={data} /> : null;
    }
    render(<Page />);
    const lane = () =>
      screen
        .getByRole('article')
        .closest('section')
        ?.getAttribute('aria-label');
    await screen.findByRole('article');
    expect(lane()).toBe('To do');
    // Another device moves it; this page doesn't know yet.
    stored = [task('todo', { status: 'in_progress' })];
    rightClick('Work todo');
    choose('Blocked');
    expect(await screen.findByText('Not moved: now In progress.')).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => answers.forEach((answer) => void answer()));
    await vi.waitFor(() => expect(lane()).toBe('In progress'));
    expect(screen.getByRole('article').textContent).not.toContain('Not moved');
  });

  test.each([
    ['a Task that is starting', { status: 'todo', statusLocked: true }],
    ['a done Task', { status: 'done' }],
  ] as const)('%s cannot be moved', (_name, overrides) => {
    const tasks = [task('fixed', overrides as Partial<TaskRecord>)];
    given({ tasks });
    render(<Harness tasks={tasks} />);
    rightClick('Work fixed');
    expect(menuRows()).toContain('Copy link');
    expect(screen.queryByText('Move to')).toBeNull();
  });

  test('collects the card’s own actions, and opening the menu opens nothing', () => {
    const tasks = [task('todo', { status: 'todo' })];
    given({
      tasks,
      pullRequests: { todo: [pr('12', { readiness: 'clean' })] },
    });
    const onAction = vi.fn();
    const onOpenTask = vi.fn();
    render(
      <Harness tasks={tasks} onAction={onAction} onOpenTask={onOpenTask} />,
    );
    const card = screen.getByRole('article');
    const button = card.querySelector('.task-card__action button');
    fireEvent.contextMenu(card, { button: 2, clientX: 9, clientY: 9 });
    expect(menuRows()).toEqual([
      'Open Task',
      ...(button ? [button.textContent] : []),
      'Open PR #12',
      'Open in a new tab',
      'Copy link',
      'In progress',
      'Blocked',
      'Backlog',
      'Canceled',
    ]);
    expect(onOpenTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open Task' }));
    expect(onOpenTask).toHaveBeenCalledWith('todo');
  });

  test('a GitLab merge request is named the way GitLab does', () => {
    const tasks = [task('todo', { status: 'todo' })];
    given({
      tasks,
      pullRequests: {
        todo: [
          {
            ...pr('12', { readiness: 'clean' }),
            provider: 'gitlab',
            host: 'gitlab.com',
          },
        ],
      },
    });
    render(<Harness tasks={tasks} />);
    rightClick('Work todo');
    expect(menuRows()).toContain('Open MR !12');
    expect(menuRows()).not.toContain('Open PR #12');
  });

  test('Mark done from the menu still asks first', async () => {
    const tasks = [task('review', { status: 'review' })];
    given({
      tasks,
      pullRequests: { review: [pr('7', { pullRequestState: 'MERGED' })] },
    });
    render(<Harness tasks={tasks} />);
    rightClick('Work review');
    // Done is offered once.
    expect(menuRows()).not.toContain('Done');
    choose('Mark done');
    const confirm = await screen.findByRole('dialog', {
      name: 'Mark this Task done?',
    });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  test('an action already running is refused in the menu too', () => {
    const tasks = [task('todo', { status: 'todo' })];
    given({ tasks });
    const onAction = vi.fn();
    render(
      <Harness
        tasks={tasks}
        onAction={onAction}
        pendingTaskIds={new Set(['todo'])}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('article'), {
      button: 2,
      clientX: 9,
      clientY: 9,
    });
    choose('Start');
    expect(onAction).not.toHaveBeenCalled();
  });
});
