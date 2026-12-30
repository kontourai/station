/**
 * RD-10: who counts as another Station for everything that decides rights.
 * A connection stored as a Station's is one. A call that only names itself a
 * Station counts as one only where that can only take access away: one of
 * the owner's own devices with owner standing, tied to nobody, with no
 * account signed in and no personal token. Every other caller keeps what it
 * is, header or not.
 */
import {
  STATION_CALLER_HEADER,
  STATION_CALLER_HEADER_VALUE,
} from '@kontourai/station-contracts/environment-security';
import { describe, expect, test } from 'vitest';
import { setRuntimeAuthenticatedRequestPrincipal } from '../../../security/runtime-request-security.js';
import {
  headerMayNameStation,
  stationForRequest,
} from '../station-connection-gate.js';

type Device = {
  id: string;
  kind: string;
  credentialKind?: string;
  principalBinding?: unknown;
};

function caller(
  device: Device,
  options: { ownerStanding: boolean; account?: boolean; named: boolean },
) {
  const request = new Request('https://station.example.test/api/projects', {
    headers: {
      Authorization: `Bearer ${device.id}-credential`,
      ...(options.named
        ? { [STATION_CALLER_HEADER]: STATION_CALLER_HEADER_VALUE }
        : {}),
    },
  });
  setRuntimeAuthenticatedRequestPrincipal(request, {
    kind: 'human',
    authority: 'device-credential',
    credential: `${device.id}-credential`,
    deviceId: device.id,
    source: 'bearer',
    ...(options.ownerStanding ? { standing: 'owner-device' as const } : {}),
  } as never);
  const identifyDevice = (credential: string) =>
    credential === `${device.id}-credential` ? device : null;
  return stationForRequest(request, identifyDevice, (candidate) =>
    headerMayNameStation(candidate, {
      identifyDevice,
      accountSignedIn: () => options.account === true,
    }),
  );
}

describe('who counts as another Station', () => {
  test('a connection stored as a Station’s is one, with or without the header', () => {
    const delegation = { id: 'peer', kind: 'delegation' };
    for (const named of [false, true])
      expect(
        caller(delegation, { ownerStanding: false, named })?.id,
        String(named),
      ).toBe('peer');
  });

  test('the owner’s own device with owner standing, tied to nobody, is one when it says so', () => {
    const device = { id: 'old-station', kind: 'device' };
    expect(caller(device, { ownerStanding: true, named: true })?.id).toBe(
      'old-station',
    );
    expect(caller(device, { ownerStanding: true, named: false })).toBe(
      undefined,
    );
  });

  test.each([
    [
      'a person signed in on the owner’s device',
      { id: 'shared', kind: 'device' },
      { ownerStanding: true, account: true },
    ],
    [
      'a person on their own device',
      {
        id: 'their-phone',
        kind: 'device',
        principalBinding: { kind: 'account', subject: 'someone' },
      },
      { ownerStanding: false },
    ],
    [
      'a personal token',
      { id: 'token', kind: 'device', credentialKind: 'personal-token' },
      { ownerStanding: true },
    ],
    [
      'the owner’s limited phone',
      { id: 'tablet', kind: 'device' },
      { ownerStanding: false },
    ],
    [
      'a device the owner has not confirmed',
      { id: 'unconfirmed', kind: 'device' },
      { ownerStanding: false },
    ],
  ] as const)(
    '%s stays what it is with the header',
    (_who, device, options) => {
      expect(caller(device, { ...options, named: true })).toBeUndefined();
    },
  );
});
