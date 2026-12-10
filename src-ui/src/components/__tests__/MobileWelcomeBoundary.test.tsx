// @vitest-environment jsdom
import type { SavedConnection } from '@kontourai/station-connect';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPEN_CONNECTIONS_MODAL_EVENT } from '../../lib/connectionModalEvents';
import { firstRunStore } from '../first-run/first-run-store';
import { MobileWelcomeBoundary } from '../MobileWelcomeBoundary';

const state = vi.hoisted(() => ({
  isMobile: true,
  connections: [] as SavedConnection[],
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ connections: state.connections }),
}));
vi.mock('../../platform/PlatformProfileContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../platform/PlatformProfileContext')
  >()),
  usePlatformProfile: () => ({ isMobile: state.isMobile }),
}));

afterEach(() => {
  cleanup();
  firstRunStore.reset();
});
beforeEach(() => {
  state.isMobile = true;
  state.connections = [];
});

function savedConnection(): SavedConnection {
  return {
    profileVersion: 4,
    id: 'computer',
    name: 'My computer',
    url: 'https://computer.example',
    endpoints: [
      {
        endpointVersion: 1,
        id: 'direct',
        kind: 'lan-https',
        url: 'https://computer.example',
        priority: 0,
      },
    ],
    selectedEndpointId: 'direct',
    accessMethods: [
      {
        accessVersion: 1,
        id: 'direct',
        kind: 'direct-http',
        endpointId: 'direct',
      },
    ],
    selectedAccessMethodId: 'direct',
    environmentId: null,
    authProtocolVersion: null,
    capabilities: null,
    credentialRef: { credentialVersion: 1, kind: 'connection', id: 'computer' },
    credentialState: 'saved',
  };
}

describe('fresh phone connection entry', () => {
  it('withholds application effects and opens the existing connection flow', () => {
    const applicationMounted = vi.fn();
    function Application() {
      applicationMounted();
      return <div>Workspace</div>;
    }
    const onOpen = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    try {
      render(
        <MobileWelcomeBoundary>
          <Application />
        </MobileWelcomeBoundary>,
      );
      expect(applicationMounted).not.toHaveBeenCalled();
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        'Connect to your Station',
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Scan pairing QR code' }),
      );
      expect(onOpen).toHaveBeenCalledOnce();
      expect((onOpen.mock.calls[0][0] as CustomEvent).detail).toEqual({
        mode: 'pair-device',
      });
    } finally {
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    }
  });

  it('opens the sample without the tour, pairing, or the application', async () => {
    const request = vi.spyOn(globalThis, 'fetch');
    const openPairing = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, openPairing);
    try {
      render(
        <MobileWelcomeBoundary>
          <div>Protected workspace</div>
        </MobileWelcomeBoundary>,
      );
      const sampleEntry = screen.getByRole('button', {
        name: 'look around a sample',
      });
      expect(sampleEntry.closest('p')?.textContent).toBe(
        'You can also look around a sample before connecting.',
      );
      fireEvent.click(sampleEntry);
      const sample = await screen.findByTestId('unpaired-sample-workspace');
      expect(within(sample).queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('Protected workspace')).toBeNull();
      expect(openPairing).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
      fireEvent.click(
        within(sample).getByRole('button', { name: 'Connect your Station' }),
      );
      expect(
        screen.getByRole('button', { name: 'look around a sample' }),
      ).toBeTruthy();
      expect(screen.queryByText('Protected workspace')).toBeNull();
    } finally {
      request.mockRestore();
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, openPairing);
    }
  });

  it.each([
    ['Enter a pairing code', 'pair-code'],
    // Top level, not three levels down behind the connection manager.
    ['Enter Station address', 'connect-station'],
    ['Find nearby Stations', 'discover'],
    ['Manage Stations', 'list'],
  ])('opens the existing %s fallback directly', (label, mode) => {
    const onOpen = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    try {
      render(
        <MobileWelcomeBoundary>
          <div>Workspace</div>
        </MobileWelcomeBoundary>,
      );
      // One group, no nested disclosure: the two direct routes are buttons,
      // and the rest sit in that group's overflow (two-action cap, #3045).
      const group = screen.getByRole('group', {
        name: 'Other ways to connect',
      });
      if (mode === 'discover' || mode === 'list') {
        fireEvent.click(
          within(group).getByRole('button', { name: 'More ways to connect' }),
        );
        fireEvent.click(screen.getByRole('menuitem', { name: label }));
      } else
        fireEvent.click(within(group).getByRole('button', { name: label }));
      expect((onOpen.mock.calls[0][0] as CustomEvent).detail).toEqual({ mode });
    } finally {
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    }
  });

  it.each(['offline', 'authentication-failed'] as const)(
    'keeps recovery available for a saved Station with %s',
    (reason) => {
      state.connections = [
        { ...savedConnection(), lastError: { reason, at: 1 } },
      ];
      render(
        <MobileWelcomeBoundary>
          <div>Workspace recovery</div>
        </MobileWelcomeBoundary>,
      );
      expect(screen.getByText('Workspace recovery')).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: 'Scan pairing QR code' }),
      ).toBeNull();
    },
  );

  it('hands off to the application when a Station is saved', () => {
    const view = render(
      <MobileWelcomeBoundary>
        <div>Workspace</div>
      </MobileWelcomeBoundary>,
    );
    state.connections = [savedConnection()];
    view.rerender(
      <MobileWelcomeBoundary>
        <div>Workspace</div>
      </MobileWelcomeBoundary>,
    );
    expect(screen.getByText('Workspace')).toBeTruthy();
    state.connections = [];
    view.rerender(
      <MobileWelcomeBoundary>
        <div>Workspace</div>
      </MobileWelcomeBoundary>,
    );
    expect(screen.queryByText('Workspace')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Scan pairing QR code' }),
    ).toBeTruthy();
  });

  it('keeps a desktop first session available without a saved remote Station', () => {
    state.isMobile = false;
    render(
      <MobileWelcomeBoundary>
        <div>Start a chat</div>
      </MobileWelcomeBoundary>,
    );
    expect(screen.getByText('Start a chat')).toBeTruthy();
  });
});
