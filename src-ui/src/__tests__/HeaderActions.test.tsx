/**
 * @vitest-environment jsdom
 */

import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { Notification } from '@kontourai/station-contracts/notification';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

let pendingCount = 0;
let attentionItems: AttentionItem[] = [];
let connectionStatus: 'connected' | 'connecting' | 'error' = 'connected';
let connectionReason: string | null = null;
let connectionFailureStreak = 0;
let connectionCheckedAt: number | null = null;
let bundledStatus: { ownership: 'sidecar' | 'service' | 'none' } | null = null;
// archive#4512 — null unless a test arms a locally-tracked pending access
// request; `usePendingPairingApproval` is otherwise stubbed to whatever this
// holds, so the chip's derivation is exercised without a real ticking clock.
let pendingApprovalRecord: { requestKind: 'direct' | 'code' } | null = null;
const recheck = vi.fn();

/** A connection with a `lastSuccessAt` is a "real" saved Station. */
const SAVED_STATION = {
  id: 'c1',
  name: 'Default',
  lastSuccessAt: '2026-08-18T00:00:00.000Z',
  endpoints: [],
};
let savedConnections: unknown[] = [SAVED_STATION];

// Partial: the indicator derivation and labels under test are the real ones;
// only the health coordinator and the dot's pixels are replaced. The stub dot
// records the state it was handed, which is what proves the header stopped
// relying on a hover-only tooltip (archive#3297).
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionStatusDot: ({ status }: { status: string }) => (
    <span data-testid="connection-status" data-state={status} />
  ),
  useConnectionStatus: () => ({
    status: connectionStatus,
    reason: connectionReason,
    failureStreak: connectionFailureStreak,
    checkedAt: connectionCheckedAt,
    recheck,
  }),
  useConnections: () => ({
    activeConnection: savedConnections[0] ?? null,
    connections: savedConnections,
    forgetConnection: vi.fn(async () => {}),
    canForgetConnection: () => true,
  }),
  usePendingPairingApproval: () => pendingApprovalRecord,
}));

vi.mock('../hooks/useSavedCopies', () => ({ useSavedCopies: () => false }));

vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  // #4519: the connected Station has no managed policy.
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
  useNotificationsQuery: () => ({ isLoading: false }),
  useAttentionQuery: () => ({
    data: {
      items: attentionItems,
      pendingCount,
      needsYouCount: Math.max(0, pendingCount - 2),
    },
  }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'header-fixture',
    isCurrent: () => true,
  }),
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));

// What the Station says this browser may do; the hook's own cases live in
// StationSwitcherMenu.test.tsx, over the real hook.
let canInvite = true;
vi.mock('../hooks/useThisDeviceAccess', () => ({
  useThisDeviceAccess: () => ({ canInvite, level: undefined }),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ supervisesBundledServer: true }),
}));

vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => bundledStatus,
}));

vi.mock('../components/notifications/NotificationHistory', () => ({
  default: () => null,
}));

vi.mock('../components/header/HelpMenuController', () => ({
  default: () => null,
}));

vi.mock('../components/header/OverflowMenu', () => ({
  default: () => null,
}));

import { HeaderActions } from '../components/header/HeaderActions';
import { BANNER_IDS, bannerStore } from '../contexts/banner-store';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';
import {
  consumePendingConnectionsModal,
  OPEN_CONNECTIONS_MODAL_EVENT,
} from '../lib/connectionModalEvents';
import { readRecentStations } from '../lib/recentStations';

test("the menu's header says the Station in use is reconnecting, and when it was last checked", async () => {
  connectionStatus = 'error';
  connectionReason = 'timeout';
  connectionFailureStreak = 1;
  connectionCheckedAt = Date.now() - 2 * 60_000;
  try {
    renderHeader();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Default, Reconnecting…, Station menu',
      }),
    );
    await screen.findByRole('menu', { name: 'Choose Station' });
    const state = document.querySelector('.station-switcher__state');
    expect(state?.textContent).toContain('Reconnecting… · ');
    expect(state?.textContent).toContain('checked 2m ago');
  } finally {
    connectionStatus = 'connected';
    connectionReason = null;
    connectionFailureStreak = 0;
    connectionCheckedAt = null;
    // Tapping a failing chip re-probes; that is not this test's subject.
    recheck.mockClear();
    cleanup();
  }
});

test('the Station chip opens a keyboard-navigable menu and Escape returns focus', async () => {
  renderHeader();
  const trigger = screen.getByRole('button', { name: /Station menu$/ });
  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByRole('menu', { name: 'Choose Station' });

  const manage = screen.getByRole('menuitem', { name: 'Manage Station' });
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'End' });
  expect(document.activeElement).toBe(manage);
  fireEvent.keyDown(manage, { key: 'Escape' });

  expect(screen.queryByRole('menu', { name: 'Choose Station' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

test('Manage Station opens the Station page and hands focus back to a surviving header opener', async () => {
  const onOpenStation = vi.fn(() => document.activeElement);
  try {
    renderHeader(vi.fn(), vi.fn(), onOpenStation);
    const trigger = screen.getByRole('button', { name: /Station menu$/ });
    trigger.focus();
    fireEvent.click(trigger);
    const manage = await screen.findByRole('menuitem', {
      name: 'Manage Station',
    });
    manage.focus();
    fireEvent.click(manage);
    expect(onOpenStation).toHaveBeenCalledOnce();
    expect(onOpenStation.mock.results[0]?.value).toBe(trigger);
    expect(screen.queryByRole('menu', { name: 'Choose Station' })).toBeNull();
  } finally {
    cleanup();
  }
});

test('Connect a device opens the existing host invitation flow directly from the Station menu', async () => {
  const opened = vi.fn((event: Event) => ({
    focus: document.activeElement,
    detail: event instanceof CustomEvent ? event.detail : undefined,
  }));
  window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, opened);
  try {
    renderHeader();
    const trigger = screen.getByRole('button', { name: /Station menu$/ });
    trigger.focus();
    fireEvent.click(trigger);
    const pair = await screen.findByRole('menuitem', {
      name: 'Connect a device',
    });
    pair.focus();
    fireEvent.click(pair);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened.mock.results[0]?.value).toEqual({
      focus: trigger,
      detail: { mode: 'pair-host' },
    });
    expect(screen.queryByRole('menu', { name: 'Choose Station' })).toBeNull();
  } finally {
    window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, opened);
    consumePendingConnectionsModal();
    cleanup();
  }
});

test('the header menu leaves out Connect a device when the Station refuses this browser', async () => {
  canInvite = false;
  try {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: /Station menu$/ }));
    await screen.findByRole('menuitem', { name: 'Manage Station' });
    expect(
      screen.queryByRole('menuitem', { name: 'Connect a device' }),
    ).toBeNull();
  } finally {
    canInvite = true;
    cleanup();
  }
});

test('the Switch Station shortcut opens the chooser on the previous Station, once there are two', async () => {
  const laptop = {
    ...SAVED_STATION,
    id: 'c2',
    name: 'Laptop',
    url: 'https://laptop.example.test',
  };
  try {
    renderHeader();
    // jsdom is not a Mac, so the primary modifier is Control.
    const chord = { key: 'S', code: 'KeyS', shiftKey: true, ctrlKey: true };
    fireEvent.keyDown(window, chord);
    expect(screen.queryByRole('menu', { name: 'Choose Station' })).toBeNull();
    cleanup();

    savedConnections = [SAVED_STATION, laptop];
    renderHeader();
    fireEvent.keyDown(window, chord);
    await screen.findByRole('menu', { name: 'Choose Station' });
    expect(document.activeElement).toBe(
      screen.getByRole('menuitem', { name: /^Laptop/ }),
    );
    fireEvent.keyDown(window, chord);
    expect(screen.queryByRole('menu', { name: 'Choose Station' })).toBeNull();
  } finally {
    savedConnections = [SAVED_STATION];
    cleanup();
  }
});

test('records the active Station as most recently used', () => {
  window.localStorage.removeItem('station.switcher.recent');
  try {
    renderHeader();
    expect(readRecentStations()[0]).toBe('c1');
  } finally {
    cleanup();
  }
});

function renderHeader(
  onOpenNotifications = vi.fn(),
  onOpenConnections = vi.fn(),
  onOpenStation = vi.fn(),
  queryClient?: QueryClient,
) {
  const client =
    queryClient ??
    new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <HeaderActions
      showHelp={false}
      showNotifications={false}
      showOverflow={false}
      userInitials="ST"
      onCloseHelp={vi.fn()}
      onCloseNotifications={vi.fn()}
      onCloseOverflow={vi.fn()}
      onOpenConnections={onOpenConnections}
      onOpenStation={onOpenStation}
      onOpenProfile={vi.fn()}
      onOpenHelp={vi.fn()}
      onOpenNotifications={onOpenNotifications}
      onToggleOverflow={vi.fn()}
      onViewAllNotifications={vi.fn()}
    />,
    {
      // The Station menu reads whether a second Station exists (Manage
      // fleet), so the header always renders under a query client, as the
      // app does.
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>
          <KeyboardShortcutsProvider>{children}</KeyboardShortcutsProvider>
        </QueryClientProvider>
      ),
    },
  );
  return onOpenNotifications;
}

function renderConnButton() {
  renderHeader();
  return screen.getByRole('button', {
    name: /Station menu/,
  });
}

describe('HeaderActions attention badge', () => {
  beforeEach(() => {
    pendingCount = 0;
    attentionItems = [];
    connectionStatus = 'connected';
    connectionReason = null;
    savedConnections = [SAVED_STATION];
    bundledStatus = null;
    pendingApprovalRecord = null;
  });

  test('the bell uses the Needs you count while the general pending count includes updates', () => {
    pendingCount = 5;
    const onOpenNotifications = renderHeader();

    const notifications = screen.getByRole('button', {
      name: 'Inbox, 3 need you',
    });
    expect(notifications.textContent).toContain('3');

    fireEvent.click(notifications);
    expect(onOpenNotifications).toHaveBeenCalledOnce();
  });

  test('the badge ignores notifications and changes only with the server count', () => {
    const time = '2026-12-08T12:00:00Z';
    pendingCount = 3;
    attentionItems = [
      {
        id: 'approval:badge',
        kind: 'approval',
        title: 'Fixture approval',
        source: {
          notificationId: 'badge',
          notificationSource: 'approval-inbox',
        },
        actions: [],
        createdAt: time,
        updatedAt: time,
      },
    ];
    const client = new QueryClient();
    const key = [
      'notifications',
      'http://station.test',
      'header-fixture',
      { inbox: true },
    ];
    renderHeader(undefined, undefined, undefined, client);
    expect(
      screen.getByRole('button', { name: 'Inbox, 1 needs you' }),
    ).toBeTruthy();

    const terminal: Notification = {
      id: 'badge',
      source: 'approval-inbox',
      category: 'approval-request',
      title: 'Fixture approval',
      status: 'expired',
      priority: 'normal',
      createdAt: time,
      updatedAt: time,
    };
    act(() => {
      client.setQueryData(key, [terminal]);
      client.setQueryData(key, []);
    });
    expect(
      screen.getByRole('button', { name: 'Inbox, 1 needs you' }),
    ).toBeTruthy();
  });

  test.each([
    ['approval', 'calm', 'count-pill--attention', 'Inbox, 1 needs you'],
    [
      'session-failed',
      'red, and says so,',
      'count-pill--danger',
      'Inbox, 1 needs you, including a failure',
    ],
  ])('with a waiting %s the number is %s', (kind, _look, look, name) => {
    pendingCount = 3;
    const time = '2026-12-27T08:00:00.000Z';
    attentionItems = [
      {
        id: `${kind}:one`,
        kind,
        title: 'One entry',
        createdAt: time,
        updatedAt: time,
        source: { threadId: 'one', notificationId: 'one' },
        actions: [],
      } as unknown as AttentionItem,
    ];
    renderHeader();
    expect(
      screen.getByRole('button', { name }).querySelector('.count-pill')
        ?.className,
    ).toBe(`count-pill ${look}`);
  });

  test('does not render a badge when no session needs attention', () => {
    renderHeader();

    expect(screen.getByRole('button', { name: 'Inbox' })).toBeTruthy();
    expect(screen.queryByText('0')).toBeNull();
  });

  /**
   * Discovered from the DOM rather than from a list of names: the list said
   * ['Notifications', 'Ask Station for help'] and #1552 D1 moved the second into
   * the avatar's menu, which would have left this test naming a control that no
   * longer exists — or, worse, quietly checking one. The claim is about every
   * glyph-bearing control in this row, so the row is what it enumerates. The
   * phone-only Settings gear that used to be the second glyph button is gone
   * (Settings lives in the sidebar drawer's footer), so the bell is the only
   * one left — and the precondition still guards the empty inventory, which
   * would pass the loop.
   */
  test('keeps icon-only button SVGs decorative because their buttons are named', () => {
    renderHeader();

    const glyphButtons = [
      ...document.querySelectorAll<HTMLButtonElement>(
        '.app-toolbar__actions button',
      ),
    ].filter((button) => button.querySelector('svg'));
    // A precondition, not decoration: an empty inventory would pass the loop.
    expect(glyphButtons.length).toBeGreaterThanOrEqual(1);
    for (const button of glyphButtons) {
      expect(
        button.getAttribute('aria-label'),
        `${button.className} has a glyph and no accessible name`,
      ).toBeTruthy();
      for (const svg of button.querySelectorAll('svg')) {
        expect(svg.getAttribute('aria-hidden')).toBe('true');
      }
    }
  });
});

// archive#3311 (supersedes the archive#1094 title-only pin): the connection surface
// is self-describing — connection state and identity are visible text with a
// matching accessible name, not tooltip-only metadata.
describe('HeaderActions — self-describing connection surface', () => {
  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'connected';
    connectionReason = null;
    savedConnections = [SAVED_STATION];
    bundledStatus = null;
    pendingApprovalRecord = null;
  });

  test('holding shows the name; tapping opens the menu before managing', async () => {
    vi.useFakeTimers();
    try {
      const openStation = vi.fn();
      renderHeader(vi.fn(), vi.fn(), openStation);
      const button = screen.getByRole('button', { name: /Station menu/ });
      const startPress = () =>
        fireEvent(
          button,
          new MouseEvent('pointerdown', {
            bubbles: true,
            button: 0,
            clientX: 12,
            clientY: 12,
          }),
        );

      startPress();
      fireEvent.pointerCancel(button);
      act(() => vi.advanceTimersByTime(600));
      expect(screen.queryByRole('tooltip')).toBeNull();

      startPress();
      act(() => vi.advanceTimersByTime(600));
      expect(screen.getByRole('tooltip').textContent).toBe('Default');
      fireEvent.pointerUp(button);
      fireEvent.click(button);
      expect(openStation).not.toHaveBeenCalled();

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('tooltip')).toBeNull();
      vi.useRealTimers();
      fireEvent.click(button);
      await screen.findByRole('menu', { name: 'Choose Station' });
      expect(openStation).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('menuitem', { name: 'Manage Station' }));
      expect(openStation).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  test('shows a healthy Station as its name and a chevron, with no state word', () => {
    const button = renderConnButton();

    expect(button.querySelector('.app-toolbar__conn-state')).toBeNull();
    expect(button.querySelector('.app-toolbar__conn-label')?.textContent).toBe(
      'Default',
    );
    // The chip is a button that opens a menu, and says so with a chevron.
    expect(button.querySelector('.choice-caret')).not.toBeNull();
    expect(button.classList).toContain('app-toolbar__conn--compact');
    // No 'Default'-name special-casing: identity is always named.
    expect(button.getAttribute('aria-label')).toBe('Default, Station menu');
    expect(button.title).toBe('Default, Station menu');
    // The dot is still the state channel that survives a device with no hover.
    expect(screen.getByTestId('connection-status').dataset.state).toBe(
      'connected',
    );
  });

  test('a Station notice is named on the button and marked again on its Review row', async () => {
    const button = renderConnButton();
    try {
      act(() => {
        bannerStore.present({
          id: BANNER_IDS.homeRecovery,
          priority: 80,
          tone: 'warning',
          message: 'Home could not be loaded.',
        });
      });
      expect
        .soft(button.getAttribute('aria-label'))
        .toBe('Default, needs a look, Station menu');
      const mark = button.querySelector('.app-toolbar__conn-notice path');
      expect(mark).not.toBeNull();
      fireEvent.click(button);
      const review = await screen.findByRole('button', {
        name: 'Review 1 Station notice',
      });
      expect(review.querySelector('path')?.getAttribute('d')).toBe(
        mark?.getAttribute('d'),
      );
    } finally {
      act(() => bannerStore.dismiss(BANNER_IDS.homeRecovery));
    }
    expect(button.getAttribute('aria-label')).toBe('Default, Station menu');
    expect(screen.queryByText('Review 1 Station notice')).toBeNull();
  });

  test('a second known Station keeps the active saved profile visible in the compact chip', () => {
    savedConnections = [
      SAVED_STATION,
      { ...SAVED_STATION, id: 'c2', name: 'Laptop' },
    ];
    const button = renderConnButton();

    expect(button.classList).toContain('app-toolbar__conn--compact');
    expect(button.textContent).toContain('Default');
    expect(button.getAttribute('aria-label')).toBe('Default, Station menu');
  });

  test('does not put local sidecar lifetime in the active connection header', () => {
    bundledStatus = { ownership: 'sidecar' };
    const button = renderConnButton();
    expect(button.classList).toContain('app-toolbar__conn--compact');
    expect(button.textContent).toBe('Default');
    expect(button.getAttribute('aria-label')).not.toContain('App only');
    expect(screen.queryByTestId('desktop-sidecar-indicator')).toBeNull();
  });

  // The one invariant that keeps this component's visible wording and
  // @kontourai/station-connect's control names from drifting apart: whatever
  // the chip shows must appear in the name a screen reader announces
  // (WCAG 2.5.3). It is also the reason `needs-credential` shows "Needs access" —
  // connectionIndicatorActionLabel's own word — rather than a fifth phrase
  // invented here.
  // `connected` is deliberately absent: since #1536 F its single-Station form
  // renders NO visible label, which the test above pins on its own terms. The
  // invariant here is about the states that still show text.
  test.each([
    ['connecting', null, 'Reconnecting…'],
    ['error', 'unreachable', 'Reconnecting…'],
    ['error', 'authentication-failed', 'Needs access'],
    // archive#4512: an identity mismatch is a host that answered, not one
    // that stopped answering — it gets its own remedy word, not the generic
    // "Offline" a genuinely unreachable host produces.
    ['error', 'identity-mismatch', 'Station changed'],
    // station#2327: a Station answering slowly is not an unreachable one.
    ['error', 'busy', 'Busy'],
  ] as const)(
    'the visible label for %s/%s is inside the accessible name',
    (status, reason, visible) => {
      connectionStatus = status;
      connectionReason = reason;
      renderHeader();
      // By class, not by name: `needs-credential` renames the control to its
      // remedy, which is the very thing this asserts.
      const button = document.querySelector<HTMLElement>('.app-toolbar__conn');
      expect(button, '.app-toolbar__conn not rendered').not.toBeNull();
      const state = button!.querySelector('.app-toolbar__conn-state');
      expect(state?.textContent).toBe(visible);
      expect(button!.textContent).toContain(`Default ${visible}`);
      expect(button!.getAttribute('aria-label')).toContain(visible);
    },
  );

  // The chip says a state, never a verb: it opens the menu, it does not pair.
  test('a refused credential reads "Needs access", never "Pair"', () => {
    connectionStatus = 'error';
    connectionReason = 'authentication-failed';
    const button = renderConnButton();
    expect(button.textContent).toContain('Needs access');
    expect(button.textContent).not.toContain('Pair');
    expect(button.getAttribute('aria-label')).toBe(
      'Default, Needs access, Station menu',
    );
  });

  // A phone draws the word only with this class (control-surfaces.css). A
  // colour alone says nothing to somebody who does not see it, and a stall that
  // is over at once should not flash a word.
  test.each([
    ['busy', 2, false],
    ['busy', 3, true],
    ['busy', 7, true],
    ['unreachable', 3, true],
    ['authentication-failed', 1, false],
  ] as const)(
    'a phone says %s in words after %d failed tries: %s',
    (reason, streak, said) => {
      connectionStatus = 'error';
      connectionReason = reason;
      connectionFailureStreak = streak;
      try {
        renderHeader();
        const state = document.querySelector('.app-toolbar__conn-state');
        expect(state?.classList.contains('app-toolbar__conn-state--said')).toBe(
          said,
        );
      } finally {
        connectionFailureStreak = 0;
      }
    },
  );

  // station#2327: the header hands the coordinator's streak to the
  // indicator, so a Station that has stayed busy for about a minute stops
  // reading as merely busy.
  test('a Station busy past the outage streak reads as not connecting', () => {
    connectionStatus = 'error';
    connectionReason = 'busy';
    connectionFailureStreak = 7;
    try {
      renderHeader();
      const state = document.querySelector(
        '.app-toolbar__conn .app-toolbar__conn-state',
      );
      expect(state?.textContent).toBe('Offline');
    } finally {
      connectionFailureStreak = 0;
    }
  });
});

/**
 * archive#1094 put the blocked/reconnecting distinction in a `title`, noting
 * the dot could not carry it. archive#3297 moved it into the dot itself: a
 * title is a hover tooltip, and the surface where this failure is actually
 * met has no hover. These now pin the channels that survive touch.
 */
describe('HeaderActions — a rejected credential is distinguishable without hover', () => {
  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'connected';
    connectionReason = null;
    savedConnections = [SAVED_STATION];
    bundledStatus = null;
    pendingApprovalRecord = null;
  });

  test('keeps the healthy control reachable by the name the E2E selectors key on: the Station, then Station menu', () => {
    renderHeader();
    // archive#3311 put the state and identity in the accessible name, so the
    // name is no longer the bare string. It is the NAME the E2E selectors key
    // on (`/Station menu$/`, tests/connect-modal.spec.ts), not the title —
    // and the healthy compact chip now keeps its saved label in visible text
    // and the name for assistive technology.
    const button = screen.getByRole('button', { name: /Station menu$/ });
    expect(button.title).toBe('Default, Station menu');
    expect(screen.getByTestId('connection-status').dataset.state).toBe(
      'connected',
    );
  });

  test('a state that shows its word names it in the tooltip too', () => {
    connectionStatus = 'error';
    connectionReason = 'unreachable';
    renderHeader();
    const button = document.querySelector<HTMLElement>('.app-toolbar__conn');
    expect(button?.title).toBe('Default, Reconnecting…, Station menu');
  });

  test('hands the dot a distinct state, not just a different tooltip', () => {
    connectionStatus = 'error';
    connectionReason = 'authentication-failed';
    renderHeader();
    // The channel that works on a touch screen.
    expect(screen.getByTestId('connection-status').dataset.state).toBe(
      'needs-credential',
    );
    // And the accessible name carries the visible word.
    expect(
      screen.getByRole('button', {
        name: 'Default, Needs access, Station menu',
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Default, Needs access, Station menu',
      }).title,
    ).toBe('Default, Needs access, Station menu');
  });

  test('does not claim a credential problem for an ordinary reconnect', () => {
    connectionStatus = 'error';
    connectionReason = 'unreachable';
    renderHeader();
    expect(screen.getByTestId('connection-status').dataset.state).toBe(
      'connecting',
    );
    expect(
      screen.queryByRole('button', { name: /, Needs access, / }),
    ).toBeNull();
  });

  test('re-probes on tap for a recoverable failure, and never for a blocked credential', async () => {
    connectionStatus = 'error';
    connectionReason = 'unreachable';
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: /Station menu$/ }));
    await screen.findByRole('menu', { name: 'Choose Station' });
    expect(recheck).toHaveBeenCalledTimes(1);

    recheck.mockClear();
    cleanup();
    connectionReason = 'authentication-failed';
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: /, Needs access, / }));
    await screen.findByRole('menu', { name: 'Choose Station' });
    expect(recheck).not.toHaveBeenCalled();
  });
});

/**
 * archive#4512 — a pending access request against a REACHABLE host used to
 * read as "Offline" (red): the device has no credential yet, so every
 * health probe 401s exactly like a dead host's would. The chip now consumes
 * the same locally-tracked pending-exchange fact `ConnectionBannerSource`
 * already reads for the banner layer (`usePendingPairingApproval`).
 */
describe('HeaderActions — a pending access request reads as waiting, not broken', () => {
  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'error';
    connectionReason = 'authentication-failed';
    savedConnections = [SAVED_STATION];
    bundledStatus = null;
    pendingApprovalRecord = { requestKind: 'direct' };
    recheck.mockClear();
  });

  test('shows Awaiting approval, not Offline, while a request is open', () => {
    renderHeader();
    const button = document.querySelector<HTMLElement>('.app-toolbar__conn');
    expect(button, '.app-toolbar__conn not rendered').not.toBeNull();
    expect(button!.className).toContain('app-toolbar__conn--awaiting-approval');
    expect(button!.textContent).toContain('Awaiting approval');
    expect(button!.textContent).not.toContain('Offline');
    expect(screen.getByTestId('connection-status').dataset.state).toBe(
      'awaiting-approval',
    );
    expect(button!.getAttribute('aria-label')).toContain('Awaiting approval');
  });

  // Precedence (archive#4512): the pending-request fact is independent of
  // `reason` and wins even over identity-mismatch, mirroring
  // `ConnectionBannerSource`'s own `!pendingApproval` gate — while a request
  // is open, nothing else this endpoint's probes say is more true than
  // "still waiting".
  test('outranks an identity mismatch while the same request is open', () => {
    connectionReason = 'identity-mismatch';
    const button = renderConnButton();
    expect(button.textContent).toContain('Awaiting approval');
    expect(button.textContent).not.toContain('Station changed');
  });

  test('re-probes on tap: a pending request can genuinely resolve on a check', async () => {
    renderHeader();
    fireEvent.click(
      screen.getByRole('button', {
        name: /Awaiting approval, Station menu$/,
      }),
    );
    await screen.findByRole('menu', { name: 'Choose Station' });
    expect(recheck).toHaveBeenCalledTimes(1);
  });

  test('falls back to the underlying reason once the local record expires', () => {
    // Once the request is no longer open, "still waiting" is no longer the
    // most honest read — the coordinator's own classification of this
    // (unresolved) authentication failure takes back over.
    pendingApprovalRecord = null;
    renderHeader();
    const button = screen.getByRole('button', { name: /, Needs access, / });
    expect(button.textContent).not.toContain('Awaiting approval');
    expect(button.className).not.toContain(
      'app-toolbar__conn--awaiting-approval',
    );
    expect(button.textContent).toContain('Needs access');
    expect(button.className).toContain('app-toolbar__conn--needs-credential');
  });
});

/**
 * archive#4512 — an identity mismatch (a reset/reinstalled host, or a
 * different machine now answering at the same address) is not a dead host:
 * retrying cannot fix it, so it gets its own remedy word and its tap must
 * not spend a recheck that can only fail again.
 */
describe('HeaderActions — an identity mismatch is distinguished from a dead host', () => {
  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'error';
    connectionReason = 'identity-mismatch';
    savedConnections = [SAVED_STATION];
    bundledStatus = null;
    pendingApprovalRecord = null;
    recheck.mockClear();
  });

  test('shows Station changed and a distinct dot state', () => {
    const button = renderConnButton();
    expect(button.className).toContain('app-toolbar__conn--needs-repair');
    expect(button.textContent).toContain('Station changed');
    expect(screen.getByTestId('connection-status').dataset.state).toBe(
      'needs-repair',
    );
  });

  test('never recheck-taps a mismatch — retrying the same address proves nothing new', async () => {
    renderHeader();
    fireEvent.click(
      screen.getByRole('button', {
        name: /Station changed, Station menu$/,
      }),
    );
    await screen.findByRole('menu', { name: 'Choose Station' });
    expect(recheck).not.toHaveBeenCalled();
  });
});

describe('HeaderActions — desktop sidecar state', () => {
  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'connected';
    connectionReason = null;
    savedConnections = [SAVED_STATION];
    bundledStatus = null;
    pendingApprovalRecord = null;
  });

  test('keeps the connection identity in the compact tooltip without sidecar lifetime chrome', () => {
    savedConnections = [{ ...SAVED_STATION, name: 'Kontour' }];
    bundledStatus = { ownership: 'sidecar' };
    const button = renderConnButton();
    expect(screen.queryByTestId('desktop-sidecar-indicator')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('Kontour, Station menu');
    expect(button.title).toBe(button.getAttribute('aria-label'));
  });

  test('does not show the App only indicator for an attached service', () => {
    bundledStatus = { ownership: 'service' };
    renderHeader();
    expect(screen.queryByTestId('desktop-sidecar-indicator')).toBeNull();
  });
});

// archive#3311: `idle` was unreachable — the health coordinator only
// ever reports connecting/connected/error — while a comment and the mobile
// CSS both claimed it meant "no Station connected yet". It now derives from
// the SAME predicate that renders MobileConnectionBanner, so a first run
// reads honestly instead of announcing a reconnection that never happened.
describe('HeaderActions — a device with no Station saved', () => {
  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'connecting';
    connectionReason = null;
    savedConnections = [];
    bundledStatus = null;
    pendingApprovalRecord = null;
  });

  test('says No Station instead of Reconnecting, and carries the idle modifier', () => {
    const button = renderConnButton();
    expect(button.textContent).toContain('No Station');
    expect(button.textContent).not.toContain('Reconnecting');
    expect(button.className).toContain('app-toolbar__conn--idle');
    expect(button.getAttribute('aria-label')).toBe('No Station, Station menu');
    expect(screen.getByTestId('connection-status').dataset.state).toBe('idle');
  });

  test('an injected host connection is not a saved Station', () => {
    savedConnections = [
      { id: 'cli-base', name: 'CLI', endpoints: [], lastSuccessAt: 'x' },
    ];
    expect(renderConnButton().textContent).toContain('No Station');
  });

  test('a saved Station that is mid-probe genuinely is reconnecting', () => {
    savedConnections = [SAVED_STATION];
    expect(renderConnButton().textContent).toContain('Reconnecting');
  });
});

// `hasRealSavedConnection` deliberately excludes injected host
// connections (`cli-base`, `managed-loopback`), and those CAN be the active
// one — ConnectionStore prefers an injected connection with a URL, and an
// injected connection can never earn a `lastSuccessAt`. Consulting the
// predicate FIRST therefore rendered a terminal auth failure as a calm
// "No Station", and printed an identity the state denied.
describe('HeaderActions — connection state precedence', () => {
  const INJECTED_ACTIVE = {
    id: 'managed-loopback',
    name: 'Station on this device',
    endpoints: [],
  };

  beforeEach(() => {
    pendingCount = 0;
    connectionStatus = 'connecting';
    connectionReason = null;
    savedConnections = [INJECTED_ACTIVE];
    bundledStatus = { ownership: 'sidecar' };
    pendingApprovalRecord = null;
  });

  test('needs-credential outranks idle even with no saved Station', () => {
    connectionStatus = 'error';
    connectionReason = 'authentication-failed';
    renderHeader();
    const button = screen.getByRole('button', { name: /, Needs access, / });
    expect(button.textContent).toContain('Needs access');
    expect(button.textContent).not.toContain('No Station');
    expect(button.className).toContain('app-toolbar__conn--needs-credential');
  });

  test('error outranks idle even with no saved Station', () => {
    connectionStatus = 'error';
    const button = renderConnButton();
    expect(button.textContent).toContain('Offline');
    expect(button.className).toContain('app-toolbar__conn--error');
  });

  test('connected outranks idle, and names the connection it reached', () => {
    connectionStatus = 'connected';
    const button = renderConnButton();
    expect(button.getAttribute('aria-label')).toBe(
      'Station on this device, Station menu',
    );
    expect(button.className).toContain('app-toolbar__conn--connected');
  });

  test('idle prints no identity for the state to contradict', () => {
    const button = renderConnButton();
    expect(button.textContent).toContain('No Station');
    // Neither the connection's name nor the sidecar lifetime note: both would
    // qualify a Station the sentence beside them says does not exist.
    expect(button.textContent).not.toContain('Station on this device');
    expect(screen.queryByTestId('desktop-sidecar-indicator')).toBeNull();
    expect(button.getAttribute('aria-label')).toBe('No Station, Station menu');
    // Not connectionIndicatorLabel('idle') ("Not running"), which describes a
    // supervised local server that was stopped, not a device with no Station.
    expect(button.title).toBe('No Station, Station menu');
  });
});

test('the search stands between the Station button and the bell', () => {
  render(
    <HeaderActions
      search={<button type="button">Search</button>}
      showHelp={false}
      showNotifications={false}
      showOverflow={false}
      userInitials="ST"
      onCloseHelp={vi.fn()}
      onCloseNotifications={vi.fn()}
      onCloseOverflow={vi.fn()}
      onOpenConnections={vi.fn()}
      onOpenStation={vi.fn()}
      onOpenProfile={vi.fn()}
      onOpenHelp={vi.fn()}
      onOpenNotifications={vi.fn()}
      onToggleOverflow={vi.fn()}
      onViewAllNotifications={vi.fn()}
    />,
    { wrapper: KeyboardShortcutsProvider },
  );
  const [station, search, bell] = screen.getAllByRole('button');
  expect(station).toBe(screen.getByTestId('app-toolbar-connection'));
  expect(search.textContent).toBe('Search');
  expect(bell.getAttribute('aria-label')).toMatch(/^Inbox/);
});
