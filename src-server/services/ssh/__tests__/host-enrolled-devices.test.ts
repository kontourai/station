// @vitest-environment node
/**
 * #6019: what the pairing store does with a device issued by host
 * enrollment, below every route and listener.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { runInPinnedHostScope } from '../../../security/pinned-host-scope.js';
import {
  DevicePairingError,
  DevicePairingService,
} from '../device-pairing-service.js';
import {
  HOST_ENROLLED_DEVICES_FILE,
  HOST_ENROLLED_IDLE_EXPIRY_MS,
} from '../host-enrolled-devices.js';

const ENVIRONMENT_ID = 'env-host-enrolled';
const PIN = 'p'.repeat(43);
const OTHER_PIN = 'q'.repeat(43);
const DEVICE_KEY = 'k'.repeat(87);
const DAY_MS = 24 * 60 * 60 * 1000;
const makeTempDir = trackTempDirs();

function start(homeDir: string, clock: { now: number }) {
  mkdirSync(join(homeDir, 'security'), { recursive: true, mode: 0o700 });
  return new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
    now: () => clock.now,
  });
}

function mint(
  pairing: DevicePairingService,
  overrides: {
    clientInstanceId?: string;
    mintKind?: 'desktop-host' | 'cli-host';
    deviceKey?: string;
    pin?: string;
  } = {},
) {
  return pairing.mintDeviceSession({
    endpoint: 'https://127.0.0.1:41000',
    deviceName: 'Station app',
    clientInstanceId: overrides.clientInstanceId ?? randomUUID(),
    locality: 'home-possession',
    mintKind: overrides.mintKind ?? 'desktop-host',
    hostEnrollment: {
      pin: overrides.pin ?? PIN,
      deviceKey: overrides.deviceKey ?? DEVICE_KEY,
    },
  });
}

describe('host-enrolled devices in the pairing store', () => {
  test('every lookup sees the credential inside the pinned scope and none outside it', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-enrolled-'), clock);
    const { credential, device } = mint(pairing);
    const inScope = <T>(run: () => T) => runInPinnedHostScope(PIN, run);

    expect(inScope(() => pairing.verifyCredential(credential))).toBe(true);
    expect(inScope(() => pairing.identifyDevice(credential))?.id).toBe(
      device.id,
    );
    expect(inScope(() => pairing.credentialMintKind(credential))).toBe(
      'desktop-host',
    );
    expect(inScope(() => pairing.credentialLocality(credential))).toBe(
      'home-possession',
    );
    // The bearer alone carries no desktop authority: that is bound to a
    // request with a device proof (pinned-host-device-proof.test.ts).
    expect(
      inScope(() => pairing.isLocalGrantMintedCredential(credential)),
    ).toBe(false);
    expect(inScope(() => pairing.hostEnrollmentFor(credential))).toEqual({
      deviceId: device.id,
      mintKind: 'desktop-host',
      pin: PIN,
      deviceKey: expect.any(String),
    });
    expect(pairing.hostEnrollmentFor(credential)).toBeUndefined();
    expect(inScope(() => pairing.recordCredentialActivity(credential))).toBe(
      true,
    );

    // The plain listener, the terminal, voice and consent listeners and
    // anything started at boot all run here.
    expect(pairing.verifyCredential(credential)).toBe(false);
    expect(pairing.identifyDevice(credential)).toBeNull();
    expect(pairing.credentialMintKind(credential)).toBeUndefined();
    expect(pairing.credentialLocality(credential)).toBeUndefined();
    expect(pairing.isLocalGrantMintedCredential(credential)).toBe(false);
    expect(pairing.recordCredentialActivity(credential)).toBe(false);
    // A pinned listener under another identity is no better.
    expect(
      runInPinnedHostScope(OTHER_PIN, () =>
        pairing.verifyCredential(credential),
      ),
    ).toBe(false);
    // The Devices list is not a lookup by credential: it still shows it.
    expect(pairing.listDevices().map((listed) => listed.id)).toContain(
      device.id,
    );
  });

  test('the CLI kind is never the desktop operator', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-enrolled-'), clock);
    const { credential } = mint(pairing, { mintKind: 'cli-host' });

    runInPinnedHostScope(PIN, () => {
      expect(pairing.credentialMintKind(credential)).toBe('cli-host');
      expect(pairing.credentialLocality(credential)).toBe('home-possession');
      expect(pairing.isLocalGrantMintedCredential(credential)).toBe(false);
    });
  });

  test('a credential unused for 90 days stops authenticating; each use restarts the count', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-enrolled-'), clock);
    const { credential } = mint(pairing);
    const verify = () =>
      runInPinnedHostScope(PIN, () => pairing.verifyCredential(credential));

    clock.now += HOST_ENROLLED_IDLE_EXPIRY_MS - DAY_MS;
    expect(verify()).toBe(true);
    // That use counted: another 89 days is still inside the limit.
    clock.now += HOST_ENROLLED_IDLE_EXPIRY_MS - DAY_MS;
    expect(verify()).toBe(true);

    clock.now += HOST_ENROLLED_IDLE_EXPIRY_MS + 1;
    expect(verify()).toBe(false);
  });

  test('the registry holds an ordinary record and the binding is read back after a restart', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const homeDir = makeTempDir('station-host-enrolled-');
    const { credential, device } = mint(start(homeDir, clock));

    const stored = (
      JSON.parse(
        readFileSync(join(homeDir, 'security', 'paired-devices.json'), 'utf8'),
      ) as { devices: Array<Record<string, unknown>> }
    ).devices.find((record) => record.id === device.id);
    expect(stored).not.toHaveProperty('mintKind');
    expect(stored).not.toHaveProperty('locality');
    expect(stored).not.toHaveProperty('hostEnrollment');
    expect(stored?.credentialHash).not.toBe(
      createHash('sha256').update(credential).digest('base64url'),
    );

    const restarted = start(homeDir, clock);
    expect(
      runInPinnedHostScope(PIN, () => restarted.credentialMintKind(credential)),
    ).toBe('desktop-host');
    expect(restarted.verifyCredential(credential)).toBe(false);
  });

  test('a record whose binding is lost or damaged authenticates nowhere', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    for (const damage of ['{"schemaVersion":1,"devices":{}}', 'not json']) {
      const homeDir = makeTempDir('station-host-enrolled-');
      const { credential, device } = mint(start(homeDir, clock));
      writeFileSync(
        join(homeDir, 'security', HOST_ENROLLED_DEVICES_FILE),
        damage,
        { mode: 0o600 },
      );

      const restarted = start(homeDir, clock);

      expect(
        runInPinnedHostScope(PIN, () => restarted.verifyCredential(credential)),
      ).toBe(false);
      expect(restarted.verifyCredential(credential)).toBe(false);
      // Still listed, so the person can remove it.
      expect(restarted.listDevices().map((listed) => listed.id)).toContain(
        device.id,
      );
    }
  });

  test('a binding cannot attach itself to a device the registry issued another way', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const homeDir = makeTempDir('station-host-enrolled-');
    const pairing = start(homeDir, clock);
    const ordinary = pairing.mintDeviceSession({
      endpoint: 'http://127.0.0.1:41000',
      deviceName: 'Station app',
      clientInstanceId: randomUUID(),
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    });
    writeFileSync(
      join(homeDir, 'security', HOST_ENROLLED_DEVICES_FILE),
      JSON.stringify({
        schemaVersion: 1,
        devices: {
          [ordinary.device.id]: {
            mintKind: 'desktop-host',
            pin: PIN,
            deviceKey: DEVICE_KEY,
          },
        },
      }),
      { mode: 0o600 },
    );

    const restarted = start(homeDir, clock);

    // The record keeps the kind it was issued with, inside and outside.
    expect(restarted.credentialMintKind(ordinary.credential)).toBe(
      'ui-bootstrap',
    );
    expect(
      runInPinnedHostScope(PIN, () =>
        restarted.credentialMintKind(ordinary.credential),
      ),
    ).toBe('ui-bootstrap');
  });

  test('a client id keeps its device key: the same key replaces, another is refused', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-enrolled-'), clock);
    const clientInstanceId = randomUUID();
    const first = mint(pairing, { clientInstanceId });

    expect(() =>
      mint(pairing, { clientInstanceId, deviceKey: 'z'.repeat(87) }),
    ).toThrowError(DevicePairingError);
    runInPinnedHostScope(PIN, () => {
      expect(pairing.verifyCredential(first.credential)).toBe(true);
    });

    const second = mint(pairing, { clientInstanceId });
    runInPinnedHostScope(PIN, () => {
      expect(pairing.verifyCredential(first.credential)).toBe(false);
      expect(pairing.verifyCredential(second.credential)).toBe(true);
    });
  });

  test('no string hashes to the stored value, so a record read as ordinary matches nothing', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const homeDir = makeTempDir('station-host-enrolled-');
    const { credential, device } = mint(start(homeDir, clock));
    const stored = (
      JSON.parse(
        readFileSync(join(homeDir, 'security', 'paired-devices.json'), 'utf8'),
      ) as { devices: Array<Record<string, unknown>> }
    ).devices.find((record) => record.id === device.id);
    // What a prefixed hash would have allowed: presenting the prefix and
    // the credential as one string to a reader that hashes it plainly.
    const prefixed = [
      `station-host-enrolled-credential/v1\n${credential}`,
      `station-host-enrolled-credential/v1${credential}`,
    ];
    for (const candidate of prefixed) {
      expect(stored?.credentialHash).not.toBe(
        createHash('sha256').update(candidate).digest('base64url'),
      );
    }

    // This Station, with the binding lost, reads the record as ordinary.
    rmSync(join(homeDir, 'security', HOST_ENROLLED_DEVICES_FILE));
    const restarted = start(homeDir, clock);
    for (const candidate of [credential, ...prefixed]) {
      expect(restarted.verifyCredential(candidate)).toBe(false);
      expect(
        runInPinnedHostScope(PIN, () => restarted.verifyCredential(candidate)),
      ).toBe(false);
    }
  });

  test('a host-enrolled device is never given a second, ordinary credential', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-enrolled-'), clock);
    const { credential, device } = mint(pairing);

    expect(() =>
      runInPinnedHostScope(PIN, () =>
        pairing.issueRelayCredentialAlias(credential, device.id),
      ),
    ).toThrowError(DevicePairingError);
    expect(() =>
      pairing.issueRelayCredentialAlias(credential, device.id),
    ).toThrowError(DevicePairingError);
  });

  test('a revoked device keeps its registry record and loses its binding', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const homeDir = makeTempDir('station-host-enrolled-');
    const pairing = start(homeDir, clock);
    const kept = mint(pairing);
    const revoked = mint(pairing);

    pairing.revokeDevice(revoked.device.id, 'operator-credential');

    const bindings = JSON.parse(
      readFileSync(
        join(homeDir, 'security', HOST_ENROLLED_DEVICES_FILE),
        'utf8',
      ),
    ) as { devices: Record<string, unknown> };
    expect(Object.keys(bindings.devices)).toEqual([kept.device.id]);
    const registry = JSON.parse(
      readFileSync(join(homeDir, 'security', 'paired-devices.json'), 'utf8'),
    ) as { devices: Array<Record<string, unknown>> };
    const record = registry.devices.find(
      (item) => item.id === revoked.device.id,
    );
    // Still an ordinary record an earlier Station can read.
    expect(record).not.toHaveProperty('mintKind');
    expect(record?.revokedAt).toEqual(expect.any(Number));
    expect(
      runInPinnedHostScope(PIN, () =>
        start(homeDir, clock).verifyCredential(revoked.credential),
      ),
    ).toBe(false);
  });

  test('refuses a host-enrolled kind without its binding, and a binding without the kind', () => {
    const clock = { now: Date.parse('2026-12-18T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-enrolled-'), clock);
    const base = {
      endpoint: 'https://127.0.0.1:41000',
      deviceName: 'Station app',
      clientInstanceId: randomUUID(),
      locality: 'home-possession' as const,
    };

    expect(() =>
      pairing.mintDeviceSession({ ...base, mintKind: 'desktop-host' }),
    ).toThrowError(DevicePairingError);
    expect(() =>
      pairing.mintDeviceSession({
        ...base,
        mintKind: 'local-grant',
        hostEnrollment: { pin: PIN, deviceKey: DEVICE_KEY },
      }),
    ).toThrowError(DevicePairingError);
    expect(() =>
      pairing.mintDeviceSession({
        endpoint: base.endpoint,
        deviceName: base.deviceName,
        clientInstanceId: base.clientInstanceId,
        mintKind: 'desktop-host',
        hostEnrollment: { pin: PIN, deviceKey: DEVICE_KEY },
      }),
    ).toThrowError(DevicePairingError);
  });
});

describe('#6019 rotating a host-enrolled credential', () => {
  const fresh = () => randomBytesBase64url();
  function randomBytesBase64url(): string {
    return createHash('sha256').update(randomUUID()).digest('base64url');
  }

  test('the replaced credential works until the new one is used, then never again', () => {
    const clock = { now: Date.parse('2026-12-20T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-rotate-'), clock);
    const { credential: old, device } = mint(pairing);
    const next = fresh();
    const inScope = <T>(run: () => T) => runInPinnedHostScope(PIN, run);

    const rotated = inScope(() =>
      pairing.rotateHostEnrolledCredential(old, next),
    );
    expect(rotated).toEqual({
      deviceId: device.id,
      previousValidUntil: clock.now + 5 * 60 * 1000,
    });
    expect(inScope(() => pairing.recordCredentialActivity(old))).toBe(true);
    expect(inScope(() => pairing.recordCredentialActivity(next))).toBe(true);
    // The first use of the new one closed the overlap.
    expect(inScope(() => pairing.verifyCredential(old))).toBe(false);
    // A retry with the current value answers the same and revives nothing.
    expect(
      inScope(() => pairing.rotateHostEnrolledCredential(next, next)),
    ).toEqual(rotated);
    expect(inScope(() => pairing.verifyCredential(old))).toBe(false);
    // Still only on the pinned listener, under its pin.
    expect(pairing.verifyCredential(next)).toBe(false);
  });

  test('the overlap ends after five minutes and a retry with the old credential does not reopen it', () => {
    const clock = { now: Date.parse('2026-12-20T12:00:00Z') };
    const homeDir = makeTempDir('station-host-rotate-');
    const pairing = start(homeDir, clock);
    const { credential: old } = mint(pairing);
    const next = fresh();
    const inScope = <T>(run: () => T) => runInPinnedHostScope(PIN, run);
    const rotated = inScope(() =>
      pairing.rotateHostEnrolledCredential(old, next),
    );
    // A retry within the overlap, with the old credential, changes nothing.
    clock.now += 60_000;
    expect(
      inScope(() => pairing.rotateHostEnrolledCredential(old, next)),
    ).toEqual(rotated);
    // Another value while the overlap is open is refused.
    expect(() =>
      inScope(() => pairing.rotateHostEnrolledCredential(old, fresh())),
    ).toThrowError(expect.objectContaining({ code: 'rotation_pending' }));
    // It survives a restart.
    const restarted = start(homeDir, clock);
    expect(inScope(() => restarted.verifyCredential(old))).toBe(true);

    clock.now = rotated.previousValidUntil;
    expect(inScope(() => restarted.verifyCredential(old))).toBe(false);
    expect(() =>
      inScope(() => restarted.rotateHostEnrolledCredential(old, next)),
    ).toThrow(DevicePairingError);
    expect(inScope(() => restarted.verifyCredential(next))).toBe(true);
    expect(
      inScope(() => restarted.rotateHostEnrolledCredential(next, next)),
    ).toEqual(rotated);
  });

  test('a value already held is refused, and the CLI kind cannot rotate here', () => {
    const clock = { now: Date.parse('2026-12-20T12:00:00Z') };
    const pairing = start(makeTempDir('station-host-rotate-'), clock);
    const first = mint(pairing);
    const second = mint(pairing);
    const cli = mint(pairing, { mintKind: 'cli-host' });
    const inScope = <T>(run: () => T) => runInPinnedHostScope(PIN, run);

    expect(() =>
      inScope(() =>
        pairing.rotateHostEnrolledCredential(
          first.credential,
          second.credential,
        ),
      ),
    ).toThrowError(expect.objectContaining({ code: 'credential_unavailable' }));
    expect(() =>
      inScope(() =>
        pairing.rotateHostEnrolledCredential(cli.credential, fresh()),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid_request' }));
    expect(() =>
      inScope(() =>
        pairing.rotateHostEnrolledCredential(first.credential, 'short'),
      ),
    ).toThrowError(expect.objectContaining({ code: 'invalid_request' }));
  });
});
