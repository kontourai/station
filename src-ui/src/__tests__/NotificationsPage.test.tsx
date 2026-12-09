// @vitest-environment jsdom
import type {
  AttentionItem,
  AttentionProjection,
} from '@kontourai/station-contracts/attention';
import {
  NOTIFICATION_STATUSES,
  type Notification,
} from '@kontourai/station-contracts/notification';
import { LIVE_NOTIFICATION_STATUSES } from '@kontourai/station-sdk';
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
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getLegacyPathRedirect } from '../app-shell/routing';
import { NotificationHistory } from '../components/notifications/NotificationHistory';
import { resetUndoableActionsForTest } from '../components/undo/undoable-actions';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import {
  getNotificationOpenNotice,
  holdColdNotificationLink,
  installNotificationOpener,
  openNotificationTarget,
  setNotificationOpenNotice,
} from '../lib/notificationStationOpen';
import { NotificationsPage } from '../pages/NotificationsPage';

const settledStatuses = NOTIFICATION_STATUSES.filter(
  (status) => !LIVE_NOTIFICATION_STATUSES.includes(status),
);
const base = 'https://station.test';
const time = '2026-12-08T12:00:00Z';
const later = '2026-12-09T12:00:00Z';
let principal: string | undefined;
let attention: AttentionProjection;
let notifications: Notification[];
let previews: { id: string; enabled: boolean }[];
let noticeError: Error | undefined;
let noticesReadable: boolean;
let allowedSignIn: boolean;
let startupActive: boolean;
let finishStartup: (() => void) | undefined;
const navigate = vi.fn();
const complete = vi.fn();
const confirmPairing = vi.fn();
const denyPairing = vi.fn();
const genericAction = vi.fn();
const wake = vi.fn();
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
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  useAttentionQuery: () => ({ data: attention, isLoading: false }),
  useNotificationsQuery: () => ({
    data: noticesReadable ? notifications : undefined,
    error: noticeError,
    isLoading: false,
  }),
  useFeaturePreviewsQuery: () => ({ data: previews }),
  useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
  useDevicePresentation: () => undefined,
  usePersonNotificationsQuery: () => ({ data: [], isSuccess: true }),
  useMarkPersonNotificationReadMutation: () => ({}),
  useConfirmDevicePairingRequestMutation: () => ({ mutate: confirmPairing }),
  useDenyDevicePairingRequestMutation: () => ({ mutate: denyPairing }),
  useSystemStatusForApiBaseQuery: () => ({ data: undefined }),
  useUnsnoozeAttentionItemMutation: () => ({ mutate: wake, mutateAsync: wake }),
  completeInboxUpdate: (...args: unknown[]) => complete(...args),
  useNotificationActionMutation: () => ({ mutate: genericAction }),
}));
vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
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

function mount(withBell = false) {
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const invalidate = vi.spyOn(query, 'invalidateQueries');
  const page = () => (
    <QueryClientProvider client={query}>
      <NotificationsPage />
      {withBell && (
        <NotificationHistory isOpen onClose={() => {}} onViewAll={() => {}} />
      )}
    </QueryClientProvider>
  );
  const view = render(page());
  return { ...view, refresh: () => view.rerender(page()), invalidate };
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
  window.history.replaceState({}, '', '/inbox');
  principal = 'operator';
  attention = { items: [], pendingCount: 0 };
  notifications = [];
  previews = [];
  noticeError = undefined;
  noticesReadable = true;
  allowedSignIn = false;
  startupActive = false;
  finishStartup = undefined;
  vi.clearAllMocks();
  complete.mockReset().mockResolvedValue(true);
  wake.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  resetUndoableActionsForTest();
  toastStore.clear();
  toastStore.clearHistory();
});

test('a filter matching only Updates uses the Inbox empty label in Needs you', () => {
  attention.items = [approval('unmatched')];
  notifications = [stored()];
  window.history.replaceState({}, '', '/inbox?q=report');
  mount();
  const needsYou = screen.getByRole('region', { name: /Needs you/ });
  expect(
    within(needsYou).getByText('Nothing matches this filter'),
  ).toBeTruthy();
  expect(needsYou.textContent).not.toContain('history filters');
  expect(screen.getByText('Finished the report')).toBeTruthy();
});

test('an empty inbox says Nothing needs you', () => {
  mount();
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
  expect(
    screen.getByText(
      'Approvals, questions, and finished or failed work land here.',
    ),
  ).toBeTruthy();
});

test('tabs All, Needs you and Snoozed replace category chips and dates', () => {
  previews = [{ id: 'attention-snooze', enabled: true }];
  attention.items = [
    approval('alpha'),
    failed('snoozed', { snoozedUntil: later }),
  ];
  mount();
  const tabs = screen.getByRole('tablist', { name: 'Inbox views' });
  expect(
    within(tabs)
      .getAllByRole('tab')
      .map((tab) => tab.textContent),
  ).toEqual([
    'All',
    expect.stringMatching(/Needs you.*1/),
    expect.stringMatching(/Snoozed.*1/),
  ]);
  expect(screen.queryByLabelText('From')).toBeNull();
  expect(screen.queryByLabelText('To')).toBeNull();
  expect(screen.queryByRole('group', { name: /categor/i })).toBeNull();
  fireEvent.click(within(tabs).getByRole('tab', { name: /Snoozed/ }));
  expect(window.location.search).toBe('?tab=snoozed');
  expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
  expect(screen.queryByText('Build approval alpha')).toBeNull();
});

test('Snoozed is unavailable while the preview is off', () => {
  window.history.replaceState({}, '', '/inbox?tab=snoozed');
  mount();
  expect(screen.queryByRole('tab', { name: /Snoozed/ })).toBeNull();
  expect(
    screen.getByRole('tab', { name: 'All' }).getAttribute('aria-selected'),
  ).toBe('true');
});

test('a project filter and search narrow rows and the URL keeps them', async () => {
  attention = {
    items: [
      approval('one', 'alpha'),
      approval('two', 'beta'),
      approval('three'),
    ],
    pendingCount: 3,
    needsYouCount: 3,
  };
  mount();
  fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
    target: { value: 'alpha' },
  });
  await userEvent.type(screen.getByRole('searchbox'), 'Build approval');
  expect(window.location.search).toBe('?project=alpha&q=Build+approval');
  expect(
    screen.getByRole('heading', { name: 'Needs you · 1 of 3' }),
  ).toBeTruthy();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.queryByText('Build approval two')).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
    target: { value: 'none' },
  });
  expect(screen.getByText('Build approval three')).toBeTruthy();
});

test('a filtered empty has Show all and restores the rows', () => {
  window.history.replaceState({}, '', '/inbox?q=missing');
  attention.items = [approval('one', 'alpha')];
  mount();
  expect(screen.getByText('Nothing matches this filter')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(window.location.search).toBe('');
});

test('Back and Forward restore tabs and filters', () => {
  attention.items = [approval('one', 'alpha')];
  mount();
  act(() => {
    window.history.replaceState(
      {},
      '',
      '/inbox?tab=needs-you&project=alpha&q=build',
    );
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(
    screen
      .getByRole('tab', { name: /Needs you/ })
      .getAttribute('aria-selected'),
  ).toBe('true');
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe(
    'build',
  );
  expect(screen.getByText('Build approval one')).toBeTruthy();
});

test('the gear opens Settings › Notifications without a bulk dismissal control', () => {
  mount();
  fireEvent.click(
    screen.getByRole('button', { name: 'Notification settings' }),
  );
  expect(navigate).toHaveBeenCalledWith('/settings', { view: 'notifications' });
  expect(screen.queryByRole('button', { name: /Dismiss eligible/ })).toBeNull();
});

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
      title: 'A device is asking to pair',
      metadata: { requestId: 'pairing' },
    }),
  ];
  mount();
  expect(screen.getAllByText('A device is asking to pair')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(confirmPairing).toHaveBeenCalledWith('pairing', expect.anything());
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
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

test('a snoozed approval link focuses the Snoozed row and keeps Wake now', () => {
  previews = [{ id: 'attention-snooze', enabled: true }];
  attention.items = [
    { ...approval('unrelated'), snoozedUntil: later },
    snoozedApproval,
  ];
  notifications = [snoozedApprovalCopy, stored()];
  window.history.replaceState(
    {},
    '',
    '/inbox?approval=paused&tab=snoozed&q=unrelated',
  );

  mount();
  expect
    .soft(
      screen
        .getByRole('tab', { name: /Snoozed/ })
        .getAttribute('aria-selected'),
    )
    .toBe('true');
  expect.soft(screen.queryByText('Stored paused approval')).toBeNull();
  const snoozed = within(screen.getByRole('region', { name: /Snoozed/ }));
  const row = snoozed
    .getAllByRole('listitem')
    .find((item) => within(item).queryByText('Build approval paused'));
  expect(row).toBeDefined();
  expect(document.activeElement).toBe(row);
  fireEvent.click(within(row!).getByRole('button', { name: 'Wake now' }));
  expect(wake).toHaveBeenCalledExactlyOnceWith(
    'approval:paused',
    expect.anything(),
  );
});

test('a snoozed approval link keeps its stored copy out of All when the preview is off', () => {
  attention.items = [snoozedApproval];
  notifications = [snoozedApprovalCopy, stored()];
  window.history.replaceState({}, '', '/inbox?approval=paused');

  mount();
  const updates = within(screen.getByRole('region', { name: /^Updates/ }));
  expect(updates.getByText('Finished the report')).toBeTruthy();
  expect(updates.queryByText('Stored paused approval')).toBeNull();
});

test.each(['attention', 'notifications'] as const)(
  'a linked approval expiring while %s refreshes first keeps the Snoozed tab and hides the settled row',
  (first) => {
    previews = [{ id: 'attention-snooze', enabled: true }];
    attention.items = [snoozedApproval];
    notifications = [snoozedApprovalCopy, stored()];
    window.history.replaceState({}, '', '/inbox?approval=paused');

    const view = mount();
    const snoozed = screen.getByRole('tab', { name: /Snoozed/ });
    expect(snoozed.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();

    const expectSettledLink = () => {
      expect.soft(snoozed.getAttribute('aria-selected')).toBe('true');
      expect.soft(screen.queryByText('Stored paused approval')).toBeNull();
      expect
        .soft(screen.queryByRole('button', { name: 'Wake now' }))
        .toBeNull();
      expect
        .soft(
          screen.queryByText('That approval request is no longer available.'),
        )
        .toBeTruthy();
    };
    const refresh = (source: typeof first) => {
      if (source === 'attention') attention.items = [];
      else
        notifications = [
          { ...snoozedApprovalCopy, status: 'expired' },
          stored(),
        ];
      view.refresh();
      expectSettledLink();
    };
    refresh(first);
    act(() => {
      window.history.replaceState({}, '', '/inbox?approval=paused&dock=open');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expectSettledLink();
    refresh(first === 'attention' ? 'notifications' : 'attention');
  },
);

test('Updates hide a projected request after attention drops it while its stored status still reads delivered', () => {
  attention.items = [approval('paused')];
  notifications = [snoozedApprovalCopy, stored()];
  const view = mount();
  expect(screen.getByText('Build approval paused')).toBeTruthy();
  expect(screen.queryByText('Stored paused approval')).toBeNull();

  attention.items = [];
  view.refresh();
  const updates = within(screen.getByRole('region', { name: 'Updates · 1' }));
  expect(updates.getByText('Finished the report')).toBeTruthy();
  expect(screen.queryByText('Stored paused approval')).toBeNull();
});

test.each(
  (['live', 'snoozed'] as const).flatMap((start) =>
    (['actioned', 'expired'] as const).flatMap((status) =>
      (['attention', 'notifications'] as const).map((first) => ({
        start,
        status,
        first,
      })),
    ),
  ),
)(
  'the $start approval vanishes from the selected tab when $first first reports $status',
  ({ start, status, first }) => {
    const snoozed = start === 'snoozed';
    const tabName = snoozed ? /Snoozed/ : 'All';
    if (snoozed) window.history.replaceState({}, '', '/inbox?tab=snoozed');
    previews = [{ id: 'attention-snooze', enabled: true }];
    attention.items = [snoozed ? snoozedApproval : approval('paused')];
    notifications = [snoozedApprovalCopy, stored()];
    const view = mount();

    expect(
      screen.getByRole('tab', { name: tabName }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByText('Build approval paused')).toBeTruthy();
    if (snoozed)
      expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
    expect(screen.queryByText('Stored paused approval')).toBeNull();

    const apply = (source: typeof first) => {
      if (source === 'attention') attention.items = [];
      else notifications = [{ ...snoozedApprovalCopy, status }, stored()];
      view.refresh();
      expect
        .soft(
          screen
            .getByRole('tab', { name: tabName })
            .getAttribute('aria-selected'),
        )
        .toBe('true');
      expect.soft(screen.queryByText('Build approval paused')).toBeNull();
      expect.soft(screen.queryByText('Stored paused approval')).toBeNull();
      expect
        .soft(screen.queryByRole('button', { name: 'Wake now' }))
        .toBeNull();
    };
    apply(first);
    apply(first === 'attention' ? 'notifications' : 'attention');
  },
);

test('a request that arrives after its unavailable link keeps the selected Snoozed tab', () => {
  previews = [{ id: 'attention-snooze', enabled: true }];
  window.history.replaceState({}, '', '/inbox?tab=snoozed&approval=paused');
  const view = mount();
  expect(
    screen.getByText('That approval request is no longer available.'),
  ).toBeTruthy();

  attention.items = [approval('paused')];
  notifications = [snoozedApprovalCopy];
  view.refresh();
  expect(
    screen.getByRole('tab', { name: /Snoozed/ }).getAttribute('aria-selected'),
  ).toBe('true');
  expect(
    screen.queryByText('That approval request is no longer available.'),
  ).toBeNull();
  expect(screen.queryByText('Build approval paused')).toBeNull();

  fireEvent.click(screen.getByRole('tab', { name: 'All' }));
  expect(screen.getByText('Build approval paused')).toBeTruthy();
  expect(screen.queryByText('Stored paused approval')).toBeNull();
});

test('clearing resolved activity never restores Wake now from a stale projection', () => {
  previews = [{ id: 'attention-snooze', enabled: true }];
  attention.items = [snoozedApproval];
  notifications = [snoozedApprovalCopy, stored()];
  window.history.replaceState({}, '', '/inbox?tab=snoozed&approval=paused');
  const view = mount();
  expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();

  notifications = [{ ...snoozedApprovalCopy, status: 'expired' }, stored()];
  view.refresh();
  expect(screen.queryByRole('button', { name: 'Wake now' })).toBeNull();
  expect(
    screen.getByText('That approval request is no longer available.'),
  ).toBeTruthy();

  notifications = [stored()];
  view.refresh();
  expect.soft(screen.queryByRole('button', { name: 'Wake now' })).toBeNull();
  expect(
    screen.getByText('That approval request is no longer available.'),
  ).toBeTruthy();
});

test('a late approval does not change the tab during an unrelated partial read', () => {
  previews = [{ id: 'attention-snooze', enabled: true }];
  attention.items = [snoozedApproval];
  attention.unavailableSources = [
    { source: 'gate-reviews', reason: 'Review sessions unreadable' },
  ];
  window.history.replaceState({}, '', '/inbox?tab=snoozed&approval=late');
  const view = mount();
  expect(screen.getByRole('alert').textContent).toContain(
    'Review sessions unreadable',
  );
  expect(
    screen.getByRole('tab', { name: /Snoozed/ }).getAttribute('aria-selected'),
  ).toBe('true');

  attention.items = [snoozedApproval, approval('late')];
  view.refresh();
  expect(
    screen.getByRole('tab', { name: /Snoozed/ }).getAttribute('aria-selected'),
  ).toBe('true');
  expect(screen.getByText('Build approval paused')).toBeTruthy();
  expect(screen.queryByText('Build approval late')).toBeNull();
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
test('an earlier exact notification does not retire a later exact event at the same link', () => {
  window.history.replaceState({}, '', '/inbox?approval=paused');
  attention.items = [];
  notifications = [{ ...lifecycleMirror, id: 'paused', status: 'expired' }];
  const view = mount();
  const unavailable = 'That approval request is no longer available.';
  expect(screen.getByText(unavailable)).toBeTruthy();

  attention.items = [
    {
      ...approval('paused'),
      requestReference: {
        ...lifecycleReference,
        requestEventId: 'reopened-event',
      },
    },
  ];
  view.refresh();
  expect(screen.getByText('Build approval paused')).toBeTruthy();
  expect(screen.queryByText(unavailable)).toBeNull();
});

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
      peerRequestReference: {
        environmentId: 'fixture-peer',
        taskId: 'fixture-task',
        ...lifecycleReference,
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
  {
    label: 'legacy notification without a projection',
    item: undefined,
    mirror: matrixMirror,
  },
] satisfies {
  label: string;
  item: AttentionItem | undefined;
  mirror?: Notification;
}[];

const matrixCases = matrixRequests.flatMap(({ label, item, mirror }) => [
  ...(item
    ? [
        {
          label,
          item,
          mirror,
          first: 'attention' as const,
          status: 'actioned' as const,
        },
      ]
    : []),
  ...(mirror
    ? (['actioned', 'expired'] as const).map((status) => ({
        label,
        item,
        mirror,
        first: 'notifications' as const,
        status,
      }))
    : []),
]);

test.each(matrixCases)(
  '$label stays settled when $first first signals $status and local actions refresh either source',
  ({ item, mirror, first, status }) => {
    previews = [{ id: 'attention-snooze', enabled: true }];
    if (item) window.history.replaceState({}, '', '/inbox?tab=snoozed');
    const independent = stored();
    const live = item && { ...item, snoozedUntil: undefined };
    const stale = mirror ? [mirror, independent] : [independent];
    const terminal = mirror
      ? [{ ...mirror, status }, independent]
      : [independent];
    attention.items = item ? [item] : [];
    notifications = stale;
    const view = mount(true);
    if (item) {
      expect(screen.getByText('Matrix request')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
    } else {
      expect(
        screen.getAllByText('Matrix stored request').length,
      ).toBeGreaterThan(0);
    }

    if (first === 'attention') attention.items = [];
    else notifications = terminal;
    view.refresh();

    // Each response can leave the other read behind or replay its old row.
    const actionReads = [
      { action: 'decide', item: live, notices: terminal },
      { action: 'snooze', item, notices: stale },
      { action: 'wake', item: live, notices: stale },
      { action: 'mark done', item: live, notices: mirror ? [mirror] : [] },
      { action: 'clear resolved activity', item, notices: [independent] },
      { action: 'undo', item, notices: stale },
      { action: 'refresh', item: live, notices: stale },
    ];
    for (const { action, item: replay, notices } of actionReads) {
      attention.items = replay ? [replay] : [];
      notifications = notices;
      view.refresh();
      for (const tab of ['All', /^Needs you/, /^Snoozed/] as const) {
        fireEvent.click(screen.getByRole('tab', { name: tab }));
        expect
          .soft(screen.queryAllByText('Matrix request'), action)
          .toHaveLength(0);
        expect
          .soft(screen.queryAllByText('Matrix stored request'), action)
          .toHaveLength(0);
        expect
          .soft(
            screen.queryAllByRole('button', {
              name: /^(Allow once|Allow|Deny|Approve|Reject|Accept exception…|Wake now|Send answer)$/,
            }),
            action,
          )
          .toHaveLength(0);
      }
    }
    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
    expect(screen.getAllByText('Finished the report').length).toBeGreaterThan(
      0,
    );
  },
);

test('a cold live approval link focuses its visible row when startup releases focus', () => {
  startupActive = true;
  attention.items = [snoozedApproval, approval('live')];
  previews = [{ id: 'attention-snooze', enabled: true }];
  window.history.replaceState(
    {},
    '',
    '/inbox?tab=snoozed&approval=live&q=unrelated',
  );

  mount();
  const row = screen.getByTestId('attention-item');
  expect(row.textContent).toContain('Build approval live');
  expect(
    screen.getByRole('tab', { name: 'All' }).getAttribute('aria-selected'),
  ).toBe('true');
  expect.soft(document.activeElement).not.toBe(row);

  startupActive = false;
  act(() => finishStartup?.());
  expect(document.activeElement).toBe(row);
});

test('only a visible authorized request can receive focus', () => {
  attention.items = [approval('one', 'alpha')];
  window.history.replaceState({}, '', '/inbox?q=missing&approval=one');
  const view = mount();
  expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
  act(() => {
    window.history.replaceState({}, '', '/inbox?q=missing&approval=unknown');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(screen.queryByText('Build approval one')).toBeNull();
  expect(
    screen.getByText('That approval request is no longer available.'),
  ).toBeTruthy();
  expect(genericAction).not.toHaveBeenCalled();
  act(() => {
    window.history.replaceState({}, '', '/inbox?q=missing&approval=one');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
  view.unmount();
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
    const link = `/notifications?q=missing&approval=one&openedNotification=one&station=${station}`;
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
      attention.items = [approval('one')];
      const view = mount();
      expect(screen.queryByText('Build approval one')).toBeNull();
      expect(window.location.search).toBe('?q=missing');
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
          { ...approval('one'), title: 'Remote build approval' },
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

test('Mark all done holds shown updates behind one Undo and leaves requests alone', async () => {
  attention.items = [failed(), approval('one')];
  notifications = [
    stored(),
    stored({
      id: 'orphan',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Orphaned approval',
      completionRevision: undefined,
      actions: [{ id: 'accept', label: 'Allow once' }],
    }),
  ];
  mount();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  expect(screen.queryByText('Nightly build')).toBeNull();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.getByText('Orphaned approval')).toBeTruthy();
  expect(complete).not.toHaveBeenCalled();
  const offer = toastStore
    .getSnapshot()
    .find((toast) => toast.message === '2 updates marked done');
  expect(offer?.actions).toHaveLength(1);
  if (!offer) throw new Error('Missing undo offer');
  await act(async () => toastStore.runAction(offer.id, 0));
  expect(screen.getByText('Nightly build')).toBeTruthy();
  expect(screen.getByText('Finished the report')).toBeTruthy();
  expect(complete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  await settleUndo();
  expect(complete.mock.calls.map(([target]) => target)).toEqual([
    { kind: 'attention', id: 'session-failed:nightly', version: time },
    { kind: 'notification', id: 'finished', revision: 3 },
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
  expect(screen.getByRole('tab', { name: /^Needs you\s*0$/ })).toBeTruthy();
  principal = 'member';
  notifications = [];
  attention = { items: [], pendingCount: 0, needsYouCount: 0 };
  view.refresh();
  await settleUndo();
  expect(complete).not.toHaveBeenCalled();
});

test('a partial completion reports the number actually saved and refreshes both reads', async () => {
  attention.items = [failed()];
  notifications = [stored()];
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
  fireEvent.click(screen.getByRole('button', { name: 'Mark all done' }));
  await settleUndo();
  expect(complete).toHaveBeenNthCalledWith(
    2,
    { kind: 'notification', id: 'mirror', revision: 3 },
    expect.objectContaining({ authorityKey: 'operator' }),
  );
  await waitFor(() =>
    expect(toastStore.getSnapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Couldn't mark a related notification done.",
          metadata: expect.objectContaining({
            detail: '1 of 1 updates saved.',
          }),
        }),
      ]),
    ),
  );
  expect(toastStore.getSnapshot().map((toast) => toast.message)).not.toContain(
    "Couldn't mark all updates done.",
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
      viewerMayChange: true,
    },
  ];
  sendFeedback.mockRejectedValueOnce(
    new Error('Feedback is temporarily unavailable.'),
  );
  mount();
  const updates = screen.getByRole('region', { name: 'Updates · 1' });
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
  'Updates omit %s requests and keep unresolved requests and actioned scheduler links',
  (status) => {
    const categories = [
      'approval',
      'approval-request',
      'device-pairing',
      'pairing-request',
      'tool-request',
      'needs_input',
    ];
    notifications = [
      ...categories.map((category) =>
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
        category: 'approval-request',
        title: 'Review the pending change',
      }),
      stored({
        source: 'scheduler',
        category: 'job-failure',
        title: 'Nightly checks failed',
        status: 'actioned',
        actions: [{ id: 'view-scheduler', label: 'View Automations' }],
      }),
    ];
    mount();
    const updates = within(screen.getByRole('region', { name: /^Updates/ }));
    expect(updates.getByText('Review the pending change')).toBeTruthy();
    expect(updates.getByText('Nightly checks failed')).toBeTruthy();
    expect(
      updates
        .getByRole('link', { name: 'Open Automations' })
        .getAttribute('href'),
    ).toBe('/automations');
    expect(updates.queryAllByText(/^Settled /)).toHaveLength(0);
  },
);

test.each(
  settledStatuses.flatMap((status) =>
    ['all', 'needs-you', 'snoozed'].flatMap((tab) =>
      [false, true].map((partial) => ({ status, tab, partial })),
    ),
  ),
)(
  'a link to a $status approval reports unavailability on $tab during a partial read ($partial)',
  ({ status, tab, partial }) => {
    previews = [{ id: 'attention-snooze', enabled: true }];
    window.history.replaceState({}, '', `/inbox?approval=settled&tab=${tab}`);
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
    if (partial)
      expect(screen.getByRole('alert').textContent).toContain(
        'alpha (Review sessions unreadable)',
      );
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText('Review the completed change')).toBeNull();
    expect(
      screen.getByText('That approval request is no longer available.'),
    ).toBeTruthy();
  },
);

test('a settled approval link withholds a still-projected matching request', () => {
  window.history.replaceState({}, '', '/inbox?approval=settled');
  attention.items = [approval('settled')];
  notifications = [
    stored({
      id: 'settled',
      source: 'approval-inbox',
      category: 'approval-request',
      status: 'expired',
      title: 'Review the completed change',
    }),
  ];
  mount();
  expect(screen.queryByText('Build approval settled')).toBeNull();
  expect(
    screen.getByText('That approval request is no longer available.'),
  ).toBeTruthy();
});

test('the explained failure and the redacted scheduler notice offer their own steps', () => {
  allowedSignIn = true;
  attention.items = [
    failed('nightly', {
      engine: 'codex',
      failureCode: 'engine-sign-in-required',
      body: 'Engine sign-in required.',
    }),
  ];
  notifications = [
    stored({
      source: 'scheduler',
      category: 'job-failure',
      title: 'An automation failed',
      actions: [{ id: 'view-scheduler', label: 'View Automations' }],
    }),
  ];
  mount();
  expect(screen.getByText("Codex isn't signed in.")).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'Sign in to Codex' }).getAttribute('href'),
  ).toBe('/customize/engines/codex');
  expect(screen.getByText('An automation failed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open Automations' }));
  expect(genericAction).toHaveBeenCalledWith(
    {
      actionId: 'view-scheduler',
      id: 'finished',
      requestScope: expect.objectContaining({ authorityKey: 'operator' }),
    },
    expect.anything(),
  );
});

test('marking one chat failure done leaves two scheduler runs and the fatigue notice', async () => {
  attention.items = [failed('shared')];
  notifications = ['first-run', 'second-run', 'fatigue'].map((id) =>
    stored({
      id,
      source: 'scheduler',
      category: 'job-failure',
      title: 'An automation failed',
      actions: [{ id: 'view-scheduler', label: 'View Automations' }],
      metadata: { link: '/automations' },
    }),
  );
  mount();
  expect(screen.getAllByText('An automation failed')).toHaveLength(3);
  const failedRow = screen
    .getByText('Nightly build')
    .closest<HTMLElement>('.notification-history__row');
  expect(failedRow).not.toBeNull();
  fireEvent.click(
    within(failedRow!).getByRole('button', { name: 'More actions' }),
  );
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
  await settleUndo();
  expect(complete).toHaveBeenCalledExactlyOnceWith(
    { kind: 'attention', id: 'session-failed:shared', version: time },
    expect.objectContaining({ authorityKey: 'operator' }),
  );
  expect(screen.getAllByText('An automation failed')).toHaveLength(3);
});

test('a session reader without sign-in authority can open the chat', () => {
  attention.items = [
    failed('nightly', {
      engine: 'codex',
      failureCode: 'engine-sign-in-required',
    }),
  ];
  mount();
  expect(screen.queryByRole('link', { name: 'Sign in to Codex' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
});

test('a failed read keeps the settings action and retries the scoped queries', () => {
  noticeError = new TypeError('Failed to fetch');
  noticesReadable = false;
  const view = mount();
  expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  expect(
    screen.getByRole('button', { name: 'Notification settings' }),
  ).toBeTruthy();
  expect(
    screen.queryByText(
      'Approvals, questions, and finished or failed work land here.',
    ),
  ).toBeNull();
  expect(screen.queryByText('Nothing needs you')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Updates · 0' })).toBeNull();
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
    expect(screen.queryByRole('region', { name: 'Updates · 0' })).toBeNull();
    if (readable) expect(screen.getByText('Build approval alpha')).toBeTruthy();
  },
);

test('an Inbox with decisions alone omits the Updates section', () => {
  attention.items = [approval('one')];
  mount();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.queryByRole('region', { name: /Updates/ })).toBeNull();
});
