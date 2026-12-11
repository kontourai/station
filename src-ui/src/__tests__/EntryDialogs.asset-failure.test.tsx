/** @vitest-environment jsdom */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LazyBoundary } from '../components/LazyBoundary';
import { StationDetailsHost } from '../components/notifications/StationConditions';
import { openStationDetails } from '../components/notifications/stationDetailsEvents';
import { PermissionManager, usePermissions } from '../core/PermissionManager';
import { consumePendingConnectionsModal } from '../lib/connectionModalEvents';

const { fetchMock, rejectAsset } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  rejectAsset: vi.fn(async () => {
    throw new Error('Fixture UI asset is unavailable');
  }),
}));

vi.mock('../components/LazyBoundary', async (original) => {
  const actual = await original<typeof import('../components/LazyBoundary')>();
  return {
    ...actual,
    LazyBoundary: (props: Parameters<typeof actual.LazyBoundary>[0]) => (
      <actual.LazyBoundary {...props} load={rejectAsset} />
    ),
  };
});
vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({
    apiBase: 'https://fixture.test',
    activeConnection: {
      id: 'fixture',
      name: 'Fixture Station',
      url: 'https://fixture.test',
    },
  }),
}));
vi.mock('@kontourai/station-sdk', () => ({
  authenticatedFetch: (...args: unknown[]) => fetchMock(...args),
}));
vi.mock('../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://fixture.test' }),
}));
vi.mock('../platform/native/useNativeConsentBroker', () => ({
  useNativeConsentBroker: () => null,
}));
vi.mock('../hooks/useIsMobile', async (original) => ({
  ...(await original<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => true,
}));

function AskForInstall({ onResult }: { onResult: (result: boolean) => void }) {
  const { requestInstallConsent } = usePermissions();
  return (
    <button
      type="button"
      onClick={() => {
        void requestInstallConsent('fixture', 'Fixture Plugin', [
          { permission: 'network.fetch', tier: 'active' },
        ]).then(onResult);
      }}
    >
      Review install
    </button>
  );
}

const surfaces = [
  {
    title: 'Station details',
    action: 'Manage Stations',
    open: () => act(openStationDetails),
    surface: (_decision: (result: boolean) => void) => <StationDetailsHost />,
  },
  {
    title: 'Install this plugin?',
    action: 'Deny',
    open: () =>
      fireEvent.click(screen.getByRole('button', { name: 'Review install' })),
    surface: (onResult: (result: boolean) => void) => (
      <PermissionManager>
        <AskForInstall onResult={onResult} />
      </PermissionManager>
    ),
  },
];

beforeEach(() => {
  fetchMock.mockReset();
  rejectAsset.mockClear();
  // jsdom has no layout, so place ordinary dialog panels at the viewport edge.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      const panel = this.matches('.responsive-surface-panel');
      return DOMRect.fromRect({
        y: panel ? 400 : 0,
        width: 390,
        height: panel ? 300 : 700,
      });
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

test.each(surfaces)(
  '$title keeps its phone sheet actions during a UI asset failure',
  async ({ title, action, open, surface }) => {
    const probe = render(
      <LazyBoundary load={rejectAsset} componentProps={{}} pending={null} />,
      { onCaughtError: () => {} },
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      "Couldn't load",
    );
    expect(rejectAsset).toHaveBeenCalledOnce();
    probe.unmount();

    const decision = vi.fn();
    render(surface(decision), { onCaughtError: () => {} });
    open();
    const dialog = screen.getByRole('dialog', { name: title });
    const overlay = dialog.closest('.responsive-surface-overlay');
    await act(async () => {});
    const handle = overlay?.querySelector<HTMLElement>('[data-sheet-handle]');
    if (!handle) throw new Error('Phone sheet did not show its drag handle');
    fireEvent.pointerDown(handle, { button: 0, clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(window, { clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(window, { button: 0, clientY: 60, pointerId: 1 });
    await waitFor(() =>
      expect(overlay?.hasAttribute('data-sheet-expanded')).toBe(true),
    );
    expect(screen.queryByRole('alert')).toBeNull();

    const actionButton = within(dialog).getByRole('button', { name: action });
    fireEvent.click(actionButton);
    if (title === 'Station details') {
      expect(consumePendingConnectionsModal()).toEqual({ mode: 'list' });
    } else {
      await waitFor(() => expect(decision).toHaveBeenCalledWith(false));
    }
    expect(screen.queryByRole('dialog', { name: title })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  },
);
