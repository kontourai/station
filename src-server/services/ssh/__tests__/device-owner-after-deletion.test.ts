import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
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

/** A device from before Station asked whose a login is. */
function deletedUnderLogin(
  kind: 'device' | 'delegation' = 'device',
  ownLogin: string | undefined = 'me@example.test',
) {
  const dir = makeTempDir('station-deleted-login-');
  mkdirSync(join(dir, 'security'), { recursive: true });
  const earlier = open(dir, true);
  const offer = earlier.createOffer({
    endpoint: 'https://station.example.test',
    scope: 'orchestration:read',
  });
  const pending = earlier.requestPairing({
    requesterPosition: 'off-box',
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: 'Phone',
    source: 'tailnet',
    requester: { provider: 'tailscale-serve', login: LOGIN },
  });
  earlier.confirmRequest(
    pending.requestId,
    { kind: 'presented-credential' },
    {
      principalId: `human:tailscale-serve:${LOGIN}`,
      kind: 'verified-ingress',
    },
    { matchNumber: pending.matchNumber, mayDeny: true },
  );
  const { device } = earlier.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: pending.requestId,
  });
  const path = join(dir, 'security', 'paired-devices.json');
  const registry = JSON.parse(readFileSync(path, 'utf8'));
  delete registry.devices[0].principalBinding;
  registry.devices[0].kind = kind;
  writeFileSync(path, JSON.stringify(registry));
  const pairing = open(dir);
  if (ownLogin) pairing.ownLoginRead(ownLogin);
  const remove = (service: DevicePairingService) => {
    if (
      service.listDevices().find(({ id }) => id === device.id)?.revokedAt ===
      null
    )
      service.revokeDevice(device.id, 'operator-credential');
    service.removeRevokedDevice(device.id, 'operator-credential');
  };
  const record = `human:device:${device.id}`;
  const whose = (service: DevicePairingService) =>
    service.isOperatorOwnedPrincipalId(record)
      ? 'owners'
      : service.isAnothersPrincipalId(record)
        ? 'anothers'
        : service.isOpenPrincipalId(record)
          ? 'asked'
          : 'nobody knows';
  return { dir, pairing, device, record, remove, whose };
}

test.each(['device', 'delegation'] as const)(
  'what a deleted %s made follows the answer about its login, each time and after a restart',
  (kind) => {
    const { dir, pairing, record, remove, whose } = deletedUnderLogin(kind);
    remove(pairing);
    expect(whose(pairing)).toBe('asked');
    expect(whose(open(dir))).toBe('asked');
    for (const answer of ['owners', 'anothers', 'owners'] as const) {
      pairing.answerLogin(LOGIN, answer);
      expect(whose(pairing)).toBe(answer);
      const again = open(dir);
      expect(whose(again)).toBe(answer);
      expect(again.operatorOwnedPrincipalIds().includes(record)).toBe(
        answer === 'owners',
      );
      // Only that device: the note says nothing about any other id.
      expect(again.isOperatorOwnedPrincipalId('human:device:another')).toBe(
        false,
      );
    }
  },
);

test('an automation of a phone the owner is asked about waits, also while this computer’s own login isn’t known', () => {
  const { pairing, record } = deletedUnderLogin('device', '');
  const ownership = composeJobOwnership({
    ...facts(pairing),
    hosted: false,
    isOperatorOwnerId: (id) => pairing.isOperatorOwnedPrincipalId(id),
  })!;
  const held = (userId: string) =>
    jobOwnerHolds(ownership)({ name: 'phone', createdBy: { userId } });
  expect(pairing.ownLogin()).toBeUndefined();
  // It still counts as the owner's, so it may set one up in person.
  expect(ownership.isOwner(record)).toBe(true);
  expect(held(record)).toBe('no-creator');
  expect(held('human:local:operator')).toBeUndefined();
  pairing.answerLogin(LOGIN, 'anothers');
  expect(held(record)).toBe('another-person');
  pairing.answerLogin(LOGIN, 'owners');
  expect(held(record)).toBeUndefined();
});

test('the answer about the login also corrects a device that was already on record as the owner’s', () => {
  const { dir, pairing, remove, whose } = deletedUnderLogin();
  pairing.answerLogin(LOGIN, 'owners');
  remove(pairing);
  expect(whose(open(dir))).toBe('owners');
  pairing.answerLogin(LOGIN, 'anothers');
  expect(whose(pairing)).toBe('anothers');
  expect(whose(open(dir))).toBe('anothers');
});

test('if the login cannot be noted, the record stays and can be deleted again', () => {
  const { dir, pairing, device, remove, whose } = deletedUnderLogin();
  pairing.revokeDevice(device.id, 'operator-credential');
  chmodSync(join(dir, 'security'), 0o500);
  try {
    expect(() => remove(pairing)).toThrow();
  } finally {
    chmodSync(join(dir, 'security'), 0o700);
  }
  const again = open(dir);
  expect(again.listDevices().map(({ id }) => id)).toContain(device.id);
  remove(again);
  expect(again.listDevices().map(({ id }) => id)).not.toContain(device.id);
  expect(whose(again)).toBe('asked');
});

test('a login that is somebody else’s waits only for a phone that could be theirs', () => {
  const dir = makeTempDir('station-login-access-');
  mkdirSync(join(dir, 'security'), { recursive: true });
  const first = open(dir, true);
  const pair = (login?: string) => {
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
            requester: { provider: 'tailscale-serve' as const, login },
          }
        : { source: 'pairing-code' as const }),
    });
    first.confirmRequest(
      pending.requestId,
      { kind: 'presented-credential' },
      login
        ? {
            principalId: `human:tailscale-serve:${login}`,
            kind: 'verified-ingress',
          }
        : undefined,
      { matchNumber: pending.matchNumber, mayDeny: true },
    );
    return first.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: pending.requestId,
    }).device.id;
  };
  const theirs = pair(LOGIN);
  // Under another login nobody has answered for.
  const other = pair('robin@example.test');
  const byCode = [pair(), pair()];
  rmSync(join(dir, 'security', 'device-owner-review.json'), { force: true });
  // From before devices were tied to a login: it waits, like those by code.
  const path = join(dir, 'security', 'paired-devices.json');
  const registry = JSON.parse(readFileSync(path, 'utf8'));
  delete registry.devices.find((device: { id: string }) => device.id === other)
    .principalBinding;
  writeFileSync(path, JSON.stringify(registry));
  const pairing = open(dir);
  pairing.reconcileDeviceOwners({ otherPeopleExist: true });
  pairing.ownLoginRead('me@example.test');
  pairing.answerLogin(LOGIN, 'anothers');
  const access = (service = pairing) =>
    service.anothersLoginAccess(
      `human:tailscale-serve:${LOGIN}`,
      'orchestration:read',
    );
  expect(access()).toBe('stands');
  pairing.revokeDevice(theirs, 'operator-credential');
  // Two phones came by code, without a login: either could be theirs.
  expect(access()).toBe('waits');
  expect(access(open(dir))).toBe('waits');
  pairing.answerDeviceOwner(byCode[0]!, 'owners');
  expect(access()).toBe('waits');
  pairing.revokeDevice(byCode[1]!, 'operator-credential');
  // The other login's phone is still there and still unanswered.
  expect(pairing.whoseLogin('robin@example.test')).toBe('open');
  expect(pairing.listDevices().find(({ id }) => id === other)).toMatchObject({
    revokedAt: null,
    ownerConfirmation: 'unconfirmed',
  });
  expect(access()).toBe('ended');
  expect(access(open(dir))).toBe('ended');
});

describe('the name of an answered login', () => {
  const setup = () => {
    const world = deletedUnderLogin();
    const under = { chats: 0, automations: 0 };
    const members: string[] = [];
    const known = (pairing: DevicePairingService) => {
      const sources = facts(pairing);
      const people = {
        ...sources.people,
        groupPrincipalIds: () => members,
        recordedUnder: () => under,
      };
      pairing.setOwnerWhileAlone(ownerWhileAlone({ ...sources, people }));
      return pairing;
    };
    const row = (pairing: DevicePairingService) =>
      pairing.loginAnswers().find(({ login }) => login === LOGIN);
    const file = () =>
      readFileSync(
        join(world.dir, 'security', 'device-owner-review.json'),
        'utf8',
      );
    return { ...world, under, members, known, row, file };
  };

  test('says what still stands under it, and cannot be removed before', () => {
    const w = setup();
    const pairing = w.known(w.pairing);
    const refused = () => {
      expect(() => pairing.removeLogin(LOGIN)).toThrow('login_in_use');
      expect(w.file()).toContain(LOGIN);
    };
    // Not answered: nothing is said, and nothing can be removed.
    expect(w.row(pairing)?.usedBy).toBeUndefined();
    refused();
    pairing.answerLogin(LOGIN, 'anothers');
    expect(w.row(pairing)?.usedBy).toEqual({ devices: 1 });
    refused();
    w.remove(pairing);
    w.under.chats = 2;
    w.under.automations = 1;
    expect(w.row(pairing)?.usedBy).toEqual({ chats: 2, automations: 1 });
    refused();
    w.members.push(`human:tailscale-serve:${LOGIN}`);
    expect(w.row(pairing)?.usedBy).toEqual({ people: 1 });
    refused();
  });

  test.each([
    ['anothers', false],
    ['owners', true],
  ] as const)(
    'answered “%s” and used by nothing → the name goes everywhere; alone here afterwards: %s',
    (answer, alone) => {
      const w = setup();
      const pairing = w.known(w.pairing);
      pairing.answerLogin(LOGIN, answer);
      w.remove(pairing);
      expect(w.row(pairing)?.usedBy).toEqual({});
      pairing.removeLogin(LOGIN);
      for (const service of [pairing, w.known(open(w.dir))]) {
        expect(w.file()).not.toContain(LOGIN);
        expect(service.loginsHere()).not.toContain(LOGIN);
        const owner = ownerWhileAlone(facts(service));
        // What was held because of somebody else stays held without the name.
        expect(owner.alone()).toBe(alone);
        expect(owner.aloneSoFar()).toBe(alone);
      }
    },
  );

  test.each(['anothers', 'owners'] as const)(
    'a chat that starts between the count and the removal opens nothing; its sign-in is asked about again (it was “%s”)',
    (answer) => {
      const w = setup();
      const recorded: string[] = [];
      const known = (pairing: DevicePairingService) => {
        const sources = facts(pairing);
        const people = {
          ...sources.people,
          recordedLogins: () => [...recorded],
          recordedUnder: () => {
            const chats = recorded.length;
            // Counted: and only now somebody starts one.
            recorded.push(`human:tailscale-serve:${LOGIN}`);
            return { chats, automations: 0 };
          },
        };
        const owner = ownerWhileAlone({ ...sources, people });
        pairing.setOwnerWhileAlone(owner);
        return owner;
      };
      known(w.pairing);
      w.pairing.answerLogin(LOGIN, answer);
      w.remove(w.pairing);
      w.pairing.removeLogin(LOGIN);
      expect(recorded).toHaveLength(1);
      expect(w.file()).not.toContain(LOGIN);

      const chat = recorded[0]!;
      const nobodys = (pairing: DevicePairingService) => {
        expect(pairing.isOperatorOwnedPrincipalId(chat)).toBe(false);
        expect(pairing.operatorOwnedPrincipalIds()).not.toContain(chat);
        expect(pairing.whoseLogin(LOGIN)).toBe('open');
      };
      nobodys(w.pairing);
      const again = open(w.dir);
      const owner = known(again);
      nobodys(again);
      expect(again.openLogins()).toContain(LOGIN);
      // Nothing older comes back because of it either.
      expect(owner.aloneSoFar()).toBe(false);
      if (answer === 'anothers') expect(owner.alone()).toBe(false);
    },
  );

  test('if the write fails, the name and its answer stay', () => {
    const w = setup();
    const pairing = w.known(w.pairing);
    pairing.answerLogin(LOGIN, 'anothers');
    w.remove(pairing);
    chmodSync(join(w.dir, 'security'), 0o500);
    try {
      expect(() => pairing.removeLogin(LOGIN)).toThrow();
    } finally {
      chmodSync(join(w.dir, 'security'), 0o700);
    }
    expect(pairing.whoseLogin(LOGIN)).toBe('anothers');
    expect(open(w.dir).whoseLogin(LOGIN)).toBe('anothers');
  });
});

test('a malformed note of deleted devices refuses the file', () => {
  const { dir, pairing, remove } = deletedUnderLogin();
  remove(pairing);
  const path = join(dir, 'security', 'device-owner-review.json');
  const review = JSON.parse(readFileSync(path, 'utf8'));
  for (const deletedDevices of ['x', { a: '' }, { a: 1 }]) {
    writeFileSync(path, JSON.stringify({ ...review, deletedDevices }));
    expect(() => open(dir)).toThrow('device owner review state is malformed');
  }
});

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
