// @vitest-environment node
/**
 * #6019: device proofs for the Station app's privileged requests, and the
 * cutover from the per-boot secret. The production authentication boundary,
 * enrollment, nonce and cutover routes and the per-boot secret's exchanges
 * are served by the real API server provider, with the pinned TLS listener
 * beside the plain one; every request below crosses a real socket.
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH,
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
} from '@kontourai/station-contracts/environment-security';
import {
  HOST_DEVICE_PROOF_HEADER,
  HOST_DEVICE_PROOF_NONCE_PATH,
} from '@kontourai/station-shared/host-device-proof';
import {
  enrollWithPinnedHost,
  type HostEnrollmentResult,
  pinnedHostRequest,
  requestPinnedBrowserSignIn,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import { afterEach, describe, expect, test } from 'vitest';
import { appRequest, nonce } from '../../__test-utils__/pinned-host-request.js';
import {
  PINNED_HOST_PROBE_PATH,
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { LOCAL_HOST_CUTOVER_PATH } from '../routes/local-host-authority-routes.js';
import { pairingLoginAuthority } from '../routes/pairing-decision-authority.js';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startStation(
  options: {
    homeDir?: string;
    privateConnection?: boolean;
    onProbe?: (request: Request) => void;
  } = {},
): Promise<PinnedHostStation> {
  const station = await startPinnedHostStation({
    homeDir: options.homeDir ?? makeTempDir('station-pinned-proof-'),
    localGrant: true,
    ...(options.privateConnection === undefined
      ? {}
      : { privateConnection: options.privateConnection }),
    ...(options.onProbe ? { onProbe: options.onProbe } : {}),
  });
  cleanups.push(() => station.stop());
  return station;
}

function enrollDesktop(station: PinnedHostStation) {
  return enrollWithPinnedHost({
    home: station.homeDir,
    purpose: 'desktop',
    clientId: randomUUID(),
    deviceName: 'Station app',
  });
}

const operatorCredential = (station: PinnedHostStation): string =>
  JSON.parse(
    readFileSync(join(station.homeDir, 'security', 'environment.json'), 'utf8'),
  ).credential;

const secretPath = (station: PinnedHostStation) =>
  join(station.homeDir, 'runtime', 'local-grant.secret');

async function plainProbe(station: PinnedHostStation, credential: string) {
  const response = await fetch(`${station.plain}${PINNED_HOST_PROBE_PATH}`, {
    headers: { authorization: `Bearer ${credential}` },
  });
  return response.status;
}

/** A device minted through the per-boot secret, as the old app and CLI did. */
async function legacyCredential(station: PinnedHostStation): Promise<string> {
  const response = await fetch(
    `${station.plain}${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        secret: readFileSync(secretPath(station), 'utf8'),
        deviceName: 'Older Station app',
      }),
    },
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { credential: string }).credential;
}

async function redeem(station: PinnedHostStation, token: string) {
  return fetch(`${station.plain}${PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: station.plain,
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify({ token }),
  });
}

/**
 * A cutover refuses browser sessions minted at or before its millisecond;
 * one minted after it must not share that millisecond.
 */
async function afterCutover(station: PinnedHostStation): Promise<void> {
  const cutoverAt = station.security.devicePairing.legacyAccessRetiredAt()!;
  while (Date.now() <= cutoverAt) {
    // real-time: the cutover compares wall-clock milliseconds, so one must pass.
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/** A browser session from a pinned browser link. */
async function browserSession(station: PinnedHostStation): Promise<string> {
  const { token } = await requestPinnedBrowserSignIn({
    home: station.homeDir,
    deviceName: 'Browser',
  });
  const redeemed = await redeem(station, token);
  expect(redeemed.status).toBe(200);
  return /=([^;]+)/.exec(redeemed.headers.get('set-cookie') ?? '')![1]!;
}

describe('#6019 device proof for the Station app', () => {
  test('without a proof the app is a local operator that may not decide; with one it may', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);

    expect(
      await appRequest(
        host,
        enrolled,
        { method: 'GET', path: PINNED_HOST_PROBE_PATH },
        { proof: false },
      ),
    ).toEqual({
      status: 200,
      body: expect.objectContaining({
        mintKind: 'desktop-host',
        localOperator: true,
        mayApprove: false,
      }),
    });
    expect(
      await appRequest(host, enrolled, {
        method: 'GET',
        path: PINNED_HOST_PROBE_PATH,
      }),
    ).toEqual({
      status: 200,
      body: expect.objectContaining({ mayApprove: true }),
    });

    // The pairing family, where device access is decided, admits the app
    // only with a proof.
    expect(
      (
        await appRequest(
          host,
          enrolled,
          { method: 'GET', path: LOCAL_HOST_CUTOVER_PATH },
          { proof: false },
        )
      ).status,
    ).toBe(403);
    expect(
      await appRequest(host, enrolled, {
        method: 'GET',
        path: LOCAL_HOST_CUTOVER_PATH,
      }),
    ).toEqual({ status: 200, body: { cutOver: false, cutoverAt: null } });
  });

  test('the app reviews pending pairing requests with a proof, in place of the per-boot secret', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const pending = station.security.devicePairing.requestAccess({
      endpoint: station.plain,
      deviceName: 'Phone',
      requesterPosition: 'off-box',
    });
    const list = { method: 'GET', path: '/api/pairing/requests' };
    const deny = {
      method: 'DELETE',
      path: `/api/pairing/requests/${pending.requestId}`,
    };

    expect(
      (await appRequest(host, enrolled, list, { proof: false })).status,
    ).toBe(403);
    expect(
      (await appRequest(host, enrolled, deny, { proof: false })).status,
    ).toBe(403);
    const listed = await appRequest(host, enrolled, list);
    expect(listed.status).toBe(200);
    expect(listed.body.requests).toEqual([
      expect.objectContaining({
        requestId: pending.requestId,
        status: 'pending',
      }),
    ]);
    expect(await appRequest(host, enrolled, deny)).toEqual({
      status: 200,
      body: expect.objectContaining({
        requestId: pending.requestId,
        status: 'denied',
      }),
    });
  });

  test('a desktop bearer alone cannot answer the pairing login question', async () => {
    const decisions: Array<ReturnType<typeof pairingLoginAuthority>> = [];
    const station = await startStation({
      onProbe(request) {
        decisions.push(
          pairingLoginAuthority(request, station.security.devicePairing),
        );
      },
    });
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const probe = { method: 'GET', path: PINNED_HOST_PROBE_PATH };
    expect(
      (await appRequest(host, enrolled, probe, { proof: false })).status,
    ).toBe(200);
    expect((await appRequest(host, enrolled, probe)).status).toBe(200);
    expect(decisions).toEqual([
      undefined,
      { kind: 'owner', principalId: 'human:local:operator', desktop: true },
    ]);
  });

  test('buffered pairing confirmation requires a signed body and the matching number', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const pairing = station.security.devicePairing;
    const pending = pairing.requestAccess({
      endpoint: station.plain,
      deviceName: 'Phone',
      requesterPosition: 'off-box',
      source: 'tailnet',
      requester: {
        provider: 'tailscale-serve',
        login: 'collaborator@example.test',
      },
    });
    const confirm = {
      method: 'POST',
      path: `/api/pairing/requests/${pending.requestId}/confirm`,
      body: JSON.stringify({
        bindVerifiedIdentity: true,
        matchNumber: pending.matchNumber,
      }),
    };
    expect(
      await appRequest(host, enrolled, confirm, { proof: false }),
    ).toMatchObject({
      status: 403,
      body: { error: { code: 'insufficient_scope' } },
    });
    expect(
      await appRequest(host, enrolled, confirm, { signedBody: '{}' }),
    ).toEqual({
      status: 401,
      body: { error: { code: 'device_proof_invalid' } },
    });
    expect(
      await appRequest(host, enrolled, {
        ...confirm,
        body: JSON.stringify({ bindVerifiedIdentity: true }),
      }),
    ).toMatchObject({ status: 400, body: { error: 'match_number_required' } });
    expect(pairing.listRequests()).toContainEqual(
      expect.objectContaining({
        requestId: pending.requestId,
        status: 'pending',
      }),
    );

    expect(await appRequest(host, enrolled, confirm)).toMatchObject({
      status: 200,
      body: {
        requestId: pending.requestId,
        status: 'confirmed',
        personBindingApproved: true,
      },
    });
    const { device } = pairing.exchange({
      offerId: pending.offerId,
      proof: pending.proof,
      requestId: pending.requestId,
    });
    expect(device.principalBinding).toMatchObject({
      subject: 'collaborator@example.test',
      approvedBy: 'human:local:operator',
    });
  });

  test('the signed owner answer confirms without creating a person binding', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const pairing = station.security.devicePairing;
    const pending = pairing.requestAccess({
      endpoint: station.plain,
      deviceName: 'My phone',
      requesterPosition: 'off-box',
    });
    const result = await appRequest(host, enrolled, {
      method: 'POST',
      path: `/api/pairing/requests/${pending.requestId}/confirm`,
      body: JSON.stringify({
        bindVerifiedIdentity: false,
        matchNumber: pending.matchNumber,
      }),
    });
    expect(result).toMatchObject({
      status: 200,
      body: { requestId: pending.requestId, status: 'confirmed' },
    });
    expect(result.body).not.toHaveProperty('personBindingApproved');
    const { device } = pairing.exchange({
      offerId: pending.offerId,
      proof: pending.proof,
      requestId: pending.requestId,
    });
    expect(device.principalBinding).toBeUndefined();
  });

  test('the harness serves the production client-count summary from real presence', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const summary = async (credential: string) =>
      JSON.parse(
        (
          await pinnedHostRequest(host, {
            method: 'GET',
            path: '/api/client-presence/summary',
            headers: { authorization: `Bearer ${credential}` },
          })
        ).body.toString(),
      );
    const enrolled = await enrollDesktop(station);
    expect(await summary(enrolled.credential)).toEqual({
      connectedClients: 1,
      connectedDevices: 1,
      observedAt: expect.any(Number),
    });
    // A revoked device is no longer counted.
    station.security.devicePairing.revokeDevice(
      enrolled.device.id,
      'operator-credential',
    );
    const other = await enrollDesktop(station);
    expect(await summary(other.credential)).toEqual(
      expect.objectContaining({ connectedClients: 0, connectedDevices: 0 }),
    );
  });

  test('a proof that does not hold refuses the request', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const other = await enrollDesktop(station);
    const probe = { method: 'GET', path: PINNED_HOST_PROBE_PATH };
    const refused = {
      status: 401,
      body: { error: { code: 'device_proof_invalid' } },
    };

    // Another key.
    expect(
      await appRequest(host, enrolled, probe, {
        with: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey,
      }),
    ).toEqual(refused);
    // A nonce issued to another device.
    const othersNonce = (await nonce(host, other.credential)).body.nonce;
    expect(
      await appRequest(host, enrolled, probe, { nonce: othersNonce }),
    ).toEqual(refused);
    // Another path than the one sent.
    expect(
      await appRequest(host, enrolled, probe, {
        signedPath: LOCAL_HOST_CUTOVER_PATH,
      }),
    ).toEqual(refused);
    // Another body than the one sent.
    expect(
      await appRequest(
        host,
        enrolled,
        { method: 'POST', path: LOCAL_HOST_CUTOVER_PATH, body: '{}' },
        { signedBody: '{"x":1}' },
      ),
    ).toEqual(refused);
    // A nonce used once, then again.
    const once = (await nonce(host, enrolled.credential)).body.nonce;
    expect(
      (await appRequest(host, enrolled, probe, { nonce: once })).status,
    ).toBe(200);
    expect(await appRequest(host, enrolled, probe, { nonce: once })).toEqual(
      refused,
    );
    // A proof on the plain listener, even from the operator.
    const plain = await fetch(`${station.plain}${PINNED_HOST_PROBE_PATH}`, {
      headers: {
        authorization: `Bearer ${operatorCredential(station)}`,
        [HOST_DEVICE_PROOF_HEADER]: `v1.${'A'.repeat(43)}.${'A'.repeat(86)}`,
      },
    });
    expect(plain.status).toBe(401);
  });

  test('nonces are issued only to the Station app on the pinned listener, and bounded', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const cli = await enrollWithPinnedHost({
      home: station.homeDir,
      purpose: 'cli',
      clientId: randomUUID(),
      deviceName: 'station CLI',
    });

    expect((await nonce(host, cli.credential)).status).toBe(403);
    const plain = await fetch(
      `${station.plain}${HOST_DEVICE_PROOF_NONCE_PATH}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${operatorCredential(station)}` },
      },
    );
    expect(plain.status).toBe(403);
    for (let index = 0; index < 8; index += 1) {
      expect((await nonce(host, enrolled.credential)).status).toBe(200);
    }
    expect((await nonce(host, enrolled.credential)).status).toBe(429);
  });

  test('a restart of the pinned listener discards every nonce it issued', async () => {
    const station = await startStation();
    const enrolled = await enrollDesktop(station);
    const issued = (
      await nonce(resolvePinnedHost(station.homeDir), enrolled.credential)
    ).body.nonce;
    await station.setPrivateConnection(false);
    await station.setPrivateConnection(true);
    expect(
      await appRequest(
        resolvePinnedHost(station.homeDir),
        enrolled,
        { method: 'GET', path: PINNED_HOST_PROBE_PATH },
        { nonce: issued },
      ),
    ).toEqual({
      status: 401,
      body: { error: { code: 'device_proof_invalid' } },
    });
  });
});

describe('#6019 cutover from the per-boot secret', () => {
  test('only the operator or the app with a proof may take it, and only with the pinned listener up', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enrollDesktop(station);
    const post = { method: 'POST', path: LOCAL_HOST_CUTOVER_PATH, body: '{}' };

    expect(
      (await appRequest(host, enrolled, post, { proof: false })).status,
    ).toBe(403);
    const legacy = await legacyCredential(station);
    const byLegacy = await fetch(`${station.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${legacy}` },
    });
    expect(byLegacy.status).toBe(403);
    expect(station.security.devicePairing.legacyAccessRetired()).toBe(false);

    await station.setPrivateConnection(false);
    const offline = await fetch(`${station.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(station)}` },
    });
    expect(offline.status).toBe(409);
    await station.setPrivateConnection(true);

    const taken = await appRequest(
      resolvePinnedHost(station.homeDir),
      enrolled,
      post,
    );
    expect(taken).toEqual({
      status: 200,
      body: {
        cutoverAt: expect.any(Number),
        revokedDevices: 1,
        deniedRequests: 0,
      },
    });
    expect(station.cutoverAudit).toEqual([
      expect.objectContaining({ actor: 'desktop-host', revokedDevices: 1 }),
    ]);
  });

  test('retires the secret, its exchanges, its credentials, earlier browser sessions and unspent links; keeps everything else', async () => {
    let legacyRequest: Request | undefined;
    const station = await startStation({
      onProbe: (request) => {
        legacyRequest ??= request;
      },
    });
    const host = resolvePinnedHost(station.homeDir);
    const legacy = await legacyCredential(station);
    expect(await plainProbe(station, legacy)).toBe(200);
    const earlierBrowser = await browserSession(station);
    expect(await plainProbe(station, earlierBrowser)).toBe(200);
    const unspent = await requestPinnedBrowserSignIn({
      home: station.homeDir,
      deviceName: 'Browser',
    });
    const enrolled = await enrollDesktop(station);
    const pending = station.security.devicePairing.requestAccess({
      endpoint: station.plain,
      deviceName: 'Phone',
      requesterPosition: 'off-box',
    });
    const secret = readFileSync(secretPath(station), 'utf8');

    const cutover = await fetch(`${station.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(station)}` },
    });
    expect(cutover.status).toBe(200);
    expect(await cutover.json()).toEqual({
      cutoverAt: expect.any(Number),
      revokedDevices: 2,
      deniedRequests: 1,
    });

    const status = await fetch(`${station.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      headers: { authorization: `Bearer ${operatorCredential(station)}` },
    });
    expect(await status.json()).toEqual({
      cutOver: true,
      cutoverAt: station.security.devicePairing.legacyAccessRetiredAt(),
    });

    // The live principal of an earlier legacy request is refused at once.
    expect(station.isCurrent(legacyRequest!)).toBe(false);
    expect(await plainProbe(station, legacy)).toBe(401);
    expect(await plainProbe(station, earlierBrowser)).toBe(401);
    expect(existsSync(secretPath(station))).toBe(false);
    const exchange = await fetch(
      `${station.plain}${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, deviceName: 'Older Station app' }),
      },
    );
    // An older client is told why, and what to do.
    expect(exchange.status).toBe(410);
    expect(await exchange.json()).toEqual({
      error: 'local_access_retired',
      remedy: expect.stringContaining('Update'),
    });
    const mint = await fetch(
      `${station.plain}${PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret }),
      },
    );
    expect(mint.status).toBe(410);
    expect((await redeem(station, unspent.token)).status).toBe(403);
    expect(
      station.security.devicePairing
        .listRequests({ includeDenied: true })
        .find((request) => request.requestId === pending.requestId)?.status,
    ).toBe('denied');

    // What stays: the operator, the app, and a browser link minted now.
    await afterCutover(station);
    expect(await plainProbe(station, operatorCredential(station))).toBe(200);
    expect(
      (
        await appRequest(
          host,
          enrolled,
          { method: 'GET', path: PINNED_HOST_PROBE_PATH },
          { proof: false },
        )
      ).status,
    ).toBe(200);
    expect(await plainProbe(station, await browserSession(station))).toBe(200);

    // Taking it again changes nothing, and leaves a request made since alone.
    const later = station.security.devicePairing.requestAccess({
      endpoint: station.plain,
      deviceName: 'Tablet',
      requesterPosition: 'off-box',
    });
    const again = await fetch(`${station.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(station)}` },
    });
    expect(await again.json()).toEqual({
      cutoverAt: station.security.devicePairing.legacyAccessRetiredAt(),
      revokedDevices: 0,
      deniedRequests: 0,
    });
    expect(
      station.security.devicePairing
        .listRequests()
        .find((request) => request.requestId === later.requestId)?.status,
    ).toBe('pending');
  });

  test('retires every link and the secret in memory even when the file cannot be removed', async () => {
    const station = await startStation();
    const secret = readFileSync(secretPath(station), 'utf8');
    const unspent = await requestPinnedBrowserSignIn({
      home: station.homeDir,
      deviceName: 'Browser',
    });
    // Something removal refuses: a directory that is not empty.
    rmSync(secretPath(station));
    mkdirSync(secretPath(station));
    writeFileSync(join(secretPath(station), 'held'), '');

    const cutover = await fetch(`${station.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(station)}` },
    });
    expect(cutover.status).toBe(200);
    expect(station.warnings).toEqual([
      'Could not remove the retired per-boot secret file',
    ]);
    expect((await redeem(station, unspent.token)).status).toBe(403);
    const exchange = await fetch(
      `${station.plain}${PUBLIC_DEVICE_PAIRING_LOCAL_GRANT_PATH}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, deviceName: 'Older Station app' }),
      },
    );
    expect(exchange.status).toBe(410);
  });

  test('holds after a restart with the private connection off and a registry restored from before it', async () => {
    const homeDir = makeTempDir('station-pinned-cutover-');
    const first = await startStation({ homeDir });
    const legacy = await legacyCredential(first);
    const registry = join(homeDir, 'security', 'paired-devices.json');
    const backup = join(homeDir, 'paired-devices.before-cutover.json');
    copyFileSync(registry, backup);
    const cutover = await fetch(`${first.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(first)}` },
    });
    expect(cutover.status).toBe(200);
    await first.stop();

    copyFileSync(backup, registry);
    chmodSync(registry, 0o600);
    const second = await startStation({ homeDir, privateConnection: false });
    expect(await plainProbe(second, legacy)).toBe(401);
    expect(existsSync(secretPath(second))).toBe(false);
    expect(second.security.devicePairing.legacyAccessRetired()).toBe(true);
  });

  test.skipIf(process.platform === 'win32')(
    'a cutover that cannot be recorded changes nothing, also after a restart',
    async () => {
      const homeDir = makeTempDir('station-pinned-cutover-');
      const first = await startStation({ homeDir });
      const legacy = await legacyCredential(first);
      const browser = await browserSession(first);
      const enrolled = await enrollDesktop(first);
      const take = () =>
        fetch(`${first.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${operatorCredential(first)}` },
        });
      // The record is a new file, which a read-only directory refuses.
      const security = join(homeDir, 'security');
      chmodSync(security, 0o500);
      try {
        const failed = await take();
        expect(failed.status).toBe(503);
        expect(await failed.json()).toEqual({ error: 'cutover_unavailable' });
      } finally {
        chmodSync(security, 0o700);
      }
      expect(first.cutoverAudit).toEqual([]);
      expect(existsSync(secretPath(first))).toBe(true);
      expect(await plainProbe(first, legacy)).toBe(200);
      expect(await plainProbe(first, browser)).toBe(200);
      expect(await plainProbe(first, await legacyCredential(first))).toBe(200);
      await first.stop();

      const second = await startStation({ homeDir });
      expect(second.security.devicePairing.legacyAccessRetired()).toBe(false);
      expect(await plainProbe(second, legacy)).toBe(200);
      expect(await plainProbe(second, browser)).toBe(200);
      expect(
        (
          await appRequest(
            resolvePinnedHost(homeDir),
            enrolled,
            { method: 'GET', path: PINNED_HOST_PROBE_PATH },
            { proof: false },
          )
        ).status,
      ).toBe(200);
    },
  );

  test('a cutover interrupted after its record is written locks out only the old sign-ins', async () => {
    const homeDir = makeTempDir('station-pinned-cutover-');
    const first = await startStation({ homeDir });
    const legacy = await legacyCredential(first);
    const enrolled = await enrollDesktop(first);
    const registry = join(homeDir, 'security', 'paired-devices.json');
    const before = join(homeDir, 'paired-devices.before-cutover.json');
    copyFileSync(registry, before);
    // The device registry cannot be replaced: a directory that is not empty.
    rmSync(registry);
    mkdirSync(registry);
    writeFileSync(join(registry, 'held'), '');
    const cutover = await fetch(`${first.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(first)}` },
    });
    expect(cutover.status).toBe(200);
    expect(await plainProbe(first, legacy)).toBe(401);
    rmSync(registry, { recursive: true });
    copyFileSync(before, registry);
    chmodSync(registry, 0o600);
    await first.stop();

    // On disk: the record, and a registry that never heard of the cutover.
    const second = await startStation({ homeDir });
    expect(await plainProbe(second, legacy)).toBe(401);
    expect(await plainProbe(second, operatorCredential(second))).toBe(200);
    const probe = { method: 'GET', path: PINNED_HOST_PROBE_PATH };
    const reach = async (app: HostEnrollmentResult) =>
      (
        await appRequest(resolvePinnedHost(homeDir), app, probe, {
          proof: false,
        })
      ).status;
    expect(await reach(enrolled)).toBe(200);
    // The ways back in: an updated app enrolls, and a new browser link works.
    expect(await reach(await enrollDesktop(second))).toBe(200);
    await afterCutover(second);
    expect(await plainProbe(second, await browserSession(second))).toBe(200);
    // Taking it again finishes the interrupted revocation.
    const again = await fetch(`${second.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(second)}` },
    });
    expect(await again.json()).toMatchObject({ revokedDevices: 1 });
  });

  test('an unreadable record refuses every earlier browser session, and taking the cutover again repairs it', async () => {
    const homeDir = makeTempDir('station-pinned-cutover-');
    const first = await startStation({ homeDir });
    const earlierBrowser = await browserSession(first);
    await first.stop();
    writeFileSync(
      join(homeDir, 'security', 'local-host-cutover.json'),
      'not json',
      {
        mode: 0o600,
      },
    );

    const second = await startStation({ homeDir });
    expect(await plainProbe(second, earlierBrowser)).toBe(401);
    // Reported as a cutover of unknown time, never as an internal sentinel.
    const status = await fetch(`${second.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      headers: { authorization: `Bearer ${operatorCredential(second)}` },
    });
    expect(await status.json()).toEqual({ cutOver: true, cutoverAt: null });
    // Until repaired, no browser session is accepted.
    const blocked = await browserSession(second);
    expect(await plainProbe(second, blocked)).toBe(401);
    const repaired = await fetch(`${second.plain}${LOCAL_HOST_CUTOVER_PATH}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${operatorCredential(second)}` },
    });
    expect(repaired.status).toBe(200);
    await afterCutover(second);
    expect(await plainProbe(second, earlierBrowser)).toBe(401);
    expect(await plainProbe(second, await browserSession(second))).toBe(200);
  });
});
