/** @vitest-environment jsdom */

import type {
  TaskProposal,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import { StationHttpError, taskQueries } from '@kontourai/station-sdk';
import { QueryClient } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskProposalCard } from '../components/chat/TaskProposalCard';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../contexts/active-chats-store';

const queryClient = new QueryClient();
const host = vi.hoisted(() => ({
  source: undefined as string | undefined,
  loading: false,
  error: null as Error | null,
  refetch: vi.fn(),
  updatedAt: 1,
  create: vi.fn(),
  navigate: vi.fn(),
  links: [] as {
    sourceType: string;
    targetType: string;
    targetId: string;
    source: string;
    relationType: string;
    sourceId: string;
    metadata: { shapingTurnId: string; proposalBriefSaved?: boolean };
  }[],
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useQueryClient: () => queryClient,
  useSessionRelationsQuery: () => ({
    data:
      host.loading || host.error
        ? undefined
        : { links: host.links, shapingIssueRef: host.source },
    error: host.error,
    errorUpdatedAt: host.error ? 1 : 0,
    dataUpdatedAt: host.updatedAt,
    refetch: host.refetch,
    isFetching: host.loading,
  }),
  useCreateTaskMutation: () => ({ mutateAsync: host.create, isPending: false }),
}));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: host.navigate }),
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [{ slug: 'alpha', name: 'Alpha' }] }),
}));

vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => new Set(['github-issue-import']),
}));

const proposal: TaskProposal = {
  title: 'Show installer progress',
  goal: 'People can see which step is running.',
  doneWhen: [
    'Each step shows its count.',
    'Errors keep the current step visible.',
  ],
  firstStep: 'Find the installer step owner.',
};
const approvedBrief =
  '## Goal\n\nPeople can see which step is running.\n\n## Done when\n\n- [ ] Each step shows its count.\n- [ ] Errors keep the current step visible.\n\n## Suggested first step\n\nFind the installer step owner.';
const acceptedTask: TaskRecord = {
  id: 'accepted-task',
  projectId: 'alpha',
  title: 'Show installer progress',
  description: proposal.goal,
  priority: 'normal',
  status: 'todo',
  createdBy: 'user',
  createdAt: '2026-10-15T00:00:00Z',
  updatedAt: '2026-10-15T00:00:00Z',
};
let remoteCatalog: TaskRecord[] = [];
/** What came of the press, once the card says it. */
const cardAnswer = () =>
  waitFor(() => {
    const said = screen.getByRole('status');
    expect(said.textContent).not.toBe('');
    return said;
  });
beforeEach(() => {
  localStorage.clear();
  host.source = undefined;
  host.links = [];
  host.loading = false;
  host.error = null;
  host.refetch.mockReset();
  host.updatedAt = 1;
  remoteCatalog = [];

  queryClient.clear();
  queryClient.setQueryDefaults(taskQueries.list('alpha').queryKey, {
    queryFn: async () => remoteCatalog,
  });
  queryClient.setQueryData(taskQueries.list('alpha').queryKey, []);
  host.create.mockReset();
  host.navigate.mockReset();
  host.create.mockImplementation(async () => {
    remoteCatalog = [acceptedTask];
    return acceptedTask;
  });
});

test('a proposal stays provisional until Create Task, then submits its brief and exact source and stays in the chat', async () => {
  activeChatsStore.initChat('shape-session', {
    agentSlug: 'station',
    agentName: 'Station',
    title: 'Shaping',
  });
  activeChatsStore.updateChat('shape-session', { taskShaping: true });
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  expect(host.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  const open = await screen.findByRole('button', { name: 'Open Task' });
  const answer = screen.getByRole('region', { name: 'Task proposal' });
  expect(within(answer).getByRole('status').textContent).toBe(
    'Task created: Show installer progress',
  );
  expect(document.activeElement).toBe(open);
  expect(screen.queryByRole('button', { name: /Create Task|Not now/ })).toBe(
    null,
  );
  expect(host.navigate).not.toHaveBeenCalled();
  fireEvent.click(open);
  expect(host.create).toHaveBeenCalledTimes(1);
  expect(host.create).toHaveBeenCalledWith({
    projectId: 'alpha',
    title: 'Show installer progress',
    createdBy: 'user',
    shapingSource: { sessionId: 'shape-session', turnId: 'shape-turn' },
    description: proposal.goal,
    proposalBrief: approvedBrief,
  });
  expect(host.navigate).toHaveBeenCalledWith('/tasks/accepted-task');
  expect(activeChatsStore.getSnapshot()['shape-session'].taskShaping).toBe(
    false,
  );
  activeChatsStore.removeChat('shape-session');
  await waitFor(() =>
    expect(
      queryClient.getQueryData(taskQueries.list('alpha').queryKey),
    ).toEqual([acceptedTask]),
  );
});

test('Not now folds the card, also after a reload, and it can be shown again', () => {
  const card = (turnId: string) => (
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId={turnId}
      projectId="alpha"
    />
  );
  const first = render(card('shape-turn'));
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  expect(host.create).not.toHaveBeenCalled();
  expect(screen.queryByText(proposal.goal)).toBeNull();
  expect(document.activeElement?.textContent).toBe('Show again');
  first.unmount();

  const again = render(card('shape-turn'));
  expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show again' }));
  expect(screen.getByRole('button', { name: 'Create Task' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  again.unmount();

  // Another Task offered in the same chat has its own answer.
  render(card('later-turn'));
  expect(screen.getByRole('button', { name: 'Create Task' })).toBeTruthy();
});

test('the card promises a link only where the chat belongs to the Project', () => {
  const { unmount } = render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  expect(screen.getByText(/is linked to the Task/)).toBeTruthy();
  unmount();
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
    />,
  );
  fireEvent.change(screen.getByLabelText('Task project'), {
    target: { value: 'alpha' },
  });
  expect(screen.getByText('This chat goes on.')).toBeTruthy();
});

test.each([
  [
    'a connection failure',
    new Error('offline'),
    'Couldn’t confirm whether the Task was created. Try again.',
  ],
  [
    'an unsaved brief',
    new StationHttpError(503, 'Brief unavailable', {
      code: 'task_proposal_brief_unsaved',
    }),
    "The Task wasn't saved completely. Press Create Task again and it won't be created twice.",
  ],
] as const)(
  '%s retains the proposal and permits the same request again',
  async (_, error, message) => {
    host.create.mockRejectedValueOnce(error);
    render(
      <TaskProposalCard
        proposal={proposal}
        sessionId="shape-session"
        turnId="shape-turn"
        projectId="alpha"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    expect(await screen.findByText(message, { exact: false })).toBeTruthy();
    // It stands in the note's place, which keeps its room.
    expect(
      screen.getByText(/This chat goes on/).closest('[inert]'),
    ).not.toBeNull();
    expect(screen.getByText(proposal.title)).toBeTruthy();
    expect(host.create).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    expect(
      await screen.findByRole('button', { name: 'Open Task' }),
    ).toBeTruthy();
    expect(host.create).toHaveBeenCalledTimes(2);
    expect(host.create.mock.calls[1]).toEqual(host.create.mock.calls[0]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(host.navigate).not.toHaveBeenCalled();
  },
);

test('the proposal card shows the goal and the Done when checklist', () => {
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="session"
      turnId="turn"
      projectId="alpha"
    />,
  );
  expect(
    screen.getByRole('region', { name: 'Task proposal' }).textContent,
  ).toContain('Errors keep the current step visible.');
  expect(
    screen.getByText('People can see which step is running.'),
  ).toBeTruthy();
});

test('a proposal shows everything that goes into the Task, and that a first step goes on', () => {
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get');
  try {
    const card = (firstStep: string) => (
      <TaskProposalCard
        proposal={{ ...proposal, firstStep }}
        sessionId="session"
        turnId="turn"
        projectId="alpha"
      />
    );
    const region = () => screen.getByRole('region', { name: 'Task proposal' });
    const view = render(card(proposal.firstStep));
    for (const part of [
      proposal.title,
      proposal.goal,
      ...proposal.doneWhen,
      `Starts with:${proposal.firstStep}`,
    ])
      expect(region().textContent).toContain(part);
    expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull();

    // More than its two lines hold: the beginning stays, and says there is more.
    height.mockReturnValue(90);
    const long = 'Read the installer first. '.repeat(20).trim();
    view.rerender(card(long));
    expect(region().textContent).toContain(`Starts with:${long}`);
    const all = screen.getByRole('button', { name: 'Show all' });
    expect(all.getAttribute('aria-expanded')).toBe('false');
    expect(region().querySelector('[data-folded]')).toBeTruthy();
    fireEvent.click(all);
    expect(region().querySelector('[data-folded]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
  } finally {
    height.mockRestore();
  }
});

test('opening a proposal creates no Task before acceptance', () => {
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="session"
      turnId="turn"
      projectId="alpha"
    />,
  );
  expect(host.create).not.toHaveBeenCalled();
  expect(host.navigate).not.toHaveBeenCalled();
});

function savedLink(sourceId = acceptedTask.id) {
  return {
    sourceType: 'task',
    targetType: 'session',
    targetId: 'shape-session',
    source: 'user',
    relationType: 'spawned_session',
    sourceId,
    metadata: { shapingTurnId: 'shape-turn', proposalBriefSaved: true },
  };
}

function offer(namespace = 'station-one', turnId = 'shape-turn') {
  return (
    <AuthorityPersistenceContext.Provider
      value={{ status: 'verified', namespace, observation: null }}
    >
      <TaskProposalCard
        proposal={proposal}
        sessionId="shape-session"
        turnId={turnId}
        projectId="alpha"
      />
    </AuthorityPersistenceContext.Provider>
  );
}

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>('button', { name });

async function acceptAndClose() {
  const view = render(offer());
  fireEvent.click(button('Create Task'));
  await screen.findByRole('button', { name: 'Open Task' });
  view.unmount();
}

test.each([true, false])(
  'acceptance in another Project reads the links again and only opens a visible Task (visible=%s)',
  async (visible) => {
    host.create.mockRejectedValueOnce(
      new StationHttpError(400, 'Do not show this Project name', {
        code: 'task_proposal_other_project',
      }),
    );
    const card = () => (
      <TaskProposalCard
        proposal={proposal}
        sessionId="shape-session"
        turnId="shape-turn"
      />
    );
    const view = render(card());
    fireEvent.change(screen.getByLabelText('Task project'), {
      target: { value: 'alpha' },
    });
    fireEvent.click(button('Create Task'));
    await waitFor(() => expect(host.refetch).toHaveBeenCalledOnce());
    host.updatedAt++;
    if (visible) host.links = [savedLink('other-task')];
    view.rerender(card());
    expect(
      screen.queryByRole('button', { name: /Create Task|Retry|Not now/ }),
    ).toBeNull();
    expect(host.create).toHaveBeenCalledOnce();
    if (visible) {
      fireEvent.click(button('Open Task'));
      expect(host.navigate).toHaveBeenCalledWith('/tasks/other-task');
    } else {
      expect(view.container.textContent).toBe(
        'This proposal was accepted in another Project. Ask for a new proposal to create a separate Task.',
      );
      expect(screen.queryByRole('button')).toBeNull();
    }
  },
);

test('a slow reload keeps the accepted card compact until its link is confirmed', async () => {
  await acceptAndClose();
  host.loading = true;
  const view = render(offer());
  const open = button('Open Task');
  expect(open.disabled).toBe(true);
  expect(screen.queryByText(/Task created:/)).toBeNull();
  expect(screen.queryByText('Create Task')).toBeNull();
  fireEvent.click(open);
  expect(host.navigate).not.toHaveBeenCalled();
  host.loading = false;
  host.links = [savedLink('confirmed-task')];
  view.rerender(offer());
  expect(button('Open Task')).toBe(open);
  fireEvent.click(open);
  expect(host.navigate).toHaveBeenCalledWith('/tasks/confirmed-task');
  expect(host.create).toHaveBeenCalledTimes(1);
});

test('another device locks both answers while the first link check is pending', () => {
  host.loading = true;
  const view = render(offer());
  for (const name of ['Not now', 'Create Task']) {
    expect(button(name).disabled).toBe(true);
    fireEvent.click(button(name));
  }
  expect(host.create).not.toHaveBeenCalled();
  host.loading = false;
  host.links = [savedLink()];
  view.rerender(offer());
  expect(button('Open Task').disabled).toBe(false);
});

test('a failed first check unlocks both answers and retries in the background', () => {
  vi.useFakeTimers();
  try {
    host.error = new Error('Disconnected');
    const view = render(offer());
    expect(button('Not now').disabled).toBe(false);
    expect(button('Create Task').disabled).toBe(false);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(host.refetch).toHaveBeenCalledOnce();
    host.error = null;
    host.links = [savedLink()];
    view.rerender(offer());
    expect(button('Open Task').disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test('a Create click survives the retry finding the same Task', async () => {
  let finish!: (task: TaskRecord) => void;
  host.create.mockReturnValueOnce(
    new Promise<TaskRecord>((resolve) => {
      finish = resolve;
    }),
  );
  host.error = new Error('Disconnected');
  const view = render(offer());
  fireEvent.click(button('Create Task'));
  expect(host.create).toHaveBeenCalledOnce();
  host.error = null;
  host.links = [savedLink()];
  view.rerender(offer());
  await act(async () => {
    finish(acceptedTask);
  });
  fireEvent.click(button('Open Task'));
  expect(host.navigate).toHaveBeenCalledWith('/tasks/accepted-task');
  expect(host.create).toHaveBeenCalledOnce();
});

test('a remembered answer stays compact on failure and retries without creating again', () => {
  host.links = [savedLink()];
  render(offer()).unmount();
  host.loading = true;
  vi.useFakeTimers();
  try {
    const view = render(offer());
    const open = button('Open Task');
    expect(open.disabled).toBe(true);
    host.loading = false;
    host.error = new Error('Disconnected');
    view.rerender(offer());
    expect(screen.queryByText('Create Task')).toBeNull();
    const notice = screen.getByText('Couldn’t check the Task link');
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(host.refetch).toHaveBeenCalledOnce();
    fireEvent.click(button('Retry'));
    expect(host.refetch).toHaveBeenCalledTimes(2);
    host.error = null;
    view.rerender(offer());
    expect(button('Open Task')).toBe(open);
    expect(open.disabled).toBe(false);
    expect(screen.queryByText('Retry')).toBeNull();
    expect(host.create).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test('a deleted Task loses its remembered link after a successful empty check', async () => {
  await acceptAndClose();
  host.loading = true;
  const view = render(offer());
  expect(button('Open Task').disabled).toBe(true);
  host.loading = false;
  view.rerender(offer());
  expect(screen.queryByText('Open Task')).toBeNull();
  expect(button('Create Task').disabled).toBe(false);
  view.unmount();
  host.loading = true;
  render(offer());
  expect(screen.queryByText('Open Task')).toBeNull();
  expect(host.navigate).not.toHaveBeenCalled();
});

test('the answer from one Station or turn cannot hide another offer', async () => {
  await acceptAndClose();
  host.loading = true;
  for (const card of [
    offer('station-two'),
    offer('station-one', 'next-turn'),
  ]) {
    const view = render(card);
    expect(button('Not now').disabled).toBe(true);
    expect(screen.queryByText('Open Task')).toBeNull();
    view.unmount();
  }
});

test('new links supersede a creation even before the chat is closed', async () => {
  const view = render(offer());
  fireEvent.click(button('Create Task'));
  await screen.findByRole('button', { name: 'Open Task' });
  host.updatedAt++;
  view.rerender(offer());
  expect(screen.queryByText('Open Task')).toBeNull();
  expect(button('Create Task').disabled).toBe(false);
});

test('a reloaded accepted card opens its linked Task without accepting again', () => {
  host.links = [savedLink()];
  render(offer());
  expect(screen.getByText(/Task created:/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open Task' }));
  expect(host.navigate).toHaveBeenCalledWith('/tasks/accepted-task');
  expect(host.create).not.toHaveBeenCalled();
});

test('acceptance clears shaping mode after the conversation moves to a new Session', async () => {
  activeChatsStore.initChat('conversation-tab', {
    agentSlug: 'station',
    agentName: 'Station',
    title: 'Shaping',
  });
  activeChatsStore.updateChat('conversation-tab', {
    conversationId: 'shape-conversation',
    currentSessionId: 'replacement-session',
    taskShaping: true,
  });
  activeChatsStore.initChat('other-tab', {
    agentSlug: 'station',
    agentName: 'Station',
    title: 'Other shaping',
  });
  activeChatsStore.updateChat('other-tab', {
    conversationId: 'other-conversation',
    taskShaping: true,
  });
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="historical-session"
      turnId="shape-turn"
      conversationId="shape-conversation"
      projectId="alpha"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  await screen.findByRole('button', { name: 'Open Task' });
  expect(activeChatsStore.getSnapshot()['conversation-tab'].taskShaping).toBe(
    false,
  );
  expect(activeChatsStore.getSnapshot()['other-tab'].taskShaping).toBe(true);
  activeChatsStore.removeChat('conversation-tab');
  activeChatsStore.removeChat('other-tab');
});

test('a proposal mismatch asks for a fresh proposal instead of retrying', async () => {
  host.create.mockRejectedValue(
    new StationHttpError(
      409,
      'Accepted proposal must match the shaping answer',
    ),
  );
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  expect((await cardAnswer()).textContent).toBe(
    "This proposal no longer matches the agent's answer. Ask the agent for a fresh proposal.",
  );
  expect(host.navigate).not.toHaveBeenCalled();
});

test('a brief expanded past the limit by checklist formatting asks for a shorter proposal', async () => {
  const nearLimit = {
    title: 'Large checklist',
    goal: 'g'.repeat(11600),
    doneWhen: Array.from({ length: 32 }, () => 'done'),
    firstStep: 'Start',
  };
  expect(JSON.stringify(nearLimit).length).toBeLessThan(12000);
  render(
    <TaskProposalCard
      proposal={nearLimit}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  expect((await cardAnswer()).textContent).toContain(
    'Ask the agent for a shorter proposal',
  );
  expect(host.create).not.toHaveBeenCalled();
});

test.each([
  [
    413,
    'task-document-full',
    'This brief is too long for a Task document, which holds about 5,400 characters of plain text. Ask the agent for a shorter proposal.',
  ],
  [
    507,
    'revision-history-full',
    "Station's revision history is full, so it cannot save a Task brief, and the Task was not created. Retrying will not help until the history has room.",
  ],
])(
  'a %s capacity refusal shows the server words and promises no retry (#4007)',
  async (status, code, message) => {
    host.create.mockRejectedValue(
      new StationHttpError(status, message, { code }),
    );
    render(
      <TaskProposalCard
        proposal={proposal}
        sessionId="shape-session"
        turnId="shape-turn"
        projectId="alpha"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
    const alert = (await cardAnswer()).textContent;
    expect(alert).toBe(message);
    expect(alert).not.toMatch(/Retry Create Task/);
    expect(host.navigate).not.toHaveBeenCalled();
  },
);

test('a Task created without its brief can be opened, with no retry promised (#4007)', async () => {
  const message =
    "Task created, but its brief was not saved. Station's revision history is full, so it cannot save a Task brief. Retrying will not help until the history has room.";
  host.create.mockRejectedValue(
    new StationHttpError(507, message, {
      code: 'revision-history-full',
      details: { taskId: 'created-task' },
    }),
  );
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  expect((await screen.findByRole('alert')).textContent).toBe(message);
  expect(screen.queryByRole('button', { name: 'Create Task' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open Task' }));
  expect(host.navigate).toHaveBeenCalledWith('/tasks/created-task');
});

test('the reviewed source can be linked or explicitly left out on approval', async () => {
  const item = {
    ...proposal,
    goal: proposal.goal + '\nSource: https://github.com/acme/widgets/issues/42',
  };
  const card = (turnId: string) => (
    <TaskProposalCard
      proposal={item}
      sessionId="shape-session"
      turnId={turnId}
      projectId="alpha"
    />
  );
  const view = render(card('turn-one'));
  expect(
    screen.getByLabelText('Link this Task to acme/widgets#42'),
  ).toBeTruthy();
  fireEvent.click(screen.getByText('Create Task'));
  await screen.findByRole('button', { name: 'Open Task' });
  expect(host.create).toHaveBeenCalledWith(
    expect.objectContaining({
      workItemRef: 'github:acme/widgets#42',
      githubIssueImport: true,
    }),
  );
  view.unmount();
  render(card('turn-two'));
  fireEvent.click(screen.getByLabelText('Link this Task to acme/widgets#42'));
  fireEvent.click(screen.getByText('Create Task'));
  await screen.findByRole('button', { name: 'Open Task' });
  expect(host.create.mock.calls[1][0]).not.toHaveProperty('workItemRef');
});

test.each(['', '\nSource: https://github.com/acme/widgets/issues/77'])(
  'requires an explicit choice when the saved issue differs from the proposal %s',
  async (suffix) => {
    host.source = 'github:acme/widgets#42';
    render(
      <TaskProposalCard
        proposal={{ ...proposal, goal: proposal.goal + suffix }}
        sessionId="shape-session"
        turnId="later"
        projectId="alpha"
      />,
    );
    const create = screen.getByRole('button', {
      name: 'Create Task',
    }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Link this Task to acme/widgets#42'));
    fireEvent.click(create);
    await waitFor(() =>
      expect(host.create).toHaveBeenCalledWith(
        expect.objectContaining({
          workItemRef: host.source,
          githubIssueImport: true,
        }),
      ),
    );
  },
);

test('formats a proposal but submits the original Markdown after acceptance', async () => {
  const goal = 'Show **progress** and `errors`.';
  const { container } = render(
    <TaskProposalCard
      proposal={{
        ...proposal,
        goal,
        doneWhen: ['Check **retry**'],
        firstStep: 'Read `logs`',
      }}
      sessionId="shaping"
      turnId="turn-md"
      projectId="alpha"
    />,
  );
  await waitFor(() =>
    expect(container.querySelector('strong')?.textContent).toBe('progress'),
  );
  expect(container.querySelector('li strong')?.textContent).toBe('retry');
  expect(host.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  await waitFor(() =>
    expect(host.create).toHaveBeenCalledWith(
      expect.objectContaining({
        description: goal,
        proposalBrief: expect.stringContaining('Check **retry**'),
      }),
    ),
  );
});
