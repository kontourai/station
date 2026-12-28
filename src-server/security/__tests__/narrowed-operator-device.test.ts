import { describe, expect, test } from 'vitest';
import {
  grantsOwnerStanding,
  isNarrowedDeviceRequest,
  isOperatorWithStanding,
  operatorOnlyPrincipalId,
} from '../narrowed-operator-device.js';
import {
  resolveClientOriginForRequest,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../runtime-request-security.js';

const requestAs = (
  principal:
    | Parameters<typeof setRuntimeAuthenticatedRequestPrincipal>[1]
    | undefined,
) => {
  const request = new Request('http://station.test/');
  if (principal) setRuntimeAuthenticatedRequestPrincipal(request, principal);
  return request;
};
const device = (extra: Record<string, unknown> = {}) =>
  ({
    kind: 'credential',
    credential: 'device',
    authority: 'device-credential',
    deviceId: 'device-1',
    deviceKind: 'device',
    source: 'bearer',
    ...extra,
  }) as never;

describe('RD-1: operator-only actions need the operator’s standing', () => {
  test('a device credential is narrowed unless it has owner standing or home possession', () => {
    expect(isNarrowedDeviceRequest(requestAs(device()))).toBe(true);
    expect(
      isNarrowedDeviceRequest(requestAs(device({ standing: 'owner-device' }))),
    ).toBe(false);
    expect(
      isNarrowedDeviceRequest(
        requestAs(device({ locality: 'home-possession' })),
      ),
    ).toBe(false);
  });

  test('the operator through a narrowed device acts as that device for operator-only answers', () => {
    expect(
      operatorOnlyPrincipalId(requestAs(device()), 'human:local:operator'),
    ).toBe('human:device:device-1');
    expect(
      operatorOnlyPrincipalId(
        requestAs(device({ standing: 'owner-device' })),
        'human:local:operator',
      ),
    ).toBe('human:local:operator');
    // Another person is unchanged: their own rules decide them.
    expect(
      operatorOnlyPrincipalId(
        requestAs(device()),
        'human:tailscale-serve:bob@example.test',
      ),
    ).toBe('human:tailscale-serve:bob@example.test');
  });

  test('the operator credential, an operator session and the internal caller are unchanged', () => {
    for (const principal of [
      {
        kind: 'credential',
        credential: 'op',
        authority: 'operator-credential',
        source: 'bearer',
      },
      {
        kind: 'credential',
        credential: 'op',
        authority: 'operator-session',
        source: 'session',
      },
      {
        kind: 'internal',
        credential: 'internal',
        authority: undefined,
        source: 'bearer',
      },
    ])
      expect(isNarrowedDeviceRequest(requestAs(principal as never))).toBe(
        false,
      );
  });

  test('the operator principal alone is not enough on a narrowed device', () => {
    expect(
      isOperatorWithStanding(requestAs(device()), 'human:local:operator'),
    ).toBe(false);
    expect(
      isOperatorWithStanding(
        requestAs(device({ standing: 'owner-device' })),
        'human:local:operator',
      ),
    ).toBe(true);
    expect(
      isOperatorWithStanding(
        requestAs(device({ standing: 'owner-device' })),
        'human:tailscale-serve:bob@example.test',
      ),
    ).toBe(false);
  });

  test('owner standing is a host shell with orchestration', () => {
    expect(
      grantsOwnerStanding(
        'orchestration:read orchestration:operate terminal:operate',
      ),
    ).toBe(true);
    expect(
      grantsOwnerStanding('orchestration:read orchestration:operate'),
    ).toBe(false);
    expect(grantsOwnerStanding('orchestration:read terminal:operate')).toBe(
      false,
    );
  });

  test('the client origin a send records says when the device has no owner standing', () => {
    expect(resolveClientOriginForRequest(requestAs(device())).actor).toEqual({
      kind: 'device',
      deviceId: 'device-1',
      standing: 'narrowed',
    });
    for (const extra of [
      { standing: 'owner-device' },
      { locality: 'home-possession' },
    ])
      expect(
        resolveClientOriginForRequest(requestAs(device(extra))).actor,
      ).toEqual({ kind: 'device', deviceId: 'device-1' });
  });

  test('a passkey session records the operator in person, with its browser device', () => {
    expect(
      resolveClientOriginForRequest(
        requestAs({
          kind: 'credential',
          credential: 'browser',
          authority: 'operator-session',
          source: 'session',
          operatorSession: {
            sessionId: 'session',
            passkeyId: 'passkey',
            boundDeviceId: 'browser-device',
            expiresAt: Date.now() + 60_000,
            idleExpiresAt: Date.now() + 60_000,
            isCurrent: () => true,
          },
        } as never),
      ).actor,
    ).toEqual({ kind: 'operator', via: 'passkey', deviceId: 'browser-device' });
  });
});
