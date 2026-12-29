/** @vitest-environment jsdom */
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactElement } from 'react';
import { expect, test, vi } from 'vitest';
import type { HomeStartComposer } from '../components/home/HomeStartComposer';
import { NavigationProvider } from '../contexts/NavigationContext';
import { navigationStore } from '../contexts/navigation-store';
import * as device from '../hooks/useIsMobile';
import {
  rememberSettledHeight,
  resetSettledHeightsForTest,
} from '../lib/settled-height';
import * as startup from '../lib/startup-presentation';
import { ProjectOverviewSection } from '../views/project-page/ProjectOverviewSection';

const fixture = vi.hoisted(() => {
  const tasks: TaskRecord[] = [];
  const sessions: OrchestrationSessionSummary[] = [];
  return {
    tasks,
    sessions,
    /** The Tasks read is still out. */
    tasksPending: false,
    shape: vi.fn(),
    readPullRequestFacts: vi.fn(() => ({ data: { tasks: {} } })),
  };
});
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useTasksQuery: () =>
    fixture.tasksPending
      ? { data: undefined, isSuccess: false, isPending: true }
      : { data: fixture.tasks, isSuccess: true },
  useOrchestrationSessionsQuery: () => ({
    data: fixture.sessions,
    isSuccess: true,
  }),
  useTaskPullRequestFactsQuery: fixture.readPullRequestFacts,
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({}) }));
vi.mock('../contexts/useShowSurface', () => ({
  useShowSurface: () => () => undefined,
}));
vi.mock('../components/home/HomeStartComposer', () => ({
  HomeStartComposer: ({
    projectPrompt,
    projectInputRef,
    onShapeTask,
    renderProjectLayout,
  }: ComponentProps<typeof HomeStartComposer>) =>
    renderProjectLayout?.(
      <>
        <textarea ref={projectInputRef} placeholder={projectPrompt} />
        <button type="button" onClick={() => onShapeTask?.('Plan the docs')}>
          {onShapeTask ? 'Create task' : 'Start'}
        </button>
      </>,
    ),
}));
vi.mock('../lib/task-shaping', () => ({ requestTaskShaping: fixture.shape }));

const now = '2026-11-10T00:00:00.000Z';
const project = {
  id: 'docs-id',
  slug: 'docs',
  name: 'Docs Site',
  workingDirectory: '/fixture/docs',
  createdAt: now,
  updatedAt: now,
};
const props = { project, layouts: [] };
const tree = () => (
  <NavigationProvider>
    <ProjectOverviewSection {...props} />
  </NavigationProvider>
);

function renderOverview(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

function chat(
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
    createdAt: now,
    updatedAt: now,
    projectSlug: 'docs',
    ...overrides,
  };
}

function task(id: string): TaskRecord {
  return {
    id,
    projectId: 'docs-id',
    title: id === 'waiting' ? 'Approve the draft' : 'Write docs',
    description: '',
    status: 'in_progress',
    priority: 'normal',
    createdBy: 'user',
    sessionId: `run-${id}`,
    createdAt: now,
    updatedAt: now,
  };
}

test('a Project ready under the startup dialog respects Tab and leaving the page', async () => {
  fixture.tasks = [];
  fixture.sessions = [];
  navigationStore.navigate('/projects/docs');
  const listeners = new Set<() => void>();
  const active = vi
    .spyOn(startup, 'initialStartupIsActive')
    .mockReturnValue(true);
  const after = vi
    .spyOn(startup, 'afterInitialStartup')
    .mockImplementation((run) => {
      listeners.add(run);
      return () => {
        listeners.delete(run);
      };
    });
  try {
    const user = userEvent.setup();
    const view = renderOverview(
      <>
        <button type="button">Skip to content</button>
        {tree()}
      </>,
    );
    const skip = screen.getByRole('button', { name: 'Skip to content' });
    expect(listeners.size).toBe(1);
    expect(document.activeElement).toBe(document.body);
    await user.tab();
    expect(document.activeElement).toBe(skip);
    for (const run of listeners) run();
    expect(document.activeElement).toBe(skip);
    view.unmount();
    expect(listeners.size).toBe(0);
  } finally {
    after.mockRestore();
    active.mockRestore();
  }
});

test('a phone waits for a tap before focusing an empty Project', () => {
  fixture.tasks = [];
  fixture.sessions = [];
  navigationStore.navigate('/projects/docs');
  const mobile = vi.spyOn(device, 'useIsMobile').mockReturnValue(true);
  try {
    renderOverview(tree());
    expect(screen.getByText('Docs Site is ready')).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Start a chat' }));
    expect(document.activeElement).toBe(
      screen.getByPlaceholderText('What should we do in Docs Site?'),
    );
  } finally {
    mobile.mockRestore();
  }
});

test('an empty Project arriving late preserves focus until the user asks to compose', () => {
  fixture.tasks = [];
  fixture.sessions = [];
  fixture.tasksPending = true;
  navigationStore.navigate('/projects/docs');
  const page = () => (
    <>
      <button type="button">Other view</button>
      {tree()}
    </>
  );
  try {
    const view = renderOverview(page());
    const other = screen.getByRole('button', { name: 'Other view' });
    other.focus();
    fixture.tasksPending = false;
    view.rerender(page());
    expect(screen.getByText('Docs Site is ready')).toBeTruthy();
    expect(document.activeElement).toBe(other);
    fireEvent.click(screen.getByRole('button', { name: 'Plan a task' }));
    expect(document.activeElement).toBe(
      screen.getByPlaceholderText('What should we do in Docs Site?'),
    );
  } finally {
    fixture.tasksPending = false;
  }
});

test('a new project offers its three steps and removes them after the first chat', () => {
  fixture.tasks = [];
  fixture.sessions = [];
  navigationStore.navigate('/projects/docs');
  const view = renderOverview(tree());
  expect(screen.getByText('Docs Site is ready')).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByPlaceholderText('What should we do in Docs Site?'),
  );
  expect(screen.getByRole('button', { name: 'Start a chat' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Plan a task' })).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Add files' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Plan a task' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
  expect(fixture.shape).toHaveBeenCalledWith({
    projectSlug: 'docs',
    initialPrompt: 'Plan the docs',
  });

  fixture.sessions = [chat('first-chat')];
  view.rerender(tree());
  expect(screen.queryByText('Docs Site is ready')).toBeNull();
  expect(screen.getByText('Recent chats')).toBeTruthy();
});

test('a busy overview offers Review for waiting work, one status per in-progress row and a failed-chat link', () => {
  fixture.tasks = [task('waiting'), task('running')];
  fixture.sessions = [
    chat('run-waiting', {
      lifecycleState: 'needs_input',
      transitionReason: 'input_requested',
    }),
    chat('run-running', { lifecycleState: 'running', hasActiveTurn: true }),
    chat('failed', { lifecycleState: 'failed' }),
  ];
  navigationStore.navigate('/projects/docs');
  renderOverview(tree());
  expect(screen.getByText('Waiting on you')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
  expect(screen.getByText('In progress')).toBeTruthy();
  const row = screen.getByRole('button', { name: 'Write docs' }).closest('li');
  expect(row?.querySelectorAll('.status-pill')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Why it failed' })).toBeTruthy();
});

test.each([
  [undefined, true, false],
  ['https://gitlab.example.test/docs/site', true, false],
  ['git@github.com:docs/site.git', false, false],
  ['git@github.com:docs/site.git', true, true],
])(
  'limits the Overview forge read for %s with visible work %s',
  (repositoryDisplay, hasWork, enabled) => {
    fixture.tasks = hasWork ? [task('working')] : [];
    fixture.sessions = [];
    fixture.readPullRequestFacts.mockClear();
    renderOverview(
      <NavigationProvider>
        <ProjectOverviewSection
          project={{ ...project, repositoryDisplay }}
          layouts={[]}
        />
      </NavigationProvider>,
    );
    expect(fixture.readPullRequestFacts).toHaveBeenLastCalledWith('docs', {
      enabled,
    });
  },
);

test('while Tasks are read the lists hold the height they last settled at, not a two-row placeholder', () => {
  resetSettledHeightsForTest();
  fixture.tasks.length = 0;
  fixture.sessions.splice(0, fixture.sessions.length, chat('recent'));
  fixture.tasksPending = true;
  try {
    // A first launch has no memory: the plain placeholder, then the lists.
    const first = renderOverview(tree());
    expect(screen.getByRole('status', { name: 'Loading Tasks' })).toBeTruthy();
    expect(
      (first.container.querySelector('.project-overview__lists') as HTMLElement)
        .style.height,
    ).toBe('');
    first.unmount();

    rememberSettledHeight('project-overview-lists:docs:wide', 240);
    const view = renderOverview(tree());
    const lists = view.container.querySelector(
      '.project-overview__lists',
    ) as HTMLElement;
    expect(lists.style.height).toBe('240px');
    expect(lists.style.overflow).toBe('hidden');
    expect(
      within(lists).getByRole('status', { name: 'Loading Tasks' }),
    ).toBeTruthy();
    // Recent chats waits for Tasks, so nothing lands above it later.
    expect(screen.queryByRole('heading', { name: 'Recent chats' })).toBeNull();

    fixture.tasksPending = false;
    view.rerender(tree());
    const settled = view.container.querySelector(
      '.project-overview__lists',
    ) as HTMLElement;
    expect(settled.style.height).toBe('');
    expect(screen.getByRole('heading', { name: 'Recent chats' })).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading Tasks' })).toBeNull();
  } finally {
    fixture.tasksPending = false;
    fixture.sessions.length = 0;
    resetSettledHeightsForTest();
  }
});
