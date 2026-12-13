/**
 * @vitest-environment jsdom
 */

/**
 * A device whose page is on an address the operator only added to the Station's
 * list. The Station answers such a page (its handshake, its authority read, its
 * API) only when the request carries the device's own bearer, so connecting
 * must end with the grant saved, not with a spent code and a refused handshake.
 *
 * The Station is a fetch stand-in with exactly that rule. Everything on this
 * side is real: the compatibility check, the pairing completion and the
 * connection store. Only the code form is replaced by a button that hands the
 * completion what a successful exchange returns.
 */

import { type PairingResult, useConnections } from '@kontourai/station-connect';
import {
  STATION_COMPAT_MIN_CLIENT_PROTOCOL,
  STATION_COMPAT_PROTOCOL_VERSION,
} from '@kontourai/station-contracts';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderWithIsolatedConnections } from './renderWithIsolatedConnections';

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

import { GuidedConnect } from '../components/GuidedConnect';

/** Reads back what the connection store holds, the way the app shell would. */
function SavedGrant() {
  const { connections, getConnectionCredential } = useConnections();
  const saved = connections.find((connection) => connection.url === STATION);
  return (
    <output data-testid="saved-grant">
      {saved ? (getConnectionCredential(saved.id) ?? 'no-credential') : 'none'}
    </output>
  );
}

describe('GuidedConnect from a page on an added address', () => {
  const handshakes: Array<string | null> = [];

  beforeEach(() => {
    handshakes.length = 0;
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
      access: {
        effectiveScope: 'orchestration:read',
        ownerStanding: false,
      },
    } as unknown as PairingResult;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.origin !== STATION) throw new Error(`unexpected ${url}`);
        const authorization =
          new Headers(init?.headers).get('authorization') ?? null;
        if (url.pathname === '/.well-known/station/v1') {
          handshakes.push(authorization);
          // The Station refuses an added address's page without its bearer.
          if (authorization !== `Bearer ${BEARER}`)
            return new Response(JSON.stringify({ error: 'origin_forbidden' }), {
              status: 403,
            });
          return Response.json({
            compatibility: {
              serverVersion: '0.4.1',
              protocolVersion: STATION_COMPAT_PROTOCOL_VERSION,
              minClientProtocol: STATION_COMPAT_MIN_CLIENT_PROTOCOL,
              capabilities: { remoteAuth: 1, devicePairing: 1 },
            },
          });
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  test('finishes connecting: the handshake carries the bearer, the grant is saved, and the screen says what it joined', async () => {
    renderWithIsolatedConnections(
      <>
        <GuidedConnect />
        <SavedGrant />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect with the typed code' }),
    );

    expect(
      await screen.findByRole('heading', { name: /^Connected to / }),
    ).toBeTruthy();
    expect(handshakes).toEqual([`Bearer ${BEARER}`]);
    await waitFor(() =>
      expect(screen.getByTestId('saved-grant').textContent).toBe(BEARER),
    );
  });

  test('a handshake the Station refuses saves nothing and says why, without a screen that claims a connection', async () => {
    exchanged.result = { ...exchanged.result!, credential: 'a-different-one' };
    renderWithIsolatedConnections(
      <>
        <GuidedConnect />
        <SavedGrant />
      </>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect with the typed code' }),
    );

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: /^Connected to / }),
    ).toBeNull();
    expect(screen.getByTestId('saved-grant').textContent).toBe('none');
  });
});
