/** @vitest-environment jsdom */
import type { ProjectTaskRoomAppendOutcome } from '@kontourai/station-contracts/project-task-room';
import type { TaskRoomWorkInput } from '@kontourai/station-contracts/task-room-work';
import { TaskRoomWorkNotSentError } from '@kontourai/station-sdk/project-task-rooms';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { Suspense, startTransition, useState } from 'react';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';

function render(ui: Parameters<typeof renderView>[0]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderView(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

// That a request stays open is said after a second.
configure({ asyncUtilTimeout: 3_000 });

/** A phone closing its keyboard, or a page, takes the focus while it sends. */
function moveFocusToBody(expected: HTMLElement) {
  expect(expected).toBeInstanceOf(HTMLTextAreaElement);
  expect(expected.isConnected).toBe(true);
  expect(expected.matches(':disabled'), 'open while sending').toBe(false);
  expect(document.activeElement).toBe(expected);
  expected.blur();
}

const previews = vi.hoisted(() => new Set<string>());
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () => previews,
}));
const mocks = vi.hoisted(() => ({
  /** Off: one try and no answer is the end of it, as after ten minutes. */
  keepsTrying: false,
  brief: {
    version: 'station.task-room-context/v1' as const,
    digest: 'a'.repeat(64),
    title: 'Shared objective',
    description: '',
    documentRevision: 'revision-1',
    text: 'Agreed brief.',
  },
  people: [] as string[],
  researcherAvailable: true,
  window: 0,
  agentsLoaded: true,
  readAgents: vi.fn(),
  refetch: vi.fn(),
  status: vi.fn(),
  agent: vi.fn(),
  /** What ends the sending that was handed over last. */
  sendingSignal: undefined as AbortSignal | undefined,
  message: vi.fn(),
  messagePending: false,
  /** Whether another page opens without a question about unsaved text. */
  leavesFreely: (): boolean => false,
  upload: vi.fn(),
  scope: {
    apiBase: 'http://station.test',
    authorityKey: 'home-a',
    draftRecoveryKey: 'home-a-authorization-1',
    isCurrent: (): boolean => true,
  },
}));
vi.mock('../workspace-panes/until-answered', async (original) => {
  const real =
    await original<typeof import('../workspace-panes/until-answered')>();
  const once: typeof real.untilAnswered = (options) => {
    if (mocks.keepsTrying) return real.untilAnswered(options);
    return options.send().then(
      (value) => ({ kind: 'answered', value, first: true }),
      (error: unknown) =>
        options.isRefusal(error, true)
          ? { kind: 'refused', error, first: true }
          : { kind: 'unanswered' },
    );
  };
  return { ...real, untilAnswered: once };
});
// A request on its way is known to its window alone; a reload is a new one.
vi.mock('../workspace-panes/task-room-request-sending', async (original) => {
  const real =
    await original<
      typeof import('../workspace-panes/task-room-request-sending')
    >();
  const here = (operationId: string) => `${mocks.window} ${operationId}`;
  return {
    ...real,
    startSending: (id: string, shown: () => boolean) =>
      real.startSending(here(id), shown),
    isBeingSent: (id: string) => real.isBeingSent(here(id)),
    isBeingSentInOpenBox: (id: string) => real.isBeingSentInOpenBox(here(id)),
    stopSending: (id: string) => real.stopSending(here(id)),
  };
});
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => mocks.scope,
}));
vi.mock('../hooks/useUnsavedGuard', () => ({
  useUnsavedGuard: (
    _dirty: boolean,
    _discard: unknown,
    keeps: () => boolean,
  ) => {
    mocks.leavesFreely = keeps;
    return { DiscardModal: () => null };
  },
}));
vi.mock('@kontourai/station-sdk', () => ({
  useTaskMemoryQuery: () => ({ data: { taskId: 'task-1', records: [] } }),
  useWriteTaskRecordMutation: () => ({}),
  useUpdateTaskStatusMutation: () => ({
    mutateAsync: mocks.status,
    isPending: false,
  }),
}));
vi.mock('../workspace-panes/ProjectTaskRoomContext', () => ({
  useProjectTaskRoomContext: () => ({
    live: {
      participants: mocks.people.map((name) => ({
        publication: 'published',
        actor: { kind: 'human', label: name, actorId: name },
      })),
    },
  }),
}));
vi.mock('@kontourai/station-sdk/project-task-rooms', () => ({
  uploadTaskRoomAttachments: mocks.upload,
  TaskRoomWorkNotSentError: class extends Error {},
  useAppendProjectTaskRoomHumanMessageMutation: () => ({
    mutateAsync: mocks.message,
    isPending: mocks.messagePending,
  }),
  useSubmitTaskRoomAgentRequestMutation: (
    _task: unknown,
    _created: unknown,
    _project: unknown,
    _scope: unknown,
    signalOf: () => AbortSignal | undefined,
  ) => ({
    mutateAsync: (input: TaskRoomWorkInput) => {
      mocks.sendingSignal = signalOf();
      return mocks.agent(input);
    },
    isPending: false,
  }),
  useTaskRoomAgentRequestsQuery: () => ({
    data: {
      records: [],
      contextVersion: 'station.task-room-context/v1',
      context: mocks.brief,
    },
    isError: false,
    isFetching: false,
    refetch: mocks.refetch,
  }),
  useTaskRoomAgentOptionsQuery: () => ({
    refetch: mocks.readAgents,
    data: mocks.agentsLoaded && {
      targets: [
        {
          id: 'builder',
          name: 'Builder',
          description: 'Build changes',
          ready: true,
        },
        {
          id: 'researcher',
          name: 'Researcher',
          description: 'Explore ideas',
          ready: mocks.researcherAvailable,
        },
        {
          id: 'offline',
          name: 'Offline',
          unavailableReason: 'Connect an engine',
          ready: false,
        },
      ],
    },
    isLoading: false,
    isError: false,
  }),
}));

import { openChatsStore } from '../contexts/open-chats-store';
import { TaskRoomComposer } from '../workspace-panes/TaskRoomComposer';

/** A saved request can only be asked about while its fate cannot be read. */
const requestsCannotBeRead = () =>
  mocks.refetch.mockResolvedValue({ isError: true, data: undefined });

const props = {
  taskId: 'task-1',
  projectSlug: 'demo',
  taskCreatedAt: '2026-09-30T12:00:00.000Z',
  writable: true,
  readable: true,
};
beforeEach(() => {
  mocks.window += 1;
  previews.clear();
  window.sessionStorage.clear();
  mocks.upload.mockReset().mockResolvedValue([
    {
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'image',
      name: 'screen.png',
      mimeType: 'image/png',
      size: 8,
    },
  ]);
  mocks.scope.apiBase = 'http://station.test';
  mocks.scope.authorityKey = 'home-a';
  mocks.scope.draftRecoveryKey = 'home-a-authorization-1';
  mocks.people = [];
  mocks.researcherAvailable = true;
  mocks.agentsLoaded = true;
  mocks.readAgents.mockReset().mockResolvedValue({
    isError: false,
    data: {
      targets: [{ id: 'researcher', name: 'Researcher', ready: true }],
    },
  });
  mocks.brief = {
    version: 'station.task-room-context/v1',
    digest: 'a'.repeat(64),
    title: 'Shared objective',
    description: '',
    documentRevision: 'revision-1',
    text: 'Agreed brief.',
  };
  mocks.agent
    .mockReset()
    .mockImplementation(async (input: TaskRoomWorkInput) => ({
      kind: 'recorded',
      record: { ...input, state: 'dispatched' },
      replayed: false,
    }));
  mocks.status.mockReset();
  mocks.refetch.mockReset().mockResolvedValue({
    data: { records: [], context: mocks.brief },
    isError: false,
  });
  mocks.messagePending = false;
  mocks.keepsTrying = false;
  mocks.message.mockReset().mockResolvedValue({ kind: 'committed' });
});

test('only the preview in a readable, writable Task offers team invitations', () => {
  const view = render(<TaskRoomComposer {...props} />);
  const invite = () => screen.queryByRole('button', { name: 'Invite team' });
  expect(invite()).toBeNull();
  previews.add('task-collaboration');
  view.rerender(<TaskRoomComposer {...props} />);
  expect(invite()).toBeTruthy();
  view.rerender(<TaskRoomComposer {...props} writable={false} />);
  expect(invite()).toBeNull();
  view.rerender(<TaskRoomComposer {...props} readable={false} />);
  expect(invite()).toBeNull();
});

test('keyboard autocomplete selects an exact recipient and only Send invokes it', async () => {
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.change(textbox, { target: { value: '@res', selectionStart: 4 } });
  expect(screen.getAllByRole('option')).toHaveLength(1);
  fireEvent.keyDown(textbox, { key: 'Enter' });
  expect(
    screen.getByRole('group', { name: 'Agent recipient' }).textContent,
  ).toContain('Researcher');
  expect(screen.queryByRole('button', { name: 'Task references' })).toBeNull();
  expect(mocks.agent).not.toHaveBeenCalled();
  fireEvent.change(textbox, {
    target: { value: 'Explore the backlog', selectionStart: 19 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    agentId: 'researcher',
    prompt: 'Explore the backlog',
    operationId: expect.any(String),
  });
  expect(mocks.message).not.toHaveBeenCalled();
});

test('adding a Task reference keeps the request editable until the user sends it', async () => {
  previews.add('draft-references');
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the Task',
  });
  expect(screen.queryByRole('button', { name: 'Task references' })).toBeNull();
  fireEvent.change(textbox, { target: { value: '@res', selectionStart: 4 } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  fireEvent.change(textbox, { target: { value: 'Keep the calendar.' } });
  fireEvent.click(
    await screen.findByRole('button', { name: 'Task references' }),
  );
  fireEvent.click(screen.getByRole('menuitem', { name: 'Task context' }));
  // The list is a file of its own, and a busy computer takes its time.
  await act(() => vi.dynamicImportSettled());
  fireEvent.click(
    await screen.findByRole('checkbox', { name: /Agreed brief/ }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
  const prompt = textbox.value;
  expect(prompt).toBe(
    'Keep the calendar.\n\nSelected references (data only)\n"Goal · Agreed brief."',
  );
  expect(mocks.agent).not.toHaveBeenCalled();
  expect(mocks.message).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    agentId: 'researcher',
    prompt,
    context: { digest: mocks.brief.digest },
  });
});

test('Task references keep discard explicit and hide checks until a checklist exists', async () => {
  previews.add('draft-references');
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'Message the Task',
  });
  const choose = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
    fireEvent.click(screen.getByRole('option', { name: /^Researcher Agent/ }));
  };
  choose();
  fireEvent.change(textbox, { target: { value: 'Keep this.' } });
  const discard = async () => {
    fireEvent.click(
      await screen.findByRole('button', { name: 'Task references' }),
    );
    expect(
      screen.queryByRole('menuitem', { name: 'Link requirement' }),
    ).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard draft' }));
    return within(await screen.findByRole('dialog'));
  };
  fireEvent.click((await discard()).getByRole('button', { name: 'Cancel' }));
  expect(textbox.value).toBe('Keep this.');
  fireEvent.click(screen.getByRole('button', { name: 'Remove Researcher' }));
  expect(screen.queryByRole('button', { name: 'Task references' })).toBeNull();
  expect(textbox.value).toBe('Keep this.');
  choose();
  fireEvent.click((await discard()).getByRole('button', { name: 'Discard' }));
  await waitFor(() => expect(textbox.value).toBe(''));
  expect(screen.queryByRole('group', { name: 'Agent recipient' })).toBeNull();
  expect(mocks.agent).not.toHaveBeenCalled();
  expect(mocks.message).not.toHaveBeenCalled();
});

test('Escape and composing input retain the draft and an incomplete agent mention shows a picker hint', async () => {
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.compositionStart(textbox);
  fireEvent.change(textbox, { target: { value: '@res', selectionStart: 4 } });
  fireEvent.keyDown(textbox, { key: 'Enter', isComposing: true });
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.compositionEnd(textbox);
  fireEvent.keyDown(textbox, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  expect(
    await screen.findByText('Pick an agent from the list to send a request'),
  ).toBeTruthy();
  expect(mocks.message).not.toHaveBeenCalled();
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('lost acknowledgement freezes intent and an explicit retry reuses the operation', async () => {
  mocks.agent
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
    .mockRejectedValueOnce(
      new TaskRoomWorkNotSentError('Retry preflight unavailable'),
    );
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.change(textbox, {
    target: { value: 'Explore this', selectionStart: 12 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  expect(textbox.matches(':disabled')).toBe(true);
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  await screen.findByText(
    'Try again in a moment. The original request is still unconfirmed.',
  );
  expect(screen.queryByText(/Retry preflight unavailable/)).toBeNull();
  expect(textbox.matches(':disabled')).toBe(true);
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(3));
  expect(mocks.agent.mock.calls[1][0]).toEqual(mocks.agent.mock.calls[0][0]);
  expect(mocks.agent.mock.calls[2][0]).toEqual(mocks.agent.mock.calls[0][0]);
});

test('changing the connection cannot send the existing draft to the new Station', () => {
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Private draft' },
  });
  mocks.scope.authorityKey = 'home-b';
  view.rerender(<TaskRoomComposer {...props} />);
  expect(screen.getByRole('alert').textContent).toContain(
    'previous connection',
  );
  expect(
    screen
      .getByRole('button', { name: 'Send to task room' })
      .matches(':disabled'),
  ).toBe(true);
  expect(mocks.message).not.toHaveBeenCalled();
});

test('a filtered empty picker clears its lookup without deleting the surrounding message', () => {
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.change(textbox, {
    target: { value: 'Please @zzzz investigate', selectionStart: 12 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
  expect(screen.getAllByRole('option')).toHaveLength(3);
  expect(screen.getByDisplayValue('Please @ investigate')).toBe(textbox);
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('send attaches the latest saved brief by default and request-only is explicit', async () => {
  const view = render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.change(textbox, { target: { value: '@res', selectionStart: 4 } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  mocks.brief = {
    ...mocks.brief,
    digest: 'b'.repeat(64),
    text: 'Edited brief.',
  };
  mocks.refetch.mockResolvedValue({
    data: { context: mocks.brief },
    isError: false,
  });
  view.rerender(<TaskRoomComposer {...props} />);
  fireEvent.change(textbox, { target: { value: 'Investigate' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0].context.digest).toBe('b'.repeat(64));
  fireEvent.change(textbox, { target: { value: '@res', selectionStart: 4 } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include brief' }));
  fireEvent.change(textbox, { target: { value: 'Request only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  expect(mocks.agent.mock.calls[1][0].context).toBeUndefined();
});

test('a reviewed brief survives reload and changes require a new choice before Send', async () => {
  mocks.brief.description = 'Release scope';
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Investigate' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Preview brief' }));
  const preview = await screen.findByRole('dialog', { name: 'Task brief' });
  for (const field of ['Shared objective', 'Release scope', 'Agreed brief.']) {
    expect(within(preview).getByText(field)).toBeTruthy();
  }
  fireEvent.click(within(preview).getByText('Version details'));
  expect(within(preview).getByText('revision-1')).toBeTruthy();
  fireEvent.click(within(preview).getByRole('button', { name: 'Done' }));
  first.unmount();
  const recovery = window.sessionStorage.getItem(
    'station-task-room-draft-recovery-v1',
  );
  expect(recovery).not.toContain('Agreed brief.');
  mocks.brief = {
    ...mocks.brief,
    digest: 'b'.repeat(64),
    description: 'Updated scope',
  };
  mocks.refetch.mockResolvedValue({
    data: { context: mocks.brief },
    isError: false,
  });
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  attachScreenshot(screen.getByRole('textbox'), 'drop');
  await screen.findByRole('img', { name: 'screen.png' });
  const send = screen.getByRole('button', { name: 'Ask Researcher' });
  await waitFor(() => expect(send.matches(':disabled')).toBe(false));
  fireEvent.click(send);
  const update = await screen.findByRole('dialog', { name: 'Brief changed' });
  expect(within(update).getByText('Updated scope')).toBeTruthy();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.agent).not.toHaveBeenCalled();
  fireEvent.click(
    within(update).getByRole('button', { name: 'Close brief preview' }),
  );
  expect(screen.getByDisplayValue('Investigate')).toBeTruthy();
  fireEvent.click(send);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Use updated brief' }),
  );
  expect(mocks.agent).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    agentId: 'researcher',
    prompt: 'Investigate',
    attachments: await mocks.upload.mock.results[0].value,
    context: {
      version: 'station.task-room-context/v1',
      digest: 'b'.repeat(64),
    },
  });
});

test('a failed brief preview cannot show cached text and the request can still omit it', async () => {
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@res', selectionStart: 4 },
  });
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Check this' },
  });
  mocks.refetch.mockResolvedValueOnce({
    data: { context: mocks.brief },
    isError: true,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Preview brief' }));
  await screen.findByText(/Task brief is unavailable/);
  expect(screen.queryByText('Agreed brief.')).toBeNull();
  expect(mocks.agent).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Preview brief' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Leave out brief' }),
  );
  expect(screen.queryByRole('button', { name: 'Preview brief' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0].context).toBeUndefined();
});

test('losing room read access hides an open brief and prevents another inspection', async () => {
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Preview brief' }));
  expect(await screen.findByText('Agreed brief.')).toBeTruthy();
  view.rerender(
    <TaskRoomComposer {...props} readable={false} writable={false} />,
  );
  expect(screen.queryByText('Agreed brief.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Preview brief' })).toBeNull();
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('an authority change during latest-brief preflight retains the draft and invokes no agent', async () => {
  let release!: (value: unknown) => void;
  mocks.refetch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Private draft' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.refetch).toHaveBeenCalledOnce());
  mocks.scope.authorityKey = 'other-host';
  view.rerender(<TaskRoomComposer {...props} />);
  await act(async () =>
    release({ data: { context: mocks.brief }, isError: false }),
  );
  expect(mocks.agent).not.toHaveBeenCalled();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    'Private draft',
  );
});

test('slash commands change real Task status through its existing mutation path', async () => {
  mocks.status.mockReset().mockResolvedValue({ status: 'review' });
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '/review' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() =>
    expect(mocks.status).toHaveBeenCalledWith({
      taskId: props.taskId,
      status: 'review',
      requestScope: mocks.scope,
    }),
  );
  expect(mocks.agent).not.toHaveBeenCalled();
  expect(mocks.message).not.toHaveBeenCalled();
});

test.each([
  ['/done', 'done', 'Mark this Task done?', 'Not now', 'Mark done'],
  ['/cancel', 'canceled', 'Cancel this Task?', 'Keep Task', 'Cancel Task'],
] as const)(
  '%s waits for confirmation before changing Task status',
  async (command, status, title, dismiss, confirm) => {
    mocks.status.mockResolvedValue({ status });
    render(<TaskRoomComposer {...props} />);
    const composer = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: command } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
    expect(mocks.status).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: dismiss }));
    expect(composer.value).toBe(command);
    expect(mocks.status).not.toHaveBeenCalled();

    fireEvent.keyDown(composer, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: confirm }));
    await waitFor(() => expect(composer.value).toBe(''));
    expect(mocks.status).toHaveBeenCalledExactlyOnceWith({
      taskId: props.taskId,
      status,
      requestScope: mocks.scope,
    });
    expect(mocks.message).not.toHaveBeenCalled();
  },
);

test('a message acknowledgement preserves text entered for the next message', async () => {
  let acknowledge!: (value: unknown) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.change(textbox, { target: { value: 'First message' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  fireEvent.change(textbox, { target: { value: 'Next thought' } });
  await act(async () => acknowledge({ kind: 'committed' }));
  expect((textbox as HTMLTextAreaElement).value).toBe('Next thought');
});

/** Message sends that end when the test says so, in the order they were made. */
function heldMessages() {
  const sends: {
    text: string;
    finish(outcome: ProjectTaskRoomAppendOutcome): Promise<void>;
    lose(why?: unknown): Promise<void>;
  }[] = [];
  mocks.message.mockImplementation(
    (input: { text: string }) =>
      new Promise<ProjectTaskRoomAppendOutcome>((resolve, reject) => {
        sends.push({
          text: input.text,
          finish: (outcome) => act(async () => resolve(outcome)),
          lose: (why: unknown = new Error('lost')) =>
            act(async () => reject(why)),
        });
      }),
  );
  return sends;
}
const committed = { kind: 'committed' } as ProjectTaskRoomAppendOutcome;
const refused = {
  kind: 'rejected',
  reason: 'unsupported',
} as ProjectTaskRoomAppendOutcome;
const messageBox = () =>
  screen.getByRole('textbox', {
    name: 'Message the Task',
  }) as HTMLTextAreaElement;
const write = (value: string) =>
  fireEvent.change(messageBox(), { target: { value } });
const enter = () => fireEvent.keyDown(messageBox(), { key: 'Enter' });

describe('writing on while a message is sent', () => {
  afterEach(() => mocks.message.mockReset());

  test('Enter empties the box at once and later messages go one by one, in order', async () => {
    const sends = heldMessages();
    render(<TaskRoomComposer {...props} />);
    write('Alpha note');
    enter();
    expect(messageBox().value).toBe('');
    expect(messageBox().disabled).toBe(false);
    await waitFor(() => expect(sends).toHaveLength(1));
    write('Bravo note');
    enter();
    expect(messageBox().value).toBe('');
    write('Charlie note');
    enter();
    write('Delta half');
    expect(sends).toHaveLength(1);
    await sends[0]!.finish(committed);
    await waitFor(() => expect(sends).toHaveLength(2));
    expect(messageBox().value).toBe('Delta half');
    await sends[1]!.finish(committed);
    await waitFor(() => expect(sends).toHaveLength(3));
    await sends[2]!.finish(committed);
    expect(sends.map(({ text }) => text)).toEqual([
      'Alpha note',
      'Bravo note',
      'Charlie note',
    ]);
    expect(messageBox().value).toBe('Delta half');
  });

  test('a refused message comes back in front, and none overtakes it', async () => {
    const sends = heldMessages();
    render(<TaskRoomComposer {...props} />);
    write('Alpha note');
    enter();
    await waitFor(() => expect(sends).toHaveLength(1));
    write('Bravo note');
    enter();
    write('Charlie half');
    await sends[0]!.finish(refused);
    expect(messageBox().value).toBe('Alpha note\nBravo note\nCharlie half');
    expect(sends).toHaveLength(1);
    expect(screen.getByText('Message rejected. Draft retained.')).toBeTruthy();
  });

  test('an unknown outcome holds what was written since until it is settled', async () => {
    const sends = heldMessages();
    render(<TaskRoomComposer {...props} />);
    write('Alpha note');
    enter();
    await waitFor(() => expect(sends).toHaveLength(1));
    write('Bravo note');
    enter();
    write('Charlie half');
    await sends[0]!.lose();
    expect(messageBox().value).toBe('Alpha note');
    expect(messageBox().disabled).toBe(true);
    expect(
      screen.getByText(/Station hasn’t confirmed this message/),
    ).toBeTruthy();
    expect(sends).toHaveLength(1);
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry same room message' }),
    );
    await waitFor(() => expect(sends).toHaveLength(2));
    await sends[1]!.finish({ kind: 'duplicate' } as typeof committed);
    await waitFor(() => expect(sends).toHaveLength(3));
    expect(sends.map(({ text }) => text)).toEqual([
      'Alpha note',
      'Alpha note',
      'Bravo note',
    ]);
    await sends[2]!.finish(committed);
    expect(messageBox().value).toBe('Charlie half');
  });

  test('a message on its way is not called unconfirmed', async () => {
    const sends = heldMessages();
    render(<TaskRoomComposer {...props} />);
    write('Alpha note');
    enter();
    await waitFor(() => expect(sends).toHaveLength(1));
    expect(
      screen.queryByText(/Station hasn’t confirmed this message/),
    ).toBeNull();
    await sends[0]!.lose();
    expect(
      screen.getByText(/Station hasn’t confirmed this message/),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry same room message' }),
    );
    await waitFor(() => expect(sends).toHaveLength(2));
    await sends[1]!.lose(Object.assign(new Error('No.'), { status: 403 }));
    // The refusal is about the retry; the first try may have arrived.
    expect(
      screen.getByText(/Station hasn’t confirmed this message/),
    ).toBeTruthy();
    expect(messageBox().disabled).toBe(true);
  });

  test('a request without an answer is called unconfirmed only once that lasts', async () => {
    mocks.agent.mockRejectedValueOnce(new Error('lost'));
    vi.useFakeTimers();
    try {
      render(<TaskRoomComposer {...props} />);
      askInWords();
      // The second counts from the lost answer, not from pressing Send.
      await act(async () => {
        await vi.waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
      });
      await act(() => vi.advanceTimersByTimeAsync(900));
      expect(screen.queryByText(/hasn’t confirmed this request/)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(screen.getByText(/hasn’t confirmed this request/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    [400, /didn’t take this message/],
    [403, /can’t write in this Task/],
    [404, /can’t find this Task/],
    [409, /didn’t take this message/],
    [413, /has no room for this message/],
  ])(
    'a plain refusal (%i) gives the text back and says why',
    async (status, why) => {
      const sends = heldMessages();
      render(<TaskRoomComposer {...props} />);
      write('Alpha note');
      enter();
      await waitFor(() => expect(sends).toHaveLength(1));
      write('Bravo half');
      await sends[0]!.lose(
        Object.assign(new Error('This Task takes no messages.'), { status }),
      );
      expect(messageBox().value).toBe('Alpha note\nBravo half');
      expect(messageBox().disabled).toBe(false);
      expect(
        screen.queryByText(/Station hasn’t confirmed this message/),
      ).toBeNull();
      expect(screen.getByText(why)).toBeTruthy();
      expect(sends).toHaveLength(1);
    },
  );

  test.each([408, 500, 503])(
    'an answer that settles nothing (%i) stays unconfirmed',
    async (status) => {
      const sends = heldMessages();
      render(<TaskRoomComposer {...props} />);
      write('Alpha note');
      enter();
      await waitFor(() => expect(sends).toHaveLength(1));
      await sends[0]!.lose(Object.assign(new Error('Unavailable'), { status }));
      expect(
        screen.getByText(/Station hasn’t confirmed this message/),
      ).toBeTruthy();
      expect(messageBox().disabled).toBe(true);
    },
  );

  test('a message too long for the room stays in the box and says by how much', async () => {
    render(<TaskRoomComposer {...props} />);
    const text = 'x'.repeat(16 * 1024 + 7);
    write(text);
    enter();
    expect(
      await screen.findByText(/too long for a Task’s chat. Shorten it by 7 /),
    ).toBeTruthy();
    expect(messageBox().value).toBe(text);
    expect(messageBox().disabled).toBe(false);
    expect(mocks.message).not.toHaveBeenCalled();
  });

  test('pressing Send leaves the focus in the box', () => {
    heldMessages();
    render(<TaskRoomComposer {...props} />);
    messageBox().focus();
    write('Alpha note');
    const send = screen.getByRole('button', { name: 'Send to task room' });
    // `false`: the press was kept from moving the focus.
    expect(fireEvent.pointerDown(send)).toBe(false);
    expect(fireEvent.mouseDown(send)).toBe(false);
    messageBox().blur();
    expect(fireEvent.mouseDown(send)).toBe(true);
  });

  test('the brief shows once an Agent is asked, picked or typed', () => {
    render(<TaskRoomComposer {...props} />);
    const brief = () =>
      screen.queryByRole('checkbox', { name: 'Include brief' });
    expect(brief()).toBeNull();
    write('Which berths are free?');
    expect(brief()).toBeNull();
    write('@researcher which berths are free?');
    expect(brief()).toBeTruthy();
    write('@nobody which berths are free?');
    expect(brief()).toBeNull();
  });

  describe('without an answer', () => {
    beforeEach(() => {
      mocks.keepsTrying = true;
      vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    test('the same message goes again by itself, and the later one after it', async () => {
      const sends = heldMessages();
      render(<TaskRoomComposer {...props} />);
      write('Alpha note');
      enter();
      await pass(0);
      write('Bravo note');
      enter();
      write('Charlie half');
      await sends[0]!.lose();
      expect(messageBox().disabled).toBe(false);
      await pass(1_000);
      await sends[1]!.lose(Object.assign(new Error('down'), { status: 503 }));
      expect(screen.queryByText(/isn’t answering yet/)).toBeNull();
      await pass(5_000);
      expect(
        screen.getByText(/keeps trying to send your message; the later ones/),
      ).toBeTruthy();
      expect(messageBox().value).toBe('Charlie half');
      await sends[2]!.finish({ kind: 'duplicate' } as typeof committed);
      await pass(0);
      expect(sends.map(({ text }) => text)).toEqual([
        'Alpha note',
        'Alpha note',
        'Alpha note',
        'Bravo note',
      ]);
      const numbers = mocks.message.mock.calls.map(
        ([input]) => (input as { proposalId: string }).proposalId,
      );
      expect(new Set(numbers.slice(0, 3)).size).toBe(1);
      expect(numbers[3]).not.toBe(numbers[0]);
      expect(screen.queryByText(/isn’t answering yet/)).toBeNull();
      expect(messageBox().value).toBe('Charlie half');
    });

    test('a no to a later try leaves the first one in doubt', async () => {
      const sends = heldMessages();
      render(<TaskRoomComposer {...props} />);
      write('Alpha note');
      enter();
      await pass(0);
      await sends[0]!.lose();
      await pass(1_000);
      await sends[1]!.lose(Object.assign(new Error('No.'), { status: 403 }));
      await pass(60_000);
      expect(sends).toHaveLength(2);
      expect(
        screen.getByText(/Station hasn’t confirmed this message/),
      ).toBeTruthy();
      expect(messageBox().value).toBe('Alpha note');
    });

    test('Discard ends it at once and keeps what was written since', async () => {
      const sends = heldMessages();
      render(<TaskRoomComposer {...props} />);
      write('Alpha note');
      enter();
      await pass(0);
      write('Bravo half');
      await pass(6_000);
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Discard',
        }),
      );
      await pass(120_000);
      expect(sends).toHaveLength(1);
      expect(messageBox().value).toBe('Bravo half');
      expect(messageBox().disabled).toBe(false);
      expect(screen.queryByText(/isn’t answering yet/)).toBeNull();
    });

    test('leaving the Task ends it, and the message is offered again', async () => {
      const sends = heldMessages();
      const first = render(<TaskRoomComposer {...props} />);
      write('Alpha note');
      enter();
      await pass(0);
      await sends[0]!.lose();
      first.unmount();
      await pass(120_000);
      expect(sends).toHaveLength(1);
      render(<TaskRoomComposer {...props} />);
      expect(
        screen.getByRole('button', { name: 'Restore saved draft' }),
      ).toBeTruthy();
    });
  });

  test('discarding an unknown message keeps what was written since', async () => {
    const sends = heldMessages();
    render(<TaskRoomComposer {...props} />);
    write('Alpha note');
    enter();
    await waitFor(() => expect(sends).toHaveLength(1));
    write('Bravo half');
    await sends[0]!.lose();
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Discard',
      }),
    );
    expect(messageBox().value).toBe('Bravo half');
    expect(messageBox().disabled).toBe(false);
    expect(sends).toHaveLength(1);
  });

  test('a message written while an Agent is asked goes to the same Agent', async () => {
    const requests: { prompt: string; done(value: unknown): void }[] = [];
    mocks.agent.mockImplementation(
      (input: { prompt: string }) =>
        new Promise((done) => {
          requests.push({ prompt: input.prompt, done });
        }),
    );
    try {
      render(<TaskRoomComposer {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
      fireEvent.click(
        screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
      );
      write('Explore this');
      enter();
      await waitFor(() => expect(requests).toHaveLength(1));
      write('Then that');
      enter();
      expect(requests).toHaveLength(1);
      await act(async () =>
        requests[0]!.done({
          kind: 'recorded',
          record: { state: 'dispatched' },
        }),
      );
      await waitFor(() => expect(requests).toHaveLength(2));
      expect(requests.map(({ prompt }) => prompt)).toEqual([
        'Explore this',
        'Then that',
      ]);
      expect(mocks.message).not.toHaveBeenCalled();
    } finally {
      mocks.agent.mockReset();
    }
  });
});

test.each(['committed', 'duplicate'] as const)(
  'returns to the original input after a %s Enter send and body focus loss',
  async (kind) => {
    let acknowledge!: (value: { kind: typeof kind }) => void;
    mocks.message.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    );
    render(<TaskRoomComposer {...props} />);
    const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
    textbox.focus();
    expect(document.activeElement).toBe(textbox);
    fireEvent.change(textbox, { target: { value: 'Hello team' } });
    fireEvent.keyDown(textbox, { key: 'Enter' });
    await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
    act(() => moveFocusToBody(textbox));
    expect(document.activeElement).toBe(document.body);
    await act(async () => acknowledge({ kind }));
    expect(textbox.matches(':disabled')).toBe(false);
    expect(document.activeElement).toBe(textbox);
    expect((textbox as HTMLTextAreaElement).value).toBe('');
  },
);

test('returns lost focus once the message was taken in, without waiting for the mutation flag', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Hello team' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  act(() => moveFocusToBody(textbox));
  mocks.messagePending = true;
  view.rerender(<TaskRoomComposer {...props} />);
  expect(document.activeElement).toBe(document.body);
  await act(async () => acknowledge({ kind: 'committed' }));
  expect(textbox.matches(':disabled')).toBe(false);
  expect(document.activeElement).toBe(textbox);
});

test.each(['rejected', 'unknown'] as const)(
  'does not restore focus or clear the draft after a %s human send',
  async (outcome) => {
    let finish!: () => void;
    mocks.message.mockImplementationOnce(
      () =>
        new Promise<ProjectTaskRoomAppendOutcome>((resolve, reject) => {
          finish = () =>
            outcome === 'unknown'
              ? reject(new Error('acknowledgement lost'))
              : resolve({ kind: 'rejected', reason: 'unsupported' });
        }),
    );
    render(<TaskRoomComposer {...props} />);
    const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
    textbox.focus();
    expect(document.activeElement).toBe(textbox);
    fireEvent.change(textbox, { target: { value: 'Keep this draft' } });
    fireEvent.keyDown(textbox, { key: 'Enter' });
    await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
    act(() => moveFocusToBody(textbox));
    await act(async () => finish());
    expect(document.activeElement).toBe(document.body);
    expect((textbox as HTMLTextAreaElement).value).toBe('Keep this draft');
  },
);

test('a confirmed send preserves focus deliberately moved outside the composer', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  render(<TaskRoomComposer {...props} />);
  const outside = document.createElement('button');
  document.body.append(outside);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Hello team' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  outside.focus();
  await act(async () => acknowledge({ kind: 'committed' }));
  expect(document.activeElement).toBe(outside);
  outside.remove();
});

test.each(['task', 'authority', 'authority-roundtrip', 'unmount'] as const)(
  'a stale send cannot focus the composer after %s',
  async (change) => {
    let acknowledge!: (value: { kind: 'committed' }) => void;
    mocks.message.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    );
    const view = render(<TaskRoomComposer {...props} />);
    const original = screen.getByRole('textbox', { name: 'Message the Task' });
    original.focus();
    expect(document.activeElement).toBe(original);
    fireEvent.change(original, { target: { value: 'Hello team' } });
    fireEvent.keyDown(original, { key: 'Enter' });
    await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
    act(() => moveFocusToBody(original));
    if (change === 'unmount') {
      view.unmount();
      render(<TaskRoomComposer {...props} taskId="task-2" />);
    } else if (change === 'task') {
      view.rerender(<TaskRoomComposer {...props} taskId="task-2" />);
    } else {
      mocks.scope.authorityKey = 'home-b';
      view.rerender(<TaskRoomComposer {...props} />);
      if (change === 'authority-roundtrip') {
        mocks.scope.authorityKey = 'home-a';
        view.rerender(<TaskRoomComposer {...props} />);
      }
    }
    const successor = screen.getByRole('textbox', { name: 'Message the Task' });
    await act(async () => acknowledge({ kind: 'committed' }));
    expect(document.activeElement).not.toBe(successor);
    expect(document.activeElement).toBe(document.body);
  },
);

test('an abandoned speculative Task render does not strand the committed owner send', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const suspended = new Promise<never>(() => {});
  const attemptedOwners: string[] = [];
  let selectTask!: (taskId: string) => void;
  function SuspendAfterComposer({ taskId }: { taskId: string }) {
    attemptedOwners.push(taskId);
    if (taskId === 'speculative-task') throw suspended;
    return null;
  }
  function Caller() {
    const [taskId, setTaskId] = useState(props.taskId);
    selectTask = setTaskId;
    return (
      <Suspense fallback={<p>Loading replacement Task</p>}>
        <TaskRoomComposer {...props} taskId={taskId} />
        <SuspendAfterComposer taskId={taskId} />
      </Suspense>
    );
  }
  render(<Caller />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Committed owner message' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  act(() => moveFocusToBody(textbox));
  await act(async () => {
    startTransition(() => selectTask('speculative-task'));
  });
  // React reached the sibling after rendering the changed Composer, then suspended.
  expect(attemptedOwners).toContain('speculative-task');
  expect(screen.queryByText('Loading replacement Task')).toBeNull();
  expect(screen.getByRole('textbox', { name: 'Message the Task' })).toBe(
    textbox,
  );
  act(() => selectTask(props.taskId));
  await act(async () => acknowledge({ kind: 'committed' }));
  expect((textbox as HTMLTextAreaElement).value).toBe('');
  expect(textbox.matches(':disabled')).toBe(false);
  expect(document.activeElement).toBe(textbox);
  expect(
    screen.queryByRole('button', { name: 'Retry same room message' }),
  ).toBeNull();
});

test.each([
  'before acknowledgement',
  'at acknowledgement',
  'during unlock wait',
])(
  'competing focus %s stays canceled after its control disappears before unlock',
  async (timing) => {
    let acknowledge!: (value: { kind: 'committed' }) => void;
    mocks.message.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    );
    const view = render(<TaskRoomComposer {...props} />);
    const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      textbox.focus();
      expect(document.activeElement).toBe(textbox);
      fireEvent.change(textbox, { target: { value: 'Keep the chosen focus' } });
      fireEvent.keyDown(textbox, { key: 'Enter' });
      await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
      act(() => moveFocusToBody(textbox));
      mocks.messagePending = true;
      view.rerender(<TaskRoomComposer {...props} />);
      if (timing !== 'during unlock wait') {
        act(() => outside.focus());
        expect(document.activeElement).toBe(outside);
        if (timing === 'before acknowledgement') act(() => outside.remove());
      }
      await act(async () => acknowledge({ kind: 'committed' }));
      expect(textbox.matches(':disabled')).toBe(false);
      if (timing === 'during unlock wait') {
        act(() => outside.focus());
        expect(document.activeElement).toBe(outside);
      }
      act(() => outside.remove());
      expect(document.activeElement).toBe(document.body);
      mocks.messagePending = false;
      view.rerender(<TaskRoomComposer {...props} />);
      expect((textbox as HTMLTextAreaElement).value).toBe('');
      expect(textbox.matches(':disabled')).toBe(false);
      expect(document.activeElement).toBe(document.body);
    } finally {
      outside.remove();
    }
  },
);

test('a new incarnation of the same Task cannot receive focus from an earlier send', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Original incarnation' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  act(() => moveFocusToBody(textbox));
  view.rerender(
    <TaskRoomComposer {...props} taskCreatedAt="2026-10-01T00:00:00.000Z" />,
  );
  await act(async () => acknowledge({ kind: 'committed' }));
  expect(document.activeElement).toBe(document.body);
  expect(document.activeElement).not.toBe(
    screen.getByRole('textbox', { name: 'Message the Task' }),
  );
});

test('a revoked captured authority cannot restore focus after acknowledgement', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  let current = true;
  mocks.scope.isCurrent = () => current;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  try {
    render(<TaskRoomComposer {...props} />);
    const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
    textbox.focus();
    expect(document.activeElement).toBe(textbox);
    fireEvent.change(textbox, { target: { value: 'Original authority' } });
    fireEvent.keyDown(textbox, { key: 'Enter' });
    await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
    act(() => moveFocusToBody(textbox));
    current = false;
    await act(async () => acknowledge({ kind: 'committed' }));
    expect(document.activeElement).toBe(document.body);
    expect((textbox as HTMLTextAreaElement).value).toBe('Original authority');
  } finally {
    mocks.scope.isCurrent = () => true;
  }
});

test('focus does not return after an authority round trip during the send', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Original authority' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  act(() => moveFocusToBody(textbox));
  mocks.scope.authorityKey = 'home-b';
  view.rerender(<TaskRoomComposer {...props} />);
  mocks.scope.authorityKey = 'home-a';
  view.rerender(<TaskRoomComposer {...props} />);
  await act(async () => acknowledge({ kind: 'committed' }));
  expect(document.activeElement).toBe(document.body);
});

test('repeated Enter while a human send is pending invokes one mutation', async () => {
  let acknowledge!: (value: { kind: 'committed' }) => void;
  mocks.message.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  textbox.focus();
  expect(document.activeElement).toBe(textbox);
  fireEvent.change(textbox, { target: { value: 'Only once' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  fireEvent.keyDown(textbox, { key: 'Enter' });
  expect(mocks.message).toHaveBeenCalledOnce();
  await act(async () => acknowledge({ kind: 'committed' }));
});

test('a hand-typed exact agent mention sends the request without selecting a picker item', async () => {
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Explore the backlog' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    agentId: 'researcher',
    prompt: 'Explore the backlog',
  });
  expect(mocks.message).not.toHaveBeenCalled();
});
test('slash status changes rely on the server system line without a second composer status notice', async () => {
  mocks.status.mockResolvedValue({});
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '/review' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() =>
    expect(mocks.status).toHaveBeenCalledWith({
      taskId: 'task-1',
      status: 'review',
      requestScope: mocks.scope,
    }),
  );
  expect(screen.queryByText(/Status →/)).toBeNull();
});

test('a dispatched request needs no notice, and one not confirmed as sent says so for a few seconds', async () => {
  mocks.agent.mockImplementationOnce(async (input: TaskRoomWorkInput) => ({
    kind: 'recorded',
    record: { ...input, state: 'indeterminate' },
    replayed: false,
  }));
  vi.useFakeTimers();
  try {
    render(<TaskRoomComposer {...props} />);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '@researcher Investigate' },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send to task room' }),
      );
    });
    expect(
      screen.getByText('Agent request recorded. Execution is not confirmed.'),
    ).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(
      screen.queryByText('Agent request recorded. Execution is not confirmed.'),
    ).toBeNull();
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '@researcher Go on' },
    });
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send to task room' }),
      );
    });
    expect(mocks.agent).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Agent request/)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('Enter sends the room message while Shift+Enter and IME retain the draft', async () => {
  render(<TaskRoomComposer {...props} />);
  const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
  fireEvent.change(textbox, { target: { value: 'Hello team' } });
  fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(textbox, { key: 'Enter', isComposing: true });
  expect(mocks.message).not.toHaveBeenCalled();
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() =>
    expect(mocks.message).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'Hello team' }),
    ),
  );
});

test.each([
  ['Alice Example', '\n'],
  ['Researcher', ' '],
])(
  'selecting the person %s sends a room message without invoking an agent',
  async (name, separator) => {
    mocks.people = [name];
    render(<TaskRoomComposer {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
    fireEvent.click(screen.getByRole('option', { name: `${name} Here now` }));
    const textbox = screen.getByRole('textbox', { name: 'Message the Task' });
    fireEvent.change(textbox, {
      target: { value: `@${name}${separator}Please review the brief.` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
    await waitFor(() =>
      expect(mocks.message).toHaveBeenCalledWith(
        expect.objectContaining({
          text: `@${name}${separator}Please review the brief.`,
        }),
      ),
    );
    expect(mocks.agent).not.toHaveBeenCalled();
  },
);

test('a reload offers a draft for explicit restoration without sending or reattaching a different brief choice', async () => {
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher private unsent draft' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include brief' }));
  first.unmount();
  mocks.scope.authorityKey = 'new-page-boot';
  render(<TaskRoomComposer {...props} />);
  expect(screen.getByRole('region', { name: 'Saved Task draft' })).toBeTruthy();
  expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
  expect(mocks.agent).not.toHaveBeenCalled();
  expect(mocks.message).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher private unsent draft',
  );
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(
    false,
  );
  expect(mocks.message).not.toHaveBeenCalled();
});

test('a reload during dispatch retains its exact uncertain operation before the provider call and only retries explicitly', async () => {
  let settle!: (value: unknown) => void;
  mocks.agent.mockImplementationOnce((input: TaskRoomWorkInput) => {
    expect(
      window.sessionStorage.getItem('station-task-room-draft-recovery-v1'),
    ).toContain(input.operationId);
    return new Promise((resolve) => {
      settle = resolve;
    });
  });
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Explore exactly this' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  const original = mocks.agent.mock.calls[0][0];
  first.unmount();
  requestsCannotBeRead();
  mocks.scope.authorityKey = 'new-boot';
  mocks.brief.digest = 'b'.repeat(64);
  render(<TaskRoomComposer {...props} />);
  expect(mocks.agent).toHaveBeenCalledOnce();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
  // Station looks by itself; nobody has to ask it to.
  await waitFor(() =>
    expect(mocks.refetch.mock.calls.length).toBeGreaterThan(2),
  );
  expect(mocks.agent).toHaveBeenCalledOnce();
  await act(async () => {
    settle({ kind: 'recorded', record: { state: 'dispatched' } });
  });
  expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  expect(mocks.agent.mock.calls[1][0]).toEqual(original);
});

describe('a restored request without an answer is looked up by itself', () => {
  async function restored() {
    mocks.agent.mockRejectedValueOnce(new Error('answer lost'));
    const input = await restoredRequest();
    expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
    return input;
  }
  const box = () => screen.getByRole('textbox') as HTMLTextAreaElement;

  test('sent: the box is empty and ready', async () => {
    recorded(await restored(), 'starting', 'dispatched');
    await waitFor(() => expect(box().disabled).toBe(false), { timeout: 8_000 });
    expect(box().value).toBe('');
    expect(mocks.agent).toHaveBeenCalledOnce();
  }, 15_000);

  test('unclear: the box is ready and says so', async () => {
    recorded(await restored(), 'indeterminate');
    expect(
      await screen.findByText(/isn’t clear whether the agent/, undefined, {
        timeout: 8_000,
      }),
    ).toBeTruthy();
    expect(box().disabled).toBe(false);
  }, 15_000);

  test('refused: text and files are back, and go out as a new request', async () => {
    const first = await restored();
    recorded(first, 'refused');
    await waitFor(() => expect(box().disabled).toBe(false), { timeout: 8_000 });
    expect(box().value).toBe('@researcher Check the crane times');
    mocks.refetch.mockResolvedValue({
      data: { records: [], context: mocks.brief },
      isError: false,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
    await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
    const second = mocks.agent.mock.calls[1][0];
    expect(second.prompt).toBe(first.prompt);
    expect(second.attachments).toEqual(first.attachments);
    expect(second.operationId).not.toBe(first.operationId);
  }, 15_000);
});

test.each(['api', 'authorization', 'task', 'incarnation', 'project'])(
  'a saved draft never crosses a changed %s owner',
  async (changed) => {
    const first = render(<TaskRoomComposer {...props} />);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Only original owner' },
    });
    first.unmount();
    const next = { ...props };
    if (changed === 'api') mocks.scope.apiBase = 'http://another-station.test';
    if (changed === 'authorization')
      mocks.scope.draftRecoveryKey = 'new-authorization';
    if (changed === 'task') next.taskId = 'task-two';
    if (changed === 'incarnation')
      next.taskCreatedAt = '2026-10-01T00:00:00.000Z';
    if (changed === 'project') next.projectSlug = 'another-project';
    const second = render(<TaskRoomComposer {...next} />);
    expect(
      screen.queryByRole('region', { name: 'Saved Task draft' }),
    ).toBeNull();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
    second.unmount();
    mocks.scope.apiBase = 'http://station.test';
    mocks.scope.draftRecoveryKey = 'home-a-authorization-1';
    render(<TaskRoomComposer {...props} />);
    expect(
      await screen.findByRole('button', { name: 'Restore saved draft' }),
    ).toBeTruthy();
    expect(mocks.message).not.toHaveBeenCalled();
  },
);

test('an uncertain room message reuses its exact proposal after reload and Cancel preserves it', async () => {
  mocks.message.mockRejectedValueOnce(new Error('acknowledgement lost'));
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Hello exactly once' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await screen.findByText(/Station hasn’t confirmed this message/);
  const original = mocks.message.mock.calls[0][0];
  first.unmount();
  const second = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Discard saved draft' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
  );
  expect(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  ).toBeTruthy();
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  expect(mocks.message).toHaveBeenCalledOnce();
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same room message' }),
  );
  await waitFor(() => expect(mocks.message).toHaveBeenCalledTimes(2));
  expect(mocks.message.mock.calls[1][0]).toEqual(original);
  await waitFor(() =>
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(''),
  );
  second.unmount();
  render(<TaskRoomComposer {...props} />);
  expect(screen.queryByRole('region', { name: 'Saved Task draft' })).toBeNull();
});

test('recovery storage failure refuses provider invocation and keeps the draft', async () => {
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Keep me' },
  });
  const store = vi
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new Error('quota');
    });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
    await screen.findByText(/Recovery could not be updated/);
    expect(mocks.agent).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      'Keep me',
    );
  } finally {
    store.mockRestore();
    view.unmount();
  }
});

test('a saved agent cannot be silently replaced by a newly available recipient', async () => {
  mocks.agent.mockRejectedValueOnce(new Error('unknown'));
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Exact request' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  first.unmount();
  requestsCannotBeRead();
  mocks.researcherAvailable = false;
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  await screen.findByText(/The saved agent is unavailable/);
  expect(mocks.agent).toHaveBeenCalledOnce();
  expect(mocks.message).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
});

test('confirmed discard removes reload recovery without claiming an uncertain request failed', async () => {
  mocks.agent.mockRejectedValueOnce(new Error('unknown'));
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Exact request' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  first.unmount();
  requestsCannotBeRead();
  const next = render(<TaskRoomComposer {...props} />);
  // Only after Station has looked for the request itself.
  fireEvent.click(
    await screen.findByRole('button', { name: 'Discard saved draft' }),
  );
  expect(screen.getByRole('dialog').textContent).toContain(
    'A request that was already sent may still run',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  next.unmount();
  render(<TaskRoomComposer {...props} />);
  expect(screen.queryByRole('region', { name: 'Saved Task draft' })).toBeNull();
  expect(mocks.agent).toHaveBeenCalledOnce();
});

test('malformed saved uncertainty refuses recovery rather than minting a replacement operation', () => {
  window.sessionStorage.setItem(
    'station-task-room-draft-recovery-v1',
    '{not-json',
  );
  render(<TaskRoomComposer {...props} />);
  expect(screen.getByRole('alert').textContent).toContain(
    'recovery is unavailable',
  );
  expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
  expect(mocks.agent).not.toHaveBeenCalled();
  expect(mocks.message).not.toHaveBeenCalled();
});

test('restoring an ordinary mention of a person cannot turn it into an agent request', async () => {
  mocks.people = ['Researcher'];
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(screen.getByRole('option', { name: 'Researcher Here now' }));
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@Researcher Please review' },
  });
  first.unmount();
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('a second mounted room composer cannot overwrite another view’s uncertain operation', async () => {
  mocks.agent.mockRejectedValueOnce(new Error('acknowledgement lost'));
  const first = render(<TaskRoomComposer {...props} />);
  const second = render(<TaskRoomComposer {...props} />);
  fireEvent.change(within(first.container).getByRole('textbox'), {
    target: { value: '@researcher Preserve this exact operation' },
  });
  fireEvent.click(
    within(first.container).getByRole('button', { name: 'Send to task room' }),
  );
  await within(first.container).findByText(
    /Station hasn’t confirmed this request/,
  );
  const original = mocks.agent.mock.calls[0][0];
  fireEvent.change(within(second.container).getByRole('textbox'), {
    target: { value: 'A different unsent message' },
  });
  fireEvent.click(
    within(second.container).getByRole('button', { name: 'Send to task room' }),
  );
  await act(async () => {});
  expect(mocks.message).not.toHaveBeenCalled();
  expect(
    window.sessionStorage.getItem('station-task-room-draft-recovery-v1'),
  ).toContain(original.operationId);
});

test('a busy folder names its Task, keeps the text and sends again as a new request', async () => {
  mocks.agent
    .mockResolvedValueOnce({
      kind: 'refused',
      reason: 'folder-busy',
      holder: {
        place: { kind: 'task', id: 'task/2', title: 'Fix the checkout total' },
      },
    })
    .mockResolvedValueOnce({
      kind: 'recorded',
      record: { state: 'dispatched' },
    });
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  const link = await screen.findByRole('link', {
    name: 'Fix the checkout total',
  });
  expect(link.getAttribute('href')).toBe('/tasks/task%2F2');
  expect(link.closest('[role="status"]')?.textContent).toBe(
    'Another agent is working in this Project’s folder: Fix the checkout total. Nothing was sent.',
  );
  expect(document.body.textContent).not.toMatch(/unknown outcome|confirm/i);
  // As it was before sending: the text as typed, and no agent label.
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  expect(screen.queryByRole('button', { name: 'Ask Researcher' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  const [first, second] = mocks.agent.mock.calls.map(([input]) => input);
  expect(second.prompt).toBe(first.prompt);
  expect(second.operationId).not.toBe(first.operationId);
  await waitFor(() =>
    expect(
      screen.queryByRole('link', { name: 'Fix the checkout total' }),
    ).toBeNull(),
  );
});

test('a chat that waits for this person is named, opens, and does not hold them back', async () => {
  mocks.agent.mockResolvedValueOnce({
    kind: 'refused',
    reason: 'folder-busy',
    canStartAnyway: true,
    holder: {
      name: 'Harbor Helper',
      waitsFor: 'approval',
      yours: true,
      place: {
        kind: 'chat',
        sessionId: 'session-7',
        title: 'Tidy the harbour map',
      },
    },
  });
  const open = vi
    .spyOn(openChatsStore, 'openConversation')
    .mockResolvedValue(true);
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  const chat = await screen.findByRole('button', {
    name: 'Tidy the harbour map',
  });
  expect(chat.closest('[role="status"]')?.textContent).toBe(
    'Harbor Helper is waiting for your yes and keeps this Project’s folder: Tidy the harbour map. Nothing was sent. If you start now, both change the same files.',
  );
  fireEvent.click(chat);
  expect(open).toHaveBeenCalledWith('session-7');

  fireEvent.click(screen.getByRole('button', { name: 'Start now anyway' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  const [first, second] = mocks.agent.mock.calls.map(([input]) => input);
  expect(first).not.toHaveProperty('startInBusyFolder');
  expect(second).toMatchObject({
    prompt: first.prompt,
    startInBusyFolder: true,
  });
  expect(second.operationId).not.toBe(first.operationId);
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: 'Start now anyway' }),
    ).toBeNull(),
  );
  open.mockRestore();
});

test('a refused retry does not erase the original unknown operation or unlock a replacement send', async () => {
  mocks.agent
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ kind: 'refused', reason: 'conflict' });
  const first = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Keep original intent' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  const original = mocks.agent.mock.calls[0][0];
  first.unmount();
  requestsCannotBeRead();
  const next = render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await screen.findByText(/The original request remains unconfirmed/);
  expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
  expect(mocks.agent.mock.calls[1][0]).toEqual(original);
  next.unmount();
  render(<TaskRoomComposer {...props} />);
  expect(
    (await screen.findByRole('region', { name: 'Saved Task draft' }))
      .textContent,
  ).toContain('unknown outcome');
  expect(mocks.agent).toHaveBeenCalledTimes(2);
});

test.each([
  'missing-operation',
  'changed-recipient',
  'changed-visible-prompt',
  'unsupported-payload',
  'duplicate-owner',
  'over-capacity',
])(
  'a corrupt saved request (%s) refuses restoration without any new send',
  async (corruption) => {
    mocks.agent.mockRejectedValueOnce(new Error('unknown'));
    const first = render(<TaskRoomComposer {...props} />);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '@researcher Exact request' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
    await screen.findByText(/Station hasn’t confirmed this request/);
    first.unmount();
    const key = 'station-task-room-draft-recovery-v1';
    const saved = JSON.parse(window.sessionStorage.getItem(key)!);
    const record = saved.entries[0];
    if (corruption === 'missing-operation')
      delete record.unconfirmed.operationId;
    if (corruption === 'changed-recipient') record.recipient.id = 'builder';
    if (corruption === 'changed-visible-prompt')
      record.draft = 'A different prompt';
    if (corruption === 'unsupported-payload')
      record.unconfirmed.model = { override: 'unexpected' };
    if (corruption === 'duplicate-owner') saved.entries.push(record);
    if (corruption === 'over-capacity')
      saved.entries = Array.from({ length: 21 }, (_, index) => ({
        ...record,
        owner: `owner-${index}`,
      }));
    window.sessionStorage.setItem(key, JSON.stringify(saved));
    render(<TaskRoomComposer {...props} />);
    expect(
      screen.queryByRole('button', { name: 'Restore saved draft' }),
    ).toBeNull();
    expect(screen.getByRole('textbox').matches(':disabled')).toBe(true);
    expect(mocks.agent).toHaveBeenCalledOnce();
    expect(mocks.message).not.toHaveBeenCalled();
  },
);

const screenshot = () =>
  new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'screen.png', {
    type: 'image/png',
  });
function attachScreenshot(textbox: HTMLElement, intake: 'paste' | 'drop') {
  const data = { types: ['Files'], files: [screenshot()], items: [] };
  if (intake === 'paste') fireEvent.paste(textbox, { clipboardData: data });
  else fireEvent.drop(textbox, { dataTransfer: data });
}
test.each(['paste', 'drop'] as const)(
  '%s attaches an image-only Task message with visible preview and uploaded reference',
  async (intake) => {
    render(<TaskRoomComposer {...props} />);
    attachScreenshot(
      screen.getByRole('textbox', { name: 'Message the Task' }),
      intake,
    );
    expect(await screen.findByRole('img', { name: 'screen.png' })).toBeTruthy();
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'Send to task room' })
          .matches(':disabled'),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
    await waitFor(() => expect(mocks.message).toHaveBeenCalledOnce());
    expect(mocks.upload.mock.calls[0][3]).toEqual([
      {
        kind: 'image',
        name: 'screen.png',
        mimeType: 'image/png',
        size: 8,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      },
    ]);
    expect(mocks.message.mock.calls[0][0]).toMatchObject({
      text: 'Attached files',
      attachments: await mocks.upload.mock.results[0].value,
    });
    await waitFor(() =>
      expect(screen.queryByRole('img', { name: 'screen.png' })).toBeNull(),
    );
  },
);
test('an image-only agent request survives lost acknowledgement and reload with the same attachment and operation', async () => {
  mocks.agent.mockRejectedValueOnce(new Error('Lost acknowledgement'));
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  await waitFor(() =>
    expect(
      screen
        .getByRole('button', { name: 'Ask Researcher' })
        .matches(':disabled'),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Ask Researcher' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  const original = mocks.agent.mock.calls[0][0];
  expect(original).toMatchObject({
    prompt: 'See attached files.',
    attachments: await mocks.upload.mock.results[0].value,
  });
  view.unmount();
  requestsCannotBeRead();
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  expect(mocks.agent.mock.calls[1][0]).toEqual(original);
  expect(mocks.upload).toHaveBeenCalledOnce();
});

test.each([
  ['a busy folder', { kind: 'refused', reason: 'folder-busy' }],
  [
    'a replayed refusal',
    { kind: 'recorded', record: { state: 'refused' }, replayed: true },
  ],
])('files of a restored request go again after %s', async (_name, refusal) => {
  mocks.agent
    .mockRejectedValueOnce(new Error('Lost acknowledgement'))
    .mockResolvedValueOnce(refusal)
    .mockResolvedValueOnce({
      kind: 'recorded',
      record: { state: 'dispatched' },
    });
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Ask an agent' }));
  fireEvent.click(
    screen.getByRole('option', { name: /^Researcher Agent @researcher\b/ }),
  );
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  const ask = () => screen.getByRole('button', { name: 'Ask Researcher' });
  await waitFor(() => expect(ask().matches(':disabled')).toBe(false));
  fireEvent.click(ask());
  await screen.findByText(/Station hasn’t confirmed this request/);
  const original = mocks.agent.mock.calls[0][0];
  // A reload forgets the chosen files; only the request knows them.
  view.unmount();
  requestsCannotBeRead();
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  const kept = await screen.findByRole('group', {
    name: 'Files that go with your message',
  });
  expect(kept.textContent).toContain('screen.png');

  // And over one more reload.
  cleanup();
  mocks.refetch.mockResolvedValue({
    data: { records: [], context: mocks.brief },
    isError: false,
  });
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  await waitFor(() => expect(ask().matches(':disabled')).toBe(false));
  fireEvent.click(ask());
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(3));
  const again = mocks.agent.mock.calls[2][0];
  expect(again.attachments).toEqual(original.attachments);
  expect(again.operationId).not.toBe(original.operationId);
  expect(mocks.upload).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(
      screen.queryByRole('group', {
        name: 'Files that go with your message',
      }),
    ).toBeNull(),
  );
});

test('a retry that is refused does not put the agent into its next request', async () => {
  mocks.agent
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({ kind: 'refused', reason: 'folder-busy' })
    .mockResolvedValueOnce({
      kind: 'recorded',
      record: { state: 'dispatched' },
    });
  render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await screen.findByText(/Another agent is working/);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(3));
  const [first, , third] = mocks.agent.mock.calls.map(([input]) => input);
  expect(third.prompt).toBe(first.prompt);
  expect(third.agentId).toBe(first.agentId);
});

/** A request whose answer got lost, found again after a reload. */
async function restoredRequest() {
  const view = render(<TaskRoomComposer {...props} />);
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await screen.findByText(/Station hasn’t confirmed this request/);
  view.unmount();
  requestsCannotBeRead();
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  return mocks.agent.mock.calls[0][0];
}
const STARTING = {
  kind: 'recorded',
  record: { state: 'starting' },
  replayed: true,
};

test('a request that is still starting keeps its text and files until its end is known', async () => {
  mocks.agent
    .mockRejectedValueOnce(new Error('Lost acknowledgement'))
    .mockResolvedValueOnce(STARTING)
    .mockResolvedValueOnce(STARTING)
    .mockResolvedValueOnce({ kind: 'refused', reason: 'folder-busy' });
  const original = await restoredRequest();
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  expect(
    await screen.findByText(
      'The agent is still being started. Station looks again by itself.',
    ),
  ).toBeTruthy();
  // The box is free for the next text meanwhile.
  const box = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(box.value).toBe('');
  expect(box.disabled).toBe(false);
  // Asked again without a press, as the same request.
  await screen.findByText(/Another agent is working/, {}, { timeout: 8_000 });
  expect(mocks.agent).toHaveBeenCalledTimes(4);
  expect(mocks.agent.mock.calls.slice(1).map(([input]) => input)).toEqual([
    original,
    original,
    original,
  ]);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  expect(
    screen.getByRole('group', { name: 'Files that go with your message' })
      .textContent,
  ).toContain('screen.png');
}, 15_000);

test('a request that was still starting and then runs leaves an empty box', async () => {
  mocks.agent
    .mockRejectedValueOnce(new Error('Lost acknowledgement'))
    .mockResolvedValueOnce(STARTING)
    .mockResolvedValueOnce({
      kind: 'recorded',
      record: { state: 'dispatched' },
      replayed: true,
    });
  await restoredRequest();
  fireEvent.click(
    screen.getByRole('button', { name: 'Retry same agent request' }),
  );
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(3), {
    timeout: 8_000,
  });
  await screen.findByRole('button', { name: 'Send to task room' });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect(
    screen.queryByRole('group', { name: 'Files that go with your message' }),
  ).toBeNull();
}, 15_000);

/** Sends a request with a file and leaves the page before its answer. */
async function leaveAfterSending() {
  mocks.agent.mockImplementationOnce(() => new Promise(() => {}));
  const view = render(<TaskRoomComposer {...props} />);
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  view.unmount();
  return mocks.agent.mock.calls[0][0];
}
/** What Station's list of requests says, reading by reading. */
function recorded(input: TaskRoomWorkInput, ...states: string[]) {
  mocks.refetch.mockImplementation(async () => {
    const state = states.length > 1 ? states.shift() : states[0];
    return {
      isError: false,
      data: { records: state ? [{ ...input, state }] : [] },
    };
  });
}

test('coming back after leaving right away finds the box ready when the request was sent', async () => {
  const input = await leaveAfterSending();
  recorded(input, 'starting', 'dispatched');
  render(<TaskRoomComposer {...props} />);
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Ask an agent' }).matches(':disabled'),
    ).toBe(false),
  );
  expect(screen.queryByText(/unknown outcome/)).toBeNull();
  expect(screen.queryByRole('region', { name: 'Saved Task draft' })).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  // Nor does the next reload find anything.
  cleanup();
  render(<TaskRoomComposer {...props} />);
  expect(screen.queryByRole('region', { name: 'Saved Task draft' })).toBeNull();
  expect(mocks.agent).toHaveBeenCalledOnce();
});

test('coming back finds text and files when the request was refused meanwhile', async () => {
  const input = await leaveAfterSending();
  recorded(input, 'refused');
  render(<TaskRoomComposer {...props} />);
  expect(await screen.findByText(/nothing was sent/i)).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  expect(
    screen.getByRole('group', { name: 'Files that go with your message' })
      .textContent,
  ).toContain('screen.png');
  expect(mocks.agent).toHaveBeenCalledOnce();
});

test('a request the closing page dropped comes back as text, and keeps its id when sent again', async () => {
  const input = await leaveAfterSending();
  mocks.window += 1;
  recorded(input, '');
  vi.useFakeTimers();
  try {
    render(<TaskRoomComposer {...props} />);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    // Looked for first; the person is asked nothing.
    // Station does this by itself, so the notice stays calm.
    expect(
      screen
        .getByText(/finding out whether your request/)
        .closest('.task-room-send-notice--warning'),
    ).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Saved Task draft' }),
    ).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
  } finally {
    vi.useRealTimers();
  }
  expect(
    (await screen.findByText(/wasn’t sent when you left/)).closest(
      '.task-room-send-notice--warning',
    ),
  ).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  mocks.refetch.mockResolvedValue({
    data: { records: [], context: mocks.brief },
    isError: false,
  });
  // Only the person sends it. Under its old id, so that a request which did
  // arrive after all runs once.
  expect(mocks.agent).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  expect(mocks.agent.mock.calls[1][0]).toMatchObject({
    operationId: input.operationId,
    prompt: input.prompt,
    attachments: input.attachments,
  });
});

test('a saved request is asked about while Station cannot be read, and resolves by itself', async () => {
  const input = await leaveAfterSending();
  let known = false;
  mocks.refetch.mockImplementation(async () =>
    known
      ? {
          isError: false,
          data: { records: [{ ...input, state: 'dispatched' }] },
        }
      : { isError: true, data: undefined },
  );
  render(<TaskRoomComposer {...props} />);
  expect(
    await screen.findByRole('region', { name: 'Saved Task draft' }),
  ).toBeTruthy();
  known = true;
  await waitFor(
    () =>
      expect(
        screen.queryByRole('region', { name: 'Saved Task draft' }),
      ).toBeNull(),
    { timeout: 5_000 },
  );
  // Station only looks; it never sends anything by itself after a reload.
  expect(mocks.agent).toHaveBeenCalledOnce();
}, 10_000);

test('a request is still sent when its page is left while the brief is read', async () => {
  let read!: () => void;
  const gate = new Promise<void>((resolve) => {
    read = resolve;
  });
  const answer = mocks.refetch.getMockImplementation()!;
  mocks.refetch.mockImplementationOnce(async () => {
    await gate;
    return answer();
  });
  const view = render(<TaskRoomComposer {...props} />);
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  expect(mocks.leavesFreely()).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
  expect(mocks.agent).not.toHaveBeenCalled();
  expect(mocks.leavesFreely()).toBe(true);
  view.unmount();
  await act(async () => read());
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    prompt: 'Check the crane times',
  });
  await waitFor(() => expect(mocks.leavesFreely()).toBe(false));
});

/** Comes back to the Task: a new box, with what Station's list says. */
function comeBack() {
  render(<TaskRoomComposer {...props} />);
  return screen.getByRole('textbox') as HTMLTextAreaElement;
}
const askInWords = () => {
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: '@researcher Check the crane times' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
};

test('coming back to a start with an unclear end leaves a usable box and says so', async () => {
  const input = await leaveAfterSending();
  recorded(input, 'indeterminate');
  const box = comeBack();
  expect(await screen.findByText(/isn’t clear whether the agent/)).toBeTruthy();
  expect(box.value).toBe('');
  expect(box.disabled).toBe(false);
  expect(mocks.agent).toHaveBeenCalledOnce();
});

test.each(['starting', 'a state of a newer Station'])(
  'a request that stays "%s" does not lock the box for good',
  async (state) => {
    const input = await leaveAfterSending();
    recorded(input, state);
    vi.useFakeTimers();
    try {
      comeBack();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(screen.getByText(/finding out whether your request/)).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(25_000));
      expect(
        screen.getByRole('button', { name: 'Restore saved draft' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Discard saved draft' }),
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  },
);

test('leaving while a file still uploads sends the request with the file', async () => {
  let uploaded!: () => void;
  const files = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'image' as const,
      name: 'screen.png',
      mimeType: 'image/png',
      size: 8,
    },
  ];
  mocks.upload.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        uploaded = () => resolve(files);
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  askInWords();
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledOnce());
  view.unmount();
  // Back again before it went out: no false "not sent", no second one.
  comeBack();
  expect(
    await screen.findByText(/finding out whether your request/),
  ).toBeTruthy();
  expect(screen.queryByText(/wasn’t sent/)).toBeNull();
  await act(async () => uploaded());
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    prompt: 'Check the crane times',
    attachments: files,
  });
});

test.each([
  ['text', /Send it now\?/],
  ['files', /Choose your files again/],
] as const)(
  'a reload while a request with %s is prepared gives the text back and says so',
  async (kind, words) => {
    mocks.refetch.mockImplementation(() => new Promise(() => {}));
    const view = render(<TaskRoomComposer {...props} />);
    if (kind === 'files') {
      attachScreenshot(
        screen.getByRole('textbox', { name: 'Message the Task' }),
        'paste',
      );
      await screen.findByRole('img', { name: 'screen.png' });
    }
    askInWords();
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledOnce());
    view.unmount();
    mocks.window += 1;
    const box = comeBack();
    expect(await screen.findByText(words)).toBeTruthy();
    expect(box.value).toBe('@researcher Check the crane times');
    expect(mocks.agent).not.toHaveBeenCalled();
  },
);

test('a request that ends unsent after its page was left comes back and says so', async () => {
  let read!: (result: unknown) => void;
  mocks.refetch.mockImplementation(
    () =>
      new Promise((resolve) => {
        read = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  askInWords();
  await waitFor(() => expect(mocks.refetch).toHaveBeenCalledOnce());
  view.unmount();
  // Reading the brief fails, and once more after that.
  await act(async () => read({ isError: true }));
  await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(2));
  await act(async () => read({ isError: true }));
  const box = comeBack();
  expect(await screen.findByText(/wasn’t sent when you left/)).toBeTruthy();
  expect(box.value).toBe('@researcher Check the crane times');
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('a slow first sending is not called unsent, and goes out once', async () => {
  let answer!: (outcome: unknown) => void;
  mocks.agent.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  askInWords();
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  const input = mocks.agent.mock.calls[0][0];
  view.unmount();
  vi.useFakeTimers();
  try {
    comeBack();
    // Twelve seconds without a trace of it in Station's list.
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(screen.getByText(/finding out whether your request/)).toBeTruthy();
    expect(screen.queryByText(/wasn’t sent/)).toBeNull();
    recorded(input, 'dispatched');
    await act(async () =>
      answer({
        kind: 'recorded',
        record: { ...input, state: 'dispatched' },
        replayed: false,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(10_000));
  } finally {
    vi.useRealTimers();
  }
  expect(screen.queryByText(/finding out whether/)).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(
    false,
  );
  expect(mocks.agent).toHaveBeenCalledOnce();
});

test('a refusal that came after the page was left still names the busy Task', async () => {
  let answer!: (outcome: unknown) => void;
  mocks.agent.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const view = render(<TaskRoomComposer {...props} />);
  askInWords();
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  view.unmount();
  recorded(mocks.agent.mock.calls[0][0], 'refused');
  await act(async () =>
    answer({
      kind: 'refused',
      reason: 'folder-busy',
      holder: {
        place: { kind: 'task', id: 'task-2', title: 'Fix the checkout total' },
      },
    }),
  );
  comeBack();
  expect(
    await screen.findByRole('link', { name: 'Fix the checkout total' }),
  ).toBeTruthy();
});

test('Send works before the agents are loaded, also when the page is left', async () => {
  mocks.agentsLoaded = false;
  let loaded!: () => void;
  const agents = mocks.readAgents.getMockImplementation()!;
  mocks.readAgents.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      loaded = resolve;
    });
    // Leaving cancels a page's own reading.
    return { isError: false, data: undefined };
  });
  const view = render(<TaskRoomComposer {...props} />);
  askInWords();
  await waitFor(() => expect(mocks.readAgents).toHaveBeenCalledOnce());
  expect(mocks.leavesFreely()).toBe(true);
  expect(screen.queryByText(/Pick an agent/)).toBeNull();
  view.unmount();
  mocks.readAgents.mockImplementation(agents);
  await act(async () => loaded());
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
  expect(mocks.agent.mock.calls[0][0]).toMatchObject({
    agentId: 'researcher',
    prompt: 'Check the crane times',
  });
});

test('agents that cannot be read are said, and the text stays', async () => {
  mocks.agentsLoaded = false;
  mocks.readAgents.mockResolvedValue({ isError: true, data: undefined });
  render(<TaskRoomComposer {...props} />);
  askInWords();
  expect(await screen.findByText(/Station didn’t answer/)).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  expect(mocks.agent).not.toHaveBeenCalled();
  await waitFor(() => expect(mocks.leavesFreely()).toBe(false));
});

test('a reading that never ends gives the way out after thirty seconds', async () => {
  await leaveAfterSending();
  mocks.refetch.mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText(/finding out whether your request/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(29_500));
  } finally {
    vi.useRealTimers();
  }
  expect(
    screen.getByRole('button', { name: 'Restore saved draft' }),
  ).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Discard saved draft' }),
  ).toBeTruthy();
});

test('Send with a Station that never answers gives the text back, and nothing goes out later', async () => {
  let answer!: (result: unknown) => void;
  mocks.agentsLoaded = false;
  mocks.readAgents.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  vi.useFakeTimers();
  try {
    render(<TaskRoomComposer {...props} />);
    askInWords();
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    expect(screen.getByText(/Station isn’t answering yet/)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    expect(
      screen.getByText(/Station didn’t answer, so nothing was sent/),
    ).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
      '@researcher Check the crane times',
    );
    // An hour later the connection is back.
    await act(() => vi.advanceTimersByTimeAsync(3_600_000));
    await act(async () =>
      answer({
        isError: false,
        data: {
          targets: [{ id: 'researcher', name: 'Researcher', ready: true }],
        },
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(60_000));
  } finally {
    vi.useRealTimers();
  }
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('coming back during the upload and waiting past the handover, Discard still frees the box', async () => {
  let uploaded!: () => void;
  mocks.upload.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        uploaded = () =>
          resolve([
            {
              id: '00000000-0000-4000-8000-000000000001',
              kind: 'image',
              name: 'screen.png',
              mimeType: 'image/png',
              size: 8,
            },
          ]);
      }),
  );
  mocks.agent.mockImplementationOnce(() => new Promise(() => {}));
  const view = render(<TaskRoomComposer {...props} />);
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  askInWords();
  await waitFor(() => expect(mocks.upload).toHaveBeenCalledOnce());
  view.unmount();
  vi.useFakeTimers();
  try {
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await act(async () => uploaded());
    await act(() => vi.advanceTimersByTimeAsync(40_000));
    expect(mocks.agent).toHaveBeenCalledOnce();
    expect(screen.getByText(/unknown outcome/)).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
  fireEvent.click(screen.getByRole('button', { name: 'Discard saved draft' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard' }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // The page that was left had handed it over; what can still end, ends.
  expect(mocks.sendingSignal?.aborted).toBe(true);
  const box = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(box.disabled).toBe(false);
  expect(box.value).toBe('');
});

test('a sending that takes over a minute is still not called unsent', async () => {
  let answer!: (outcome: unknown) => void;
  mocks.keepsTrying = true;
  mocks.agent.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  // Before sending: its own minute has to pass in this time, too.
  vi.useFakeTimers();
  try {
    const view = render(<TaskRoomComposer {...props} />);
    askInWords();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(mocks.agent).toHaveBeenCalledOnce();
    const input = mocks.agent.mock.calls[0][0];
    view.unmount();
    await act(() => vi.advanceTimersByTimeAsync(70_000));
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.queryByText(/wasn’t sent/)).toBeNull();
    recorded(input, 'dispatched');
    await act(async () =>
      answer({
        kind: 'recorded',
        record: { ...input, state: 'dispatched' },
        replayed: false,
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(15_000));
  } finally {
    vi.useRealTimers();
    mocks.keepsTrying = false;
  }
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(
    false,
  );
  expect(mocks.agent).toHaveBeenCalledOnce();
});

test('"was not sent" and one more reload: the unchanged text keeps its number', async () => {
  const input = await leaveAfterSending();
  mocks.window += 1;
  recorded(input, '');
  vi.useFakeTimers();
  try {
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getByText(/wasn’t sent when you left/)).toBeTruthy();
  cleanup();
  mocks.window += 1;
  mocks.refetch.mockResolvedValue({
    data: { records: [], context: mocks.brief },
    isError: false,
  });
  render(<TaskRoomComposer {...props} />);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Restore saved draft' }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  expect(mocks.agent.mock.calls[1][0].operationId).toBe(input.operationId);
});

test('a request that arrived after all is not started a second time', async () => {
  const input = await leaveAfterSending();
  mocks.window += 1;
  recorded(input, '');
  vi.useFakeTimers();
  try {
    comeBack();
    await act(() => vi.advanceTimersByTimeAsync(20_000));
  } finally {
    vi.useRealTimers();
  }
  mocks.refetch.mockResolvedValue({
    data: { records: [], context: mocks.brief },
    isError: false,
  });
  mocks.agent.mockResolvedValueOnce({ kind: 'refused', reason: 'conflict' });
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  expect(await screen.findByText(/isn’t clear whether the agent/)).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(
    false,
  );
});

test('readings that a reload cuts off do not hide that a request was on its way', async () => {
  let cutOff!: () => void;
  mocks.refetch.mockImplementation(
    () =>
      new Promise((resolve) => {
        cutOff = () => resolve({ isError: true, data: undefined });
      }),
  );
  render(<TaskRoomComposer {...props} />);
  askInWords();
  await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
  // In this order: a browser cuts them off before it says `pagehide`.
  window.dispatchEvent(new Event('beforeunload'));
  await act(async () => cutOff());
  window.dispatchEvent(new Event('pagehide'));
  cleanup();
  // The next page: it knows of no sending, and the event is over.
  window.dispatchEvent(new Event('pageshow'));
  mocks.window += 1;
  const box = comeBack();
  expect(await screen.findByText(/wasn’t sent when you left/)).toBeTruthy();
  expect(box.value).toBe('@researcher Check the crane times');
  expect(mocks.agent).not.toHaveBeenCalled();
});

describe('the same Task open twice in one window', () => {
  const boxIn = (view: ReturnType<typeof render>) =>
    within(view.container).getByRole('textbox') as HTMLTextAreaElement;
  const sendIn = (view: ReturnType<typeof render>) => {
    fireEvent.change(boxIn(view), {
      target: { value: '@researcher Check the crane times' },
    });
    fireEvent.click(
      within(view.container).getByRole('button', { name: 'Send to task room' }),
    );
  };

  test('a second view leaves a request alone that the first one is sending', async () => {
    let answer!: (outcome: unknown) => void;
    mocks.agent.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const first = render(<TaskRoomComposer {...props} />);
    sendIn(first);
    await waitFor(() => expect(mocks.agent).toHaveBeenCalledOnce());
    const input = mocks.agent.mock.calls[0][0];
    recorded(input, 'dispatched');
    const second = render(<TaskRoomComposer {...props} />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 1_200)));
    await act(async () =>
      answer({
        kind: 'recorded',
        record: { ...input, state: 'dispatched' },
        replayed: false,
      }),
    );
    for (const view of [first, second])
      await waitFor(
        () => {
          expect(boxIn(view).disabled).toBe(false);
          expect(boxIn(view).value).toBe('');
        },
        { timeout: 5_000 },
      );
    expect(screen.queryByText(/could not be saved/)).toBeNull();
    expect(mocks.agent).toHaveBeenCalledOnce();
  }, 15_000);

  test('Discard frees a view whose saved copy the other one has cleared', async () => {
    mocks.agent.mockRejectedValueOnce(new Error('answer lost'));
    const first = render(<TaskRoomComposer {...props} />);
    sendIn(first);
    await screen.findByText(/Station hasn’t confirmed this request/);
    recorded(mocks.agent.mock.calls[0][0], 'dispatched');
    const second = render(<TaskRoomComposer {...props} />);
    await waitFor(() => expect(boxIn(second).disabled).toBe(false));
    fireEvent.click(
      within(first.container).getByRole('button', { name: 'Discard' }),
    );
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Discard',
      }),
    );
    await waitFor(() => expect(boxIn(first).disabled).toBe(false));
    expect(boxIn(first).value).toBe('');
    expect(screen.queryByText(/could not be saved/)).toBeNull();
  });
});

test('a request that could not go out keeps the agent’s name out of the next one', async () => {
  mocks.agent.mockRejectedValueOnce(
    new TaskRoomWorkNotSentError('Nothing was sent.'),
  );
  render(<TaskRoomComposer {...props} />);
  askInWords();
  await waitFor(() =>
    expect(
      document.querySelector('.task-room-send-notice')?.textContent,
    ).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send to task room' }));
  await waitFor(() => expect(mocks.agent).toHaveBeenCalledTimes(2));
  expect(mocks.agent.mock.calls.map(([input]) => input.prompt)).toEqual([
    'Check the crane times',
    'Check the crane times',
  ]);
});

describe('a request that waits for the connection after its page was left', () => {
  const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const online = vi.spyOn(navigator, 'onLine', 'get');
  /** Send while offline, leave, and come back for long enough to decide. */
  async function leaveOfflineAndComeBack() {
    mocks.keepsTrying = true;
    online.mockReturnValue(false);
    const view = render(<TaskRoomComposer {...props} />);
    askInWords();
    await later(500);
    const { operationId } = JSON.parse(
      window.sessionStorage.getItem('station-task-room-draft-recovery-v1')!,
    ).entries[0].unconfirmed;
    view.unmount();
    requestsCannotBeRead();
    comeBack();
    await later(31_000);
    return {
      operationId,
      async connect() {
        online.mockReturnValue(true);
        window.dispatchEvent(new Event('online'));
        await later(120_000);
      },
    };
  }
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    online.mockReturnValue(true);
  });
  afterAll(() => online.mockRestore());

  test('goes out by itself once the connection is back', async () => {
    const { connect, operationId } = await leaveOfflineAndComeBack();
    expect(mocks.agent).not.toHaveBeenCalled();
    await connect();
    expect(mocks.agent.mock.calls.map(([sent]) => sent.operationId)).toEqual([
      operationId,
    ]);
  });

  test('never goes out after Discard', async () => {
    const { connect } = await leaveOfflineAndComeBack();
    fireEvent.click(
      screen.getByRole('button', { name: 'Discard saved draft' }),
    );
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Discard',
      }),
    );
    await connect();
    expect(mocks.agent).not.toHaveBeenCalled();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  });

  test('waits for a press after Restore, and then goes out once', async () => {
    const { connect, operationId } = await leaveOfflineAndComeBack();
    fireEvent.click(
      screen.getByRole('button', { name: 'Restore saved draft' }),
    );
    await connect();
    expect(mocks.agent).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry same agent request' }),
    );
    await later(60_000);
    expect(mocks.agent.mock.calls.map(([sent]) => sent.operationId)).toEqual([
      operationId,
    ]);
  });
});

test('Discard while the brief is read leaves an empty box without a report', async () => {
  mocks.refetch.mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    render(<TaskRoomComposer {...props} />);
    askInWords();
    await act(() => vi.advanceTimersByTimeAsync(7_000));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Discard',
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(30_000));
  } finally {
    vi.useRealTimers();
  }
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  expect(screen.queryByText(/didn’t answer|unavailable/)).toBeNull();
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('a brief that cannot be read is said for as long as the text waits', async () => {
  mocks.refetch.mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    render(<TaskRoomComposer {...props} />);
    askInWords();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
  } finally {
    vi.useRealTimers();
  }
  expect(
    screen.getByText(/Station didn’t answer, so nothing was sent/),
  ).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  expect(mocks.agent).not.toHaveBeenCalled();
});

test('an upload that never ends is given up after ten minutes, with the text back', async () => {
  mocks.upload.mockReset().mockImplementation(() => new Promise(() => {}));
  render(<TaskRoomComposer {...props} />);
  attachScreenshot(
    screen.getByRole('textbox', { name: 'Message the Task' }),
    'paste',
  );
  await screen.findByRole('img', { name: 'screen.png' });
  vi.useFakeTimers();
  try {
    askInWords();
    await act(() => vi.advanceTimersByTimeAsync(601_000));
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getByText(/Station didn’t answer/)).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe(
    '@researcher Check the crane times',
  );
  expect(mocks.agent).not.toHaveBeenCalled();
});
