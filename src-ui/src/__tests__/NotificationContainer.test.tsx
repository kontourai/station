/**
 * @vitest-environment jsdom
 */

import {
  AUTHORITY_OBSERVATION_SCHEMA_VERSION,
  type AuthorityObservation,
} from '@kontourai/station-contracts/authority-observation';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const historyRead = vi.fn();
const dismissToast = vi.fn();
const dismissAllToasts = vi.fn();
const setProject = vi.fn();
const setLayout = vi.fn();
const navigate = vi.fn();
let notifications: Array<Record<string, unknown>> = [];

vi.mock('../contexts/ToastContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ToastContext')>()),
  useNotificationHistory: () => {
    historyRead();
    return notifications;
  },
  useToast: () => ({
    dismissToast,
    dismissAllToasts,
  }),
}));

vi.mock('../contexts/NavigationContext', () => {
  // NavigationContext publishes two read hooks: `useNavigation` (subscribes to
  // the store, optionally through a selector) and `useNavigationActions` (the
  // memoized actions, no subscription). This mock answers both from one value.
  const navigation = () => ({
    setProject,
    setLayout,
    // Must be the module-level spy, not a fresh `vi.fn` per render: the
    // navigateTo assertions below inspect `navigate`, and handing the component
    // a throwaway mock made them unfalsifiable (they asserted 0 calls forever).
    navigate,
  });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
    useNavigationOptional: navigation,
  };
});

import { NotificationContainer } from '../components/notifications/NotificationContainer';
import { captureTroubleshootSeeds } from '../components/troubleshoot/__tests__/captureTroubleshootSeeds';
import { AuthorityPersistenceContext } from '../contexts/AuthorityPersistenceContext';
import { activeChatsStore } from '../contexts/active-chats-store';

/**
 * A `matchMedia` with the MediaQueryList shape the browser returns (the
 * container's pointer hook subscribes to changes), answering per query: a
 * coarse device matches `(pointer: coarse)` and not `(hover: hover)`.
 */
function matchMediaFor({ coarse }: { coarse: boolean }) {
  return (query: string) => ({
    matches: query.includes('pointer: coarse')
      ? coarse
      : query.includes('hover: hover')
        ? !coarse
        : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

describe('NotificationContainer', () => {
  afterEach(() => {
    cleanup();
    for (const id of Object.keys(activeChatsStore.getSnapshot()))
      activeChatsStore.removeChat(id);
  });
  beforeEach(() => {
    for (const id of Object.keys(activeChatsStore.getSnapshot()))
      activeChatsStore.removeChat(id);
    activeChatsStore.initChat('session-1');
    dismissToast.mockClear();
    dismissAllToasts.mockClear();
    setProject.mockClear();
    setLayout.mockClear();
    notifications = [
      {
        id: 'tool-1',
        message: 'Dev Agent failed shell exec',
        type: 'tool-activity',
        timestamp: Date.now(),
        dismissed: false,
        conversationTitle: 'Repo Chat',
        sessionId: 'session-1',
        metadata: { detail: 'Permission denied' },
      },
    ];
  });

  test('chat content updates do not render toasts and key-order changes refresh shortcuts', () => {
    activeChatsStore.initChat('session-2');
    notifications[0] = {
      ...notifications[0],
      sessionId: 'session-2',
      onNavigate: vi.fn(),
    };
    render(<NotificationContainer />);
    expect(screen.getByText(/^(Ctrl\+|⌘)2$/)).toBeTruthy();
    historyRead.mockClear();
    act(() => activeChatsStore.updateChat('session-2', { input: 'draft' }));
    expect(historyRead).not.toHaveBeenCalled();
    act(() => activeChatsStore.removeChat('session-1'));
    expect(screen.getByText(/^(Ctrl\+|⌘)1$/)).toBeTruthy();
    act(() => activeChatsStore.removeChat('session-2'));
    expect(screen.queryByText(/^(Ctrl\+|⌘)1$/)).toBeNull();
  });

  test('renders tool activity toasts with their label and detail', () => {
    render(<NotificationContainer />);

    expect(screen.getByText('Tool activity')).toBeTruthy();
    expect(screen.getByText('Dev Agent failed shell exec')).toBeTruthy();
    expect(screen.getByText('Permission denied')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss notification' }),
    );
    expect(dismissToast).toHaveBeenCalledWith('tool-1');
  });

  test('shows the chat attribution outside the diagnostic disclosure', () => {
    notifications = [
      {
        id: 'chat-notice',
        message: 'Review required',
        timestamp: Date.now(),
        dismissed: false,
        metadata: {
          attribution: 'from builder · Fix login',
          detail: 'Review info',
        },
      },
    ];
    render(<NotificationContainer />);
    expect(
      screen.getByText('from builder · Fix login').closest('details'),
    ).toBeNull();
  });

  test('a dismissed toast stays inert through its exit and then leaves the stack', () => {
    vi.useFakeTimers();
    try {
      const view = render(<NotificationContainer />);
      notifications = notifications.map((item) => ({
        ...item,
        dismissed: true,
      }));
      view.rerender(<NotificationContainer />);

      const exiting = screen
        .getByText('Dev Agent failed shell exec')
        .closest('.toast-stack__item');
      expect(exiting?.hasAttribute('inert')).toBe(true);
      act(() => vi.advanceTimersByTime(400));
      expect(screen.queryByText('Dev Agent failed shell exec')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test('the coded refusal toast keeps its chat action and gates provider recovery across Station switches', async () => {
    const onNavigate = vi.fn();
    notifications = [
      {
        id: 'refused-turn',
        type: 'turn-activity',
        message:
          'Your agent couldn’t start: more than one provider is turned on and Station can’t tell which one to use.',
        timestamp: Date.now(),
        dismissed: false,
        conversationTitle: 'Repo Chat',
        sessionId: 'session-1',
        metadata: {
          failureCode: 'model_provider_ambiguous',
          environmentId: 'first-station',
        },
        onNavigate,
      },
    ];
    const observation = (
      environmentId: string,
      allowed: boolean,
    ): AuthorityObservation => ({
      schemaVersion: AUTHORITY_OBSERVATION_SCHEMA_VERSION,
      environmentId,
      principal: { kind: 'human', id: 'fixture-reader' },
      grant: {
        kind: 'device',
        deviceId: 'fixture-device',
        grantedScopes: [
          allowed ? 'orchestration:operate' : 'orchestration:read',
        ],
      },
    });
    const tree = (current: AuthorityObservation | null) => (
      <AuthorityPersistenceContext.Provider
        value={{
          observation: current,
          namespace: current ? current.environmentId : null,
          status: current ? 'verified' : 'unavailable',
        }}
      >
        <NotificationContainer />
      </AuthorityPersistenceContext.Provider>
    );
    const view = render(tree(observation('first-station', true)));
    expect(screen.getAllByText(/Your agent couldn’t start/)).toHaveLength(1);
    expect(
      (
        await screen.findByRole('link', { name: 'Open providers' })
      ).getAttribute('href'),
    ).toBe('/customize/providers');
    for (const current of [
      observation('first-station', false),
      null,
      observation('second-station', true),
    ]) {
      view.rerender(tree(current));
      expect(
        screen.getByText('Ask the Station owner to turn one off.'),
      ).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Open providers' })).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(onNavigate).toHaveBeenCalledOnce();
  });

  test('keeps diagnostics behind Details and exposes the conversation action as a button', () => {
    const onNavigate = vi.fn();
    notifications = [
      {
        id: 'turn-failed',
        type: 'error',
        message: 'Turn failed',
        timestamp: Date.now(),
        dismissed: false,
        conversationTitle: 'Repo Chat',
        metadata: { detail: 'Provider diagnostics with a long error trace' },
        onNavigate,
      },
    ];
    render(<NotificationContainer />);
    const detail = screen.getByText(
      'Provider diagnostics with a long error trace',
    );
    const disclosure = detail.closest('details');
    expect(disclosure).not.toBeNull();
    expect(disclosure?.open).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(dismissToast).toHaveBeenCalledWith('turn-failed');
  });

  // #4470: Troubleshoot rides on every error toast at this one renderer.
  describe('Troubleshoot on error toasts', () => {
    test('an error toast offers Troubleshoot seeded with its message, then dismisses', () => {
      window.history.pushState({}, '', '/agents/dev?tab=1');
      notifications = [
        {
          id: 'save-failed',
          type: 'error',
          message:
            'Could not save the agent: 500 Internal Server Error\nat save (/Users/alice/x.ts:1:2)',
          timestamp: Date.now(),
          dismissed: false,
          actions: [{ label: 'Retry', onClick: vi.fn() }],
        },
      ];
      const capture = captureTroubleshootSeeds();
      try {
        render(<NotificationContainer />);
        // The toast's one link action is Retry; Troubleshoot waits in its menu.
        expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
        expect(
          screen.queryByRole('button', { name: 'Troubleshoot' }),
        ).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Troubleshoot' }));
        expect(capture.seeds).toEqual([
          {
            route: '/agents/dev',
            errorSummary: 'Could not save the agent: 500 Internal Server Error',
          },
        ]);
        expect(dismissToast).toHaveBeenCalledWith('save-failed');
      } finally {
        capture.stop();
        window.history.pushState({}, '', '/');
      }
    });

    test('an error toast that already has two actions does not get a third', () => {
      notifications = [
        {
          id: 'two-actions',
          type: 'error',
          message: 'Could not install the plugin.',
          timestamp: Date.now(),
          dismissed: false,
          actions: [
            { label: 'Retry', onClick: vi.fn() },
            { label: 'Open Apps', onClick: vi.fn() },
          ],
        },
      ];
      render(<NotificationContainer />);
      expect(screen.queryByRole('button', { name: 'Troubleshoot' })).toBeNull();
    });

    test('warning toasts and the troubleshooting flow’s own error toasts do not offer it', () => {
      notifications = [
        {
          id: 'warn',
          type: 'warning',
          message: 'Slow response',
          timestamp: Date.now(),
          dismissed: false,
        },
        {
          id: 'troubleshoot-failed-toast',
          type: 'error',
          dedupeKey: 'troubleshoot-failed',
          message: 'Troubleshooting couldn’t start.',
          timestamp: Date.now(),
          dismissed: false,
        },
      ];
      render(<NotificationContainer />);
      expect(screen.queryByRole('button', { name: 'Troubleshoot' })).toBeNull();
    });
  });

  describe('session shortcut hint', () => {
    function renderTurnToast() {
      notifications = [
        {
          id: 'turn-done',
          type: 'turn-activity',
          message: 'Turn finished',
          timestamp: Date.now(),
          dismissed: false,
          conversationTitle: 'New chat',
          sessionId: 'session-1',
          onNavigate: vi.fn(),
        },
      ];
      render(<NotificationContainer />);
      return document.querySelector('.toast-card__shortcut');
    }

    test('a fine pointer shows the chord that switches to the chat', () => {
      vi.stubGlobal('matchMedia', matchMediaFor({ coarse: false }));
      expect(renderTurnToast()?.textContent).toMatch(/^(⌘|Ctrl\+)1$/);
      vi.unstubAllGlobals();
    });

    // The phone report: "New chat Ctrl+1" on a touch device, a chord no
    // finger can press.
    test('a coarse pointer shows no keyboard chord', () => {
      vi.stubGlobal('matchMedia', matchMediaFor({ coarse: true }));
      expect(renderTurnToast()).toBeNull();
      expect(screen.getByText('New chat')).toBeTruthy();
      vi.unstubAllGlobals();
    });
  });

  test('renders View and routes a notification navigateTo action', () => {
    notifications = [
      {
        id: 'rss-1',
        message: 'New article in Tech Feed',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
        metadata: {
          navigateTo: { project: 'research', layout: 'rss-reader' },
        },
      },
    ];

    render(<NotificationContainer />);

    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(navigate).toHaveBeenCalledWith(
      '/projects/research/layouts/rss-reader',
    );
    expect(dismissToast).toHaveBeenCalledWith('rss-1');
  });

  test('an old access-request toast cannot approve', () => {
    notifications = [
      {
        id: 'access-request',
        message: 'Phone is asking to connect',
        type: 'pairing-request',
        timestamp: Date.now(),
        dismissed: false,
      },
    ];
    render(<NotificationContainer />);

    expect(screen.getByText('Phone is asking to connect')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: /approval requests/i }),
    ).toBeNull();
  });

  test('a request that waits for the person is never drawn over the page', () => {
    const request = (id: string) => ({
      id,
      message: 'Codex wants to use shell exec',
      type: 'tool-approval',
      timestamp: Date.now(),
      dismissed: false,
      sessionId: 'session-1',
      actions: [
        { label: 'Allow once', variant: 'primary', onClick: vi.fn() },
        { label: 'Deny', variant: 'danger', onClick: vi.fn() },
      ],
    });
    notifications = [request('approval-1'), request('approval-2')];
    const view = render(<NotificationContainer />);
    expect(view.container.childElementCount).toBe(0);

    // Beside a notice, too: only the notice shows.
    notifications = [
      ...notifications,
      {
        id: 'info-1',
        message: 'Build finished',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
      },
    ];
    view.rerender(<NotificationContainer />);
    expect(screen.getAllByTestId('toast-card')).toHaveLength(1);
    expect(screen.getByText('Build finished')).toBeTruthy();
    expect(screen.queryByText(/wants to use/)).toBeNull();
    expect(screen.queryByRole('button', { name: /approv|allow/i })).toBeNull();
  });

  test('Dismiss all leaves a waiting request alone', () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'Codex wants to use shell exec',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
      ...['info-1', 'info-2', 'info-3'].map((id) => ({
        id,
        message: id,
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
      })),
    ];

    render(<NotificationContainer />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss all' }));

    expect(dismissToast.mock.calls).toEqual([
      ['info-1'],
      ['info-2'],
      ['info-3'],
    ]);
    expect(dismissAllToasts).not.toHaveBeenCalled();
  });

  test('a repeated failure is one toast, "{name} failed ×3", with its one link action', () => {
    notifications = [
      {
        id: 'sync-failed',
        type: 'error',
        message: 'Nightly sync failed',
        occurrences: 3,
        timestamp: Date.now(),
        dismissed: false,
        actions: [
          { label: 'Runs', onClick: vi.fn() },
          { label: 'Mute', onClick: vi.fn() },
        ],
      },
    ];
    render(<NotificationContainer />);
    const card = screen.getByTestId('toast-card');
    // The count sits after the message; no "Repeated 3 times" line, no
    // "Error:" before it. The icon carries the severity.
    expect(
      card.querySelector('.toast-card__message')?.textContent?.trim(),
    ).toBe('Nightly sync failed ×3');
    expect(card.textContent).not.toMatch(/Repeated|Error:|Warning:/);
    expect(screen.getByRole('img', { name: 'Error' })).toBeTruthy();
    // One link action; the second action waits in the menu.
    expect(screen.getByRole('button', { name: 'Runs' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mute' })).toBeNull();
  });

  describe('one visible action on a transient toast', () => {
    const visibleActions = (card: HTMLElement) =>
      [...card.querySelectorAll('.toast-card__actions button')]
        .filter((button) => !button.classList.contains('toast-card__more'))
        .map((button) => button.textContent?.trim());
    const menuItems = (card: HTMLElement) => {
      const trigger = card.querySelector(
        '.toast-card__more',
      ) as HTMLElement | null;
      if (!trigger) return [];
      fireEvent.click(trigger);
      return screen
        .getAllByRole('menuitem')
        .map((item) => item.textContent?.trim());
    };

    test('navigation alone is one visible link and no menu', () => {
      notifications = [
        {
          id: 'nav-only',
          message: 'Build finished',
          type: 'info',
          timestamp: Date.now(),
          dismissed: false,
          onNavigate: vi.fn(),
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      expect(visibleActions(card)).toEqual(['Open chat']);
      expect(card.querySelector('.toast-card__more')).toBeNull();
    });

    test('an error with navigation shows View and keeps Troubleshoot in the menu (never two links)', () => {
      notifications = [
        {
          id: 'err-nav',
          message: 'Could not open the file',
          type: 'error',
          timestamp: Date.now(),
          dismissed: false,
          metadata: { navigateTo: { project: 'demo' } },
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      expect(visibleActions(card)).toEqual(['View']);
      expect(menuItems(card)).toEqual(['Troubleshoot']);
    });

    test('an explicit action leads, then navigation, then Troubleshoot, in one list', () => {
      notifications = [
        {
          id: 'err-both',
          message: 'Sync failed',
          type: 'error',
          timestamp: Date.now(),
          dismissed: false,
          actions: [{ label: 'Runs', onClick: vi.fn() }],
          metadata: { navigateTo: { project: 'demo' } },
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      expect(visibleActions(card)).toEqual(['Runs']);
      expect(menuItems(card)).toEqual(['View', 'Troubleshoot']);
    });

    test('an error with nothing else offers Troubleshoot as its one link', () => {
      notifications = [
        {
          id: 'err-alone',
          message: 'Something failed',
          type: 'error',
          timestamp: Date.now(),
          dismissed: false,
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      expect(visibleActions(card)).toEqual(['Troubleshoot']);
      expect(card.querySelector('.toast-card__more')).toBeNull();
    });

    test('card-body activation still navigates', () => {
      const onNavigate = vi.fn();
      notifications = [
        {
          id: 'body-nav',
          message: 'Build finished',
          type: 'info',
          timestamp: Date.now(),
          dismissed: false,
          onNavigate,
        },
      ];
      render(<NotificationContainer />);
      fireEvent.click(screen.getByText('Build finished'));
      expect(onNavigate).toHaveBeenCalledOnce();
    });
  });

  test('three toasts are two cards and one overflow row holding "{n} more · View all" and Dismiss all', () => {
    notifications = ['a', 'b', 'c'].map((id) => ({
      id,
      message: `msg-${id}`,
      type: 'info',
      timestamp: Date.now(),
      dismissed: false,
    }));
    render(<NotificationContainer />);
    expect(screen.getAllByTestId('toast-card')).toHaveLength(2);
    const row = screen.getByTestId('toast-overflow');
    expect(row.textContent).toContain('1 more');
    expect(row.textContent).toContain('View all');
    expect(row.textContent).toContain('Dismiss all');
    // One row, not two stacked boxes.
    expect(
      document.querySelectorAll('.notification-container__overflow'),
    ).toHaveLength(1);
    expect(
      document.querySelector('.notification-container__dismiss-all'),
    ).toBeNull();
  });

  test('shows a small readable set and links an explicit overflow count', () => {
    notifications = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
      id,
      message: `msg-${id}`,
      type: 'info',
      timestamp: Date.now(),
      dismissed: false,
    }));

    render(<NotificationContainer />);

    const stack = screen.getByTestId('toast-stack');
    expect(stack.getAttribute('data-count')).toBe('2');
    expect(screen.getAllByTestId('toast-card')).toHaveLength(2);
    expect(screen.queryByText('msg-c')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: '3 more notifications · View all' }),
    );
    expect(navigate).toHaveBeenCalledWith('/inbox');
  });

  test('card body activates the conversation once', () => {
    const onNavigate = vi.fn();
    notifications = [
      {
        id: 'nav-2',
        message: 'Build finished again',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
        onNavigate,
      },
    ];
    render(<NotificationContainer />);
    const card = screen.getByRole('article');
    expect(card.hasAttribute('tabindex')).toBe(false);
    expect(
      within(card).getByRole('button', { name: 'Open chat' }),
    ).toBeTruthy();
    expect(
      card.querySelector('button button, [role="button"] button'),
    ).toBeNull();
    fireEvent.click(screen.getByText('Build finished again'));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(dismissToast).toHaveBeenCalledWith('nav-2');
  });

  test('a turn with its own Open action has no duplicate chat command', () => {
    const onNavigate = vi.fn();
    notifications = [
      {
        id: 'turn-open',
        message: 'Build finished',
        type: 'turn-activity',
        timestamp: Date.now(),
        dismissed: false,
        onNavigate,
        actions: [{ label: 'Open', onClick: onNavigate }],
      },
    ];
    render(<NotificationContainer />);
    expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  test('a toast with another action keeps chat navigation in the menu', () => {
    const onNavigate = vi.fn();
    const undo = vi.fn();
    notifications = [
      {
        id: 'with-undo',
        message: 'Moved a chat',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
        onNavigate,
        actions: [{ label: 'Undo', onClick: undo }],
      },
    ];
    render(<NotificationContainer />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open chat' }));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(undo).not.toHaveBeenCalled();
  });

  test('a phone shows one notification and a touch click reaches it immediately', () => {
    vi.stubGlobal('matchMedia', matchMediaFor({ coarse: true }));
    const onNavigate = vi.fn();
    notifications = ['a', 'b'].map((id) => ({
      id,
      message: `msg-${id}`,
      type: 'info',
      timestamp: Date.now(),
      dismissed: false,
      onNavigate,
    }));
    render(<NotificationContainer />);
    // One card on a phone: the second waits behind the overflow link.
    expect(screen.getAllByTestId('toast-card')).toHaveLength(1);
    expect(screen.queryByText('msg-b')).toBeNull();
    expect(
      screen.getByRole('button', { name: '1 more notification · View all' }),
    ).toBeTruthy();
    // The same row holds Dismiss all, even with only two toasts: wherever the
    // overflow row shows, the person can clear the lot from it.
    const row = screen.getByTestId('toast-overflow');
    const dismissAll = within(row).getByRole('button', { name: 'Dismiss all' });
    expect(dismissAll).toBeTruthy();
    fireEvent.click(screen.getByText('msg-a'));
    expect(onNavigate).toHaveBeenCalledOnce();
    expect(dismissToast).toHaveBeenCalledWith('a');
    dismissToast.mockClear();
    fireEvent.click(dismissAll);
    expect(dismissToast.mock.calls.map(([id]) => id).sort()).toEqual([
      'a',
      'b',
    ]);
    vi.unstubAllGlobals();
  });

  test('card body activates metadata.navigateTo without double-firing View', () => {
    notifications = [
      {
        id: 'rss-2',
        message: 'New article',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
        metadata: {
          navigateTo: { project: 'research', layout: 'rss-reader' },
        },
      },
    ];

    render(<NotificationContainer />);
    fireEvent.click(screen.getByTestId('toast-card'));
    expect(navigate).toHaveBeenCalledWith(
      '/projects/research/layouts/rss-reader',
    );
    expect(dismissToast).toHaveBeenCalledWith('rss-2');
  });

  describe('touch swipe to dismiss', () => {
    const touch = {
      pointerId: 7,
      pointerType: 'touch',
      isPrimary: true,
      button: 0,
    };
    function swipe(
      card: HTMLElement,
      dx: number,
      dy = 0,
      pointerType = 'touch',
    ) {
      const init = { ...touch, pointerType };
      fireEvent.pointerDown(card, { ...init, clientX: 200, clientY: 100 });
      fireEvent.pointerMove(card, {
        ...init,
        clientX: 200 + dx / 2,
        clientY: 100 + dy / 2,
      });
      fireEvent.pointerMove(card, {
        ...init,
        clientX: 200 + dx,
        clientY: 100 + dy,
      });
      fireEvent.pointerUp(card, {
        ...init,
        clientX: 200 + dx,
        clientY: 100 + dy,
      });
    }
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    test('a sideways swipe dismisses the toast without activating it', () => {
      const onNavigate = vi.fn();
      notifications = [
        {
          id: 'swipe-1',
          message: 'Build finished',
          type: 'info',
          timestamp: Date.now(),
          dismissed: false,
          onNavigate,
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      swipe(card, -140);
      fireEvent.click(card, { detail: 1 });
      expect(card.className).toContain('toast-card--leaving');
      act(() => vi.runAllTimers());
      expect(dismissToast).toHaveBeenCalledWith('swipe-1');
      expect(onNavigate).not.toHaveBeenCalled();
    });

    test('a short drag, a vertical scroll and a mouse drag leave the toast', () => {
      notifications = [
        {
          id: 'swipe-2',
          message: 'Still here',
          type: 'info',
          timestamp: Date.now(),
          dismissed: false,
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      vi.advanceTimersByTime(1_000);
      swipe(card, 30);
      vi.advanceTimersByTime(1_000);
      swipe(card, 10, 160);
      swipe(card, -200, 0, 'mouse');
      act(() => vi.runAllTimers());
      expect(dismissToast).not.toHaveBeenCalled();
      expect(card.className).not.toContain('toast-card--leaving');
    });
  });
});
