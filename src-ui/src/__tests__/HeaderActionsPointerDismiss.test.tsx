/**
 * @vitest-environment jsdom
 */

/**
 * #2081: the notification bell could not close its own popover.
 *
 * The sequence, which no existing suite could see, because every one of them
 * fires `click` on its own and jsdom moves focus for neither the defect nor
 * the fix: pressing the bell while the popover is open is a `mousedown`
 * ANYWHERE OUTSIDE the popover, and `NotificationHistory`'s own
 * `useClickOutside` listens for exactly that on `document`
 * (`NotificationHistory.tsx:294-311`). It closes the popover, React flushes
 * that, and the bell's `click` then reads the already-false state and toggles
 * it straight back open. The control looked inert.
 *
 * The state under test therefore has to be REAL state, not a spy: a `vi.fn()`
 * records the call and never flushes anything, so the re-open — which is the
 * defect — cannot happen in front of it. The panel has to be the real one for
 * the same reason; the `useClickOutside` dismissal is the path this trigger
 * actually falls down, and a stub has none.
 *
 * `pointerClick` supplies the one step jsdom omits (focus moves on press) and
 * flushes React between the press and the click, so the click handler reads
 * post-dismissal state exactly as a browser's would. See `helpers/pointer.ts`.
 */

import type { AttentionProjection } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

let notifications: Notification[] = [];
let attention: AttentionProjection = { items: [], pendingCount: 0 };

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
  LIVE_NOTIFICATION_STATUSES: ['pending', 'delivered'],
  useNotificationsQuery: () => ({ data: notifications, isLoading: false }),
  useAttentionQuery: () => ({ data: attention, isLoading: false }),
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
  useOrchestrationSessionsQuery: () => ({ data: [], isSuccess: true }),
  useDismissNotificationMutation: () => ({ isPending: false, mutate: vi.fn() }),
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

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ supervisesBundledServer: false }),
}));

vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
}));

vi.mock('../components/header/HelpMenuController', () => ({
  default: () => null,
}));

import { HeaderActions } from '../components/header/HeaderActions';
import { pointerClick } from './helpers/pointer';

/**
 * The header with its notification state held for real.
 *
 * The two setters are `useHeaderViewModel`'s own shapes (`openNotifications`
 * and `closeNotifications`). The prop used to be a single functional toggle,
 * which was half of the defect: by the time `setState((current) => !current)`
 * ran it read the state a dismissal had already flushed, so it could not tell
 * "the user asked to close this" from "something closed it a moment ago and
 * the user is opening it again". The decision moved to the trigger, so this
 * side is now an idempotent open and an idempotent close.
 */
function Header() {
  const [showNotifications, setShowNotifications] = useState(false);
  return (
    <HeaderActions
      showHelp={false}
      showNotifications={showNotifications}
      showOverflow={false}
      userInitials="ST"
      onCloseHelp={vi.fn()}
      onCloseNotifications={() => setShowNotifications(false)}
      onCloseOverflow={vi.fn()}
      onOpenConnections={vi.fn()}
      onOpenStation={() => {}}
      onOpenProfile={vi.fn()}
      onOpenHelp={vi.fn()}
      onOpenNotifications={() => setShowNotifications(true)}
      onToggleOverflow={vi.fn()}
      onViewAllNotifications={vi.fn()}
    />
  );
}

function renderHeader() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  }
  return render(<Header />, { wrapper: Wrapper });
}

const panel = () =>
  document.querySelector<HTMLElement>('.notification-history');

/** The popover arrives across a dynamic import, so its first paint is async. */
async function openWithPointer(bell: HTMLElement) {
  pointerClick(bell);
  await screen.findByText('Inbox', {
    selector: '.notification-history__title',
  });
}

describe('#2081 — the notification bell closes its own popover', () => {
  beforeEach(() => {
    attention = { items: [], pendingCount: 0 };
    notifications = [
      {
        id: 'notif-1',
        source: 'approval-inbox',
        category: 'approval-request',
        title: 'Approval needed',
        body: 'Workspace Agent wants to use fs.read.',
        priority: 'high',
        status: 'delivered',
        actions: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
  });

  test('a pointer click on the bell closes the popover, it does not reopen it', async () => {
    renderHeader();
    const bell = screen.getByRole('button', { name: /^Inbox/ });

    await openWithPointer(bell);
    // The press must have left focus INSIDE the popover, or the dismissal the
    // second press relies on was never armed and the assertion below would
    // pass against the defect as well as against the fix.
    await waitFor(() => {
      expect(panel()?.contains(document.activeElement)).toBe(true);
    });

    pointerClick(bell);

    expect(panel()).toBeNull();
    // NO RETURN-FOCUS ASSERTION HERE, deliberately. An earlier version of this
    // test ended `expect(document.activeElement).toBe(bell)`, which reads like
    // a check on `useMenuFocus`'s restore and is not one: `pointerClick`
    // focuses the trigger itself whenever the press is uncancelled, which it
    // always is for this control, so the helper satisfied the assertion
    // whatever the product did. Deleting `applyReturnFocus` from
    // `useMenuFocus` left it green while reddening four tests in
    // `portalled-menu-focus.test.tsx` and `QuietSidebar.test.tsx`,
    // which is where that contract is actually pinned. A test that retires a
    // question it does not answer is worse than no test.
  });

  /**
   * The keyboard half of the same decision.
   *
   * The fix reads the state the trigger was in WHEN IT WAS PRESSED, which only
   * a pointer press can record — a click the UA synthesises from Enter or
   * Space has no `mousedown` before it. So it must fall back to the live state,
   * and this drives the case that separates the two: a press that never became
   * a click (pressed, dragged off, released elsewhere) leaves the recorded
   * state saying "it was open", the popover is then closed another way, and
   * the next Enter must not spend itself closing something already closed.
   */
  test('Enter on the bell opens the popover after an abandoned press', async () => {
    renderHeader();
    const bell = screen.getByRole('button', { name: /^Inbox/ });

    fireEvent.click(bell, { detail: 0 });
    await screen.findByText('Inbox', {
      selector: '.notification-history__title',
    });
    // The bell is the popover's anchor, so a press on it is the trigger's
    // alone: it records "open" and leaves the popover up.
    act(() => {
      fireEvent.pointerDown(bell);
      fireEvent.mouseDown(bell);
      bell.focus();
    });
    expect(panel()).not.toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    expect(panel()).toBeNull();

    // Enter on a focused button: a click with no press behind it, which jsdom
    // and the browser both report as `detail: 0`.
    fireEvent.click(bell, { detail: 0 });
    await screen.findByText('Inbox', {
      selector: '.notification-history__title',
    });
  });

  // #6098: the popover arrives across a dynamic import, so it can paint before
  // passive effects run. A press elsewhere in that moment must still close it.
  test('a press outside the popover as it first paints closes it', async () => {
    renderHeader();
    const bell = screen.getByRole('button', { name: /^Inbox/ });
    let pressed = false;
    const observer = new MutationObserver(() => {
      if (!panel()) return;
      observer.disconnect();
      fireEvent.pointerDown(document.body);
      pressed = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      pointerClick(bell);
      await waitFor(() => expect(pressed).toBe(true));
    } finally {
      observer.disconnect();
    }
    await waitFor(() => expect(panel()).toBeNull());
  });

  // #6215: Escape is armed with the outside press. An Escape pressed in the
  // moment the popover first paints, before passive effects run, closes it.
  test('Escape pressed as the popover first paints closes it', async () => {
    renderHeader();
    const bell = screen.getByRole('button', { name: /^Inbox/ });
    let pressed = false;
    const observer = new MutationObserver(() => {
      if (!panel()) return;
      observer.disconnect();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      pressed = true;
    });
    observer.observe(document.body, { childList: true, subtree: true });
    try {
      pointerClick(bell);
      await waitFor(() => expect(pressed).toBe(true));
    } finally {
      observer.disconnect();
    }
    await waitFor(() => expect(panel()).toBeNull());
  });
});

/**
 * #6215: the tray is an AnchoredMenu anchored to the bell, not a portal of its
 * own, and keeps the tray's dismissal and focus contract.
 */
describe('the notification tray is an AnchoredMenu on the bell', () => {
  beforeEach(() => {
    attention = { items: [], pendingCount: 0 };
    notifications = [];
  });

  async function openFromKeyboard() {
    renderHeader();
    const bell = screen.getByRole('button', { name: /^Inbox/ });
    act(() => bell.focus());
    fireEvent.click(bell, { detail: 0 });
    const tray = await screen.findByRole('group', { name: 'Inbox' });
    await waitFor(() => {
      expect(tray.contains(document.activeElement)).toBe(true);
    });
    return { bell, tray };
  }

  test('renders the tray in an AnchoredMenu panel outside the header', async () => {
    const { bell, tray } = await openFromKeyboard();
    expect(tray).toBe(panel());
    expect(tray.classList.contains('anchored-menu__panel')).toBe(true);
    expect(tray.closest('.anchored-menu__overlay')).not.toBeNull();
    expect(bell.parentElement?.contains(tray)).toBe(false);
  });

  test('Escape closes the tray and returns focus to the bell', async () => {
    const { bell } = await openFromKeyboard();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(bell);
  });

  test('a press outside closes the tray and returns focus to the bell', async () => {
    const { bell } = await openFromKeyboard();
    fireEvent.pointerDown(document.body);
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(bell);
  });

  test('a press in a dialog the tray opened keeps the tray open', async () => {
    await openFromKeyboard();
    const dialog = document.createElement('div');
    dialog.className = 'responsive-surface-overlay';
    document.body.append(dialog);
    try {
      fireEvent.pointerDown(dialog);
      expect(panel()).not.toBeNull();
    } finally {
      dialog.remove();
    }
  });
});
