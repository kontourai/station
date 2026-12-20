/** @vitest-environment jsdom */

import type {
  TaskProposal,
  TaskRecord,
} from '@kontourai/station-contracts/task-graph';
import { StationHttpError, taskQueries } from '@kontourai/station-sdk';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { TaskProposalCard } from '../components/chat/TaskProposalCard';
import { activeChatsStore } from '../contexts/active-chats-store';

const queryClient = new QueryClient();
const host = vi.hoisted(() => ({
  source: undefined as string | undefined,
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
    data: { links: host.links, shapingIssueRef: host.source },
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
beforeEach(() => {
  host.source = undefined;
  host.links = [];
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

test('a proposal stays provisional until Create Task, then submits its brief and exact source and opens the Task', async () => {
  host.navigate.mockImplementation(() => {
    expect(
      queryClient.getQueryData(taskQueries.list('alpha').queryKey),
    ).toEqual([acceptedTask]);
  });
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
  await waitFor(() => expect(host.navigate).toHaveBeenCalledTimes(1));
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
  expect(queryClient.getQueryData(taskQueries.list('alpha').queryKey)).toEqual([
    acceptedTask,
  ]);
});

test('failed acceptance retains the proposal and does not navigate', async () => {
  host.create.mockRejectedValue(new Error('offline'));
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create Task' }));
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.getByText(proposal.title)).toBeTruthy();
  expect(host.navigate).not.toHaveBeenCalled();
});

test('the proposal card shows the goal, Done when checklist and first step', () => {
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="session"
      turnId="turn"
      projectId="alpha"
    />,
  );
  const card = screen.getByRole('region', { name: 'Task proposal' });
  expect(card.textContent).toContain('Errors keep the current step visible.');
  expect(
    screen.getByText('People can see which step is running.'),
  ).toBeTruthy();
  // The proposal frame (#6035) keeps the card's labels in their order: the
  // kind line above the title, then Goal, Done when and Suggested first step.
  expect(
    screen.getByText('Task proposal · Review before creating'),
  ).toBeTruthy();
  const kind = card.querySelector('.proposal-card__kind')!;
  const title = screen.getByRole('heading', {
    name: 'Show installer progress',
  });
  expect(kind.textContent).toBe('Task proposal · Review before creating');
  expect(
    kind.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    [...card.querySelectorAll('dt')].map((term) => term.textContent),
  ).toEqual(['Goal', 'Done when', 'Suggested first step']);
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

test('a reloaded accepted card opens its linked Task without accepting again', () => {
  host.links = [
    {
      sourceType: 'task',
      targetType: 'session',
      targetId: 'shape-session',
      source: 'user',
      relationType: 'spawned_session',
      sourceId: 'accepted-task',
      metadata: { shapingTurnId: 'shape-turn', proposalBriefSaved: true },
    },
  ];
  render(
    <TaskProposalCard
      proposal={proposal}
      sessionId="shape-session"
      turnId="shape-turn"
      projectId="alpha"
    />,
  );
  expect(screen.getByText('Task proposal · Accepted')).toBeTruthy();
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
  await waitFor(() =>
    expect(host.navigate).toHaveBeenCalledWith('/tasks/accepted-task'),
  );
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
  expect((await screen.findByRole('alert')).textContent).toBe(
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
  expect((await screen.findByRole('alert')).textContent).toContain(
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
    const alert = (await screen.findByRole('alert')).textContent;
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
  await waitFor(() => expect(host.navigate).toHaveBeenCalledTimes(1));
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
  await waitFor(() => expect(host.navigate).toHaveBeenCalledTimes(2));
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
  expect(screen.getByText('logs').tagName).toBe('CODE');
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
