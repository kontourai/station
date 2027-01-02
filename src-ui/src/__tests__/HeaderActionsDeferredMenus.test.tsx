/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import axe from 'axe-core';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AgentData } from '../contexts/AgentsContext';
import type { NavigationView } from '../types';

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
  telemetry: { track: stubs.telemetryTrack },
  useEngineConnectionsQuery: () => ({ data: [] }),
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

let agents: AgentData[] = [];
vi.mock('../contexts/AgentsContext', () => ({ useAgents: () => agents }));
vi.mock('../contexts/NavigationContext', () => ({
  useNavigationActions: () => ({ navigate: stubs.navigate }),
}));

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    provider: 'test',
    user: { alias: 'alex', name: 'Alex Jordan' },
  }),
}));
vi.mock('../hooks/useAccountPreview', () => ({
  useAccountPreview: () => stubs.accountPreview(),
}));

const stubs = vi.hoisted(() => ({
  accountPreview: vi.fn(() => false),
  notificationHistory: vi.fn(),
  telemetryTrack: vi.fn(),
  navigate: vi.fn(),
  overflowMenu: vi.fn(),
  launchChat: vi.fn(),
  releaseLaunchOwner: vi.fn(),
}));

vi.mock('../components/notifications/NotificationHistory', () => ({
  default: (props: { isOpen: boolean }) => {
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
  default: (props: { isOpen: boolean }) => {
    stubs.overflowMenu(props);
    return props.isOpen ? <div data-testid="deferred-overflow-menu" /> : null;
  },
}));

import { HeaderActions } from '../components/header/HeaderActions';
import { OPEN_NEW_CHAT_EVENT } from '../lib/newChatIntent';

type OpenState = {
  showHelp?: boolean;
  showNotifications?: boolean;
  showOverflow?: boolean;
};

function header(open: OpenState = {}, currentView?: NavigationView) {
  return (
    <HeaderActions
      currentView={currentView}
      showHelp={open.showHelp ?? false}
      showNotifications={open.showNotifications ?? false}
      showOverflow={open.showOverflow ?? false}
      userInitials="ST"
      onCloseHelp={vi.fn()}
      onCloseNotifications={vi.fn()}
      onCloseOverflow={vi.fn()}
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

/**
 * The overflow button by its exact name, after axe finds the name and every
 * ARIA reference valid. axe reports a missing referenced id as `incomplete`,
 * not as a violation, so both must be empty.
 */
async function overflowButton(name: string) {
  const button = await screen.findByRole('button', { name });
  const rules = ['aria-valid-attr-value', 'button-name', 'duplicate-id-aria'];
  const results = await axe.run(button, { runOnly: rules });
  expect(results.violations).toEqual([]);
  expect(results.incomplete).toEqual([]);
  expect(results.passes.map((rule) => rule.id)).toEqual(
    expect.arrayContaining(['aria-valid-attr-value', 'button-name']),
  );
  return button;
}

const surfaces = [
  {
    name: 'notification history',
    prop: 'showNotifications' as const,
    testId: 'deferred-notification-history',
    stub: stubs.notificationHistory,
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
    stubs.accountPreview.mockReset().mockReturnValue(false);
    stubs.launchChat.mockReset().mockResolvedValue('new-chat');
    stubs.releaseLaunchOwner.mockClear();
    stubs.navigate.mockClear();
    stubs.telemetryTrack.mockClear();
    agents = [
      { slug: agentId('other-agent'), name: 'Other Agent' },
      { slug: agentId('station'), name: 'Station Assistant' },
    ];
  });

  for (const surface of surfaces) {
    test(`mounts the ${surface.name} once its surface opens`, async () => {
      render(header({ [surface.prop]: true }));

      // `findBy*` rather than `getBy*`: the component arrives across a
      // dynamic-import boundary, so it is legitimately absent on first paint.
      expect(await screen.findByTestId(surface.testId)).toBeTruthy();
      expect(surface.stub).toHaveBeenCalled();
    });

    test(`never reaches the ${surface.name} while its surface is closed`, async () => {
      render(header());

      // Give the lazy boundary the same chance to resolve it gets when open, so
      // this asserts "never mounted", not merely "has not mounted yet". The
      // invocation check is the load-bearing one: the panel renders null while
      // closed, so markup alone cannot tell a removed gate from a live one.
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(screen.queryByTestId(surface.testId)).toBeNull();
      expect(surface.stub).not.toHaveBeenCalled();
    });
  }

  test('names the overflow button More actions without the account preview', async () => {
    render(header());
    expect((await overflowButton('More actions')).textContent).toBe('⋯');
  });

  test('names the account button while its initials load, after they fail and once they arrive', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    stubs.accountPreview.mockReturnValue(true);
    let rejectImport!: (error: Error) => void;
    vi.doMock(
      '../components/header/AccountIdentity',
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectImport = reject;
        }),
    );

    try {
      const view = render(header());
      const loading = await overflowButton('Account and settings');
      expect(loading.textContent).toBe('⋯');

      await waitFor(() => expect(rejectImport).toBeTypeOf('function'));
      await act(async () => {
        rejectImport(new Error('Account chunk unavailable'));
        await vi.dynamicImportSettled();
      });
      await waitFor(() => expect(consoleError).toHaveBeenCalled());
      const failed = await overflowButton('Account and settings');
      expect(failed.textContent).toBe('⋯');
      view.unmount();

      vi.doUnmock('../components/header/AccountIdentity');
      render(header());
      const loaded = await overflowButton('Account and settings AJ');
      // The visible initials are an element of their own, apart from the
      // hidden label.
      expect(within(loaded).getByText('AJ').textContent).toBe('AJ');
    } finally {
      vi.doUnmock('../components/header/AccountIdentity');
      consoleError.mockRestore();
    }
  });

  test('loads the Help prompts and launches once with the Project and Station Assistant', async () => {
    render(header({ showHelp: true }, { type: 'project', slug: 'alpha' }));
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'What is happening in this project?',
      }),
    );
    expect(stubs.launchChat).toHaveBeenCalledExactlyOnceWith(
      'station',
      'Station Assistant',
      expect.stringContaining('project "alpha"'),
      'alpha',
      undefined,
      expect.objectContaining({ executionMode: expect.any(String) }),
    );
    await waitFor(() =>
      expect(stubs.telemetryTrack).toHaveBeenCalledWith('ui.chat.entry', {
        source: 'header-help',
        outcome: 'launched',
        projectScoped: 1,
      }),
    );
    expect(stubs.navigate).not.toHaveBeenCalled();
  });

  test('opens the prompt as a draft on the Assistant when it cannot start, and sends nothing to the Agent that can', async () => {
    agents = agents.map((agent) =>
      agent.slug === 'station' ? { ...agent, available: false } : agent,
    );
    const drafts: unknown[] = [];
    const dock = (event: Event) => {
      event.preventDefault();
      drafts.push((event as CustomEvent).detail);
    };
    window.addEventListener(OPEN_NEW_CHAT_EVENT, dock);
    try {
      render(header({ showHelp: true }, { type: 'project', slug: 'alpha' }));
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'What is happening in this project?',
        }),
      );
      expect(drafts).toEqual([
        {
          initialPrompt: expect.stringContaining('project "alpha"'),
          fillOnlyIfEmpty: true,
          selection: { context: 'alpha', agentSlug: 'station' },
        },
      ]);
    } finally {
      window.removeEventListener(OPEN_NEW_CHAT_EVENT, dock);
    }
    expect(stubs.launchChat).not.toHaveBeenCalled();
    expect(stubs.navigate).not.toHaveBeenCalled();
    expect(stubs.telemetryTrack).toHaveBeenCalledWith('ui.chat.entry', {
      source: 'header-help',
      outcome: 'draft-opened',
      projectScoped: 1,
    });
  });

  test('opens Engines without sending when this Station lists no Assistant', async () => {
    agents = agents.filter((agent) => agent.slug !== 'station');
    render(header({ showHelp: true }));

    fireEvent.click(
      await screen.findByRole('button', { name: 'Check my Station' }),
    );

    expect(stubs.launchChat).not.toHaveBeenCalled();
    expect(stubs.navigate).toHaveBeenCalledWith('/customize/engines');
    expect(stubs.telemetryTrack).toHaveBeenCalledWith('ui.chat.entry', {
      source: 'header-help',
      outcome: 'no-target',
      projectScoped: 0,
    });
  });

  test('records a rejected Help launch', async () => {
    stubs.launchChat.mockRejectedValueOnce(new Error('send failed'));
    render(header({ showHelp: true }));

    fireEvent.click(
      await screen.findByRole('button', { name: 'Check my Station' }),
    );

    await waitFor(() =>
      expect(stubs.telemetryTrack).toHaveBeenCalledWith('ui.chat.entry', {
        source: 'header-help',
        outcome: 'send-failed',
        projectScoped: 0,
      }),
    );
  });

  test('closing and reopening Help retains the launcher while a prompt is pending', async () => {
    let settle!: (key: string) => void;
    const pending = new Promise<string>((resolve) => {
      settle = resolve;
    });
    stubs.launchChat.mockReturnValue(pending);
    const view = render(header({ showHelp: true }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Check my Station' }),
    );

    view.rerender(header());
    expect(screen.queryByText('Ask Station')).toBeNull();
    expect(stubs.releaseLaunchOwner).not.toHaveBeenCalled();

    view.rerender(header({ showHelp: true }));
    expect(
      await screen.findByRole('button', { name: 'Check my Station' }),
    ).toBeTruthy();
    expect(stubs.releaseLaunchOwner).not.toHaveBeenCalled();
    await act(async () => settle('new-chat'));
    expect(stubs.launchChat).toHaveBeenCalledOnce();

    view.unmount();
    expect(stubs.releaseLaunchOwner).toHaveBeenCalledOnce();
  });

  test('opening Help after a failed idle load renders prompts without an alert', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const rejectImport = vi.fn(() => {
      throw new Error('Help chunk unavailable during idle');
    });
    vi.doMock('../components/header/HelpMenuController', rejectImport);

    try {
      const view = render(header());
      await waitFor(() => expect(rejectImport).toHaveBeenCalledOnce());
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(screen.queryByRole('alert')).toBeNull();

      vi.doUnmock('../components/header/HelpMenuController');
      view.rerender(header({ showHelp: true }));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        await screen.findByRole('button', { name: 'Check my Station' }),
      ).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.doUnmock('../components/header/HelpMenuController');
      consoleError.mockRestore();
    }
  });

  test('reopening Help after closing during its automatic retry requires a Retry press', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const idleImport = vi.fn(() => {
      throw new Error('Help unavailable during idle');
    });
    let rejectRetry!: (error: Error) => void;
    const retryImport = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectRetry = reject;
        }),
    );
    const reopenedImport = vi.fn(() => {
      throw new Error('Unexpected Help load on reopen');
    });
    vi.doMock('../components/header/HelpMenuController', idleImport);

    try {
      const view = render(header());
      await waitFor(() => expect(idleImport).toHaveBeenCalledOnce());
      await act(async () => {
        await vi.dynamicImportSettled();
      });

      vi.doMock('../components/header/HelpMenuController', retryImport);
      view.rerender(header({ showHelp: true }));
      await waitFor(() => expect(retryImport).toHaveBeenCalledOnce());
      expect(screen.getByRole('status', { name: 'Loading help' })).toBeTruthy();
      view.rerender(header());
      await act(async () => {
        rejectRetry(new Error('Help retry failed while closed'));
        await vi.dynamicImportSettled();
      });
      expect(screen.queryByRole('alert')).toBeNull();

      vi.doMock('../components/header/HelpMenuController', reopenedImport);
      view.rerender(header({ showHelp: true }));
      await act(async () => {
        await vi.dynamicImportSettled();
      });
      expect(reopenedImport).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toContain(
        "Couldn't load this part of Station.",
      );
      const retry = screen.getByRole('button', { name: 'Retry' });

      vi.doUnmock('../components/header/HelpMenuController');
      fireEvent.click(retry);
      expect(
        await screen.findByRole('button', { name: 'Check my Station' }),
      ).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.doUnmock('../components/header/HelpMenuController');
      consoleError.mockRestore();
    }
  });

  test('a Help import rejected during idle has a focused Retry when opened', async () => {
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const rejectImport = vi.fn(() => {
      throw new Error('Help chunk unavailable');
    });
    vi.doMock('../components/header/HelpMenuController', rejectImport);

    try {
      const view = render(header());
      await waitFor(() => expect(rejectImport).toHaveBeenCalledOnce());
      expect(screen.queryByRole('alert')).toBeNull();

      view.rerender(header({ showHelp: true }));
      expect((await screen.findByRole('alert')).textContent).toContain(
        "Couldn't load this part of Station.",
      );
      expect(
        screen.queryByRole('button', { name: 'Check my Station' }),
      ).toBeNull();
      expect(stubs.launchChat).not.toHaveBeenCalled();

      vi.doUnmock('../components/header/HelpMenuController');
      const retry = screen.getByRole('button', { name: 'Retry' });
      expect(document.activeElement).toBe(retry);
      fireEvent.click(retry);

      const firstPrompt = await screen.findByRole('button', {
        name: 'What needs my attention?',
      });
      expect(document.activeElement).toBe(firstPrompt);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(stubs.launchChat).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../components/header/HelpMenuController');
      consoleError.mockRestore();
    }
  });
});
