// @vitest-environment node
/**
 * #6019: the Station app rotates its own credential, and revokes its own
 * record, over the pinned listener with a device proof. The production
 * authentication boundary, rotation route and device revocation route are
 * served by the real API server provider; every request crosses a real
 * socket.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  HOST_DEVICE_PROOF_HEADER,
  HOST_DEVICE_PROOF_NONCE_PATH,
  signHostDeviceProof,
} from '@kontourai/station-shared/host-device-proof';
import {
  enrollWithPinnedHost,
  type HostEnrollmentResult,
  type PinnedHost,
  pinnedHostRequest,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import { afterEach, describe, expect, test } from 'vitest';
import {
  PINNED_HOST_PROBE_PATH,
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { HOST_CREDENTIAL_ROTATION_PATH } from '../routes/local-host-authority-routes.js';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startStation(): Promise<PinnedHostStation> {
  const station = await startPinnedHostStation({
    homeDir: makeTempDir('station-pinned-rotate-'),
  });
  cleanups.push(() => station.stop());
  return station;
}

const enroll = (
  station: PinnedHostStation,
  purpose: 'desktop' | 'cli' = 'desktop',
) =>
  enrollWithPinnedHost({
    home: station.homeDir,
    purpose,
    clientId: randomUUID(),
    deviceName: purpose === 'desktop' ? 'Station app' : 'station CLI',
  });

/** A request as `credential`, signed by the enrolled key unless `proof` is false. */
async function send(
  host: PinnedHost,
  enrolled: HostEnrollmentResult,
  request: { method: string; path: string; body?: string },
  options: { credential?: string; proof?: false } = {},
) {
  const credential = options.credential ?? enrolled.credential;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credential}`,
  };
  if (request.body !== undefined) headers['content-type'] = 'application/json';
  if (options.proof !== false) {
    const issued = await pinnedHostRequest(host, {
      method: 'POST',
      path: HOST_DEVICE_PROOF_NONCE_PATH,
      headers: { authorization: `Bearer ${credential}` },
    });
    expect(issued.status).toBe(200);
    headers[HOST_DEVICE_PROOF_HEADER] = signHostDeviceProof(
      {
        pin: enrolled.pin,
        deviceId: enrolled.device.id,
        method: request.method,
        target: request.path,
        nonce: JSON.parse(issued.body.toString()).nonce,
        body: Buffer.from(request.body ?? ''),
      },
      enrolled.deviceKey,
    );
  }
  const response = await pinnedHostRequest(host, {
    method: request.method,
    path: request.path,
    headers,
    ...(request.body !== undefined ? { body: request.body } : {}),
  });
  const text = response.body.toString();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function probe(host: PinnedHost, credential: string) {
  const response = await pinnedHostRequest(host, {
    method: 'GET',
    path: PINNED_HOST_PROBE_PATH,
    headers: { authorization: `Bearer ${credential}` },
  });
  return response.status;
}

const rotate = (next: string) => ({
  method: 'POST',
  path: HOST_CREDENTIAL_ROTATION_PATH,
  body: JSON.stringify({ credential: next }),
});
const fresh = () => randomBytes(32).toString('base64url');

describe('#6019 rotating the Station app’s credential', () => {
  test('a signed rotation keeps the old credential until the new one is used, and a retry changes nothing', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    const next = fresh();

    const rotated = await send(host, enrolled, rotate(next));
    expect(rotated).toEqual({
      status: 200,
      body: {
        deviceId: enrolled.device.id,
        previousValidUntil: expect.any(Number),
      },
    });
    const until = rotated.body.previousValidUntil as number;
    expect(until - Date.now()).toBeGreaterThan(4 * 60 * 1000);
    expect(until - Date.now()).toBeLessThanOrEqual(5 * 60 * 1000);

    // Before the new one is used, a retry with the old one answers the same.
    expect(await send(host, enrolled, rotate(next))).toEqual(rotated);
    expect(await probe(host, enrolled.credential)).toBe(200);
    // The first use of the new one ends the old one.
    expect(await probe(host, next)).toBe(200);
    expect(await probe(host, enrolled.credential)).toBe(401);
    // Recovery after a crash: the pending value, already current, retried.
    expect(
      await send(host, enrolled, rotate(next), { credential: next }),
    ).toEqual(rotated);
    expect(await probe(host, enrolled.credential)).toBe(401);
    // The device is the same record: same id, still one device.
    expect(
      station.security.devicePairing
        .listDevices()
        .filter((device) => device.revokedAt === null)
        .map((device) => device.id),
    ).toEqual([enrolled.device.id]);
  });

  test('is refused without a proof, for another value during the overlap, for the CLI and for a malformed body', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    const cli = await enroll(station, 'cli');

    expect(
      (await send(host, enrolled, rotate(fresh()), { proof: false })).status,
    ).toBe(403);
    expect(
      (await send(host, cli, rotate(fresh()), { proof: false })).status,
    ).toBe(403);
    expect(
      await send(host, enrolled, {
        method: 'POST',
        path: HOST_CREDENTIAL_ROTATION_PATH,
        body: JSON.stringify({ credential: fresh(), extra: true }),
      }),
    ).toEqual({ status: 400, body: { error: 'invalid_request' } });
    expect(await send(host, enrolled, rotate('short'))).toEqual({
      status: 400,
      body: { error: 'invalid_request' },
    });

    expect((await send(host, enrolled, rotate(fresh()))).status).toBe(200);
    expect(await send(host, enrolled, rotate(fresh()))).toEqual({
      status: 409,
      body: { error: 'rotation_pending' },
    });
    // Nothing was ever reachable on the plain listener.
    const plain = await fetch(
      `${station.plain}${HOST_CREDENTIAL_ROTATION_PATH}`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${enrolled.credential}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ credential: fresh() }),
      },
    );
    expect(plain.status).toBe(401);
  });
});

describe('#6019 the Station app revokes its own record', () => {
  const revoke = (deviceId: string) => ({
    method: 'DELETE',
    path: `/api/pairing/devices/${deviceId}`,
  });

  test('only its own, only with a proof', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    const other = await enroll(station);
    const active = (deviceId: string) =>
      station.security.devicePairing
        .listDevices()
        .find((device) => device.id === deviceId)?.revokedAt === null;

    expect(
      (
        await send(host, enrolled, revoke(enrolled.device.id), {
          proof: false,
        })
      ).status,
    ).toBe(403);
    expect(active(enrolled.device.id)).toBe(true);
    // Another device, even with a proof: no authority over it.
    expect((await send(host, enrolled, revoke(other.device.id))).status).toBe(
      401,
    );
    expect(active(other.device.id)).toBe(true);

    const revoked = await send(host, enrolled, revoke(enrolled.device.id));
    expect(revoked).toEqual({
      status: 200,
      body: expect.objectContaining({
        id: enrolled.device.id,
        revokedAt: expect.any(Number),
      }),
    });
    expect(await probe(host, enrolled.credential)).toBe(401);
    expect(active(other.device.id)).toBe(true);
    expect(await probe(host, other.credential)).toBe(200);
  });
});
