/** @vitest-environment jsdom */

import type { TaskRecord } from '@kontourai/station-contracts/task-graph';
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
import { beforeEach, expect, test, vi } from 'vitest';
import { PageFrame } from '../components/page-frame';
import { openChatsStore } from '../contexts/open-chats-store';
import { setStreamConnectionState } from '../hooks/orchestration/streamConnectionState';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  answers: [] as unknown[],
  rename: vi.fn(),
  status: vi.fn(),
  plan: vi.fn(),
  commit: vi.fn(),
  refresh: vi.fn(),
  scopeCurrent: vi.fn(() => true),
  briefError: undefined as object | undefined,
  rereadBrief: vi.fn(),
  brief:
    '# Goal\nShip a calm chat room.\n\n## Done when\n- [x] Chat comes first\n- [ ] Answers return here',
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<object>()),
  getJson: mocks.get,
  useTaskTurnReferencesQuery: () => ({ data: mocks.answers }),
  mutateJson: mocks.rename,
  useUpdateTaskStatusMutation: () => ({
    mutateAsync: mocks.status,
    isPending: false,
  }),
}));
vi.mock('@kontourai/station-sdk/project-task-rooms', () => ({
  refetchAuthoritativeProjectTaskRoomDocument: mocks.refresh,
  usePlanProjectTaskRoomEditMutation: () => ({ mutateAsync: mocks.plan }),
  useSubmitProjectTaskRoomBatchMutation: () => ({ mutateAsync: mocks.commit }),
  useProjectTaskRoomDocumentQuery: () =>
    mocks.briefError
      ? { ...mocks.briefError, refetch: mocks.rereadBrief }
      : { data: { kind: 'snapshot', text: mocks.brief, revision: 'r1' } },
}));
vi.mock('@kontourai/station-sdk/task-outputs', async (actual) => ({
  ...(await actual<typeof import('@kontourai/station-sdk/task-outputs')>()),
  useTaskOutputsQuery: () => ({ data: [] }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station',
    authorityKey: 'owner',
    isCurrent: mocks.scopeCurrent,
  }),
}));
vi.mock('../workspace-panes/ProjectTaskRoomPresence', () => ({
  ProjectTaskRoomPresence: ({ compact }: { compact?: boolean }) => (
    <span>{compact ? 'Present avatars' : 'Here now'}</span>
  ),
}));
vi.mock('../views/project-page/ProjectTaskSharingControl', () => ({
  ProjectTaskSharingControl: () => <button type="button">Share Task</button>,
}));
vi.mock('../components/chat/LazyMarkdown', () => ({
  LazyMarkdown: ({ children }: { children: string }) => <div>{children}</div>,
}));

import {
  TaskRoomHeader,
  TaskRoomRail,
  unconfirmedPlanChat,
  useTaskRoomResults,
} from '../views/task-workspace/TaskRoomPage';

const task: TaskRecord = {
  id: 'task-1',
  projectId: 'project-1',
  title: 'Make the Task the room',
  description: '',
  priority: 'normal',
  status: 'in_progress',
  createdAt: '2026-10-15T10:00:00.000Z',
  updatedAt: '2026-10-15T10:00:00.000Z',
  createdBy: 'alice',
  workspaceBinding: { availability: 'available', branch: 'feat/room' },
};
function mount(children: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <PageFrame
        spec={{ title: 'Task', body: 'fill', flush: true }}
        routeIdentity="task:task-1"
      >
        {children}
      </PageFrame>
    </QueryClientProvider>,
  );
}
beforeEach(() => {
  mocks.briefError = undefined;
  mocks.rereadBrief.mockReset();
  mocks.brief =
    '# Goal\nShip a calm chat room.\n\n## Done when\n- [x] Chat comes first\n- [ ] Answers return here';
  mocks.rename
    .mockReset()
    .mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: task })),
    );
  mocks.status.mockReset().mockResolvedValue(task);
  mocks.plan.mockReset();
  mocks.commit.mockReset();
  mocks.refresh.mockReset();
  mocks.scopeCurrent.mockReset().mockReturnValue(true);
});
test('header edits the title and offers only permitted status transitions, sharing and details', async () => {
  const details = vi.fn();
  mount(
    <TaskRoomHeader
      task={task}
      projectId="project-1"
      projectSlug="project"
      onDetails={details}
    />,
  );
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
    task.title,
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Status: In progress. Change status' }),
  );
  expect(
    screen.getAllByRole('menuitem').map((item) => item.textContent),
  ).toEqual(['In review', 'Done', 'Blocked', 'Canceled']);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  expect(mocks.status).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole('button', { name: 'Status: In progress. Change status' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() =>
    expect(mocks.status).toHaveBeenCalledWith({
      taskId: task.id,
      status: 'done',
      requestScope: expect.objectContaining({ apiBase: 'http://station' }),
    }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Edit title: Make the Task the room' }),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: 'Task title' }),
    ),
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Task title' }), {
    target: { value: 'A calmer room' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save title' }));
  await waitFor(() =>
    expect(mocks.rename).toHaveBeenCalledWith(
      'http://station/api/tasks/task-1/title',
      'PATCH',
      expect.anything(),
      { title: 'A calmer room', expectedCreatedAt: task.createdAt },
    ),
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', {
        name: 'Edit title: Make the Task the room',
      }),
    ),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Edit title: Make the Task the room' }),
  );
  const titleInput = screen.getByRole('textbox', { name: 'Task title' });
  fireEvent.change(titleInput, { target: { value: 'Discard this title' } });
  fireEvent.keyDown(titleInput, { key: 'Escape' });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole('button', {
        name: 'Edit title: Make the Task the room',
      }),
    ),
  );
  expect(mocks.rename).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Task actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Task details' }));
  expect(details).toHaveBeenCalledOnce();
});
test('the status menu omits moves within the current board group', () => {
  mount(
    <TaskRoomHeader
      task={{ ...task, status: 'verification' }}
      projectId="project-1"
      projectSlug="project"
      onDetails={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole('button', { name: /^Status: .*Change status$/ }),
  );
  expect(
    screen.getAllByRole('menuitem').map((item) => item.textContent),
  ).toEqual(['In progress', 'Done', 'Blocked', 'Canceled']);
});

test('Cancel from the status menu keeps the Task until confirmed', async () => {
  mount(
    <TaskRoomHeader
      task={task}
      projectId="project-1"
      projectSlug="project"
      onDetails={() => {}}
    />,
  );
  const chooseCancel = () => {
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Status: In progress. Change status',
      }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Canceled' }));
  };
  chooseCancel();
  expect(
    screen.getByRole('alertdialog', { name: 'Cancel this Task?' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Keep Task' }));
  expect(mocks.status).not.toHaveBeenCalled();
  chooseCancel();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel Task' }));
  await waitFor(() =>
    expect(mocks.status).toHaveBeenCalledExactlyOnceWith({
      taskId: task.id,
      status: 'canceled',
      requestScope: expect.objectContaining({ apiBase: 'http://station' }),
    }),
  );
});

test('Goal and Done when come from the plan and checking an item writes the exact plan', async () => {
  const brief = vi.fn();
  mocks.refresh.mockResolvedValue({
    kind: 'snapshot',
    revision: 'r1',
    text: mocks.brief,
  });
  mocks.plan.mockResolvedValue({
    kind: 'planned',
    intentId: 'checklist-fixture',
    digest: 'edit-digest',
  });
  mocks.commit.mockResolvedValue({ kind: 'committed' });
  mount(<TaskRoomRail task={task} onBrief={brief} />);
  expect(screen.getByText('Ship a calm chat room.')).toBeTruthy();
  expect(
    (
      screen.getByRole('checkbox', {
        name: 'Chat comes first',
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  const unchecked = screen.getByRole('checkbox', {
    name: 'Answers return here',
  });
  expect((unchecked as HTMLInputElement).checked).toBe(false);
  fireEvent.click(unchecked);
  await waitFor(() =>
    expect(mocks.commit).toHaveBeenCalledWith({
      intentId: 'checklist-fixture',
      intentDigest: 'edit-digest',
      requestScope: expect.objectContaining({ authorityKey: 'owner' }),
    }),
  );
  expect(mocks.plan).toHaveBeenCalledWith(
    expect.objectContaining({
      desiredText: mocks.brief.replace(
        '[ ] Answers return here',
        '[x] Answers return here',
      ),
    }),
  );
  expect(screen.queryByRole('heading', { name: 'Blockers' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Edit plan' }));
  expect(brief).toHaveBeenCalledOnce();
});

test('a checklist edit is discarded when the Plan changes during planning', async () => {
  mocks.plan.mockResolvedValue({
    kind: 'planned',
    intentId: 'checklist-fixture',
    digest: 'edit-digest',
  });
  mocks.refresh.mockResolvedValue({
    kind: 'snapshot',
    revision: 'r2',
    text: `${mocks.brief}\n- [ ] A second editor added this`,
  });
  mount(<TaskRoomRail task={task} onBrief={() => {}} />);
  fireEvent.click(
    screen.getByRole('checkbox', { name: 'Answers return here' }),
  );
  await screen.findByText(
    'The plan changed meanwhile. Check it and try again.',
  );
  expect(mocks.plan).toHaveBeenCalledOnce();
  expect(mocks.commit).not.toHaveBeenCalled();
});

test('a checklist edit cannot settle after its Station connection changes', async () => {
  mocks.refresh.mockResolvedValue({
    kind: 'snapshot',
    revision: 'r1',
    text: mocks.brief,
  });
  mocks.plan.mockImplementation(async () => {
    mocks.scopeCurrent.mockReturnValue(false);
    return {
      kind: 'planned',
      intentId: 'checklist-fixture',
      digest: 'edit-digest',
    };
  });
  mount(<TaskRoomRail task={task} onBrief={() => {}} />);
  const item = screen.getByRole('checkbox', { name: 'Answers return here' });
  fireEvent.click(item);
  await waitFor(() => expect((item as HTMLInputElement).disabled).toBe(false));
  expect(mocks.plan).toHaveBeenCalledOnce();
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.commit).not.toHaveBeenCalled();
});

test('Done and Starting explain why the status cannot change', () => {
  const header = (overrides: Partial<TaskRecord>) => (
    <TaskRoomHeader
      task={{ ...task, ...overrides }}
      projectId="project-1"
      projectSlug="project"
      onDetails={vi.fn()}
    />
  );
  const done = mount(header({ status: 'done' }));
  expect(screen.getByText('Done')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Status:/ })).toBeNull();
  fireEvent.click(screen.getByText('Done'));
  // Resume (on its page) is a separate action; this menu cannot change it.
  expect(
    screen.getByText("A done Task's status can't be changed here."),
  ).toBeTruthy();
  done.unmount();
  mount(header({ statusLocked: true }));
  expect(screen.queryByRole('button', { name: /^Status:/ })).toBeNull();
  fireEvent.click(screen.getByText('Starting…'));
  expect(
    screen.getByText("Status can't change while this Task starts."),
  ).toBeTruthy();
});

test.each([
  [{ from: 'review', to: 'blocked' }, 'In review'],
  [undefined, 'In progress'],
  [{ from: 'fixture private detail', to: 'blocked' }, 'In progress'],
])(
  'a transition refusal uses valid status codes (%j) and keeps the displayed status',
  async (details, from) => {
    mocks.status.mockRejectedValue(
      new StationHttpError(409, "This Task can't move from Done to Blocked.", {
        code: 'task_status_transition_refused',
        persisted: false,
        details,
      }),
    );
    mount(
      <TaskRoomHeader
        task={task}
        projectId="project-1"
        projectSlug="project"
        onDetails={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Status: In progress. Change status',
      }),
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Blocked' }));
    expect(await screen.findByText('Not saved')).toBeTruthy();
    expect(
      screen.getByText(`It said: ${from} can't change to Blocked.`),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Status: In progress. Change status',
      }),
    ).toBeTruthy();
    expect(screen.queryByText(/Done can't change to Blocked\./)).toBeNull();
  },
);

test('rail parses the description only when the document is empty, with mixed checked and unchecked markers', async () => {
  mocks.brief = '';
  mocks.plan.mockClear();
  mount(
    <TaskRoomRail
      task={{
        ...task,
        description:
          '## Goal\nDescription goal.\n## Done when\n1. [X] Complete\n+ [ ] Pending\n* Neutral\n## Suggested first step\nExcluded step',
      }}
      onBrief={vi.fn()}
    />,
  );
  expect(screen.getByText('Description goal.')).toBeTruthy();
  const boxes = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
    [true, false],
    [false, false],
  ]);
  expect(screen.getByText('Neutral')).toBeTruthy();
  expect(screen.queryByText('Excluded step')).toBeNull();
  // The first edit makes the whole description the plan.
  fireEvent.click(boxes[1]!);
  await waitFor(() =>
    expect(mocks.plan).toHaveBeenCalledWith(
      expect.objectContaining({
        desiredText:
          '## Goal\nDescription goal.\n## Done when\n1. [X] Complete\n+ [x] Pending\n* Neutral\n## Suggested first step\nExcluded step',
      }),
    ),
  );
});

test('an empty Done when has no heading on the Overview', () => {
  mocks.brief = '# Goal\nCompare the lists.\n\n## Done when\n\n  \n';
  mount(<TaskRoomRail task={task} onBrief={vi.fn()} />);
  expect(screen.getByText('Compare the lists.')).toBeTruthy();
  expect(screen.queryByRole('heading', { name: /Done when/ })).toBeNull();
});

test('a heading-only document does not substitute the description or later sections for a goal', () => {
  mocks.brief = '## Notes\nNot the goal\n## Done when\n- [x] Complete';
  mount(
    <TaskRoomRail
      task={{ ...task, description: 'Stale description' }}
      onBrief={vi.fn()}
    />,
  );
  const goal = screen
    .getByRole('heading', { name: 'Goal' })
    .closest('section')!;
  expect(goal.textContent).toContain('Add the goal');
  expect(goal.textContent).not.toContain('Stale description');
  expect(goal.textContent).not.toContain('Not the goal');
});

function Results() {
  return useTaskRoomResults(task, task.projectId).results;
}

test('a kept answer shows its ending and opens the full message without treating it as a check', async () => {
  const start = 'I will investigate the missing climb.';
  const end = 'The loop now reports 160 m. All four tests passed.';
  mocks.answers = [
    {
      id: 'answer',
      state: 'available',
      sessionId: 'session',
      turnId: 'turn',
      answer: { content: [start, 'Progress. '.repeat(40), end].join('\n\n') },
      support: { state: 'unassessed' },
    },
  ];
  mocks.get.mockResolvedValueOnce(Response.json({ success: true, data: [] }));
  mount(<Results />);
  const preview = screen.getByRole('button', {
    name: /loop now reports 160 m/,
  });
  expect(preview.textContent).toBe(`… ${end}`);
  expect(preview.getAttribute('aria-expanded')).toBe('false');
  expect(screen.getByText('No claim linked')).toBeTruthy();
  fireEvent.click(preview);
  expect(preview.getAttribute('aria-expanded')).toBe('true');
  expect(await screen.findByText(/I will investigate/)).toBeTruthy();
});

test('Results retries a failed read in place and preserves the kept content', async () => {
  mocks.get
    .mockReset()
    .mockRejectedValueOnce(new Error('Results offline'))
    .mockResolvedValue(
      new Response(JSON.stringify({ success: true, data: [] })),
    );
  mocks.answers = [
    {
      id: 'answer',
      state: 'available',
      sessionId: 'session',
      turnId: 'turn',
      answer: { content: 'Kept investigation' },
      support: { state: 'unassessed' },
    },
  ];
  mount(<Results />);
  await screen.findByText(/Couldn't load some results/);
  expect(
    screen.getByRole('button', { name: 'Kept investigation' }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry results' }));
  await waitFor(() =>
    expect(screen.queryByText(/Couldn't load some results/)).toBeNull(),
  );
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(
    screen.getByRole('button', { name: 'Kept investigation' }),
  ).toBeTruthy();
});

// #4834: a kept GitLab merge request is named as one, `!n`.
test('results name a kept GitLab merge request !n', async () => {
  mocks.answers = [];
  // Only the kept pull request read answers with a link; outputs are empty.
  mocks.get.mockReset().mockImplementation(
    async (url: string) =>
      new Response(
        JSON.stringify(
          !String(url).includes('kept-pull-requests')
            ? { success: true, data: [] }
            : {
                success: true,
                data: [
                  {
                    provider: 'gitlab',
                    host: 'gitlab.com',
                    nativeId: '41',
                    repository: { owner: 'team', name: 'app' },
                    ref: '41',
                    provenance: { sessionId: 'session' },
                  },
                ],
              },
        ),
      ),
  );
  mount(<Results />);
  const list = await screen.findByRole('list', { name: 'Kept results' });
  expect((await within(list).findByRole('button', { name: '!41' })).title).toBe(
    'team/app',
  );
  expect(within(list).getByText('Merge request')).toBeTruthy();
  expect(list.textContent).not.toMatch(/Pull request|#41/);
});

test('a linked Task renders the imported plan without loading external images', async () => {
  mocks.brief =
    '## Goal\nShip **safely**. ![Image](https://example.org/img.png)\n\n## Done when\n- [ ] Check `logs`';
  mount(
    <TaskRoomRail
      task={{ ...task, workItemRef: 'github:demo/app#1' }}
      onBrief={vi.fn()}
    />,
  );
  expect((await screen.findByText('safely')).tagName).toBe('STRONG');
  expect(screen.getByText('logs').tagName).toBe('CODE');
  expect(document.querySelector('img')).toBeNull();
});

test('says it is catching up until the live updates are current again', () => {
  const longAgo = Date.now() - 60_000;
  setStreamConnectionState('http://station', 'caught-up', longAgo);
  mount(
    <TaskRoomHeader
      task={task}
      projectId="project-1"
      projectSlug="project"
      onDetails={vi.fn()}
    />,
  );
  expect(screen.queryByText('Catching up…')).toBeNull();
  // A tab that was hidden for a minute is shown again.
  act(() => {
    setStreamConnectionState('http://station', 'interrupted', longAgo);
    setStreamConnectionState('http://station', 'receiving');
  });
  expect(
    screen.getByText('Catching up…').closest('[role="status"]'),
  ).not.toBeNull();
  act(() => {
    setStreamConnectionState('http://station', 'caught-up');
  });
  expect(screen.queryByText('Catching up…')).toBeNull();
});

test.each([
  ['refused', { isError: true }],
  ['answered as unavailable', { data: { kind: 'unavailable' } }],
])(
  'a plan that was %s says so instead of asking for a checklist',
  (_, read) => {
    mocks.briefError = read;
    mount(<TaskRoomRail task={task} onBrief={() => {}} />);
    expect(screen.getByText("Couldn't load the plan.")).toBeTruthy();
    expect(screen.queryByText(/^Add /)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mocks.rereadBrief).toHaveBeenCalledOnce();
  },
);

test('a Task whose proposed plan was never saved says so, and opens its chat', async () => {
  const link = {
    relationType: 'spawned_session',
    targetType: 'session',
    targetId: 'chat-1',
    metadata: { shapingTurnId: 'turn-1' },
  };
  const from = (metadata: object) =>
    unconfirmedPlanChat({ links: [{ ...link, metadata }] } as never);
  expect(from({ shapingTurnId: 'turn-1' })).toBe('chat-1');
  expect(
    from({ shapingTurnId: 'turn-1', proposalBriefSaved: true }),
  ).toBeUndefined();
  expect(from({})).toBeUndefined();

  const open = vi
    .spyOn(openChatsStore, 'openConversation')
    .mockResolvedValue(true);
  mocks.brief = '';
  const { unmount } = mount(
    <TaskRoomRail task={task} onBrief={() => {}} planChatId="chat-1" />,
  );
  expect(screen.getByText(/^The plan wasn't saved\./)).toBeTruthy();
  expect(screen.queryByText('Add a checklist')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
  expect(open).toHaveBeenCalledWith('chat-1');
  unmount();

  // Saved after all, and only the confirmation was lost.
  mocks.brief = '# Goal\nSaved.';
  mount(<TaskRoomRail task={task} onBrief={() => {}} planChatId="chat-1" />);
  expect(screen.queryByText(/^The plan wasn't saved\./)).toBeNull();
  open.mockRestore();
});

test('a plan already on screen stays there while a later read fails', () => {
  const client = new QueryClient();
  const page = () => (
    <QueryClientProvider client={client}>
      <PageFrame
        spec={{ title: 'Task', body: 'fill', flush: true }}
        routeIdentity="task:task-1"
      >
        <TaskRoomRail task={task} onBrief={() => {}} />
      </PageFrame>
    </QueryClientProvider>
  );
  const { rerender } = render(page());
  mocks.briefError = { isError: true };
  rerender(page());
  const box = screen.getByRole('checkbox', { name: 'Answers return here' });
  expect((box as HTMLInputElement).disabled).toBe(true);
  expect(screen.getByText("Couldn't load the plan.")).toBeTruthy();
});
