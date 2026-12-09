/**
 * @vitest-environment jsdom
 */

/**
 * The header's three dropdowns — notification history, help menu and overflow
 * menu — are mounted behind `showX && <Suspense>` + `React.lazy` so their markup
 * stays out of the first-paint chunk (archive#2751). The account menu (#1552 D1)
 * left this row for the sidebar footer, which defers it the same way
 * (`QuietSidebar.test.tsx` opens it). Each one already opened
 * with `if (!isOpen) return null`, so deferring the *mount* is meant to be
 * invisible: closed still renders nothing, open still renders the panel.
 *
 * `HeaderActions.test.tsx` cannot police that. It stubs all three modules to
 * ` => null` and only ever renders them with `showX={false}`, so forcing any
 * of the three gates to `false` leaves its 27 assertions green — verified by
 * injection. This file supplies the missing direction: it renders each surface
 * *open* and asserts the lazily-imported component actually reaches the DOM, so
 * a broken gate, a broken dynamic import, or a Suspense boundary that never
 * resolves fails here instead of shipping as a dropdown that stopped opening.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionStatusDot: () => <span data-testid="connection-status" />,
  useConnectionStatus: () => ({ status: 'connected', reason: null }),
  useConnections: () => ({
    activeConnection: { name: 'Default' },
    connections: [],
  }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  // #4519: the connected Station has no managed policy.
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  useNotificationsQuery: () => ({ isLoading: false }),
  useAttentionQuery: () => ({ data: { items: [], pendingCount: 0 } }),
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

const stubs = vi.hoisted(() => ({
  notificationHistory: vi.fn(),
  helpMenu: vi.fn(),
  overflowMenu: vi.fn(),
  launchChat: vi.fn(),
  releaseLaunchOwner: vi.fn(),
}));

vi.mock('../components/notifications/NotificationHistory', () => ({
  NotificationHistory: (props: { isOpen: boolean }) => {
    stubs.notificationHistory(props);
    return props.isOpen ? (
      <div data-testid="deferred-notification-history" />
    ) : null;
  },
}));

vi.mock('../hooks/useActiveChatSessions', async () => {
  const { useEffect } = await import('react');
  return {
    useLaunchChat: () => {
      stubs.helpMenu();
      useEffect(
        () => () => {
          stubs.releaseLaunchOwner();
        },
        [],
      );
      return stubs.launchChat;
    },
  };
});

vi.mock('../components/header/OverflowMenu', () => ({
  OverflowMenu: (props: { isOpen: boolean }) => {
    stubs.overflowMenu(props);
    return props.isOpen ? <div data-testid="deferred-overflow-menu" /> : null;
  },
}));

import { HeaderActions } from '../components/header/HeaderActions';

type OpenState = {
  showHelp?: boolean;
  showNotifications?: boolean;
  showOverflow?: boolean;
};

function header(
  open: OpenState = {},
  onHelpPrompt: ComponentProps<typeof HeaderActions>['onHelpPrompt'] = vi.fn(),
) {
  return (
    <HeaderActions
      helpPrompts={[
        { label: 'Check my Station', prompt: 'Check this Station' },
      ]}
      showHelp={open.showHelp ?? false}
      showNotifications={open.showNotifications ?? false}
      showOverflow={open.showOverflow ?? false}
      userInitials="ST"
      onCloseHelp={vi.fn()}
      onCloseNotifications={vi.fn()}
      onCloseOverflow={vi.fn()}
      onHelpPrompt={onHelpPrompt}
      onOpenConnections={vi.fn()}
      onOpenStation={() => {}}
      onOpenProfile={vi.fn()}
      onOpenHelp={vi.fn()}
      onOpenNotifications={vi.fn()}
      onToggleOverflow={vi.fn()}
      onViewAllNotifications={vi.fn()}
    />
  );
}

const surfaces = [
  {
    name: 'notification history',
    prop: 'showNotifications' as const,
    testId: 'deferred-notification-history',
    stub: stubs.notificationHistory,
  },
  {
    name: 'help menu',
    prop: 'showHelp' as const,
    testId: null,
    stub: stubs.helpMenu,
  },
  {
    name: 'overflow menu',
    prop: 'showOverflow' as const,
    testId: 'deferred-overflow-menu',
    stub: stubs.overflowMenu,
  },
];

describe('HeaderActions deferred dropdowns', () => {
  beforeEach(() => {
    for (const surface of surfaces) surface.stub.mockReset();
    stubs.launchChat.mockReset();
    stubs.releaseLaunchOwner.mockClear();
  });

  for (const surface of surfaces) {
    test(`mounts the ${surface.name} once its surface opens`, async () => {
      render(header({ [surface.prop]: true }));

      // `findBy*` rather than `getBy*`: the component arrives across a
      // dynamic-import boundary, so it is legitimately absent on first paint.
      expect(
        await (surface.testId
          ? screen.findByTestId(surface.testId)
          : screen.findByText('Ask Station')),
      ).toBeTruthy();
      expect(surface.stub).toHaveBeenCalled();
    });

    test(`never reaches the ${surface.name} while its surface is closed`, async () => {
      render(header());

      // Give the lazy boundary the same chance to resolve it gets when open, so
      // this asserts "never mounted", not merely "has not mounted yet". The
      // invocation check is the load-bearing one: the panel renders null while
      // closed, so markup alone cannot tell a removed gate from a live one.
      await waitFor(() => {
        expect(
          surface.testId
            ? screen.queryByTestId(surface.testId)
            : screen.queryByText('Ask Station'),
        ).toBeNull();
      });
      expect(
        surface.testId
          ? screen.queryByTestId(surface.testId)
          : screen.queryByText('Ask Station'),
      ).toBeNull();
      expect(surface.stub).not.toHaveBeenCalled();
    });
  }

  test('closing and reopening Help retains the launcher while a prompt is pending', async () => {
    let resolvePending!: (key: string) => void;
    const pendingLaunch = new Promise<string>((resolve) => {
      resolvePending = resolve;
    });
    stubs.launchChat.mockReturnValue(pendingLaunch);
    let launched: Promise<string> | undefined;
    const onHelpPrompt: ComponentProps<typeof HeaderActions>['onHelpPrompt'] = (
      prompt,
      launchChat,
    ) => {
      launched = launchChat('station', 'Station', prompt);
    };
    const view = render(header({ showHelp: true }, onHelpPrompt));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Check my Station' }),
    );
    expect(stubs.launchChat).toHaveBeenCalledExactlyOnceWith(
      'station',
      'Station',
      'Check this Station',
    );
    view.rerender(header({ showHelp: false }, onHelpPrompt));
    expect(screen.queryByText('Ask Station')).toBeNull();
    expect(stubs.releaseLaunchOwner).not.toHaveBeenCalled();
    view.rerender(header({ showHelp: true }, onHelpPrompt));
    expect(
      await screen.findByRole('button', { name: 'Check my Station' }),
    ).toBeTruthy();
    expect(stubs.releaseLaunchOwner).not.toHaveBeenCalled();
    await act(async () => {
      resolvePending('new-chat');
      await launched;
    });
    await expect(launched).resolves.toBe('new-chat');
    expect(stubs.launchChat).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(stubs.releaseLaunchOwner).toHaveBeenCalledTimes(1);
  });

  test('a failed deferred Help controller stays hidden while closed and can retry after reopening', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const view = render(header({ showHelp: true }));
      await screen.findByText('Ask Station');
      stubs.helpMenu.mockImplementation(() => {
        throw new Error('Help unavailable');
      });
      view.rerender(header({ showHelp: false }));
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(screen.queryByRole('alert')).toBeNull();
      view.rerender(header({ showHelp: true }));
      expect(await screen.findByRole('alert')).toBeTruthy();
      stubs.helpMenu.mockReset();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Ask Station')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });
});
