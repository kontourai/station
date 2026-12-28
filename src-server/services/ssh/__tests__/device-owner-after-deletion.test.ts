import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { composeJobOwnership } from '../../../runtime/routes/job-ownership-composition.js';
import { ownerWhileAlone } from '../../access/owner-while-alone.js';
import { jobOwnerHolds } from '../../scheduling/job-owner-hold.js';
import { DevicePairingService } from '../device-pairing-service.js';

const makeTempDir = trackTempDirs();
const LOGIN = 'guest@example.test';
const open = (homeDir: string, newHome = false) =>
  new DevicePairingService({
    homeDir,
    environmentId: 'owner-review',
    ownerDeviceStanding: true,
    newHome,
  });
const facts = (pairing: DevicePairingService) => ({
  pairing,
  people: {
    memberPrincipalIds: () => [],
    groupPrincipalIds: () => [],
    localAccounts: () => 0,
    earlierGuests: () => false,
    recordedLogins: () => [],
  },
});

test.each(['said', 'tied', 'open', 'no login, waiting'] as const)(
  'deleting a device leaves evidence of another person (%s)',
  (state) => {
    const dir = makeTempDir('station-device-review-');
    mkdirSync(join(dir, 'security'), { recursive: true });
    const first = open(dir, true);
    expect(
      ownerWhileAlone(facts(first)).aloneSoFar(),
      'control: alone at first',
    ).toBe(true);
    const login = state !== 'no login, waiting';
    const offer = first.createOffer({
      endpoint: 'https://station.example.test',
      scope: 'orchestration:read',
    });
    const pending = first.requestPairing({
      requesterPosition: login ? 'off-box' : 'unproven',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Phone',
      ...(login
        ? {
            source: 'tailnet' as const,
            requester: { provider: 'tailscale-serve' as const, login: LOGIN },
          }
        : { source: 'pairing-code' as const }),
    });
    first.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      login
        ? {
            principalId: `human:tailscale-serve:${LOGIN}`,
            kind: 'verified-ingress',
          }
        : undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    const { device } = first.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
    if (state === 'said' || state === 'open') {
      const path = join(dir, 'security', 'paired-devices.json');
      const registry = JSON.parse(readFileSync(path, 'utf8'));
      delete registry.devices[0].principalBinding;
      writeFileSync(path, JSON.stringify(registry));
    }
    if (!login)
      rmSync(join(dir, 'security', 'device-owner-review.json'), {
        force: true,
      });
    const service = open(dir);
    if (!login) service.reconcileDeviceOwners({ otherPeopleExist: true });
    if (state !== 'no login, waiting') service.ownLoginRead('me@example.test');
    if (state === 'said') service.answerLogin(LOGIN, 'anothers');
    const id = `human:device:${device.id}`;
    expect(service.isOperatorOwnedPrincipalId(id)).toBe(false);
    service.revokeDevice(device.id, 'operator-credential');
    service.removeRevokedDevice(device.id, 'operator-credential');
    const pairing = open(dir);
    expect(pairing.earlierDevicesKnown()).toBe(true);
    expect.soft(ownerWhileAlone(facts(pairing)).aloneSoFar()).toBe(false);
    expect.soft(pairing.isOperatorOwnedPrincipalId(id)).toBe(false);
    const ownership = composeJobOwnership({
      ...facts(pairing),
      hosted: false,
      isOperatorOwnerId: (principalId) =>
        pairing.isOperatorOwnedPrincipalId(principalId),
    });
    expect
      .soft(
        jobOwnerHolds(ownership)({ name: 'phone', createdBy: { userId: id } }),
      )
      .toBeDefined();
  },
);

test('a version one review retains seen logins across a write', () => {
  const dir = makeTempDir('station-login-review-');
  mkdirSync(join(dir, 'security'));
  open(dir, true);
  const path = join(dir, 'security', 'device-owner-review.json');
  const review = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...review, seenLogins: [LOGIN] }));
  open(dir).ownLoginRead('me@example.test');
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
    version: 1,
    seenLogins: [LOGIN],
    ownLogin: 'me@example.test',
  });
});

test('a malformed list of seen logins cannot be mistaken for no logins', () => {
  const dir = makeTempDir('station-login-review-');
  mkdirSync(join(dir, 'security'));
  open(dir, true);
  const path = join(dir, 'security', 'device-owner-review.json');
  const review = JSON.parse(readFileSync(path, 'utf8'));
  for (const seenLogins of [LOGIN, [false], ['']]) {
    writeFileSync(path, JSON.stringify({ ...review, seenLogins }));
    expect
      .soft(() => open(dir))
      .toThrow('device owner review state is malformed');
  }
});

test('the record of another person must be a boolean', () => {
  const dir = makeTempDir('station-person-review-');
  mkdirSync(join(dir, 'security'));
  open(dir, true);
  const path = join(dir, 'security', 'device-owner-review.json');
  const review = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...review, otherPeopleSeen: 'yes' }));
  expect(() => open(dir)).toThrow('device owner review state is malformed');
});
