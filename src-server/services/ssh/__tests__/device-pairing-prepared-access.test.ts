/**
 * What a paired device prepared that gives access follows that device's
 * owner: once the device belongs to someone else, a request it approved gives
 * nobody access. The only owner change Station
 * makes today is a self-bound device (bound to the host's own login) becoming
 * the operator's, so these drive that path through the real service, with
 * the same person's unchanged device as the control.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  DevicePairingService,
  isOwnersOwnDevice,
} from '../device-pairing-service.js';

const makeTempDir = trackTempDirs();

const ENDPOINT = 'https://station.example.test';
const OWNER_LOGIN = 'owner@example.test';
const OWNER = `human:tailscale-serve:${OWNER_LOGIN}`;
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const dir = makeTempDir('station-prepared-access-');
  mkdirSync(join(dir, 'security'), { recursive: true });
  homes.push(dir);
  return dir;
}

const open = (homeDir: string) =>
  new DevicePairingService({
    homeDir,
    environmentId: 'prepared-access',
    ownerDeviceStanding: true,
  });

/** A device bound to the host's own login, as an older Station paired it. */
function pairOwnLogin(
  service: DevicePairingService,
  name: string,
  scope: string,
) {
  const offer = service.createOffer({ endpoint: ENDPOINT, scope });
  const pending = service.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login: OWNER_LOGIN },
  });
  service.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    { principalId: OWNER, kind: 'verified-ingress' },
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  return service.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
}

/** A device approved without naming anybody, as an older Station did. */
function pairUnbound(
  service: DevicePairingService,
  name: string,
  scope: string,
) {
  const offer = service.createOffer({ endpoint: ENDPOINT, scope });
  const pending = service.requestPairing({
    requesterPosition: 'unproven',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
    source: 'pairing-code',
  });
  service.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    undefined,
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  return service.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
}

/** Both devices wait for the operator's review: another person is here. */
function reviewing(homeDir: string) {
  const first = open(homeDir);
  const phone = pairOwnLogin(
    first,
    'Owner phone',
    'orchestration:read orchestration:operate access:approve',
  );
  const tablet = pairOwnLogin(first, 'Owner tablet', 'orchestration:read');
  // The home as an older Station left it: no owner review yet, so this
  // version takes its first snapshot on the next open.
  rmSync(join(homeDir, 'security', 'device-owner-review.json'), {
    force: true,
  });
  const service = open(homeDir);
  service.reconcileDeviceOwners({ otherPeopleExist: true });
  expect(
    service.listDevices().find(({ id }) => id === phone.device.id)
      ?.ownerConfirmation,
  ).toBe('self-binding-review');
  return { service, phone, tablet };
}

/** Takes a stored device's tie to a person off, as another version left it. */
function reopenUntied(homeDir: string, deviceId: string) {
  const path = join(homeDir, 'security', 'paired-devices.json');
  const registry = JSON.parse(readFileSync(path, 'utf8')) as {
    devices: Array<{ id: string; principalBinding?: unknown }>;
  };
  delete registry.devices.find((d) => d.id === deviceId)!.principalBinding;
  writeFileSync(path, JSON.stringify(registry));
  return open(homeDir);
}

/** A request from the same tailnet login, approved by `approver`. */
function approvedBy(service: DevicePairingService, approverDeviceId: string) {
  const offer = service.createOffer({
    endpoint: ENDPOINT,
    scope: 'orchestration:read',
  });
  const pending = service.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Owner watch',
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login: OWNER_LOGIN },
  });
  service.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    { principalId: OWNER, kind: 'verified-ingress' },
    {
      approvedByDevice: approverDeviceId,
      matchNumber: pending.matchNumber,
      mayDeny: true,
    },
  );
  return () =>
    service.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    });
}

describe('access a device prepared follows its owner', () => {
  test('control: a request it approved collects while its owner stays the same', () => {
    const { service, phone } = reviewing(home());
    const collect = approvedBy(service, phone.device.id);
    service.answerDeviceOwner(phone.device.id, 'anothers');
    expect(collect().device.name).toBe('Owner watch');
  });

  test('a request it approved gives nobody access once its owner changes', () => {
    const { service, phone } = reviewing(home());
    const collect = approvedBy(service, phone.device.id);
    const waiting = () =>
      service
        .listRequests()
        .filter(
          (request) =>
            request.deviceName === 'Owner watch' &&
            request.status === 'confirmed',
        );
    expect(waiting(), 'approved, not collected yet').toHaveLength(1);
    service.answerDeviceOwner(phone.device.id, 'owners');
    // Cancelled by the change itself, with nobody listening to it, not only
    // refused when somebody tries to collect it.
    expect(waiting(), 'cancelled at the change').toEqual([]);
    expect(collect).toThrow(
      expect.objectContaining({ code: 'offer_unavailable' }),
    );
    expect(service.listDevices().map((device) => device.name)).not.toContain(
      'Owner watch',
    );
  });

  test('a token stays the owner’s when they say “It’s mine” for the device that made it', async () => {
    const dir = home();
    const { service, phone, tablet } = reviewing(dir);
    const mint = (deviceId: string) =>
      service.mintPersonalToken({
        name: 'CI',
        binding: service.listDevices().find((d) => d.id === deviceId)!
          .principalBinding!,
        ownerPrincipalId: OWNER,
        scope: 'orchestration:read',
        expiresAt: null,
        madeByDevice: deviceId,
      });
    const fromPhone = await mint(phone.device.id);
    const fromTablet = await mint(tablet.device.id);
    // The login leaves the device, not the owner: their scripts go on.
    service.answerDeviceOwner(phone.device.id, 'owners');
    const works = (by: DevicePairingService) =>
      [fromPhone, fromTablet].map(({ secret }) => by.verifyCredential(secret));
    expect(works(service)).toEqual([true, true]);
    expect(works(open(dir))).toEqual([true, true]);
    expect(open(dir).listPersonalTokens()).toHaveLength(2);
  });

  // Offers live in memory, so the ones a device prepared are ended by the
  // access change only on the live record Release 13's conversion changes;
  // its test drives that half.
  test('a connection that becomes a Station’s and then a device again: asked about no more, and what it made as a device stays ended', () => {
    const dir = home();
    const first = open(dir);
    const offer = first.createOffer({
      endpoint: ENDPOINT,
      // No terminal access: an older Station's device without owner standing,
      // the kind the owner is asked about.
      scope: 'orchestration:read orchestration:operate',
    });
    const pending = first.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: 'Laptop',
    });
    first.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      undefined,
      {
        matchNumber: pending.matchNumber,
        mayDeny: true,
      },
    );
    const laptop = first.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    }).device.id;
    // An older Station's home on a Station with another person: the owner
    // is asked about the laptop.
    rmSync(join(dir, 'security', 'device-owner-review.json'), { force: true });
    const reviewed = open(dir);
    reviewed.reconcileDeviceOwners({ otherPeopleExist: true });
    const confirmation = (service: DevicePairingService) =>
      service.listDevices().find((d) => d.id === laptop)?.ownerConfirmation;
    expect(confirmation(reviewed)).toBe('unconfirmed');
    const stillAsked = (service: DevicePairingService) =>
      service.isOpenPrincipalId(`human:device:${laptop}`);
    expect(stillAsked(reviewed)).toBe(true);
    const madeAsDevice = reviewed.deviceMakerFor(laptop);
    expect(reviewed.makerStanding(madeAsDevice)).toBe('unknown');
    expect(reviewed.deviceMakerCurrent(madeAsDevice)).toBe(false);

    // The record as Release 13's conversion leaves it, each way.
    const setKind = (kind: 'device' | 'delegation') => {
      const path = join(dir, 'security', 'paired-devices.json');
      const registry = JSON.parse(readFileSync(path, 'utf8')) as {
        devices: Array<{ id: string; kind?: string }>;
      };
      registry.devices.find((d) => d.id === laptop)!.kind = kind;
      writeFileSync(path, JSON.stringify(registry));
      return open(dir);
    };
    const asStation = setKind('delegation');
    asStation.settleConnectionKindChanged(laptop);
    expect({
      confirmation: confirmation(asStation),
      made: asStation.deviceMakerCurrent(madeAsDevice),
    }).toEqual({ confirmation: undefined, made: false });
    // A connected Station is nobody's device here: that is not in question.
    expect(stillAsked(asStation)).toBe(false);

    const asDevice = setKind('device');
    asDevice.settleConnectionKindChanged(laptop);
    expect({
      confirmation: confirmation(asDevice),
      operators: asDevice.isOperatorOwnedPrincipalId(`human:device:${laptop}`),
      madeBefore: asDevice.deviceMakerCurrent(madeAsDevice),
      madeNow: asDevice.deviceMakerCurrent(asDevice.deviceMakerFor(laptop)),
    }).toEqual({
      confirmation: undefined,
      operators: true,
      madeBefore: false,
      madeNow: true,
    });
    expect(stillAsked(asDevice)).toBe(false);
    // Reopened, nothing it cached comes back.
    expect(open(dir).deviceMakerCurrent(madeAsDevice)).toBe(false);
    expect(confirmation(open(dir))).toBeUndefined();
  });

  // "The owner's own device" is not "a device without a person binding": an
  // unconfirmed device has none and acts as itself, and a device bound to a
  // login answered "It's mine" is the owner's although it has one.
  test('deviceOwner says whose a device is, never from a missing binding', () => {
    const dir = home();
    const first = open(dir);
    const phone = pairOwnLogin(
      first,
      'Owner phone',
      'orchestration:read orchestration:operate access:approve',
    );
    const tablet = pairOwnLogin(first, 'Owner tablet', 'orchestration:read');
    const laptop = pairUnbound(first, 'Old laptop', 'orchestration:read');
    rmSync(join(dir, 'security', 'device-owner-review.json'), { force: true });
    const service = open(dir);
    service.reconcileDeviceOwners({ otherPeopleExist: true });
    const owner = (id: string) => service.deviceOwner(id);

    expect(owner(laptop.device.id)).toEqual({ kind: 'unconfirmed' });
    expect(isOwnersOwnDevice(owner(laptop.device.id))).toBe(false);
    expect(owner(phone.device.id)).toEqual({
      kind: 'person',
      principalId: OWNER,
    });

    service.answerDeviceOwner(phone.device.id, 'owners');
    expect(owner(phone.device.id)).toEqual({
      kind: 'operator',
      standing: 'narrowed',
    });
    // Under the same login, so it is the owner's too.
    expect(owner(tablet.device.id)).toEqual({
      kind: 'operator',
      standing: 'narrowed',
    });
    expect(isOwnersOwnDevice(owner(tablet.device.id))).toBe(true);

    service.answerDeviceOwner(laptop.device.id, 'owners');
    expect(isOwnersOwnDevice(owner(laptop.device.id))).toBe(true);

    // Another answer for that login takes both back: they wait.
    service.answerDeviceOwner(tablet.device.id, 'anothers');
    for (const { device } of [tablet, phone])
      expect(owner(device.id)).toEqual({ kind: 'unconfirmed' });

    service.revokeDevice(phone.device.id, 'operator-credential');
    expect(owner(phone.device.id)).toBeUndefined();
  });

  test('“It’s mine” also makes the work under that login the operator’s, until the login is answered otherwise', () => {
    const first = reviewing(home());
    expect(first.service.isOperatorOwnedPrincipalId(OWNER)).toBe(false);
    expect(first.service.operatorOwnedPrincipalIds()).not.toContain(OWNER);
    // Until then nobody has said whose the login and its devices are.
    const asked = (id: string) => first.service.isOpenPrincipalId(id);
    const phoneId = `human:device:${first.phone.device.id}`;
    expect([asked(OWNER), asked(phoneId)]).toEqual([true, true]);
    expect(asked('human:device:00000000-0000-4000-8000-000000000000')).toBe(
      false,
    );
    const anothers = () =>
      [
        OWNER,
        OWNER.toUpperCase().replace(
          'HUMAN:TAILSCALE-SERVE',
          'human:tailscale-serve',
        ),
        phoneId,
      ].map((id) => first.service.isAnothersPrincipalId(id));
    // Unanswered is not somebody else's.
    expect(anothers()).toEqual([false, false, false]);
    first.service.answerDeviceOwner(first.phone.device.id, 'owners');
    expect([asked(OWNER), asked(phoneId)]).toEqual([false, false]);
    expect(anothers()).toEqual([false, false, false]);
    expect(first.service.isOperatorOwnedPrincipalId(OWNER)).toBe(true);
    // Lists that read every id of the operator's find that login's work too.
    expect(first.service.operatorOwnedPrincipalIds()).toContain(OWNER);
    // The other device under that login, answered otherwise, withdraws it.
    first.service.answerDeviceOwner(first.tablet.device.id, 'anothers');
    expect(first.service.isOperatorOwnedPrincipalId(OWNER)).toBe(false);
    expect(first.service.operatorOwnedPrincipalIds()).not.toContain(OWNER);
    expect([asked(OWNER), asked(phoneId)]).toEqual([false, false]);
    expect(anothers()).toEqual([true, true, true]);
    for (const id of [
      'human:local:operator',
      'human:device:00000000-0000-4000-8000-000000000000',
      'human:deployment:acme:kim',
      'station:22222222-2222-4222-8222-222222222222',
      'old-host-name',
    ])
      expect(first.service.isAnothersPrincipalId(id), id).toBe(false);
    first.service.answerDeviceOwner(first.phone.device.id, 'owners');
    expect(anothers()).toEqual([false, false, false]);

    const second = reviewing(home());
    second.service.answerDeviceOwner(second.tablet.device.id, 'anothers');
    second.service.answerDeviceOwner(second.phone.device.id, 'owners');
    expect(second.service.isOperatorOwnedPrincipalId(OWNER)).toBe(true);
  });

  test.each(['the start after it', 'pressing it again'])(
    'a stop between the two writes of “It’s mine” loses nothing: %s finishes it',
    (how) => {
      const dir = home();
      const { service, phone } = reviewing(dir);
      const registry = join(dir, 'security', 'paired-devices.json');
      // The second write fails, as on a full disk; the first one stands.
      const before = readFileSync(registry, 'utf8');
      rmSync(registry);
      mkdirSync(registry);
      expect(() =>
        service.answerDeviceOwner(phone.device.id, 'owners'),
      ).toThrow();
      rmSync(registry, { recursive: true });
      writeFileSync(registry, before, { mode: 0o600 });

      const after = how === 'the start after it' ? open(dir) : service;
      if (after === service)
        service.answerDeviceOwner(phone.device.id, 'owners');
      expect(after.isOperatorOwnedPrincipalId(OWNER)).toBe(true);
      expect(isOwnersOwnDevice(after.deviceOwner(phone.device.id))).toBe(true);
      const { devices } = JSON.parse(readFileSync(registry, 'utf8'));
      expect(
        devices.find(({ id }: { id: string }) => id === phone.device.id),
      ).not.toHaveProperty('principalBinding');
    },
  );

  test.each([
    ['the owner’s', 'owners', true, true],
    ['somebody else’s, as the owner said', 'anothers', true, false],
    ['tied to another person', 'tied', true, false],
    ['still waiting for an answer', 'waiting', true, false],
    [
      'on a hosted Station, which has no owner’s devices',
      'owners',
      false,
      false,
    ],
  ] as const)(
    'chats recorded under a deleted device, %s: reading one and listing them give the same answer, also after a restart',
    (_whose, state, ownerDeviceStanding, reads) => {
      const dir = home();
      const first = open(dir);
      const { device } =
        state === 'owners' || state === 'waiting'
          ? pairUnbound(first, 'Old laptop', 'orchestration:read')
          : pairOwnLogin(first, 'Old phone', 'orchestration:read');
      if (state === 'waiting')
        rmSync(join(dir, 'security', 'device-owner-review.json'), {
          force: true,
        });
      let service = open(dir);
      service.reconcileDeviceOwners({ otherPeopleExist: state === 'waiting' });
      if (state === 'anothers') {
        service = reopenUntied(dir, device.id);
        service.answerLogin(OWNER_LOGIN, 'anothers');
      }
      service.revokeDevice(device.id, 'operator-credential');
      service.removeRevokedDevice(device.id, 'operator-credential');

      const recorded = `human:device:${device.id}`;
      const operator = 'human:local:operator';
      const again = new DevicePairingService({
        homeDir: dir,
        environmentId: 'prepared-access',
        ownerDeviceStanding,
      });
      for (const by of ownerDeviceStanding ? [service, again] : [again]) {
        expect(by.canSharePersonalConversation(operator, recorded)).toBe(reads);
        expect(
          by.personalConversationOwnerIds(operator)?.includes(recorded),
        ).toBe(reads);
        // The deleted device itself reads nothing.
        expect(by.canSharePersonalConversation(recorded, operator)).toBe(false);
        expect(
          by.canSharePersonalConversation(operator, 'human:device:unknown'),
        ).toBe(false);
      }
    },
  );

  test('a lost list of devices is known as such with the note, also before a new one is written', () => {
    const dir = home();
    const phone = pairUnbound(open(dir), 'Phone', 'orchestration:read').device
      .id;
    const provenance = join(dir, 'security', 'device-provenance.json');
    rmSync(join(dir, 'security', 'paired-devices.json'));
    rmSync(provenance, { force: true });
    open(dir).noteForgottenDevices(() => new Map([[phone, 1]]));
    expect(JSON.parse(readFileSync(provenance, 'utf8')).deviceListLost).toBe(
      true,
    );
    expect(open(dir).isOperatorOwnedPrincipalId(`human:device:${phone}`)).toBe(
      false,
    );
  });

  test('devices that were gone before are noted once, and noting them opens nothing', () => {
    const dir = home();
    const service = open(dir);
    const here = pairUnbound(service, 'Laptop', 'orchestration:read').device.id;
    const deleted = pairUnbound(service, 'Phone', 'orchestration:read').device
      .id;
    service.revokeDevice(deleted, 'operator-credential');
    service.removeRevokedDevice(deleted, 'operator-credential');
    const noted = () =>
      JSON.parse(
        readFileSync(join(dir, 'security', 'device-owner-review.json'), 'utf8'),
      ).forgottenDevices;

    // What can't be read is not "none": the next start looks again.
    expect(() =>
      service.noteForgottenDevices(() => {
        throw new Error('disk');
      }),
    ).toThrow('disk');
    expect(noted()).toBeUndefined();

    const chats = new Map([
      [here, 1],
      [deleted, 2],
      ['gone', 3],
    ]);
    service.noteForgottenDevices(() => chats);
    expect(noted()).toEqual({ gone: 3 });
    const later = open(dir);
    later.noteForgottenDevices(() => new Map([['another', 1]]));
    expect(noted()).toEqual({ gone: 3 });
    expect(
      later.canSharePersonalConversation(
        'human:local:operator',
        'human:device:gone',
      ),
    ).toBe(false);
    expect(later.isOperatorOwnedPrincipalId('human:device:gone')).toBe(false);
  });

  test('removing an operator’s device keeps its older chats the operator’s; a person’s device and an unknown id are not', () => {
    const dir = home();
    const service = open(dir);
    const pair = (name: string, login?: string) => {
      const provenance = login
        ? {
            source: 'tailnet' as const,
            requester: { provider: 'tailscale-serve' as const, login },
          }
        : ({} as { source?: undefined; requester?: undefined });
      const offer = service.createOffer({
        endpoint: ENDPOINT,
        scope: 'orchestration:read orchestration:operate terminal:operate',
      });
      const pending = service.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
        ...provenance,
      });
      service.confirmRequest(
        pending.requestId,
        { kind: 'presented-credential' },
        login
          ? { principalId: OWNER, kind: 'verified-ingress' as const }
          : undefined,
        { matchNumber: pending.matchNumber, mayDeny: true },
      );
      return service.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: pending.requestId,
      }).device.id;
    };
    const mine = pair('Old phone');
    const theirs = pair('Guest phone', 'guest@example.test');
    for (const id of [mine, theirs]) {
      service.revokeDevice(id, 'operator-credential');
      service.removeRevokedDevice(id, 'operator-credential');
    }
    const history = (id: string) =>
      open(dir).isOperatorOwnedPrincipalId(`human:device:${id}`);
    expect({
      mine: history(mine),
      theirs: history(theirs),
      unknown: history('00000000-0000-4000-8000-000000000000'),
    }).toEqual({ mine: true, theirs: false, unknown: false });
    // A removed device of the owner's stays theirs.
    expect(open(dir).isAnothersPrincipalId(`human:device:${mine}`)).toBe(false);
    expect(service.listDevices().map((device) => device.id)).not.toContain(
      mine,
    );
  });

  test('a device whose calls named it another Station stays that Station after a restart; only a device record is noted', () => {
    const dir = home();
    const { service, phone } = reviewing(dir);
    expect(service.isNamedAsStation(phone.device.id)).toBe(false);
    service.recordNamedAsStation(phone.device.id);
    service.recordNamedAsStation('no-such-device');
    expect(open(dir).isNamedAsStation(phone.device.id)).toBe(true);
    expect(open(dir).isNamedAsStation('no-such-device')).toBe(false);
  });

  test('a device paired before Station kept its approver says the approver is unknown', () => {
    const dir = home();
    const first = open(dir);
    const old = pairOwnLogin(first, 'Old phone', 'orchestration:read');
    // An older Station kept no approver record.
    rmSync(join(dir, 'security', 'device-provenance.json'), { force: true });
    expect(open(dir).deviceProvenance(old.device.id)).toEqual({
      approvedBy: { kind: 'unknown' },
    });
    expect(first.deviceProvenance(old.device.id)).toEqual({
      approvedBy: { kind: 'operator' },
    });
  });

  test('a grant a device made stays, and is named with what that device prepared', () => {
    const { service, phone } = reviewing(home());
    service.recordGrantMaker('grant-1', {
      kind: 'autopilot',
      deviceId: phone.device.id,
    });
    expect(service.grantMaker('grant-1')).toEqual({
      kind: 'autopilot',
      deviceId: phone.device.id,
    });
    expect(service.preparedByDevice(phone.device.id).grants).toEqual([
      { kind: 'autopilot', id: 'grant-1' },
    ]);
    // Made by the operator in person, or before this was kept: no device.
    expect(service.grantMaker('grant-2')).toBeUndefined();
  });
});
