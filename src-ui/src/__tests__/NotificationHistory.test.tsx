// @vitest-environment jsdom
import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import {
  NOTIFICATION_STATUSES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  LIVE_NOTIFICATION_STATUSES,
  setClientCredentialResolver,
} from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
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
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import NotificationHistory from '../components/notifications/NotificationHistory';
import { resetUndoableActionsForTest } from '../components/undo/undoable-actions';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { PreviewProvider } from '../contexts/PreviewContext';
import { toastStore } from '../contexts/ToastContext';
import { useScopedAttention } from '../hooks/useScopedAttention';
import type { OutboundDispatchTurn } from '../lib/outboundQueue';

const settledStatuses = NOTIFICATION_STATUSES.filter(
  (status) => !LIVE_NOTIFICATION_STATUSES.includes(status),
);
const base = 'https://station.test';
const time = '2026-12-08T12:00:00Z';
const reference = {
  threadId: 'build',
  requestId: 'approval',
  requestEventId: 'reviewed',
};
const inputReference = {
  threadId: 'question',
  requestId: 'input',
  requestEventId: 'asked',
};
const scope = {
  apiBase: base,
  authorityKey: 'owner',
  isCurrent: () => principal === 'owner',
};
let principal = 'owner';
let attention: AttentionProjection;
let notifications: Notification[];
let outbox: OutboundDispatchTurn[];
let readError: Error | undefined;
let updatesLoading: boolean;
let loading: boolean;
let requestsLoading: boolean;
let jobsLoading: boolean;
let jobsFailures: number;
let mobile: boolean;
let jobs: SchedulerJob[];
const close = vi.fn();
const openInbox = vi.fn();
const navigate = vi.fn();
const genericAction = vi.fn();
const complete = vi.fn();
const checkDelivery = vi.fn();
const inputRead = vi.fn();
const inputWrite = vi.fn();

vi.mock('../contexts/ApiBaseContext', async (original) => ({
  ...(await original<object>()),
  useApiBase: () => ({ apiBase: base }),
  useHostRequestAuthorityScope: () =>
    principal === 'owner' ? scope : undefined,
}));
vi.mock('../contexts/NavigationContext', async (original) => ({
  ...(await original<object>()),
  useNavigationActions: () => ({ navigate }),
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));
vi.mock('../contexts/ModelCapabilitiesContext', () => ({
  useModelImageSupport: () => 'unknown',
}));
vi.mock('../hooks/useIsMobile', async (original) => ({
  ...(await original<object>()),
  useIsMobile: () => mobile,
}));
vi.mock('../hooks/useOutboundQueueSnapshot', () => ({
  useOutboundQueueSnapshot: () => ({ status: 'ready', turns: outbox }),
}));
vi.mock('../lib/deliveryLookup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/deliveryLookup')>()),
  recheckOutboundTurn: (...args: unknown[]) => checkDelivery(...args),
}));
vi.mock('@kontourai/station-sdk/input-reply', () => ({
  getInputReplyContext: (...args: unknown[]) => inputRead(...args),
}));
vi.mock('@kontourai/station-sdk/client', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk/client')>()),
  sendExecutionMessage: (...args: unknown[]) => inputWrite(...args),
}));
const askedForJobs = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useAttentionQuery: () => ({
    data: loading || requestsLoading ? undefined : attention,
    isLoading: loading || requestsLoading,
  }),
  useNotificationsQuery: () => ({
    data: readError || loading || updatesLoading ? undefined : notifications,
    error: readError,
    isLoading: loading || updatesLoading,
  }),
  useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
  useDevicePresentation: () => undefined,
  useFeaturePreviewsQuery: () => ({ data: [] }),
  usePersonNotificationsQuery: () => ({ data: [], isSuccess: true }),
  // Read at once: the bell holds its rows still from then on.
  useSchedulerJobs: (...asked: unknown[]) => {
    askedForJobs(...asked);
    return {
      data: jobsLoading ? undefined : jobs,
      isPending: jobsLoading,
      isLoading: jobsLoading,
      failureCount: jobsFailures,
    };
  },
  useNotificationActionMutation: () => ({ mutate: genericAction }),
  completeInboxUpdate: (...args: unknown[]) => complete(...args),
}));

function approval(
  id = 'build',
  exact = true,
): Extract<AttentionItem, { kind: 'approval' }> {
  return {
    id: `approval:${id}`,
    kind: 'approval',
    title: `Review the ${id}`,
    createdAt: time,
    updatedAt: time,
    source: { notificationId: id, notificationSource: 'approval-inbox' },
    openHref: `/?chat=${id}&dock=open`,
    actions: [{ id: 'acceptForSession', label: 'Allow for this session' }],
    ...(exact ? { requestReference: reference } : {}),
  };
}

function question(peer = false): AttentionItem {
  return {
    id: 'needs_input:question',
    kind: 'needs_input',
    title: 'Which report?',
    createdAt: time,
    updatedAt: time,
    source: { threadId: 'question' },
    openHref: '/?chat=question&dock=open',
    requestType: 'input',
    inputReference,
    ...(peer
      ? { environmentKind: 'peer' as const, environmentName: 'Another Station' }
      : {}),
  };
}

const command = 'npm run test:focused -- report.test.ts';
const inspected = {
  state: 'open',
  reference,
  requestType: 'approval',
  allowedDecisions: approvalDecisions({ onceLabel: 'Approve once' }),
  provider: 'codex',
  title: 'Review the build',
  decisionBody: command,
  openedAt: time,
  canRespond: true,
  answerability: { answerable: true },
};

/** The answer box, whose code is loaded on demand: slow on a busy computer. */
const answerBox = () =>
  screen.findByRole('textbox', undefined, { timeout: 15_000 });

function decisionResponse() {
  return Response.json({
    success: true,
    receipt: {
      status: 'accepted',
      commandType: 'respondToRequest',
      commandId: 'answer',
      threadId: reference.threadId,
      createdAt: time,
    },
  });
}

function updates(n = 1): Notification[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `update-${i}`,
    source: 'turn-completion',
    category: 'turn-completed',
    title: `Report ${i} done`,
    createdAt: time,
    updatedAt: time,
    priority: 'normal',
    status: 'delivered',
    completionRevision: i + 1,
    metadata: { threadId: 'build', turnId: 'matching-turn' },
  }));
}

test("a member's bell is never blank: it says where mentions will appear", () => {
  // A member reads neither the requests nor the activity, and waits for none.
  attention = undefined as never;
  notifications = undefined as never;
  mount(true, true);
  expect(screen.getByText('No mentions yet')).toBeTruthy();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  // Without a request scope the SDK does not ask for the owner's automations.
  for (const [, , scope] of askedForJobs.mock.calls)
    expect(scope).toEqual({ apiBase: '' });
});

test('the bell folds earlier failed sessions and keeps other chats visible', () => {
  attention.items = [
    {
      id: 'session-failed:nightly',
      kind: 'session-failed',
      title: 'Nightly build',
      source: { threadId: 'nightly' },
      openHref: '/?chat=nightly&dock=open',
      createdAt: time,
      updatedAt: time,
      earlierFailureCount: 1,
      earlierFailureThreadIds: ['previous'],
    },
  ];
  notifications = updates(3).map((notice, index) => ({
    ...notice,
    category: 'turn-failed',
    metadata: { threadId: ['nightly', 'previous', 'other'][index] },
  }));
  mount();
  expect(screen.getByText(/^Failed 2 times in this chat/)).toBeTruthy();
  expect(screen.queryByText('Report 0 done')).toBeNull();
  expect(screen.queryByText('Report 1 done')).toBeNull();
  expect(screen.getByText('Report 2 done')).toBeTruthy();
});

test('a coded failure in the bell offers provider recovery and keeps the diagnosis under Details', async () => {
  attention.items = [
    {
      id: 'session-failed:nightly',
      kind: 'session-failed',
      title: 'Nightly build',
      body: 'Recorded provider diagnosis',
      code: 'model_provider_ambiguous',
      source: { threadId: 'nightly' },
      openHref: '/?chat=nightly&dock=open',
      createdAt: time,
      updatedAt: time,
    },
  ];
  mount();
  expect(
    screen.getByText(/Couldn’t start: more than one provider is turned on/),
  ).toBeTruthy();
  const details = screen
    .getByText('Recorded provider diagnosis')
    .closest('details');
  expect(details?.open).toBe(false);
  expect(
    (await screen.findByRole('link', { name: 'Open providers' })).getAttribute(
      'href',
    ),
  ).toBe('/customize/providers');
  expect(screen.queryByRole('link', { name: 'Open chat' })).toBeNull();
});

function HeaderAttentionRead() {
  useScopedAttention(scope);
  return null;
}

function mount(initiallyOpen = true, member = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = (visible: boolean) => (
    <QueryClientProvider client={client}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'operator-a',
          observation: {
            schemaVersion: 'station.authority-observation/v1',
            environmentId: 'a',
            ...(member
              ? {
                  principal: { kind: 'human', id: 'human:tailscale-serve:ada' },
                  grant: {
                    kind: 'device',
                    deviceId: 'phone',
                    grantedScopes: [],
                  },
                }
              : {
                  principal: { kind: 'human', id: 'operator' },
                  grant: { kind: 'operator' },
                }),
          },
        }}
      >
        <PreviewProvider>
          {!initiallyOpen && <HeaderAttentionRead />}
          {(initiallyOpen || visible) && (
            <NotificationHistory
              isOpen={visible}
              onClose={close}
              onViewAll={openInbox}
            />
          )}
        </PreviewProvider>
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>
  );
  const view = render(ui(initiallyOpen));
  return { ...view, setOpen: (visible: boolean) => view.rerender(ui(visible)) };
}

beforeEach(() => {
  principal = 'owner';
  attention = { items: [], pendingCount: 0, needsYouCount: 0 };
  notifications = [];
  outbox = [];
  updatesLoading = false;
  requestsLoading = false;
  jobsLoading = false;
  jobsFailures = 0;
  loading = false;
  mobile = false;
  jobs = [];
  readError = undefined;
  vi.clearAllMocks();
  complete.mockResolvedValue(true);
  inputRead.mockReset().mockResolvedValue({
    state: 'open',
    reference: inputReference,
    agentId: 'reviewer',
    conversationId: 'question',
    provider: 'claude',
    engineId: 'claude',
    capabilities: [],
  });
  inputWrite.mockReset().mockResolvedValue({});
  checkDelivery.mockResolvedValue('started');
  setClientCredentialResolver(() => ({
    origin: base,
    credential: 'fixture',
    requestAuthority: scope,
  }));
});

afterEach(() => {
  cleanup();
  resetUndoableActionsForTest();
  toastStore.clear();
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
});

test('heads with Needs you · N and Open inbox, with no tabs, showing only three decisions', () => {
  attention = {
    pendingCount: 5,
    needsYouCount: 4,
    items: Array.from({ length: 4 }, (_, i) => approval(String(i), false)),
  };
  notifications = updates(6);
  mount();
  expect(screen.getByRole('heading', { name: 'Needs you · 4' })).toBeTruthy();
  expect(screen.queryByRole('tablist')).toBeNull();
  expect(screen.getByText(/Showing 3 of 4/)).toBeTruthy();
  expect(screen.queryByText('Review the 3')).toBeNull();
  expect(screen.queryByText('Report 5 done')).toBeNull();
  fireEvent.click(screen.getAllByRole('link', { name: 'Open inbox' })[0]);
  expect(openInbox).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

test.each([
  { kind: 'approval', item: approval() },
  {
    kind: 'review_pending',
    item: {
      kind: 'review_pending',
      id: 'review:build',
      title: 'Waiting on a fixture decision',
      createdAt: time,
      updatedAt: time,
      source: { threadId: reference.threadId },
      openHref: '/?chat=build',
      requestReference: reference,
    },
  },
] satisfies Array<{ kind: string; item: AttentionItem }>)(
  'approves in place through the exact request with visible command and one confirmed answer ($kind)',
  async ({ item }) => {
    attention = {
      items: [item, question()],
      pendingCount: 2,
      needsYouCount: 2,
    };
    const writes: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const pathname = new URL(String(url)).pathname;
        if (
          pathname === '/api/orchestration/commands' &&
          init?.method === 'POST'
        ) {
          writes.push(JSON.parse(String(init.body)));
          return decisionResponse();
        }
        expect(pathname).toBe(
          '/api/orchestration/sessions/build/requests/approval',
        );
        return Response.json({ success: true, data: inspected });
      }),
    );
    const view = mount();
    expect(await screen.findByText(command)).toBeTruthy();
    const approve = screen.getByRole('button', { name: 'Approve once' });
    fireEvent.click(approve);
    fireEvent.click(approve);
    expect(await screen.findByText('Allowed once.')).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({
        threadId: 'build',
        requestId: 'approval',
        expectedRequestEventId: 'reviewed',
        decision: 'accept',
      }),
    ]);
    expect(genericAction).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Close inbox' })).toBeTruthy();

    attention = { items: [question()], pendingCount: 1, needsYouCount: 1 };
    view.setOpen(true);
    expect(screen.getByRole('heading', { name: 'Needs you · 1' })).toBeTruthy();
    const rows = screen.getAllByTestId('attention-item');
    const decided = screen.getByText('Allowed once.').closest('article')!;
    expect(rows.indexOf(decided)).toBe(0);
    const pendingLabel =
      item.kind === 'approval' ? 'Needs approval' : 'Waiting on you';
    expect(within(decided).queryByText(pendingLabel)).toBeNull();
    expect(within(rows[1]).getByText('Which report?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();

    view.setOpen(false);
    view.setOpen(true);
    expect(screen.queryByText('Allowed once.')).toBeNull();
  },
);

test('the bell shows it is loading until what stands above is read, and never pushes finished work down', () => {
  attention.items = [question()];
  notifications = updates();
  requestsLoading = true;
  jobsLoading = true;
  const view = mount();
  const finished = () => screen.queryByRole('heading', { name: 'Finished' });
  expect(screen.getByLabelText('Loading inbox')).toBeTruthy();
  expect(finished()).toBeNull();
  // The request comes in as soon as it is read, above a list that waits.
  requestsLoading = false;
  view.setOpen(true);
  expect(screen.getByText('Which report?')).toBeTruthy();
  expect(screen.getByLabelText('Loading inbox')).toBeTruthy();
  expect(finished()).toBeNull();
  jobsLoading = false;
  view.setOpen(true);
  expect(screen.queryByLabelText('Loading inbox')).toBeNull();
  expect(finished()).toBeTruthy();
  expect(screen.getByText('Report 0 done')).toBeTruthy();
});

test('automations that cannot be read hold no finished work back', () => {
  notifications = updates();
  jobsLoading = true;
  jobsFailures = 1;
  mount();
  expect(screen.getByText('Report 0 done')).toBeTruthy();
});

test('on a phone nothing slips into the open sheet, wherever the focus is', () => {
  mobile = true;
  attention.items = [question()];
  const view = mount();
  (document.activeElement as HTMLElement | null)?.blur();
  attention = { ...attention, items: [approval(), question()] };
  view.setOpen(true);
  expect(screen.queryByText('Review the build')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 new' }));
  expect(screen.getByText('Review the build')).toBeTruthy();
});

test('the bell waits for Updates before claiming it is empty', () => {
  updatesLoading = true;
  const view = mount();
  expect(screen.getByLabelText('Loading inbox')).toBeTruthy();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  updatesLoading = false;
  view.setOpen(true);
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
});

test.each(['attention', 'Updates'] as const)(
  'a confirmed approval keeps one decided slot when %s refreshes first',
  async (first) => {
    attention = {
      items: [approval(), question()],
      pendingCount: 2,
      needsYouCount: 2,
    };
    notifications = [
      {
        ...updates()[0],
        id: 'build',
        title: 'Review the build',
        source: 'approval-inbox',
        category: 'approval-request',
      },
      ...updates(),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init?: RequestInit) =>
        init?.method === 'POST'
          ? decisionResponse()
          : Response.json({ success: true, data: inspected }),
      ),
    );
    const view = mount();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Approve once' }),
    );
    await screen.findByText('Allowed once.');
    const dropRequest = () => {
      attention = { items: [question()], pendingCount: 1, needsYouCount: 1 };
    };
    const settleMirror = () => {
      notifications = [
        { ...notifications[0], status: 'actioned' },
        notifications[1],
      ];
    };
    const assertSlot = () => {
      const [receipt, next] = screen.getAllByTestId('attention-item');
      expect(within(receipt).getByText('Allowed once.')).toBeTruthy();
      expect(within(receipt).queryByText('Needs approval')).toBeNull();
      expect(
        within(receipt).queryByRole('button', { name: 'Deny' }),
      ).toBeNull();
      expect(
        within(receipt).queryByRole('button', { name: 'Approve once' }),
      ).toBeNull();
      expect(within(next).getByText('Which report?')).toBeTruthy();
      expect(
        screen.getAllByText('Review the build', { exact: true }),
      ).toHaveLength(1);
      expect(screen.getByText('Report 0 done')).toBeTruthy();
    };
    (first === 'attention' ? dropRequest : settleMirror)();
    view.setOpen(true);
    assertSlot();
    (first === 'attention' ? settleMirror : dropRequest)();
    view.setOpen(true);
    assertSlot();
    expect(screen.getByRole('heading', { name: 'Needs you · 1' })).toBeTruthy();

    view.setOpen(false);
    view.setOpen(true);
    expect(screen.getByText('Report 0 done')).toBeTruthy();
    expect(screen.queryByText('Allowed once.')).toBeNull();
    expect(screen.queryByText('Review the build', { exact: true })).toBeNull();
  },
);

test.each(['approval', 'review_pending'] as const)(
  'a stale %s has no decision on fresh inspection and leaves on the completed attention read',
  async (kind) => {
    const item: AttentionItem =
      kind === 'approval'
        ? approval()
        : {
            id: 'review_pending:build',
            kind,
            title: 'Review the build',
            createdAt: time,
            updatedAt: time,
            source: { threadId: reference.threadId },
            openHref: '/?chat=build',
            requestReference: reference,
          };
    attention = { items: [item], pendingCount: 1, needsYouCount: 1 };
    const writes: unknown[] = [];
    let settled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init?: RequestInit) => {
        if (init?.method === 'POST') {
          writes.push(JSON.parse(String(init.body)));
          return Response.json(
            { success: false, error: 'Request already resolved' },
            { status: 409 },
          );
        }
        return Response.json({
          success: true,
          data: settled
            ? {
                state: 'resolved',
                reference,
                message: 'This request has already been resolved.',
              }
            : inspected,
        });
      }),
    );
    const view = mount();
    expect(
      await screen.findByRole('button', { name: 'Approve once' }),
    ).toBeTruthy();
    settled = true;
    notifications = [
      {
        ...updates()[0],
        id: 'stored-build',
        source: 'approval-inbox',
        category: 'approval-request',
        status: 'actioned',
        title: 'Stored build approval',
        metadata: reference,
      },
    ];
    view.setOpen(true);
    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }));
    expect(
      await screen.findByText("Couldn't confirm the decision"),
    ).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({
        threadId: reference.threadId,
        requestId: reference.requestId,
        expectedRequestEventId: reference.requestEventId,
        decision: 'accept',
      }),
    ]);
    expect(screen.queryByText('Allowed once.')).toBeNull();
    expect(screen.getByText('Review the build')).toBeTruthy();
    view.setOpen(false);
    view.setOpen(true);
    expect(
      await screen.findByText('This request has already been resolved.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(writes).toHaveLength(1);
    expect(screen.queryByText('Allowed once.')).toBeNull();

    // It stays while somebody is in the bell, and is gone the next time.
    attention = { items: [], pendingCount: 0, needsYouCount: 0 };
    view.setOpen(true);
    expect(screen.getByText('Review the build')).toBeTruthy();
    view.setOpen(false);
    view.setOpen(true);
    expect(screen.queryByText('Review the build')).toBeNull();
    expect(screen.queryByText('Stored build approval')).toBeNull();
  },
);

test('the first bell open keeps an expiring request out of Updates while the notification read is stale', () => {
  attention.items = [approval('build', false)];
  const view = mount(false);
  expect(screen.queryByRole('heading', { name: 'Updates' })).toBeNull();

  attention.items = [];
  view.setOpen(false);
  const update = updates()[0];
  notifications = [
    {
      ...update,
      id: 'build',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Stored build approval',
    },
    update,
  ];
  view.setOpen(true);
  expect(screen.getByText('Report 0 done')).toBeTruthy();
  expect(screen.queryByText('Stored build approval')).toBeNull();
});

test.each(settledStatuses)(
  'a request that becomes %s stays out of the reopened bell',
  (status) => {
    attention = {
      items: [approval('build', false)],
      pendingCount: 1,
      needsYouCount: 1,
    };
    const request: Notification = {
      ...updates()[0],
      id: 'build',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Review the build',
    };
    const finished: Notification = { ...updates()[0], status: 'actioned' };
    const scheduler: Notification = {
      ...finished,
      id: 'scheduler',
      source: 'scheduler',
      category: 'job-failure',
      title: 'Nightly checks failed',
      actions: [{ id: 'view-scheduler', label: 'View Automations' }],
    };
    notifications = [request, finished, scheduler];
    // The automation stands for the notices its runs left.
    jobs = [
      {
        name: 'nightly',
        displayName: 'Nightly checks',
        provider: 'built-in',
        enabled: true,
        consecutiveFailures: 1,
      } as SchedulerJob,
    ];

    const view = mount();
    expect(screen.getByText('Review the build')).toBeTruthy();
    view.setOpen(false);
    attention = { items: [], pendingCount: 0, needsYouCount: 0 };
    notifications = [{ ...request, status }, finished, scheduler];
    view.setOpen(true);

    expect(screen.getByText('Report 0 done')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'See why: Nightly checks failed' }),
    );
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/automations/nightly');
    expect(screen.queryByText('Review the build')).toBeNull();
  },
);

test.each([
  ['blank', { ...inspected, decisionBody: undefined }, undefined],
  [
    'spilled',
    { ...inspected, decisionBody: undefined, body: 'A bounded preview' },
    'A bounded preview',
  ],
  ['form', { ...inspected, requiresAnswers: true }, undefined],
  [
    'stale',
    { state: 'changed', reference, message: 'This request changed' },
    'This request changed',
  ],
] as const)(
  'withholds Allow once for a %s request and offers Open chat',
  async (status, data, evidence) => {
    attention.items = [
      { ...approval(), ...(status === 'form' ? { asksQuestion: true } : {}) },
    ];
    let arrive = () => {};
    const read = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await read;
        return Response.json({ success: true, data });
      }),
    );
    mount();
    // Its step stands there before it is read, so nothing moves under a finger.
    if (status === 'form') {
      await screen.findByRole('link', { name: 'Answer in chat' });
      expect(screen.queryByText('Loading request')).toBeNull();
    }
    arrive();
    if (evidence) await screen.findByText(evidence);
    else if (status === 'form')
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    else await screen.findByRole('button', { name: 'Deny' });
    expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Allow for this session' }),
    ).toBeNull();
    expect(
      screen.getByRole('link', {
        name: status === 'form' ? 'Answer in chat' : 'Open chat',
      }),
    ).toBeTruthy();
    // A question isn't something to approve, however it arrived.
    if (status === 'form') {
      expect(screen.getByText('Question')).toBeTruthy();
      expect(screen.queryByText('Needs approval')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Details' })).toBeNull();
    }
    expect(genericAction).not.toHaveBeenCalled();
  },
);

test('the bell offers no session grant for an exact approval or a registry tool-name-only approval', async () => {
  attention.items = [
    approval(),
    {
      ...approval('registry', false),
      body: 'Read a report',
      actions: [
        { id: 'accept', label: 'Allow once' },
        { id: 'decline', label: 'Deny' },
      ],
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ success: true, data: inspected })),
  );
  mount();
  const exact = within(screen.getAllByTestId('attention-item')[0]);
  expect(
    await exact.findByRole('button', { name: 'Approve once' }),
  ).toBeTruthy();
  expect(
    exact.queryByRole('button', { name: 'Allow for this session' }),
  ).toBeNull();
  const registry = within(screen.getAllByTestId('attention-item')[1]);
  expect(registry.getByRole('link', { name: 'Open chat' })).toBeTruthy();
  expect(registry.queryByRole('button', { name: /Allow|Deny/ })).toBeNull();
});

test('a successful envelope without a confirmed receipt cannot claim a decision', async () => {
  attention.items = [approval()];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, options) =>
      Response.json({
        success: true,
        data: options?.method === 'POST' ? null : inspected,
      }),
    ),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Approve once' }));
  expect(await screen.findByText("Couldn't confirm the decision")).toBeTruthy();
  expect(screen.queryByText('Allowed once.')).toBeNull();
});

test('a pending or refused inspection has no decision controls', async () => {
  attention.items = [approval()];
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => pending),
  );
  mount();
  expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
  release(
    Response.json(
      { success: false, error: 'Request unavailable' },
      { status: 403 },
    ),
  );
  expect(await screen.findByText("Couldn't load this request")).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
});

test('a lost response followed by a resolution in another view never claims a decision or resends', async () => {
  attention.items = [approval()];
  let resolved = false;
  const writes = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes();
        throw new TypeError('Failed to fetch');
      }
      return Response.json({
        success: true,
        data: resolved
          ? {
              state: 'resolved',
              reference,
              message: 'This request has already been resolved.',
            }
          : inspected,
      });
    }),
  );
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Approve once' }));
  expect(await screen.findByText("Couldn't confirm the decision")).toBeTruthy();
  view.setOpen(false);
  resolved = true;
  view.setOpen(true);
  expect(
    await screen.findByText('This request has already been resolved.'),
  ).toBeTruthy();
  expect(screen.queryByText('Allowed once.')).toBeNull();
  expect(screen.queryByText('Denied.')).toBeNull();
  expect(writes).toHaveBeenCalledOnce();
});

test('answers a local question exactly once without closing the bell', async () => {
  attention.items = [question()];
  mount();
  const reply = await answerBox();
  await waitFor(() => expect(reply.hasAttribute('disabled')).toBe(false));
  fireEvent.change(reply, { target: { value: 'Use the quarterly report.' } });
  const send = screen.getByRole('button', { name: 'Send answer' });
  fireEvent.click(send);
  fireEvent.click(send);
  expect(await screen.findByText('Answer sent.')).toBeTruthy();
  expect(inputWrite).toHaveBeenCalledOnce();
  expect(inputWrite.mock.calls[0]?.[1]).toMatchObject({
    expectedInputRequest: inputReference,
  });
  expect(close).not.toHaveBeenCalled();
});

test('the next question has a live composer while the prior receipt keeps its bell slot', async () => {
  const first = question();
  if (first.kind !== 'needs_input')
    throw new Error('Expected a question fixture');
  attention = { items: [first], pendingCount: 1, needsYouCount: 1 };
  const view = mount();
  const reply = await answerBox();
  await waitFor(() => expect(reply.hasAttribute('disabled')).toBe(false));
  fireEvent.change(reply, { target: { value: 'Use the quarterly report.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  await screen.findByText('Answer sent.');
  expect(inputWrite).toHaveBeenCalledOnce();
  expect(inputWrite.mock.calls[0]?.[1]).toMatchObject({
    expectedInputRequest: inputReference,
  });

  const next = {
    ...inputReference,
    requestId: 'next-question',
    requestEventId: 'next-opening',
  };
  const context = await inputRead();
  inputRead.mockResolvedValue({ ...context, reference: next });
  attention = {
    items: [{ ...first, title: 'Where should it go?', inputReference: next }],
    pendingCount: 1,
    needsYouCount: 1,
  };
  view.setOpen(true);
  // Offered, not put among the rows somebody is reading.
  expect(screen.queryByText('Where should it go?')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Show 1 new' }));
  const rows = screen.getAllByTestId('attention-item');
  expect(rows).toHaveLength(2);
  expect(within(rows[0]).getByText('Answer sent.')).toBeTruthy();
  expect(within(rows[1]).getByText('Where should it go?')).toBeTruthy();
  const second = await within(rows[1]).findByRole('textbox');
  await waitFor(() => expect(second.hasAttribute('disabled')).toBe(false));
});

test('Deny sends one exact decline and receipts the decided row in place', async () => {
  attention = { items: [approval()], pendingCount: 1, needsYouCount: 1 };
  const writes = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init?: RequestInit) => {
      if (init?.method === 'POST') {
        writes(new URL(String(url)).pathname, JSON.parse(String(init.body)));
        return decisionResponse();
      }
      return Response.json({ success: true, data: inspected });
    }),
  );
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
  await screen.findByText('Denied.');
  expect(writes.mock.calls).toEqual([
    [
      '/api/orchestration/commands',
      {
        type: 'respondToRequest',
        threadId: reference.threadId,
        requestId: reference.requestId,
        expectedRequestEventId: reference.requestEventId,
        decision: 'decline',
      },
    ],
  ]);
  expect(screen.getAllByTestId('attention-item')).toHaveLength(1);
});

test('member, peer and superseded authority replies produce no local write', async () => {
  attention.items = [question()];
  inputRead.mockRejectedValueOnce(
    Object.assign(new Error('Member turns unavailable'), { status: 403 }),
  );
  const view = mount();
  const refused = await screen.findByRole('textbox');
  await waitFor(() => expect(inputRead).toHaveBeenCalledOnce());
  expect(refused.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  view.setOpen(false);
  attention.items = [question(true)];
  view.setOpen(true);
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(inputRead).toHaveBeenCalledOnce();
  view.setOpen(false);
  attention.items = [question()];
  view.setOpen(true);
  const reply = await answerBox();
  await waitFor(() => expect(reply.hasAttribute('disabled')).toBe(false));
  fireEvent.change(reply, { target: { value: 'Use staging.' } });
  principal = 'another-account';
  fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
  expect(inputWrite).not.toHaveBeenCalled();
});

test('a finished row opens its chat, and a scheduler notice of the past the automations', () => {
  notifications = [
    ...updates(),
    {
      ...updates()[0],
      id: 'scheduler',
      source: 'scheduler',
      category: 'scheduler-unhealthy',
      title: "Automations aren't running",
      metadata: { link: '/automations' },
    },
  ];
  mount();
  const row = (title: string) =>
    screen.getByText(title).closest<HTMLElement>('.finished-row')!;
  expect(within(row('Report 0 done')).getAllByRole('link')).toHaveLength(1);
  expect(
    within(row('Automations had stopped running'))
      .getByRole('link')
      .getAttribute('href'),
  ).toBe('/automations');
  expect(screen.queryByText(/^Needs you/)).toBeNull();
});

test('a finished row says its last message is being checked, only for the matching device-local turn and Station, and checks by itself', async () => {
  const settling = 'Making sure your last message arrived…';
  notifications = updates();
  const held: OutboundDispatchTurn = {
    clientTurnId: 'confirmed-key',
    providerTurnId: 'matching-turn',
    sessionId: 'build',
    agentSlug: 'reviewer',
    content: 'Report',
    attempts: 1,
    createdAt: 1,
    status: 'may-have-started',
    station: {
      apiBase: base,
      environmentId: 'a',
      authorityNamespace: 'operator-a',
    },
  };
  outbox = [
    { ...held, clientTurnId: 'wrong-turn', providerTurnId: 'older-turn' },
    {
      ...held,
      clientTurnId: 'wrong-station',
      station: { ...held.station!, environmentId: 'b' },
    },
  ];
  const view = mount();
  expect(screen.queryByText(settling)).toBeNull();
  outbox = [...outbox, held];
  view.setOpen(true);
  expect(screen.getByText(settling)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Check/ })).toBeNull();
  await waitFor(
    () =>
      expect(checkDelivery).toHaveBeenCalledWith(
        'confirmed-key',
        expect.objectContaining({
          requestScope: scope,
          conversationId: 'build',
        }),
        // Nobody pressed anything.
        true,
      ),
    { timeout: 4_000 },
  );
  // Settled: the outbox no longer holds the message, and the line leaves.
  outbox = [];
  view.setOpen(true);
  expect(screen.queryByText(settling)).toBeNull();
});

test('Mark these done collapses the five finished rows shown and keeps Needs you', () => {
  notifications = updates(6);
  attention.items = [approval('orphan', false)];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark these done' }));
  expect(screen.getAllByText('Marking done…')).toHaveLength(5);
  expect(screen.getByText('Review the orphan')).toBeTruthy();
  expect(screen.queryByText('Report 5 done')).toBeNull();
  expect(complete).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[0]);
  expect(screen.getByText('Report 0 done')).toBeTruthy();
  expect(complete).not.toHaveBeenCalled();
});

test('loading and a failed list read retain the bell header without an empty claim', () => {
  loading = true;
  const view = mount();
  expect(screen.getByRole('heading', { name: 'Inbox' })).toBeTruthy();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  loading = false;
  readError = new TypeError('Failed to fetch');
  view.setOpen(true);
  expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
});

test('phone uses a closeable Inbox dialog', () => {
  mobile = true;
  mount();
  const sheet = screen.getByRole('dialog', { name: 'Inbox' });
  expect(within(sheet).getByText('Nothing needs you')).toBeTruthy();
  expect(
    within(sheet).getByText(
      'Approvals, questions, and finished or failed work land here.',
    ),
  ).toBeTruthy();
  act(() =>
    fireEvent.click(screen.getByRole('button', { name: 'Close inbox' })),
  );
  expect(close).toHaveBeenCalledOnce();
});

test('the bell names the executing Station and opens its task result before the sessions list loads', () => {
  const sessionId = 'peer-delegation:1234';
  notifications = [
    {
      ...updates()[0],
      metadata: {
        sessionId,
        threadId: sessionId,
        chatTitle: 'Verify the release',
        environmentKind: 'peer',
        environmentName: 'Workshop',
        envelope: {
          v: 1,
          source: { kind: 'system', subsystem: 'turn-completion' },
          audience: { kind: 'session-readers', sessionId },
          urgency: 'done',
          target: {
            kind: 'path',
            path: '/?surface=chat&session=peer-delegation%3A1234',
          },
          interrupt: 'default',
        },
      },
    },
  ];
  mount();
  expect(screen.getByText('Verify the release')).toBeTruthy();
  const row = screen.getByRole('link', { name: /Verify the release/ });
  expect(row.textContent).toContain('Workshop');
  expect(row.getAttribute('href')).toBe(
    '/?surface=chat&session=peer-delegation%3A1234',
  );
});
