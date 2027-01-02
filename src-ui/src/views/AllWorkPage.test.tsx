/** @vitest-environment jsdom */
import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  type NeedsYouRead,
  needsYou,
} from '@kontourai/station-contracts/attention';
import type {
  OrchestrationSessionSummary,
  TaskListRecord,
} from '@kontourai/station-sdk';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { sessionSummary } from '../__tests__/helpers/session-summary';
import { PageFrame } from '../components/page-frame';
import AllWorkPage from './AllWorkPage';
import { projectTaskRows } from './home/dashboard/home-dashboard-model';

const sessions = vi.hoisted((): OrchestrationSessionSummary[] => []);
const data = vi.hoisted(() => ({
  tasks: [] as TaskListRecord[],
  attention: { items: [] } as NeedsYouRead | undefined,
  attentionError: null as Error | null,
  previews: new Set<string>(),
  error: null as Error | null,
  refetch: vi.fn(),
  refetchRequests: vi.fn(),
  navigate: vi.fn(),
  setLayout: vi.fn(),
}));

vi.mock('../contexts/ApiBaseContext', async (load) => ({
  ...(await load<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => ({ isCurrent: () => true }),
}));
vi.mock('@kontourai/station-sdk', async (load) => ({
  ...(await load<typeof import('@kontourai/station-sdk')>()),
  useAttentionQuery: () => ({
    data: data.attention,
    error: data.attentionError,
    dataUpdatedAt: new Date(2026, 11, 5, 9, 42).getTime(),
    refetch: data.refetchRequests,
  }),
  useTasksQuery: () => ({
    data: data.tasks,
    error: data.error,
    dataUpdatedAt: new Date(2026, 11, 5, 10, 15).getTime(),
    refetch: data.refetch,
  }),
  useOrchestrationSessionsQuery: () => ({ data: sessions }),
}));
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [
    { slug: 'writer', name: 'Writer' },
    { slug: 'reviewer', name: 'Reviewer' },
  ],
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({
    data: [
      { id: 'project-a', slug: 'web', name: 'Website' },
      { id: 'project-b', slug: 'app', name: 'Mobile app' },
      { id: 'project-c', slug: 'docs', name: 'Docs', kind: 'member-project' },
      {
        id: 'project-d',
        slug: 'archive',
        name: 'Old site',
        lifecycle: { state: 'paused', changedAt: '2026-12-20T10:00:00.000Z' },
      },
    ],
  }),
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => data.previews,
}));
vi.mock('./work-follow-up/LazyWorkMap', () => ({
  LazyWorkMap: ({
    slug,
    projectPicker,
  }: {
    slug?: string;
    projectPicker?: import('react').ReactNode;
  }) => (
    <>
      {projectPicker}
      <span>Follow-ups for {slug ?? 'all'}</span>
    </>
  ),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({
    navigate: data.navigate,
    setLayout: data.setLayout,
    updateParams: (changes: Record<string, string | null>) => {
      const url = new URL(location.href);
      for (const [k, v] of Object.entries(changes)) {
        if (v === null) url.searchParams.delete(k);
        else url.searchParams.set(k, v);
      }
      history.replaceState({}, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    },
  }),
}));

function task(
  title: string,
  status: TaskListRecord['status'] = 'todo',
  projectId = 'web',
): TaskListRecord {
  return {
    id: title,
    projectId,
    title,
    description: '',
    status,
    priority: 'normal',
    createdBy: 'user',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
  };
}

const writer = agentId('writer');
sessions.push(
  sessionSummary({
    threadId: 'first',
    currentSessionId: 'next',
    assignedAgentSlug: writer,
  }),
  sessionSummary({
    threadId: 'next',
    assignedAgentSlug: agentId('reviewer'),
    lifecycleState: 'completed',
    provider: 'codex',
  }),
  sessionSummary({
    threadId: 'editing',
    conversationId: 'draft',
    assignedAgentSlug: writer,
    lifecycleState: 'running',
    hasActiveTurn: true,
    provider: 'codex',
  }),
);

afterEach(() => {
  data.error = null;
  data.attention = { items: [] };
  data.attentionError = null;
  data.previews.clear();
  history.replaceState({}, '', '/');
  vi.clearAllMocks();
});

function chooseState(name: string) {
  fireEvent.click(screen.getByRole('button', { name: /^Task state,/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}

function chooseProject(name: string) {
  fireEvent.click(screen.getByRole('button', { name: /^Project,/ }));
  const picker = within(screen.getByRole('dialog', { name: 'Project' }));
  fireEvent.change(picker.getByLabelText('Filter projects'), {
    target: { value: name },
  });
  fireEvent.click(picker.getByRole('button', { name }));
}

test('open Tasks start with questions across Projects and each link opens that Task', () => {
  data.attention = {
    items: [
      {
        id: 'task-question:date',
        kind: 'task-question',
        title: 'Which day?',
        createdAt: '2026-12-21T11:00:00.000Z',
        updatedAt: '2026-12-21T11:00:00.000Z',
        openHref: '/',
        source: { taskId: 'Choose a date', key: 'date', version: 1 },
      },
    ],
  };
  data.tasks = [
    task('Check links', 'blocked'),
    task('Update icons', 'done'),
    task('Remove banner', 'canceled'),
    {
      ...task('Choose a date', 'todo', 'app'),
      updatedAt: '2026-12-21T11:00:00.000Z',
    },
  ];
  render(<AllWorkPage />);
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(2);
  expect(within(links[0]).getByText('Choose a date')).toBeTruthy();
  expect(within(links[0]).getByText('Mobile app')).toBeTruthy();
  expect(within(links[1]).getByText('Blocked')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Needs you/ }));
  expect(screen.getAllByRole('link')).toHaveLength(1);
  fireEvent.click(screen.getByRole('link'));
  expect(data.navigate).toHaveBeenCalledWith('/tasks/Choose%20a%20date');
  fireEvent.click(screen.getByRole('button', { name: /Needs you/ }));
  chooseState('All states');
  expect(screen.getAllByRole('link')).toHaveLength(4);
  chooseProject('Mobile app');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByText('Choose a date')).toBeTruthy();
});

test('Waiting excludes active chats and requests in a continued run, even when a Task is blocked', () => {
  data.tasks = [
    {
      ...task('Run tests', 'blocked'),
      workChatConversationIds: ['setup', 'draft'],
    },
    { ...task('Approve changes', 'blocked'), sessionId: 'first' },
    { ...task('Read draft', 'review'), openQuestionCount: 1 },
    task('Check links', 'blocked'),
    task('Canceled', 'canceled'),
  ];
  const request = {
    id: 'needs_input:next',
    kind: 'needs_input',
    title: 'Can I publish?',
    createdAt: '2026-12-21T11:00:00.000Z',
    updatedAt: '2026-12-21T11:00:00.000Z',
    sessionId: 'next',
    openHref: '/',
    source: { threadId: 'next' },
  } as const;
  data.attention = { items: [request] };
  const { rerender } = render(<AllWorkPage />);
  chooseState('Waiting');
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.getByText('Read draft')).toBeTruthy();
  expect(screen.getByText('Check links')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Needs you' }));
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByText('Approve changes')).toBeTruthy();
  expect(screen.queryByText('Read draft')).toBeNull();
  data.attention = {
    items: [{ ...request, snoozedUntil: '2027-01-01T00:00:00.000Z' }],
  };
  rerender(<AllWorkPage />);
  expect(screen.getByText('Nothing matches these filters')).toBeTruthy();
});

test('a missing or refused request read cannot report an empty Needs you list', () => {
  data.tasks = [task('Review costs', 'review')];
  data.attention = undefined;
  const { rerender } = render(<AllWorkPage />);
  fireEvent.click(screen.getByRole('button', { name: 'Needs you' }));
  expect(screen.queryByText('Nothing matches these filters')).toBeNull();
  data.attention = { items: [] };
  data.attentionError = new StationHttpError(403, 'Access denied');
  rerender(<AllWorkPage />);
  expect(screen.getByText("Couldn't load requests")).toBeTruthy();
  expect(screen.queryByText('Nothing matches these filters')).toBeNull();
});

test('a refresh that fails keeps the list and says so once, under it', () => {
  data.tasks = [task('Review costs', 'review')];
  data.error = new Error('offline');
  data.attention = { items: [] };
  data.attentionError = new Error('offline');
  const { rerender } = render(<AllWorkPage />);
  const row = screen.getByRole('link', { name: /Review costs/ });
  const refresh = screen.getByRole('button', { name: 'Refresh' });
  // One note for both failures, dated by the older answer.
  const age = screen.getByText(/^As of \S/);
  const clock = new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
  expect(age.textContent).toContain(clock.format(new Date(2026, 11, 5, 9, 42)));
  expect(age.closest('[role="status"]')?.contains(refresh)).toBe(true);
  expect(
    row.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(refresh);
  expect(data.refetch).toHaveBeenCalledOnce();
  expect(data.refetchRequests).toHaveBeenCalledOnce();
  data.error = null;
  data.attentionError = null;
  rerender(<AllWorkPage />);
  expect(screen.queryByText(/^As of /)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
});

test('300 Tasks are searched before paging, including older finished Tasks', () => {
  data.tasks = Array.from({ length: 299 }, (_, i) => task(`Booking ${i}`));
  data.tasks.push(task('Weekend refunds', 'done'));
  render(
    <PageFrame spec={{ title: 'All Tasks' }} routeIdentity="all-work">
      <AllWorkPage />
    </PageFrame>,
  );
  const heading = screen.getByRole('heading', { name: 'All Tasks' });
  expect(heading.textContent).toContain('299');
  expect(screen.getAllByRole('link')).toHaveLength(50);
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(screen.getAllByRole('link')).toHaveLength(100);
  chooseState('All states');
  expect(screen.getAllByRole('link')).toHaveLength(50);
  fireEvent.change(screen.getByRole('searchbox'), {
    target: { value: 'REFUNDS' },
  });
  expect(screen.getAllByRole('link')).toHaveLength(1);
  expect(screen.getByText('Weekend refunds')).toBeTruthy();
  expect(heading.textContent).toContain('All Tasks 1');
  chooseState('To do');
  expect(heading.textContent).toContain('All Tasks 0');
  fireEvent.click(screen.getByRole('button', { name: 'Show all Tasks' }));
  expect(screen.getAllByRole('link')).toHaveLength(50);
});

test('a failed Task read offers recovery instead of claiming no Tasks exist', () => {
  data.tasks = [];
  data.error = new Error('offline');
  render(<AllWorkPage />);
  expect(screen.queryByText('No Tasks yet')).toBeNull();
  fireEvent.click(screen.getByRole('button'));
  expect(data.refetch).toHaveBeenCalledOnce();
});

test('the current run names the reviewer, with the assigned agent on a Task question and no mark on unassigned work', () => {
  data.tasks = [
    {
      ...task('Check totals', 'review', 'project-a'),
      sessionId: 'first',
      agentId: 'writer',
    },
    { ...task('Choose an address'), agentId: 'writer', openQuestionCount: 1 },
    task('Update colors', 'todo', 'app'),
  ];
  render(<AllWorkPage />);
  const review = screen.getByRole('link', { name: /Check totals/ });
  expect(within(review).getByRole('img', { name: 'Reviewer' })).toBeTruthy();
  expect(
    within(screen.getByRole('link', { name: /Choose an address/ })).getByRole(
      'img',
      { name: 'Writer' },
    ),
  ).toBeTruthy();
  expect(
    within(screen.getByRole('link', { name: /Update colors/ })).queryByRole(
      'img',
    ),
  ).toBeNull();
  chooseProject('Website');
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(within(review).getByText('Website')).toBeTruthy();
});

test('a second chat identifies the working agent only while it belongs to one Task', () => {
  const entry = {
    ...task('Review draft', 'blocked'),
    workChatConversationIds: ['first', 'draft'],
  };
  data.tasks = [entry];
  const { rerender } = render(<AllWorkPage />);
  const review = () =>
    within(screen.getByRole('link', { name: /Review draft/ }));
  expect(review().getByRole('img', { name: 'Writer' })).toBeTruthy();

  data.attention = {
    items: [
      {
        id: 'needs_input:editing',
        kind: 'needs_input',
        title: 'Use this headline?',
        createdAt: '2026-12-21T11:00:00.000Z',
        updatedAt: '2026-12-21T11:00:00.000Z',
        sessionId: 'editing',
        openHref: '/',
        source: { threadId: 'editing' },
      },
    ],
  };
  rerender(<AllWorkPage />);
  expect(review().getByText('Needs you')).toBeTruthy();
  data.tasks = [
    entry,
    { ...task('Check sources'), workChatConversationIds: ['draft'] },
  ];
  rerender(<AllWorkPage />);
  expect(review().getByText('Blocked')).toBeTruthy();
  expect(review().queryByRole('img')).toBeNull();
  expect(
    within(screen.getByRole('link', { name: /Check sources/ })).queryByRole(
      'img',
    ),
  ).toBeNull();
});

test('Choose a Project opens the empty Project’s Tasks with the new title ready', async () => {
  data.tasks = [];
  render(
    <PageFrame spec={{ title: 'All Tasks' }} routeIdentity="all-work">
      <AllWorkPage />
    </PageFrame>,
  );
  expect(
    screen.getByRole('heading', { name: 'All Tasks' }).textContent?.trim(),
  ).toBe('All Tasks');
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(
    screen.queryByRole('button', { name: /^(Project|Task state),/ }),
  ).toBeNull();
  expect(screen.queryByRole('button', { name: /Needs you/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Choose a Project' }));
  const website = await screen.findByRole('menuitem', { name: 'Website' });
  expect(screen.getByRole('menuitem', { name: 'Mobile app' })).toBeTruthy();
  expect(screen.getAllByRole('menuitem')).toHaveLength(2);
  fireEvent.click(website);
  expect(data.setLayout).toHaveBeenCalledWith('web', 'tasks', {
    newTask: true,
  });
});

test('a Project with only finished Tasks still has all filters', () => {
  data.tasks = [task('Old receipt', 'done')];
  render(<AllWorkPage />);
  expect(screen.getByText('Nothing matches these filters')).toBeTruthy();
  chooseState('All states');
  expect(screen.getByRole('link', { name: /Old receipt/ })).toBeTruthy();
});

test('saved follow-ups can be reached for a Project even when it has no Tasks', () => {
  data.tasks = [];
  const { rerender } = render(<AllWorkPage />);
  expect(screen.getByText('No Tasks yet')).toBeTruthy();
  expect(screen.queryByText(/Follow-ups for/)).toBeNull();
  data.previews.add('work-follow-up');
  rerender(<AllWorkPage />);
  expect(screen.getByText('Follow-ups for all')).toBeTruthy();
  chooseProject('Mobile app');
  expect(screen.getByText('Follow-ups for app')).toBeTruthy();
});

test('a refused refresh hides previously cached Task titles', () => {
  data.tasks = [task('Private audit')];
  const { rerender } = render(<AllWorkPage />);
  expect(screen.getByText('Private audit')).toBeTruthy();
  data.error = new StationHttpError(403, 'Access denied');
  rerender(<AllWorkPage />);
  expect(screen.queryByText('Private audit')).toBeNull();
  expect(screen.getByText("Couldn't load Tasks")).toBeTruthy();
});

test('Home and All Tasks say the same numbers for the same Tasks', () => {
  data.tasks = [
    // Two chats, one of them at work: open, and waiting for nobody.
    {
      ...task('Run tests', 'blocked'),
      workChatConversationIds: ['setup', 'draft'],
    },
    task('Check links', 'blocked'),
    task('Read draft', 'review', 'app'),
    // Its run asks something, so it needs a person and does not wait.
    { ...task('Approve changes', 'blocked', 'app'), sessionId: 'first' },
    task('Update icons'),
    task('Publish', 'done'),
    task('Old banner', 'canceled', 'app'),
  ];
  data.attention = {
    items: [
      {
        id: 'needs_input:next',
        kind: 'needs_input',
        title: 'Can I publish?',
        createdAt: '2026-12-21T11:00:00.000Z',
        updatedAt: '2026-12-21T11:00:00.000Z',
        sessionId: 'next',
        openHref: '/',
        source: { threadId: 'next' },
      },
    ],
  };
  const home = () =>
    projectTaskRows(data.tasks, sessions, needsYou(data.attention), [
      { slug: 'web' },
      { slug: 'app' },
    ]);
  const listed = (state: string, project: string) => {
    history.replaceState({}, '', `/tasks?state=${state}&project=${project}`);
    const view = render(<AllWorkPage />);
    const count = screen.queryAllByRole('link').length;
    view.unmount();
    return count;
  };
  for (const { slug = '', open } of home()) {
    expect(listed('open', slug), `${slug} open`).toBe(open);
    expect(listed('waiting', slug), `${slug} waiting`).toBe(1);
  }
  expect(home().map(({ slug, open }) => [slug, open])).toEqual([
    ['web', 3],
    ['app', 2],
  ]);

  // Until the bell has answered nobody says that a Task waits.
  data.attention = undefined;
  expect(listed('waiting', 'web')).toBe(0);
});
