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
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { foregroundMessageReceiptEnvelope } from '../../../tests/helpers/execution-receipt';
import { getLegacyPathRedirect } from '../app-shell/routing';
import { inboxUpdates } from '../components/notifications/inbox-updates';
import NotificationHistory from '../components/notifications/NotificationHistory';
import {
  resetUndoableActionsForTest,
  undoLatestAction,
} from '../components/undo/undoable-actions';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import { openNotificationTarget } from '../lib/notification-open-runtime';
import {
  getNotificationOpenNotice,
  holdColdNotificationLink,
  installNotificationOpener,
  setNotificationOpenNotice,
} from '../lib/notificationStationOpen';
import { NotificationsPage } from '../pages/NotificationsPage';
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
let personFeed: Notification[] = [];
const markPersonRead = vi.fn(async () => 'read');
let previews: { id: string; enabled: boolean }[];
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
    }),
    useNotificationsQuery: () => ({
      data: noticesReadable ? notifications : undefined,
      error: noticeError,
      isLoading: noticesLoading,
    }),
    useFeaturePreviewsQuery: () => ({ data: previews }),
    useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
    useDevicePresentation: () => undefined,
    usePersonNotificationsQuery: () => ({ data: personFeed, isSuccess: true }),
    useMarkPersonNotificationReadMutation: () => ({
      mutateAsync: markPersonRead,
    }),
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
  const page = (bellOpen = withBell) => (
    <QueryClientProvider client={query}>
      <NotificationsPage />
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
  const view = render(page());
  return {
    ...view,
    refresh: () => view.rerender(page()),
    completeAttentionRead: (result: AttentionProjection) => {
      attention = result;
      query.setQueryData(['attention', base, principal], result);
      view.rerender(page());
    },
    setBell: (open: boolean) => view.rerender(page(open)),
    invalidate,
  };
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
  personFeed = [];
  markPersonRead.mockClear();
  previews = [];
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
  expect(screen.queryByRole('button', { name: 'Work map' })).toBeNull();
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
  expect(
    screen.getByText(
      'Approvals, questions, and finished or failed work land here.',
    ),
  ).toBeTruthy();
});

test('private follow-ups no longer change an empty Inbox', () => {
  previews = [{ id: 'work-follow-up', enabled: true }];
  mount();
  expect(screen.getByText('Nothing needs you')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Work map' })).toBeNull();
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
  // The typed query reaches the URL once typing pauses.
  await waitFor(() =>
    expect(window.location.search).toBe('?project=alpha&q=Build+approval'),
  );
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

describe('a typed query and the URL', () => {
  beforeEach(() => {
    attention = {
      items: [approval('one', 'alpha'), approval('two', 'beta')],
      pendingCount: 2,
      needsYouCount: 2,
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function typeQuery(text: string) {
    const search = screen.getByRole('searchbox');
    for (let end = 1; end <= text.length; end++)
      fireEvent.change(search, { target: { value: text.slice(0, end) } });
  }

  test('filters on every key and writes the URL once typing pauses', () => {
    vi.useFakeTimers();
    const replaceState = vi.spyOn(window.history, 'replaceState');
    mount();

    typeQuery('one');
    expect(screen.getByText('Build approval one')).toBeTruthy();
    expect(screen.queryByText('Build approval two')).toBeNull();
    typeQuery('one-x');
    expect(screen.queryByText('Build approval one')).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(300));
    expect(replaceState).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(window.location.search).get('q')).toBe('one-x');
  });

  test('a refused URL write leaves the filter working', () => {
    vi.useFakeTimers();
    vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
      throw new DOMException(
        'Attempt to use history.replaceState() more than 100 times per 10 seconds',
        'SecurityError',
      );
    });
    mount();

    typeQuery('one');
    act(() => vi.advanceTimersByTime(300));
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'two' },
    });

    expect(screen.getByRole('searchbox')).toHaveProperty('value', 'two');
    expect(screen.getByText('Build approval two')).toBeTruthy();
    expect(screen.queryByText('Build approval one')).toBeNull();
  });

  test('leaving the page writes the pending query to its own entry only', () => {
    vi.useFakeTimers();
    const view = mount();
    typeQuery('one');
    view.unmount();
    expect(new URLSearchParams(window.location.search).get('q')).toBe('one');

    window.history.replaceState({}, '', '/inbox');
    const again = mount();
    typeQuery('two');
    window.history.pushState({}, '', '/settings');
    again.unmount();
    expect(window.location.pathname).toBe('/settings');
    expect(window.location.search).toBe('');
  });

  test('a history navigation replaces a pending query', () => {
    vi.useFakeTimers();
    mount();
    typeQuery('one');
    act(() => {
      window.history.pushState({}, '', '/inbox?q=two');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    act(() => vi.advanceTimersByTime(300));

    expect(new URLSearchParams(window.location.search).get('q')).toBe('two');
    expect(screen.getByRole('searchbox')).toHaveProperty('value', 'two');
  });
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
  'a linked snoozed row waits for Attention with Updates failed: %s',
  (failedUpdates) => {
    window.history.replaceState({}, '', '/inbox?approval=paused');
    previews = [{ id: 'attention-snooze', enabled: true }];
    attentionLoading = true;
    if (failedUpdates) {
      noticesReadable = false;
      noticeError = new Error('Could not read updates.');
    }
    const view = mount();
    expect(screen.queryByText('Build approval paused')).toBeNull();
    attentionLoading = false;
    attention = { items: [snoozedApproval], pendingCount: 0 };
    view.refresh();
    expect(
      screen
        .getByRole('tab', { name: /Snoozed/ })
        .getAttribute('aria-selected'),
    ).toBe('true');
    const row = screen.getByText('Build approval paused').closest('li')!;
    expect(document.activeElement).toBe(row);
    expect(within(row).getByRole('button', { name: 'Wake now' })).toBeTruthy();
    if (failedUpdates)
      expect(screen.getByText("Couldn't load the inbox")).toBeTruthy();
  },
);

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
  'a linked snoozed request follows attention alone when %s refreshes first',
  (first) => {
    previews = [{ id: 'attention-snooze', enabled: true }];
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
      expect(
        screen
          .getByRole('tab', { name: /Snoozed/ })
          .getAttribute('aria-selected'),
      ).toBe('true');
      expect(screen.queryByText('Stored paused approval')).toBeNull();
      expect(Boolean(screen.queryByRole('button', { name: 'Wake now' }))).toBe(
        listed,
      );
      expect(
        Boolean(
          screen.queryByText('That approval request is no longer available.'),
        ),
      ).toBe(!listed);
    };
    refresh(first);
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

test('clearing resolved activity leaves Wake now governed by the attention projection', async () => {
  const writes = matrixServer();
  previews = [{ id: 'attention-snooze', enabled: true }];
  attention.items = [snoozedApproval];
  notifications = [{ ...snoozedApprovalCopy, status: 'expired' }, stored()];
  window.history.replaceState({}, '', '/inbox?tab=snoozed&approval=paused');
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
test('an accepted exact approval recovers with controls and its link after omission and return', async () => {
  matrixServer();
  const row = { ...approval('paused'), requestReference: lifecycleReference };
  notifications = [{ ...lifecycleMirror, id: 'paused' }];
  attention = { ...attention, items: [row] };
  window.history.replaceState({}, '', '/inbox?approval=paused');
  const view = mount(true);
  const page = within(
    document.querySelector('.notifications-page') as HTMLElement,
  );
  const bell = within(
    document.querySelector('.notification-history') as HTMLElement,
  );
  const unavailable = 'That approval request is no longer available.';

  fireEvent.click(await page.findByRole('button', { name: 'Approve once' }));
  await bell.findByText('Allowed once.');
  view.completeAttentionRead({ ...attention, items: [] });
  expect(page.getByText(unavailable)).toBeTruthy();
  expect(bell.getByText('Allowed once.')).toBeTruthy();

  attention = { ...attention, items: [row] };
  view.refresh();
  expect(page.queryByText(unavailable)).toBeNull();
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
  const page = within(
    document.querySelector('.notifications-page') as HTMLElement,
  );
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
  previews = [{ id: 'attention-snooze', enabled: true }];
  const row = { ...approval('paused'), requestReference: lifecycleReference };
  attention = { items: [row], pendingCount: 1 };
  const view = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Approve once' }));
  await screen.findByText('Allowed once.');
  view.completeAttentionRead({
    items: [{ ...row, snoozedUntil: later }],
    pendingCount: 0,
  });
  fireEvent.click(screen.getByRole('tab', { name: /^Snoozed/ }));
  const snoozed = within(screen.getByRole('region', { name: 'Snoozed · 1' }));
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
  expect(
    await screen.findAllByRole('button', { name: 'Approve once' }),
  ).toHaveLength(2);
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
  view.refresh();
  expect(
    screen.getByText('That approval request is no longer available.'),
  ).toBeTruthy();

  const opening = { ...lifecycleReference, requestEventId: 'reopened-event' };
  matrixServer(undefined, opening);
  attention.items = [
    {
      ...row,
      requestInstanceId: 'event:reopened-event',
      requestReference: opening,
    },
  ];
  view.refresh();
  expect(
    await screen.findAllByRole('button', { name: 'Approve once' }),
  ).toHaveLength(2);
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
          return reply({
            state: 'open',
            reference: requestReference,
            requestType: 'approval',
            allowedDecisions: approvalDecisions({ onceLabel: 'Approve once' }),
            provider: 'codex',
            title: 'Inspect report',
            decisionBody: 'cat reports/weekly.txt',
            openedAt: time,
            canRespond: true,
            answerability: { answerable: true },
          });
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
      previews = [{ id: 'attention-snooze', enabled: true }];
      const view = mount(true);
      const page = within(
        document.querySelector('.notifications-page') as HTMLElement,
      );
      const bell = () =>
        within(document.querySelector('.notification-history') as HTMLElement);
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
      fireEvent.click(page.getByRole('tab', { name: /^Snoozed/ }));
      expect(page.getByRole('button', { name: 'Wake now' })).toBeTruthy();
      expect(bell().queryByTestId('attention-item')).toBeNull();
      snapshot();
      attention = { items: [live], pendingCount: 1, needsYouCount: 1 };
      view.refresh();
      fireEvent.click(page.getByRole('tab', { name: 'All' }));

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
    const page = within(
      document.querySelector('.notifications-page') as HTMLElement,
    );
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

test('an accepted pairing decision reaches the bell after the page card unmounts', async () => {
  let accept!: () => void;
  const hold = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const writes = matrixServer(hold);
  previews = [{ id: 'attention-snooze', enabled: true }];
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
  const page = within(
    document.querySelector('.notifications-page') as HTMLElement,
  );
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
  fireEvent.click(page.getByRole('tab', { name: /^Snoozed/ }));
  expect(page.queryByRole('button', { name: 'Review' })).toBeNull();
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
        {show && <NotificationsPage />}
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
      {show && <NotificationsPage />}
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
      category: 'approval',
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
  expect(screen.getByRole('heading', { name: 'Needs you · 1' })).toBeTruthy();
  expect(complete).not.toHaveBeenCalled();
  const offer = toastStore
    .getSnapshot()
    .find((toast) => toast.message === 'Marking 2 updates done…');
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
  expect(screen.getByRole('tab', { name: 'Needs you' })).toBeTruthy();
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
  'page and reopened bell omit %s request notices and keep passive live links and scheduler actions',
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
      stored({
        source: 'scheduler',
        category: 'job-failure',
        title: 'Nightly checks failed',
        status: 'actioned',
        actions: [{ id: 'view-scheduler', label: 'View Automations' }],
      }),
    ];
    const view = mount(true);
    view.setBell(false);
    view.setBell(true);
    const bell = within(
      document.querySelector('.notification-history') as HTMLElement,
    );
    expect(bell.getByText('Review the pending change')).toBeTruthy();
    expect(bell.queryAllByText(/^Settled /)).toHaveLength(0);
    const page = within(
      document.querySelector('.notifications-page') as HTMLElement,
    );
    const updates = within(page.getByRole('region', { name: /^Updates/ }));
    expect(updates.getByText('Review the pending change')).toBeTruthy();
    expect(
      updates.getByRole('link', { name: 'Open chat' }).getAttribute('href'),
    ).toContain('pending-chat');
    expect(updates.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(updates.getByText('Nightly checks failed')).toBeTruthy();
    expect(
      updates
        .getByRole('link', { name: 'View automations' })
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
    expect(screen.queryByRole('button', { name: 'Approve once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText('Review the completed change')).toBeNull();
    expect(
      screen.getByText('That approval request is no longer available.'),
    ).toBeTruthy();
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
  expect(screen.getByRole('button', { name: 'Sign in to Codex' })).toBeTruthy();
  expect(screen.getByText('An automation failed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'View automations' }));
  expect(genericAction).toHaveBeenCalledWith(
    {
      actionId: 'view-scheduler',
      id: 'finished',
      requestScope: expect.objectContaining({ authorityKey: 'operator' }),
    },
    expect.anything(),
  );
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
  const needsYou = within(screen.getByRole('region', { name: /^Needs you/ }));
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
  const needsYou = within(screen.getByRole('region', { name: /^Needs you/ }));
  expect(needsYou.getByText('Ferry times')).toBeTruthy();
  expect(needsYou.getByText('Which pier should the page name?')).toBeTruthy();
  expect(
    needsYou.getByRole('link', { name: 'Answer' }).getAttribute('href'),
  ).toBe(openHref);
  expect(needsYou.queryByRole('button', { name: /Mark done/ })).toBeNull();
});

test('a failure Station names for this reader opens its own automation', () => {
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
  expect(screen.getByText('Opening hours note')).toBeTruthy();
  expect(screen.getByText('The model is overloaded.')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: 'View automation' }).getAttribute('href'),
  ).toBe('/automations?job=opening-hours&run=run-1');
});

test('a named automation failure stands where its time puts it, an unnamed one last', () => {
  const at = (id: string, minute: string, link?: string) =>
    stored({
      id,
      updatedAt: `2026-12-24T00:${minute}:00Z`,
      ...(link ? { source: 'scheduler', metadata: { link } } : {}),
    });
  expect(
    inboxUpdates(
      [],
      [
        at('older-chat', '01'),
        at('unnamed', '03', '/automations'),
        at('named', '02', '/automations?job=opening-hours&run=run-1'),
      ],
      new Set(),
    ).map(({ id }) => id),
  ).toEqual(['named', 'older-chat', 'unnamed']);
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
      title: 'Failure in ' + threadId,
      category: 'turn-failed',
      metadata: { threadId },
    }),
  );
  mount();
  expect(screen.getByText(/^Resets /)).toBeTruthy();
  expect(screen.getByText('Failure in other')).toBeTruthy();
  expect(screen.queryByText('Failure in previous')).toBeNull();
  expect(screen.queryByText('Failure in nightly')).toBeNull();
  const row = screen
    .getByText('Failed 2 times in this chat')
    .closest<HTMLElement>('.notification-history__row');
  fireEvent.click(within(row!).getByRole('button', { name: 'More actions' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark done' }));
  await settleUndo();
  expect(complete.mock.calls.map(([target]) => target.id).sort()).toEqual([
    'nightly',
    'previous',
    'session-failed:nightly',
  ]);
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
    { keepalive: true },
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
  expect(screen.queryByRole('button', { name: 'Sign in to Codex' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open chat' })).toBeTruthy();
});

test('pending Updates leaves the readable page and bell requests visible', () => {
  attention.items = [approval('one')];
  noticesLoading = true;
  noticesReadable = false;
  mount(true);
  const page = within(
    document.querySelector('.notifications-page') as HTMLElement,
  );
  const bell = within(
    document.querySelector('.notification-history') as HTMLElement,
  );
  for (const surface of [page, bell]) {
    expect(surface.getByText('Build approval one')).toBeTruthy();
    expect(surface.getByLabelText('Loading inbox')).toBeTruthy();
    expect(surface.queryByText('Nothing needs you')).toBeNull();
  }
});

test('a failed read over rows already shown is a notice, and moves nothing', () => {
  attention.items = [approval('one')];
  noticeError = new TypeError('Failed to fetch');
  noticesReadable = false;
  const view = mount();
  expect(screen.getByText('Build approval one')).toBeTruthy();
  expect(screen.queryByText("Couldn't load the inbox")).toBeNull();
  const notice = screen
    .getByText(
      "Can't reach Station. This list updates by itself when it's back.",
    )
    .closest('.attached-notice');
  expect(notice?.classList.contains('attached-notice--over')).toBe(true);
  fireEvent.click(
    within(notice as HTMLElement).getByRole('button', { name: 'Try now' }),
  );
  expect(view.invalidate).toHaveBeenCalled();
  noticeError = undefined;
  noticesReadable = true;
  view.refresh();
  expect(
    screen.queryByText(
      "Can't reach Station. This list updates by itself when it's back.",
    ),
  ).toBeNull();
});

test('work a restart cut off is named, and offers Continue and Mark done', async () => {
  attention.items = [
    {
      id: 'needs_input:cut-off',
      kind: 'needs_input',
      title: 'Check the contact pages',
      body: 'Interrupted when Station restarted.',
      createdAt: time,
      updatedAt: time,
      openHref: '/?chat=cut-off&dock=open',
      source: { threadId: 'cut-off' },
      interrupted: { conversationId: 'cut-off' },
    },
    approval('one'),
  ];
  mount();
  const row = screen
    .getByText('Check the contact pages')
    .closest<HTMLElement>('[data-testid="attention-item"]')!;
  expect(within(row).getByText('Interrupted')).toBeTruthy();
  expect(within(row).queryByText('Needs input')).toBeNull();
  expect(
    within(row).queryByText('Open the session to answer this request.'),
  ).toBeNull();
  expect(
    within(row)
      .getByRole('link', { name: 'Continue in chat' })
      .getAttribute('href'),
  ).toBe('/?chat=cut-off&dock=open');
  fireEvent.click(within(row).getByRole('button', { name: 'More actions' }));
  expect(
    await screen.findByRole('menuitem', { name: 'Mark done' }),
  ).toBeTruthy();
  // A real request still offers no way out but its answer.
  const request = screen
    .getByText('Build approval one')
    .closest<HTMLElement>('[data-testid="attention-item"]')!;
  expect(
    within(request).queryByRole('button', { name: 'More actions' }),
  ).toBeNull();
});

test('a request answered from the keyboard hands focus to the next one', async () => {
  attention.items = [approval('one'), approval('two')];
  const view = mount();
  const row = (name: string) =>
    screen
      .getByText(name)
      .closest<HTMLElement>('[data-testid="attention-item"]')!;
  const control = (name: string) =>
    row(name).querySelector<HTMLElement>('button:not(:disabled), a[href]')!;
  control('Build approval one').focus();
  expect(row('Build approval one').contains(document.activeElement)).toBe(true);
  attention = { items: [approval('two')], pendingCount: 1 };
  view.refresh();
  expect(screen.queryByText('Build approval one')).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(control('Build approval two')),
  );
});

test('Mark done by keyboard moves on to the next row, and is not echoed as a message', async () => {
  notifications = [
    stored({ id: 'first', title: 'First report' }),
    stored({ id: 'second', title: 'Second report' }),
  ];
  mount();
  const menus = () => screen.getAllByRole('button', { name: 'More actions' });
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

test.each([
  { inbox: 'empty', key: '{Enter}' },
  { inbox: 'non-empty', key: ' ' },
  { inbox: 'split', key: '{Enter}' },
])(
  'an unread mention opens from the keyboard in a $inbox inbox and hides the full Inbox empty state',
  async ({ inbox, key }) => {
    const id = 'c1000000-0000-4000-8000-000000000001';
    const messageId = 'a1000000-0000-4000-8000-000000000009';
    const path = `/projects/room-live?section=room&message=${messageId}`;
    const at = '2026-11-15T12:00:00.000Z';
    personFeed = [
      {
        id,
        source: 'project-room',
        category: 'room-mention',
        title: 'Lin mentioned you in #general',
        body: '@Ada the pricing copy is ready.',
        priority: 'normal',
        status: 'delivered',
        scheduledAt: null,
        deliveredAt: at,
        metadata: {
          projectSlug: 'room-live',
          messageId,
          envelope: {
            v: 1,
            source: { kind: 'system', subsystem: 'project-room' },
            audience: {
              kind: 'principal',
              principalId: 'human:local:ada',
              projectId: 'project-room-live',
            },
            urgency: 'attention',
            target: { kind: 'path', path },
            interrupt: 'default',
          },
        },
        createdAt: at,
        updatedAt: at,
      } as Notification,
    ];
    if (inbox === 'non-empty')
      notifications = [
        {
          id: 'activity-1',
          source: 'scheduler',
          category: 'turn-completed',
          title: 'Your agent finished',
          priority: 'normal',
          status: 'delivered',
          scheduledAt: null,
          deliveredAt: at,
          createdAt: at,
          updatedAt: at,
        } as Notification,
      ];
    const open = vi
      .spyOn(navigationStore, 'navigate')
      .mockImplementation(() => {});
    try {
      if (inbox === 'split') {
        previews = [{ id: 'notification-inbox', enabled: true }];
        mount();
        fireEvent.click(
          screen.getByRole('tab', { name: 'For you, needs attention' }),
        );
        expect(markPersonRead).not.toHaveBeenCalled();
        expect(
          screen.getByText('@Ada the pricing copy is ready.'),
        ).toBeTruthy();
        screen.getByRole('button', { name: 'Open in room' }).focus();
      } else {
        mount();
        const forYou = screen.getByRole('region', { name: 'For you' });
        const row = within(forYou).getByRole('button', {
          name: /Lin mentioned you in #general, unread/,
        });
        expect(
          screen.queryByText(
            'Approvals, questions, and finished or failed work land here.',
          ),
        ).toBeNull();
        row.focus();
      }
      await userEvent.keyboard(key);
      await waitFor(() =>
        expect(markPersonRead).toHaveBeenCalledWith(
          expect.objectContaining({ id }),
        ),
      );
      expect(open).toHaveBeenCalledWith(path);
    } finally {
      previews = [];
      open.mockRestore();
    }
  },
);
test.each(['one list', 'split'])(
  'somebody who joined with an invitation shows to the owner and opens people and access (%s)',
  async (layout) => {
    const id = 'c1000000-0000-4000-8000-000000000002';
    const path = '/projects/atlas/settings?section=people';
    const at = '2026-12-24T12:00:00.000Z';
    personFeed = [
      {
        id,
        source: 'project-membership',
        category: 'member-joined',
        title: 'Maya joined Atlas',
        body: 'With an invitation link you sent.',
        priority: 'normal',
        status: 'delivered',
        scheduledAt: null,
        deliveredAt: at,
        metadata: {
          projectSlug: 'atlas',
          envelope: {
            v: 1,
            source: { kind: 'system', subsystem: 'project-membership' },
            audience: {
              kind: 'principal',
              principalId: 'human:local:owner',
              projectId: 'project-atlas',
            },
            urgency: 'info',
            target: { kind: 'path', path },
            interrupt: 'silent',
          },
        },
        createdAt: at,
        updatedAt: at,
      } as Notification,
    ];
    const open = vi
      .spyOn(navigationStore, 'navigate')
      .mockImplementation(() => {});
    try {
      if (layout === 'split') {
        previews = [{ id: 'notification-inbox', enabled: true }];
        mount();
        fireEvent.click(
          screen.getByRole('tab', { name: 'For you, needs attention' }),
        );
        expect(
          screen.getByText('With an invitation link you sent.'),
        ).toBeTruthy();
        fireEvent.click(
          screen.getByRole('button', { name: 'Open people and access' }),
        );
      } else {
        mount();
        fireEvent.click(
          within(screen.getByRole('region', { name: 'For you' })).getByRole(
            'button',
            { name: /Maya joined Atlas, unread/ },
          ),
        );
      }
      expect(open).toHaveBeenCalledWith(path);
      await waitFor(() =>
        expect(markPersonRead).toHaveBeenCalledWith(
          expect.objectContaining({ id }),
        ),
      );
    } finally {
      previews = [];
      open.mockRestore();
    }
  },
);
describe('Notification inbox preview', () => {
  beforeEach(() => {
    previews = [{ id: 'notification-inbox', enabled: true }];
    attention = {
      pendingCount: 2,
      items: [
        { ...failed('one', { title: 'Build failed' }), projectSlug: 'store' },
        { ...failed('two', { title: 'Tests failed' }), projectSlug: 'web' },
      ],
    };
    notifications = [
      {
        id: 'notice',
        source: 'scheduler',
        category: 'info',
        title: 'Release ready',
        priority: 'normal',
        status: 'delivered',
        createdAt: time,
        updatedAt: time,
        metadata: { projectSlug: 'store' },
      },
    ];
  });
  afterEach(() => {
    previews = [];
  });

  test('keeps the selected request on refresh, groups both feeds and restores the original page when disabled', () => {
    const view = mount();
    expect(
      screen.getByRole('tab', {
        name: /^Needs attention\s*2$/,
        selected: true,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Release ready' })).toBeNull();
    const detail = () =>
      within(screen.getByRole('region', { name: 'Notification details' }));
    expect(detail().getByText('Build failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tests failed' }));
    attention = {
      pendingCount: 3,
      items: [failed('new', { title: 'Deploy failed' }), ...attention.items],
    };
    view.refresh();
    expect(
      screen.getAllByRole('button', { name: /failed$/ })[0]?.textContent,
    ).toContain('Deploy failed');
    expect(detail().getByText('Tests failed')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: 'Group by Project' }));
    fireEvent.click(screen.getByRole('button', { name: 'web' }));
    expect(screen.queryByRole('button', { name: 'Tests failed' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Build failed' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Release ready' }));
    expect(detail().getByText('Release ready')).toBeTruthy();
    previews = [];
    view.refresh();
    expect(
      screen.queryByRole('tablist', { name: 'Notification views' }),
    ).toBeNull();
    expect(screen.getByRole('tablist', { name: 'Inbox views' })).toBeTruthy();
    expect(screen.getByText('Deploy failed')).toBeTruthy();
  });

  test('reports a reversed date range and restores requests after clearing filters', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    fireEvent.change(screen.getByLabelText('From'), {
      target: { value: '2026-12-09' },
    });
    fireEvent.change(screen.getByLabelText('To'), {
      target: { value: '2026-12-07' },
    });
    expect(
      screen.getByText('From date must be on or before To date.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Build failed' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(
      screen.queryByText('From date must be on or before To date.'),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Build failed' })).toBeTruthy();
  });

  test.each([
    ['wide', false],
    ['phone', true],
  ])(
    'the %s inbox detail snoozes the selected attention item only while Attention snooze is on',
    async (_, phone) => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: phone,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
      const writes = matrixServer();
      const view = mount();
      const detail = () =>
        within(screen.getByRole('region', { name: 'Notification details' }));
      const menu = () => detail().getByRole('button', { name: 'More actions' });
      const snoozeOption = { name: /^In 1 hour/ };

      fireEvent.click(screen.getByRole('button', { name: 'Tests failed' }));
      expect(detail().getByText('Tests failed')).toBeTruthy();
      fireEvent.click(menu());
      expect(screen.queryByRole('menuitem', snoozeOption)).toBeNull();
      expect(writes).toEqual([]);
      fireEvent.click(menu());

      previews = [...previews, { id: 'attention-snooze', enabled: true }];
      view.refresh();
      fireEvent.click(menu());
      fireEvent.click(screen.getByRole('menuitem', snoozeOption));

      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({
        method: 'POST',
        path: '/api/attention/session-failed%3Atwo/snooze',
      });
      expect(writes[0]?.body).toSatisfy(
        (body: unknown) =>
          body !== null &&
          typeof body === 'object' &&
          'until' in body &&
          typeof body.until === 'string' &&
          Date.parse(body.until) > Date.now(),
      );
    },
  );

  test('resolves a pairing link once and keeps a later choice when the target disappears', () => {
    window.history.replaceState({}, '', '/inbox?pairing=target');
    const view = mount();
    expect(screen.queryByTestId('attention-item')).toBeNull();
    const previous = attention;
    attention = {
      pendingCount: 3,
      items: [
        ...previous.items,
        {
          id: 'device-pairing:target',
          kind: 'device-pairing',
          title: 'Pair tablet',
          createdAt: time,
          updatedAt: time,
          deviceName: 'tablet',
          viewerCanDecide: true,
          openHref: '/connections',
          source: { requestId: 'target' },
        },
      ],
    };
    view.refresh();
    expect(screen.getByTestId('attention-item').textContent).toContain(
      'Pair tablet',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tests failed' }));
    attention = previous;
    view.refresh();
    expect(screen.getByTestId('attention-item').textContent).toContain(
      'Tests failed',
    );
  });

  test('a failed activity read keeps attention actionable and a missing link never selects another decision', () => {
    noticeError = new TypeError('Failed to fetch');
    window.history.replaceState({}, '', '/inbox?pairing=gone');
    const view = mount();
    expect(
      screen.getByText('That pairing request is no longer available.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('attention-item')).toBeNull();
    expect(screen.getByText("Couldn't load activity")).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'All' }));
    const search = screen.getByPlaceholderText('Search the inbox…');
    search.focus();
    fireEvent.change(search, { target: { value: 'unmatched' } });
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Build failed' }));
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    noticeError = undefined;
    view.refresh();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByText('Mark done'));
    expect(screen.queryByRole('button', { name: 'Build failed' })).toBeNull();
    expect(
      screen.getByRole('tab', { name: /^Needs attention\s*1$/ }),
    ).toBeTruthy();
    act(() => {
      expect(undoLatestAction()).toBe(true);
    });
    expect(screen.getByRole('button', { name: 'Build failed' })).toBeTruthy();
  });
});
