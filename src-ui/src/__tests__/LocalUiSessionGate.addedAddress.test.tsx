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

import {
  ConnectionStore,
  ConnectionsProvider,
  type PairingResult,
} from '@kontourai/station-connect';
import {
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { LocalUiSessionGate } from '../components/LocalUiSessionGate';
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
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => values.set(key, value),
    remove: (key: string) => values.delete(key),
  };
}

function renderGate(
  storage: ReturnType<typeof browserStorage>,
  apiBase: string,
  children: ReactNode,
) {
  // A reload builds the connection store again from what storage kept.
  const store = new ConnectionStore({ storage });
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
