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
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * The approval popover's restores are scheduled on the next frame (they have
 * to be: the outside-pointerdown path fires before the browser has moved focus
 * to whatever was tapped). Give that frame room, the way the
 * `ResponsiveDialogSurface` suite does.
 */
async function flushRestore() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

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
import { claimApprovalThreads } from '../components/status/approvalReveal';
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
        type: 'turn-activity',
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

  test('keeps approvals in a compact queue until the user opens it', () => {
    const allowOnce = vi.fn();
    const deny = vi.fn();
    notifications = [
      {
        id: 'approval-1',
        message: 'Codex wants to use shell exec',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [
          { label: 'Allow once', variant: 'primary', onClick: allowOnce },
          { label: 'Deny', variant: 'danger', onClick: deny },
        ],
      },
      {
        id: 'approval-2',
        message: 'Claude wants to use browser',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
    ];

    render(<NotificationContainer />);

    const queueTrigger = screen.getByRole('button', {
      name: '2 pending approvals',
    });
    const queuePanel = screen.getByRole('region', {
      name: 'Pending approvals',
    });
    expect(queuePanel.tagName).toBe('SECTION');
    expect(queuePanel.id).toBe('notification-approval-panel');
    expect(queueTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(queuePanel.className).not.toContain('is-open');

    fireEvent.click(queueTrigger);

    expect(queueTrigger.getAttribute('aria-expanded')).toBe('true');
    expect(queuePanel.className).toContain('is-open');
    expect(screen.getByText('Codex wants to use shell exec')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(allowOnce).toHaveBeenCalledOnce();
    expect(dismissToast).toHaveBeenCalledWith('approval-1');
  });

  describe('approval card in the queue', () => {
    function approval(overrides: Record<string, unknown> = {}) {
      return {
        id: 'approval-open',
        message: 'Codex wants to use shell exec',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        sessionId: 'session-1',
        conversationTitle: 'Repo Chat',
        ...overrides,
      };
    }
    function openQueue(count: number) {
      const trigger = screen.getByRole('button', {
        name: `${count} pending approval${count === 1 ? '' : 's'}`,
      });
      fireEvent.click(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      return trigger;
    }
    const queueOpen = () =>
      screen
        .getByRole('region', { name: 'Pending approvals' })
        .className.includes('is-open');

    test('its body is a button that opens the chat that asked and closes the queue, leaving the alert', () => {
      const onNavigate = vi.fn();
      const deny = vi.fn();
      notifications = [
        approval({
          onNavigate,
          actions: [{ label: 'Deny', variant: 'danger', onClick: deny }],
        }),
        approval({ id: 'approval-other', message: 'Claude wants to browse' }),
      ];
      render(<NotificationContainer />);
      openQueue(2);
      const open = screen.getByRole('button', {
        name: 'Open chat: Codex wants to use shell exec',
      });
      // Keyboard users reach it as a real button.
      open.focus();
      expect(document.activeElement).toBe(open);
      fireEvent.click(open);
      expect(onNavigate).toHaveBeenCalledOnce();
      expect(deny).not.toHaveBeenCalled();
      expect(dismissToast).not.toHaveBeenCalled();
      expect(queueOpen()).toBe(false);
    });

    test('decision buttons and the session-grant menu answer in place without opening the chat', () => {
      navigate.mockClear();
      const onNavigate = vi.fn();
      const deny = vi.fn();
      const allowOnce = vi.fn();
      const allowSession = vi.fn();
      notifications = [
        approval({
          onNavigate,
          actionsMenuLabel: 'Allow for this session',
          actions: [
            { label: 'Deny', variant: 'danger', onClick: deny },
            { label: 'Allow once', variant: 'primary', onClick: allowOnce },
            {
              label: 'Allow this tool',
              variant: 'secondary',
              onClick: allowSession,
              inMenu: true,
            },
          ],
        }),
        approval({ id: 'approval-2', message: 'Claude wants to browse' }),
        approval({ id: 'approval-3', message: 'Gemini wants to edit' }),
      ];
      render(<NotificationContainer />);
      openQueue(3);
      fireEvent.click(
        screen.getByRole('button', { name: 'Allow for this session' }),
      );
      fireEvent.click(
        screen.getByRole('menuitem', { name: 'Allow this tool' }),
      );
      expect(allowSession).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
      expect(allowOnce).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
      expect(deny).toHaveBeenCalledOnce();
      expect(onNavigate).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(queueOpen()).toBe(true);
    });

    test('Review, the action that opens the card, closes the queue', () => {
      const review = vi.fn();
      notifications = [
        approval({
          actions: [
            {
              label: 'Review',
              variant: 'primary',
              opensDestination: true,
              onClick: review,
            },
          ],
        }),
        approval({ id: 'approval-2', message: 'Claude wants to browse' }),
      ];
      render(<NotificationContainer />);
      openQueue(2);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(review).toHaveBeenCalledOnce();
      expect(queueOpen()).toBe(false);
    });

    test('a card with only a navigateTo destination opens it from the body', () => {
      navigate.mockClear();
      notifications = [
        approval({
          metadata: { navigateTo: { path: '/chats/abc' } },
          actions: [],
        }),
      ];
      render(<NotificationContainer />);
      openQueue(1);
      fireEvent.click(screen.getByRole('button', { name: /^Open chat:/ }));
      expect(navigate).toHaveBeenCalledWith('/chats/abc');
    });

    test('the dismiss button hides the alert without opening the chat', () => {
      const onNavigate = vi.fn();
      notifications = [approval({ onNavigate, actions: [] })];
      render(<NotificationContainer />);
      openQueue(1);
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss approval alert' }),
      );
      expect(dismissToast).toHaveBeenCalledWith('approval-open');
      expect(onNavigate).not.toHaveBeenCalled();
    });
  });

  test('an approval card shows what the tool call will actually do (#1545)', () => {
    // The tool name alone is not a decision: "Claude wants to use Bash" reads
    // the same for `git status` and for the command below.
    notifications = [
      {
        id: 'approval-1',
        message: 'Claude wants to use Bash',
        type: 'tool-approval',
        toolPreview: 'rm -rf /var/tmp/scratch',
        timestamp: Date.now(),
        dismissed: false,
        actions: [
          { label: 'Allow once', variant: 'primary', onClick: vi.fn() },
          {
            label: 'Allow Bash for this session',
            variant: 'secondary',
            onClick: vi.fn(),
          },
        ],
      },
    ];

    render(<NotificationContainer />);
    fireEvent.click(screen.getByRole('button', { name: '1 pending approval' }));

    expect(screen.getByText('rm -rf /var/tmp/scratch')).toBeTruthy();
    // The standing grant has to say what it grants — "Allow for Session" reads
    // as a grant for this one call.
    expect(
      screen.getByRole('button', { name: 'Allow Bash for this session' }),
    ).toBeTruthy();
  });

  test('#3382: an approval card shows a multi-line command whole, sanitised, next to Allow and Deny', async () => {
    // The preview is built by the real shared reader the toast handler uses;
    // only the toast store is stubbed here.
    const { toolRequestPreviewFromPayload } = await import(
      '@kontourai/station-shared/tool-request-preview'
    );
    const RLO = String.fromCodePoint(0x202e);
    const NEL = String.fromCodePoint(0x85);
    const toolPreview = toolRequestPreviewFromPayload({
      toolName: 'Bash',
      toolInput: { command: `echo ${RLO}a\nrm${NEL}-rf /` },
    });
    notifications = [
      {
        id: 'approval-1',
        message: 'Claude wants to use Bash',
        type: 'tool-approval',
        toolPreview,
        timestamp: Date.now(),
        dismissed: false,
        actions: [
          { label: 'Allow once', variant: 'primary', onClick: vi.fn() },
          { label: 'Deny', variant: 'danger', onClick: vi.fn() },
        ],
      },
    ];

    render(<NotificationContainer />);
    fireEvent.click(screen.getByRole('button', { name: '1 pending approval' }));

    const shown = screen.getByText((_content, element) =>
      Boolean(
        element?.childElementCount === 0 &&
          element.textContent?.startsWith('echo a'),
      ),
    );
    expect(shown.textContent).toBe('echo a \u23ce rm -rf /');
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
  });

  test("the pill takes the user to the request's own card on screen instead of opening a second copy", () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'OpenCode wants to use cd /tmp && gh api x',
        type: 'tool-approval',
        sessionId: 'thread-7',
        approvalRequestId: 'req-7',
        timestamp: Date.now(),
        dismissed: false,
        actions: [
          { label: 'Allow once', variant: 'primary', onClick: vi.fn() },
        ],
      },
    ];
    const scrollIntoView = vi.fn();
    render(
      <div>
        {/* The transcript card for ANOTHER thread's same request id, then
            this request's own card (as ToolCallDisplay marks them). */}
        <div
          className="tool-call"
          data-approval-thread="thread-other"
          data-approval-id="req-7"
        >
          <div className="action-row approval-decision-row">
            <button type="button" className="button button--primary">
              Wrong
            </button>
          </div>
        </div>
        <div
          className="tool-call"
          data-approval-thread="thread-7"
          data-approval-id="req-7"
          ref={(element) => {
            if (!element) return;
            element.scrollIntoView = scrollIntoView;
            // Laid out (jsdom has no layout): a rendered card has a box.
            element.getBoundingClientRect = () =>
              ({ width: 300, height: 40 }) as DOMRect;
          }}
        >
          <div className="action-row approval-decision-row">
            <button type="button" className="button button--primary">
              Allow once
            </button>
          </div>
        </div>
        <NotificationContainer />
      </div>,
    );

    const pill = screen.getByRole('button', { name: '1 pending approval' });
    fireEvent.click(pill);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.textContent).toBe('Allow once');
    expect(pill.getAttribute('aria-expanded')).toBe('false');
  });

  test.each([
    'at the deadline',
    'never',
    'rejects',
    'focus moves',
    'omitted',
    'trigger removed',
  ] as const)(
    'reveals a visible approval whose controls arrive %s',
    async (scenario) => {
      notifications = [
        {
          id: 'approval-lazy',
          message: 'Pending request',
          type: 'tool-approval',
          sessionId: 'thread-7',
          approvalRequestId: 'lazy',
          timestamp: Date.now(),
          dismissed: false,
          actions: [],
        },
      ];
      const scroll = vi.fn();
      if (scenario === 'rejects') {
        scroll.mockImplementationOnce(() => {
          throw new Error('Reveal failed');
        });
      }
      const decide = vi.fn();
      const tree = (ready: boolean) => (
        <>
          <button type="button">Other control</button>
          <div
            data-approval-id="lazy"
            data-approval-thread="thread-7"
            ref={(card) => {
              if (!card) return;
              card.getBoundingClientRect = () => new DOMRect(0, 0, 300, 40);
              card.scrollIntoView = scroll;
            }}
          >
            {ready ? (
              <div className="approval-decision-row">
                <button type="button" onClick={decide}>
                  Inline allow
                </button>
              </div>
            ) : scenario === 'omitted' ? (
              <span hidden data-approval-controls="omitted" />
            ) : (
              <div role="status" aria-label="Loading approval controls" />
            )}
          </div>
          <NotificationContainer />
        </>
      );
      const initialNotifications = notifications;
      const view = render(tree(false));
      const pill = screen.getByRole('button', { name: '1 pending approval' });
      vi.useFakeTimers({
        toFake: ['performance', 'setTimeout', 'clearTimeout'],
      });
      try {
        if (scenario === 'at the deadline') {
          // Commit exactly at the deadline, ahead of the reveal's final check.
          setTimeout(() => flushSync(() => view.rerender(tree(true))), 450);
        }
        pill.focus();
        fireEvent.click(pill);
        expect(pill.getAttribute('aria-expanded')).toBe('false');
        if (scenario === 'rejects') view.rerender(tree(true));
        if (scenario === 'trigger removed') {
          notifications = [];
          view.rerender(tree(false));
          expect(pill.isConnected).toBe(false);
          // A replacement appears before React flushes the old reveal's update.
          setTimeout(() => {
            notifications = initialNotifications;
            flushSync(() => view.rerender(tree(false)));
          }, 451);
        }
        if (scenario === 'focus moves') {
          screen.getByRole('button', { name: 'Other control' }).focus();
          view.rerender(tree(true));
        }
        await act(() => vi.advanceTimersByTimeAsync(500));
        if (scenario === 'rejects') {
          expect(pill.getAttribute('aria-expanded')).toBe('true');
          fireEvent.click(pill);
          fireEvent.click(pill);
          await act(async () => {});
        }
        if (scenario === 'omitted') expect(scroll).toHaveBeenCalledOnce();
        if (scenario === 'trigger removed') {
          expect(
            screen
              .getByRole('button', { name: '1 pending approval' })
              .getAttribute('aria-expanded'),
          ).toBe('false');
        }
        if (scenario === 'at the deadline' || scenario === 'rejects') {
          expect(document.activeElement).toBe(
            screen.getByRole('button', {
              name: 'Inline allow',
            }),
          );
        } else if (scenario === 'focus moves') {
          expect(document.activeElement).toBe(
            screen.getByRole('button', {
              name: 'Other control',
            }),
          );
        }
        expect(pill.getAttribute('aria-expanded')).toBe(
          String(scenario === 'never'),
        );
        expect(decide).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test('the pill opens the queue when no card for the request is on screen', () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'OpenCode wants to use cd /tmp && gh api x',
        type: 'tool-approval',
        sessionId: 'thread-7',
        approvalRequestId: 'req-7',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
    ];
    render(<NotificationContainer />);
    const pill = screen.getByRole('button', { name: '1 pending approval' });
    fireEvent.click(pill);
    expect(pill.getAttribute('aria-expanded')).toBe('true');
  });

  test('with more than one request, the pill opens the queue even when a card is on screen', () => {
    notifications = [1, 2].map((n) => ({
      id: `approval-${n}`,
      message: `Request ${n}`,
      type: 'tool-approval',
      sessionId: 'thread-7',
      approvalRequestId: `req-${n}`,
      timestamp: Date.now(),
      dismissed: false,
      actions: [],
    }));
    render(
      <div>
        <div
          className="tool-call"
          data-approval-thread="thread-7"
          data-approval-id="req-1"
          ref={(element) => {
            if (!element) return;
            element.getBoundingClientRect = () =>
              ({ width: 300, height: 40 }) as DOMRect;
          }}
        >
          <button type="button" className="tool-call__approve-btn">
            Allow once
          </button>
        </div>
        <NotificationContainer />
      </div>,
    );
    const pill = screen.getByRole('button', { name: '2 pending approvals' });
    fireEvent.click(pill);
    expect(pill.getAttribute('aria-expanded')).toBe('true');
  });

  test('a card that is mounted but not laid out does not swallow the tap', () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'Request',
        type: 'tool-approval',
        sessionId: 'thread-7',
        approvalRequestId: 'req-7',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
    ];
    render(
      <div>
        <div
          className="tool-call"
          data-approval-thread="thread-7"
          data-approval-id="req-7"
        >
          <button type="button" className="tool-call__approve-btn">
            Allow once
          </button>
        </div>
        <NotificationContainer />
      </div>,
    );
    const pill = screen.getByRole('button', { name: '1 pending approval' });
    fireEvent.click(pill);
    expect(pill.getAttribute('aria-expanded')).toBe('true');
  });

  test('a chat pane presenting its own approval takes it off the app-wide pill', () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'Request',
        type: 'tool-approval',
        sessionId: 'thread-claimed',
        approvalRequestId: 'req-1',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
    ];
    const release = claimApprovalThreads(['thread-claimed']);
    const view = render(<NotificationContainer />);
    expect(
      screen.queryByRole('button', { name: /pending approval/ }),
    ).toBeNull();
    act(() => release());
    expect(
      screen.getByRole('button', { name: '1 pending approval' }),
    ).toBeTruthy();
    view.unmount();
  });

  test('an approval card with no derivable preview renders no empty preview row', () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'Claude wants to use AskUserQuestion',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
    ];

    render(<NotificationContainer />);
    fireEvent.click(screen.getByRole('button', { name: '1 pending approval' }));

    expect(document.querySelector('.toast-card__detail--tool')).toBeNull();
  });

  test('collapses an open approval queue on Escape or an outside tap', async () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'Codex wants to use shell exec',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [],
      },
    ];

    render(
      <div>
        <button type="button">Outside</button>
        <NotificationContainer />
      </div>,
    );

    const queueTrigger = screen.getByRole('button', {
      name: '1 pending approval',
    });
    // Focus has to be moved *into* the open panel before each close, or the
    // assertions below pass on a trigger that simply never lost focus — which
    // is exactly how a version of this test survived a build with no restore
    // wired in at all.
    const focusInsidePanel = () =>
      screen.getByRole('button', { name: 'Dismiss approval alert' }).focus();

    queueTrigger.focus();
    fireEvent.click(queueTrigger);
    focusInsidePanel();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(queueTrigger.getAttribute('aria-expanded')).toBe('false');
    await flushRestore();
    expect(document.activeElement).toBe(queueTrigger);

    // archive#1259: a tap on non-focusable chrome closed the popover and left
    // focus stranded on whatever the panel had — in a browser, on `<body>`.
    fireEvent.click(queueTrigger);
    focusInsidePanel();
    fireEvent.pointerDown(document.body);
    expect(queueTrigger.getAttribute('aria-expanded')).toBe('false');
    await flushRestore();
    expect(document.activeElement).toBe(queueTrigger);

    // …but a tap that landed on a real control keeps that control
    // (archive#1206 gap 1). This is the assertion that stops the fix from
    // becoming focus theft on the pointer path.
    fireEvent.click(queueTrigger);
    const outside = screen.getByRole('button', { name: 'Outside' });
    outside.focus();
    fireEvent.pointerDown(outside);
    expect(queueTrigger.getAttribute('aria-expanded')).toBe('false');
    await flushRestore();
    expect(document.activeElement).toBe(outside);
  });

  /**
   * archive#1259, the case that made this popover worse than an ordinary
   * bypass: approving the last pending request empties `approvals`, which
   * unmounts the queue element *and the trigger inside it*. Nothing restored
   * on that path at all — focus was left on `<body>`, archive#1126's outcome,
   * from the surface's own primary action.
   *
   * jsdom proves this half: it is about a node being removed from the document
   * and the walk continuing to an ancestor, both of which jsdom models
   * faithfully. What jsdom cannot prove — that an ancestor which is present but
   * cannot hold focus is skipped — is the browser half, covered by
   * `tests/dialog-return-focus.spec.ts` for the shared module and by
   * `tests/orchestration-chat-flow.spec.ts` for this surface.
   */
  test('restores past the trigger its own approval destroyed', async () => {
    const allowOnce = vi.fn();
    notifications = [
      {
        id: 'approval-1',
        message: 'Codex wants to use shell exec',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [
          { label: 'Allow once', variant: 'primary', onClick: allowOnce },
        ],
      },
      {
        id: 'info-1',
        message: 'Build finished',
        type: 'info',
        timestamp: Date.now(),
        dismissed: false,
      },
    ];

    const { rerender } = render(<NotificationContainer />);
    const queueTrigger = screen.getByRole('button', {
      name: '1 pending approval',
    });
    queueTrigger.focus();
    fireEvent.click(queueTrigger);

    const allow = screen.getByRole('button', { name: 'Allow once' });
    allow.focus();
    fireEvent.click(allow);
    expect(dismissToast).toHaveBeenCalledWith('approval-1');

    // What `ToastContext` does with that dismissal, applied to the store the
    // component reads.
    notifications = notifications.filter((item) => item.id !== 'approval-1');
    act(() => {
      rerender(<NotificationContainer />);
    });
    expect(
      screen.queryByRole('button', { name: '1 pending approval' }),
    ).toBeNull();
    expect(queueTrigger.isConnected).toBe(false);

    await flushRestore();
    const container = document.querySelector('.notification-container');
    expect(container).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(container);
  });

  /**
   * The same path when the approval was the only notification: the container
   * returns `null` too, so the walk has to carry on past it. This is the case a
   * fallback that stopped at the component's own root would fail.
   */
  test('walks past the container when the approval was the last notification', async () => {
    notifications = [
      {
        id: 'approval-1',
        message: 'Codex wants to use shell exec',
        type: 'tool-approval',
        timestamp: Date.now(),
        dismissed: false,
        actions: [{ label: 'Deny', variant: 'danger', onClick: vi.fn() }],
      },
    ];

    const { container, rerender } = render(<NotificationContainer />);
    const queueTrigger = screen.getByRole('button', {
      name: '1 pending approval',
    });
    queueTrigger.focus();
    fireEvent.click(queueTrigger);
    const deny = screen.getByRole('button', { name: 'Deny' });
    deny.focus();
    fireEvent.click(deny);

    notifications = [];
    act(() => {
      rerender(<NotificationContainer />);
    });
    expect(document.querySelector('.notification-container')).toBeNull();

    await flushRestore();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(container);
  });

  test('dismisses transient notifications without hiding pending approvals', () => {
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

    test('an approval card in the queue swipes away without opening its chat', () => {
      const onNavigate = vi.fn();
      notifications = [
        {
          id: 'approval-swipe',
          message: 'Codex wants to run a command',
          type: 'tool-approval',
          timestamp: Date.now(),
          dismissed: false,
          onNavigate,
          actions: [{ label: 'Deny', variant: 'danger', onClick: vi.fn() }],
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      expect(card.className).toContain('toast-card--swipe');
      // The swipe starts on the card body, which is the open-chat control.
      const body = screen.getByRole('button', { name: /^Open chat:/ });
      swipe(body, -200);
      fireEvent.click(body, { detail: 1 });
      act(() => vi.runAllTimers());
      expect(dismissToast).toHaveBeenCalledWith('approval-swipe');
      expect(onNavigate).not.toHaveBeenCalled();
    });

    test('an approval card whose decision is in flight is not swiped away', () => {
      notifications = [
        {
          id: 'approval-busy',
          message: 'Codex wants to run a command',
          type: 'tool-approval',
          timestamp: Date.now(),
          dismissed: false,
          pendingAction: 0,
          actions: [{ label: 'Deny', variant: 'danger', onClick: vi.fn() }],
        },
      ];
      render(<NotificationContainer />);
      const card = screen.getByTestId('toast-card');
      expect(card.className).not.toContain('toast-card--swipe');
      swipe(card, -200);
      act(() => vi.runAllTimers());
      expect(dismissToast).not.toHaveBeenCalled();
    });
  });
});
