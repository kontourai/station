import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { RECORDED_CHANGES_MIGRATION } from '../../../domain/migrations/035-recorded-changes.js';
import {
  type RuntimeAuthenticatedRequestPrincipal,
  setRuntimeAuthenticatedRequestPrincipal,
} from '../../../security/runtime-request-security.js';
import { createSqliteRecordedChangesStore } from '../../../services/orchestration/recorded-changes-store.js';
import { TaskGraphService } from '../../../services/projects/task-graph-service.js';
import { DevicePairingService } from '../../../services/ssh/device-pairing-service.js';
import type { StationControlCaller } from '../../../tools/station-control-shared.js';
import {
  createRequestChangeAuthor,
  forgetDeletedDevices,
  pairedDeviceOf,
} from '../request-change-author.js';

const OPERATOR: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'credential',
  credential: 'operator',
  authority: 'operator-credential',
  source: 'bearer',
};
const INTERNAL: RuntimeAuthenticatedRequestPrincipal = {
  kind: 'internal',
  credential: 'internal',
  authority: undefined,
  source: 'bearer',
};
const request = (principal: RuntimeAuthenticatedRequestPrincipal) => {
  const made = new Request('http://station.test/api/tasks/task-1/title', {
    method: 'PATCH',
    // What a caller writes about itself is not who it is.
    body: JSON.stringify({ title: 'x', createdBy: 'somebody else' }),
  });
  setRuntimeAuthenticatedRequestPrincipal(made, principal);
  return made;
};
const authorOf = (options: {
  signedIn?: { id: string; display: string };
  caller?: Partial<StationControlCaller>;
  device?: { id: string; tiedTo?: string; askedForBy?: string };
  cameFrom?: string;
}) =>
  createRequestChangeAuthor({
    principalOf: () => ({
      kind: 'human',
      ...(options.signedIn ?? {
        id: 'human:local:operator',
        display: 'casey',
      }),
    }),
    resolveCaller: () => options.caller as StationControlCaller | undefined,
    deviceOf: () => options.device,
    cameFrom: () => options.cameFrom,
    startedMetadata: () => ({ agentSlug: 'scout' }),
    recordedOwner: () => 'human:deployment:maya',
  });

describe('who a request changes a Task as', () => {
  test('a person, by their sign-in, without their login as a name', () => {
    expect(authorOf({})(request(OPERATOR))).toEqual({
      kind: 'person',
      person: { id: 'human:local:operator' },
    });
    expect(
      authorOf({
        signedIn: { id: 'human:deployment:maya', display: 'Maya Lind' },
      })(request(OPERATOR)),
    ).toEqual({
      kind: 'person',
      person: { id: 'human:deployment:maya', name: 'Maya Lind' },
    });
  });

  test('an agent, by its own Session, with its owner and whom it acts for', () => {
    expect(
      authorOf({
        caller: {
          sessionId: 'session-1',
          assurance: 'bound',
          principal: {
            id: 'human:deployment:maya',
          } as StationControlCaller['principal'],
        },
      })(request(INTERNAL)),
    ).toEqual({
      kind: 'agent',
      agent: 'scout',
      sessionId: 'session-1',
      owner: { id: 'human:deployment:maya' },
      actingFor: { id: 'human:deployment:maya' },
    });
  });

  test('a device without a person says who asked for it, and one with a person is theirs', () => {
    const device = 'human:device:phone';
    const asked = 'human:tailscale-serve:maya@example.test';
    expect(
      authorOf({
        signedIn: { id: device, display: 'Phone' },
        device: { id: device, askedForBy: asked },
      })(request(OPERATOR)),
    ).toEqual({ kind: 'person', person: { id: device, askedForBy: asked } });
    const owner = 'human:local:operator';
    expect(
      authorOf({ device: { id: device, tiedTo: owner, askedForBy: asked } })(
        request(OPERATOR),
      ),
    ).toEqual({ kind: 'person', person: { id: owner, device } });
  });

  test('a guest who signs in on the owner’s device does not get it', () => {
    const guest = 'human:deployment:tom';
    expect(
      authorOf({
        signedIn: { id: guest, display: 'Tom' },
        device: {
          id: 'human:device:phone',
          tiedTo: 'human:local:operator',
          askedForBy: 'human:tailscale-serve:maya@example.test',
        },
      })(request(OPERATOR)),
    ).toEqual({ kind: 'person', person: { id: guest, name: 'Tom' } });
  });

  test('a person comes from the device they used, also a guest on somebody else’s; an agent from none', () => {
    const guest = { id: 'human:deployment:tom', display: 'Tom' };
    const phone = { id: 'human:device:phone', tiedTo: 'human:local:operator' };
    expect(
      authorOf({ signedIn: guest, device: phone, cameFrom: 'phone' })(
        request(OPERATOR),
      ),
    ).toEqual({
      kind: 'person',
      // Theirs is it not: `person` doesn't name it.
      person: { id: guest.id, name: 'Tom' },
      cameFrom: 'phone',
    });
    for (const author of [
      authorOf({
        cameFrom: 'phone',
        caller: { sessionId: 'session-1', assurance: 'bound' },
      })(request(INTERNAL)),
      authorOf({ cameFrom: 'phone' })(request(INTERNAL)),
    ])
      expect(author).not.toHaveProperty('cameFrom');
  });

  test('a credential that may have been copied names no person it acts for, and says so', () => {
    expect(
      authorOf({
        caller: { sessionId: 'session-1', assurance: 'bearer-exposed' },
      })(request(INTERNAL)),
    ).toMatchObject({ kind: 'agent', unverified: true });
    expect(
      authorOf({
        caller: {
          sessionId: 'session-1',
          assurance: 'bearer-exposed',
          principal: {
            id: 'human:deployment:maya',
          } as StationControlCaller['principal'],
        },
      })(request(INTERNAL)),
    ).not.toHaveProperty('actingFor');
  });

  test('an agent Station cannot tell apart is nobody, never the owner', () => {
    expect(authorOf({})(request(INTERNAL))).toEqual({
      kind: 'not_recorded',
      reason: 'unidentified_agent',
    });
  });
});

describe('the device a sign-in names', () => {
  const devices = [
    { id: 'phone', kind: 'device' as const },
    { id: 'members-laptop', kind: 'device' as const },
    { id: 'other-station', kind: 'delegation' as const },
    {
      id: 'token',
      kind: 'device' as const,
      credentialKind: 'personal-token' as const,
    },
  ];
  const by = (
    signIn: Partial<RuntimeAuthenticatedRequestPrincipal>,
  ): RuntimeAuthenticatedRequestPrincipal => ({
    kind: 'credential',
    credential: 'secret',
    authority: 'device-credential',
    source: 'bearer',
    ...signIn,
  });
  test.each([
    ["the owner's phone", by({ deviceId: 'phone' }), 'phone'],
    [
      "a member's own laptop",
      by({ deviceId: 'members-laptop' }),
      'members-laptop',
    ],
    [
      'a passkey session, by the device it was made on',
      by({
        authority: 'operator-session',
        operatorSession: {
          sessionId: 'session',
          passkeyId: 'passkey',
          boundDeviceId: 'phone',
          expiresAt: 1,
          idleExpiresAt: 1,
          isCurrent: () => true,
        },
      }),
      'phone',
    ],
    ['another Station', by({ deviceId: 'other-station' }), undefined],
    ['a program with a token', by({ deviceId: 'token' }), undefined],
    ['a device whose record is gone', by({ deviceId: 'gone' }), undefined],
    ['the credential of the computer itself', OPERATOR, undefined],
    ['Station itself', INTERNAL, undefined],
    ['nobody', undefined, undefined],
  ])('%s', (_, signedIn, expected) => {
    expect(pairedDeviceOf(signedIn, devices)).toBe(expected);
  });
});

describe('the device of a change goes with the record of the device', () => {
  const makeTempDir = trackTempDirs();
  /** A Station with a change from each of its devices. */
  const station = async (names: string[], newHome = true) => {
    const home = makeTempDir('station-change-devices-');
    mkdirSync(join(home, 'security'), { recursive: true });
    const start = (isNew = false) =>
      new DevicePairingService({
        homeDir: home,
        environmentId: 'change-devices',
        newHome: isNew,
      });
    const db = new DatabaseSync(':memory:');
    db.exec(RECORDED_CHANGES_MIGRATION);
    const record = createSqliteRecordedChangesStore(db);
    const graph = new TaskGraphService(home, {
      resolveProjectWorkspace: () => home,
      recordedChanges: { store: record, stationId: () => 'station-1' },
    });
    const pairing = start(newHome);
    const devices: string[] = [];
    for (const deviceName of names) {
      const offer = pairing.createOffer({
        endpoint: 'https://station.example.test',
        scope: 'orchestration:read',
      });
      const asked = pairing.requestPairing({
        requesterPosition: 'unproven',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName,
        source: 'pairing-code',
      });
      pairing.confirmRequest(
        asked.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: asked.matchNumber, mayDeny: true },
      );
      const { device } = pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: asked.requestId,
      });
      devices.push(device.id);
      await graph
        .by({
          kind: 'person',
          person: { id: 'human:local:operator' },
          cameFrom: device.id,
        })
        .createTask({ projectId: 'harbor', title: deviceName });
    }
    const list = join(home, 'security', 'paired-devices.json');
    return {
      devices,
      record,
      start,
      pairing,
      loseList: () => renameSync(list, `${list}.backup`),
      restoreList: () => renameSync(`${list}.backup`, list),
      named: () =>
        db
          .prepare('SELECT device_id FROM recorded_change_devices ORDER BY seq')
          .all()
          .map((row) => (row as { device_id: string }).device_id),
    };
  };
  const deleteRecord = (pairing: DevicePairingService, id: string) => {
    pairing.revokeDevice(id, 'operator-credential');
    pairing.removeRevokedDevice(id, 'operator-credential');
  };

  test('a lost list of devices takes nothing away, and it can come back', async () => {
    const at = await station(['Phone', 'Tablet']);
    const [phone, tablet] = at.devices;
    expect(at.named()).toEqual([phone, tablet]);

    at.loseList();
    const without = at.start();
    expect(without.listDevices(), 'control: the list is lost').toEqual([]);
    forgetDeletedDevices(at.record, without);
    expect(at.named()).toEqual([phone, tablet]);

    at.restoreList();
    const back = at.start();
    expect(back.listDevices()).toHaveLength(2);
    forgetDeletedDevices(at.record, back);
    expect(at.named()).toEqual([phone, tablet]);

    // Taken away, but still in the list: the changes keep its name.
    back.revokeDevice(phone!, 'operator-credential');
    forgetDeletedDevices(at.record, back);
    expect(at.named()).toEqual([phone, tablet]);
    back.removeRevokedDevice(phone!, 'operator-credential');
    forgetDeletedDevices(at.record, back, phone);
    expect(at.named()).toEqual([tablet]);
  });

  test('the last device goes too, also when a list was lost before', async () => {
    const at = await station(['Phone'], false);
    expect(at.pairing.earlierDevicesKnown(), 'control: one was lost').toBe(
      false,
    );
    deleteRecord(at.pairing, at.devices[0]!);
    expect(at.pairing.listDevices()).toEqual([]);
    forgetDeletedDevices(at.record, at.pairing, at.devices[0]);
    expect(at.named()).toEqual([]);
  });

  test('a start finishes a deletion that was cut off, of the last device too', async () => {
    const at = await station(['Phone', 'Tablet']);
    const [phone, tablet] = at.devices;
    deleteRecord(at.pairing, phone!);
    forgetDeletedDevices(at.record, at.start());
    expect(at.named()).toEqual([tablet]);
    deleteRecord(at.pairing, tablet!);
    forgetDeletedDevices(at.record, at.start());
    expect(at.named()).toEqual([]);
  });
});
