/**
 * @vitest-environment jsdom
 */

import {
  ConnectionStore,
  ConnectionsProvider,
} from '@kontourai/station-connect';
import type { AttentionProjection } from '@kontourai/station-contracts/attention';
import {
  actionsFromApprovalDecisions,
  type Notification,
} from '@kontourai/station-contracts/notification';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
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
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const clearActivity = vi.fn();
const dismiss = vi.fn();
const action = vi.fn();
const confirmPairing = vi.fn();
const denyPairing = vi.fn();
const sdkMocks = vi.hoisted(() => ({ acknowledgeAttentionItem: vi.fn() }));
const invalidateQueries = vi.fn();
let notifications: Notification[] = [];
let notificationsError: Error | null = null;
let attention: AttentionProjection = { items: [], pendingCount: 0 };
let sessions: OrchestrationSessionSummary[] = [];
// The person's own feed (#4799), at the SDK boundary.
let personFeed: Notification[] = [];
let personFeedPending = false;
let personFeedFailed = false;
let personFeedError: unknown = new TypeError('Failed to fetch');
const refetchPersonFeed = vi.fn();
let hostScope = true;
const markPersonRead = vi.fn(async () => 'read');

// Snooze is a Feature Preview; off unless a test turns it on.
let snoozePreviews: { id: string; enabled: boolean }[] = [];
const snoozeAttention = vi.fn();
const unsnoozeAttention = vi.fn();
const snoozeNotification = vi.fn();
let useRealUnsnooze = false;

import { undoLatestAction } from '../components/undo/UndoableActionShortcut';
import { resetUndoableActionsForTest } from '../components/undo/undoable-actions';
import { chooseRowAction } from './helpers/row-menu';

afterEach(() => resetUndoableActionsForTest());

/**
 * Mark done on the page holds its write behind the notice's Undo; closing
 * the notice (its window ends, or it is dismissed) is what commits it.
 */
async function commitMarkDone() {
  await act(async () => {
    for (const toast of toastStore.getSnapshot())
      if (toast.id.startsWith('undoable-')) toastStore.dismiss(toast.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  const sdk = await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    useNotificationsQuery: () => ({
      data: notifications,
      error: notificationsError,
      isLoading: false,
    }),
    useAttentionQuery: () => ({ data: attention, isLoading: false }),
    useDevicePresentation: () => undefined,
    useFeaturePreviewsQuery: () => ({ data: snoozePreviews }),
    // The page's Mark done writes through the plain function after its Undo
    // window; the row hooks write through the mutation below.
    dismissNotification: (id: string) => {
      dismiss(id);
      return Promise.resolve();
    },
    useSnoozeAttentionItemMutation: (apiBase?: string) => {
      const mutation = sdk.useSnoozeAttentionItemMutation(apiBase);
      return useRealUnsnooze
        ? mutation
        : { mutate: snoozeAttention, isPending: false };
    },
    useUnsnoozeAttentionItemMutation: (apiBase?: string) => {
      const mutation = sdk.useUnsnoozeAttentionItemMutation(apiBase);
      return useRealUnsnooze
        ? mutation
        : { mutate: unsnoozeAttention, isPending: false };
    },
    useSnoozeNotificationMutation: () => ({
      mutate: snoozeNotification,
      isPending: false,
    }),
    useOrchestrationSessionsQuery: () => ({ data: sessions, isSuccess: true }),
    useQueryClient: () => ({ invalidateQueries }),
    sendOrchestrationTurn: vi.fn(),
    useClearNotificationActivityMutation: () => ({
      mutate: clearActivity,
    }),
    useDismissNotificationMutation: () => ({
      isPending: false,
      mutate: dismiss,
    }),
    useNotificationActionMutation: () => ({
      isPending: false,
      mutate: action,
    }),
    DevicePairingRequestActionError: class extends Error {},
    StationStepUpRequiredError: sdk.StationStepUpRequiredError,
    useConfirmDevicePairingRequestMutation: () => ({
      isPending: false,
      error: null,
      mutate: confirmPairing,
    }),
    useSystemStatusForApiBaseQuery: () => ({ data: undefined }),
    useDenyDevicePairingRequestMutation: () => ({
      isPending: false,
      error: null,
      mutate: denyPairing,
    }),
    useAcknowledgeAttentionItemMutation: () => ({
      isPending: false,
      mutate: acknowledgeAttentionItem,
    }),
    acknowledgeAttentionItem: sdkMocks.acknowledgeAttentionItem,
    usePersonNotificationsQuery: () =>
      personFeedFailed
        ? {
            data: undefined,
            isError: true,
            error: personFeedError,
            isSuccess: false,
            isFetching: false,
            refetch: refetchPersonFeed,
          }
        : personFeedPending
          ? {
              data: undefined,
              isError: false,
              isSuccess: false,
              refetch: vi.fn(),
            }
          : {
              data: personFeed,
              isError: false,
              isSuccess: true,
              refetch: vi.fn(),
            },
    useMarkPersonNotificationReadMutation: () => ({
      mutateAsync: markPersonRead,
    }),
  };
});

const acknowledgeAttentionItem = sdkMocks.acknowledgeAttentionItem;

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
  useHostRequestAuthorityScope: () =>
    hostScope
      ? {
          apiBase: 'http://station.test',
          authorityKey: 'host',
          isCurrent: () => true,
        }
      : undefined,
}));

const navigate = vi.fn();
vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate }),
  useNavigationActions: () => ({ navigate }),
}));

import userEvent from '@testing-library/user-event';
import { APP_DESTINATION_REGISTRY } from '../app-shell/destination-registry';
import { navigationStore } from '../contexts/navigation-store';
import { toastStore } from '../contexts/ToastContext';
import { NotificationsPage } from '../pages/NotificationsPage';

function renderPage() {
  const client = new QueryClient();
  const connections = new ConnectionStore({ storageKey: 'notifications-test' });
  const page = () => (
    <QueryClientProvider client={client}>
      <ConnectionsProvider store={connections}>
        <NotificationsPage />
      </ConnectionsProvider>
    </QueryClientProvider>
  );
  const view = render(page());
  return {
    ...view,
    /**
     * Re-render against the current module-level fixtures, standing in for the
     * refetch a mutation's `invalidateQueries` triggers. A fresh element is
     * required: React bails out of a re-render handed the identical element.
     */
    refresh: () => view.rerender(page()),
  };
}

test('a dismissed app error remains readable in Notifications without replaying its action', () => {
  const retry = vi.fn();
  const id = toastStore.show(
    'Could not connect to this Station.',
    undefined,
    0,
    [{ label: 'Retry expired request', onClick: retry }],
    undefined,
    'error',
  );
  toastStore.dismiss(id);
  const view = renderPage();
  try {
    const history = screen.getByRole('region', { name: 'Recent app messages' });
    expect(
      within(history).getByText('Could not connect to this Station.'),
    ).toBeTruthy();
    expect(within(history).getByText('Error')).toBeTruthy();
    expect(
      within(history).queryByRole('button', { name: 'Retry expired request' }),
    ).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    toastStore.clearHistory();
  }
});

/**
 * The number the header bell renders, derived exactly as `HeaderActions` does
 * `attention.pendingCount` through the notifications surface's own `badge`
 * so these tests compare the page against the real badge derivation rather
 * than against a number restated in the test.
 */
function bellBadgeCount(): number | null {
  const destination = APP_DESTINATION_REGISTRY.get('notifications');
  if (!destination)
    throw new Error('Notifications destination is not registered');
  return (
    destination.badge?.({ attentionCount: attention.pendingCount })?.count ??
    null
  );
}

function attentionHeading(): string {
  const heading = screen.getByRole('heading', { name: /Needs attention/ });
  return (heading.textContent ?? '').replaceAll(/\s+/g, ' ').trim();
}

describe('NotificationsPage', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/notifications');
    notifications = [];
    notificationsError = null;
    attention = { items: [], pendingCount: 0 };
    sessions = [];
    personFeed = [];
    personFeedPending = false;
    personFeedFailed = false;
    personFeedError = new TypeError('Failed to fetch');
    refetchPersonFeed.mockClear();
    hostScope = true;
    markPersonRead.mockClear();
    clearActivity.mockReset();
    dismiss.mockReset();
    action.mockReset();
    confirmPairing.mockReset();
    denyPairing.mockReset();
    acknowledgeAttentionItem.mockReset();
    invalidateQueries.mockReset();
    navigate.mockReset();
  });

  test.each([
    ['published choices', approvalDecisions({})],
    ['only Open when choices are missing', undefined],
  ] as const)(
    'renders approval notifications with %s',
    (_name, allowedDecisions) => {
      attention = {
        pendingCount: 1,
        items: [
          {
            id: 'approval:notif-1',
            kind: 'approval',
            title: 'Approval needed',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            openHref: '/?surface=activity&session=thread-1',
            source: {
              notificationId: 'notif-1',
              notificationSource: 'approval-inbox',
            },
            allowedDecisions,
            actions: actionsFromApprovalDecisions(allowedDecisions),
          },
        ],
      };

      renderPage();

      expect(screen.getAllByText('Approval request').length).toBeGreaterThan(0);
      if (!allowedDecisions) {
        expect(screen.getByRole('link', { name: 'Open' })).toBeTruthy();
        for (const name of ['Allow once', 'Deny', 'Allow for this session']) {
          expect(screen.queryByRole('button', { name })).toBeNull();
        }
        return;
      }
      fireEvent.click(screen.getByText('Allow once'));
      expect(action).toHaveBeenCalledWith(
        { actionId: 'accept', id: 'notif-1' },
        { onSuccess: expect.any(Function) },
      );
    },
  );

  /*
   * #765 D5: an inbound pairing request used to file under passive Activity
   * with only Dismiss, while "Needs attention" claimed nothing needed you —
   * and approving was CLI-only. It is an attention item with the decision
   * on it now, and its mirror activity row is suppressed while pending.
   */
  test('a pending pairing request needs attention, with Approve/Deny, and no duplicate activity row', () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'device-pairing:pair-req-1',
          kind: 'device-pairing',
          title: 'A device is asking to pair',
          body: 'Test Phone is waiting for approval on this Station.',
          createdAt: timestamp,
          updatedAt: timestamp,
          deviceName: 'Test Phone',
          viewerCanDecide: true,
          openHref: '/connections',
          source: {
            requestId: 'pair-req-1',
            notificationId: 'pairing-notif-1',
          },
        },
      ],
    };
    notifications = [
      {
        id: 'pairing-notif-1',
        source: 'device-pairing',
        category: 'pairing-request',
        title: 'A device is asking to pair',
        priority: 'high',
        status: 'delivered',
        createdAt: timestamp,
        updatedAt: timestamp,
        metadata: { requestId: 'pair-req-1' },
      },
    ];

    renderPage();

    // Counted by the same badge derivation the header bell uses.
    expect(bellBadgeCount()).toBe(1);
    // Filed under Needs attention, not only Activity.
    const attentionSection = screen
      .getByRole('heading', { name: /Needs attention/ })
      .closest('section');
    if (!attentionSection) throw new Error('attention section not rendered');
    expect(
      within(attentionSection).getByText('A device is asking to pair'),
    ).toBeTruthy();
    // The item is one line; Review opens the decision in a dialog.
    expect(
      within(attentionSection).queryByRole('button', { name: 'Approve' }),
    ).toBeNull();
    fireEvent.click(
      within(attentionSection).getByRole('button', { name: 'Review' }),
    );
    const review = within(screen.getByRole('dialog', { name: /Test Phone/ }));
    const number = review.getByRole('textbox', {
      name: 'Number shown on the device',
    });
    expect((number as HTMLInputElement).value).toBe('');
    fireEvent.click(review.getByRole('button', { name: 'Approve' }));
    expect(confirmPairing).not.toHaveBeenCalled();
    expect(review.getByRole('alert').textContent).toBe('Type all six digits.');
    fireEvent.change(number, { target: { value: '482913' } });
    fireEvent.click(review.getByRole('button', { name: 'Approve' }));
    expect(confirmPairing).toHaveBeenCalledWith(
      { requestId: 'pair-req-1', scope: undefined, matchNumber: '482913' },
      expect.anything(),
    );
    fireEvent.click(review.getByRole('button', { name: 'Deny' }));
    expect(denyPairing).toHaveBeenCalledWith('pair-req-1', expect.anything());
    // The mirror notification does not double up in the activity list.
    expect(screen.getByText(/Showing 0 of 0 activity items/)).toBeTruthy();
  });

  test('a pairing deep link keeps the exact request visible through filters and focuses it without deciding', () => {
    window.history.replaceState(
      null,
      '',
      '/notifications?pairing=pair-target&q=unmatched',
    );
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 2,
      items: ['pair-other', 'pair-target'].map((requestId) => ({
        id: `device-pairing:${requestId}`,
        kind: 'device-pairing' as const,
        title: `Pair ${requestId}`,
        body: 'Waiting for approval',
        createdAt: timestamp,
        updatedAt: timestamp,
        deviceName: requestId,
        viewerCanDecide: true,
        openHref: '/connections',
        source: { requestId },
      })),
    };
    renderPage();
    const target = screen.getByText('Pair pair-target').closest('article');
    expect(target).toBe(document.activeElement);
    expect(screen.queryByText('Pair pair-other')).toBeNull();
    expect(confirmPairing).not.toHaveBeenCalled();
    expect(denyPairing).not.toHaveBeenCalled();
    if (!target) throw new Error('Target pairing card missing');
    fireEvent.click(within(target).getByRole('button', { name: 'Review' }));
    const review = within(screen.getByRole('dialog', { name: /pair-target/ }));
    fireEvent.change(
      review.getByRole('textbox', { name: 'Number shown on the device' }),
      { target: { value: '159284' } },
    );
    fireEvent.click(review.getByRole('button', { name: 'Approve' }));
    expect(confirmPairing).toHaveBeenCalledWith(
      { requestId: 'pair-target', scope: undefined, matchNumber: '159284' },
      expect.anything(),
    );
  });

  test('an unavailable pairing deep link reports its absence without deciding another request', () => {
    window.history.replaceState(
      null,
      '',
      '/notifications?pairing=expired-request',
    );
    renderPage();
    expect(
      screen.getByText('That pairing request is no longer available.'),
    ).toBeTruthy();
    expect(confirmPairing).not.toHaveBeenCalled();
    expect(denyPairing).not.toHaveBeenCalled();
  });

  test('a resolved pairing request leaves Needs attention empty and its record in activity', () => {
    const timestamp = new Date().toISOString();
    attention = { pendingCount: 0, items: [] };
    notifications = [
      {
        id: 'pairing-notif-1',
        source: 'device-pairing',
        category: 'pairing-request',
        title: 'A device is asking to pair',
        priority: 'high',
        status: 'actioned',
        createdAt: timestamp,
        updatedAt: timestamp,
        metadata: { requestId: 'pair-req-1' },
      },
    ];

    renderPage();

    expect(bellBadgeCount()).toBeNull();
    expect(screen.getByText('Nothing needs you right now')).toBeTruthy();
    expect(screen.getByText(/Showing 1 of 1 activity items/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  test('focuses the exact approval deep link even when history filters hide it', () => {
    window.history.replaceState(
      {},
      '',
      '/notifications?q=does-not-match&approval=notif-exact',
    );
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'approval:notif-exact',
          kind: 'approval',
          title: 'Exact approval',
          createdAt: '2026-08-24T00:00:00.000Z',
          updatedAt: '2026-08-24T00:00:00.000Z',
          source: {
            notificationId: 'notif-exact',
            notificationSource: 'approval-inbox',
          },
          actions: [{ id: 'accept', label: 'Allow', variant: 'primary' }],
        },
      ],
    };
    renderPage();
    expect(screen.getByText('Exact approval')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('attention-item'));
    expect(action).not.toHaveBeenCalled();
  });

  test('does not substitute another approval for a missing exact deep link', () => {
    window.history.replaceState(
      {},
      '',
      '/notifications?approval=missing-notification',
    );
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'approval:other',
          kind: 'approval',
          title: 'Different approval',
          createdAt: '2026-08-24T00:00:00.000Z',
          updatedAt: '2026-08-24T00:00:00.000Z',
          source: {
            notificationId: 'other',
            notificationSource: 'approval-inbox',
          },
          actions: [],
        },
      ],
    };
    renderPage();
    expect(
      screen.getByText('That approval request is no longer available.'),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(
      screen.getByTestId('attention-item'),
    );
  });

  test('focuses an exact terminal approval from durable activity history', () => {
    window.history.replaceState(
      {},
      '',
      '/notifications?q=does-not-match&approval=terminal-approval',
    );
    notifications = [
      {
        id: 'terminal-approval',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Resolved exact approval',
        priority: 'high',
        status: 'actioned',
        createdAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:01:00.000Z',
      },
    ];
    renderPage();
    expect(screen.getByText('Resolved exact approval')).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByTestId('notification-card'),
    );
  });

  test('names an unavailable deep-linked approval instead of all-caught-up for an empty inbox', () => {
    window.history.replaceState(
      {},
      '',
      '/notifications?approval=missing-notification',
    );
    renderPage();
    expect(
      screen.getByText('That approval request is no longer available.'),
    ).toBeTruthy();
    expect(screen.queryByText('All caught up')).toBeNull();
  });

  test('renders structured empty-state copy when there are no notifications', () => {
    renderPage();

    // The title and subtitle are the page frame's (page-frame-registry.ts);
    // what this page still owns is its sections and their empty copy.
    expect(screen.getByText('All caught up')).toBeTruthy();
    expect(
      screen.getByText('Nothing needs your attention right now.'),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Dismiss eligible items' }),
    ).toHaveProperty('disabled', true);
  });

  // #4799: a mention in the person's own feed, in the exact stored shape.
  test.each([
    { inbox: 'empty', key: '{Enter}' },
    { inbox: 'non-empty', key: ' ' },
    { inbox: 'split', key: '{Enter}' },
  ])(
    'an unread mention opens from the keyboard in a $inbox inbox and never appears beside All caught up',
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
          snoozePreviews = [{ id: 'notification-inbox', enabled: true }];
          renderPage();
          fireEvent.click(
            screen.getByRole('tab', { name: 'Mentions, needs attention' }),
          );
          expect(markPersonRead).not.toHaveBeenCalled();
          expect(
            screen.getByText('@Ada the pricing copy is ready.'),
          ).toBeTruthy();
          screen.getByRole('button', { name: 'Open in room' }).focus();
        } else {
          renderPage();
          const forYou = screen.getByRole('region', { name: 'For you' });
          const row = within(forYou).getByRole('button', {
            name: /Lin mentioned you in #general, unread/,
          });
          expect(screen.queryByText('All caught up')).toBeNull();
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
        snoozePreviews = [];
        open.mockRestore();
      }
    },
  );

  // The cases above all used a settled person feed with a host scope, so none
  // could see what an empty host inbox shows while the feed is still loading
  // or when no host scope exists to read it. "All caught up" may be claimed
  // only after a successful feed answered with no mentions.
  test.each([
    { name: 'person feed still loading', pending: true, scope: true },
    { name: 'no host scope to read it', pending: false, scope: false },
  ])(
    'an empty host inbox with the $name never claims All caught up',
    ({ pending, scope }) => {
      personFeedPending = pending;
      hostScope = scope;
      renderPage();
      expect(screen.queryByText('All caught up')).toBeNull();
      expect(screen.queryByRole('region', { name: 'For you' })).toBeNull();
      if (pending)
        expect(
          screen.getByRole('status', { name: 'Loading notifications' }),
        ).toBeTruthy();
    },
  );

  test('reversed dates from a link are put in order on load, so no date field is invalid until the person edits one', () => {
    window.history.replaceState(
      null,
      '',
      '/notifications?from=2026-08-20&to=2026-08-10',
    );
    // Some activity, so the page shows its filter bar and not the empty state.
    const at = '2026-08-15T12:00:00.000Z';
    notifications = [
      {
        id: 'pairing-range',
        source: 'device-pairing',
        category: 'pairing-request',
        title: 'Pixel pairing expired',
        priority: 'normal',
        status: 'expired',
        createdAt: at,
        updatedAt: at,
      },
    ];
    renderPage();
    const from = screen.getByLabelText('From') as HTMLInputElement;
    const to = screen.getByLabelText('To') as HTMLInputElement;
    // Swapped into order, so the range is usable and nothing is red.
    expect(from.value).toBe('2026-08-10');
    expect(to.value).toBe('2026-08-20');
    expect(from.getAttribute('aria-invalid')).toBe('false');
    expect(to.getAttribute('aria-invalid')).toBe('false');
    expect(screen.queryByText('From date must be on or before To date.')).toBe(
      null,
    );
    // The person edits From past To: now, and only now, the range is invalid.
    fireEvent.change(from, { target: { value: '2026-08-25' } });
    expect(from.getAttribute('aria-invalid')).toBe('true');
    expect(to.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText('From date must be on or before To date.'),
    ).toBeTruthy();
  });

  test('filters both inbox sections and stores shareable filters in the URL', () => {
    const timestamp = '2026-08-11T12:00:00.000Z';
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'session-failed:thread-boom',
          kind: 'session-failed',
          title: 'Build failed',
          body: 'Compiler exited',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-boom',
          source: { threadId: 'thread-boom' },
        },
      ],
    };
    notifications = [
      {
        id: 'pairing-one',
        source: 'device-pairing',
        category: 'pairing-request',
        title: 'Pixel pairing expired',
        priority: 'normal',
        status: 'expired',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];

    vi.useFakeTimers();
    renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'pixel' },
    });

    expect(screen.queryByText('Build failed')).toBeNull();
    expect(screen.getByText('Pixel pairing expired')).toBeTruthy();
    // The typed query reaches the URL once typing pauses.
    act(() => vi.advanceTimersByTime(300));
    expect(new URLSearchParams(window.location.search).get('q')).toBe('pixel');
    vi.useRealTimers();

    fireEvent.click(screen.getByRole('button', { name: 'Session failed' }));
    expect(screen.queryByText('Pixel pairing expired')).toBeNull();
    expect(
      new URLSearchParams(window.location.search).getAll('category'),
    ).toEqual(['session-failed']);

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByText('Build failed')).toBeTruthy();
    expect(screen.getByText('Pixel pairing expired')).toBeTruthy();
    expect(window.location.search).toBe('');
  });

  describe('a typed query and the URL', () => {
    beforeEach(() => {
      notifications = [
        {
          id: 'job-one',
          source: 'scheduler',
          category: 'job',
          title: 'Nightly job failed',
          priority: 'normal',
          status: 'delivered',
          createdAt: '2026-08-11T12:00:00.000Z',
          updatedAt: '2026-08-11T12:00:00.000Z',
        },
      ];
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    function typeQuery(text: string) {
      const search = screen.getByRole('searchbox', { name: 'Search' });
      for (let end = 1; end <= text.length; end++)
        fireEvent.change(search, { target: { value: text.slice(0, end) } });
    }

    test('filters on every key and writes the URL once typing pauses', () => {
      vi.useFakeTimers();
      const replaceState = vi.spyOn(window.history, 'replaceState');
      renderPage();

      typeQuery('nightly');
      expect(screen.getByText('Nightly job failed')).toBeTruthy();
      typeQuery('nightly-x');
      expect(screen.queryByText('Nightly job failed')).toBeNull();
      expect(replaceState).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(300));
      expect(replaceState).toHaveBeenCalledTimes(1);
      expect(new URLSearchParams(window.location.search).get('q')).toBe(
        'nightly-x',
      );
    });

    test('a refused URL write leaves the filter working', () => {
      vi.useFakeTimers();
      vi.spyOn(window.history, 'replaceState').mockImplementation(() => {
        throw new DOMException(
          'Attempt to use history.replaceState() more than 100 times per 10 seconds',
          'SecurityError',
        );
      });
      renderPage();

      typeQuery('pixel');
      act(() => vi.advanceTimersByTime(300));
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
        target: { value: 'pixels' },
      });

      expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveProperty(
        'value',
        'pixels',
      );
    });

    test('leaving the page writes the pending query to its own entry only', () => {
      vi.useFakeTimers();
      const view = renderPage();
      typeQuery('pixel');
      view.unmount();
      expect(new URLSearchParams(window.location.search).get('q')).toBe(
        'pixel',
      );

      window.history.replaceState({}, '', '/notifications');
      const again = renderPage();
      typeQuery('nightly');
      window.history.pushState({}, '', '/settings');
      again.unmount();
      expect(window.location.pathname).toBe('/settings');
      expect(window.location.search).toBe('');
    });

    test('a history navigation replaces a pending query', () => {
      vi.useFakeTimers();
      renderPage();
      typeQuery('pixel');
      window.history.pushState({}, '', '/notifications?q=nightly');
      fireEvent(window, new PopStateEvent('popstate'));
      act(() => vi.advanceTimersByTime(300));

      expect(new URLSearchParams(window.location.search).get('q')).toBe(
        'nightly',
      );
      expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveProperty(
        'value',
        'nightly',
      );
    });
  });

  test('restores filters from the URL and reacts to history navigation', () => {
    notifications = [
      {
        id: 'job-one',
        source: 'scheduler',
        category: 'job',
        title: 'Nightly job failed',
        priority: 'normal',
        status: 'delivered',
        createdAt: '2026-08-11T12:00:00.000Z',
        updatedAt: '2026-08-11T12:00:00.000Z',
      },
    ];
    window.history.replaceState({}, '', '/notifications?q=missing');
    renderPage();

    expect(screen.queryByText('Nightly job failed')).toBeNull();
    window.history.pushState({}, '', '/notifications?q=nightly');
    fireEvent(window, new PopStateEvent('popstate'));
    expect(screen.getByText('Nightly job failed')).toBeTruthy();
  });

  // archive#settings-revamp: canonical cross-link to Settings → Notifications.
  // No guard here (confirmed, 1) — this page holds no editable/dirty
  // state a navigation could silently discard.
  test('the Notification settings link navigates to Settings with the notifications section param', () => {
    renderPage();

    fireEvent.click(
      screen.getByRole('button', { name: 'Notification settings' }),
    );

    // No `highlight`: it made Settings announce "Push notifications revealed
    // in Settings." over a section the reader had simply asked to open.
    expect(navigate).toHaveBeenCalledWith('/settings', {
      view: 'notifications',
    });
  });

  test('a failed For you feed says it could not load mentions, with the one Retry', () => {
    personFeedFailed = true;

    renderPage();

    const forYou = screen
      .getByRole('heading', { name: 'For you' })
      .closest('section');
    expect(forYou?.textContent).toContain("Couldn't load mentions");
    expect(forYou?.textContent).not.toContain('could not be loaded');
    fireEvent.click(
      within(forYou as HTMLElement).getByRole('button', { name: 'Retry' }),
    );
    expect(refetchPersonFeed).toHaveBeenCalledOnce();
  });

  test('a For you feed Station refused (403) shows the failure and no Retry', () => {
    personFeedFailed = true;
    personFeedError = Object.assign(new Error('Forbidden'), {
      status: 403,
      stationEnvelope: true,
    });

    renderPage();

    const forYou = screen
      .getByRole('heading', { name: 'For you' })
      .closest('section') as HTMLElement;
    expect(forYou.textContent).toContain("Couldn't load mentions");
    expect(within(forYou).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('reports notification loading failures and retries both sources', () => {
    notificationsError = new Error('Notification service unavailable');

    renderPage();

    expect(screen.getByText("Couldn't load notifications")).toBeTruthy();
    // Station named no cause, so the Retry button says it all.
    expect(screen.queryByText('Try again in a moment.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['attention', 'http://station.test'],
    });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['notifications'],
    });
  });

  // the failure branch dropped the header the loading branch
  // deliberately preserves, so a failed read took the route's own title and
  // its Clear / Notification settings controls down with it — the 6-OPS-23
  // defect the loading branch had already been fixed for.
  test('a load failure keeps the page header the loading branch preserves', () => {
    notificationsError = new Error('Notification service unavailable');

    renderPage();

    expect(screen.getByText("Couldn't load notifications")).toBeTruthy();
    // The title is the page frame's (page-frame-registry.ts) and never
    // depended on the read; what this page must keep publishing on a
    // failure is its own header action.
    expect(
      screen.getByRole('button', { name: /Notification settings/i }),
    ).toBeTruthy();
  });

  test('retains resolved approval history without duplicating active approvals', () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'approval:active',
          kind: 'approval',
          title: 'Active approval',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=active',
          source: {
            notificationId: 'active',
            notificationSource: 'approval-inbox',
          },
          actions: [{ id: 'accept', label: 'Allow once' }],
        },
      ],
    };
    notifications = [
      {
        id: 'active',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Active approval',
        priority: 'high',
        status: 'delivered',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: 'resolved',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Resolved approval',
        priority: 'high',
        status: 'actioned',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];

    renderPage();

    expect(screen.getAllByText('Active approval')).toHaveLength(1);
    expect(screen.getByText('Resolved approval')).toBeTruthy();
  });

  /**
   * #1536 D8 review M1: "Dismiss all" mapped EVERY item to the acknowledge
   * route, including the standing "Station cannot run yet" row — which is
   * still true after the dismissal, which the server now refuses, and whose
   * refusal would have reported the whole batch as partly failed.
   */
  test('bulk dismissal skips a standing notice the server refuses to acknowledge', async () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 2,
      items: [
        {
          id: 'review_pending:thread-review',
          kind: 'review_pending',
          title: 'Review pending',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-review',
          source: { threadId: 'thread-review' },
        },
        {
          id: 'setup-incomplete:model-connection:station',
          kind: 'setup-incomplete',
          title: 'Station cannot run yet',
          body: 'No enabled LLM provider connection is configured.',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/connections/models',
          source: {
            requirement: 'model-connection',
            agentSlug: 'station',
          },
        },
      ],
    };

    const view = renderPage();

    fireEvent.click(screen.getByText('Dismiss eligible items'));
    expect(screen.getByRole('dialog').textContent).toContain(
      'Dismiss 1 eligible item? Activity stays.',
    );
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Dismiss eligible items',
      }),
    );

    await waitFor(() =>
      expect(sdkMocks.acknowledgeAttentionItem).toHaveBeenCalledTimes(1),
    );
    expect(sdkMocks.acknowledgeAttentionItem).toHaveBeenCalledWith(
      'review_pending:thread-review',
      'http://station.test',
    );
    expect(sdkMocks.acknowledgeAttentionItem).not.toHaveBeenCalledWith(
      'setup-incomplete:model-connection:station',
      expect.anything(),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    attention = { pendingCount: 1, items: [attention.items[1]!] };
    view.refresh();
    expect(
      (
        screen.getByRole('button', {
          name: 'Dismiss eligible items',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  /**
   * The bulk action acknowledges the eligible rows in THIS view, and its label
   * says so. "Dismiss all attention items" promised the unfiltered set while
   * the mutation only ever posted the rows the filter left visible — the
   * confirm then counted a different population than the button named.
   */
  test('bulk dismissal names the filtered view it acts on', async () => {
    const timestamp = new Date().toISOString();
    window.history.replaceState(
      {},
      '',
      '/notifications?category=review_pending',
    );
    attention = {
      pendingCount: 2,
      items: [
        {
          id: 'review_pending:thread-review',
          kind: 'review_pending',
          title: 'Review pending',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-review',
          source: { threadId: 'thread-review' },
        },
        {
          id: 'approval:notif-approval',
          kind: 'approval',
          title: 'Approval needed',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-approval',
          source: {
            notificationId: 'notif-approval',
            notificationSource: 'approval-inbox',
          },
          actions: [{ id: 'accept', label: 'Allow once' }],
        },
      ],
    };

    renderPage();

    // The heading keeps the server's total and names the narrowing; the bulk
    // control names its own, smaller population.
    expect(attentionHeading()).toBe('Needs attention (1 of 2)');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Dismiss eligible items in this view',
      }),
    );
    expect(screen.getByRole('dialog').textContent).toContain(
      'Dismiss 1 eligible item in this view? Activity stays.',
    );
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Dismiss eligible items',
      }),
    );

    await waitFor(() =>
      expect(sdkMocks.acknowledgeAttentionItem).toHaveBeenCalledTimes(1),
    );
    expect(sdkMocks.acknowledgeAttentionItem).toHaveBeenCalledWith(
      'review_pending:thread-review',
      'http://station.test',
    );
    expect(sdkMocks.acknowledgeAttentionItem).not.toHaveBeenCalledWith(
      'approval:notif-approval',
      expect.anything(),
    );
  });

  test('bulk dismissal confirms and dismisses only attention items', async () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 2,
      items: [
        {
          id: 'review_pending:thread-review',
          kind: 'review_pending',
          title: 'Review pending',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-review',
          source: { threadId: 'thread-review' },
        },
        {
          id: 'approval:notif-approval',
          kind: 'approval',
          title: 'Approval needed',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-approval',
          source: {
            notificationId: 'notif-approval',
            notificationSource: 'approval-inbox',
          },
          actions: [{ id: 'accept', label: 'Allow once' }],
        },
      ],
    };
    notifications = [
      {
        id: 'notif-approval',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        priority: 'high',
        status: 'delivered',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: 'notif-2',
        source: 'scheduler',
        category: 'job',
        title: 'Job failed',
        priority: 'normal',
        status: 'delivered',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];

    renderPage();

    expect(screen.getByText('Needs attention (2)')).toBeTruthy();
    fireEvent.click(screen.getByText('Dismiss eligible items'));
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText('Dismiss 2 eligible items? Activity stays.'),
    ).toBeTruthy();
    expect(sdkMocks.acknowledgeAttentionItem).not.toHaveBeenCalled();

    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Dismiss eligible items',
      }),
    );
    await waitFor(() =>
      expect(sdkMocks.acknowledgeAttentionItem).toHaveBeenCalledTimes(2),
    );
    expect(sdkMocks.acknowledgeAttentionItem).toHaveBeenCalledWith(
      'review_pending:thread-review',
      'http://station.test',
    );
    expect(clearActivity, 'activity count unchanged').not.toHaveBeenCalled();
    // The answered confirm closes. It used to stay open and re-render against
    // the emptied queue as "Dismiss 0 eligible items?".
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  /**
   * #890 review. One failing item used to reject the whole `Promise.all`, so a
   * batch that mostly succeeded reported as wholly failed and — because the
   * refetch only ran `onSuccess` — left the rows that HAD been dismissed
   * sitting in the inbox. Nothing is rolled back server-side, so the report
   * and the refetch both have to reflect the partial outcome.
   *
   * The benign counterpart (an item that went stale inside the poll window) no
   * longer reaches this layer at all: the SDK resolves it, which
   * `attention.test.ts` pins directly. Here the failure is a real one.
   */
  test('a partial bulk dismissal reports only what failed and still clears what succeeded', async () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 2,
      items: [
        {
          id: 'review_pending:thread-a',
          kind: 'review_pending',
          title: 'Review pending A',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-a',
          source: { threadId: 'thread-a' },
        },
        {
          id: 'review_pending:thread-b',
          kind: 'review_pending',
          title: 'Review pending B',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-b',
          source: { threadId: 'thread-b' },
        },
      ],
    };
    acknowledgeAttentionItem.mockImplementation((id: string) =>
      id === 'review_pending:thread-b'
        ? Promise.reject(new Error('Could not record dismissal'))
        : Promise.resolve(),
    );

    renderPage();

    fireEvent.click(screen.getByText('Dismiss eligible items'));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Dismiss eligible items',
      }),
    );

    // Only the one that failed is reported, and it is reported as one of two.
    await waitFor(() =>
      expect(
        within(screen.getByRole('dialog')).getByText(
          /1 of 2 could not be dismissed: Try again in a moment/,
        ),
      ).toBeTruthy(),
    );
    expect(acknowledgeAttentionItem).toHaveBeenCalledTimes(2);
    // The successful ack is not rolled back, so the inbox must still refetch.
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['attention'],
    });
  });

  test('bulk dismissal includes a still-pending device pairing item', async () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'device-pairing:pair-req-1',
          kind: 'device-pairing',
          title: 'Phone is waiting for approval',
          deviceName: 'Phone',
          viewerCanDecide: true,
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/connections',
          source: { requestId: 'pair-req-1' },
        },
      ],
    };
    renderPage();

    fireEvent.click(screen.getByText('Dismiss eligible items'));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Dismiss eligible items',
      }),
    );

    await waitFor(() =>
      expect(acknowledgeAttentionItem).toHaveBeenCalledWith(
        'device-pairing:pair-req-1',
        'http://station.test',
      ),
    );
  });

  test('cancelling the attention dismissal leaves activity untouched', () => {
    notifications = [
      {
        id: 'notif-3',
        source: 'scheduler',
        category: 'job',
        title: 'Job failed',
        priority: 'normal',
        status: 'delivered',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'session-failed:thread-one',
          kind: 'session-failed',
          title: 'Failed',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          openHref: '/?surface=activity&session=thread-one',
          source: { threadId: 'thread-one' },
        },
      ],
    };
    renderPage();
    fireEvent.click(screen.getByText('Dismiss eligible items'));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sdkMocks.acknowledgeAttentionItem).not.toHaveBeenCalled();
  });

  // archive#1912: `NotificationCard` used to render its Dismiss button only
  // for `status === 'delivered'` — an `expired` (or still-`pending`)
  // notification, exactly the stale-pairing-request shape the issue
  // reported, had no dismiss affordance at all.
  test('an expired notification still offers a Dismiss button', async () => {
    notifications = [
      {
        id: 'notif-expired',
        source: 'device-pairing',
        category: 'pairing-request',
        title: 'Pairing request expired',
        priority: 'normal',
        status: 'expired',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    renderPage();

    expect(screen.getByText('Pairing request expired')).toBeTruthy();
    chooseRowAction('Dismiss');
    // Held behind its Undo until the notice closes.
    expect(dismiss).not.toHaveBeenCalled();
    await commitMarkDone();
    expect(dismiss).toHaveBeenCalledWith('notif-expired');
  });

  // A terminal status (already dismissed/actioned) still offers no dismiss —
  // the fix widens the gate, it does not remove it. With snooze off the row
  // has nothing else for its menu, so it renders no menu at all.
  test('an already-dismissed notification offers no Dismiss', () => {
    notifications = [
      {
        id: 'notif-gone',
        source: 'scheduler',
        category: 'job',
        title: 'Old job notice',
        priority: 'normal',
        status: 'dismissed',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    renderPage();

    expect(screen.getByText('Old job notice')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  // archive#1914: a `session-failed` attention item's "Dismiss" acknowledges
  // it (a stored ack, not a notification delete) rather than doing nothing.
  test('dismissing a session-failed attention item acknowledges it', async () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'session-failed:thread-boom',
          kind: 'session-failed',
          title: 'Session failed',
          body: 'Engine exited with code 1',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-boom',
          source: { threadId: 'thread-boom' },
        },
      ],
    };

    renderPage();

    expect(screen.getByText('Needs attention (1)')).toBeTruthy();
    chooseRowAction('Mark done');
    await commitMarkDone();
    expect(acknowledgeAttentionItem).toHaveBeenCalledWith(
      'session-failed:thread-boom',
      expect.any(String),
    );
  });

  // One failed run, one row: the failed Session's attention row stands for
  // the same thread's failed-turn notification.
  describe('one failed run, one row', () => {
    const timestamp = new Date().toISOString();
    const failedSession = (acknowledgedAt?: string) => ({
      id: 'session-failed:thread-boom',
      kind: 'session-failed' as const,
      title: 'Upgrade the test runner',
      body: 'Engine exited with code 1',
      createdAt: timestamp,
      updatedAt: timestamp,
      ...(acknowledgedAt ? { acknowledgedAt } : {}),
      openHref: '/?surface=activity&session=thread-boom',
      source: { threadId: 'thread-boom' },
    });
    const turnFailed = (id: string, threadId: string): Notification => ({
      id,
      source: 'turn-completion',
      category: 'turn-failed',
      title: 'Your agent needs attention',
      priority: 'high',
      status: 'delivered',
      createdAt: timestamp,
      updatedAt: timestamp,
      metadata: { sessionId: threadId, threadId, turnId: `${id}-turn` },
    });
    beforeEach(() => {
      attention = { pendingCount: 1, items: [failedSession()] };
      notifications = [
        turnFailed('pair', 'thread-boom'),
        turnFailed('other', 'thread-other'),
      ];
    });

    test('lists the pair once, and Mark done marks its notification done too', async () => {
      renderPage();
      // The pair's notification is not a second row; another thread's is.
      expect(screen.getAllByText('Your agent needs attention')).toHaveLength(1);
      expect(screen.getByText('Showing 1 of 1 activity items')).toBeTruthy();
      chooseRowAction('Mark done');
      // The row leaves at once; the write waits behind the notice's Undo.
      expect(screen.queryByText('Upgrade the test runner')).toBeNull();
      expect(acknowledgeAttentionItem).not.toHaveBeenCalled();
      await commitMarkDone();
      expect(acknowledgeAttentionItem).toHaveBeenCalledWith(
        'session-failed:thread-boom',
        expect.any(String),
      );
      expect(dismiss).toHaveBeenCalledWith('pair');
      expect(dismiss).not.toHaveBeenCalledWith('other');
    });

    test('one card represents earlier failed threads and leaves another chat alone', async () => {
      attention.items = [
        {
          ...failedSession(),
          earlierFailureCount: 1,
          earlierFailureThreadIds: ['previous'],
        },
      ];
      notifications.push(turnFailed('earlier', 'previous'));
      renderPage();
      expect(screen.getByText('Failed 2 times in this chat')).toBeTruthy();
      expect(screen.getAllByText('Your agent needs attention')).toHaveLength(1);
      chooseRowAction('Mark done');
      await commitMarkDone();
      expect(dismiss).toHaveBeenCalledWith('earlier');
      expect(dismiss).toHaveBeenCalledWith('pair');
      expect(dismiss).not.toHaveBeenCalledWith('other');
    });

    test('offers a category chip only for rows the page lists', () => {
      // `pair` is folded into its Session row; `other` is its own row.
      renderPage();
      const chips = () =>
        screen
          .getAllByRole('button', { pressed: false })
          .map((button) => button.textContent)
          .filter((label) => /failed/i.test(label ?? ''));
      expect(chips()).toContain('Turn failed');

      // With only the folded notification left, a Turn failed chip would lead
      // to "Needs attention (0 of 1)" and "No matching activity".
      notifications = [turnFailed('pair', 'thread-boom')];
      cleanup();
      renderPage();
      expect(chips()).toContain('Session failed');
      expect(chips()).not.toContain('Turn failed');
    });

    test('the heading stops counting a row hidden behind its Undo, and counts it again on Undo', () => {
      renderPage();
      const heading = () =>
        screen.getByRole('heading', { name: /^Needs attention/ }).textContent;
      expect(heading()).toContain('(1)');
      chooseRowAction('Mark done');
      expect(heading()).not.toContain('(1)');
      act(() => {
        expect(undoLatestAction()).toBe(true);
      });
      expect(heading()).toContain('(1)');
    });

    test('Undo (and ⌘Z) takes Mark done back before anything is written', async () => {
      renderPage();
      chooseRowAction('Mark done');
      expect(screen.queryByText('Upgrade the test runner')).toBeNull();
      act(() => {
        expect(undoLatestAction()).toBe(true);
      });
      expect(screen.getByText('Upgrade the test runner')).toBeTruthy();
      await commitMarkDone();
      expect(acknowledgeAttentionItem).not.toHaveBeenCalled();
      expect(dismiss).not.toHaveBeenCalled();
    });

    test('a run already marked done does not come back as its notification', () => {
      attention = {
        pendingCount: 0,
        items: [failedSession(timestamp)],
      };
      notifications = [
        { ...turnFailed('pair', 'thread-boom'), status: 'dismissed' },
        turnFailed('other', 'thread-other'),
      ];
      renderPage();
      expect(screen.getAllByText('Your agent needs attention')).toHaveLength(1);
      expect(screen.getByText('Showing 1 of 1 activity items')).toBeTruthy();
    });

    test('the bulk action marks the paired notification done with its row', async () => {
      renderPage();
      fireEvent.click(
        screen.getByRole('button', { name: /^Dismiss eligible items/ }),
      );
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: /^Dismiss eligible items/,
        }),
      );
      await waitFor(() =>
        expect(acknowledgeAttentionItem).toHaveBeenCalledWith(
          'session-failed:thread-boom',
          expect.any(String),
        ),
      );
      await waitFor(() => expect(dismiss).toHaveBeenCalledWith('pair'));
      expect(dismiss).not.toHaveBeenCalledWith('other');
    });
  });
});

/**
 * archive#1780: the full notifications page carries the SAME annotation
 * the popover carries, on the same join. The two surfaces disagreeing about
 * one approval is the divergence this slice exists to end — and this page is
 * the one a reader reaches by clicking "View all notifications" from the
 * popover, so an unannotated row here directly contradicts what they just
 * read.
 */
describe('NotificationsPage answerability annotation', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/notifications');
  });

  const stranded: Notification = {
    id: 'notif-stranded',
    source: 'approval-inbox',
    category: 'approval-request',
    title: 'Approval needed',
    priority: 'high',
    status: 'delivered',
    metadata: { requestKind: 'orchestration', threadId: 'thread-dead' },
    createdAt: '2026-08-03T00:00:00.000Z',
    updatedAt: '2026-08-03T00:00:00.000Z',
  };

  function session(
    answerability: OrchestrationSessionSummary['answerability'],
  ): OrchestrationSessionSummary {
    return {
      provider: 'acme',
      threadId: 'thread-dead',
      status: 'ready',
      controlMode: 'station-owned',
      lifecycleState: 'needs_input',
      answerability,
      isLoaded: true,
      isPersisted: true,
      eventCount: 3,
      createdAt: '2026-08-03T00:00:00.000Z',
      updatedAt: '2026-08-03T00:00:01.000Z',
    };
  }

  test('annotates the stranded row with qualification, observer and observedAt', () => {
    notifications = [stranded];
    sessions = [
      session({
        answerable: false,
        qualification: 'provider_absent',
        observedBy: 'station-7f3a',
        observedAt: '2026-08-03T12:04:03.000Z',
      }),
    ];
    renderPage();

    // Anti-filter first: the row must still be here.
    expect(screen.getByText('Approval needed')).toBeTruthy();
    const notice = screen.getByTestId('notification-answerability').textContent;
    expect(notice).toContain("no adapter for provider 'acme'");
    expect(notice).toContain('station-7f3a');
    expect(notice).toContain('2026-08-03T12:04:03.000Z');
  });

  test('control: an answerable session leaves the row unannotated', () => {
    notifications = [stranded];
    sessions = [session({ answerable: true })];
    renderPage();
    expect(screen.getByText('Approval needed')).toBeTruthy();
    expect(screen.queryByTestId('notification-answerability')).toBeNull();
  });
});

/**
 * archive#3214: the "Needs attention (N)" heading used to count the FILTERED
 * list while the bell badge counted the full pending set, so the two wore one
 * label for two populations. These pin the repaired contract: unfiltered the
 * heading IS the badge's number, and under a filter it names both.
 */
describe('NotificationsPage attention count scope', () => {
  const AT = '2026-08-11T12:00:00.000Z';

  function failedItem(
    id: string,
    title: string,
    acknowledgedAt?: string,
  ): AttentionProjection['items'][number] {
    return {
      id: `session-failed:${id}`,
      kind: 'session-failed',
      title,
      createdAt: AT,
      updatedAt: AT,
      openHref: `/?surface=activity&session=${id}`,
      source: { threadId: id },
      ...(acknowledgedAt ? { acknowledgedAt } : {}),
    };
  }

  beforeEach(() => {
    window.history.replaceState({}, '', '/notifications');
    notifications = [];
    notificationsError = null;
    attention = { items: [], pendingCount: 0 };
    sessions = [];
    acknowledgeAttentionItem.mockReset();
  });

  describe('Notification inbox preview', () => {
    beforeEach(() => {
      snoozePreviews = [{ id: 'notification-inbox', enabled: true }];
      attention = {
        pendingCount: 2,
        items: [
          { ...failedItem('one', 'Build failed'), projectSlug: 'store' },
          { ...failedItem('two', 'Tests failed'), projectSlug: 'web' },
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
          createdAt: AT,
          updatedAt: AT,
          metadata: { projectSlug: 'store' },
        },
      ];
    });
    afterEach(() => {
      snoozePreviews = [];
    });

    test('keeps the selected request on refresh, groups both feeds and restores the original page when disabled', () => {
      const view = renderPage();
      expect(
        screen.getByRole('tab', {
          name: /^Needs attention\s*2$/,
          selected: true,
        }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Release ready' }),
      ).toBeNull();
      const detail = () =>
        within(screen.getByRole('region', { name: 'Notification details' }));
      expect(detail().getByText('Build failed')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Tests failed' }));
      attention = {
        pendingCount: 3,
        items: [failedItem('new', 'Deploy failed'), ...attention.items],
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
      snoozePreviews = [];
      view.refresh();
      expect(
        screen.queryByRole('tablist', { name: 'Notification views' }),
      ).toBeNull();
      expect(screen.getAllByTestId('attention-item')).toHaveLength(3);
    });

    test.each([
      ['wide', false],
      ['phone', true],
    ])(
      'the %s inbox detail snoozes the selected attention version only while Attention snooze is on',
      (_, phone) => {
        vi.stubGlobal('matchMedia', (query: string) => ({
          matches: phone,
          media: query,
          addEventListener: () => {},
          removeEventListener: () => {},
        }));
        try {
          snoozeAttention.mockReset();
          const view = renderPage();
          const detail = () =>
            screen.getByRole('region', { name: 'Notification details' });
          fireEvent.click(screen.getByRole('button', { name: 'Tests failed' }));
          expect(within(detail()).getByText('Tests failed')).toBeTruthy();
          const menu = within(detail()).queryByRole('button', {
            name: 'More actions',
          });
          if (menu) {
            fireEvent.click(menu);
            expect(
              screen.queryByRole('menuitem', { name: /^In 1 hour/ }),
            ).toBeNull();
            fireEvent.click(menu);
          }

          snoozePreviews = [
            { id: 'notification-inbox', enabled: true },
            { id: 'attention-snooze', enabled: true },
          ];
          view.refresh();
          chooseRowAction('In 1 hour', { within: detail() });
          expect(snoozeAttention).toHaveBeenCalledTimes(1);
          const [input] = snoozeAttention.mock.calls[0]!;
          expect(input.itemId).toBe('session-failed:two');
          expect(Date.parse(input.until)).toBeGreaterThan(Date.now());
        } finally {
          vi.unstubAllGlobals();
        }
      },
    );

    test('resolves a pairing link once and keeps a later choice when the target disappears', () => {
      window.history.replaceState({}, '', '/notifications?pairing=target');
      const view = renderPage();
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
            createdAt: AT,
            updatedAt: AT,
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
      notificationsError = new TypeError('Failed to fetch');
      window.history.replaceState({}, '', '/notifications?pairing=gone');
      const view = renderPage();
      expect(
        screen.getByText('That pairing request is no longer available.'),
      ).toBeTruthy();
      expect(screen.queryByTestId('attention-item')).toBeNull();
      expect(screen.getByText("Couldn't load activity")).toBeTruthy();
      fireEvent.click(screen.getByRole('tab', { name: 'All' }));
      const search = screen.getByPlaceholderText('Search notifications…');
      search.focus();
      fireEvent.change(search, { target: { value: 'unmatched' } });
      expect(document.activeElement).toBe(search);
      fireEvent.change(search, { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Build failed' }));
      expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
      notificationsError = null;
      view.refresh();
      chooseRowAction('Mark done');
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

  test('unfiltered, the heading renders exactly the bell badge count', () => {
    attention = {
      pendingCount: 2,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
        failedItem('old', 'Old failure', AT),
      ],
    };

    renderPage();

    expect(bellBadgeCount()).toBe(2);
    expect(attentionHeading()).toBe('Needs attention (2)');
  });

  /**
   * The reported symptom. Searching for one of three rows used to leave the
   * heading reading "(1)" beside a bell still reading 2, with nothing on the
   * page saying which of them meant what.
   */
  test('under a filter the heading names both populations instead of restating the badge label', () => {
    attention = {
      pendingCount: 2,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
        failedItem('old', 'Old failure', AT),
      ],
    };

    renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'build' },
    });

    expect(screen.getByText('Build failed')).toBeTruthy();
    expect(screen.queryByText('Deploy crashed')).toBeNull();
    expect(bellBadgeCount()).toBe(2);
    // Both numbers present and each labelled by its position in the pair.
    expect(attentionHeading()).toBe('Needs attention (1 of 2)');
  });

  /**
   * The worst case: the filter hides every pending item. The old label printed
   * nothing at all here, so the badge's 2 vanished from the page it links to.
   */
  test('a filter that hides every pending item still reports the badge total', () => {
    attention = {
      pendingCount: 2,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
      ],
    };

    renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'nothing-matches-this' },
    });

    expect(screen.getByText('No matching attention')).toBeTruthy();
    expect(bellBadgeCount()).toBe(2);
    expect(attentionHeading()).toBe('Needs attention (0 of 2)');
  });

  test('clearing the filter returns the heading to the badge number alone', () => {
    attention = {
      pendingCount: 2,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
      ],
    };

    renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'build' },
    });
    expect(attentionHeading()).toBe('Needs attention (1 of 2)');

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(attentionHeading()).toBe('Needs attention (2)');
    expect(bellBadgeCount()).toBe(2);
  });

  /**
   * Acknowledging is the operation archive#3203 taught to move the badge; both
   * numbers must move together, filtered or not. The projection is re-served
   * with the acknowledgement recorded, exactly as the invalidation-driven
   * refetch does.
   */
  test('acknowledging an item moves the heading and the badge together', async () => {
    attention = {
      pendingCount: 2,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
      ],
    };

    const page = renderPage();
    expect(attentionHeading()).toBe('Needs attention (2)');

    chooseRowAction('Mark done');
    await commitMarkDone();
    expect(acknowledgeAttentionItem).toHaveBeenCalledWith(
      'session-failed:boom',
      expect.any(String),
    );

    attention = {
      pendingCount: 1,
      items: [
        failedItem('boom', 'Build failed', AT),
        failedItem('crash', 'Deploy crashed'),
      ],
    };
    page.refresh();

    expect(bellBadgeCount()).toBe(1);
    expect(attentionHeading()).toBe('Needs attention (1)');
  });

  test('acknowledging under an active filter moves both halves of the pair', () => {
    attention = {
      pendingCount: 2,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
      ],
    };

    const page = renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'build' },
    });
    expect(attentionHeading()).toBe('Needs attention (1 of 2)');

    attention = {
      pendingCount: 1,
      items: [
        failedItem('boom', 'Build failed', AT),
        failedItem('crash', 'Deploy crashed'),
      ],
    };
    page.refresh();

    expect(bellBadgeCount()).toBe(1);
    expect(attentionHeading()).toBe('Needs attention (0 of 1)');
  });

  /**
   * WHICH source the total comes from, not merely that it happens to agree.
   * The fixture is deliberately inconsistent — `pendingCount` says 4 while the
   * two unacknowledged rows would recompute to 2 — so the page can only read
   * 4 by consuming `AttentionProjection.pendingCount`, the exact field the
   * bell badge renders. A page that re-derived the total from `items` with its
   * own `!acknowledgedAt` filter would print 2 here and reintroduce the
   * two-derivations-for-one-label defect the moment the server's definition of
   * pending changed.
   */
  test('the unfiltered total is read off pendingCount, not recomputed from items', () => {
    attention = {
      pendingCount: 4,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
      ],
    };

    renderPage();

    expect(bellBadgeCount()).toBe(4);
    expect(attentionHeading()).toBe('Needs attention (4)');
  });

  test('the pair total is read off pendingCount too, so the badge half never drifts', () => {
    attention = {
      pendingCount: 4,
      items: [
        failedItem('boom', 'Build failed'),
        failedItem('crash', 'Deploy crashed'),
      ],
    };

    renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'build' },
    });

    expect(bellBadgeCount()).toBe(4);
    expect(attentionHeading()).toBe('Needs attention (1 of 4)');
  });

  test('with no attention or activity the single prominent empty replaces both regions', () => {
    attention = { pendingCount: 0, items: [failedItem('old', 'Old', AT)] };

    renderPage();

    expect(bellBadgeCount()).toBeNull();
    expect(screen.getByText('All caught up')).toBeTruthy();
  });
});

describe('NotificationsPage snoozed items (Feature Preview)', () => {
  const stamp = new Date().toISOString();
  const later = new Date(Date.now() + 5 * 3_600_000).toISOString();
  beforeEach(() => {
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'session-failed:a',
          kind: 'session-failed',
          title: 'Live failure',
          createdAt: stamp,
          updatedAt: stamp,
          openHref: '/?surface=activity&session=a',
          source: { threadId: 'a' },
        },
        {
          id: 'session-failed:b',
          kind: 'session-failed',
          title: 'Snoozed failure',
          createdAt: stamp,
          updatedAt: stamp,
          openHref: '/?surface=activity&session=b',
          source: { threadId: 'b' },
          snoozedUntil: later,
        },
      ],
    };
    notifications = [
      {
        id: 'due',
        source: 'scheduler',
        category: 'job',
        title: 'Backup finished',
        priority: 'normal',
        status: 'delivered',
        createdAt: stamp,
        updatedAt: stamp,
      },
      {
        id: 'later',
        source: 'scheduler',
        category: 'job',
        title: 'Cost report',
        priority: 'normal',
        status: 'pending',
        scheduledAt: later,
        createdAt: stamp,
        updatedAt: stamp,
      },
    ];
  });

  describe('Wake now through the SDK HTTP mutation', () => {
    beforeEach(() => {
      useRealUnsnooze = true;
      snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
      act(() => {
        toastStore.clear();
        toastStore.clearHistory();
      });
    });

    afterEach(() => {
      useRealUnsnooze = false;
      snoozePreviews = [];
      vi.unstubAllGlobals();
      act(() => {
        toastStore.clear();
        toastStore.clearHistory();
      });
    });

    test('a rejected Wake now keeps the item, explains the failure and leaves retry available', async () => {
      const request = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          expect(String(input)).toBe(
            'http://station.test/api/attention/session-failed%3Ab/snooze',
          );
          expect(init?.method).toBe('DELETE');
          return Response.json(
            { success: false, error: 'Snooze storage is unavailable' },
            { status: 503 },
          );
        },
      );
      vi.stubGlobal('fetch', request);
      renderPage();

      fireEvent.click(screen.getByRole('button', { name: 'Wake now' }));

      await waitFor(() =>
        expect(
          screen.getByText(/Couldn't wake it:.*Try again in a moment/),
        ).toBeTruthy(),
      );
      expect(screen.getByText('Snoozed failure')).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(1);
      expect(
        screen
          .getByRole('button', { name: 'Wake now' })
          .hasAttribute('disabled'),
      ).toBe(false);
    });

    test('Wake now serializes requests while only the active row reports pending', async () => {
      attention.items.push({
        id: 'session-failed:c',
        kind: 'session-failed',
        title: 'Another snoozed failure',
        createdAt: stamp,
        updatedAt: stamp,
        openHref: '/?surface=activity&session=c',
        source: { threadId: 'c' },
        snoozedUntil: later,
      });
      let respond!: (response: Response) => void;
      const response = new Promise<Response>((resolve) => {
        respond = resolve;
      });
      const request = vi.fn(
        (_input: RequestInfo | URL, _init?: RequestInit) => response,
      );
      vi.stubGlobal('fetch', request);
      renderPage();
      const buttons = screen.getAllByRole('button', { name: 'Wake now' });
      expect(buttons).toHaveLength(2);
      const [button, otherButton] = buttons;

      fireEvent.click(button);
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      try {
        await waitFor(() => expect(button.hasAttribute('disabled')).toBe(true));
        expect(button.textContent).toBe('Waking…');
        expect(otherButton.textContent).toBe('Wake now');
        expect(otherButton.hasAttribute('disabled')).toBe(true);
        fireEvent.click(button);
        fireEvent.click(otherButton);
        expect(request).toHaveBeenCalledTimes(1);
        expect(String(request.mock.calls[0]?.[0])).toBe(
          'http://station.test/api/attention/session-failed%3Ab/snooze',
        );
      } finally {
        await act(async () => {
          respond(Response.json({ success: true }));
          await response;
        });
      }
    });

    test('Undo retains its action until the wake response settles and can retry a rejection', async () => {
      let rejectUndo!: (response: Response) => void;
      const undoResponse = new Promise<Response>((resolve) => {
        rejectUndo = resolve;
      });
      let deleteRequests = 0;
      const request = vi.fn(
        async (_input: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method === 'POST') {
            return Response.json({
              success: true,
              data: { snoozedUntil: later },
            });
          }
          expect(init?.method).toBe('DELETE');
          deleteRequests += 1;
          if (deleteRequests > 1) {
            return Response.json({ success: true });
          }
          return undoResponse;
        },
      );
      vi.stubGlobal('fetch', request);
      renderPage();
      chooseRowAction('In 1 hour');
      await waitFor(() => expect(toastStore.getSnapshot().length).toBe(1));
      const notice = toastStore.getSnapshot()[0];
      expect(notice.actions?.[0].label).toBe('Undo');

      act(() => toastStore.runAction(notice.id, 0));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      try {
        expect(
          toastStore.getSnapshot().find((item) => item.id === notice.id)
            ?.pendingAction,
        ).toBe(0);
      } finally {
        await act(async () => {
          rejectUndo(
            Response.json(
              { success: false, error: 'Snooze storage is unavailable' },
              { status: 503 },
            ),
          );
          await undoResponse;
        });
      }
      await waitFor(() =>
        expect(
          toastStore.getSnapshot().find((item) => item.id === notice.id)
            ?.actionError,
        ).toBe('Action failed. Try again.'),
      );
      act(() => toastStore.runAction(notice.id, 0));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
      await waitFor(() =>
        expect(
          toastStore.getSnapshot().some((item) => item.id === notice.id),
        ).toBe(false),
      );
    });
  });

  test('with the preview on, snoozed rows leave their lists for one Snoozed section', () => {
    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    renderPage();

    const snoozed = screen.getByRole('region', { name: /Snoozed/ });
    expect(within(snoozed).getByText('Snoozed failure')).toBeTruthy();
    expect(within(snoozed).getByText('Cost report')).toBeTruthy();
    const attentionSection = screen.getByRole('region', {
      name: /Needs attention/,
    });
    expect(within(attentionSection).queryByText('Snoozed failure')).toBeNull();
    // The activity count describes the activity shown, not the snoozed row.
    expect(screen.getByText(/Showing 1 of 1 activity items/)).toBeTruthy();

    fireEvent.click(within(snoozed).getByRole('button', { name: 'Wake now' }));
    expect(unsnoozeAttention.mock.calls.at(-1)?.[0]).toBe('session-failed:b');
    snoozePreviews = [];
  });

  test('page row menus put the clearing action before the snooze choices', () => {
    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    renderPage();
    const triggers = screen.getAllByRole('button', { name: 'More actions' });
    expect(triggers.length).toBeGreaterThan(1);
    for (const trigger of triggers) {
      fireEvent.click(trigger);
      const names = screen
        .getAllByRole('menuitem')
        .map((item) => item.textContent ?? '');
      expect(names[0]).toMatch(/^(Mark done|Dismiss)$/);
      expect(names[1]).toMatch(/^In 1 hour/);
      fireEvent.click(trigger);
      expect(screen.queryByRole('menu')).toBeNull();
    }
    snoozePreviews = [];
  });

  test('with the preview off there is no Snoozed section and no snooze control', () => {
    snoozePreviews = [];
    renderPage();
    expect(screen.queryByRole('region', { name: /Snoozed/ })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'More actions' })[0]);
    expect(screen.queryByRole('menuitem', { name: /^In 1 hour/ })).toBeNull();
  });

  test('when everything is snoozed, filters stay reachable and clearing restores Wake now', () => {
    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    attention = {
      pendingCount: 0,
      items: attention.items.filter((item) => item.snoozedUntil),
    };
    notifications = [];
    renderPage();
    expect(screen.queryByText('All caught up')).toBeNull();
    expect(screen.getByRole('button', { name: 'Wake now' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'no matching work' },
    });
    expect(screen.queryByRole('button', { name: 'Wake now' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    fireEvent.click(screen.getByRole('button', { name: 'Wake now' }));
    expect(unsnoozeAttention.mock.calls.at(-1)?.[0]).toBe('session-failed:b');
    snoozePreviews = [];
  });

  test('an overdue pending notification is activity, not snoozed', () => {
    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    notifications = [
      {
        id: 'overdue',
        source: 'scheduler',
        category: 'job',
        title: 'Overdue report',
        priority: 'normal',
        status: 'pending',
        scheduledAt: new Date(Date.now() - 3_600_000).toISOString(),
        createdAt: stamp,
        updatedAt: stamp,
      },
    ];
    renderPage();
    const activity = screen.getByRole('region', { name: /^Activity/ });
    expect(within(activity).getByText('Overdue report')).toBeTruthy();
    expect(screen.getByText(/Showing 1 of 1 activity items/)).toBeTruthy();
    snoozePreviews = [];
  });
});
