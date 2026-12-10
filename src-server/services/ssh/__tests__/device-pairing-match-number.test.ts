import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_PAIRING_OFFER_TTL_MS } from '@kontourai/station-contracts/environment-security';
import { expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { DevicePairingService } from '../device-pairing-service.js';

const home = trackTempDirs();
const endpoint = 'https://station.example.test';
const approver = { kind: 'presented-credential' } as const;

function setup(numbers: number[]) {
  let now = 10_000;
  const homeDir = home('station-pairing-number-');
  mkdirSync(join(homeDir, 'security'));
  const pairing = new DevicePairingService({
    homeDir,
    environmentId: 'test-station',
    now: () => now,
    randomInt: vi.fn(() => {
      const next = numbers.shift();
      if (next === undefined) throw new Error('Unexpected number draw');
      return next;
    }),
  });
  const request = (deviceName: string) =>
    pairing.requestAccess({
      endpoint,
      deviceName,
      requesterPosition: 'off-box',
    });
  const approve = (requestId: string, matchNumber: unknown, mayDeny = true) =>
    pairing.confirmRequest(requestId, approver, undefined, {
      matchNumber,
      mayDeny,
    });
  return {
    pairing,
    request,
    approve,
    expire: () => {
      now += DEVICE_PAIRING_OFFER_TTL_MS;
    },
  };
}

test('numbers stay unique and fail closed', () => {
  const { pairing, request, approve, expire } = setup([
    7120,
    7120,
    999001,
    ...Array<number>(32).fill(7120),
    7120,
  ]);
  const first = request('First phone');
  expect(first.matchNumber).toBe('007120');
  expect(approve(first.requestId, first.matchNumber).status).toBe('confirmed');
  const second = request('Second phone');
  expect(second.matchNumber).toBe('999001');
  expect(() => request('Refused phone')).toThrow('match_number_unavailable');
  expect(pairing.listRequests()).toHaveLength(2);
  expire();
  expect(request('New phone').matchNumber).toBe('007120');
});

test('a mismatch ends only that request and only its exchange can learn why', () => {
  const { pairing, request, approve } = setup([7120, 999001]);
  const first = request('First phone');
  const second = request('Second phone');
  expect(() => approve(second.requestId, first.matchNumber, false)).toThrow(
    'approval_requires_operator',
  );
  expect(() => approve(second.requestId, first.matchNumber)).toThrow(
    'match_number_mismatch',
  );
  expect(() => approve(second.requestId, second.matchNumber)).toThrow(
    'request_decided',
  );
  expect(() => pairing.exchange({ ...second, proof: 'other-proof' })).toThrow(
    'invalid_request',
  );
  try {
    pairing.exchange(second);
    expect.unreachable('Denied requests must not exchange');
  } catch (error) {
    expect(error).toMatchObject({
      code: 'request_denied',
      reason: 'match_mismatch',
    });
  }
  expect(approve(first.requestId, first.matchNumber).status).toBe('confirmed');
  expect(pairing.exchange(first).device.name).toBe('First phone');
});

test('an expired or decided request cannot be approved with its old number', () => {
  const { pairing, request, approve, expire } = setup([7120, 999001]);
  const denied = request('Denied phone');
  pairing.denyRequest(denied.requestId);
  expect(() => approve(denied.requestId, denied.matchNumber)).toThrow(
    'request_decided',
  );
  expect(() => pairing.exchange(denied)).toThrow('request_denied');
  const expired = request('Expired phone');
  expire();
  expect(() => approve(expired.requestId, expired.matchNumber)).toThrow(
    'request_decided',
  );
  expect(() => pairing.exchange(expired)).toThrow('offer_expired');
});
