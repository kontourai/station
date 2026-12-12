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
  compatible: true,
  primed: 0,
}));
/** What a Station reports about the phone a typed code just connected. */
const PAIRED = {
  environmentId: 'environment-1',
  endpoint: 'https://studio.example.test:8443',
  clientInstanceId: '00000000-0000-4000-8000-000000000000',
  browserSession: false,
  device: {
    id: 'device-1',
    name: 'iPhone',
    scope: 'orchestration:read',
    createdAt: 1,
    revokedAt: null,
  },
};
vi.mock('@kontourai/station-connect', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@kontourai/station-connect')>();
  return {
    ...actual,
    useConnections: () => ({ connections: state.connections }),
    // The real card, plus a way to finish its exchange without a Station.
    JoinDevicePairingPanel: (
      props: Parameters<typeof actual.JoinDevicePairingPanel>[0],
    ) => (
      <div data-testid="inline-code-card" data-layout={props.layout}>
        <actual.JoinDevicePairingPanel {...props} />
        <button
          type="button"
          onClick={() =>
            void props.onPaired(
              PAIRED as unknown as Parameters<typeof props.onPaired>[0],
            )
          }
        >
          Finish the typed code
        </button>
      </div>
    ),
    // Saving is the connection store's job; what it hands back is the point.
    usePairedDeviceCompletion:
      ({
        passesCompatibility,
        onPairingSucceeded,
      }: Parameters<typeof actual.usePairedDeviceCompletion>[0]) =>
      async (result: typeof PAIRED) => {
        if (!(await passesCompatibility(result.endpoint))) return null;
        onPairingSucceeded?.({
          deviceName: result.device.name,
          scope: result.device.scope,
          endpoint: result.endpoint,
        });
        return null;
      },
  };
});
vi.mock('../../lib/compatibilityLoader', () => ({
  checkHostCompatibility: vi.fn(async () =>
    state.compatible
      ? { blocking: false, verdict: 'compatible' }
      : { blocking: true, verdict: 'incompatible' },
  ),
}));
vi.mock('../../platform/native/notify', () => ({
  primeNativeNotifications: vi.fn(async () => {
    state.primed += 1;
  }),
}));
vi.mock('../../platform/PlatformProfileContext', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../platform/PlatformProfileContext')
  >()),
  usePlatformProfile: () => ({
    isMobile: state.isMobile,
    isTauri: true,
    productName: 'Station Nightly',
  }),
}));

afterEach(() => {
  cleanup();
  firstRunStore.reset();
});
beforeEach(() => {
  state.isMobile = true;
  state.connections = [];
  state.compatible = true;
  state.primed = 0;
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
  it('withholds application effects and leads with the Camera app, in steps (first-run-09)', () => {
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
      const sections = screen.getAllByRole('region');
      // The Camera app first, the typed code second: the in-app camera is
      // never the first thing shown.
      expect(
        sections.map((section) => section.getAttribute('aria-labelledby')),
      ).toEqual(['mobile-welcome-camera-title', 'mobile-welcome-code-title']);
      const camera = screen.getByRole('region', {
        name: 'Scan the code on your computer with your phone’s Camera app',
      });
      expect(
        within(camera)
          .getAllByRole('listitem')
          .map((step) => step.textContent),
      ).toEqual([
        'On the computer running Station, open the Station menu at the top right and choose Connect a device.',
        'Open your phone’s Camera app and point it at the QR code.',
        'Tap the Station link the camera shows. This app opens and asks you to confirm.',
      ]);
      // Reading the steps opens nothing: the Camera app is outside Station.
      expect(within(camera).queryByRole('button')).toBeNull();
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    }
  });

  it('draws the code card inline, with the code and the address, and opens no dialog', () => {
    const onOpen = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    try {
      render(
        <MobileWelcomeBoundary>
          <div>Workspace</div>
        </MobileWelcomeBoundary>,
      );
      const card = screen.getByRole('region', { name: 'Enter a pairing code' });
      expect(
        within(card)
          .getByTestId('inline-code-card')
          .getAttribute('data-layout'),
      ).toBe('card');
      expect(
        within(card).getByRole('textbox', { name: 'Pairing code' }),
      ).toBeTruthy();
      expect(
        within(card).getByRole('textbox', { name: 'Station address' }),
      ).toBeTruthy();
      // Opening the welcome leaves the Camera steps in view: nothing is
      // focused, so the keyboard does not rise over them.
      expect(document.activeElement).toBe(document.body);
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    }
  });

  it('says what the phone may do after a typed code connects, before the workspace', async () => {
    const view = render(
      <MobileWelcomeBoundary>
        <div>Workspace</div>
      </MobileWelcomeBoundary>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Finish the typed code' }),
    );
    const open = await screen.findByRole('button', { name: /Open/ });
    expect(state.primed).toBe(1);
    // The Station is saved by now; the success screen still comes first.
    state.connections = [savedConnection()];
    view.rerender(
      <MobileWelcomeBoundary>
        <div>Workspace</div>
      </MobileWelcomeBoundary>,
    );
    expect(screen.queryByText('Workspace')).toBeNull();
    fireEvent.click(open);
    expect(screen.getByText('Workspace')).toBeTruthy();
  });

  it('says why a typed code did not connect when the app and the Station cannot work together', async () => {
    state.compatible = false;
    render(
      <MobileWelcomeBoundary>
        <div>Workspace</div>
      </MobileWelcomeBoundary>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Finish the typed code' }),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      'This Station and this app can’t work together until one of them is updated.',
    );
    expect(state.primed).toBe(0);
    expect(screen.queryByRole('button', { name: /Open/ })).toBeNull();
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
    // Station's own scanner, for a phone already in the app: one label for
    // scanning on the phone, the one the computer's hint names (#6048).
    ['Scan a QR code', 'pair-device'],
    ['Find nearby Stations', 'discover'],
    ['Enter Station address', 'connect-station'],
    ['Manage Stations', 'list'],
  ])('opens the existing %s route from the quieter group', (label, mode) => {
    const onOpen = vi.fn();
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, onOpen);
    try {
      render(
        <MobileWelcomeBoundary>
          <div>Workspace</div>
        </MobileWelcomeBoundary>,
      );
      // One group, no nested disclosure: the in-app scanner and nearby
      // Stations are buttons, the rest sit in its overflow (two-action cap,
      // #3045).
      const group = screen.getByRole('group', {
        name: 'Other ways to connect',
      });
      if (mode === 'connect-station' || mode === 'list') {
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
        screen.queryByRole('region', { name: 'Enter a pairing code' }),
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
      screen.getByRole('region', { name: 'Enter a pairing code' }),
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
