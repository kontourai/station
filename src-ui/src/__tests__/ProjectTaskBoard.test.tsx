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
  fireEvent,
  render as renderUI,
  screen,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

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

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => undefined,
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
      within(lane('In progress')).getByText('Waiting on you'),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    const shelf = screen.getByRole('button', {
      name: /Blocked · 1 · 1 waiting on you/,
    });
    expect(shelf.getAttribute('aria-expanded')).toBe('false');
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
    expect(within(card).getByText('Working')).toBeTruthy();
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
    expect(within(lane('In progress')).getByText('Working')).toBeTruthy();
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
});

describe('a card’s right-click', () => {
  const menuRows = () =>
    within(screen.getByRole('menu'))
      .getAllByRole('menuitem')
      .map((row) => row.textContent);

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
    ]);
    expect(onOpenTask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open Task' }));
    expect(onOpenTask).toHaveBeenCalledWith('todo');
  });

  test('Mark done from the menu still asks first', async () => {
    const tasks = [task('review', { status: 'review' })];
    given({
      tasks,
      pullRequests: { review: [pr('7', { pullRequestState: 'MERGED' })] },
    });
    render(<Harness tasks={tasks} />);
    fireEvent.contextMenu(screen.getByRole('link', { name: 'Work review' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark done' }));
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
    for (const row of screen.getAllByRole('menuitem').slice(1))
      fireEvent.click(row);
    expect(onAction).not.toHaveBeenCalled();
  });
});
