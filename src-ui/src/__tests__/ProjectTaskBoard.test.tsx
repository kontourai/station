/** @vitest-environment jsdom */
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import {
  deriveTaskLane,
  partitionTaskBoard,
  type TaskPullRequestFact,
  type TaskPullRequestFactsProjection,
} from '@kontourai/station-contracts/task-lane';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render as renderUI,
  screen,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  // The board model reads the previews (#5869); none is on here.
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useOrchestrationSessionActivityQuery: vi.fn(),
  useOrchestrationSessionsQuery: vi.fn(),
  useTaskPullRequestFactsQuery: vi.fn(),
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...sdk,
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

  test('a pending approval flags its status lane and a closed Blocked shelf counts waiting work', () => {
    const pending = session('run', {
      lifecycleState: 'review_pending',
      pendingReview: true,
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

  test('a phone selects the requested lane and exposes the lane picker counts', () => {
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

  describe('a phone whose lane reports arrive late', () => {
    const WIDTH = 360;
    const LANES = ['To do', 'In progress', 'In review', 'Done'];
    let report: (() => void) | undefined;
    let entries: { target: Element; isIntersecting: boolean }[] = [];

    beforeEach(() => {
      entries = [];
      vi.stubGlobal(
        'matchMedia',
        vi.fn(() => ({
          matches: true,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(callback: (entries: unknown[]) => void) {
            report = () =>
              callback(
                entries.map((entry) => ({
                  ...entry,
                  intersectionRatio: entry.isIntersecting ? 1 : 0,
                })),
              );
          }
          observe() {}
          disconnect() {}
        },
      );
      // jsdom has no layout: lanes stand side by side, moved by the strip.
      vi.spyOn(
        HTMLElement.prototype,
        'getBoundingClientRect',
      ).mockImplementation(function (this: HTMLElement) {
        const at = LANES.indexOf(this.getAttribute('aria-label') ?? '');
        const left = at < 0 ? 0 : at * WIDTH - this.parentElement!.scrollLeft;
        return new DOMRect(left, 0, WIDTH, 600);
      });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const board = (selectedLane?: 'in_review') => (
      <ProjectTaskBoard
        partition={partitionTaskBoard([])}
        derivations={new Map()}
        presentations={new Map()}
        tasks={new Map()}
        settled
        selectedLane={selectedLane}
        onOpenTask={vi.fn()}
        onAction={vi.fn()}
      />
    );
    const press = (name: string) =>
      fireEvent.click(screen.getByRole('button', { name: `${name} · 0` }));
    const shown = () =>
      LANES.filter(
        (name) =>
          screen
            .getByRole('button', { name: `${name} · 0` })
            .getAttribute('aria-pressed') === 'true',
      );
    /** What the observer saw at an earlier moment, delivered now. */
    const saw = (name: string) =>
      entries.push(
        ...LANES.map((other) => ({
          target: lane(other),
          isIntersecting: other === name,
        })),
      );

    test('a report about the lane pressed before does not undo a press', () => {
      render(board());
      press('To do');
      saw('To do');
      press('Done');
      act(() => report!());
      expect(shown()).toEqual(['Done']);
      expect(lane('Done').hasAttribute('inert')).toBe(false);

      // Swiping still chooses the lane.
      lane('Done').parentElement!.scrollLeft = WIDTH;
      entries = [];
      saw('In progress');
      act(() => report!());
      expect(shown()).toEqual(['In progress']);
    });

    test('a press holds when one report carries both moments, oldest first', () => {
      render(board());
      press('To do');
      press('Done');
      // A busy page delivers what it saw in between in a single call.
      entries = [
        { target: lane('To do'), isIntersecting: true },
        { target: lane('To do'), isIntersecting: false },
        { target: lane('Done'), isIntersecting: true },
      ];
      act(() => report!());
      expect(shown()).toEqual(['Done']);
      expect(lane('Done').hasAttribute('inert')).toBe(false);
    });

    test('nor does it undo a lane chosen from outside', () => {
      const view = render(board());
      saw('To do');
      view.rerender(board('in_review'));
      act(() => report!());
      expect(shown()).toEqual(['In review']);
    });
  });
});
