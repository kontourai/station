/**
 * @vitest-environment jsdom
 */

import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const authority = {
  apiBase: 'http://station.test',
  authorityKey: 'header-fixture',
  isCurrent: () => true,
};
let countFails = false;

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionStatusDot: () => null,
  useConnectionStatus: () => ({ status: 'connected', recheck: vi.fn() }),
  useConnections: () => ({ activeConnection: null, connections: [] }),
  usePendingPairingApproval: () => null,
}));
// The Inbox is read as in the app: the SDK's own query over `fetch`.
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  useManagedPolicyStatusQuery: () => ({ data: { state: 'none' } }),
  useFeaturePreviewsQuery: () => ({ data: [] }),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => authority,
  useApiBase: () => ({ apiBase: 'http://station.test' }),
}));
vi.mock('../hooks/useThisDeviceAccess', () => ({
  useThisDeviceAccess: () => ({ canInvite: true, level: undefined }),
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({ supervisesBundledServer: true }),
}));
vi.mock('../platform/useBundledServerStatus', () => ({
  useBundledServerStatus: () => null,
}));
// The bell's own number: the Station's and this device's together.
vi.mock('../components/notifications/unsent-here', async (original) => {
  const real =
    await original<typeof import('../components/notifications/unsent-here')>();
  return {
    ...real,
    needsYouHere: (...args: Parameters<typeof real.needsYouHere>) => {
      if (countFails) throw new Error('The count failed');
      return real.needsYouHere(...args);
    },
  };
});

import { HeaderActions } from '../components/header/HeaderActions';
import { KeyboardShortcutsProvider } from '../contexts/KeyboardShortcutsContext';

const answer = vi.fn();

beforeEach(() => {
  countFails = false;
  setClientCredentialResolver(() => ({
    origin: 'http://station.test',
    requestAuthority: authority,
  }));
  vi.stubGlobal('fetch', answer);
});

afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderHeader(data: unknown) {
  answer.mockImplementation(async () => Response.json({ success: true, data }));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const nothing = vi.fn();
  render(
    <HeaderActions
      showHelp={false}
      showNotifications={false}
      showOverflow={false}
      userInitials="ST"
      onCloseHelp={nothing}
      onCloseNotifications={nothing}
      onCloseOverflow={nothing}
      onOpenConnections={nothing}
      onOpenStation={nothing}
      onOpenProfile={nothing}
      onOpenHelp={nothing}
      onOpenNotifications={nothing}
      onToggleOverflow={nothing}
      onViewAllNotifications={nothing}
    />,
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>
          <KeyboardShortcutsProvider>{children}</KeyboardShortcutsProvider>
        </QueryClientProvider>
      ),
    },
  );
  return () =>
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ['attention'] })
      .map(({ state }) => state.status);
}

const item = {
  id: 'approval:1',
  kind: 'approval',
  title: 'Run a command',
  createdAt: '2026-10-28T12:00:00.000Z',
  updatedAt: '2026-10-28T12:00:00.000Z',
  source: { notificationId: '1', notificationSource: 'approval-inbox' },
};

test('the bell shows the number of a readable answer', async () => {
  renderHeader({ items: [item], pendingCount: 1, needsYouCount: 1 });
  expect(
    await screen.findByRole('button', { name: 'Inbox, 1 needs you' }),
  ).toBeTruthy();
});

test.each([
  ['no list', { pendingCount: 1 }],
  ['an empty entry', { items: [null], pendingCount: 1 }],
])(
  'an answer with %s leaves the header whole and the bell without a number',
  async (_case, data) => {
    const status = renderHeader(data);
    await waitFor(() => expect(status()).toEqual(['error']));
    expect(screen.getByRole('button', { name: 'Inbox' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Station menu/ })).toBeTruthy();
  },
);

test('a fault in the bell takes away only the bell', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  countFails = true;
  renderHeader({ items: [], pendingCount: 0 });
  expect(screen.getByRole('button', { name: /Station menu/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Inbox/ })).toBeNull();
});
