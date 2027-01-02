// @vitest-environment jsdom

import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import {
  observePeerRequestInstance,
  requestInstanceKey,
} from '@kontourai/station-contracts/attention-request-instance';
import {
  NOTIFICATION_STATUSES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import type { SchedulerJob } from '@kontourai/station-contracts/scheduler';
import {
  _setApiBase,
  LIVE_NOTIFICATION_STATUSES,
  setClientCredentialResolver,
  useClearNotificationActivityMutation,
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
import { foregroundMessageReceiptEnvelope } from '../../../tests/helpers/execution-receipt';
import { phoneObservation } from '../../../tests/helpers/waiting-device';
import {
  getLegacyPathRedirect,
  resolveViewFromPath,
} from '../app-shell/routing';
import NotificationHistory from '../components/notifications/NotificationHistory';
import { unsentHere } from '../components/notifications/unsent-here';
import {
  resetUndoableActionsForTest,
  undoLatestAction,
} from '../components/undo/undoable-actions';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import { publishStationReachability } from '../hooks/useOwnFailure';
import { openNotificationTarget } from '../lib/notification-open-runtime';
import {
  getNotificationOpenNotice,
  holdColdNotificationLink,
  installNotificationOpener,
  setNotificationOpenNotice,
} from '../lib/notificationStationOpen';
import { takeShowUnsent } from '../lib/showUnsent';
import { InboxPage } from '../pages/inbox/InboxPage';
import { flushHistoryTraversals } from './fixtures/history-traversals';

const settledStatuses = NOTIFICATION_STATUSES.filter(
  (status) => !LIVE_NOTIFICATION_STATUSES.includes(status),
);
const base = 'https://station.test';
const time = '2026-12-08T12:00:00Z';
const later = '2026-12-09T12:00:00Z';
let principal: string | undefined;
let attention: AttentionProjection;
let attentionLoading: boolean;
let notifications: Notification[];
let jobs: SchedulerJob[] | undefined;
const readAttentionAgain = vi.fn(async () => undefined);
let noticeError: Error | undefined;
let noticesReadable: boolean;
let noticesLoading: boolean;
let allowedSignIn: boolean;
let startupActive: boolean;
let finishStartup: (() => void) | undefined;
const navigate = vi.fn();
const complete = vi.fn();
const confirmPairing = vi.fn();
const denyPairing = vi.fn();
const genericAction = vi.fn();
const wake = vi.fn();
let matrixTransport = false;
/** Whether the request was settled, as the Station says when it is asked. */
let requestOver = false;
const sendFeedback = vi.fn();

vi.mock('../lib/startup-presentation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/startup-presentation')>()),
  initialStartupIsActive: () => startupActive,
  afterInitialStartup: (listener: () => void) => {
    finishStartup = listener;
    return () => {
      finishStartup = undefined;
    };
  },
}));
vi.mock('../hooks/useActiveStationName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useActiveStationName')>()),
  useThisStationName: () => 'Fixture Station',
}));
// What is running has its own tests (`WorkingNow.test.tsx`).
vi.mock('../views/home/useHomeViewModel', () => ({
  useHomeViewModel: () => ({ workItems: [], workFacts: new Map() }),
}));
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => [] }));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({
    projects: [
      { slug: 'alpha', name: 'Alpha' },
      { slug: 'beta', name: 'Beta' },
    ],
  }),
}));
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigationActions: () => ({ navigate }),
  useNavigation: () => ({ navigate }),
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useApiBase: () => ({ apiBase: base }),
  useHostRequestAuthorityScope: () => {
    const captured = principal;
    return captured
      ? {
          apiBase: base,
          authorityKey: captured,
          isCurrent: () => principal === captured,
        }
      : undefined;
  },
}));
vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    ...sdk,
    useAttentionQuery: () => ({
      data: attentionLoading ? undefined : attention,
      isLoading: attentionLoading,
      refetch: readAttentionAgain,
    }),
    useNotificationsQuery: () => ({
      data: noticesReadable ? notifications : undefined,
      error: noticeError,
      isLoading: noticesLoading,
    }),
    useFeaturePreviewsQuery: () => ({
      data: [{ id: 'attention-snooze', enabled: true }],
    }),
    useSchedulerJobs: () => ({
      data: jobs,
      isPending: false,
      isLoading: false,
      isError: jobs === undefined,
      failureCount: jobs === undefined ? 1 : 0,
      refetch: vi.fn(),
    }),
    useConversationInventoryQuery: () => ({ data: [] }),
    useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
    useDevicePresentation: () => undefined,
    usePersonNotificationsQuery: () => ({ data: [], isSuccess: true }),
    useMarkPersonNotificationReadMutation: () => ({ mutateAsync: vi.fn() }),
    useConfirmDevicePairingRequestMutation: () => {
      const mutation = sdk.useConfirmDevicePairingRequestMutation();
      return matrixTransport
        ? mutation
        : {
            mutateAsync: async (...args: unknown[]) => confirmPairing(...args),
          };
    },
    useDenyDevicePairingRequestMutation: () => {
      const mutation = sdk.useDenyDevicePairingRequestMutation();
      return matrixTransport
        ? mutation
        : { mutateAsync: async (...args: unknown[]) => denyPairing(...args) };
    },
    useSystemStatusForApiBaseQuery: () => ({ data: undefined }),
    useUnsnoozeAttentionItemMutation: (apiBase?: string) => {
      const mutation = sdk.useUnsnoozeAttentionItemMutation(apiBase);
      return matrixTransport ? mutation : { mutate: wake, mutateAsync: wake };
    },
    completeInboxUpdate: (...args: unknown[]) => complete(...args),
    useNotificationActionMutation: () => ({ mutate: genericAction }),
  };
});
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  EngineAccountRequestError: class extends Error {},
  useEngineAccountsQuery: () => ({
    data: {
      activeProfileRef: null,
      accounts: [{ ref: null, signInAllowed: allowedSignIn }],
    },
  }),
}));
vi.mock('@kontourai/station-sdk/engine-sign-in', () => ({
  useEngineSignInQuery: () => ({ data: undefined }),
}));

vi.mock('@kontourai/station-sdk/pull-request-feedback', async (original) => ({
  ...(await original<
    typeof import('@kontourai/station-sdk/pull-request-feedback')
  >()),
  sendPullRequestFeedbackAgain: (...args: unknown[]) => sendFeedback(...args),
}));

function approval(
  id: string,
  projectSlug?: string,
): Extract<AttentionItem, { kind: 'approval' }> {
  return {
    id: `approval:${id}`,
    kind: 'approval',
    title: `Build approval ${id}`,
    createdAt: time,
    updatedAt: time,
    projectSlug,
    openHref: `/?chat=${id}&dock=open`,
    source: { notificationId: id, notificationSource: 'approval-inbox' },
    actions: [
      { id: 'accept', label: 'Allow once' },
      { id: 'acceptForSession', label: 'Allow for this session' },
    ],
  };
}

function failed(
  id = 'nightly',
  addition: Partial<Extract<AttentionItem, { kind: 'session-failed' }>> = {},
): AttentionItem {
  return {
    id: `session-failed:${id}`,
    kind: 'session-failed',
    title: 'Nightly build',
    createdAt: time,
    updatedAt: time,
    openHref: `/?chat=${id}&dock=open`,
    source: { threadId: id },
    ...addition,
  };
}

function stored(addition: Partial<Notification> = {}): Notification {
  return {
    id: 'finished',
    source: 'turn-completion',
    category: 'turn-completed',
    title: 'Finished the report',
    status: 'delivered',
    priority: 'normal',
    createdAt: time,
    updatedAt: time,
    completionRevision: 3,
    ...addition,
  };
}

function ClearResolvedActivity() {
  const clear = useClearNotificationActivityMutation();
  return (
    <button type="button" onClick={() => clear.mutate()}>
      Clear resolved activity
    </button>
  );
}

function mount(withBell = false, withActivity = false) {
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(query, 'invalidateQueries');
  const tree = (bellOpen = withBell, pageOpen = true) => (
    <QueryClientProvider client={query}>
      {pageOpen && <InboxPage onNavigate={navigate} />}
      {withActivity && <ClearResolvedActivity />}
      {withBell && (
        <NotificationHistory
          isOpen={bellOpen}
          onClose={() => {}}
          onViewAll={() => {}}
        />
      )}
    </QueryClientProvider>
  );
  const view = render(tree());
  return {
    ...view,
    query,
    refresh: () => view.rerender(tree()),
    completeAttentionRead: (result: AttentionProjection) => {
      attention = result;
      query.setQueryData(['attention', base, principal], result);
      view.rerender(tree());
    },
    setBell: (open: boolean) => view.rerender(tree(open)),
    setPage: (open: boolean) => view.rerender(tree(withBell, open)),
    invalidate,
  };
}

/** The page itself, apart from the bell's panel beside it. */
const inboxPage = () =>
  within(document.querySelector<HTMLElement>('.inbox-page')!);
const page = inboxPage;
const bellPanel = () =>
  within(document.querySelector<HTMLElement>('.notification-history')!);
const needsRegion = () => page().getByRole('region', { name: /^Needs you/ });
const finishedRegion = () => page().getByRole('region', { name: /^Finished/ });
const pageHeading = (name: string) => page().getByRole('heading', { name });

function job(name: string, addition: Partial<SchedulerJob> = {}): SchedulerJob {
  return {
    id: name,
    name,
    provider: 'builtin',
    enabled: true,
    lastRun: time,
    consecutiveFailures: 1,
    ...addition,
  } as SchedulerJob;
}

async function markDone(title: string) {
  const row = screen
    .getByText(title)
    .closest<HTMLElement>(
      '.need-row, .finished-row, .notification-history__row',
    )!;
  fireEvent.click(
    within(row).getByRole('button', { name: /^(Actions for|More actions)/ }),
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
}

async function settleUndo() {
  await act(async () => {
    const offer = toastStore
      .getSnapshot()
      .find((toast) => toast.id.startsWith('undoable-'));
    expect(offer).toBeDefined();
    if (offer) toastStore.dismiss(offer.id);
  });
}

beforeEach(() => {
  requestOver = false;
  window.history.replaceState({}, '', '/inbox');
  principal = 'operator';
  attention = { items: [], pendingCount: 0 };
  notifications = [];
  jobs = [];
  noticeError = undefined;
  noticesReadable = true;
  attentionLoading = false;
  noticesLoading = false;
  allowedSignIn = false;
  startupActive = false;
  finishStartup = undefined;
  vi.clearAllMocks();
  complete.mockReset().mockResolvedValue(true);
  wake.mockResolvedValue(undefined);
});

afterEach(async () => {
  cleanup();
  await flushHistoryTraversals();
  resetUndoableActionsForTest();
  toastStore.clear();
  toastStore.clearHistory();
  matrixTransport = false;
  vi.unstubAllGlobals();
  setClientCredentialResolver(undefined);
  _setApiBase('');
});

const renderMember = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthorityPersistenceContext.Provider
        value={{
          status: 'verified',
          namespace: 'member',
          observation: phoneObservation(
            'human:tailscale-serve:ada@example.com',
          ),
        }}
      >
        <InboxPage onNavigate={navigate} />
      </AuthorityPersistenceContext.Provider>
    </QueryClientProvider>,
  );

test('a member with no mentions sees where Project mentions will appear', () => {
  renderMember();
  expect(screen.getByText('No mentions yet')).toBeTruthy();
  expect(
    screen.getByText(
      'When someone mentions you in one of your Projects, it shows here.',
    ),
  ).toBeTruthy();
  expect(screen.queryByRole('heading', { name: /^Needs you/ })).toBeNull();
});

test('a member finds the message their bell counts', () => {
  unsentHere.set([
    {
      id: 'm1',
      sessionId: 'bread',
      text: 'Forty rolls please',
      why: 'Not sent · only on this device',
      at: Date.parse(time),
    },
  ]);
  try {
    renderMember();
    expect(screen.getByRole('heading', { name: 'Needs you 1' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Open chat: Forty rolls please' }),
    ).toBeTruthy();
    // Red, as in the chat list: it failed.
    expect(
      document.querySelector('.need-row__mark')?.getAttribute('data-kind'),
    ).toBe('failed');
  } finally {
    unsentHere.set([]);
  }
});

test('both long token names are readable even when People is refused', async () => {
  _setApiBase(base);
  const tokenNames = [
    'nightly-production-database-backup-us-west',
    'nightly-production-database-backup-us-east',
  ];
  const item = {
    id: 'access-tokens-waiting',
    kind: 'access-tokens-waiting',
    title: '2 access tokens stopped working',
    body: 'Keep or revoke them under People in the Station app on its computer, or replace your own in Settings on your phone.',
    tokenNames,
    createdAt: time,
    updatedAt: time,
    openHref: '/station/people',
    source: { tokenIds: ['west', 'east'] },
  } satisfies AttentionItem;
  attention = { items: [item], pendingCount: 1 };
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ error: 'insufficient_scope' }, { status: 403 }),
      ),
  );
  const { query } = mount();
  await waitFor(() =>
    expect(
      query.getQueryCache().find({ queryKey: ['station-people'], exact: false })
        ?.state.status,
    ).toBe('error'),
  );
  expect(screen.getByText(item.body)).toBeTruthy();
  for (const name of tokenNames) expect(screen.getByText(name)).toBeTruthy();
});

test('a waiting token keeps the People link during a refresh and stays dismissible after a refusal', async () => {
  _setApiBase(base);
  const item = {
    id: 'access-tokens-waiting',
    kind: 'access-tokens-waiting',
    title: 'An access token stopped working',
    createdAt: time,
    updatedAt: time,
    openHref: '/station/people',
    source: { tokenIds: ['old'] },
  } satisfies AttentionItem;
  attention = { items: [item], pendingCount: 1 };
  let answer!: (response: Response) => void;
  const refresh = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ people: [] }))
    .mockReturnValueOnce(refresh)
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal('fetch', request);
  const { query } = mount();
  const people = { name: 'Open People' };
  expect(screen.queryByRole('link', people)).toBeNull();
  expect((await screen.findByRole('link', people)).getAttribute('href')).toBe(
    item.openHref,
  );
  expect(request.mock.calls[0]?.[0]).toBe(base + '/api/pairing/people');
  const recheck = query.invalidateQueries({ queryKey: ['station-people'] });
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('link', people).getAttribute('href')).toBe(
    item.openHref,
  );
  await act(async () => {
    answer(Response.json({ error: 'insufficient_scope' }, { status: 403 }));
    await recheck;
  });
  await waitFor(() => expect(screen.queryByRole('link', people)).toBeNull());
  expect(screen.getByText(item.title)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      base + '/api/attention/access-tokens-waiting/ack',
      expect.objectContaining({ method: 'POST' }),
    ),
  );
});

test('an empty inbox says Nothing needs you', () => {
  mount();
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
  expect(screen.getByText('Approvals and questions land here.')).toBeTruthy();
  expect(screen.getByText('Finished work lands here.')).toBeTruthy();
  // One heading each, and neither claims a number.
  expect(screen.getByRole('heading', { name: 'Needs you' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Finished' })).toBeTruthy();
});

// Push notices already on a phone, and bookmarks of the page before this one.
test.each([
  '/notifications',
  '/notifications?category=turn-failed&from=2026-12-01&to=2026-12-02&q=gone',
  '/notifications?openedNotification=finished&station=env-old',
  '/notifications?approval=one',
  '/inbox?tab=snoozed&q=gone',
  '/inbox?tab=needs-you',
])('the old link %s opens the Inbox with its entries', (link) => {
  attention.items = [approval('one')];
  notifications = [stored()];
  const address = getLegacyPathRedirect(link) ?? link;
  expect(resolveViewFromPath(address)).toMatchObject({ type: 'notifications' });
  window.history.replaceState({}, '', address);
  mount();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.getByText('Finished the report')).toBeTruthy();
  expect(document.querySelector('.inbox-page__missing')).toBeNull();
  if (link.includes('approval='))
    expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
});

test('one number stands at the bell and over the list, whatever the rows are', () => {
  const cutOff = (id: string): AttentionItem => ({
    id: `needs_input:${id}`,
    kind: 'needs_input',
    title: `Chat ${id}`,
    createdAt: time,
    updatedAt: time,
    openHref: `/?chat=${id}`,
    source: { threadId: id },
    interrupted: { conversationId: id },
    restart: 'restart-1',
  });
  const stopped: AttentionItem = {
    id: 'automation-stopped:job-1',
    kind: 'automation-stopped',
    title: 'Opening hours note',
    createdAt: time,
    updatedAt: time,
    source: { jobName: 'opening-hours', jobId: 'job-1' },
    openHref: '/automations?job=opening-hours',
  };
  jobs = [job('opening-hours'), job('nightly-report')];
  attention = {
    items: [cutOff('a'), cutOff('b'), stopped, approval('one')],
    pendingCount: 4,
    // Each chat counts, also of one restart; the second automation has no entry.
    needsYouCount: 4,
    automationsNeedingYou: 1,
  };
  // A stored notice nothing waits for stands with the finished work.
  notifications = [
    stored({ id: 'old', category: 'turn-failed', title: 'An older failure' }),
  ];
  mount(true);
  expect(pageHeading('Needs you 5')).toBeTruthy();
  expect(
    bellPanel().getByRole('heading', { name: 'Needs you · 5' }),
  ).toBeTruthy();
  // The automation with an entry of its own isn't listed a second time.
  expect(page().getAllByText(/^nightly-report failed/i)).toHaveLength(1);
  expect(page().queryByText(/^opening-hours failed/i)).toBeNull();
  expect(within(finishedRegion()).getByText('An older failure')).toBeTruthy();
});

test("a card's chat name leads to the chat, so its request has no link of its own", async () => {
  matrixServer();
  attention = {
    items: [
      { ...failed('menu', { title: 'Menu for tomorrow' }), sessionId: 'menu' },
      {
        ...approval('one'),
        sessionId: 'menu',
        openHref: '/?chat=menu&dock=open',
        requestReference: lifecycleReference,
      },
    ] as AttentionItem[],
    pendingCount: 2,
    needsYouCount: 1,
  };
  mount();
  const card = within(
    screen.getByRole('region', { name: 'Menu for tomorrow' }),
  );
  await card.findByRole('button', { name: 'Approve once' });
  expect(card.queryByRole('link', { name: 'Open chat' })).toBeNull();
  fireEvent.click(card.getByRole('link', { name: 'Menu for tomorrow' }));
  expect(new URLSearchParams(window.location.search).get('chat')).toBe('menu');
});

/** The page's and the bell's card of one chat. */
const cardsOf = (chat: string) => screen.getAllByRole('region', { name: chat });

test('two approvals of one chat are one card, and each keeps its own words and buttons', async () => {
  const writes = matrixServer();
  const ask = (id: string, title: string): AttentionItem => ({
    ...approval(id),
    title,
    sessionId: 'menu-chat',
    requestReference: {
      ...lifecycleReference,
      requestId: id,
      requestEventId: `open-${id}`,
    },
  });
  attention = {
    items: [ask('one', 'Run the tests'), ask('two', 'Write the menu')],
    pendingCount: 2,
    needsYouCount: 1,
  };
  mount(true);
  expect(pageHeading('Needs you 1')).toBeTruthy();
  const parts = () => page().getAllByTestId('attention-item');
  expect(parts()).toHaveLength(2);
  for (const part of parts())
    expect(
      await within(part).findByRole('button', { name: 'Approve once' }),
    ).toBeTruthy();
  const second = parts()[1]!;
  expect(second.textContent).toContain('Write the menu');
  fireEvent.click(within(second).getByRole('button', { name: 'Approve once' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  // Only the one it belongs to was answered.
  expect(writes[0]?.body).toMatchObject({ requestId: 'two' });
  expect(
    within(parts()[0]!).getByRole('button', { name: 'Approve once' }),
  ).toBeTruthy();
});

test('an answer being typed stays when the same chat needs something else too', async () => {
  matrixServer();
  const question: AttentionItem = {
    id: 'needs_input:menu',
    kind: 'needs_input',
    title: 'Menu for tomorrow',
    body: 'Which soup?',
    createdAt: time,
    updatedAt: time,
    sessionId: lifecycleReference.threadId,
    source: { threadId: lifecycleReference.threadId },
    inputReference: lifecycleReference,
    requestType: 'input',
    openHref: '/?chat=menu',
  };
  const unsent: AttentionItem = {
    ...failed(lifecycleReference.threadId, { title: 'Menu for tomorrow' }),
    sessionId: lifecycleReference.threadId,
  } as AttentionItem;
  attention = { items: [question], pendingCount: 1, needsYouCount: 1 };
  const view = mount();
  const box = await screen.findByRole('textbox');
  await waitFor(() => expect(box.hasAttribute('disabled')).toBe(false));
  fireEvent.change(box, { target: { value: 'Tomato' } });
  attention = {
    items: [question, unsent],
    pendingCount: 2,
    needsYouCount: 1,
  };
  view.refresh();
  // It waits while somebody writes; then it joins the same card.
  fireEvent.click(await screen.findByRole('button', { name: /^Show 1 new/ }));
  const [card] = cardsOf('Menu for tomorrow');
  expect(within(card!).getByText('Which soup?')).toBeTruthy();
  expect(within(card!).getByRole('button', { name: /^See why/ })).toBeTruthy();
  expect(within(card!).getAllByText('Menu for tomorrow')).toHaveLength(1);
  expect(screen.getByRole('textbox')).toBe(box);
  expect((box as HTMLTextAreaElement).value).toBe('Tomato');
  expect(pageHeading('Needs you 1')).toBeTruthy();
});

test('the bell names a message that was not sent in the card of its chat, and counts the chat once', async () => {
  attention = {
    items: [{ ...approval('menu'), title: 'Run the tests', sessionId: 'menu' }],
    pendingCount: 1,
    needsYouCount: 1,
  };
  const message = (id: string, sessionId: string, text: string) => ({
    id,
    sessionId,
    text,
    why: 'Not sent · only on this device',
    at: Date.parse(time),
  });
  unsentHere.set([
    message('m1', 'menu', 'And a second soup'),
    message('m2', 'bread', 'Forty rolls please'),
  ]);
  try {
    mount(true);
    expect(
      bellPanel().getByRole('heading', { name: 'Needs you · 2' }),
    ).toBeTruthy();
    const card = bellPanel().getByRole('region', { name: 'Chat' });
    // Its name isn't known here, and what it asks isn't its name.
    expect(within(card).getByText('Run the tests')).toBeTruthy();
    expect(within(card).getByText('And a second soup')).toBeTruthy();
    expect(within(card).queryByText('Forty rolls please')).toBeNull();
    fireEvent.click(
      bellPanel().getByRole('button', {
        name: 'Open chat: Forty rolls please',
      }),
    );
    expect(window.location.href).toContain('bread');
    // The chat shows that message, not only itself.
    expect(takeShowUnsent('bread', undefined)).toBe(true);
  } finally {
    unsentHere.set([]);
  }
});

test('a message Station could not deliver is a row that leads to it, on the page and in the bell', () => {
  attention = {
    items: [
      {
        id: 'message-delivery:bread',
        kind: 'message-delivery',
        title: 'Bread for tomorrow',
        createdAt: time,
        updatedAt: time,
        sessionId: 'bread',
        conversationId: 'bread',
        count: 1,
        notSent: 1,
        source: { threadId: 'bread', clientTurnIds: ['m1'] },
        openHref: '/?chat=bread',
      },
    ],
    pendingCount: 1,
    needsYouCount: 1,
  };
  mount(true);
  for (const place of [within(needsRegion()), bellPanel()]) {
    expect(place.getByText('Bread for tomorrow')).toBeTruthy();
    expect(place.getByText(/Not sent/)).toBeTruthy();
    expect(place.queryByRole('button', { name: /Mark done/ })).toBeNull();
  }
  fireEvent.click(bellPanel().getByRole('button', { name: /^Open chat/ }));
  expect(takeShowUnsent('bread', 'bread')).toBe(true);
});

test('an outage is said in the room of the buttons, and once to a screen reader', async () => {
  matrixServer();
  attention = {
    items: ['one', 'two'].map((id) => ({
      ...approval(id),
      sessionId: id,
      requestReference: {
        ...lifecycleReference,
        requestId: id,
        requestEventId: `open-${id}`,
      },
    })),
    pendingCount: 2,
    needsYouCount: 2,
  };
  mount(true);
  const said = 'Station can’t be reached. You can answer when it’s back.';
  const inTheirRoom = 'Answer when Station is back';
  try {
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: 'Approve once' }),
      ).toHaveLength(4),
    );
    expect(screen.queryByText(said)).toBeNull();
    act(() => publishStationReachability(false, undefined, true));
    // Page and bell are both open: one of them speaks.
    expect(screen.getAllByText(said)).toHaveLength(1);
    expect(page().getAllByText(inTheirRoom)).toHaveLength(2);
    expect(bellPanel().getAllByText(inTheirRoom)).toHaveLength(2);
    for (const name of ['Approve once', 'Deny'])
      for (const button of screen.getAllByRole('button', { name }))
        expect((button as HTMLButtonElement).disabled).toBe(true);
    act(() => publishStationReachability(true));
    expect(screen.queryByText(said)).toBeNull();
  } finally {
    act(() => publishStationReachability(true));
  }
});

test('marking the last thing done leaves no empty box, and Undo brings it back', async () => {
  attention.items = [failed()];
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Actions for Nightly build' }),
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
  expect(screen.queryByText('Nightly build')).toBeNull();
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
  expect(document.querySelector('.inbox-page__card--needs')).toBeNull();
  await act(async () => {
    undoLatestAction();
  });
  expect(screen.getByText('Nightly build')).toBeTruthy();
});

function chooseProject(name: string) {
  fireEvent.click(screen.getByRole('button', { name: /^Project,/ }));
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
}

test('only listed Projects and No project are remembered, even when a link or row adds another choice', () => {
  const key = 'station.inbox-project.v1:inbox-owner';
  attention = {
    items: [approval('one', 'alpha'), approval('two')],
    pendingCount: 2,
  };
  notifications = [stored({ metadata: { projectSlug: 'old-project' } })];
  localStorage.setItem(key, 'beta');
  try {
    window.history.replaceState({}, '', '/inbox?project=from-link');
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthorityPersistenceContext.Provider
          value={{
            status: 'verified',
            namespace: 'inbox-owner',
            observation: {
              schemaVersion: 'station.authority-observation/v1',
              environmentId: 'station',
              principal: { kind: 'human', id: 'human:local:operator' },
              grant: { kind: 'operator' },
            },
          }}
        >
          <InboxPage onNavigate={navigate} />
        </AuthorityPersistenceContext.Provider>
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole('button', { name: 'Project, from-link' }),
    ).toBeTruthy();
    chooseProject('from-link');
    expect(localStorage.getItem(key)).toBe('beta');
    chooseProject('old-project');
    expect(window.location.search).toBe('?project=old-project');
    expect(screen.getByText('Finished the report')).toBeTruthy();
    expect(localStorage.getItem(key)).toBe('beta');
    chooseProject('Alpha');
    expect(localStorage.getItem(key)).toBe('alpha');
    act(() => {
      window.history.replaceState({}, '', '/inbox');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByText('Build approval one')).toBeTruthy();
    expect(screen.queryByText('Build approval two')).toBeNull();
    chooseProject('No project');
    expect(localStorage.getItem(key)).toBe('none');
    chooseProject('All projects');
    expect(localStorage.getItem(key)).toBeNull();
  } finally {
    localStorage.removeItem(key);
  }
});

test('a Project narrows both lists, and the address keeps it', () => {
  attention = {
    items: [
      approval('one', 'alpha'),
      approval('two', 'beta'),
      approval('three'),
    ],
    pendingCount: 3,
    needsYouCount: 3,
  };
  notifications = [
    stored({
      id: 'a',
      title: 'Alpha report',
      metadata: { projectSlug: 'alpha' },
    }),
    stored({
      id: 'b',
      title: 'Beta report',
      metadata: { projectSlug: 'beta' },
    }),
  ];
  mount();
  expect(pageHeading('Needs you 3')).toBeTruthy();
  chooseProject('Alpha');
  expect(window.location.search).toBe('?project=alpha');
  expect(pageHeading('Needs you 1')).toBeTruthy();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.queryByText('Build approval two')).toBeNull();
  expect(screen.getByText('Alpha report')).toBeTruthy();
  expect(screen.queryByText('Beta report')).toBeNull();
  chooseProject('No project');
  expect(screen.getByText('Build approval three')).toBeTruthy();
  // Back and Forward follow the address.
  act(() => {
    window.history.replaceState({}, '', '/inbox?project=beta');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(screen.getByText('Build approval two')).toBeTruthy();
  expect(screen.queryByText('Build approval three')).toBeNull();
});

test('a Project where nothing waits offers the whole list again', () => {
  attention.items = [approval('one', 'alpha')];
  window.history.replaceState({}, '', '/inbox?project=beta');
  mount();
  expect(screen.getByText('Nothing in this project needs you')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(window.location.search).toBe('');
});

test('the gear opens Settings › Notifications', () => {
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Notification settings' }),
  );
  expect(navigate).toHaveBeenCalledWith('/settings', { view: 'notifications' });
});

function reviewPairing(surface: Pick<typeof screen, 'getByRole'>) {
  fireEvent.click(surface.getByRole('button', { name: 'Review' }));
  return within(screen.getByRole('dialog'));
}

function approvePairing(review: ReturnType<typeof reviewPairing>) {
  fireEvent.change(
    review.getByRole('textbox', { name: 'Number shown on the device' }),
    {
      target: { value: '482913' },
    },
  );
  fireEvent.click(review.getByRole('button', { name: 'Approve' }));
}

test('a pairing row offers its decisions and suppresses the stored mirror', () => {
  attention.items = [
    {
      id: 'pairing',
      kind: 'device-pairing',
      title: 'A device is asking to pair',
      deviceName: 'Test phone',
      viewerCanDecide: true,
      createdAt: time,
      updatedAt: time,
      openHref: '/inbox?pairing=pairing',
      source: { requestId: 'pairing', notificationId: 'mirror' },
    },
  ];
  notifications = [
    stored({
      id: 'mirror',
      category: 'pairing-request',
      source: 'device-pairing',
      title: 'A device is asking to pair',
      metadata: { requestId: 'pairing' },
    }),
  ];
  mount();
  expect(screen.getAllByText('A device is asking to pair')).toHaveLength(1);
  const review = reviewPairing(screen);
  fireEvent.click(review.getByRole('button', { name: 'Approve' }));
  expect(confirmPairing).not.toHaveBeenCalled();
  expect(review.getByRole('alert').textContent).toBe('Type all six digits.');
  approvePairing(review);
  expect(confirmPairing).toHaveBeenCalledWith(
    { requestId: 'pairing', scope: undefined, matchNumber: '482913' },
    expect.anything(),
  );
  fireEvent.click(review.getByRole('button', { name: 'Deny' }));
  expect(denyPairing).toHaveBeenCalledWith('pairing', expect.anything());
});

test('an orphaned approval with grant actions offers only Open chat', () => {
  attention.items = [approval('orphan')];
  mount();
  expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Allow/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(genericAction).not.toHaveBeenCalled();
});

const snoozedApproval = {
  ...approval('paused'),
  snoozedUntil: later,
};
const snoozedApprovalCopy = stored({
  id: 'paused',
  source: 'approval-inbox',
  category: 'approval-request',
  title: 'Stored paused approval',
});

test.each([false, true])(
  'a linked snoozed row waits for its read, with the finished work unread: %s',
  (unread) => {
    window.history.replaceState({}, '', '/inbox?approval=paused');
    attentionLoading = true;
    if (unread) {
      noticesReadable = false;
      noticeError = new Error('Could not read updates.');
    }
    const view = mount();
    expect(screen.queryByText('Build approval paused')).toBeNull();
    attentionLoading = false;
    attention = { items: [snoozedApproval], pendingCount: 0 };
    view.refresh();
    const row = screen.getByText('Build approval paused').closest('li')!;
    expect(document.activeElement).toBe(row);
    expect(within(row).getByRole('button', { name: 'Wake now' })).toBeTruthy();
    if (unread)
      expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  },
);

test('snoozed entries wait behind one line, uncounted', () => {
  attention.items = [
    approval('live'),
    { ...failed('asleep'), snoozedUntil: later } as AttentionItem,
  ];
  mount();
  expect(pageHeading('Needs you 1')).toBeTruthy();
  expect(screen.queryByText('Nightly build')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '1 snoozed' }));
  expect(screen.getByText('Nightly build')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
});

test('a snoozed approval link opens the snoozed line at its row and keeps Wake now', () => {
  attention.items = [
    { ...approval('unrelated'), snoozedUntil: later },
    snoozedApproval,
  ];
  notifications = [snoozedApprovalCopy, stored()];
  window.history.replaceState({}, '', '/inbox?approval=paused');
  mount();
  // Its stored copy isn't finished work.
  expect(screen.queryByText('Stored paused approval')).toBeNull();
  expect(screen.getByText('Finished the report')).toBeTruthy();
  const row = screen.getByText('Build approval paused').closest('li')!;
  expect(document.activeElement).toBe(row);
  fireEvent.click(within(row).getByRole('button', { name: 'Wake now' }));
  expect(wake).toHaveBeenCalledExactlyOnceWith(
    'approval:paused',
    expect.anything(),
  );
});

test.each(['attention', 'notifications'] as const)(
  'a linked snoozed request follows attention alone when %s refreshes first',
  (first) => {
    attention.items = [snoozedApproval];
    notifications = [snoozedApprovalCopy, stored()];
    window.history.replaceState({}, '', '/inbox?approval=paused');
    const view = mount();

    let listed = true;
    const refresh = (source: typeof first) => {
      if (source === 'attention') {
        attention.items = [];
        listed = false;
      } else
        notifications = [
          { ...snoozedApprovalCopy, status: 'expired' },
          stored(),
        ];
      view.refresh();
      expect(screen.queryByText('Stored paused approval')).toBeNull();
      expect(Boolean(screen.queryByRole('button', { name: 'Wake now' }))).toBe(
        listed,
      );
      // It was here a moment ago, so the page doesn't say it is unavailable.
      expect(
        screen.queryByText('That approval request is no longer available.'),
      ).toBeNull();
    };
    refresh(first);
    refresh(first === 'attention' ? 'notifications' : 'attention');
  },
);

test('Finished leaves out a request that attention dropped while its stored status still reads delivered', () => {
  attention.items = [approval('paused')];
  notifications = [snoozedApprovalCopy, stored()];
  const view = mount();
  expect(screen.getByText('Build approval paused')).toBeTruthy();
  expect(screen.queryByText('Stored paused approval')).toBeNull();

  attention.items = [];
  view.refresh();
  const updates = within(finishedRegion());
  expect(updates.getByText('Finished the report')).toBeTruthy();
  expect(screen.queryByText('Stored paused approval')).toBeNull();
});

test('clearing resolved activity leaves Wake now governed by the attention projection', async () => {
  const writes = matrixServer();
  attention.items = [snoozedApproval];
  notifications = [{ ...snoozedApprovalCopy, status: 'expired' }, stored()];
  window.history.replaceState({}, '', '/inbox?approval=paused');
  const view = mount(false, true);
  expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: 'Clear resolved activity' }),
  );
  await waitFor(() =>
    expect(writes).toContainEqual({
      path: '/notifications/activity',
      method: 'DELETE',
      body: undefined,
    }),
  );
  notifications = [stored()];
  view.refresh();
  expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();

  attention.items = [];
  view.refresh();
  expect(screen.queryByRole('button', { name: 'Wake now' })).toBeNull();
});

const lifecycleReference = {
  threadId: 'fixture-thread',
  requestId: 'fixture-request',
  requestEventId: 'fixture-open',
};
const matrixRow = {
  id: 'fixture-row',
  title: 'Matrix request',
  createdAt: time,
  updatedAt: time,
  snoozedUntil: later,
  openHref: '/inbox',
};
const matrixMirror = stored({
  id: 'fixture-notice',
  source: 'approval-inbox',
  category: 'approval-request',
  title: 'Matrix stored request',
  completionRevision: undefined,
});
const lifecycleMirror = {
  ...matrixMirror,
  metadata: { ...lifecycleReference, requestKind: 'orchestration' },
};
const gateSource = {
  threadId: 'fixture-thread',
  runId: 'fixture-run',
  gateId: 'fixture-gate',
  projectSlug: 'alpha',
};
test('an accepted exact approval keeps its receipt when it is over, and its controls when it returns', async () => {
  matrixServer();
  const row = { ...approval('paused'), requestReference: lifecycleReference };
  notifications = [{ ...lifecycleMirror, id: 'paused' }];
  attention = { ...attention, items: [row] };
  window.history.replaceState({}, '', '/inbox?approval=paused');
  const view = mount(true);

  fireEvent.click(await page().findByRole('button', { name: 'Approve once' }));
  await bellPanel().findByText('Allowed once.');
  view.completeAttentionRead({ ...attention, items: [] });
  // Whoever answers here sees what became of it, in both places.
  expect(bellPanel().getByText('Allowed once.')).toBeTruthy();
  expect(
    page().queryByText('That approval request is no longer available.'),
  ).toBeNull();
  expect(page().queryByRole('button', { name: 'Approve once' })).toBeNull();

  attention = { ...attention, items: [row] };
  view.refresh();
  expect(
    await screen.findAllByRole('button', { name: 'Approve once' }),
  ).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(2);
});

test('a pairing approval keeps both rows with receipts before either read changes', async () => {
  const pairing: AttentionItem = {
    ...matrixRow,
    snoozedUntil: undefined,
    kind: 'device-pairing',
    deviceName: 'Fixture device',
    source: { requestId: 'pairing', notificationId: 'pairing-notice' },
    viewerCanDecide: true,
  };
  attention = { ...attention, items: [pairing] };
  confirmPairing.mockImplementationOnce((_id, callbacks) =>
    callbacks.onSuccess(),
  );
  mount(true);
  const page = within(document.querySelector('.inbox-page') as HTMLElement);
  const bell = within(
    document.querySelector('.notification-history') as HTMLElement,
  );
  approvePairing(reviewPairing(page));
  await bell.findByText('Approved.');
  expect(page.getByText('Approved.')).toBeTruthy();
  expect(confirmPairing).toHaveBeenCalledOnce();
  expect(screen.getAllByText(pairing.title)).toHaveLength(2);
  expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
});

test('a snoozed decision receipt keeps its Open chat link in place of Wake now', async () => {
  matrixServer();
  const row = { ...approval('paused'), requestReference: lifecycleReference };
  attention = { items: [row], pendingCount: 1 };
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Approve once' }));
  await screen.findByText('Allowed once.');
  view.completeAttentionRead({
    items: [{ ...row, snoozedUntil: later }],
    pendingCount: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: '1 snoozed' }));
  const snoozed = within(
    document.querySelector<HTMLElement>('.inbox-page__folded')!,
  );
  expect(snoozed.getByRole('status').textContent).toContain('Allowed once.');
  expect(
    snoozed.getByRole('link', { name: 'Open chat' }).getAttribute('href'),
  ).toBe(row.openHref);
  expect(snoozed.queryByRole('button', { name: 'Wake now' })).toBeNull();
});

test('an expired legacy notice cannot hide a reopened event with the same thread and request id', async () => {
  matrixServer();
  window.history.replaceState({}, '', '/inbox?approval=paused');
  const row = { ...approval('paused'), requestReference: lifecycleReference };
  attention.items = [row];
  const view = mount(true);
  await waitFor(() =>
    expect(
      screen.getAllByRole('button', { name: 'Approve once' }),
    ).toHaveLength(2),
  );
  const legacy = {
    ...lifecycleMirror,
    id: 'paused',
    status: 'expired' as const,
    metadata: {
      threadId: lifecycleReference.threadId,
      requestId: lifecycleReference.requestId,
    },
  };
  attention.items = [];
  notifications = [legacy];
  requestOver = true;
  view.refresh();
  // The bell's row keeps its place. It asks what became of its request, and
  // has nothing to press once it is over.
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull(),
  );

  // The bell is closed, and opened again with the reopened request in it.
  view.setBell(false);
  const opening = { ...lifecycleReference, requestEventId: 'reopened-event' };
  requestOver = false;
  matrixServer(undefined, opening);
  attention.items = [
    {
      ...row,
      requestInstanceId: 'event:reopened-event',
      requestReference: opening,
    },
  ];
  view.refresh();
  await waitFor(() =>
    expect(
      screen.getAllByRole('button', { name: 'Approve once' }),
    ).toHaveLength(2),
  );
  expect(screen.queryByText(legacy.title)).toBeNull();
  expect(
    screen.queryByText('That approval request is no longer available.'),
  ).toBeNull();
});

const storedRequestCategories = [
  'approval',
  'approval-request',
  'device-pairing',
  'pairing-request',
  'tool-request',
  'needs_input',
] as const;

const matrixRequests = [
  {
    label: 'stored approval',
    item: { ...snoozedApproval, ...matrixRow },
    mirror: { ...matrixMirror, id: 'paused' },
  },
  {
    label: 'exact approval',
    item: {
      ...snoozedApproval,
      ...matrixRow,
      requestReference: lifecycleReference,
    },
    mirror: { ...lifecycleMirror, id: 'paused' },
  },
  {
    label: 'exact notification with a projected legacy approval',
    item: { ...snoozedApproval, ...matrixRow },
    mirror: { ...lifecycleMirror, id: snoozedApproval.source.notificationId },
  },
  {
    label: 'lifecycle review',
    item: {
      ...matrixRow,
      kind: 'review_pending',
      source: { threadId: lifecycleReference.threadId },
      requestReference: lifecycleReference,
    },
    mirror: lifecycleMirror,
  },
  {
    label: 'question',
    item: {
      ...matrixRow,
      kind: 'needs_input',
      source: { threadId: lifecycleReference.threadId },
      inputReference: lifecycleReference,
      requestType: 'input',
    },
    mirror: lifecycleMirror,
  },
  {
    label: 'peer review',
    item: {
      ...matrixRow,
      kind: 'review_pending',
      source: { threadId: lifecycleReference.threadId },
      environmentKind: 'peer',
      viewerCanRespond: true,
      peerRequestReference: {
        environmentId: 'fixture-peer',
        taskId: 'fixture-task',
        ...lifecycleReference,
        requestType: 'approval',
        allowedDecisions: approvalDecisions(),
        callerCanRespond: true,
      },
    },
  },
  {
    label: 'peer review with a request id only',
    item: {
      ...matrixRow,
      kind: 'review_pending',
      source: { threadId: lifecycleReference.threadId },
      environmentKind: 'peer',
      viewerCanRespond: true,
      peerRequestReference: {
        environmentId: 'fixture-peer',
        taskId: 'fixture-task',
        requestId: lifecycleReference.requestId,
        requestType: 'approval',
        allowedDecisions: approvalDecisions(),
        callerCanRespond: true,
      },
    },
  },
  {
    label: 'peer input',
    item: {
      ...matrixRow,
      kind: 'needs_input',
      source: { threadId: lifecycleReference.threadId },
      environmentKind: 'peer',
      viewerCanRespond: true,
      peerRequestReference: {
        environmentId: 'fixture-peer',
        taskId: 'fixture-task',
        ...lifecycleReference,
        requestType: 'input',
        callerCanRespond: true,
      },
    },
  },
  {
    label: 'device pairing',
    item: {
      ...matrixRow,
      kind: 'device-pairing',
      deviceName: 'Fixture device',
      source: { requestId: 'fixture-pair', notificationId: matrixMirror.id },
      viewerCanDecide: true,
    },
    mirror: {
      ...matrixMirror,
      source: 'device-pairing',
      category: 'pairing-request',
      metadata: { requestId: 'fixture-pair' },
    },
  },
  {
    label: 'tool request',
    item: {
      ...matrixRow,
      kind: 'tool-request',
      source: { requestId: 'fixture-tool' },
    },
  },
  {
    label: 'proposed change',
    item: {
      ...matrixRow,
      id: 'proposed-change:fixture-change',
      kind: 'proposed-change',
      path: 'fixture.md',
      contentKind: 'text',
      sourceRuntime: 'fixture',
      source: { projectSlug: 'alpha', proposedChangeId: 'fixture-change' },
    },
  },
  {
    label: 'plugin proposal',
    item: {
      ...matrixRow,
      id: 'plugin-lifecycle-proposal:fixture-proposal',
      kind: 'plugin-lifecycle-proposal',
      proposalKind: 'install',
      rationale: 'Fixture proposal',
      source: { proposalId: 'fixture-proposal' },
      author: { principal: 'agent' },
    },
  },
  {
    label: 'gate review',
    item: {
      ...matrixRow,
      kind: 'gate-review',
      pendingDecisions: 1,
      source: {
        reviewSessionRef: 'fixture-review',
        workflowSubjectRef: 'fixture-subject',
        projectSlug: 'alpha',
      },
    },
  },
  {
    label: 'gate exception',
    item: {
      ...matrixRow,
      kind: 'gate-exception',
      source: gateSource,
      limitExceeded: true,
    },
  },
  ...storedRequestCategories.map((category) => ({
    label: `stored-only ${category}`,
    item: undefined,
    mirror: { ...matrixMirror, category },
  })),
] satisfies {
  label: string;
  item: AttentionItem | undefined;
  mirror?: Notification;
}[];

const exactDecision = {
  path: '/api/orchestration/commands',
  body: {
    type: 'respondToRequest',
    threadId: lifecycleReference.threadId,
    requestId: lifecycleReference.requestId,
    expectedRequestEventId: lifecycleReference.requestEventId,
    decision: 'accept',
  },
};
const peerDecision = {
  path: '/api/orchestration/delegations/fixture-task/respond',
  body: {
    environmentId: 'fixture-peer',
    requestId: lifecycleReference.requestId,
    decision: 'accept',
  },
};
const decideControls: Record<
  string,
  { button: string; path: string; body?: unknown }
> = {
  'exact approval': { button: 'Approve once', ...exactDecision },
  'lifecycle review': { button: 'Approve once', ...exactDecision },
  question: {
    button: 'Send answer',
    path: '/api/orchestration/chat',
    body: {
      target: { agent: 'reviewer', environment: { kind: 'current' } },
      conversationId: lifecycleReference.threadId,
      message: 'The weekly report',
      clientTurnId: expect.any(String),
      expectedInputRequest: lifecycleReference,
    },
  },
  'peer review': { button: 'Allow once', ...peerDecision },
  'peer review with a request id only': {
    button: 'Allow once',
    ...peerDecision,
  },
  'peer input': {
    button: 'Send answer',
    path: '/api/orchestration/delegations/fixture-task/continue',
    body: {
      message: 'The weekly report',
      environmentId: 'fixture-peer',
      expectedInputRequest: lifecycleReference,
      clientTurnId: expect.any(String),
    },
  },
  'device pairing': {
    button: 'Review',
    path: '/api/pairing/requests/fixture-pair/confirm',
    body: { matchNumber: '482913' },
  },
  'tool request': {
    button: 'Decline',
    path: '/api/tool-library/requests/fixture-tool/decline',
    body: { expectedActor: 'operator' },
  },
  'proposed change': {
    button: 'Reject',
    path: '/api/proposed-changes/fixture-change/reject',
    body: { reason: 'Rejected from notifications' },
  },
  'plugin proposal': {
    button: 'Dismiss',
    path: '/api/plugin-proposals/fixture-proposal/dismiss',
  },
};

function matrixServer(
  holdPairing?: Promise<void>,
  requestReference = lifecycleReference,
) {
  matrixTransport = true;
  _setApiBase(base);
  setClientCredentialResolver(() => ({
    origin: base,
    credential: 'fixture',
    requestAuthority: {
      apiBase: base,
      authorityKey: 'operator',
      isCurrent: () => true,
    },
  }));
  const writes: { path: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      const method = init?.method ?? 'GET';
      const reply = (data?: unknown) => Response.json({ success: true, data });
      if (method === 'GET') {
        if (path.includes('/input-requests/'))
          return reply({
            state: 'open',
            reference: requestReference,
            provider: 'claude',
            engineId: 'claude',
            agentId: 'reviewer',
            conversationId: lifecycleReference.threadId,
            capabilities: [],
          });
        if (
          path.startsWith('/api/orchestration/sessions/') &&
          path.includes('/requests/')
        )
          return reply(
            requestOver
              ? {
                  state: 'resolved',
                  reference: requestReference,
                  message: 'This request was already answered.',
                }
              : {
                  state: 'open',
                  reference: {
                    ...requestReference,
                    requestId: path.split('/requests/')[1]?.split('/')[0],
                    requestEventId:
                      new URL(input).searchParams.get('eventId') ??
                      requestReference.requestEventId,
                  },
                  requestType: 'approval',
                  allowedDecisions: approvalDecisions({
                    onceLabel: 'Approve once',
                  }),
                  provider: 'codex',
                  title: 'Inspect report',
                  decisionBody: 'cat reports/weekly.txt',
                  openedAt: time,
                  canRespond: true,
                  answerability: { answerable: true },
                },
          );
        if (path.endsWith('/tool-library/catalog'))
          return reply({ sources: [], warnings: [] });
        if (path.endsWith('/tool-library/access'))
          return reply({
            principalId: 'operator',
            station: { operator: true },
            projects: [],
          });
        if (path.endsWith('/tool-library/requests'))
          return reply([
            {
              id: 'fixture-tool',
              sourceName: 'Fixture tool',
              sourceKind: 'plugin',
              status: 'pending',
              createdAt: time,
              updatedAt: time,
            },
          ]);
        return reply([]);
      }
      writes.push({
        path,
        method,
        body:
          typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      if (path.endsWith('/pairing/requests/fixture-pair/confirm'))
        await holdPairing;
      if (path.endsWith('/api/orchestration/commands'))
        return Response.json({
          success: true,
          receipt: {
            status: 'accepted',
            commandType: 'respondToRequest',
            commandId: 'accepted',
            threadId: lifecycleReference.threadId,
            createdAt: time,
          },
        });
      if (path.endsWith('/api/orchestration/chat'))
        return Response.json(
          foregroundMessageReceiptEnvelope({
            conversationId: lifecycleReference.threadId,
            agent: 'reviewer',
          }),
        );
      if (path.includes('/delegations/'))
        return reply({
          taskId: 'fixture-task',
          sessionId: lifecycleReference.threadId,
          conversationId: lifecycleReference.threadId,
          currentSessionId: lifecycleReference.threadId,
          status: 'resolved',
          requestId: lifecycleReference.requestId,
          environment: { id: 'fixture-peer' },
        });
      if (path.endsWith('/snooze') && method === 'POST')
        return reply({ snoozedUntil: later });
      return reply({ status: 'declined' });
    }),
  );
  return writes;
}

const invariantCases = matrixRequests.flatMap(({ label, item, mirror }) =>
  item ? [false, true].map((legacy) => ({ label, item, mirror, legacy })) : [],
);

test.each(invariantCases)(
  'notification reads cannot change request rows for $label (older Station: $legacy)',
  async ({ label, item, mirror, legacy }) => {
    async function run(withNotices: boolean) {
      const writes = matrixServer();
      const key = requestInstanceKey(item);
      const live = {
        ...item,
        snoozedUntil: undefined,
        ...(legacy ? {} : { requestInstanceId: key }),
      };
      attention = { items: [live], pendingCount: 1, needsYouCount: 1 };
      const view = mount(true);
      const page = inboxPage();
      const bell = bellPanel;
      const shots: unknown[] = [];
      const snapshot = () => {
        expect(screen.queryByText(matrixMirror.title)).toBeNull();
        shots.push(
          [page, bell()].map((surface) =>
            surface.queryAllByTestId('attention-item').map((row) => ({
              title: row.querySelector('.attention-item__message')?.textContent,
              receipt: row.querySelector('.exact-request__note[role="status"]')
                ?.textContent,
              controls: within(row)
                .queryAllByRole('button', {
                  name: /^(Approve once|Allow once|Allow|Review|Approve|Deny|Decline|Send answer|Reject|Dismiss)$/,
                })
                .map((button) => button.textContent),
            })),
          ),
        );
      };
      const decision = decideControls[label];
      attention = {
        items: [{ ...live, snoozedUntil: later }],
        pendingCount: 0,
        needsYouCount: 0,
      };
      view.refresh();
      fireEvent.click(page.getByRole('button', { name: '1 snoozed' }));
      expect(page.getByRole('button', { name: 'Wake now' })).toBeTruthy();
      // The bell is open and in use: its row stays in place.
      expect(bell().getAllByTestId('attention-item')).toHaveLength(1);
      snapshot();
      attention = { items: [live], pendingCount: 1, needsYouCount: 1 };
      view.refresh();

      const captures = [
        'dismissed',
        'delivered',
        'expired',
        'actioned',
      ] as const;
      // Rotate the same complete set with a deterministic seed from the fixture.
      const start = (label.length * 17 + Number(legacy)) % captures.length;
      for (let i = 0; i < captures.length; i++) {
        const status = captures[(start + i) % captures.length];
        notifications = withNotices
          ? [
              {
                ...(mirror ?? matrixMirror),
                category: 'approval-request',
                status,
              },
              {
                ...matrixMirror,
                id: 'legacy',
                category: 'approval',
                status: 'expired',
                metadata: {
                  threadId: lifecycleReference.threadId,
                  requestId: lifecycleReference.requestId,
                },
              },
            ]
          : [];
        view.refresh();
        if (decision) {
          for (const surface of [page, bell()]) {
            const control = await within(
              surface.getByTestId('attention-item'),
            ).findByRole('button', { name: decision.button });
            if (decision.button === 'Send answer') {
              const input = await within(
                surface.getByTestId('attention-item'),
              ).findByRole('textbox');
              await waitFor(() =>
                expect(input.matches(':disabled')).toBe(false),
              );
            } else {
              await waitFor(() =>
                expect(control.matches(':disabled')).toBe(false),
              );
            }
          }
        }
        expect(page.getAllByTestId('attention-item')).toHaveLength(1);
        expect(bell().getAllByTestId('attention-item')).toHaveLength(1);
        snapshot();
      }

      if (decision) {
        const row = within(page.getByTestId('attention-item'));
        if (decision.button === 'Send answer') {
          const textbox = await row.findByRole('textbox');
          await waitFor(() =>
            expect(textbox.hasAttribute('disabled')).toBe(false),
          );
          fireEvent.change(textbox, { target: { value: 'The weekly report' } });
        }
        const control = await row.findByRole('button', {
          name: decision.button,
        });
        await waitFor(() => expect(control.matches(':disabled')).toBe(false));
        if (label === 'device pairing') approvePairing(reviewPairing(row));
        else fireEvent.click(control);
        await waitFor(() => {
          expect(
            writes,
            screen
              .queryAllByRole('alert')
              .map((message) => message.textContent)
              .join('; '),
          ).toEqual([
            { path: decision.path, method: 'POST', body: decision.body },
          ]);
          expect(
            bell().queryByRole('button', { name: decision.button }),
          ).toBeNull();
          expect(bell().getByTestId('attention-item')).toBeTruthy();
        });
        expect(page.getByTestId('attention-item')).toBeTruthy();
        expect(
          page.queryByRole('button', { name: decision.button }),
        ).toBeNull();
        snapshot();
      } else {
        expect(writes).toHaveLength(0);
      }
      notifications = [];
      view.completeAttentionRead({
        items: [],
        pendingCount: 0,
        needsYouCount: 0,
      });
      expect(page.queryByTestId('attention-item')).toBeNull();
      snapshot();
      view.setBell(false);
      attention = {
        items: [{ ...live, updatedAt: later }],
        pendingCount: 1,
        needsYouCount: 1,
      };
      view.setBell(true);
      if (decision) await page.findByRole('button', { name: decision.button });
      expect(bell().getByTestId('attention-item')).toBeTruthy();
      snapshot();
      view.unmount();
      return shots;
    }
    expect(await run(true)).toEqual(await run(false));
  },
);

test.each([true, false])(
  'a peer receipt survives late exact identifiers and a newer revision (older Station: %s)',
  async (legacy) => {
    const writes = matrixServer();
    const fixture = matrixRequests.find(
      ({ label }) => label === 'peer review with a request id only',
    );
    const item = fixture?.item;
    if (item?.kind !== 'review_pending' || !('peerRequestReference' in item))
      throw new Error('Missing peer fixture');
    const ref = item.peerRequestReference;
    const prior = {
      id: ref.requestId,
      ...(legacy
        ? {}
        : observePeerRequestInstance(
            ref.environmentId,
            ref.taskId,
            ref.requestId,
            'first-observation',
            undefined,
            undefined,
          )),
    };
    const row = {
      ...item,
      snoozedUntil: undefined,
      requestInstanceId: prior.instanceId,
      peerRequestReference: { ...ref, instanceId: prior.instanceId },
    };
    const other = {
      ...item,
      snoozedUntil: undefined,
      id: 'other-peer-row',
      title: 'Other paired Station request',
      peerRequestReference: { ...ref, environmentId: 'other-peer' },
    };
    attention = { items: [row, other], pendingCount: 2 };
    const view = mount(true);
    const page = within(document.querySelector('.inbox-page') as HTMLElement);
    const bell = within(
      document.querySelector('.notification-history') as HTMLElement,
    );
    expect(bell.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2);
    fireEvent.click(
      within(page.getAllByTestId('attention-item')[0]).getByRole('button', {
        name: 'Allow once',
      }),
    );
    await bell.findByText('Allowed.');
    expect(writes).toEqual([{ ...peerDecision, method: 'POST' }]);

    const observed = observePeerRequestInstance(
      ref.environmentId,
      ref.taskId,
      ref.requestId,
      'enriched-observation',
      lifecycleReference.requestEventId,
      prior,
    );
    const enriched = {
      ...row,
      updatedAt: later,
      requestInstanceId: observed.instanceId,
      peerRequestReference: {
        ...ref,
        ...lifecycleReference,
        instanceId: observed.instanceId,
      },
    };
    if (legacy) {
      // An older serving Station omits the field before the upgraded
      // recorder publishes the same opening with its adopted fallback.
      view.completeAttentionRead({
        items: [
          {
            ...enriched,
            requestInstanceId: undefined,
            peerRequestReference: {
              ...enriched.peerRequestReference,
              instanceId: undefined,
            },
          },
          other,
        ],
        pendingCount: 2,
      });
      expect(bell.getByText('Allowed.')).toBeTruthy();
    }
    view.completeAttentionRead({ items: [enriched, other], pendingCount: 2 });
    expect(page.getByText('Allowed.')).toBeTruthy();
    expect(bell.getByText('Allowed.')).toBeTruthy();
    expect(bell.getAllByRole('button', { name: 'Allow once' })).toHaveLength(1);
    expect(bell.getByText(other.title)).toBeTruthy();

    const sparse = observePeerRequestInstance(
      ref.environmentId,
      ref.taskId,
      ref.requestId,
      'sparse-observation',
      undefined,
      { id: ref.requestId, ...observed },
    );
    view.completeAttentionRead({
      items: [
        {
          ...row,
          requestInstanceId: sparse.instanceId,
          peerRequestReference: { ...ref, instanceId: sparse.instanceId },
        },
        other,
      ],
      pendingCount: 2,
    });
    expect(page.getByText('Allowed.')).toBeTruthy();

    const nextEvent = 'next-opening';
    const next = observePeerRequestInstance(
      ref.environmentId,
      ref.taskId,
      ref.requestId,
      'new-observation',
      nextEvent,
      { id: ref.requestId, ...sparse },
    );
    view.completeAttentionRead({
      items: [
        {
          ...enriched,
          title: 'New paired Station request',
          requestInstanceId: next.instanceId,
          peerRequestReference: {
            ...enriched.peerRequestReference,
            instanceId: next.instanceId,
            requestEventId: nextEvent,
          },
        },
        other,
      ],
      pendingCount: 2,
    });
    // The bell is in use, so what is new waits there until it is asked for.
    fireEvent.click(bellPanel().getByRole('button', { name: 'Show 1 new' }));
    const fresh = screen
      .getAllByTestId('attention-item')
      .filter((element) =>
        within(element).queryByText('New paired Station request'),
      );
    expect(fresh).toHaveLength(2);
    for (const row of fresh)
      expect(
        within(row).getByRole('button', { name: 'Allow once' }),
      ).toBeTruthy();
    expect(page.queryByText('Allowed.')).toBeNull();
    expect(writes).toEqual([{ ...peerDecision, method: 'POST' }]);
  },
);

test('an accepted pairing decision reaches the bell after the page is left', async () => {
  let accept!: () => void;
  const hold = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const writes = matrixServer(hold);
  const pairing = matrixRequests.find(
    ({ label }) => label === 'device pairing',
  );
  if (!pairing?.item || !pairing.mirror)
    throw new Error('Missing pairing fixture');
  attention = {
    items: [{ ...pairing.item, snoozedUntil: undefined }],
    pendingCount: 1,
  };
  notifications = [pairing.mirror];
  const view = mount(true);
  const page = within(document.querySelector('.inbox-page') as HTMLElement);
  const bell = within(
    document.querySelector('.notification-history') as HTMLElement,
  );
  approvePairing(reviewPairing(page));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        path: '/api/pairing/requests/fixture-pair/confirm',
        method: 'POST',
        body: { matchNumber: '482913' },
      },
    ]),
  );
  view.setPage(false);
  expect(bell.getByRole('button', { name: 'Review' })).toBeTruthy();
  await act(async () => accept());
  await waitFor(() =>
    expect(view.invalidate).toHaveBeenCalledWith({
      queryKey: ['attention'],
    }),
  );
  expect(bell.queryByRole('button', { name: 'Review' })).toBeNull();
});

test.each([
  { mounted: false, omissionTime: 2 },
  { mounted: true, omissionTime: 1 },
])(
  'a completed omission retires the receipt (Inbox mounted: $mounted, update time: $omissionTime)',
  async ({ mounted, omissionTime }) => {
    const writes = matrixServer();
    const pairing = matrixRequests.find(
      ({ label }) => label === 'device pairing',
    );
    if (!pairing?.item) throw new Error('Missing pairing fixture');
    const item = { ...pairing.item, snoozedUntil: undefined };
    const client = new QueryClient();
    const tree = (show: boolean) => (
      <QueryClientProvider client={client}>
        {show && <InboxPage onNavigate={navigate} />}
      </QueryClientProvider>
    );
    const publishRead = (items: AttentionItem[], updatedAt: number) => {
      attention = { items, pendingCount: items.length };
      client.setQueryData(['attention', base, principal], attention, {
        updatedAt,
      });
    };
    publishRead([item], 1);
    const view = render(tree(true));
    approvePairing(reviewPairing(screen));
    await screen.findByText('Approved.');
    expect(writes).toEqual([
      {
        path: '/api/pairing/requests/fixture-pair/confirm',
        method: 'POST',
        body: { matchNumber: '482913' },
      },
    ]);

    if (!mounted) view.rerender(tree(false));
    publishRead([], omissionTime);
    view.rerender(tree(mounted));
    expect(screen.queryByText(item.title)).toBeNull();
    publishRead([item], 3);
    view.rerender(tree(true));
    expect(await screen.findByRole('button', { name: 'Review' })).toBeTruthy();
    expect(screen.queryByText('Approved.')).toBeNull();
  },
);

test('a cached absence cannot retire a decision accepted after that attention read', async () => {
  let accept!: () => void;
  const hold = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const writes = matrixServer(hold);
  const pairing = matrixRequests.find(
    ({ label }) => label === 'device pairing',
  );
  if (!pairing?.item) throw new Error('Missing pairing fixture');
  const item = { ...pairing.item, snoozedUntil: undefined };
  attention = { items: [item], pendingCount: 1 };
  const client = new QueryClient();
  const tree = (show: boolean) => (
    <QueryClientProvider client={client}>
      {show && <InboxPage onNavigate={navigate} />}
    </QueryClientProvider>
  );
  const view = render(tree(true));
  const publishRead = (items: AttentionItem[], updatedAt: number) => {
    attention = { items, pendingCount: items.length };
    client.setQueryData(['attention', base, principal], attention, {
      updatedAt,
    });
  };

  approvePairing(reviewPairing(screen));
  await waitFor(() => expect(writes).toHaveLength(1));
  view.rerender(tree(false));
  publishRead([], 1);
  await act(async () => accept());
  await waitFor(() => expect(client.isMutating()).toBe(0));

  // Opening the Inbox can read the same cached absence before a fresh GET.
  view.rerender(tree(true));
  expect(screen.queryByText(item.title)).toBeNull();
  publishRead([item], 2);
  view.rerender(tree(true));
  expect(await screen.findByText('Approved.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();

  publishRead([], 3);
  view.rerender(tree(true));
  publishRead([item], 4);
  view.rerender(tree(true));
  expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
});

test('a cold live approval link focuses its visible row when startup releases focus', () => {
  startupActive = true;
  attention.items = [snoozedApproval, approval('live')];
  window.history.replaceState({}, '', '/inbox?approval=live');

  mount();
  const row = screen.getByTestId('attention-item');
  expect(row.textContent).toContain('Build approval live');
  expect.soft(document.activeElement).not.toBe(row);

  startupActive = false;
  act(() => finishStartup?.());
  expect(document.activeElement).toBe(row);
});

test('a link shows its request whatever the filter hides, and an unknown one says so', async () => {
  attention.items = [approval('one', 'alpha')];
  window.history.replaceState({}, '', '/inbox?project=beta&approval=one');
  mount();
  expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
  const follow = (search: string) =>
    act(() => {
      window.history.replaceState({}, '', `/inbox${search}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
  follow('?project=beta&approval=unknown');
  expect(
    await screen.findByText('That approval request is no longer available.'),
  ).toBeTruthy();
  expect(screen.queryByText('Build approval one')).toBeNull();
  // Read once more before the page says so: the list may be older.
  expect(readAttentionAgain).toHaveBeenCalled();
  expect(genericAction).not.toHaveBeenCalled();
  follow('?project=beta&approval=one');
  expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
});

test.each(['saved', 'unknown', 'malformed'] as const)(
  'a cold alert from a %s Station cannot focus the local request with the same ID',
  async (origin) => {
    const local = {
      id: 'local',
      name: 'Local',
      url: base,
      environmentId: 'env-local',
    };
    const remote = {
      id: 'remote',
      name: 'Remote',
      url: 'https://remote.test',
      environmentId: 'env-remote',
    };
    let active = local;
    let finishSelection!: () => void;
    const selection = new Promise<void>((resolve) => {
      finishSelection = resolve;
    });
    const setActiveConnection = vi.fn(async () => {
      await selection;
      active = remote;
    });
    const station = origin === 'malformed' ? '%2Funknown' : 'env-remote';
    const link = `/notifications?project=beta&approval=one&openedNotification=one&station=${station}`;
    window.history.replaceState({}, '', getLegacyPathRedirect(link)!);
    holdColdNotificationLink(window.location, (params) =>
      navigationStore.updateParams(params),
    );
    let outcome: ReturnType<typeof openNotificationTarget> | undefined;
    const uninstall = installNotificationOpener((request) => {
      outcome = openNotificationTarget(request, {
        connections: () => (origin === 'saved' ? [local, remote] : [local]),
        active: () => active,
        committedActiveId: () => active.id,
        setActiveConnection,
        navigate: (path, params) => navigationStore.navigate(path, params),
      });
    });
    try {
      attention.items = [approval('one', 'alpha')];
      const view = mount();
      expect(screen.queryByText('Build approval one')).toBeNull();
      expect(window.location.search).toBe('?project=beta');
      if (origin !== 'saved') {
        if (origin === 'malformed') {
          expect(outcome).toBeUndefined();
          expect(getNotificationOpenNotice()).toEqual({ kind: 'not-saved' });
        } else {
          expect(await outcome).toBe('not-saved');
        }
        expect(setActiveConnection).not.toHaveBeenCalled();
        return;
      }
      expect(setActiveConnection).toHaveBeenCalledWith(remote.id);
      await act(async () => {
        attention.items = [
          { ...approval('one', 'alpha'), title: 'Remote build approval' },
        ];
        principal = 'remote-viewer';
        finishSelection();
        expect(await outcome).toBe('switched');
        view.refresh();
      });
      expect(screen.queryByText('Build approval one')).toBeNull();
      expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
      expect(screen.getByText('Remote build approval')).toBeTruthy();
      expect(
        new URLSearchParams(window.location.search).get('openedNotification'),
      ).toBe('one');
    } finally {
      uninstall();
      setNotificationOpenNotice(null);
    }
  },
);

test('Mark all done clears the finished work behind one Undo and leaves what needs the person', async () => {
  attention.items = [failed(), approval('one')];
  notifications = [stored(), stored({ id: 'second', title: 'Second report' })];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  expect(screen.queryByText('Finished the report')).toBeNull();
  expect(screen.queryByText('Second report')).toBeNull();
  expect(screen.getByText('Nightly build')).toBeTruthy();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(pageHeading('Needs you 2')).toBeTruthy();
  expect(complete).not.toHaveBeenCalled();
  const offer = toastStore
    .getSnapshot()
    .find((toast) => toast.message === 'Marking 2 updates done…');
  expect(offer?.actions).toHaveLength(1);
  if (!offer) throw new Error('Missing undo offer');
  await act(async () => toastStore.runAction(offer.id, 0));
  expect(screen.getByText('Finished the report')).toBeTruthy();
  expect(screen.getByText('Second report')).toBeTruthy();
  expect(complete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  await settleUndo();
  expect(complete.mock.calls.map(([target]) => target)).toEqual([
    { kind: 'notification', id: 'finished', revision: 3 },
    { kind: 'notification', id: 'second', revision: 3 },
  ]);
  expect(genericAction).not.toHaveBeenCalled();
});

test('same-base authority changes drop old rows, counts, and the held completion', async () => {
  attention = {
    items: [approval('owner'), failed()],
    pendingCount: 2,
    needsYouCount: 1,
  };
  notifications = [stored()];
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  principal = undefined;
  view.refresh();
  expect(screen.queryByText('Build approval owner')).toBeNull();
  expect(screen.queryByText('Finished the report')).toBeNull();
  expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  principal = 'member';
  notifications = [];
  attention = { items: [], pendingCount: 0, needsYouCount: 0 };
  view.refresh();
  await settleUndo();
  expect(complete).not.toHaveBeenCalled();
});

test('a partial completion reports the number actually saved, brings the other row back and reads both lists again', async () => {
  notifications = [stored(), stored({ id: 'second', title: 'Second report' })];
  complete.mockResolvedValueOnce(false);
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  await settleUndo();
  await waitFor(() =>
    expect(
      toastStore
        .getSnapshot()
        .some((toast) => toast.metadata?.detail === '1 of 2 updates saved.'),
    ).toBe(true),
  );
  expect(screen.getByText('Finished the report')).toBeTruthy();
  expect(screen.queryByText('Second report')).toBeNull();
  expect(view.invalidate).toHaveBeenCalledWith({
    queryKey: ['attention', base, 'operator'],
  });
  expect(view.invalidate).toHaveBeenCalledWith({
    queryKey: ['notifications', base, 'operator'],
  });
});

test('a changed hidden notification does not reduce the number of displayed updates saved', async () => {
  attention.items = [failed()];
  notifications = [
    stored({
      id: 'mirror',
      category: 'turn-failed',
      metadata: { threadId: 'nightly' },
    }),
  ];
  complete.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  mount();
  await markDone('Nightly build');
  await settleUndo();
  expect(complete).toHaveBeenNthCalledWith(
    2,
    { kind: 'notification', id: 'mirror', revision: 3 },
    expect.objectContaining({ authorityKey: 'operator' }),
    { keepalive: true },
  );
  await waitFor(() =>
    expect(toastStore.getSnapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Marked done here, but not everywhere it's listed.",
          metadata: expect.objectContaining({
            detail: '1 of 1 updates saved.',
          }),
        }),
      ]),
    ),
  );
  expect(toastStore.getSnapshot().map((toast) => toast.message)).not.toContain(
    "Couldn't mark it done.",
  );
});

test('Send again uses the Inbox viewer scope and the paused feedback’s owning chat', async () => {
  const identity = {
    provider: 'github' as const,
    host: 'github.com',
    repository: { owner: 'example', name: 'reports' },
    ref: '42',
  };
  attention.items = [
    {
      kind: 'pull-request-feedback',
      id: 'feedback',
      title: 'Report checks paused',
      createdAt: time,
      updatedAt: time,
      sessionId: 'feedback-chat',
      source: { conversationId: 'feedback-chat', identity },
      reason: 'round-limit',
      openHref: '/?chat=feedback-chat',
      pullRequestUrl: 'https://github.com/example/reports/pull/42',
      viewerMayChange: true,
    },
  ];
  sendFeedback.mockRejectedValueOnce(
    new Error('Feedback is temporarily unavailable.'),
  );
  mount();
  const updates = needsRegion();
  const more = within(updates).getByRole('button', { name: 'More actions' });
  fireEvent.click(more);
  const menu = await screen.findByRole('menu');
  for (const name of [
    'Open chat',
    'Open pull request',
    'Turn off agent feedback',
    'Mark done',
  ]) {
    const action = within(menu).getByRole('menuitem', { name });
    expect(action.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  }
  fireEvent.keyDown(menu, { key: 'Escape' });
  fireEvent.click(within(updates).getByRole('button', { name: 'Send again' }));
  await waitFor(() =>
    expect(sendFeedback).toHaveBeenCalledExactlyOnceWith(
      base,
      'feedback-chat',
      identity,
      { requestScope: expect.objectContaining({ authorityKey: 'operator' }) },
    ),
  );
  const alert = await within(updates).findByRole('alert');
  expect(alert.classList.contains('attention-error')).toBe(true);
});

test.each(settledStatuses)(
  'page and reopened bell omit %s request notices and keep a live one with its link',
  (status) => {
    notifications = [
      ...storedRequestCategories.map((category) =>
        stored({
          id: category,
          category,
          title: `Settled ${category}`,
          status,
        }),
      ),
      stored({
        id: 'pending-approval',
        source: 'approval-inbox',
        category: 'approval',
        title: 'Review the pending change',
        metadata: { threadId: 'pending-chat' },
        actions: [{ id: 'allow', label: 'Allow' }],
      }),
    ];
    const view = mount(true);
    view.setBell(false);
    view.setBell(true);
    for (const surface of [page(), bellPanel()]) {
      const row = surface
        .getByText('Review the pending change')
        .closest<HTMLElement>('.finished-row')!;
      expect(within(row).getByRole('link').getAttribute('href')).toContain(
        'pending-chat',
      );
      // A stored notice never decides anything.
      expect(surface.queryByRole('button', { name: /^Allow/ })).toBeNull();
      expect(surface.queryAllByText(/^Settled /)).toHaveLength(0);
    }
  },
);

test.each(
  settledStatuses.flatMap((status) =>
    [false, true].map((partial) => ({ status, partial })),
  ),
)(
  'a link to a $status approval says it is over, also during a partial read ($partial)',
  async ({ status, partial }) => {
    window.history.replaceState({}, '', '/inbox?approval=settled');
    notifications = [
      stored({
        id: 'settled',
        source: 'approval-inbox',
        category: 'approval-request',
        status,
        title: 'Review the completed change',
      }),
    ];
    if (partial)
      attention.unavailableSources = [
        {
          source: 'gate-reviews',
          projectSlug: 'alpha',
          reason: 'Review sessions unreadable',
        },
      ];
    mount();
    expect(
      await screen.findByText('That approval request is no longer available.'),
    ).toBeTruthy();
    if (partial)
      expect(screen.getByRole('alert').textContent).toContain(
        'alpha (Review sessions unreadable)',
      );
    expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText('Review the completed change')).toBeNull();
  },
);

test('an expired notification never overrides a matching live link from attention', () => {
  window.history.replaceState({}, '', '/inbox?approval=settled');
  attention.items = [approval('settled')];
  notifications = [{ ...matrixMirror, id: 'settled', status: 'expired' }];
  mount();
  expect(screen.getByText('Build approval settled')).toBeTruthy();
  expect(
    screen.queryByText('That approval request is no longer available.'),
  ).toBeNull();
});

test.each([
  ['a member, whose chat stopped', { engine: 'codex' }, 'Codex'],
  [
    'a connected engine after a restart',
    { engine: 'cursor', engineName: 'Cursor' },
    'Cursor',
  ],
])(
  '%s: one row says the engine isn’t signed in, and the notice is not a second one',
  (_, engine, name) => {
    attention.items = [
      failed('nightly', {
        ...engine,
        failureCode: 'engine-sign-in-required',
        body: 'Sign-in required.',
      }),
    ];
    notifications = [
      stored({
        title: 'Your agent needs a new sign-in',
        category: 'turn-failed',
        metadata: {
          threadId: 'nightly',
          failureCode: 'engine-sign-in-required',
        },
      }),
    ];
    mount();
    expect(screen.getAllByText(`${name} isn't signed in.`)).toHaveLength(1);
    expect(screen.queryByText('Your agent needs a new sign-in')).toBeNull();
  },
);

test('a failure for want of a sign-in offers that sign-in', () => {
  allowedSignIn = true;
  attention.items = [
    failed('nightly', {
      engine: 'codex',
      failureCode: 'engine-sign-in-required',
      body: 'Engine sign-in required.',
    }),
  ];
  mount();
  expect(screen.getByText("Codex isn't signed in.")).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sign in to Codex' })).toBeTruthy();
});

test('a failed automation is one row that leads to it, not one more per failed run', () => {
  jobs = [job('nightly-report', { consecutiveFailures: 3 })];
  notifications = ['first', 'second'].map((id) =>
    stored({
      id,
      source: 'scheduler',
      category: 'job-failure',
      title: 'An automation failed',
      metadata: { link: '/automations' },
    }),
  );
  mount();
  expect(screen.getByText(/failed 3 times in a row$/)).toBeTruthy();
  expect(screen.queryByText('An automation failed')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
  expect(
    screen.getByRole('button', { name: /^See why: .*failed 3 times/ }),
  ).toBeTruthy();
});

test('an automation that needs a decision is under Needs you, with its reason and its page', () => {
  attention.items = [
    {
      id: 'automation-stopped:job-1',
      kind: 'automation-stopped',
      title: 'Opening hours note',
      body: 'Stopped: it wanted to run a command, and nobody was there to allow it.',
      createdAt: time,
      updatedAt: time,
      source: { jobName: 'opening-hours', jobId: 'job-1' },
      openHref: '/automations?job=opening-hours&run=run-1',
    },
  ];
  mount();
  const needsYou = within(needsRegion());
  expect(needsYou.getByText('Opening hours note')).toBeTruthy();
  expect(needsYou.getByText(/wanted to run a command/)).toBeTruthy();
  expect(
    needsYou
      .getByRole('link', { name: 'View automation' })
      .getAttribute('href'),
  ).toBe('/automations?job=opening-hours&run=run-1');
  expect(needsYou.queryByRole('button', { name: /Mark done/ })).toBeNull();
});

test('a question an agent left on a Task opens at that question and cannot be marked done', () => {
  const openHref = '/tasks/ferry?taskView=plan&taskQuestion=pier';
  attention.items = [
    {
      id: 'task-question:ferry:pier',
      kind: 'task-question',
      title: 'Ferry times',
      body: 'Which pier should the page name?',
      createdAt: time,
      updatedAt: time,
      source: { taskId: 'ferry', key: 'pier', version: 1 },
      openHref,
    },
  ];
  mount();
  const needsYou = within(needsRegion());
  expect(needsYou.getByText('Ferry times')).toBeTruthy();
  expect(needsYou.getByText('Which pier should the page name?')).toBeTruthy();
  expect(
    needsYou.getByRole('link', { name: 'Answer' }).getAttribute('href'),
  ).toBe(openHref);
  expect(needsYou.queryByRole('button', { name: /Mark done/ })).toBeNull();
});

test('a failed run is finished work with its time, once its automation works again', () => {
  notifications = [
    stored({
      source: 'scheduler',
      category: 'job-failure',
      status: 'actioned',
      title: 'Opening hours note',
      body: 'The model is overloaded.',
      actions: [{ id: 'view-scheduler', label: 'View automation' }],
      metadata: { link: '/automations?job=opening-hours&run=run-1' },
    }),
  ];
  mount();
  const finished = within(finishedRegion());
  expect(finished.getByText('Opening hours note')).toBeTruthy();
  expect(finished.getByText(/Failed: The model is overloaded/)).toBeTruthy();
  expect(finished.getByRole('link').getAttribute('href')).toBe(
    '/automations?job=opening-hours&run=run-1',
  );
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
});

test('a scheduler that stands still counts while it does, and is finished work after', () => {
  const standsStill: AttentionItem = {
    id: 'automations-not-running',
    kind: 'notice',
    title: "Automations aren't running",
    body: 'Nothing scheduled starts until they run again.',
    createdAt: time,
    updatedAt: time,
    source: { kind: 'automations-not-running' },
    openHref: '/automations',
  };
  attention = { items: [standsStill], pendingCount: 1, needsYouCount: 1 };
  notifications = [
    stored({
      source: 'scheduler',
      category: 'scheduler-unhealthy',
      title: "Automations aren't running",
      metadata: { link: '/automations' },
    }),
  ];
  const view = mount(true);
  expect(pageHeading('Needs you 1')).toBeTruthy();
  expect(
    bellPanel().getByRole('heading', { name: 'Needs you · 1' }),
  ).toBeTruthy();
  // Once on the page, not again as a notice of the past.
  expect(page().getAllByText(/Automations/)).toHaveLength(1);

  attention = { items: [], pendingCount: 0, needsYouCount: 0 };
  view.refresh();
  expect(page().getByText('Nothing needs you')).toBeTruthy();
  expect(
    within(finishedRegion()).getByText('Automations had stopped running'),
  ).toBeTruthy();
});

test('a page that closes without a connection marks nothing', async () => {
  notifications = [stored(), stored({ id: 'second', title: 'Second report' })];
  complete.mockRejectedValue(new TypeError('Failed to fetch'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  // If the browser brings the page back, both rows are there as before.
  expect(screen.getByText('Finished the report')).toBeTruthy();
  expect(screen.getByText('Second report')).toBeTruthy();
  const failed = toastStore
    .getSnapshot()
    .find((toast) => toast.message === "Couldn't mark all updates done.");
  expect(failed?.metadata?.detail).toBe('0 of 2 updates saved.');
});

test('a page that closes on a bad connection leaves exactly what did not arrive', async () => {
  notifications = [stored(), stored({ id: 'second', title: 'Second report' })];
  complete.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  expect(screen.getByText('Finished the report')).toBeTruthy();
  expect(screen.queryByText('Second report')).toBeNull();
  const failed = toastStore
    .getSnapshot()
    .find((toast) => toast.message === "Couldn't mark all updates done.");
  complete.mockClear();
  await act(async () => toastStore.runAction(failed!.id, 0));
  // Try again sends only that one.
  expect(complete.mock.calls.map(([target]) => target.id)).toEqual([
    'finished',
  ]);
});

test('Mark done includes the earlier failed sessions but leaves another chat alone', async () => {
  attention.items = [
    failed('nightly', {
      earlierFailureCount: 1,
      earlierFailureThreadIds: ['previous'],
      failure: { kind: 'quota_exhausted', retryAfter: '2099-01-01T10:00:00Z' },
    }),
  ];
  notifications = ['nightly', 'previous', 'other'].map((threadId) =>
    stored({
      id: threadId,
      title: `Failure in ${threadId}`,
      category: 'turn-failed',
      metadata: { threadId },
    }),
  );
  mount();
  expect(screen.getByText(/Resets /)).toBeTruthy();
  expect(screen.getByText(/Failed 2 times in this chat/)).toBeTruthy();
  expect(screen.getByText('Failure in other')).toBeTruthy();
  expect(screen.queryByText('Failure in previous')).toBeNull();
  expect(screen.queryByText('Failure in nightly')).toBeNull();
  await markDone('Nightly build');
  await settleUndo();
  expect(complete.mock.calls.map(([target]) => target.id).sort()).toEqual([
    'nightly',
    'previous',
    'session-failed:nightly',
  ]);
  expect(screen.getByText('Failure in other')).toBeTruthy();
});

test('folds the coded failing turn once and leaves an older uncoded failure in the same thread', async () => {
  attention.items = [
    failed('nightly', {
      code: 'model_provider_ambiguous',
      turnId: 'current-turn',
      body: 'Private diagnostic for the current turn',
    }),
  ];
  notifications = [
    stored({
      id: 'current',
      category: 'turn-failed',
      title: 'Your agent couldn’t start',
      metadata: {
        threadId: 'nightly',
        turnId: 'current-turn',
        failureCode: 'model_provider_ambiguous',
      },
    }),
    stored({
      id: 'earlier',
      category: 'turn-failed',
      title: 'An earlier turn failed',
      metadata: { threadId: 'nightly', turnId: 'earlier-turn' },
    }),
  ];
  mount();
  expect(screen.queryByText('Your agent couldn’t start')).toBeNull();
  expect(screen.getByText('An earlier turn failed')).toBeTruthy();
  const row = screen
    .getByText('Nightly build')
    .closest<HTMLElement>('.notification-history__row');
  expect(row).not.toBeNull();
  expect(
    within(row!).getByText(
      /Couldn’t start: more than one provider is turned on/,
    ),
  ).toBeTruthy();
  fireEvent.click(within(row!).getByRole('button', { name: 'More actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
  await settleUndo();
  expect(complete.mock.calls.map(([target]) => target.id)).toEqual([
    'session-failed:nightly',
    'current',
  ]);
});

test('a session reader without sign-in authority can open the chat', () => {
  attention.items = [
    failed('nightly', {
      engine: 'codex',
      failureCode: 'engine-sign-in-required',
    }),
  ];
  mount();
  expect(screen.queryByRole('button', { name: 'Sign in to Codex' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
});

test('finished work still loading leaves what needs the person visible', () => {
  attention.items = [approval('one')];
  noticesLoading = true;
  noticesReadable = false;
  mount(true);
  expect(page().getByText('Build approval one')).toBeTruthy();
  expect(page().getByLabelText('Loading finished work')).toBeTruthy();
  expect(bellPanel().getByText('Build approval one')).toBeTruthy();
  expect(bellPanel().getByLabelText('Loading inbox')).toBeTruthy();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  expect(screen.queryByText('Finished work lands here.')).toBeNull();
});

test('a failed read keeps the rows it has, and goes once it is read again', () => {
  attention.items = [approval('one')];
  noticeError = new TypeError('Failed to fetch');
  noticesReadable = false;
  const view = mount();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  expect(screen.queryByText('Finished work lands here.')).toBeNull();
  noticeError = undefined;
  noticesReadable = true;
  view.refresh();
  expect(screen.queryByText("Couldn't load the inbox")).toBeNull();
});

test('work a restart cut off is named, and offers Continue and Mark done', async () => {
  attention.items = [
    {
      id: 'needs_input:cut-off',
      kind: 'needs_input',
      title: 'Check the contact pages',
      body: 'Station restarted while this was running.',
      createdAt: time,
      updatedAt: time,
      openHref: '/?chat=cut-off&dock=open',
      source: { threadId: 'cut-off' },
      interrupted: { conversationId: 'cut-off' },
    },
    { ...approval('one'), requestReference: lifecycleReference },
  ];
  mount();
  const row = screen
    .getByText('Check the contact pages')
    .closest<HTMLElement>('.need-row')!;
  expect(row.textContent).toContain('Station restarted while this was running');
  expect(
    within(row).getByRole('button', {
      name: 'Continue: Check the contact pages',
    }),
  ).toBeTruthy();
  fireEvent.click(within(row).getByRole('button', { name: /^Actions for/ }));
  expect(
    await screen.findByRole('menuitem', { name: 'Mark done' }),
  ).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  // A real request still offers no way out but its answer.
  const request = screen
    .getByText('Build approval one')
    .closest<HTMLElement>('[data-testid="attention-item"]')!;
  fireEvent.click(
    within(request).getByRole('button', { name: 'More actions' }),
  );
  expect(screen.queryByRole('menuitem', { name: 'Mark done' })).toBeNull();
});

test('a request that is over keeps its place under the keyboard, without buttons', async () => {
  const change = (id: string): AttentionItem => ({
    id: `proposed-change:${id}`,
    kind: 'proposed-change',
    title: `Change ${id}`,
    path: `${id}.md`,
    contentKind: 'text',
    sourceRuntime: 'fixture',
    createdAt: time,
    updatedAt: time,
    openHref: `/projects/alpha/layouts/review?change=${id}`,
    source: { projectSlug: 'alpha', proposedChangeId: id },
  });
  attention.items = [change('one'), change('two')];
  const view = mount();
  const card = (name: string) =>
    screen
      .getByText(name)
      .closest<HTMLElement>('[data-testid="attention-item"]')!;
  within(card('Change one')).getByRole('button', { name: 'Reject' }).focus();
  attention = { items: [change('two')], pendingCount: 1 };
  view.refresh();
  // Nothing moves up under the next press.
  expect(
    within(card('Change one')).getByText('This no longer waits for you.'),
  ).toBeTruthy();
  expect(
    within(card('Change one')).queryByRole('button', { name: 'Reject' }),
  ).toBeNull();
  expect(
    within(card('Change two')).getByRole('button', { name: 'Reject' }),
  ).toBeTruthy();
  expect(pageHeading('Needs you 1')).toBeTruthy();
});

test('Mark done by keyboard moves on to the next row, and is not echoed as a message', async () => {
  notifications = [
    stored({ id: 'first', title: 'First report' }),
    stored({ id: 'second', title: 'Second report' }),
  ];
  mount();
  const menus = () => screen.getAllByRole('button', { name: /^Actions for/ });
  const [first, second] = menus();
  first!.focus();
  fireEvent.click(first!);
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
  await waitFor(() => expect(menus()).toHaveLength(1));
  await waitFor(() => expect(document.activeElement).toBe(second));
  await act(async () => {
    undoLatestAction();
  });
  expect(menus()).toHaveLength(2);
});

test('a failed read keeps the settings action and retries the scoped queries', () => {
  noticeError = new TypeError('Failed to fetch');
  noticesReadable = false;
  const view = mount();
  expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Notification settings' }),
  ).toBeTruthy();
  // What was read says so; what wasn't makes no claim.
  expect(screen.queryByText('Finished work lands here.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(view.invalidate).toHaveBeenCalledWith({
    queryKey: ['attention', base, 'operator'],
  });
  expect(view.invalidate).toHaveBeenCalledWith({
    queryKey: ['notifications', base, 'operator'],
  });
});

test.each([false, true])(
  'an unavailable attention source keeps readable work and withholds empty claims (readable: %s)',
  (readable) => {
    attention = {
      items: readable ? [approval('alpha')] : [],
      pendingCount: readable ? 1 : 0,
      unavailableSources: [
        {
          source: 'gate-reviews',
          projectSlug: 'alpha',
          reason: 'Review sessions unreadable',
        },
      ],
    };
    mount();
    expect(screen.getByRole('alert').textContent).toContain(
      'alpha (Review sessions unreadable)',
    );
    expect(screen.queryByText('Nothing needs you')).toBeNull();
    if (readable) expect(screen.getByText('Build approval alpha')).toBeTruthy();
  },
);
