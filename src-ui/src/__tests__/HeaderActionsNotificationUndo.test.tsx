/**
 * @vitest-environment jsdom
 */

import type { AttentionProjection } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { resetUndoableActionsForTest } from '../components/undo/undoable-actions';
import { toastStore } from '../contexts/ToastContext';

const dismiss = vi.fn();
let notifications: Notification[] = [];
let attention: AttentionProjection = { items: [], pendingCount: 0 };

import { chooseRowAction } from './helpers/row-menu';

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionStatusDot: () => <span data-testid="connection-status" />,
  useConnectionStatus: () => ({ status: 'connected', reason: null }),
  useConnections: () => ({
    activeConnection: { name: 'Default' },
    connections: [],
  }),
}));

// Snooze is a Feature Preview; off unless a test turns it on.
const snoozePreviews: { id: string; enabled: boolean }[] = [];
const snoozeAttention = vi.fn();
const unsnoozeAttention = vi.fn();
const snoozeNotification = vi.fn();
vi.mock('../contexts/AgentsContext', () => ({
  useAgents: () => [],
}));
vi.mock('../contexts/ProjectsContext', () => ({
  useProjects: () => ({ projects: [] }),
}));

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  completeInboxUpdate: async (...args: unknown[]) => {
    dismiss(...args);
    return true;
  },
  LIVE_NOTIFICATION_STATUSES: ['pending', 'delivered'],
  useNotificationsQuery: () => ({ data: notifications, isLoading: false }),
  useAttentionQuery: () => ({ data: attention, isLoading: false }),
  useSchedulerJobs: () => ({ data: [], isPending: false, isLoading: false }),
  useDevicePresentation: () => undefined,
  usePersonNotificationsQuery: () => ({ data: [], isSuccess: true }),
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
  useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
  useDismissNotificationMutation: () => ({
    isPending: false,
    mutateAsync: async (id: string) => dismiss(id),
  }),
  useNotificationActionMutation: () => ({ isPending: false, mutate: vi.fn() }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'header-fixture',
    isCurrent: () => true,
  }),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

// A failed chat's row leads somewhere, which the app always provides.
vi.mock('../contexts/NavigationContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigationActions: () => ({ navigate: vi.fn() }),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ supervisesBundledServer: false }),
}));

vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
}));

import { HeaderActions } from '../components/header/HeaderActions';

function renderHeader(showNotifications: boolean, onClose = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  const view = render(
    <HeaderActions
      showHelp={false}
      showNotifications={showNotifications}
      showOverflow={false}
      userInitials="ST"
      onCloseHelp={vi.fn()}
      onCloseNotifications={onClose}
      onCloseOverflow={vi.fn()}
      onOpenConnections={vi.fn()}
      onOpenStation={() => {}}
      onOpenProfile={vi.fn()}
      onOpenHelp={vi.fn()}
      onOpenNotifications={vi.fn()}
      onToggleOverflow={vi.fn()}
      onViewAllNotifications={vi.fn()}
    />,
    { wrapper: Wrapper },
  );
  const rerenderWith = (next: boolean) =>
    view.rerender(
      <HeaderActions
        showHelp={false}
        showNotifications={next}
        showOverflow={false}
        userInitials="ST"
        onCloseHelp={vi.fn()}
        onCloseNotifications={onClose}
        onCloseOverflow={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenStation={() => {}}
        onOpenProfile={vi.fn()}
        onOpenHelp={vi.fn()}
        onOpenNotifications={vi.fn()}
        onToggleOverflow={vi.fn()}
        onViewAllNotifications={vi.fn()}
      />,
    );
  return { onClose, rerenderWith };
}

/** The panel arrives across a dynamic import, so its first paint is async. */
async function openPanel() {
  const handle = renderHeader(true);
  await screen.findByText(/^(Inbox|Needs you · 1)$/, {
    selector: '.notification-history__title',
  });
  return handle;
}

describe('HeaderActions + NotificationHistory — undo survives closing', () => {
  beforeEach(() => {
    resetUndoableActionsForTest();
    toastStore.clear();
    dismiss.mockReset();
    attention = { items: [], pendingCount: 0 };
    notifications = [
      {
        id: 'notif-1',
        source: 'turn-completion',
        category: 'turn-completed',
        completionRevision: 3,
        title: 'Automation finished',
        body: 'The daily report is ready.',
        priority: 'high',
        status: 'delivered',
        actions: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
  });

  test('a pending dismissal is still undoable after closing and reopening', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { onClose, rerenderWith } = await openPanel();

      chooseRowAction('Mark done', {
        trigger: 'Actions for Automation finished',
        within:
          document.querySelector<HTMLElement>('.notification-history') ??
          undefined,
      });
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();

      // Close the way a user does: a press anywhere outside the popover.
      fireEvent.pointerDown(document.body);
      expect(onClose).toHaveBeenCalled();
      rerenderWith(false);

      // The undo window is still open, so nothing may have committed yet.
      expect(dismiss).not.toHaveBeenCalled();

      rerenderWith(true);
      expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();

      // And undoing it must cancel the commit outright, not merely delay it.
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
      act(() => {
        vi.advanceTimersByTime(13_000);
      });
      expect(dismiss).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('closing the page saves two shown updates and their related notification together', async () => {
    const time = notifications[0].updatedAt;
    attention = {
      items: [
        {
          id: 'session-failed:nightly',
          kind: 'session-failed',
          title: 'Nightly build',
          createdAt: time,
          updatedAt: time,
          openHref: '/?chat=nightly&dock=open',
          source: { threadId: 'nightly' },
        },
      ],
      pendingCount: 1,
    };
    notifications.push({
      ...notifications[0],
      id: 'mirror',
      category: 'turn-failed',
      metadata: { threadId: 'nightly' },
    });
    await openPanel();
    // The failed chat needs the person, the other one is finished.
    chooseRowAction('Mark done', {
      trigger: 'Actions for Nightly build',
      within:
        document.querySelector<HTMLElement>('.notification-history') ??
        undefined,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Mark these done' }));
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(2);
    expect(dismiss).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      // A closing page cannot wait for the first answer to send the next request.
      expect(dismiss).toHaveBeenCalledTimes(3);
      for (const target of [
        { kind: 'attention', id: 'session-failed:nightly', version: time },
        { kind: 'notification', id: 'mirror', revision: 3 },
        { kind: 'notification', id: 'notif-1', revision: 3 },
      ])
        expect(dismiss).toHaveBeenCalledWith(target, expect.anything(), {
          keepalive: true,
        });
    });
  });

  test('a dismissal left pending still commits once its window elapses', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { rerenderWith } = await openPanel();

      chooseRowAction('Mark done', {
        trigger: 'Actions for Automation finished',
        within:
          document.querySelector<HTMLElement>('.notification-history') ??
          undefined,
      });
      rerenderWith(false);

      const offer = toastStore
        .getSnapshot()
        .find((toast) => toast.message === 'Marking done…');
      expect(offer).toBeDefined();
      // The application's persistent notification rail exposes the notice
      // even after the bell closes.
      await act(async () => {
        toastStore.setVisible(offer!.id, true);
        await vi.advanceTimersByTimeAsync(13_000);
      });
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(dismiss).toHaveBeenCalledWith(
        { kind: 'notification', id: 'notif-1', revision: 3 },
        expect.anything(),
        { keepalive: true },
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
