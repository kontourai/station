// @vitest-environment jsdom
import { agentId } from '@kontourai/station-contracts/agent-identity';
import type {
  ConversationOpenResolution,
  OrchestrationConversationEventWindow,
  OrchestrationSessionSummary,
} from '@kontourai/station-contracts/orchestration';
import { OrchestrationSessionsContext } from '@kontourai/station-sdk';
import {
  type DelegatedTaskEventPage,
  setClientCredentialResolver,
} from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { TurnChanges } from '../components/chat/TurnChanges';
import { conversationConnection } from '../components/conversation/__tests__/fixtures';
import { ConversationConnectionProvider } from '../components/conversation/ConversationConnectionContext';
import { SessionDetail } from '../components/session-detail/SessionDetail';
import { PreviewProvider } from '../contexts/PreviewContext';

const registry = vi.hoisted(() => ({
  resolve: vi.fn(),
  remoteEnabled: true,
  ready: true,
}));
vi.mock('../connections/StationConnectionsContext', () => ({
  useStationConnectionsOptional: () => registry,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useApiBase: () => ({ apiBase: 'http://unbound-host.test' }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), dismissToast: vi.fn() }),
}));
vi.mock('../components/pull-requests/ConversationPullRequestLinks', () => ({
  ConversationPullRequestLinks: () => null,
}));
vi.mock('../hooks/orchestration/useSessionEventStream', () => ({
  useSessionEventStream: () => ({
    events: [],
    connected: true,
    historyLoaded: true,
    elidedHistory: { total: 0, byteLimit: 0, outputLimit: 0 },
  }),
}));
vi.mock('../hooks/orchestration/ensureOrchestrationEventStream', () => ({
  ensureOrchestrationEventStream: () => () => {},
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  fetchSessionEventWindowCapability: async () => true,
  useAgentsQuery: () => ({ data: [] }),
  useAttentionQuery: () => ({
    data: { items: [] },
    isError: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
  useOrchestrationCommandReceiptsQuery: () => ({ data: [] }),
  useWorkflowTasksQuery: () => ({ data: [] }),
  useSessionFlowRunQuery: () => ({ data: null }),
  useSessionBuilderRunQuery: () => ({ data: null }),
  useAcknowledgeAttentionItemMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

const sourceRecord: OrchestrationSessionSummary = {
  threadId: 'peer-record-on-source',
  conversationId: 'receiver-conversation',
  provider: 'station-agent',
  controlMode: 'station-owned',
  status: 'ready',
  lifecycleState: 'idle',
  hasActiveTurn: false,
  answerability: { answerable: true },
  isLoaded: true,
  isPersisted: true,
  eventCount: 0,
  createdAt: '2026-11-04T00:00:00Z',
  updatedAt: '2026-11-04T00:00:01Z',
  delegation: {
    taskId: 'peer-task',
    environmentKind: 'peer',
    environmentId: 'receiver',
    environmentName: 'Receiver',
  },
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  registry.remoteEnabled = true;
  for (const client of clients.splice(0)) client.clear();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
});

test('parallel worktree controls stay hidden and make no feature requests while the preview is off', async () => {
  const station = conversationConnection('host');
  const apiBase = station.targetApiBase;
  const scope = { ...station.requestScope, isCurrent: station.isCurrent };
  registry.resolve.mockResolvedValue({ connection: station, release: vi.fn() });
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    credential: 'record-fixture',
    requestAuthority: scope,
  }));
  let enabled = false;
  const requests: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      requests.push(url);
      if (url.pathname === '/api/feature-previews')
        return Response.json({
          success: true,
          data: [
            {
              id: 'parallel-worktree',
              label: 'Parallel worktree changes',
              enabled,
            },
          ],
        });
      if (url.searchParams.get('view') === 'workspace-collisions-v1')
        return Response.json({
          success: true,
          data: {
            workspaceFileCollisions: [
              { otherSessionId: 'other', paths: ['shared.txt'] },
            ],
          },
        });
      throw new Error(`Unexpected fixture request: ${url}`);
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(client);
  const record: OrchestrationSessionSummary = {
    ...sourceRecord,
    threadId: 'preview-session',
    conversationId: undefined,
    delegation: undefined,
    projectSlug: 'preview-project',
    status: 'running',
    lifecycleState: 'running',
    hasActiveTurn: true,
  };
  render(
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <OrchestrationSessionsContext.Provider
          value={{ scope, streamLive: true }}
        >
          <SessionDetail
            apiBase={apiBase}
            session={record}
            onTaskChanged={() => {}}
            onAdopted={() => {}}
            getSelectionIntent={() => 0}
          />
          <ConversationConnectionProvider
            value={{ apiBase, requestScope: scope }}
          >
            <TurnChanges
              sessionId={record.threadId}
              turnId="preview-turn"
              hasChanges
            />
          </ConversationConnectionProvider>
        </OrchestrationSessionsContext.Provider>
      </PreviewProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId('session-transcript');
  await waitFor(() =>
    expect(client.getQueriesData({ queryKey: ['feature-previews'] })).toEqual([
      [
        expect.any(Array),
        [expect.objectContaining({ id: 'parallel-worktree', enabled: false })],
      ],
    ]),
  );
  expect(screen.queryByText('Diff', { exact: true })).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Undo turn changes…' }),
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: 'Overlapping file changes' }),
  ).toBeNull();
  expect(
    requests.filter(
      (url) =>
        url.pathname.includes('/checkpoints') ||
        url.searchParams.get('view') === 'workspace-collisions-v1',
    ),
  ).toEqual([]);

  enabled = true;
  await client.invalidateQueries({ queryKey: ['feature-previews'] });
  expect(await screen.findByText('Diff', { exact: true })).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: 'Undo turn changes…' }),
  ).toBeTruthy();
  expect(
    await screen.findByRole('button', { name: 'Overlapping file changes' }),
  ).toBeTruthy();
  expect(
    requests.filter(
      (url) => url.searchParams.get('view') === 'workspace-collisions-v1',
    ),
  ).toHaveLength(1);
});

test('Activity rechecks continuation when the viewed running execution becomes idle', async () => {
  const station = conversationConnection('host');
  registry.resolve.mockResolvedValue({ connection: station, release: vi.fn() });
  setClientCredentialResolver(() => ({
    origin: station.requestScope.apiBase,
    credential: 'record-fixture',
    requestAuthority: { ...station.requestScope, isCurrent: station.isCurrent },
  }));
  let idle = false;
  const openReads = vi.fn();
  const record: OrchestrationSessionSummary = {
    ...sourceRecord,
    delegation: undefined,
    threadId: 'host-child',
    conversationId: 'host-conversation',
    status: 'running',
    lifecycleState: 'running',
    hasActiveTurn: true,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/conversations/host-conversation/open') {
        openReads(idle);
        const data: ConversationOpenResolution = {
          status: 'resolved',
          currentSessionId: record.threadId,
          conversation: {
            id: record.conversationId!,
            source: 'runtime',
            title: 'Host conversation',
            agentSlug: agentId('reviewer'),
            createdAt: record.createdAt,
            updatedAt: record.updatedAt,
            messageCount: 0,
            mutable: false,
            answerability: { answerable: true },
          },
          transcript: { available: true, owner: 'runtime', messageCount: 0 },
          canContinue: idle,
          continuationPending: !idle,
          callerAccess: { continue: true, startChat: true },
          answerability: { answerable: true },
          recoveryActions: [],
        };
        return Response.json({ success: true, data });
      }
      if (url.pathname.endsWith('/event-window')) {
        const data: OrchestrationConversationEventWindow = {
          protocolVersion: 1,
          conversationId: record.conversationId!,
          currentSessionId: record.threadId,
          session: record,
          events: [],
          handoffs: [],
          contextBoundaries: [],
          watermark: 0,
          hasMore: false,
        };
        return Response.json({ success: true, data });
      }
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  const tree = (session: OrchestrationSessionSummary) => (
    <QueryClientProvider client={client}>
      <PreviewProvider>
        <SessionDetail
          apiBase={station.targetApiBase}
          session={session}
          onTaskChanged={() => {}}
          onAdopted={() => {}}
          getSelectionIntent={() => 0}
        />
      </PreviewProvider>
    </QueryClientProvider>
  );
  const view = render(tree(record));
  await waitFor(() => expect(openReads).toHaveBeenCalledWith(false));
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Message' }).hasAttribute('disabled'),
    ).toBe(false),
  );
  expect(
    screen.getByRole('button', { name: 'Stop the current turn' }),
  ).toBeTruthy();
  idle = true;
  view.rerender(
    tree({
      ...record,
      status: 'ready',
      lifecycleState: 'idle',
      hasActiveTurn: false,
    }),
  );
  await waitFor(() => expect(openReads).toHaveBeenCalledWith(true));
  await waitFor(() =>
    expect(
      screen.getByRole('textbox', { name: 'Message' }).hasAttribute('disabled'),
    ).toBe(false),
  );
  expect(openReads).toHaveBeenCalledTimes(2);
  expect(
    screen.queryByRole('button', { name: 'Stop the current turn' }),
  ).toBeNull();
});

test.each([
  { access: 'reply', writable: true },
  { access: 'direct reply', writable: true },
  { access: 'busy', writable: true },
  { access: 'host fallback', writable: false },
  { access: 'wrong Station', writable: false },
  { access: 'caller denied', writable: false },
  { access: 'caller unknown', writable: false },
  { access: 'cannot continue', writable: false },
  { access: 'read denied', writable: false },
  { access: 'send denied', writable: false },
  { access: 'continue unsupported', writable: false },
  { access: 'wrong conversation', writable: false },
])(
  'completed peer task checks receiver access before offering a reply ($access)',
  async ({ access, writable }) => {
    const canContinue = access !== 'cannot continue' && access !== 'busy';
    const station = conversationConnection(
      access === 'direct reply'
        ? 'direct'
        : access === 'host fallback'
          ? 'host'
          : 'relay',
    );
    const denied = { state: 'denied', reason: 'permission-required' } as const;
    const connection = {
      ...station,
      environmentId:
        access === 'wrong Station' ? 'another' : station.environmentId,
      capabilities: {
        ...station.capabilities,
        ...(access === 'send denied' && { send: denied }),
        ...(access === 'continue unsupported' && { continue: denied }),
      },
    };
    const release = vi.fn();
    registry.resolve.mockResolvedValue({ connection, release });
    setClientCredentialResolver(() => ({
      origin: station.requestScope.apiBase,
      credential: 'record-fixture',
      requestAuthority: {
        ...station.requestScope,
        isCurrent: station.isCurrent,
      },
    }));
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        urls.push(url);
        if (
          url ===
          `${station.targetApiBase}/api/conversations/receiver-conversation/open`
        ) {
          if (access === 'read denied')
            return Response.json(
              { success: false, error: 'insufficient_scope' },
              { status: 403 },
            );
          const data: ConversationOpenResolution = {
            status: 'resolved',
            currentSessionId: 'receiver-execution',
            conversation: {
              id:
                access === 'wrong conversation'
                  ? 'other'
                  : 'receiver-conversation',
              source: 'runtime',
              title: 'Receiver task',
              agentSlug: agentId('reviewer'),
              createdAt: sourceRecord.createdAt,
              updatedAt: sourceRecord.updatedAt,
              messageCount: 2,
              mutable: canContinue,
              answerability: { answerable: true },
            },
            transcript: { available: true, owner: 'runtime', messageCount: 2 },
            canContinue,
            ...(access === 'busy' && { continuationPending: true as const }),
            ...(access !== 'caller unknown' && {
              callerAccess: {
                continue: access !== 'caller denied',
                startChat: false,
              },
            }),
            answerability: { answerable: true },
            recoveryActions: [],
          };
          return Response.json({ success: true, data });
        }
        if (
          url.startsWith(
            `${station.targetApiBase}/api/orchestration/conversations/receiver-conversation/event-window?`,
          )
        ) {
          const data: OrchestrationConversationEventWindow = {
            protocolVersion: 1,
            conversationId: 'receiver-conversation',
            currentSessionId: 'receiver-execution',
            watermark: 2,
            hasMore: false,
            handoffs: [],
            contextBoundaries: [],
            session: {
              ...sourceRecord,
              threadId: 'receiver-execution',
              delegation: undefined,
            },
            events: [
              {
                sequence: 1,
                event: {
                  eventId: 'receiver-start',
                  method: 'turn.started',
                  provider: 'station-agent',
                  threadId: 'receiver-execution',
                  turnId: 'receiver-turn',
                  createdAt: sourceRecord.createdAt,
                  prompt: 'Read the receiver task.',
                },
              },
              {
                sequence: 2,
                event: {
                  eventId: 'receiver-end',
                  method: 'turn.completed',
                  provider: 'station-agent',
                  threadId: 'receiver-execution',
                  turnId: 'receiver-turn',
                  createdAt: sourceRecord.updatedAt,
                  outputText: 'Read through Receiver.',
                },
              },
            ],
          };
          return Response.json({ success: true, data });
        }
        throw new Error(`Unexpected record fixture request: ${url}`);
      }),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.push(client);
    const view = render(
      <QueryClientProvider client={client}>
        <PreviewProvider>
          <SessionDetail
            apiBase="http://source.test"
            session={{ ...sourceRecord, lifecycleState: 'completed' }}
            onTaskChanged={() => {}}
            onAdopted={() => {}}
            getSelectionIntent={() => 0}
          />
        </PreviewProvider>
      </QueryClientProvider>,
    );
    if (access === 'wrong Station' || access === 'host fallback') {
      await screen.findByText('Station unavailable');
      expect(urls).toEqual([]);
    } else if (access === 'wrong conversation') {
      await screen.findByText('Conversation unavailable');
      expect(urls.some((url) => url.includes('/event-window'))).toBe(false);
    } else if (access !== 'read denied') {
      await screen.findByText('Read through Receiver.');
      expect(
        screen.getByTitle('Station: Receiver').closest('header'),
      ).toBeTruthy();
      expect(
        urls.some((url) => url.includes('/peer-record-on-source/event-window')),
      ).toBe(false);
      expect(screen.queryByTestId('session-peer-transcript-note')).toBeNull();
    } else {
      await screen.findByText('Station unavailable');
      expect(screen.getByTitle('Station: Receiver')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
      expect(urls.some((url) => url.includes('/event-window'))).toBe(false);
      expect(screen.queryByText('insufficient_scope')).toBeNull();
    }
    expect(screen.getByText('Task conversation')).toBeTruthy();
    if (writable) {
      const editor = await screen.findByRole('textbox', { name: 'Message' });
      expect(screen.queryByText('Read only')).toBeNull();
      expect(editor.getAttribute('placeholder')).toBe(
        access === 'busy' ? 'Draft a reply…' : 'Reply…',
      );
      if (access === 'busy') {
        fireEvent.change(editor, { target: { value: 'Next question' } });
        expect((editor as HTMLTextAreaElement).value).toBe('Next question');
        const send = screen.getByRole('button', { name: 'Send' });
        expect((send as HTMLButtonElement).disabled).toBe(true);
        expect(send.title).toBe(
          'You can reply when the current turn finishes.',
        );
      }
    } else {
      expect(screen.getByText('Read only')).toBeTruthy();
      expect(screen.queryByRole('textbox')).toBeNull();
    }
    expect(
      screen.queryByRole('button', {
        name: /Open in chat|Stop the current turn|Approve/,
      }),
    ).toBeNull();
    view.unmount();
    expect(release).toHaveBeenCalledOnce();
    expect(urls.some((url) => url.includes('/delegations/'))).toBe(false);
  },
);

test.each([
  { conversationId: undefined },
  { controlMode: 'read-only-attached' as const },
  { delegation: { ...sourceRecord.delegation!, environmentId: ' ' } },
])(
  'unaddressable peer records offer no write or retry path (%j)',
  (overrides) => {
    registry.resolve.mockClear();
    const client = new QueryClient();
    clients.push(client);
    render(
      <QueryClientProvider client={client}>
        <SessionDetail
          apiBase="http://source.test"
          session={{ ...sourceRecord, ...overrides }}
          onTaskChanged={() => {}}
          onAdopted={() => {}}
          getSelectionIntent={() => 0}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Conversation unavailable')).toBeTruthy();
    expect(screen.getByText('Read only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(registry.resolve).not.toHaveBeenCalled();
  },
);

function taskPage(
  events: DelegatedTaskEventPage['events'],
  overrides: Partial<DelegatedTaskEventPage> = {},
) {
  const data: DelegatedTaskEventPage = {
    taskId: 'peer-task',
    conversationId: 'receiver-conversation',
    sessionId: 'receiver-execution',
    currentSessionId: 'receiver-execution',
    environment: { id: 'receiver', name: 'Receiver', kind: 'current' },
    target: { kind: 'agent', id: agentId('reviewer') },
    status: 'completed',
    events,
    eventCount: events.length,
    nextCursor: `station-task-events:v1:${events.at(-1)?.sequence ?? 0}`,
    hasMore: false,
    canInterrupt: false,
    resumable: true,
    ...overrides,
  };
  return Response.json({ success: true, data });
}

function showTask(
  fetchPage: typeof fetch,
  isCurrent = () => true,
  auth: 'enrolled' | 'browser' | 'missing' = 'enrolled',
) {
  registry.remoteEnabled = false;
  registry.resolve.mockClear();
  const { requestScope } = conversationConnection('host');
  const scope = {
    ...requestScope,
    isCurrent,
    requiresEnrolledCredential: auth !== 'browser',
  };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    credential: auth === 'enrolled' ? 'record-fixture' : undefined,
    requestAuthority: scope,
  }));
  const request = vi.fn(fetchPage);
  vi.stubGlobal('fetch', request);
  const client = new QueryClient();
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <OrchestrationSessionsContext.Provider
        value={{ scope, streamLive: true }}
      >
        <SessionDetail
          apiBase={scope.apiBase}
          session={sourceRecord}
          onTaskChanged={() => {}}
          onAdopted={() => {}}
          getSelectionIntent={() => 0}
        />
      </OrchestrationSessionsContext.Provider>
    </QueryClientProvider>,
  );
  return request;
}

const completedReply = {
  sequence: 3,
  kind: 'message',
  turnId: 'first',
  method: 'turn.completed',
  text: 'Report ready',
} as const;

test('the task grant presents inert replies without opening a chat or its controls', async () => {
  const text =
    '![tracking](https://invalid.test/image) <button>Approve</button>';
  const request = showTask(async () => taskPage([{ ...completedReply, text }]));
  expect(screen.getByText('Task output')).toBeTruthy();
  expect(screen.getByText('Read only')).toBeTruthy();
  const reply = await screen.findByText(text);
  expect(reply.closest('[role="log"]')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Copy answer' })).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(
    screen.queryByRole('button', { name: /Approve|Stop|Send/ }),
  ).toBeNull();
  expect(request).toHaveBeenCalledOnce();
  expect(registry.resolve).not.toHaveBeenCalled();
});

test('a browser sign-in can read a completed peer task with its scoped cookie', async () => {
  const request = showTask(async () => taskPage([]), undefined, 'browser');
  await screen.findByText('No output returned');
  expect(request).toHaveBeenCalledOnce();
  expect(
    new Headers(request.mock.calls[0][1]?.headers).has('Authorization'),
  ).toBe(false);
});

test('an enrolled route with a missing credential cannot fall back to the browser cookie', async () => {
  const request = showTask(
    async () => taskPage([completedReply]),
    undefined,
    'missing',
  );
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByTitle('Station: Receiver')).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  expect(screen.queryByText('Report ready')).toBeNull();
});

test('#6860 streamed text the engine took back is not part of the reply', async () => {
  const delta = { ...completedReply, method: 'content.text-delta' };
  showTask(async () =>
    taskPage([
      { ...delta, sequence: 1, itemId: 'note', text: 'Report ' },
      { ...delta, sequence: 2, itemId: 'half', text: 'HALF' },
      {
        ...completedReply,
        method: 'content.text-discarded',
        kind: 'activity',
        sequence: 3,
        itemId: 'half',
        text: undefined,
      },
      { ...delta, sequence: 4, itemId: 'whole', text: 'complete' },
      { ...completedReply, sequence: 5, text: undefined },
    ]),
  );
  await screen.findByText('Report complete');
});

test('a final event without text keeps the streamed result and its Station', async () => {
  showTask(async () =>
    taskPage([
      { ...completedReply, method: 'content.text-delta', sequence: 1 },
      { ...completedReply, text: undefined },
    ]),
  );
  expect(screen.getByTitle('Station: Receiver')).toBeTruthy();
  await screen.findByText('Report ready');
  expect(screen.getByText('Done')).toBeTruthy();
  expect(screen.getByTitle('Station: Receiver')).toBeTruthy();
});

test('without paired chats, the sender follows task pages and replaces streamed text with the final answer', async () => {
  const request = showTask(async (input) => {
    const cursor = new URL(String(input)).searchParams.get('cursor');
    const delta = { ...completedReply, method: 'content.text-delta' };
    if (!cursor)
      return taskPage([{ ...delta, sequence: 1, text: 'Report ' }], {
        status: 'running',
        hasMore: true,
      });
    if (cursor === 'station-task-events:v1:1')
      return taskPage([{ ...delta, sequence: 2, text: 'pending' }], {
        status: 'running',
      });
    if (cursor === 'station-task-events:v1:2')
      return taskPage([
        completedReply,
        {
          ...completedReply,
          turnId: 'second',
          sequence: 4,
          text: 'Next steps',
          truncated: true,
        },
      ]);
    throw new Error(`Unexpected task cursor ${cursor}`);
  });
  await screen.findByText('Report pending');
  expect(
    screen.getByRole('heading', { name: /Station: Receiver/ }),
  ).toBeTruthy();
  expect(screen.getByText('Running')).toBeTruthy();
  await screen.findByText('Report ready', {}, { timeout: 4000 });
  expect(screen.getByText('Done')).toBeTruthy();
  expect(screen.getByText('Next steps')).toBeTruthy();
  expect(screen.getByText('Showing part of this reply.')).toBeTruthy();
  expect(screen.getAllByText(/Report/)).toHaveLength(1);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(registry.resolve).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(3);
  for (const [url, init] of request.mock.calls) {
    const target = new URL(String(url));
    expect(target.origin + target.pathname).toBe(
      'http://source.test/api/orchestration/delegations/peer-task/events',
    );
    expect(target.searchParams.get('environmentId')).toBe('receiver');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
  }
});

test.each([
  { final: 'First', truncated: true, expected: 'First part and last part' },
  { final: 'Edited', truncated: true, expected: 'Edited' },
  { final: 'First', truncated: false, expected: 'First' },
])(
  'a final task reply respects the streamed prefix and truncation $final $truncated',
  async ({ final, truncated, expected }) => {
    const delta = { ...completedReply, method: 'content.text-delta' };
    showTask(async (input) =>
      new URL(String(input)).searchParams.has('cursor')
        ? taskPage([
            {
              ...completedReply,
              text: final,
              truncated: truncated || undefined,
            },
          ])
        : taskPage(
            [
              { ...delta, sequence: 1, text: 'First part' },
              { ...delta, sequence: 2, text: ' and last part' },
            ],
            { status: 'running', hasMore: true },
          ),
    );
    await screen.findByText('Done');
    expect(screen.getByText(expected)).toBeTruthy();
    expect(Boolean(screen.queryByText('Showing part of this reply.'))).toBe(
      truncated,
    );
    expect(screen.getAllByText(/First|Edited/)).toHaveLength(1);
  },
);

test('a clipped task delta leaves a visible gap warning instead of joining unrelated fragments', async () => {
  const delta = { ...completedReply, method: 'content.text-delta' };
  showTask(async () =>
    taskPage([
      { ...delta, sequence: 1, text: 'First part', truncated: true },
      { ...delta, sequence: 2, text: ' after a gap' },
      { ...completedReply, turnId: 'second', text: 'Separate reply' },
    ]),
  );
  await screen.findByText('Separate reply');
  expect(screen.getByText('First part')).toBeTruthy();
  expect(screen.queryByText(/after a gap/)).toBeNull();
  expect(screen.getByText('Showing part of this reply.')).toBeTruthy();
});

test.each([
  { taskId: 'other-task' },
  {
    environment: {
      id: 'other-station',
      name: 'Receiver',
      kind: 'current' as const,
    },
  },
])(
  'a foreign task result stays hidden until a matching retry %j',
  async (mismatch) => {
    let retry = false;
    const request = showTask(async () =>
      retry
        ? taskPage([completedReply])
        : taskPage([{ ...completedReply, text: 'Foreign reply' }], mismatch),
    );
    const button = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.queryByText('Foreign reply')).toBeNull();
    retry = true;
    fireEvent.click(button);
    await screen.findByText('Report ready');
    expect(request).toHaveBeenCalledTimes(2);
  },
);

test('an answer received after the sender sign-in changes stays hidden', async () => {
  let current = true;
  const request = showTask(
    async () => {
      current = false;
      return taskPage([completedReply]);
    },
    () => current,
  );
  await screen.findByText('Task unavailable');
  expect(request).toHaveBeenCalledOnce();
  expect(screen.queryByText('Report ready')).toBeNull();
});

test('a long task waits for the reader to load another batch and discloses bounded history', async () => {
  let sequence = 0;
  const request = showTask(async () => {
    const events = Array.from({ length: 10 }, () => {
      sequence += 1;
      return {
        ...completedReply,
        sequence,
        turnId: `t${sequence}`,
        text: `Reply ${sequence}`,
      };
    });
    return taskPage(events, { hasMore: sequence < 50 });
  });
  const load = await screen.findByRole('button', { name: 'Load more output' });
  expect(request).toHaveBeenCalledTimes(4);
  expect(screen.getByText('Reply 40')).toBeTruthy();
  expect(screen.queryByText('Reply 20')).toBeNull();
  expect(screen.getByText('Showing the latest 20 replies.')).toBeTruthy();
  fireEvent.click(load);
  await screen.findByText('Reply 50');
  expect(request).toHaveBeenCalledTimes(5);
  expect(screen.queryByRole('button', { name: 'Load more output' })).toBeNull();
});
