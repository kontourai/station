/**
 * @vitest-environment jsdom
 */

/**
 * A device that connected to a Station by its own bearer, from a page on an
 * address the operator only added, must get from "Open Station" to the shell,
 * and back to it after a reload.
 *
 * The Station here answers the identity read the way the real one does for such
 * a page: only the device's own bearer is known, and a cookie is never read. The
 * gate, the connect screen, the pairing completion and the connection store are
 * the real ones; only the code form is replaced by a button that hands the
 * completion what a successful exchange returns, as in
 * `GuidedConnect.addedAddress.test.tsx` (which never mounted the gate).
 */

import { webcrypto } from 'node:crypto';
import {
  ConnectionStore,
  ConnectionsProvider,
  type PairingResult,
} from '@kontourai/station-connect';
import {
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
import { deviceSettingsStore } from '../lib/device-settings-store';
import { resetLocalUiBootstrapForTests } from '../lib/local-ui-bootstrap';
import { LOCAL_UI_SESSION_HOST_RETRY_TOTAL_DELAY_MS } from '../lib/local-ui-session-retry';

const STATION = 'https://studio.example.test:8443';
const BEARER = 'device-bearer-for-an-added-address';

vi.mock('../lib/serverHealth', () => ({
  checkServerHealth: vi.fn(),
  checkServerHealthDetailed: vi.fn(),
}));
vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isTauri: false,
    isDesktop: false,
    isMobile: false,
    productName: 'Station',
  }),
}));

const exchanged = vi.hoisted(() => ({
  result: undefined as PairingResult | undefined,
}));
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionManagerModal: () => null,
  JoinDevicePairingPanel: ({
    onPaired,
  }: {
    onPaired: (result: PairingResult) => void;
  }) => (
    <button type="button" onClick={() => onPaired(exchanged.result!)}>
      Connect with the typed code
    </button>
  ),
}));

interface IdentityRead {
  url: string;
  authorization: string | null;
  credentials: RequestCredentials | undefined;
}

/** This browser's storage, which survives a reload of the page. */
function browserStorage() {
  const values = new Map<string, string>();
  return {
    values,
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => values.set(key, value),
    remove: (key: string) => values.delete(key),
  };
}

function renderGate(
  storage: ReturnType<typeof browserStorage>,
  apiBase: string,
  children: ReactNode,
  credentialStorage = storage,
) {
  // A reload builds the connection store again from what storage kept.
  const store = new ConnectionStore({ storage, credentialStorage });
  return render(
    <ConnectionsProvider store={store}>
      <LocalUiSessionGate apiBase={apiBase}>{children}</LocalUiSessionGate>
    </ConnectionsProvider>,
  );
}

describe('the shell gate for a device connected by its own bearer', () => {
  const identityReads: IdentityRead[] = [];
  const stationKnowsBearer = { current: true };
  // False: the saved Station does not answer its identity read at all, which a
  // browser reports as a failed fetch.
  const stationAnswers = { current: true };

  beforeEach(() => {
    identityReads.length = 0;
    stationKnowsBearer.current = true;
    stationAnswers.current = true;
    exchanged.result = {
      endpoint: STATION,
      environmentId: 'environment-1',
      clientInstanceId: '00000000-0000-4000-8000-000000000001',
      browserSession: false,
      credential: BEARER,
      device: {
        id: 'device-1',
        name: 'Phone · Safari',
        scope: 'orchestration:read',
        kind: 'device',
        createdAt: 1,
        revokedAt: null,
      },
      access: { effectiveScope: 'orchestration:read', ownerStanding: false },
    } as unknown as PairingResult;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.origin !== STATION) throw new Error(`unexpected ${url}`);
        const authorization =
          new Headers(init?.headers).get('authorization') ?? null;
        if (url.pathname === '/.well-known/station/v1') {
          if (authorization !== `Bearer ${BEARER}`)
            return Response.json(
              { error: 'origin_forbidden' },
              { status: 403 },
            );
          return Response.json({
            compatibility: {
              serverVersion: '0.4.1',
              protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
              minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
              capabilities: { remoteAuth: 1, devicePairing: 1 },
            },
          });
        }
        if (url.pathname === '/api/system/identity') {
          if (!stationAnswers.current) throw new TypeError('Failed to fetch');
          identityReads.push({
            url: String(input),
            authorization,
            credentials: init?.credentials,
          });
          // An added address is known by its bearer alone: no cookie is read.
          return stationKnowsBearer.current &&
            authorization === `Bearer ${BEARER}`
            ? Response.json({ success: true })
            : Response.json(
                { error: 'authentication_required' },
                { status: 401 },
              );
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
  });
  afterEach(() => {
    resetLocalUiBootstrapForTests();
    vi.unstubAllGlobals();
  });

  describe('remembering the paired browser on its own HTTPS address', () => {
    let shared: ReturnType<typeof browserStorage>;
    let grant: 'device' | 'operator';
    let refused: boolean;
    let unavailable: boolean;
    function newTab() {
      resetLocalUiBootstrapForTests();
      identityReads.length = 0;
      return renderGate(
        shared,
        STATION,
        <div>Private workspace</div>,
        browserStorage(),
      );
    }
    async function pair() {
      const tab = newTab();
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Connect with the typed code',
        }),
      );
      await screen.findByRole('heading', { name: /^Connected to / });
      return tab;
    }
    const toggle = async () => {
      const button = await screen.findByRole('switch', {
        name: 'Remember this device',
      });
      await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
      return button;
    };
    beforeEach(() => {
      shared = browserStorage();
      grant = 'device';
      unavailable = false;
      refused = false;
      vi.stubGlobal('location', new URL(STATION));
      vi.stubGlobal('crypto', webcrypto);
      vi.stubGlobal('indexedDB', new IDBFactory());
      vi.stubGlobal('isSecureContext', true);
      deviceSettingsStore.merge({
        developerToolsEnabled: true,
        experimentalStationRoutesEnabled: true,
      });
      const fetchStation = globalThis.fetch;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
          if (String(url) !== `${STATION}/api/auth/authority`)
            return fetchStation(url, init);
          if (unavailable) return Response.json({}, { status: 503 });
          if (
            refused ||
            new Headers(init?.headers).get('authorization') !==
              `Bearer ${BEARER}` ||
            init?.credentials !== 'omit' ||
            init.redirect !== 'error'
          )
            return Response.json({}, { status: 401 });
          return Response.json({
            schemaVersion: 'station.authority-observation/v1',
            environmentId: 'environment-1',
            principal: { kind: 'human', id: 'human:local:owner' },
            grant:
              grant === 'device'
                ? {
                    kind: 'device',
                    deviceId: 'device-1',
                    grantedScopes: ['orchestration:read'],
                  }
                : { kind: 'operator' },
          });
        }),
      );
    });
    afterEach(() => {
      act(() =>
        deviceSettingsStore.resetMany([
          'developerToolsEnabled',
          'experimentalStationRoutesEnabled',
        ]),
      );
    });
    test('a new tab can resume a remembered device until Station revokes it', async () => {
      const tab = await pair();
      fireEvent.click(await toggle());
      await screen.findByRole('switch', {
        name: 'Remember this device',
        checked: true,
      });
      expect(JSON.stringify([...shared.values.values()])).not.toContain(BEARER);
      tab.unmount();
      for (let i = 0; i < 2; i++) {
        const next = newTab();
        await screen.findByText('Private workspace');
        expect(identityReads).toEqual([
          {
            url: `${STATION}/api/system/identity`,
            authorization: `Bearer ${BEARER}`,
            credentials: 'omit',
          },
        ]);
        next.unmount();
      }
      refused = true;
      stationKnowsBearer.current = false;
      const denied = newTab();
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      });
      expect(screen.queryByText('Private workspace')).toBeNull();
      denied.unmount();
      refused = false;
      stationKnowsBearer.current = true;
      newTab();
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      });
    });
    test('a temporary Station outage retries without losing the saved sign-in', async () => {
      const tab = await pair();
      fireEvent.click(await toggle());
      await screen.findByRole('switch', {
        name: 'Remember this device',
        checked: true,
      });
      tab.unmount();
      unavailable = true;
      newTab();
      await screen.findByRole('heading', {
        name: 'Reconnecting to this Station',
      });
      unavailable = false;
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await screen.findByText('Private workspace');
    });
    test('the 30-day limit does not renew on a new visit', async () => {
      const clock = vi.spyOn(Date, 'now');
      try {
        const tab = await pair();
        fireEvent.click(await toggle());
        await screen.findByRole('switch', {
          name: 'Remember this device',
          checked: true,
        });
        tab.unmount();
        const now = Date.now();
        clock.mockReturnValue(now + 29 * 86400000);
        const next = newTab();
        await screen.findByText('Private workspace');
        next.unmount();
        clock.mockReturnValue(now + 31 * 86400000);
        newTab();
        await screen.findByRole('button', {
          name: 'Connect with the typed code',
        });
      } finally {
        clock.mockRestore();
      }
    });
    test('turning off remember keeps the current tab and forgets new tabs', async () => {
      const tab = await pair();
      fireEvent.click(await toggle());
      fireEvent.click(
        await screen.findByRole('switch', {
          name: 'Remember this device',
          checked: true,
        }),
      );
      await screen.findByRole('switch', {
        name: 'Remember this device',
        checked: false,
      });
      fireEvent.click(screen.getByRole('button', { name: 'Open Station' }));
      await screen.findByText('Private workspace');
      tab.unmount();
      newTab();
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      });
    });
    test('a manual operator credential cannot be remembered', async () => {
      grant = 'operator';
      const tab = await pair();
      fireEvent.click(await toggle());
      await screen.findByText(/Couldn’t remember this device/);
      tab.unmount();
      newTab();
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      });
    });
    test('the disabled preview offers no persistence and never restores a saved device', async () => {
      const tab = await pair();
      fireEvent.click(await toggle());
      await screen.findByRole('switch', {
        name: 'Remember this device',
        checked: true,
      });
      tab.unmount();
      deviceSettingsStore.set('developerToolsEnabled', false);
      await pair();
      expect(
        screen.queryByRole('switch', { name: 'Remember this device' }),
      ).toBeNull();
    });
  });

  test('Open Station mounts the shell on the bearer just issued, and so does the reload after it', async () => {
    const storage = browserStorage();
    const first = renderGate(
      storage,
      STATION,
      <div>Protected application mounted</div>,
    );

    // Not connected yet: the one read had no bearer, and was refused.
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      }),
    );
    await screen.findByRole('heading', { name: /^Connected to / });
    expect(screen.queryByText('Protected application mounted')).toBeNull();
    expect(identityReads.map((read) => read.authorization)).toEqual([null]);

    fireEvent.click(screen.getByRole('button', { name: 'Open Station' }));
    await screen.findByText('Protected application mounted');
    // The check that opened it named the selected Station and the new bearer,
    // and offered no cookie to be read.
    expect(identityReads.at(-1)).toEqual({
      url: `${STATION}/api/system/identity`,
      authorization: `Bearer ${BEARER}`,
      credentials: 'omit',
    });

    // Reloading the page: a new gate, a new connection store, the same storage.
    first.unmount();
    resetLocalUiBootstrapForTests();
    identityReads.length = 0;
    renderGate(storage, STATION, <div>Protected application mounted</div>);
    await screen.findByText('Protected application mounted');
    expect(
      screen.queryByRole('button', { name: 'Connect with the typed code' }),
    ).toBeNull();
    // Not one read was made the way a cookie would be known.
    expect(identityReads).toEqual([
      {
        url: `${STATION}/api/system/identity`,
        authorization: `Bearer ${BEARER}`,
        credentials: 'omit',
      },
    ]);
  });

  test('a bearer the Station no longer knows lands on the connect screen, not in the shell', async () => {
    const storage = browserStorage();
    const first = renderGate(
      storage,
      STATION,
      <div>Protected application mounted</div>,
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open Station' }),
    );
    await screen.findByText('Protected application mounted');
    first.unmount();
    resetLocalUiBootstrapForTests();

    // The Station removed the device while this browser was away.
    stationKnowsBearer.current = false;
    renderGate(storage, STATION, <div>Protected application mounted</div>);
    await screen.findByRole('button', { name: 'Connect with the typed code' });
    expect(screen.queryByText('Protected application mounted')).toBeNull();
  });

  test('a saved Station that stops answering, behind a page served from its own address, still offers a code for a replacement', async () => {
    const storage = browserStorage();
    const first = renderGate(
      storage,
      STATION,
      <div>Protected application mounted</div>,
    );
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Connect with the typed code',
      }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open Station' }),
    );
    await screen.findByText('Protected application mounted');
    first.unmount();
    resetLocalUiBootstrapForTests();

    // The web entry hands the gate the page's own address, not the saved
    // Station's. Reloading from it works, on the saved Station's bearer.
    const second = renderGate(
      storage,
      window.location.origin,
      <div>Protected application mounted</div>,
    );
    await screen.findByText('Protected application mounted');
    expect(identityReads.at(-1)?.url).toBe(`${STATION}/api/system/identity`);
    second.unmount();
    resetLocalUiBootstrapForTests();

    // Now only the saved Station's identity read fails; the page is served.
    stationAnswers.current = false;
    renderGate(
      storage,
      window.location.origin,
      <div>Protected application mounted</div>,
    );
    await screen.findByRole(
      'heading',
      { name: 'Reconnecting to this Station' },
      { timeout: LOCAL_UI_SESSION_HOST_RETRY_TOTAL_DELAY_MS + 750 },
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect with a code' }),
    );
    await screen.findByRole('button', { name: 'Connect with the typed code' });
    expect(screen.queryByText('Protected application mounted')).toBeNull();
  });
});

describe('a Station that discovery points straight at, which refuses this page’s read', () => {
  const OTHER = 'https://other.example.test:9443';
  beforeEach(() => {
    exchanged.result = undefined;
    // A cross-origin read the target refuses is a thrown fetch, which a browser
    // gives no more reason for than it does for a Station that is away.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
  });
  afterEach(() => {
    resetLocalUiBootstrapForTests();
    vi.unstubAllGlobals();
  });

  test('the code form is one tap from the recovery screen, with no credential and no read', async () => {
    renderGate(
      browserStorage(),
      OTHER,
      <div>Protected application mounted</div>,
    );
    await screen.findByRole(
      'heading',
      { name: 'Reconnecting to this Station' },
      { timeout: LOCAL_UI_SESSION_HOST_RETRY_TOTAL_DELAY_MS + 750 },
    );
    const reads = vi.mocked(fetch).mock.calls.length;
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect with a code' }),
    );
    await screen.findByRole('button', { name: 'Connect with the typed code' });
    expect(
      screen.queryByRole('heading', { name: 'Reconnecting to this Station' }),
    ).toBeNull();
    // Reaching it asked the Station for nothing.
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBe(reads));
  });

  test('a Station reached at the page’s own address keeps the recovery screen as it was', async () => {
    renderGate(
      browserStorage(),
      window.location.origin,
      <div>Protected application mounted</div>,
    );
    await screen.findByRole(
      'heading',
      { name: 'Reconnecting to this Station' },
      { timeout: LOCAL_UI_SESSION_HOST_RETRY_TOTAL_DELAY_MS + 750 },
    );
    expect(
      screen.queryByRole('button', { name: 'Connect with a code' }),
    ).toBeNull();
  });
});
