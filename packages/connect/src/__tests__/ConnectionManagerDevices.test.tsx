// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionStore } from '../core/ConnectionStore';
import type { StorageAdapter } from '../core/types';
import { ConnectionManagerModalContent } from '../react/ConnectionManagerModalContent';
import { ConnectionsProvider } from '../react/ConnectionsContext';

vi.mock('qrcode', () => ({ toCanvas: vi.fn(async () => undefined) }));

function memoryAdapter(): StorageAdapter {
  const values: Record<string, string> = {};
  return {
    get: (key) => values[key] ?? null,
    set: (key, value) => {
      values[key] = value;
    },
    remove: (key) => {
      delete values[key];
    },
  };
}

function setup({
  allowManualCredentials,
  hostAppName,
  authenticatedRequest,
  pairingClientChannel,
  originIsStation,
  hasLocalStation,
  initialPanel,
  includeOtherStation = false,
}: {
  allowManualCredentials?: boolean;
  hostAppName?: string;
  authenticatedRequest?: typeof fetch;
  pairingClientChannel?: 'stable' | 'nightly';
  originIsStation?: boolean;
  hasLocalStation?: boolean;
  initialPanel?: 'list' | 'pair-host';
  includeOtherStation?: boolean;
} = {}) {
  const store = new ConnectionStore({ storage: memoryAdapter() });
  const current = store.add('Remote Station', 'https://station.example.test');
  if (includeOtherStation)
    store.add('Other Station', 'https://other.station.example.test');
  store.setActive(current.id);
  const mounted = render(
    <ConnectionsProvider store={store}>
      <ConnectionManagerModalContent
        onClose={() => mounted.unmount()}
        checkHealth={vi.fn(async () => false)}
        allowManualCredentials={allowManualCredentials}
        hostAppName={hostAppName}
        authenticatedRequest={authenticatedRequest}
        pairingClientChannel={pairingClientChannel}
        originIsStation={originIsStation}
        hasLocalStation={hasLocalStation}
        initialPanel={initialPanel}
      />
    </ConnectionsProvider>,
  );
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Connection Manager paired devices', () => {
  it('reaches the device list from the connection list, then pairing from there', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/devices') {
          return Response.json({
            devices: [
              {
                id: 'device-phone',
                name: 'Pixel 9',
                scope: 'station:interactive',
                createdAt: Date.now() - 86_400_000,
                revokedAt: null,
              },
            ],
          });
        }
        return Response.json({ requests: [] });
      }),
    );

    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Your devices' }));
    expect(screen.getByRole('heading', { name: 'Your devices' })).toBeTruthy();
    expect(await screen.findByText('Pixel 9')).toBeTruthy();

    // The device inventory also retains its pairing entry point.
    fireEvent.click(screen.getByRole('button', { name: 'Add your phone' }));
    expect(
      screen.getByRole('heading', { name: 'Add your phone' }),
    ).toBeTruthy();
    // Let the pairing panel's own first poll settle inside the test.
    await screen.findByRole('button', { name: 'Create pairing code' });
    // Nothing was added yet, so the way back is Cancel.
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('invites another device directly to the selected server and returns to connections', async () => {
    const request = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      return Response.json(
        path.endsWith('/devices') ? { devices: [] } : { requests: [] },
      );
    });
    setup({ authenticatedRequest: request });
    fireEvent.click(screen.getByRole('button', { name: 'Add your phone' }));
    await screen.findByRole('button', { name: 'Create pairing code' });
    expect(
      (screen.getByLabelText('Pairing endpoint') as HTMLInputElement).value,
    ).toBe('https://station.example.test');
    expect(request).toHaveBeenCalledWith(
      new URL('https://station.example.test/api/pairing/requests'),
      expect.anything(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Add your phone' })).toBeTruthy();
  });

  it('returns to the device list when the pairing panel is dismissed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL | RequestInfo) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/devices') {
          return Response.json({ devices: [] });
        }
        return Response.json({ requests: [] });
      }),
    );

    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Your devices' }));
    await screen.findByText(/No devices are paired with this Station yet/);
    fireEvent.click(screen.getByRole('button', { name: 'Add your phone' }));
    await screen.findByRole('button', { name: 'Create pairing code' });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('heading', { name: 'Your devices' })).toBeTruthy();
    await screen.findByText(/No devices are paired with this Station yet/);
  });

  it('closes a directly opened pairing dialog after approving a device and pressing Done', async () => {
    const pending = {
      requestId: 'phone-request',
      offerId: 'phone-offer',
      deviceName: 'Casey phone',
      scope: 'orchestration:read',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      source: 'same-origin',
      status: 'pending',
    };
    let approved = false;
    const authenticatedRequest: typeof fetch = vi.fn(async (input) => {
      switch (new URL(String(input)).pathname) {
        case '/api/pairing/requests':
          return Response.json({
            requests: [
              { ...pending, status: approved ? 'confirmed' : 'pending' },
            ],
          });
        case '/api/pairing/requests/phone-request/confirm':
          approved = true;
          return Response.json({ ...pending, status: 'confirmed' });
        case '/api/pairing/devices':
          return Response.json({
            devices: approved
              ? [
                  {
                    id: 'casey-phone',
                    name: 'Casey phone',
                    scope: 'orchestration:read',
                    kind: 'device',
                    createdAt: Date.now(),
                    lastUsedAt: null,
                    revokedAt: null,
                  },
                ]
              : [],
          });
        default:
          return new Response(null, { status: 404 });
      }
    });
    setup({ initialPanel: 'pair-host', authenticatedRequest });

    fireEvent.change(
      await screen.findByRole('textbox', {
        name: 'Type the number Casey phone shows.',
      }),
      {
        target: { value: '123456' },
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await screen.findByRole(
      'heading',
      { name: 'Casey phone is connected' },
      { timeout: 5000 },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('threads the native credential policy to paired-device management', async () => {
    const authenticatedRequest: typeof fetch = vi.fn(
      async (input: RequestInfo | URL) => {
        const path = new URL(String(input)).pathname;
        if (path === '/api/pairing/devices')
          return Response.json({ devices: [] });
        return Response.json({ requests: [] });
      },
    );
    setup({
      allowManualCredentials: false,
      hostAppName: 'Station Desktop',
      authenticatedRequest,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Your devices' }));

    expect(
      await screen.findByText(
        /Station Desktop can list devices but does not hold the operator credential\. To change device access, sign in with an operator passkey in a paired browser when an HTTPS consent origin is configured, or run/,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByLabelText('Operator credential for device changes'),
    ).toBeNull();
    expect(authenticatedRequest).toHaveBeenCalled();
  });

  it('hides host-only Station management on a client-only device', () => {
    // The phone shape: the origin is not a Station and the device has no
    // Station of its own (station#2205).
    const store = setup({
      originIsStation: false,
      hasLocalStation: false,
      includeOtherStation: true,
    });
    const currentId = store.getActive()?.id;
    expect(currentId).toBeDefined();

    expect(
      screen.queryByRole('region', { name: 'Manage access to this Station' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Your devices' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request access' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Add a Station address' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'View details for Other Station' }),
    );
    expect(
      screen.getByRole('button', { name: 'Switch to Other Station' }),
    ).toBeTruthy();
    expect(store.getActive()?.id).toBe(currentId);
    expect(screen.queryByRole('button', { name: 'Your devices' })).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Manage access to this Station' }),
    ).toBeNull();
  });

  it('keeps host Station management on a native desktop that supervises a local Station', () => {
    // Desktop Tauri: the origin is not a Station either, but the device still
    // has its own supervised Station — hiding must key on hasLocalStation,
    // never on originIsStation alone.
    setup({ originIsStation: false });

    expect(
      screen.getByRole('region', { name: 'Manage access to this Station' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Your devices' })).toBeTruthy();
  });

  it('lands a client-only device opened straight onto pair-host on the list', () => {
    // AddMachineModal's "control this Station" goal mounts initialPanel
    // "pair-host"; on a client-only device that screen can only report its
    // own failure, so the list is the honest landing.
    setup({
      originIsStation: false,
      hasLocalStation: false,
      initialPanel: 'pair-host',
    });

    expect(
      screen.queryByRole('button', { name: 'Create pairing code' }),
    ).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'Connect to another computer' }),
    ).toBeTruthy();
  });
});
