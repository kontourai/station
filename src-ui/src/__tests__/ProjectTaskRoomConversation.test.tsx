/** @vitest-environment jsdom */
import type { ProjectTaskRoomBrowserRecord } from '@kontourai/station-contracts/project-task-room-browser';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { askWhoIsHere } from '../lib/accessDoubt';
import { resetWaitingDraftsForTests } from '../lib/personalDraft';

const mocks = vi.hoisted(() => ({
  keepsTrying: false,
  realGuard: false,
  authorityCurrent: true,
  authorityKey: 'owner',
  /** Whom Station has confirmed; null before its first answer. */
  person: 'human:local:operator' as string | null,
  historyError: null as Error | null,
  collaboration: false,
  records: [] as ProjectTaskRoomBrowserRecord[],
  historyFetching: false,
  historyHasNext: false,
  fetchNext: vi.fn(),
  writable: true,
  stream: 'live',
  continue: vi.fn(),
  upload: vi.fn(),
  keep: vi.fn(),
  openConversation: vi.fn().mockResolvedValue(true),
  stop: vi.fn(),
  running: false,
  failedAnswer: false,
  contextText: '',
  catalog: vi.fn(),
  requestRecords: [] as {
    sessionId: string;
    prompt: string;
    agentId?: string;
    executionAgentId?: string;
    context?: { digest: string };
    state?: string;
  }[],
  markRead: vi.fn(),
  throughSeq: undefined as number | undefined,
  startedAt: undefined as number | undefined,
  markdownRenders: 0,
  sessions: undefined as object[] | undefined,
}));
vi.mock('../workspace-panes/until-answered', async (original) => {
  const real =
    await original<typeof import('../workspace-panes/until-answered')>();
  // One try and no answer is the end of it, as after ten minutes.
  const once: typeof real.untilAnswered = (options) => {
    if (mocks.keepsTrying) return real.untilAnswered(options);
    return options.send().then(
      (value) => ({ kind: 'answered', value, first: true }),
      (error: unknown) =>
        options.isRefusal(error, true)
          ? { kind: 'refused', error, first: true }
          : { kind: 'unanswered', lastError: error },
    );
  };
  return { untilAnswered: once };
});
vi.mock('@kontourai/station-sdk', () => ({
  useAgentsQuery: mocks.catalog,
  useOrchestrationSessionsQuery: () => ({ data: mocks.sessions }),
  useMarkReadMutation: () => ({ mutate: mocks.markRead }),
  useTaskTurnReferencesQuery: () => ({ data: [] }),
  useCreateTaskReferenceMutation: () => ({
    mutateAsync: mocks.keep,
    isPending: false,
  }),
}));
vi.mock('@kontourai/station-sdk/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk/client')>()),
  continueDelegatedTask: mocks.continue,
  interruptDelegatedTask: mocks.stop,
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station',
    authorityKey: mocks.authorityKey,
    draftRecoveryKey: 'owner-partition',
    isCurrent: () => mocks.authorityCurrent,
  }),
}));
vi.mock('../contexts/AuthorityPersistenceContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../contexts/AuthorityPersistenceContext')
  >()),
  useAuthorityPersistence: () =>
    mocks.person
      ? {
          status: 'verified',
          namespace: 'ns',
          observation: {
            environmentId: 'env-1',
            principal: { kind: 'human', id: mocks.person },
          },
        }
      : { status: 'unverified', namespace: null, observation: null },
}));
vi.mock('../contexts/open-chats-store', () => ({
  openChatsStore: { openConversation: mocks.openConversation },
}));
vi.mock('../hooks/useSurfaceVisibilityFlags', () => ({
  useSurfaceVisibilityFlags: () =>
    new Set(mocks.collaboration ? ['task-collaboration'] : []),
}));
vi.mock('../components/chat/LazyMarkdown', () => ({
  LazyMarkdown: ({ children }: { children: string }) => {
    mocks.markdownRenders++;
    return <div>{children}</div>;
  },
}));
vi.mock('../hooks/useUnsavedGuard', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../hooks/useUnsavedGuard')>();
  return {
    useUnsavedGuard: (dirty: boolean) => {
      const real = actual.useUnsavedGuard(mocks.realGuard && dirty);
      return mocks.realGuard
        ? real
        : { DiscardModal: () => null, guard: (action: () => void) => action() };
    },
  };
});
vi.mock('../workspace-panes/TaskRoomComposer', () => ({
  TaskRoomComposer: ({ writable }: { writable: boolean }) => (
    <textarea aria-label="Message the Task" disabled={!writable} />
  ),
}));
vi.mock('@kontourai/station-sdk/project-task-rooms', () => ({
  uploadTaskRoomAttachments: mocks.upload,
  useProjectTaskRoomDiscoveryQuery: () => ({
    data: {
      kind: 'existing',
      capabilities: { historyRead: true, messageWrite: mocks.writable },
    },
  }),
  useProjectTaskRoomHistoryQuery: () => ({
    data: {
      pages: [
        {
          kind: 'available',
          records: mocks.records,
          ...(mocks.throughSeq === undefined
            ? {}
            : {
                checkpoint: {
                  throughSeq: mocks.throughSeq,
                  checkpointDigest: 'c'.repeat(64),
                  retainedAnchorSeq: 0,
                  retainedAnchorDigest: 'd'.repeat(64),
                },
              }),
        },
      ],
    },
    error: mocks.historyError,
    isFetching: mocks.historyFetching,
    hasNextPage: mocks.historyHasNext,
    fetchNextPage: mocks.fetchNext,
    refetch: vi.fn(),
  }),
  useTaskRoomAgentRequestsQuery: () => ({
    data: {
      records: mocks.requestRecords,
      context: {
        version: 'station.task-room-context/v1',
        digest: 'a'.repeat(64),
        title: 'Brief',
        description: '',
        documentRevision: 'revision-1',
        text: mocks.contextText,
      },
    },
    refetch: vi.fn(),
  }),
}));
vi.mock('../workspace-panes/ProjectTaskRoomContext', () => ({
  useProjectTaskRoomContext: () => ({
    stream: mocks.stream,
    live: {
      participants: mocks.running
        ? [
            {
              publication: 'published',
              actor: { actorId: 'claude', kind: 'agent', label: 'Claude' },
              work: {
                sessionId: 'session-1',
                workState: mocks.failedAnswer ? 'blocked' : 'working',
                workName: 'Task',
                startedAt: mocks.startedAt,
              },
            },
          ]
        : [],
    },
  }),
}));

import {
  ProjectTaskRoomConversation,
  TaskRoomHistoryDetails,
} from '../workspace-panes/ProjectTaskRoomConversation';

function mount({ done = false } = {}) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ProjectTaskRoomConversation
        taskId="task-1"
        projectSlug="project"
        taskCreatedAt="2026-10-01T00:00:00.000Z"
        done={done}
      />
    </QueryClientProvider>,
  );
}
function record(sequence: number, agent = false): ProjectTaskRoomBrowserRecord {
  return {
    actor: {
      kind: agent ? 'agent' : 'human',
      label: agent ? 'Claude' : 'Alice',
    },
    sequence,
    body: {
      kind: 'human-message',
      text: agent ? 'Answer in markdown' : 'Hello room',
    },
    occurredAt: '2026-10-15T10:04:00.000Z',
    digests: { proposal: 'a'.repeat(64), checkpoint: 'b'.repeat(64) },
    integrity: 'L0',
    ...(agent
      ? { execution: { sessionId: 'session-1', turnId: `turn-${sequence}` } }
      : {}),
  };
}
afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  // Thread drafts persist per tab (useRoomDraft); each test starts clean.
  sessionStorage.clear();
  resetWaitingDraftsForTests();
  mocks.person = 'human:local:operator';
  mocks.upload.mockReset().mockResolvedValue([
    {
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'image',
      name: 'screen.png',
      mimeType: 'image/png',
      size: 8,
    },
  ]);
  mocks.authorityCurrent = true;
  mocks.authorityKey = 'owner';
  mocks.historyError = null;
  mocks.realGuard = false;
  mocks.collaboration = false;
  mocks.records = [];
  mocks.historyFetching = false;
  mocks.historyHasNext = false;
  mocks.fetchNext.mockReset();
  mocks.requestRecords = [];
  mocks.writable = true;
  mocks.stream = 'live';
  mocks.running = false;
  mocks.sessions = undefined;
  mocks.startedAt = undefined;
  mocks.markdownRenders = 0;
  mocks.failedAnswer = false;
  mocks.contextText = '';
  mocks.keep.mockReset().mockResolvedValue({});
  mocks.continue.mockReset().mockResolvedValue({ sessionId: 'session-1' });
  mocks.openConversation.mockReset().mockResolvedValue(true);
  mocks.stop.mockReset().mockResolvedValue({});
  mocks.markRead.mockReset();
  mocks.throughSeq = undefined;
});
test('marks the room read through its checkpoint once every page is shown (#4794)', async () => {
  mocks.records = [record(1), record(2)];
  mocks.throughSeq = 7;
  // A page still to read: nothing is marked past what is on screen.
  mocks.historyHasNext = true;
  const rendered = mount();
  expect(mocks.markRead).not.toHaveBeenCalled();
  mocks.historyHasNext = false;
  rendered.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectTaskRoomConversation
        taskId="task-1"
        projectSlug="project"
        taskCreatedAt="2026-10-01T00:00:00.000Z"
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(mocks.markRead).toHaveBeenCalledOnce());
  expect(mocks.markRead.mock.calls[0]?.[0]).toEqual({
    target: { kind: 'task-room', taskId: 'task-1' },
    version: 7,
  });
});
test('continues reading toward the newest history after a concurrent refresh settles', async () => {
  mocks.records = [record(1)];
  mocks.historyFetching = true;
  mocks.historyHasNext = true;
  const rendered = mount();
  expect(mocks.fetchNext).not.toHaveBeenCalled();
  mocks.historyFetching = false;
  rendered.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectTaskRoomConversation
        taskId="task-1"
        projectSlug="project"
        taskCreatedAt="2026-10-01T00:00:00.000Z"
      />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(mocks.fetchNext).toHaveBeenCalledOnce());
});

test('groups consecutive human messages and keeps names, avatars and times', () => {
  mocks.records = [record(1), record(2)];
  mount();
  const list = screen.getByRole('list', { name: 'Task room history' });
  expect(within(list).getAllByText('Alice')).toHaveLength(1);
  expect(list.querySelectorAll('time')).toHaveLength(2);
  expect(list.querySelector('.task-room-avatar')).toBeTruthy();
});
test('reveals a member author name when Task collaboration is enabled', () => {
  const member = record(1);
  mocks.records = [
    { ...member, actor: { ...member.actor, standing: 'member' } },
  ];
  const view = mount();
  expect(screen.getByText('Teammate')).toBeTruthy();
  expect(screen.queryByText('Alice')).toBeNull();
  mocks.collaboration = true;
  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectTaskRoomConversation
        taskId="task-1"
        projectSlug="project"
        taskCreatedAt="2026-10-01T00:00:00.000Z"
      />
    </QueryClientProvider>,
  );
  expect(screen.getByText('Alice')).toBeTruthy();
});
test('agent answers open in the dock, can be kept, and replies continue the exact session in a thread', async () => {
  mocks.records = [record(1, true), record(2, true)];
  mount();
  expect(screen.getAllByText('Answer in markdown')).toHaveLength(1);
  expect(screen.queryByRole('menuitem', { name: 'Open full run' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More answer actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open full run' }));
  expect(mocks.openConversation).toHaveBeenCalledWith(
    'session-1',
    expect.any(Function),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  await waitFor(() =>
    expect(mocks.keep).toHaveBeenCalledWith({
      taskId: 'task-1',
      kind: 'turn',
      sessionId: 'session-1',
      turnId: 'turn-1',
      sourceSurface: 'task-room',
    }),
  );
  fireEvent.click(screen.getByRole('button', { name: '1 reply' }));
  const thread = screen.getByRole('region', { name: 'Agent thread' });
  expect(within(thread).getAllByText('Answer in markdown')).toHaveLength(2);
  fireEvent.change(within(thread).getByRole('textbox'), {
    target: { value: 'Refine this answer' },
  });
  fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
  await waitFor(() =>
    expect(mocks.continue).toHaveBeenCalledWith(
      'http://station',
      'session-1',
      expect.objectContaining({
        message: 'Refine this answer',
        taskRoomReply: expect.objectContaining({ taskId: 'task-1' }),
      }),
      expect.anything(),
    ),
  );
});
test("a running agent's elapsed time ticks without re-rendering the room's history", () => {
  vi.useFakeTimers({ now: Date.parse('2026-10-15T10:05:00.000Z') });
  try {
    mocks.running = true;
    mocks.startedAt = Date.now() - 5_000;
    mocks.records = [record(1, true), record(2, true)];
    mount();
    const meta = document.querySelector('.task-room-running__meta')!;
    const before = meta.textContent;
    const historyRenders = mocks.markdownRenders;
    expect(historyRenders).toBeGreaterThan(0);
    act(() => vi.advanceTimersByTime(3_000));
    expect(meta.textContent).not.toBe(before);
    expect(meta.textContent).toMatch(/^Task · /);
    expect(mocks.markdownRenders).toBe(historyRenders);
  } finally {
    vi.useRealTimers();
  }
});

test.each([
  ['approval', 'needs your approval', 'Approve\u2026'],
  ['input', 'needs your answer', 'Answer\u2026'],
] as const)(
  'an agent that waits for an %s says so instead of working, and leads to it',
  (kind, words, action) => {
    mocks.running = true;
    mocks.sessions = [
      {
        threadId: 'session-1',
        currentSessionId: 'session-1',
        provider: 'claude',
        status: 'running',
        lifecycleState: 'review_pending',
        pendingReview: true,
        hasActiveTurn: true,
        controlMode: 'station-owned',
        answerability: { answerable: true },
        blockingOpenRequestIds: ['request'],
        openRequestKinds: { request: kind },
      },
    ];
    mount();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText('is working')).toBeNull();
    expect(document.querySelector('.task-room-live-dots')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Watch' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(mocks.openConversation).toHaveBeenCalledWith(
      'session-1',
      expect.any(Function),
    );
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  },
);

test('running agents have one inline status with functional Watch and Stop', async () => {
  mocks.running = true;
  mount();
  expect(screen.getAllByText('is working')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Watch' }));
  expect(mocks.openConversation).toHaveBeenCalledWith(
    'session-1',
    expect.any(Function),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(mocks.stop).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Stop',
    }),
  );
  await waitFor(() =>
    expect(mocks.stop).toHaveBeenCalledWith(
      'http://station',
      'session-1',
      {},
      expect.anything(),
    ),
  );
});
test('terminal authorization disables the composer', () => {
  mocks.stream = 'terminal';
  mount();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).disabled).toBe(
    true,
  );
});

test.each(['task_room_reply_refused', 'receiver_execution_authority_changed'])(
  'a refused exact-session reply stays visibly not delivered (%s)',
  async (code) => {
    mocks.records = [record(1, true)];
    mocks.continue.mockRejectedValue(
      Object.assign(new Error('This Session has a successor.'), { code }),
    );
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
    const thread = screen.getByRole('region', { name: 'Agent thread' });
    fireEvent.change(within(thread).getByRole('textbox'), {
      target: { value: 'Do not lose this reply' },
    });
    fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
    expect(
      await within(thread).findByText('Not delivered · Try again in a moment.'),
    ).toBeTruthy();
    expect(
      within(thread).queryByText(/This Session has a successor/),
    ).toBeNull();
    expect(
      (within(thread).getByRole('textbox') as HTMLTextAreaElement).value,
    ).toBe('Do not lose this reply');
    expect(
      within(thread).queryByText('Reply sent to the same agent session.'),
    ).toBeNull();
    fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(mocks.continue).toHaveBeenCalledTimes(2));
    expect(mocks.continue.mock.calls[1][2].taskRoomReply.operationId).toBe(
      mocks.continue.mock.calls[0][2].taskRoomReply.operationId,
    );
  },
);
test('a reply without an answer stays exactly as sent and can go again', async () => {
  mocks.records = [record(1, true)];
  mocks.continue.mockRejectedValue(new Error('Connection lost'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  const thread = screen.getByRole('region', { name: 'Agent thread' });
  fireEvent.change(within(thread).getByRole('textbox'), {
    target: { value: 'Retained reply' },
  });
  fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
  expect(
    await within(thread).findByText(/^Not confirmed\. .*start it twice/),
  ).toBeTruthy();
  const box = within(thread).getByRole('textbox') as HTMLTextAreaElement;
  expect(box.value).toBe('Retained reply');
  expect(box.readOnly).toBe(true);
  mocks.continue.mockResolvedValue({ sessionId: 'session-1' });
  fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
  await waitFor(() => expect(box.value).toBe(''));
  // Exactly the same again: that is what Station recognises.
  expect(mocks.continue.mock.calls[1][2]).toEqual(
    mocks.continue.mock.calls[0][2],
  );
  expect(box.readOnly).toBe(false);
});
/** A thread's reply box, with replies that end when the test says so. */
function replyBox() {
  const replies: {
    text: string;
    sent(): Promise<void>;
    fail(error: Error): Promise<void>;
  }[] = [];
  mocks.records = [record(1, true)];
  mocks.continue.mockImplementation(
    (_base: string, _session: string, input: { message: string }) =>
      new Promise((resolve, reject) => {
        replies.push({
          text: input.message,
          sent: () => act(async () => resolve({ sessionId: 'session-1' })),
          fail: (error) => act(async () => reject(error)),
        });
      }),
  );
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  const thread = screen.getByRole('region', { name: 'Agent thread' });
  const box = within(thread).getByRole('textbox') as HTMLTextAreaElement;
  return {
    replies,
    box,
    thread,
    write: (value: string) => fireEvent.change(box, { target: { value } }),
    enter: () => fireEvent.keyDown(box, { key: 'Enter' }),
  };
}

test('writing on while a reply is sent keeps every word and sends replies in order', async () => {
  const { replies, box, write, enter } = replyBox();
  write('First reply');
  enter();
  await waitFor(() => expect(replies).toHaveLength(1));
  expect(box.value).toBe('');
  expect(box.readOnly).toBe(false);
  write('Second reply');
  enter();
  write('Third half');
  expect(replies).toHaveLength(1);
  await replies[0]!.sent();
  await waitFor(() => expect(replies).toHaveLength(2));
  await replies[1]!.sent();
  await waitFor(() => expect(box.value).toBe('Third half'));
  expect(replies.map(({ text }) => text)).toEqual([
    'First reply',
    'Second reply',
  ]);
});

test('a refused reply comes back before what was written since', async () => {
  const { replies, box, write, enter } = replyBox();
  write('First reply');
  enter();
  await waitFor(() => expect(replies).toHaveLength(1));
  write('Second reply');
  enter();
  write('Third half');
  await replies[0]!.fail(
    Object.assign(new Error('No'), { code: 'task_room_reply_refused' }),
  );
  await waitFor(() =>
    expect(box.value).toBe('First reply\nSecond reply\nThird half'),
  );
  expect(box.readOnly).toBe(false);
  expect(replies).toHaveLength(1);
});

test('a reply in doubt keeps what was written since for later', async () => {
  const { replies, box, write, enter, thread } = replyBox();
  write('First reply');
  enter();
  await waitFor(() => expect(replies).toHaveLength(1));
  write('Second half');
  await replies[0]!.fail(new Error('lost'));
  await waitFor(() => expect(box.value).toBe('First reply'));
  expect(box.readOnly).toBe(true);
  fireEvent.click(within(thread).getByRole('button', { name: 'Discard' }));
  expect(box.value).toBe('Second half');
  expect(box.readOnly).toBe(false);
  expect(replies).toHaveLength(1);
});

test('a brief that changed meanwhile leaves the decision to the person', async () => {
  const { replies, box, write, enter, thread } = replyBox();
  write('First reply');
  enter();
  await waitFor(() => expect(replies).toHaveLength(1));
  await replies[0]!.fail(
    Object.assign(new Error('Other input'), {
      code: 'client_turn_input_conflict',
      status: 400,
    }),
  );
  expect(
    await within(thread).findByText(/The agent may already have this reply/),
  ).toBeTruthy();
  expect(box.value).toBe('First reply');
  expect(box.readOnly).toBe(false);
  enter();
  await waitFor(() => expect(mocks.continue).toHaveBeenCalledTimes(2));
  const [first, second] = mocks.continue.mock.calls.map(
    ([, , input]) => input.taskRoomReply.operationId,
  );
  expect(second).not.toBe(first);
});

describe('without an answer', () => {
  beforeEach(() => {
    mocks.keepsTrying = true;
    vi.useFakeTimers();
  });
  afterEach(() => {
    mocks.keepsTrying = false;
    vi.useRealTimers();
  });
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  test.each([
    ['is lost', new Error('lost')],
    [
      'is still on its way',
      Object.assign(new Error('busy'), {
        code: 'client_turn_in_flight',
        status: 400,
      }),
    ],
  ])(
    'a reply whose first try %s goes again by itself, exactly the same',
    async (_how, failure) => {
      const { replies, box, write, enter, thread } = replyBox();
      write('First reply');
      enter();
      await pass(0);
      write('Second reply');
      enter();
      await replies[0]!.fail(failure);
      await pass(1_000);
      expect(mocks.continue.mock.calls[1][2]).toEqual(
        mocks.continue.mock.calls[0][2],
      );
      await pass(6_000);
      expect(
        within(thread).getByText(/Sends when Station is ready, then the later/),
      ).toBeTruthy();
      await replies[1]!.sent();
      await pass(0);
      expect(replies.map(({ text }) => text)).toEqual([
        'First reply',
        'First reply',
        'Second reply',
      ]);
      expect(box.readOnly).toBe(false);
    },
  );

  test('a thread can be left while Station does not answer, after asking', async () => {
    const { replies, write, enter, thread } = replyBox();
    write('First reply');
    enter();
    await pass(0);
    const close = within(thread).getByRole('button', { name: 'Close thread' });
    expect((close as HTMLButtonElement).disabled).toBe(true);
    await pass(6_000);
    expect((close as HTMLButtonElement).disabled).toBe(false);
    await pass(120_000);
    expect(replies.length).toBeGreaterThan(1);
  });
});

test('words typed while a reply is sent are still in the box after a reload', async () => {
  const { replies, write, enter } = replyBox();
  write('First reply');
  enter();
  await waitFor(() => expect(replies).toHaveLength(1));
  write('Second reply');
  enter();
  write('Third half');
  cleanup();
  const again = replyBox();
  await waitFor(() =>
    expect(again.box.value).toBe('First reply\nSecond reply\nThird half'),
  );
  expect(again.replies).toHaveLength(0);
  cleanup();
  // Once in the box they are an ordinary draft, and come back only once.
  expect(replyBox().box.value).toBe('First reply\nSecond reply\nThird half');
});

test.each([
  ['built anew', true],
  ['kept', false],
])(
  'after a reload nothing typed is lost on a page that is %s once Station has answered',
  async (_how, anew) => {
    const { replies, write, enter } = replyBox();
    write('First reply');
    enter();
    await waitFor(() => expect(replies).toHaveLength(1));
    write('Second half');
    cleanup();
    resetWaitingDraftsForTests(); // A new page remembers nothing.
    mocks.person = null;
    let again = replyBox();
    expect(again.box.value).toBe('');
    again.write('Typed early');
    mocks.person = 'human:local:operator';
    if (anew) {
      cleanup();
      again = replyBox();
    } else again.write('Typed early, and on');
    // The reply first, then what was typed early, then the words after it.
    await waitFor(() =>
      expect(again.box.value).toBe(
        `First reply\n\nTyped early${anew ? '' : ', and on'}\nSecond half`,
      ),
    );
    expect(again.replies).toHaveLength(0);
  },
);

test('brief revisions and presence never fill Chat; status changes remain visible and Keep cannot repeat', async () => {
  mocks.records = [
    record(1, true),
    {
      ...record(2),
      system: true,
      body: { kind: 'human-message', text: 'Status → In review' },
    },
    {
      ...record(3),
      body: {
        kind: 'outcome-link',
        link: {
          kind: 'revision',
          stableId: 'revision-1',
          digest: 'a'.repeat(64),
        },
      },
    },
    {
      ...record(4),
      body: { kind: 'live-work-started', sessionId: 'presence-1' },
    },
    {
      ...record(5),
      body: {
        kind: 'live-work-presence-ended',
        sessionId: 'presence-1',
        reason: 'departed',
      },
    },
  ];
  mount();
  expect(screen.getByText('Status → In review')).toBeTruthy();
  expect(screen.queryByText(/shared revision|joined|left/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  const kept = await screen.findByRole('button', { name: 'Kept' });
  expect((kept as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(kept);
  expect(mocks.keep).toHaveBeenCalledTimes(1);
});

function completedRun(sessionId: string): ProjectTaskRoomBrowserRecord {
  return {
    ...record(2),
    body: { kind: 'live-work-finished', sessionId, outcome: 'completed' },
  };
}

test('a blocked participant and its completion show one failure with full-run access', () => {
  mocks.records = [record(1), completedRun('session-1')];
  mocks.running = true;
  mocks.failedAnswer = true;
  mount();
  expect(screen.getAllByText(/Answer couldn't be posted/)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Open full run' }));
  expect(mocks.openConversation).toHaveBeenCalledWith(
    'session-1',
    expect.any(Function),
  );
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
});
test.each(['?', '\uFF1F', '\u061F'])(
  'a closing %s starts open and can still be folded without creating an input request',
  (mark) => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
    mocks.records = [
      {
        ...record(1, true),
        body: {
          kind: 'human-message',
          text:
            'Two rises went missing. '.repeat(15) +
            `\n\nShould the one metre rise count${mark}\n`,
        },
      },
    ];
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
    expect(screen.queryByText('Needs you')).toBeNull();
  },
);

test('long agent answers expand and collapse without opening the full run', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
  const answer: ProjectTaskRoomBrowserRecord = {
    ...record(1, true),
    body: { kind: 'human-message', text: 'Detailed answer. '.repeat(80) },
  };
  mocks.records = [answer];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
  expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
  expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
});

test('a reply the agent has but the room does not says so and stays in the box', async () => {
  mocks.records = [record(1, true)];
  mocks.continue.mockResolvedValue({
    sessionId: 'session-1',
    taskRoomReplyDelivery: 'unpublished',
  });
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  const thread = screen.getByRole('region', { name: 'Agent thread' });
  fireEvent.change(within(thread).getByRole('textbox'), {
    target: { value: 'Accepted but unposted' },
  });
  fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
  expect(
    await within(thread).findByText(
      /The agent has your reply\. Sending it again/,
    ),
  ).toBeTruthy();
  expect(
    (within(thread).getByRole('textbox') as HTMLTextAreaElement).value,
  ).toBe('Accepted but unposted');
  expect(
    (within(thread).getByRole('textbox') as HTMLTextAreaElement).readOnly,
  ).toBe(true);
});

test('a thread reply can leave the Task and chat out without sending twice', async () => {
  mocks.records = [record(1, true)];
  mocks.requestRecords = [
    {
      sessionId: 'session-1',
      prompt: 'Original',
      context: { digest: 'a'.repeat(64) },
    },
  ];
  mocks.contextText =
    'Plan excerpt. Brief shortened to fit the agent context limit.';
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  const thread = screen.getByRole('region', { name: 'Agent thread' });
  expect(
    within(thread).getByText(/brief exceeds 16,000 characters/),
  ).toBeTruthy();
  const context = within(thread).getByRole('button', {
    name: 'Use message only',
  });
  const tools = context.closest('.room-composer__bar');
  expect(
    tools?.contains(
      within(thread).getByRole('button', { name: 'Attach files' }),
    ),
  ).toBe(true);
  expect(
    tools?.contains(within(thread).getByRole('button', { name: 'Send reply' })),
  ).toBe(true);
  fireEvent.click(context);
  expect(
    within(thread).queryByText(/brief exceeds 16,000 characters/),
  ).toBeNull();
  expect(mocks.continue).not.toHaveBeenCalled();
  fireEvent.change(within(thread).getByRole('textbox'), {
    target: { value: 'Only these words' },
  });
  fireEvent.click(within(thread).getByRole('button', { name: 'Send reply' }));
  await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
  expect(mocks.continue.mock.calls[0][2]).toMatchObject({
    message: 'Only these words',
    taskRoomReply: { attachBrief: false },
  });
});

test('a completed private run without a room request is not a failed answer', () => {
  mocks.records = [record(1), completedRun('private-session')];
  mount();
  const history = screen.getByRole('list', { name: 'Task room history' });
  expect(within(history).getAllByRole('listitem')).toHaveLength(1);
  expect(within(history).getByText('Hello room')).toBeTruthy();
  expect(history.textContent).not.toContain('completed');
  expect(screen.queryByText(/Answer couldn't be posted/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open full run' })).toBeNull();
});

test('a completion on a partial history page does not establish a delivery failure', async () => {
  mocks.records = [record(1), completedRun('session-1')];
  mocks.requestRecords = [
    { sessionId: 'session-1', prompt: 'Read the plan', state: 'dispatched' },
  ];
  mocks.historyHasNext = true;
  mount();
  await waitFor(() => expect(mocks.fetchNext).toHaveBeenCalledOnce());
  expect(screen.queryByText(/Answer couldn't be posted/)).toBeNull();
});

test('presence-only history shows the room empty state', () => {
  mocks.records = [
    { ...record(1), body: { kind: 'live-work-started', sessionId: 'viewer' } },
    {
      ...record(2),
      body: {
        kind: 'live-work-presence-ended',
        sessionId: 'viewer',
        reason: 'departed',
      },
    },
  ];
  mount();
  expect(screen.getByText('What’s next for this Task?')).toBeTruthy();
  expect(screen.getByText(/Leave a note/)).toBeTruthy();
});

test('a done Task says so where a note is written', () => {
  mocks.records = [];
  mount({ done: true });
  expect(screen.getByText('This Task is done')).toBeTruthy();
  expect(screen.getByText('You can still leave a note.')).toBeTruthy();
  expect(screen.queryByText(/ask an agent/)).toBeNull();
});

test('an empty read-only room does not invite sending a request', () => {
  mocks.writable = false;
  mocks.records = [];
  mount();
  expect(screen.getByText('No messages yet')).toBeTruthy();
  expect(screen.queryByText(/Leave a note/)).toBeNull();
});

test('failed agent requests retain a quiet line and retry the original request in the same run', async () => {
  mocks.requestRecords = [
    { sessionId: 'failed-run', prompt: 'Check the settings' },
  ];
  mocks.records = [
    {
      ...record(1, true),
      execution: undefined,
      body: {
        kind: 'live-work-finished',
        sessionId: 'failed-run',
        outcome: 'failed',
      },
    },
  ];
  mount();
  expect(screen.getByText('Claude couldn’t finish')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open run' }));
  expect(mocks.openConversation).toHaveBeenCalledWith(
    'failed-run',
    expect.any(Function),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() =>
    expect(mocks.continue).toHaveBeenCalledWith(
      'http://station',
      'failed-run',
      expect.objectContaining({ message: 'Check the settings' }),
      expect.anything(),
    ),
  );
});

test('new messages follow only the room scroller, and a reader who scrolled up stays put and sees the count', () => {
  mocks.records = [record(1)];
  const view = mount();
  const list = screen
    .getByRole('list', { name: 'Task room history' })
    .closest<HTMLElement>('.room-conversation__scroller')!;
  Object.defineProperties(list, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 200 },
  });
  const rerender = (count: number) => {
    mocks.records = Array.from({ length: count }, (_, index) =>
      record(index + 1),
    );
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectTaskRoomConversation
          taskId="task-1"
          projectSlug="project"
          taskCreatedAt="2026-10-01T00:00:00.000Z"
        />
      </QueryClientProvider>,
    );
  };
  rerender(2);
  expect(list.scrollTop).toBe(1000);
  // A reader gesture, then the scroll it causes.
  fireEvent.wheel(list, { deltaY: -600 });
  list.scrollTop = 100;
  fireEvent.scroll(list);
  rerender(4);
  expect(list.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole('button', { name: /2 new messages/ }));
  expect(list.scrollTop).toBe(1000);
  expect(screen.queryByRole('button', { name: /new message/ })).toBeNull();
});

test('thread Enter sends while Shift+Enter and IME keep the reply draft', async () => {
  mocks.records = [record(1, true)];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  const textbox = within(
    screen.getByRole('region', { name: 'Agent thread' }),
  ).getByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Refine this answer' } });
  fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(textbox, { key: 'Enter', isComposing: true });
  expect(mocks.continue).not.toHaveBeenCalled();
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
});

test('answers that fit do not show an expansion control', () => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
  mocks.records = [
    {
      ...record(1, true),
      body: { kind: 'human-message', text: 'A short answer.' },
    },
  ];
  mount();
  expect(screen.getByText('A short answer.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
});

test('a thread reply draft survives leaving the Task and stays with its own thread', () => {
  const second = record(2, true);
  mocks.records = [
    record(1, true),
    {
      ...second,
      actor: { ...second.actor, label: 'Builder' },
      execution: { sessionId: 'session-2', turnId: 'turn-2' },
    },
  ];
  const first = mount();
  const replyIn = (index: number) =>
    fireEvent.click(
      within(
        screen.getByRole('list', { name: 'Task room history' }),
      ).getAllByRole('button', { name: 'Reply in thread' })[index],
    );
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Reply to this agent',
    });
  replyIn(0);
  fireEvent.change(field(), { target: { value: 'Half-written follow-up' } });
  first.unmount();
  mount();
  replyIn(0);
  expect(field().value).toBe('Half-written follow-up');
  fireEvent.click(screen.getByRole('button', { name: 'Close thread' }));
  replyIn(1);
  expect(field().value).toBe('');
});

test('a thread reply draft survives a reload whose authority epoch changes (#4810 review 1)', () => {
  mocks.records = [record(1, true)];
  const first = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Reply to this agent' }),
    { target: { value: 'Keep this across reload' } },
  );
  first.unmount();
  // A reload mints a new activation epoch in the same recovery partition.
  mocks.authorityKey = 'owner-after-reload';
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  expect(
    screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: 'Reply to this agent',
    }).value,
  ).toBe('Keep this across reload');
});

test('cancel retains a thread draft, while confirmed discard cannot carry it to another agent', async () => {
  mocks.realGuard = true;
  const second = record(2, true);
  mocks.records = [
    record(1, true),
    {
      ...second,
      actor: { ...second.actor, label: 'Builder' },
      execution: { sessionId: 'session-2', turnId: 'turn-2' },
    },
  ];
  mount();
  const history = screen.getByRole('list', { name: 'Task room history' });
  fireEvent.click(
    within(history).getAllByRole('button', { name: 'Reply in thread' })[0],
  );
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Reply to this agent' }),
    { target: { value: 'Draft for Claude only' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close thread' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(
    (
      screen.getByRole('textbox', {
        name: 'Reply to this agent',
      }) as HTMLTextAreaElement
    ).value,
  ).toBe('Draft for Claude only');
  fireEvent.click(screen.getByRole('button', { name: 'Close thread' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Discard' }));
  fireEvent.click(
    within(history).getAllByRole('button', { name: 'Reply in thread' })[1],
  );
  expect(
    (
      screen.getByRole('textbox', {
        name: 'Reply to this agent',
      }) as HTMLTextAreaElement
    ).value,
  ).toBe('');
  expect(
    screen.getByRole('heading', { name: 'Builder · Thread' }),
  ).toBeTruthy();
  expect(mocks.continue).not.toHaveBeenCalled();
});

test('an open thread offers Keep for every answer without navigation back into itself', () => {
  mocks.records = [record(1, true), record(2, true)];
  mount();
  fireEvent.click(screen.getByRole('button', { name: '1 reply' }));
  const thread = screen.getByRole('region', { name: 'Agent thread' });
  expect(
    within(thread).queryByRole('button', {
      name: /^(Reply in thread|\d+ repl(?:y|ies))$/,
    }),
  ).toBeNull();
  expect(within(thread).getAllByRole('button', { name: 'Keep' })).toHaveLength(
    2,
  );
});

test('a pending reply cannot move or discard its thread before settlement', async () => {
  mocks.realGuard = true;
  let complete!: (value: { sessionId: string }) => void;
  mocks.continue.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const other = record(2, true);
  mocks.records = [
    record(1, true),
    {
      ...other,
      actor: { ...other.actor, label: 'Builder' },
      execution: { sessionId: 'session-2', turnId: 'turn-2' },
    },
  ];
  mount();
  const history = screen.getByRole('list', { name: 'Task room history' });
  const choices = within(history).getAllByRole('button', {
    name: 'Reply in thread',
  });
  fireEvent.click(choices[0]);
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Reply to this agent' }),
    { target: { value: 'Reply to Claude' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
  expect(
    (screen.getByRole('button', { name: 'Close thread' }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Close thread' }));
  fireEvent.click(choices[1]);
  expect(screen.queryByRole('dialog', { name: 'Unsaved Changes' })).toBeNull();
  expect(screen.getByRole('heading', { name: 'Claude · Thread' })).toBeTruthy();
  await act(async () => complete({ sessionId: 'session-1' }));
  fireEvent.click(choices[1]);
  expect(
    screen.getByRole('heading', { name: 'Builder · Thread' }),
  ).toBeTruthy();
  expect(
    (
      screen.getByRole('textbox', {
        name: 'Reply to this agent',
      }) as HTMLTextAreaElement
    ).value,
  ).toBe('');
});

test('a reply waits while it is open who is here', async () => {
  mocks.records = [record(1, true)];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Reply to this agent' }),
    { target: { value: 'Reply to Claude' } },
  );
  const known = askWhoIsHere();
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(mocks.continue).not.toHaveBeenCalled();
  act(known);
  await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
});

test('a waiting reply never goes out once its page is gone', async () => {
  mocks.records = [record(1, true)];
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Reply to this agent' }),
    { target: { value: 'Reply to Claude' } },
  );
  const known = askWhoIsHere();
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  view.unmount();
  act(known);
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(mocks.continue).not.toHaveBeenCalled();
});

test('a dropped screenshot in an agent thread is sent as an attachment to that same session', async () => {
  mocks.records = [record(1, true)];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  const field = screen.getByRole('textbox', { name: 'Reply to this agent' });
  fireEvent.drop(field, {
    dataTransfer: {
      types: ['Files'],
      items: [],
      files: [
        new File(
          [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
          'screen.png',
          { type: 'image/png' },
        ),
      ],
    },
  });
  await screen.findByRole('img', { name: 'screen.png' });
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Send reply' }).matches(':disabled'),
    ).toBe(false),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await waitFor(() => expect(mocks.continue).toHaveBeenCalledOnce());
  expect(mocks.continue.mock.calls[0].slice(0, 3)).toEqual([
    'http://station',
    'session-1',
    {
      message: 'See attached files.',
      taskRoomReply: {
        taskId: 'task-1',
        taskCreatedAt: '2026-10-01T00:00:00.000Z',
        operationId: expect.any(String),
        attachBrief: false,
        attachments: await mocks.upload.mock.results[0].value,
      },
    },
  ]);
});

test('an authority change hides retained owner history immediately', () => {
  mocks.authorityCurrent = true;
  mocks.records = [record(1)];
  const view = mount();
  expect(screen.getByText('Hello room')).toBeTruthy();
  mocks.authorityCurrent = false;
  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectTaskRoomConversation
        taskId="task-1"
        projectSlug="project"
        taskCreatedAt="2026-10-01T00:00:00.000Z"
      />
    </QueryClientProvider>,
  );
  expect(screen.queryByText('Hello room')).toBeNull();
  expect(
    screen.getByText('History is not shared with this connection.'),
  ).toBeTruthy();
  mocks.authorityCurrent = true;
});

test('a denied owner page hides retained history, including open threads', () => {
  mocks.records = [record(1, true)];
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Reply in thread' }));
  expect(screen.getAllByText('Answer in markdown')).toHaveLength(2);
  mocks.historyError = Object.assign(new Error('denied'), { status: 403 });
  view.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectTaskRoomConversation
        taskId="task-1"
        projectSlug="project"
        taskCreatedAt="2026-10-01T00:00:00.000Z"
      />
    </QueryClientProvider>,
  );
  expect(screen.queryByText('Answer in markdown')).toBeNull();

  mocks.historyError = null;
});

test('raw history disclosure removes cached records when its authority retires', () => {
  mocks.records = [record(1)];
  const client = new QueryClient();
  const requestScope = {
    apiBase: 'http://station',
    authorityKey: 'owner',
    isCurrent: () => mocks.authorityCurrent,
  };
  const view = render(
    <QueryClientProvider client={client}>
      <TaskRoomHistoryDetails taskId="task-1" requestScope={requestScope} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByText('Raw room history'));
  expect(screen.getByText(/"Hello room"/)).toBeTruthy();
  mocks.authorityCurrent = false;
  view.rerender(
    <QueryClientProvider client={client}>
      <TaskRoomHistoryDetails taskId="task-1" requestScope={requestScope} />
    </QueryClientProvider>,
  );
  expect(screen.queryByText(/"Hello room"/)).toBeNull();
  expect(
    screen.getByText('History is not shared with this connection.'),
  ).toBeTruthy();
});

test('Task answer avatar follows the exact dispatched profile, never the participant or execution engine', async () => {
  mocks.collaboration = true;
  mocks.records = [
    {
      ...record(1, true),
      actor: { kind: 'agent', id: 'agent:opaque', label: 'Claude' },
      startedBy: { standing: 'member', principalId: 'one', label: 'Amy' },
    },
  ];
  mocks.requestRecords = [
    {
      sessionId: 'other',
      agentId: 'other',
      prompt: 'other',
      state: 'dispatched',
    },
    {
      sessionId: 'session-1',
      agentId: 'reviewer',
      executionAgentId: 'claude',
      prompt: 'Private prompt',
      state: 'dispatched',
    },
  ];
  mocks.catalog.mockReturnValue({
    isFetchedAfterMount: true,
    data: [
      {
        slug: 'reviewer',
        name: 'Reviewer',
        project: 'project',
        description: 'Checks updates',
      },
      { slug: 'claude', name: 'Execution default' },
    ],
  });
  mount();
  expect(mocks.catalog).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole('button', { name: 'View profile for Claude' }),
  );
  const profile = within(
    await screen.findByRole('dialog', { name: 'Agent profile' }),
  );
  await profile.findByText('Checks updates');
  expect(profile.getByText('Availability unknown')).toBeTruthy();
  expect(profile.getByText('Amy')).toBeTruthy();
  expect(
    profile.queryByText(/Execution default|Private prompt|agent:opaque/),
  ).toBeNull();
  expect(mocks.catalog).toHaveBeenCalledWith(
    expect.objectContaining({
      readTarget: expect.objectContaining({
        requestScope: expect.objectContaining({ authorityKey: 'owner' }),
      }),
    }),
  );
  mocks.authorityCurrent = false;
  fireEvent.click(profile.getByRole('button', { name: 'View work' }));
  expect(mocks.openConversation).not.toHaveBeenCalled();
  mocks.authorityCurrent = true;
  fireEvent.click(
    screen.getByRole('button', { name: 'View profile for Claude' }),
  );
  fireEvent.click(await screen.findByRole('button', { name: 'View work' }));
  expect(mocks.openConversation).toHaveBeenCalledWith(
    'session-1',
    expect.any(Function),
  );
  expect(mocks.continue).not.toHaveBeenCalled();
});

test('a Task answer with an unmatched session leaves its avatar inert', async () => {
  mocks.collaboration = true;
  mocks.records = [record(1, true)];
  mocks.requestRecords = [
    {
      sessionId: 'other',
      agentId: 'Claude',
      prompt: 'other',
      state: 'dispatched',
    },
  ];
  mount();
  await screen.findByText('Answer in markdown');
  expect(screen.queryByRole('button', { name: /View profile/ })).toBeNull();
});
