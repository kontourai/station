/**
 * @vitest-environment jsdom
 */

import type { AttentionProjection } from '@kontourai/station-contracts/attention';
import { AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE } from '@kontourai/station-contracts/managed-model-binding';
import type {
  Notification,
  NotificationAction,
} from '@kontourai/station-contracts/notification';
import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { approvalDecisions } from '@kontourai/station-shared/input-request';
import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { undoLatestAction } from '../components/undo/UndoableActionShortcut';
import { resetUndoableActionsForTest } from '../components/undo/undoable-actions';
import { navigationStore } from '../contexts/NavigationContext';
import { toastStore } from '../contexts/ToastContext';

const dismiss = vi.fn();
const action = vi.fn();
const acknowledge = vi.fn();
const refetchNotifications = vi.fn();
const refetchAttention = vi.fn();
let notifications: Notification[] = [];
let attention: AttentionProjection = { items: [], pendingCount: 0 };
let sessions: OrchestrationSessionSummary[] = [];
let sessionsSettled = true;
let listsLoading = false;
// both reads settle with no data when they fail, so an errored
// query used to be indistinguishable from a genuinely empty inbox — the
// panel asserted "All caught up" over a read that never answered. These are
// independent, matching `NotificationHistory`'s own `notificationsError ??
// attentionError` OR: either source alone must surface the failure.
function approvalChoiceFixture(actions: readonly NotificationAction[] = []) {
  const accept = actions.find(({ id }) => id === 'accept' || id === 'allow');
  return approvalDecisions({
    canAllow: !!accept,
    onceLabel: accept?.label,
  }).filter(
    ({ decision }) =>
      decision === 'accept' || actions.some(({ id }) => id === decision),
  );
}

let notificationsError: unknown;
let attentionError: unknown;

// Snooze is a Feature Preview; off unless a test turns it on.
let snoozePreviews: { id: string; enabled: boolean }[] = [];
const snoozeAttention = vi.fn();
const unsnoozeAttention = vi.fn();
const snoozeNotification = vi.fn();

import { chooseRowAction, openRowAction } from './helpers/row-menu';

const identityCatalog = vi.hoisted(() => ({
  agents: [] as { slug: string; name: string; icon?: string }[],
  projects: [] as { slug: string; id: string; name: string; icon?: string }[],
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => identityCatalog.agents,
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: identityCatalog.projects }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  LIVE_NOTIFICATION_STATUSES: ['pending', 'delivered'],
  useNotificationsQuery: () => ({
    data: notifications.map((notification) =>
      notification.source === 'approval-inbox'
        ? {
            ...notification,
            metadata: {
              ...notification.metadata,
              allowedDecisions: approvalChoiceFixture(notification.actions),
            },
          }
        : notification,
    ),
    error: notificationsError,
    isLoading: listsLoading,
    refetch: refetchNotifications,
  }),
  useAttentionQuery: () => ({
    data: {
      ...attention,
      items: attention.items?.map((item) =>
        item.kind === 'approval'
          ? { ...item, allowedDecisions: approvalChoiceFixture(item.actions) }
          : item,
      ),
    },
    error: attentionError,
    isLoading: listsLoading,
    refetch: refetchAttention,
  }),
  // Mark done writes through these plain functions once its Undo window ends.
  acknowledgeAttentionItem: (id: string) => {
    acknowledge(id);
    return Promise.resolve();
  },
  dismissNotification: (id: string) => {
    dismiss(id);
    return Promise.resolve();
  },
  useDevicePresentation: () => undefined,
  useFeaturePreviewsQuery: () => ({ data: snoozePreviews }),
  useSnoozeAttentionItemMutation: () => ({
    mutate: snoozeAttention,
    isPending: false,
  }),
  useUnsnoozeAttentionItemMutation: () => ({
    mutate: unsnoozeAttention,
    isPending: false,
  }),
  useSnoozeNotificationMutation: () => ({
    mutate: snoozeNotification,
    isPending: false,
  }),
  useOrchestrationSessionsQuery: () => ({
    data: sessions,
    isSuccess: sessionsSettled,
  }),
  useDismissNotificationMutation: () => ({
    isPending: false,
    mutateAsync: async (id: string) => dismiss(id),
  }),
  useNotificationActionMutation: () => ({
    isPending: false,
    mutate: action,
  }),
  // `session-failed` is the only kind that carries `acknowledgedAt`, so it is
  // the only kind that can exercise the acknowledged/pending split below —
  // and its row constructs this mutation for Open session and Dismiss.
  useAcknowledgeAttentionItemMutation: () => ({
    isPending: false,
    mutate: acknowledge,
    mutateAsync: async (id: string) => {
      acknowledge(id);
    },
  }),
}));

const phone = vi.hoisted(() => ({ isMobile: false }));
const swipePreview = vi.hoisted(() => ({ on: false }));
vi.mock('../hooks/useSheetGesturesPreview', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../hooks/useSheetGesturesPreview')
  >()),
  useSheetGesturesPreview: () => swipePreview.on,
}));
vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => phone.isMobile,
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

import { NotificationHistory } from '../components/notifications/NotificationHistory';

/**
 * File-scoped, not per-describe: `attention`/`notifications`/`sessions` are
 * module-level, and a `beforeEach` inside one `describe` does not run for its
 * siblings. The suites below used to be isolated only by the accident of what
 * the previous suite happened to leave behind — a leaked attention item with a
 * Dismiss action is enough to make `getAllByRole(/dismiss/i)[0]` pick a
 * different row than the test means.
 */
beforeEach(() => {
  phone.isMobile = false;
  swipePreview.on = false;
  identityCatalog.agents = [];
  identityCatalog.projects = [];
  notifications = [];
  attention = { items: [], pendingCount: 0 };
  sessions = [];
  sessionsSettled = true;
  listsLoading = false;
  notificationsError = undefined;
  attentionError = undefined;
  dismiss.mockReset();
  action.mockReset();
  acknowledge.mockReset();
  refetchNotifications.mockReset();
  refetchAttention.mockReset();
});

function tabLabels(): string[] {
  return screen
    .queryAllByRole('tab')
    .map((tab) => (tab.textContent ?? '').replaceAll(/\s+/g, ' ').trim());
}

function selectedTab(): string | null {
  const tab = screen
    .queryAllByRole('tab')
    .find((candidate) => candidate.getAttribute('aria-selected') === 'true');
  return tab ? (tab.textContent ?? '').replaceAll(/\s+/g, ' ').trim() : null;
}

describe('NotificationHistory', () => {
  test('renders active notifications and routes action clicks through the server-backed mutations', () => {
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        body: 'Workspace Agent wants to use fs.read.',
        priority: 'high',
        status: 'delivered',
        actions: [{ id: 'decline', label: 'Deny', variant: 'danger' }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const onClose = vi.fn();
    render(
      <NotificationHistory
        isOpen={true}
        onClose={onClose}
        onViewAll={vi.fn()}
      />,
    );

    expect(screen.getByText('Notifications')).toBeTruthy();
    // Nothing needs attention, so the popover opens on the activity tab.
    expect(
      screen
        .getByRole('tab', { name: 'Activity' })
        .getAttribute('aria-selected'),
    ).toBe('true');
    expect(screen.getByText('View all notifications')).toBeTruthy();
    fireEvent.click(screen.getByText('Deny'));

    expect(action).toHaveBeenCalledWith(
      {
        actionId: 'decline',
        id: 'notif-1',
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
    // Acting on one notification must NOT tear down the list being triaged —
    // the popover stays open and the row animates instead.
    expect(onClose).not.toHaveBeenCalled();
  });

  test('a refused decision is explained on the row that was acted on', () => {
    const stamp = new Date().toISOString();
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        priority: 'high',
        status: 'delivered',
        actions: [{ id: 'decline', label: 'Deny', variant: 'danger' }],
        createdAt: stamp,
        updatedAt: stamp,
      },
      {
        id: 'other',
        source: 'scheduler',
        category: 'job',
        title: 'Backup finished',
        priority: 'normal',
        status: 'delivered',
        createdAt: stamp,
        updatedAt: stamp,
      },
    ];
    action.mockImplementation(
      (_vars: unknown, options: { onError?: (error: unknown) => void }) =>
        options.onError?.(new Error('Notification action is unavailable')),
    );
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));

    const failure = screen.getByTestId('decision-error');
    expect(failure.textContent).toMatch(/already answered/i);
    // On THAT row — not a banner over the tray that cannot say which.
    const row = failure.closest('.notification-history__item');
    expect(row?.textContent).toContain('Approval needed');
    expect(row?.textContent).not.toContain('Backup finished');
    // A refusal is not retried blindly; the way forward is the chat.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  test('a network failure on a decision offers to try it again', () => {
    const stamp = new Date().toISOString();
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        priority: 'high',
        status: 'delivered',
        actions: [{ id: 'decline', label: 'Deny', variant: 'danger' }],
        createdAt: stamp,
        updatedAt: stamp,
      },
    ];
    action.mockImplementationOnce(
      (_vars: unknown, options: { onError?: (error: unknown) => void }) =>
        options.onError?.(new TypeError('Failed to fetch')),
    );
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(screen.getByTestId('decision-error').textContent).toMatch(
      /Couldn't reach Station/,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(action).toHaveBeenCalledTimes(2);
    expect(action.mock.calls[1]?.[0]).toEqual({
      actionId: 'decline',
      id: 'notif-1',
    });
  });

  test('dismiss collapses the row into an undo affordance instead of closing', () => {
    notifications = [
      {
        id: 'notif-2',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        body: 'Workspace Agent wants to use fs.read.',
        priority: 'high',
        status: 'delivered',
        actions: [{ id: 'decline', label: 'Deny', variant: 'danger' }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const onClose = vi.fn();
    render(
      <NotificationHistory
        isOpen={true}
        onClose={onClose}
        onViewAll={vi.fn()}
      />,
    );

    chooseRowAction('Dismiss');

    // The dismissal is held, not committed, and the panel stays open.
    expect(screen.getByText('Notification dismissed')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(dismiss).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByText('Notification dismissed')).toBeNull();
    expect(dismiss).not.toHaveBeenCalled();
  });

  test('treats an incomplete attention response as empty instead of crashing the shell', () => {
    attention = {} as AttentionProjection;

    render(
      <NotificationHistory
        isOpen={true}
        onClose={vi.fn()}
        onViewAll={vi.fn()}
      />,
    );

    expect(screen.getByText('All caught up')).toBeTruthy();
  });

  test('groups actionable items before recent activity without duplicating projected approvals', () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'approval:notif-1',
          kind: 'approval',
          title: 'Approval needed',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-1',
          source: {
            notificationId: 'notif-1',
            notificationSource: 'approval-inbox',
          },
          actions: [],
        },
      ],
    };
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        priority: 'high',
        status: 'delivered',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: 'ordinary',
        source: 'scheduler',
        category: 'job',
        title: 'Job failed',
        priority: 'normal',
        status: 'delivered',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];

    render(
      <NotificationHistory
        isOpen={true}
        onClose={vi.fn()}
        onViewAll={vi.fn()}
      />,
    );

    // archive#3222: the attention tab names the badge's own number, so a
    // reader arriving from "Notifications, 1 need attention" is shown one row
    // and told that is all of them. It opens first because it is non-empty.
    expect(tabLabels()).toEqual(['Needs attention 1', 'Activity']);
    expect(selectedTab()).toBe('Needs attention 1');
    expect(screen.getAllByText('Approval needed')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByText('Job failed')).toBeTruthy();
    // The projected approval is not repeated as activity.
    expect(screen.queryByText('Approval needed')).toBeNull();
  });

  /**
   * #765 D5: a pending pairing request projects as an attention item and keeps
   * its stored notification. The popover used to suppress only approval
   * mirrors, so the pairing row rendered twice: actionable under "Needs
   * attention" and again as passive activity — and, because suppression ran
   * inside the row budget, the duplicate could also displace a real activity
   * row the reader was supposed to see.
   */
  test('suppresses a pending pairing mirror before the recent-activity row budget', () => {
    const timestamp = Date.parse(new Date().toISOString());
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'device-pairing:pair-1',
          kind: 'device-pairing',
          title: 'A device is asking to pair',
          body: 'Test Phone is waiting for approval on this Station.',
          createdAt: new Date(timestamp).toISOString(),
          updatedAt: new Date(timestamp).toISOString(),
          deviceName: 'Test Phone',
          viewerCanDecide: true,
          openHref: '/connections',
          source: { requestId: 'pair-1', notificationId: 'pairing-notif' },
        },
      ],
    };
    notifications = [
      {
        id: 'pairing-notif',
        source: 'device-pairing',
        category: 'pairing-request',
        title: 'A device is asking to pair',
        priority: 'high',
        status: 'delivered',
        createdAt: new Date(timestamp).toISOString(),
        updatedAt: new Date(timestamp).toISOString(),
      },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `ordinary-${index}`,
        source: 'scheduler' as const,
        category: 'job' as const,
        title: `Job ${index}`,
        priority: 'normal' as const,
        status: 'delivered' as const,
        createdAt: new Date(timestamp - (index + 1) * 1000).toISOString(),
        updatedAt: new Date(timestamp - (index + 1) * 1000).toISOString(),
      })),
    ];

    render(
      <NotificationHistory
        isOpen={true}
        onClose={vi.fn()}
        onViewAll={vi.fn()}
      />,
    );

    // One row, in attention only.
    expect(screen.getAllByText('A device is asking to pair')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.queryByText('A device is asking to pair')).toBeNull();
    // All five activity slots go to real activity. Without suppression the
    // mirror would have taken one of them and only four of these would render.
    expect(screen.getAllByText(/^Job \d$/)).toHaveLength(5);
  });

  test('keeps the activity tab reachable when attention is the only content', () => {
    const timestamp = new Date().toISOString();
    attention = {
      pendingCount: 1,
      items: [
        {
          id: 'needs_input:thread-1',
          kind: 'needs_input',
          title: 'Input needed',
          createdAt: timestamp,
          updatedAt: timestamp,
          openHref: '/?surface=activity&session=thread-1',
          source: { threadId: 'thread-1' },
        },
      ],
    };

    render(
      <NotificationHistory
        isOpen={true}
        onClose={vi.fn()}
        onViewAll={vi.fn()}
      />,
    );

    expect(tabLabels()).toEqual(['Needs attention 1', 'Activity']);
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(selectedTab()).toBe('Activity');
    expect(screen.getByText('No recent activity')).toBeTruthy();
  });
});

/**
 * archive#3222 / archive#3227 A5 — the popover under the bell badge.
 *
 * `AttentionProjection.items` deliberately KEEPS acknowledged items
 * (`attention-projection.ts:225-228`) while `pendingCount` — the badge — counts
 * only the unacknowledged ones (`:229`). The popover used to render
 * `items.slice(0, 5)` under an `<h2>Needs attention</h2>`, so it claimed
 * attention for rows the badge had already stopped counting and truncated at
 * five with nothing said.
 *
 * The fix is the page's fix, not a second one: the section renders the badge's
 * own population and labels it through `attentionCountLabel`, the same helper
 * `AttentionSection` uses, which forces a `"5 of 9"` pair the moment the
 * rendered rows stop being the whole pending set.
 */
/**
 * B3: this panel shares `useMenuFocus` with the shell's real menus, and that
 * hook's roving-focus effect swallows Arrow/Home/End with `preventDefault`. This
 * container is NOT a menu — it is a scrolling list of headings and per-card
 * Allow/Deny buttons — so applying menu keys to it killed keyboard scrolling
 * outright and made focus wrap between two destructive actions. The hook gates
 * that effect on the container's own `role`, and this is the side of the gate
 * the shell's menus cannot prove.
 */
describe('NotificationHistory keeps the Arrow keys it never asked for', () => {
  function renderPanelWithTwoActions() {
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        body: 'Workspace Agent wants to use fs.read.',
        priority: 'high',
        status: 'delivered',
        actions: [
          { id: 'allow', label: 'Allow' },
          { id: 'decline', label: 'Deny', variant: 'danger' },
        ],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    return document.querySelector('.notification-history') as HTMLElement;
  }

  test('declares no menu role, so the panel is not a menu to navigate', () => {
    // The premise for everything below, and the fact the hook keys on.
    expect(renderPanelWithTwoActions().getAttribute('role')).toBeNull();
  });

  test('ArrowDown is not prevented, so the list can still be scrolled', () => {
    const panel = renderPanelWithTwoActions();

    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      const event = createEvent.keyDown(panel, { key });
      fireEvent(panel, event);
      expect(
        event.defaultPrevented,
        `"${key}" belongs to the scroll container, not to a menu`,
      ).toBe(false);
    }
  });

  test('ArrowDown moves no focus, so it cannot wrap between Allow and Deny', () => {
    const panel = renderPanelWithTwoActions();
    const allow = screen.getByRole('button', { name: 'Allow' });
    allow.focus();
    expect(document.activeElement).toBe(allow);

    fireEvent.keyDown(panel, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(allow);
    fireEvent.keyDown(panel, { key: 'End' });
    expect(document.activeElement).toBe(allow);
  });
});

describe('NotificationHistory dismisses on Escape (SH-07)', () => {
  test('Escape from a row control closes the desktop bell once', () => {
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        body: 'Workspace Agent wants to use fs.read.',
        priority: 'high',
        status: 'delivered',
        actions: [{ id: 'allow', label: 'Allow' }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const onClose = vi.fn();
    render(
      <NotificationHistory isOpen onClose={onClose} onViewAll={vi.fn()} />,
    );
    const allow = screen.getByRole('button', { name: 'Allow' });
    allow.focus();
    fireEvent.keyDown(allow, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('NotificationHistory attention section agrees with the badge', () => {
  const stamp = '2026-08-18T09:00:00.000Z';

  function failed(index: number, acknowledged?: string) {
    return {
      id: `session-failed:thread-${index}`,
      kind: 'session-failed' as const,
      title: `Session ${index} failed`,
      createdAt: stamp,
      updatedAt: stamp,
      openHref: `/?surface=activity&session=thread-${index}`,
      source: { threadId: `thread-${index}` },
      ...(acknowledged ? { acknowledgedAt: acknowledged } : {}),
    };
  }

  function open() {
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
  }

  /** The attention tab's label, or null when it names no count. */
  function attentionHeading(): string | null {
    const label =
      tabLabels().find((text) => text.startsWith('Needs attention')) ?? null;
    return label === 'Needs attention' ? null : label;
  }

  test("nothing narrowed: the heading shows the badge's own number", () => {
    // The badge reads 2 and every pending row fits, so there is one
    // population and one number — the pair would be noise here.
    attention = { pendingCount: 2, items: [failed(1), failed(2)] };
    open();

    expect(attentionHeading()).toBe('Needs attention 2');
    expect(screen.getByText('Session 1 failed')).toBeTruthy();
    expect(screen.getByText('Session 2 failed')).toBeTruthy();
  });

  test('truncation announces itself instead of dropping four rows in silence', () => {
    // Badge 9, popover room for 5. The reader must be able to see that the
    // list under the badge they just clicked is not the whole of it.
    attention = {
      pendingCount: 9,
      items: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((index) => failed(index)),
    };
    open();

    expect(attentionHeading()).toBe('Needs attention 5 of 9');
    expect(screen.getByText('Session 5 failed')).toBeTruthy();
    expect(screen.queryByText('Session 6 failed')).toBeNull();
    // ...and says so beside the list, with the way to the rest.
    expect(screen.getByRole('status').textContent).toMatch(/Showing 5 of 9/);
  });

  test('all acknowledged: the badge is gone, so nothing may claim attention', () => {
    // `items` still carries the history; `pendingCount` is 0 and the header
    // bell renders no badge at all. A populated "Needs attention" section
    // underneath it is the section asserting a state the data does not carry.
    attention = {
      pendingCount: 0,
      items: [failed(1, stamp), failed(2, stamp), failed(3, stamp)],
    };
    open();

    expect(attentionHeading()).toBeNull();
    expect(screen.queryByText('Session 1 failed')).toBeNull();
    expect(screen.getByText('All caught up')).toBeTruthy();
  });

  test('an acknowledged row is dropped, not shown beside the live ones', () => {
    attention = {
      pendingCount: 1,
      items: [failed(1, stamp), failed(2)],
    };
    open();

    expect(attentionHeading()).toBe('Needs attention 1');
    expect(screen.queryByText('Session 1 failed')).toBeNull();
    expect(screen.getByText('Session 2 failed')).toBeTruthy();
  });

  test('acknowledged rows do not consume the five visible slots', () => {
    // The slice runs over the PENDING list, so four acked rows cannot push a
    // live one off the bottom — the old `items.slice(0, 5)` let them.
    attention = {
      pendingCount: 2,
      items: [
        failed(1, stamp),
        failed(2, stamp),
        failed(3, stamp),
        failed(4, stamp),
        failed(5, stamp),
        failed(6),
        failed(7),
      ],
    };
    open();

    expect(attentionHeading()).toBe('Needs attention 2');
    expect(screen.getByText('Session 6 failed')).toBeTruthy();
    expect(screen.getByText('Session 7 failed')).toBeTruthy();
  });

  test('a server pendingCount that disagrees is shown, never clamped away', () => {
    // Same contract as `attentionCountLabel`'s docblock: two pending rows
    // rendered under a badge reading 3 is drift, and a pair that says so is
    // the only honest render of it.
    attention = { pendingCount: 3, items: [failed(1), failed(2)] };
    open();

    expect(attentionHeading()).toBe('Needs attention 2 of 3');
  });
});

describe('NotificationHistory undo window', () => {
  /**
   * The destructive half of the dismiss feature had no direct coverage: whether
   * the dismissal ACTUALLY commits once the undo window elapses, whether Undo
   * genuinely cancels it, and whether an unmount with a pending timer commits
   * exactly once rather than double-firing with the timer.
   */
  function renderOne() {
    notifications = [
      {
        id: 'notif-undo',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        body: 'Workspace Agent wants to use fs.read.',
        priority: 'high',
        status: 'delivered',
        actions: [{ id: 'decline', label: 'Deny', variant: 'danger' }],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const utils = render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    dismiss.mockClear();
    return utils;
  }

  test('the dismissal commits once the undo window elapses', () => {
    vi.useFakeTimers();
    try {
      renderOne();
      chooseRowAction('Dismiss');
      expect(dismiss).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(4000);
      });

      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(dismiss).toHaveBeenCalledWith('notif-undo');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a focused dismissal keeps other notifications visible while the server saves it', async () => {
    vi.useFakeTimers();
    try {
      const view = renderOne();
      const close = vi.fn();
      notifications = [
        ...notifications,
        {
          ...notifications[0],
          id: 'remaining',
          title: 'Remaining notification',
        },
      ];
      view.rerender(
        <NotificationHistory isOpen onClose={close} onViewAll={vi.fn()} />,
      );
      let confirm: (() => void) | undefined;
      dismiss.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            confirm = resolve;
          }),
      );
      const menuItem = openRowAction('Dismiss', { index: 0 });
      menuItem.focus();
      fireEvent.click(menuItem);
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
      expect(screen.getByText('Remaining notification')).toBeTruthy();
      expect(close).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(4000);
      });
      expect(screen.queryByText('Approval needed')).toBeNull();
      expect(screen.getByText('Dismissing notification…')).toBeTruthy();
      await act(async () => {
        confirm?.();
      });
      expect(screen.queryByText('Approval needed')).toBeNull();
      expect(screen.getByText('Remaining notification')).toBeTruthy();
      expect(close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('Undo cancels the commit permanently, not just until the timer fires', () => {
    vi.useFakeTimers();
    try {
      renderOne();
      chooseRowAction('Dismiss');
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

      act(() => {
        vi.advanceTimersByTime(10_000);
      });

      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('unmounting with a pending dismissal commits it exactly once', () => {
    vi.useFakeTimers();
    try {
      const { unmount } = renderOne();
      chooseRowAction('Dismiss');

      // Closing the panel must not silently cancel what the user asked for...
      unmount();
      expect(dismiss).toHaveBeenCalledTimes(1);

      //.and the pending timer must not then fire a second commit.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(dismiss).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * archive#1780 — the finding this slice closes.
 *
 * The popover renders `notifications minus attention-projected`. When the
 * attention projection correctly drops an unanswerable session's card, its
 * still-`delivered` notification lands here — and used to arrive with live
 * Allow/Deny buttons that dispatch into a guaranteed server rejection. The
 * fix is annotation, not a second suppression: suppressing on one surface
 * while another offers the action is the exact mechanism that produced the
 * finding (ADR 0012).
 */
describe('NotificationHistory answerability annotation', () => {
  const observation = {
    answerable: false,
    qualification: 'provider_absent',
    observedBy: 'station-7f3a',
    observedAt: '2026-08-03T12:04:03.000Z',
  } as const;

  function strandedSession(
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

  function strandedApproval(threadId = 'thread-dead'): Notification {
    return {
      id: 'notif-stranded',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Approval needed',
      body: 'Workspace Agent wants to use fs.read.',
      priority: 'high',
      status: 'delivered',
      actions: [
        { id: 'accept', label: 'Allow', variant: 'primary' },
        { id: 'decline', label: 'Deny', variant: 'danger' },
      ],
      metadata: { requestKind: 'orchestration', threadId },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  function open() {
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
  }

  beforeEach(() => {
    notifications = [strandedApproval()];
    sessions = [strandedSession(observation)];
    sessionsSettled = true;
  });

  test('AC1: the stranded approval renders with disabled actions and the observation', () => {
    open();
    const allow = screen.getByRole('button', { name: 'Allow' });
    const deny = screen.getByRole('button', { name: 'Deny' });
    expect((allow as HTMLButtonElement).disabled).toBe(true);
    expect((deny as HTMLButtonElement).disabled).toBe(true);

    const notice = screen.getByTestId('notification-answerability').textContent;
    // Which arm, whose process, and WHEN. Dropping any one of the three
    // turns the record of an observation back into a timeless label.
    expect(notice).toContain("no adapter for provider 'acme'");
    expect(notice).toContain('station-7f3a');
    expect(notice).toContain('2026-08-03T12:04:03.000Z');
  });

  test('the disabled action points a screen reader at the reason (review L3)', () => {
    // A disabled button announces only "dimmed". The basis was on screen for
    // a sighted reader and inaudible to everyone else — the same
    // "render the basis" contract, one modality over.
    open();
    const allow = screen.getByRole('button', { name: 'Allow' });
    const describedBy = allow.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(
      document.getElementById(describedBy as string)?.textContent,
    ).toContain('station-7f3a');
  });

  test('an enabled action describes nothing — no dangling reference', () => {
    sessions = [strandedSession({ answerable: true })];
    open();
    expect(
      screen
        .getByRole('button', { name: 'Allow' })
        .getAttribute('aria-describedby'),
    ).toBeNull();
  });

  test('AC2 (anti-filter): the row is PRESENT — disappearance is the rejection case', () => {
    open();
    expect(screen.getByText('Approval needed')).toBeTruthy();
    expect(screen.queryByText('No recent activity')).toBeNull();
  });

  test('AC1 rejection path: a click on a disabled action dispatches nothing', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(action).not.toHaveBeenCalled();
  });

  test('AC3: Dismiss stays live — a dismissal IS a user decision', () => {
    open();
    const dismissItem = openRowAction('Dismiss');
    expect(dismissItem.disabled).toBe(false);
    fireEvent.click(dismissItem);
    expect(screen.getByText('Notification dismissed')).toBeTruthy();
  });

  test('AC4 (self-heal): a later poll saying answerable re-enables with no repair step', () => {
    // Nothing was written when the row was annotated, so recovery is a
    // re-read — this is the whole reason ADR 0012 projects rather than
    // persists an observation.
    sessions = [strandedSession({ answerable: true })];
    open();
    expect(
      (screen.getByRole('button', { name: 'Allow' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(screen.queryByTestId('notification-answerability')).toBeNull();
  });

  test('AC5 (control): a live approval renders unchanged with enabled actions', () => {
    sessions = [strandedSession({ answerable: true })];
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(action).toHaveBeenCalledWith(
      {
        actionId: 'decline',
        id: 'notif-stranded',
      },
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  test('a session the settled read does not list renders the explicit unknown gap, actions untouched', () => {
    // "Could not look" is not "nothing can answer this": the row is
    // annotated with the gap and NOT gated, because a surface with no
    // observation has no standing to disable an action.
    notifications = [strandedApproval('thread-not-listed')];
    open();
    expect(
      screen.getByTestId('notification-answerability').textContent,
    ).toContain('Answerability unknown');
    expect(
      (screen.getByRole('button', { name: 'Allow' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  test('an unsettled sessions read annotates nothing at all', () => {
    sessionsSettled = false;
    sessions = [];
    open();
    expect(screen.queryByTestId('notification-answerability')).toBeNull();
  });

  test('a registry-kind approval is left entirely alone', () => {
    notifications = [
      { ...strandedApproval(), metadata: { requestKind: 'registry' } },
    ];
    open();
    expect(screen.queryByTestId('notification-answerability')).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Allow' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  /**
   * "All caught up" is a claim about the data, not a default. The panel now
   * mounts on first open (archive#2751) rather than living for the app's
   * lifetime, so its first paint genuinely has nothing yet — and a cache
   * eviction returns it to that state later. Asserting an empty inbox while
   * the fetch is still in flight would state something the component has not
   * derived, which is exactly the defect class this repo treats as serious.
   */
  test('shows loading rather than claiming "All caught up" before data arrives', () => {
    listsLoading = true;
    notifications = [];
    attention = { items: [], pendingCount: 0 };

    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    expect(
      screen.getByRole('status', { name: 'Loading notifications' }),
    ).toBeTruthy();
    expect(screen.queryByText('All caught up')).toBeNull();
  });
});

/**
 * `notificationsError ?? attentionError` renders `ErrorState`
 * before the empty branch, before this fix "All caught up" — the most
 * definitive empty state in the app — rendered over a query that failed.
 * The panel ORs the two sources, so each is pinned independently: either
 * query erroring alone must surface the failure, not just both together.
 */
describe('NotificationHistory error state (Review H1)', () => {
  test('a notifications-read failure renders the error state, not "All caught up"', () => {
    notificationsError = new Error('notifications read failed');
    notifications = [];
    attention = { items: [], pendingCount: 0 };

    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText("Couldn't load notifications")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('All caught up')).toBeNull();
  });

  test('an attention-read failure alone also renders the error state', () => {
    attentionError = new Error('attention read failed');
    notifications = [];
    attention = { items: [], pendingCount: 0 };

    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText("Couldn't load notifications")).toBeTruthy();
    expect(screen.getByText('Try again in a moment.')).toBeTruthy();
    expect(screen.queryByText('All caught up')).toBeNull();
  });

  // The positive control for both the loading and the error negatives.
  test('a settled-empty read renders "All caught up", with no loading or error state', () => {
    listsLoading = false;
    notifications = [];
    attention = { items: [], pendingCount: 0 };

    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    expect(screen.getByText('All caught up')).toBeTruthy();
    expect(
      screen.queryByRole('status', { name: 'Loading notifications' }),
    ).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('clicking Retry refetches both notifications and attention', () => {
    notificationsError = new Error('notifications read failed');

    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetchNotifications).toHaveBeenCalledTimes(1);
    expect(refetchAttention).toHaveBeenCalledTimes(1);
  });
});

test('an accepted approval opens its conversation rather than the Activity session detail', async () => {
  const timestamp = '2026-10-09T00:00:00.000Z';
  attention = {
    pendingCount: 1,
    items: [
      {
        id: 'approval:open-chat',
        kind: 'approval',
        title: 'Approval needed',
        createdAt: timestamp,
        updatedAt: timestamp,
        openHref: '/?surface=activity&session=approval-owning-thread',
        source: {
          notificationId: 'open-chat',
          notificationSource: 'approval-inbox',
        },
        actions: [{ id: 'accept', label: 'Approve', variant: 'primary' }],
      },
    ],
  };
  const close = vi.fn();
  render(<NotificationHistory isOpen onClose={close} onViewAll={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  expect(navigationStore.getSnapshot().activeChat).not.toBe(
    'approval-owning-thread',
  );
  const options = action.mock.calls.at(-1)?.[1];
  options.onSuccess();
  expect(navigationStore.getSnapshot().activeChat).toBe(
    'approval-owning-thread',
  );
  expect(navigationStore.getSnapshot().isDockOpen).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
});

test('a recent approval decision answers in place while Attention has no projection', () => {
  sessionsSettled = false;
  listsLoading = true;
  notifications = [
    {
      id: 'recent-approval',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Recent approval',
      status: 'delivered',
      priority: 'high',
      createdAt: '2026-10-09T00:00:00Z',
      updatedAt: '2026-10-09T00:00:00Z',
      actions: [{ id: 'accept', label: 'Approve recent' }],
      metadata: { link: '/?surface=activity&session=recent-approval-thread' },
    },
  ];
  const close = vi.fn();
  render(<NotificationHistory isOpen onClose={close} onViewAll={vi.fn()} />);
  const before = navigationStore.getSnapshot();
  fireEvent.click(screen.getByRole('button', { name: 'Approve recent' }));
  expect(action).toHaveBeenCalled();
  action.mock.calls.at(-1)?.[1].onSuccess();
  // The decision does not take the person to the chat or close the tray.
  expect(navigationStore.getSnapshot().activeChat).toBe(before.activeChat);
  expect(navigationStore.getSnapshot().activeChat).not.toBe(
    'recent-approval-thread',
  );
  expect(close).not.toHaveBeenCalled();
});

test('the scheduler notice opens Automations after its action succeeds', () => {
  navigationStore.navigate('/notifications');
  notifications = [
    {
      id: 'round3-notice',
      source: 'scheduler',
      category: 'job-failure',
      title: 'An automation failed',
      body: 'Open Automations to see the work you can access.',
      priority: 'high',
      status: 'delivered',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      scheduledAt: null,
      deliveredAt: new Date().toISOString(),
      actions: [{ id: 'view-scheduler', label: 'View Automations' }],
      metadata: { link: '/automations' },
    },
  ];
  const close = vi.fn();
  render(<NotificationHistory isOpen onClose={close} onViewAll={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'View Automations' }));
  expect(action).toHaveBeenCalled();
  expect(navigationStore.getSnapshot().pathname).toBe('/notifications');
  expect(close).not.toHaveBeenCalled();
  action.mock.calls.at(-1)![1].onSuccess();
  expect(navigationStore.getSnapshot().pathname).toBe('/automations');
  expect(close).toHaveBeenCalledOnce();
});

describe('NotificationHistory snooze (Feature Preview)', () => {
  const stamp = new Date().toISOString();
  const failure = {
    id: 'session-failed:thread-1',
    kind: 'session-failed' as const,
    title: 'Session one failed',
    createdAt: stamp,
    updatedAt: stamp,
    openHref: '/?surface=activity&session=thread-1',
    source: { threadId: 'thread-1' },
  };
  const job = (
    id: string,
    extra: Partial<Notification> = {},
  ): Notification => ({
    id,
    source: 'scheduler',
    category: 'job',
    title: `Job ${id}`,
    priority: 'normal',
    status: 'delivered',
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
  });
  afterEach(() => {
    snoozePreviews = [];
    snoozeAttention.mockReset();
    snoozeNotification.mockReset();
  });

  test('with the preview off, no row offers snooze', () => {
    attention = { pendingCount: 1, items: [failure] };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    expect(openRowAction('Mark done')).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /^In 1 hour/ })).toBeNull();
  });

  test('a preset snoozes the attention item until that instant', () => {
    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    attention = { pendingCount: 1, items: [failure] };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    chooseRowAction('In 1 hour');

    expect(snoozeAttention).toHaveBeenCalledTimes(1);
    const [vars] = snoozeAttention.mock.calls[0] ?? [];
    expect(vars.itemId).toBe('session-failed:thread-1');
    const ahead = Date.parse(vars.until) - Date.now();
    expect(ahead).toBeGreaterThan(59 * 60 * 1000);
    expect(ahead).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  test('an activity row snoozes through the stored-notification snooze', () => {
    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    notifications = [job('a')];
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );

    chooseRowAction('Tomorrow morning');

    expect(snoozeAttention).not.toHaveBeenCalled();
    expect(snoozeNotification.mock.calls[0]?.[0]).toMatchObject({ id: 'a' });
  });

  test('a snoozed notification is not recent activity while the preview is on', () => {
    const later = new Date(Date.now() + 3_600_000).toISOString();
    notifications = [
      job('due'),
      job('later', { status: 'pending', scheduledAt: later }),
    ];

    snoozePreviews = [{ id: 'attention-snooze', enabled: true }];
    const view = render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    expect(screen.getByText('Job due')).toBeTruthy();
    expect(screen.queryByText('Job later')).toBeNull();
    view.unmount();

    // Off, nothing about the list changes.
    snoozePreviews = [];
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    expect(screen.getByText('Job later')).toBeTruthy();
  });
});

test('dismissing an approval row holds it for Undo', () => {
  const stamp = new Date().toISOString();
  attention = {
    pendingCount: 1,
    items: [
      {
        id: 'approval:notif-u',
        kind: 'approval',
        title: 'Approve the deploy',
        createdAt: stamp,
        updatedAt: stamp,
        source: {
          notificationId: 'notif-u',
          notificationSource: 'approval-inbox',
        },
        actions: [{ id: 'accept', label: 'Allow', variant: 'primary' }],
      },
    ],
  };
  render(<NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />);
  chooseRowAction('Mark done');
  expect(screen.getByText('Marked done')).toBeTruthy();
  expect(screen.queryByText('Approve the deploy')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByText('Approve the deploy')).toBeTruthy();
  expect(dismiss).not.toHaveBeenCalled();
  resetUndoableActionsForTest();
  toastStore.clear();
});

test('an approval row marked done uses the shared Undo notice, not a timer of its own', () => {
  const stamp = new Date().toISOString();
  attention = {
    pendingCount: 1,
    items: [
      {
        id: 'approval:notif-s',
        kind: 'approval',
        title: 'Approve the release',
        createdAt: stamp,
        updatedAt: stamp,
        source: {
          notificationId: 'notif-s',
          notificationSource: 'approval-inbox',
        },
        actions: [{ id: 'accept', label: 'Allow', variant: 'primary' }],
      },
    ],
  };
  toastStore.clear();
  render(<NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />);
  chooseRowAction('Mark done');
  expect(
    toastStore
      .getSnapshot()
      .filter((toast) => toast.id.startsWith('undoable-')),
  ).toHaveLength(1);
  resetUndoableActionsForTest();
  toastStore.clear();
});

describe('NotificationHistory on a phone (#4404 A43)', () => {
  test('opens as a dialog sheet over a backdrop, and the backdrop closes it', () => {
    phone.isMobile = true;
    const onClose = vi.fn();
    render(
      <NotificationHistory
        isOpen={true}
        onClose={onClose}
        onViewAll={vi.fn()}
      />,
    );
    const sheet = screen.getByRole('dialog', { name: 'Notifications' });
    expect(sheet.classList).toContain('notification-history--sheet');
    fireEvent.pointerDown(sheet.parentElement!);
    expect(onClose).toHaveBeenCalled();
  });

  test('stays a popover without a backdrop on desktop', () => {
    render(
      <NotificationHistory
        isOpen={true}
        onClose={vi.fn()}
        onViewAll={vi.fn()}
      />,
    );
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBe(null);
  });
});

test('shows the project and agent display identities beside a session failure', () => {
  identityCatalog.agents = [{ slug: 'reviewer', name: 'Build reviewer' }];
  identityCatalog.projects = [
    { slug: 'station', id: 'station', name: 'Station' },
  ];
  const stamp = new Date().toISOString();
  attention = {
    pendingCount: 1,
    items: [
      {
        id: 'session-failed:review',
        kind: 'session-failed',
        title: 'Run main qualification',
        body: 'Command execution failed',
        projectSlug: 'station',
        agent: 'reviewer',
        engine: 'claude',
        openHref: '/?chat=review&dock=open',
        source: { threadId: 'review' },
        createdAt: stamp,
        updatedAt: stamp,
      },
    ],
  };
  render(<NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />);
  expect(
    screen.getByRole('link', { name: 'Run main qualification' }),
  ).toBeTruthy();
  expect(screen.getByText('Build reviewer')).toBeTruthy();
  expect(screen.getByText('Station')).toBeTruthy();
  expect(screen.getByTestId('attention-cause').textContent).toContain(
    'Command execution failed',
  );
});

describe('a failed-session row leads with its next step', () => {
  const stamp = new Date().toISOString();
  const failed = (extra: Record<string, unknown> = {}) => ({
    id: 'session-failed:next',
    kind: 'session-failed' as const,
    title: 'Ship the fix',
    body: 'Command execution failed',
    engine: 'claude',
    openHref: '/?chat=next&dock=open',
    source: { threadId: 'next' },
    createdAt: stamp,
    updatedAt: stamp,
    ...extra,
  });

  test('its footer offers Open session, and Mark done lives only in the row menu', () => {
    attention = { pendingCount: 1, items: [failed()] };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    expect(screen.getByRole('link', { name: 'Open session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull();
    expect(openRowAction('Mark done').getAttribute('role')).toBe('menuitem');
  });

  test('a failure with its own recovery offers that recovery instead of Open session', () => {
    attention = {
      pendingCount: 1,
      items: [failed({ body: AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE })],
    };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    const recovery = screen.getByRole('link', { name: 'Open providers' });
    expect(recovery.getAttribute('href')).toBe('/customize/providers');
    expect(
      screen.getAllByRole('link', { name: 'Open providers' }),
    ).toHaveLength(1);
    expect(screen.queryByRole('link', { name: 'Open session' })).toBeNull();
  });

  test('the row mark draws the engine that ran it, with the failure as its badge', () => {
    attention = { pendingCount: 1, items: [failed()] };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    const mark = screen.getByTestId('inbox-mark-engine');
    expect(mark.querySelector('[data-brand-key="claude"]')).not.toBeNull();
    expect(mark.querySelector('.inbox-mark--negative')).not.toBeNull();
  });

  test('on a phone with swipe actions on, the swipe shortcut offers Mark done with Undo', () => {
    phone.isMobile = true;
    swipePreview.on = true;
    attention = { pendingCount: 1, items: [failed()] };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    // The phone bell is a sheet portalled onto the document.
    const rail = document.querySelector<HTMLElement>(
      '.notification-history__swipe-actions',
    );
    expect(rail).not.toBeNull();
    const done = within(rail!).getByRole('button', {
      name: 'Mark done',
      hidden: true,
    });
    fireEvent.click(done);
    expect(screen.queryByText('Ship the fix')).toBeNull();
    expect(screen.getByText('Marked done')).toBeTruthy();
    expect(acknowledge).not.toHaveBeenCalled();
    resetUndoableActionsForTest();
    toastStore.clear();
  });

  test('an engine this build has no mark for keeps the plain kind tile', () => {
    attention = { pendingCount: 1, items: [failed({ engine: 'acp' })] };
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    expect(screen.queryByTestId('inbox-mark-engine')).toBeNull();
  });
});

/**
 * Mark done in the bell is the Notifications page's Mark done: the write waits
 * behind the notice's Undo, and the failed run's notification goes with its row.
 */
describe('NotificationHistory Mark done offers Undo', () => {
  const stamp = new Date().toISOString();
  const failure = {
    id: 'session-failed:thread-boom',
    kind: 'session-failed' as const,
    title: 'Upgrade the test runner',
    createdAt: stamp,
    updatedAt: stamp,
    openHref: '/?surface=activity&session=thread-boom',
    source: { threadId: 'thread-boom' },
  };
  const turnFailed: Notification = {
    id: 'pair',
    source: 'turn-completion',
    category: 'turn-failed',
    title: 'Your agent needs attention',
    priority: 'high',
    status: 'delivered',
    createdAt: stamp,
    updatedAt: stamp,
    metadata: { threadId: 'thread-boom' },
  };
  const undoNotices = () =>
    toastStore
      .getSnapshot()
      .filter((toast) => toast.id.startsWith('undoable-'));

  beforeEach(() => {
    toastStore.clear();
    attention = { pendingCount: 1, items: [failure] };
    notifications = [turnFailed];
  });
  afterEach(() => {
    resetUndoableActionsForTest();
    toastStore.clear();
  });

  test('the row collapses in place with an Undo notice, the bell stays open, and nothing is written yet', () => {
    const onClose = vi.fn();
    render(
      <NotificationHistory isOpen onClose={onClose} onViewAll={vi.fn()} />,
    );

    chooseRowAction('Mark done');

    expect(screen.queryByText('Upgrade the test runner')).toBeNull();
    expect(screen.getByText('Marked done')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(undoNotices()).toHaveLength(1);
    expect(undoNotices()[0]?.message).toBe('Marked done');
    expect(acknowledge).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  test('the row Undo runs the notice entry: one write cancelled, the notice closed', async () => {
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    chooseRowAction('Mark done');
    expect(undoNotices()).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText('Upgrade the test runner')).toBeTruthy();
    expect(undoNotices()).toHaveLength(0);
    expect(acknowledge).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  test('the notice Undo and the row stay one entry: the row follows the notice', async () => {
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    chooseRowAction('Mark done');

    act(() => {
      expect(undoLatestAction()).toBe(true);
    });

    expect(screen.getByText('Upgrade the test runner')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(acknowledge).not.toHaveBeenCalled();
  });

  test('two rows marked done both collapse in place, and the heading counts neither', () => {
    attention = {
      pendingCount: 2,
      items: [
        failure,
        {
          ...failure,
          id: 'session-failed:thread-two',
          title: 'Rotate the keys',
          source: { threadId: 'thread-two' },
        },
      ],
    };
    notifications = [];
    const onClose = vi.fn();
    render(
      <NotificationHistory isOpen onClose={onClose} onViewAll={vi.fn()} />,
    );

    // Each marked row collapses in place, so the next menu is the next row's.
    chooseRowAction('Mark done');
    chooseRowAction('Mark done');

    expect(screen.getAllByText('Marked done')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  test('Undo brings the row back and writes nothing', async () => {
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    chooseRowAction('Mark done');

    act(() => {
      expect(undoLatestAction()).toBe(true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByText('Upgrade the test runner')).toBeTruthy();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  test('the Activity tab omits both folded failure notices and keeps unrelated activity', () => {
    attention.items = [
      {
        ...failure,
        earlierFailureCount: 1,
        earlierFailureThreadIds: ['previous'],
      },
    ];
    notifications = [
      turnFailed,
      { ...turnFailed, id: 'earlier', metadata: { threadId: 'previous' } },
      {
        ...turnFailed,
        id: 'other',
        title: 'Other chat failed',
        metadata: { threadId: 'other' },
      },
    ];
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    expect(screen.getByText('Failed 2 times in this chat')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.queryByText('Your agent needs attention')).toBeNull();
    expect(screen.getByText('Other chat failed')).toBeTruthy();
  });

  test('when the notice closes, the failed run and its notification are marked done together', async () => {
    render(
      <NotificationHistory isOpen onClose={vi.fn()} onViewAll={vi.fn()} />,
    );
    chooseRowAction('Mark done');

    await act(async () => {
      for (const notice of undoNotices()) toastStore.dismiss(notice.id);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(acknowledge).toHaveBeenCalledWith('session-failed:thread-boom');
    expect(dismiss).toHaveBeenCalledWith('pair');
  });
});
