/**
 * #3557: Station groups cap what a device tied to a person may use, through
 * the real security service every authorization reads.
 */
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import * as fileLocks from '@kontourai/station-shared/lifecycle-events';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { nativeActiveDevice } from '../../../runtime/bootstrap/native-device-proof-runtime.js';
import { consentDecisionAuthority } from '../../../security/pairing-route-scopes.js';
import type { DevicePairingService } from '../../ssh/device-pairing-service.js';
import { EnvironmentSecurityService } from '../../ssh/environment-security-service.js';
import {
  STATION_GROUPS_ACTIVATED_FILE,
  STATION_GROUPS_FILE,
  StationGroupsService,
} from '../station-groups-service.js';

// Literal: everything a device can have plus the two moderation grants.
const ADMIN_LIKE =
  'orchestration:read orchestration:operate terminal:operate access:approve consent:decide coding:exec approval:full-access';
const STANDARD = 'orchestration:read orchestration:operate terminal:operate';

const makeTempDir = trackTempDirs();

async function station(now?: () => number) {
  const homeDir = makeTempDir('station-groups-');
  const security = new EnvironmentSecurityService({
    homeDir,
    ...(now ? { now } : {}),
  });
  await security.initialize();
  return { homeDir, security };
}

/** A Station clock that moves only when told to. */
function clock(start: number) {
  let at = start;
  return {
    now: () => at,
    advance: (ms: number) => {
      at += ms;
    },
  };
}

/** As a Station looked before it ran groups: neither record exists. */
function forgetGroups(homeDir: string) {
  for (const file of [STATION_GROUPS_FILE, STATION_GROUPS_ACTIVATED_FILE])
    rmSync(join(homeDir, 'security', file), { force: true });
}

function pair(
  pairing: DevicePairingService,
  name: string,
  scope: string,
  tailnetLogin?: string,
  /** What the approver ticks: all it asks for, or null for no choice at all. */
  kept: string | null = scope,
) {
  const offer = pairing.createOffer({
    endpoint: 'https://station.example.test',
    scope,
  });
  const base = {
    requesterPosition: 'off-box' as const,
    offerId: offer.offerId,
    proof: offer.challenge,
    deviceName: name,
  };
  const request = tailnetLogin
    ? pairing.requestPairing({
        ...base,
        source: 'tailnet',
        requester: { provider: 'tailscale-serve', login: tailnetLogin },
      })
    : pairing.requestPairing(base);
  pairing.confirmRequest(
    request.requestId,
    { kind: 'presented-credential' },
    tailnetLogin
      ? {
          principalId: humanPrincipal(
            'tailscale-serve',
            tailnetLogin,
            tailnetLogin,
          ).id,
          kind: 'verified-ingress',
        }
      : undefined,
    {
      matchNumber: request.matchNumber,
      mayDeny: true,
      ...(kept === null ? {} : { scope: kept }),
    },
  );
  return pairing.exchange({
    offerId: offer.offerId,
    proof: offer.challenge,
    requestId: request.requestId,
  });
}

const person = (login: string) =>
  humanPrincipal('tailscale-serve', login, login).id;

test('a record that can’t be read is not “nobody is in a group”', async () => {
  const { homeDir, security } = await station();
  expect(security.knownGroupAssignments()).toEqual([]);
  const path = join(homeDir, 'security', STATION_GROUPS_FILE);
  writeFileSync(path, 'not json');
  // What anybody may do falls back to Member; who is here stays unknown.
  expect(security.groupAssignments()).toEqual([]);
  expect(() => security.knownGroupAssignments()).toThrow();
  rmSync(path);
  expect(security.knownGroupAssignments()).toEqual([]);
});

describe('Station groups cap a device tied to a person', () => {
  test('expected group is checked after a concurrent host assignment during mutation acquisition', async () => {
    const { homeDir, security } = await station();
    const groups = new StationGroupsService({
      securityDir: join(homeDir, 'security'),
    });
    const principalId = person('casey@example.test');
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    let release!: () => void;
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const acquire = fileLocks.acquireFileMutationLockAsync;
    const lock = vi
      .spyOn(fileLocks, 'acquireFileMutationLockAsync')
      .mockImplementationOnce(async (...args) => {
        enter();
        await resume;
        return acquire(...args);
      });
    const pending = groups.assign(principalId, 'member', 'member');
    const result = expect(pending).rejects.toMatchObject({
      code: 'invalid_assignment',
    });
    try {
      await entered;
      await security.assignGroup(principalId, 'admin');
    } finally {
      release();
      lock.mockRestore();
    }
    await result;
    expect(groups.groupOf(principalId)).toBe('admin');
  });

  test('a Member keeps Standard; every elevated grant is capped away, in every reader', async () => {
    const { security } = await station();
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      ADMIN_LIKE,
      'casey@example.test',
    );

    expect(security.groupOf(person('casey@example.test'))).toBe('member');
    expect(security.resolveGrantedScope(casey.credential)).toBe(STANDARD);
    expect(security.credentialMayDecidePairingRequests(casey.credential)).toBe(
      false,
    );
    expect(security.deviceHoldsFullAccess(casey.device.id)).toBe(false);
    expect(consentDecisionAuthority(security, casey.credential)).toBeNull();
    // What it was granted is unchanged: groups cap, they never rewrite.
    expect(
      security.devicePairing.listDevices().find((d) => d.id === casey.device.id)
        ?.scope,
    ).toBe(ADMIN_LIKE);
  });

  test('an Admin uses what the device was granted, and a demotion applies on the next read', async () => {
    const { security } = await station();
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      ADMIN_LIKE,
      'casey@example.test',
    );
    await security.assignGroup(person('casey@example.test'), 'admin');

    expect(security.resolveGrantedScope(casey.credential)).toBe(ADMIN_LIKE);
    expect(security.credentialMayDecidePairingRequests(casey.credential)).toBe(
      true,
    );
    expect(security.deviceHoldsFullAccess(casey.device.id)).toBe(true);
    expect(consentDecisionAuthority(security, casey.credential)).toBe(
      'device-consent-scope',
    );

    await security.assignGroup(person('casey@example.test'), 'member');
    expect(security.resolveGrantedScope(casey.credential)).toBe(STANDARD);
    expect(security.deviceHoldsFullAccess(casey.device.id)).toBe(false);
  });

  test('extras nobody ticked are never stored, so no group brings them back', async () => {
    const time = clock(Date.UTC(2026, 10, 3));
    const { homeDir, security } = await station(time.now);
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      `${STANDARD} coding:exec approval:full-access`,
      'casey@example.test',
      // The approver changed nothing: the device asked for these by itself.
      null,
    );
    expect(casey.device.scope).toBe(STANDARD);
    await security.assignGroup(person('casey@example.test'), 'admin');
    expect(security.resolveGrantedScope(casey.credential)).toBe(STANDARD);
    expect(security.deviceHoldsFullAccess(casey.device.id)).toBe(false);

    // Nor do they make their person Admin when groups start.
    forgetGroups(homeDir);
    time.advance(24 * 60 * 60 * 1000);
    const restarted = new EnvironmentSecurityService({
      homeDir,
      now: time.now,
    });
    await restarted.initialize();
    expect(restarted.groupOf(person('casey@example.test'))).toBe('member');
  });

  test("a device tied to no person is the operator's own and is never capped", async () => {
    const { security } = await station();
    const phone = pair(security.devicePairing, 'My phone', ADMIN_LIKE);
    // Never capped: the stored grant is untouched by groups. The granted
    // scope also carries the derived access:manage of owner-device standing
    // (2026-11-02), since this unbound device holds a host shell.
    expect(security.devicePairing.identifyDevice(phone.credential)?.scope).toBe(
      ADMIN_LIKE,
    );
    expect(
      new Set(security.resolveGrantedScope(phone.credential)?.split(' ')),
    ).toEqual(new Set([...ADMIN_LIKE.split(' '), 'access:manage']));
    expect(security.credentialMayDecidePairingRequests(phone.credential)).toBe(
      true,
    );
  });

  test('a permission groups do not govern passes through untouched', async () => {
    const { security } = await station();
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      `${STANDARD} relay:manage`,
      'casey@example.test',
    );
    expect(security.resolveGrantedScope(casey.credential)).toBe(
      `${STANDARD} relay:manage`,
    );
  });

  test('an unreadable groups record fails closed: everyone is a Member', async () => {
    const { homeDir, security } = await station();
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      ADMIN_LIKE,
      'casey@example.test',
    );
    await security.assignGroup(person('casey@example.test'), 'admin');
    expect(security.resolveGrantedScope(casey.credential)).toBe(ADMIN_LIKE);

    writeFileSync(join(homeDir, 'security', STATION_GROUPS_FILE), '{not json');
    expect(security.resolveGrantedScope(casey.credential)).toBe(STANDARD);
  });

  test('first use seeds Admin for people whose devices already held an elevated grant, so nothing is taken away', async () => {
    // Whenever the upgrade lands: a device paired the day before it counts.
    const time = clock(Date.UTC(2026, 10, 3));
    const { homeDir, security } = await station(time.now);
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      ADMIN_LIKE,
      'casey@example.test',
    );
    const dana = pair(
      security.devicePairing,
      'Dana laptop',
      STANDARD,
      'dana@example.test',
    );
    forgetGroups(homeDir);
    time.advance(24 * 60 * 60 * 1000);

    const restarted = new EnvironmentSecurityService({
      homeDir,
      now: time.now,
    });
    await restarted.initialize();
    expect(restarted.groupOf(person('casey@example.test'))).toBe('admin');
    expect(restarted.groupOf(person('dana@example.test'))).toBe('member');
    expect(restarted.resolveGrantedScope(casey.credential)).toBe(ADMIN_LIKE);
    expect(restarted.resolveGrantedScope(dana.credential)).toBe(STANDARD);

    // Only on first use: the operator's later decision is not reseeded.
    await restarted.assignGroup(person('casey@example.test'), 'member');
    const again = new EnvironmentSecurityService({ homeDir });
    await again.initialize();
    expect(again.groupOf(person('casey@example.test'))).toBe('member');
  });

  test('a seed that lost the race to another process leaves the record it finds alone', async () => {
    const { homeDir } = await station();
    const groups = new StationGroupsService({
      securityDir: join(homeDir, 'security'),
    });
    await groups.assign(person('casey@example.test'), 'member');
    await groups.assign(person('dana@example.test'), 'admin');
    // As if this process checked before the other one wrote the record.
    vi.spyOn(groups, 'exists').mockReturnValue(false);
    await groups.seed([person('casey@example.test')]);
    expect(groups.groupOf(person('casey@example.test'))).toBe('member');
    expect(groups.groupOf(person('dana@example.test'))).toBe('admin');
  });

  test('a lost record is never reseeded: no stored grant re-promotes anyone, everyone sits in Member', async () => {
    const time = clock(Date.UTC(2026, 10, 3));
    const { homeDir, security } = await station(time.now);
    const early = pair(
      security.devicePairing,
      'Dana laptop',
      ADMIN_LIKE,
      'dana@example.test',
    );
    forgetGroups(homeDir);
    time.advance(60_000);
    // Groups apply here; Dana's earlier grant is honoured.
    const upgraded = new EnvironmentSecurityService({ homeDir, now: time.now });
    await upgraded.initialize();
    expect(upgraded.groupOf(person('dana@example.test'))).toBe('admin');

    time.advance(60_000);
    const casey = pair(
      upgraded.devicePairing,
      'Casey phone',
      ADMIN_LIKE,
      'casey@example.test',
    );
    rmSync(join(homeDir, 'security', STATION_GROUPS_FILE), { force: true });
    const restarted = new EnvironmentSecurityService({
      homeDir,
      now: time.now,
    });
    await restarted.initialize();
    expect(restarted.groupOf(person('casey@example.test'))).toBe('member');
    expect(restarted.resolveGrantedScope(casey.credential)).toBe(STANDARD);
    // Even Dana, seeded Admin at first use, waits for the operator again.
    expect(restarted.groupOf(person('dana@example.test'))).toBe('member');
    expect(restarted.resolveGrantedScope(early.credential)).toBe(STANDARD);
  });

  test("a native request acts with the capped scope, through the runtime's device lookup", async () => {
    const { security } = await station();
    const casey = pair(
      security.devicePairing,
      'Casey phone',
      ADMIN_LIKE,
      'casey@example.test',
    );
    const phone = pair(security.devicePairing, 'My phone', ADMIN_LIKE);
    const activeDevice = nativeActiveDevice(security.devicePairing);
    expect(activeDevice(casey.device.id)?.scope).toBe(STANDARD);
    expect(activeDevice(phone.device.id)?.scope).toBe(ADMIN_LIKE);
    await security.assignGroup(person('casey@example.test'), 'admin');
    expect(activeDevice(casey.device.id)?.scope).toBe(ADMIN_LIKE);
  });

  test('only a person can be placed in a group', async () => {
    const { security } = await station();
    await expect(security.assignGroup('agent:x:y', 'admin')).rejects.toThrow();
    await expect(
      security.assignGroup(person('casey@example.test'), 'owner' as never),
    ).rejects.toThrow();
  });
});
