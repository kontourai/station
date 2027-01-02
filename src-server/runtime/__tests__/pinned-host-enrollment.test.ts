// @vitest-environment node
/**
 * #6019: the pinned local listener and host enrollment, end to end. The real
 * enrollment routes and authentication middleware are served by the real API
 * server provider, with the pinned TLS listener beside the plain one, and
 * the real Node client talks to both over real sockets.
 */
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import {
  connect as connectTcp,
  createServer as createTcpServer,
  type Server,
} from 'node:net';
import { dirname, join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import {
  PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH,
  PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
} from '@kontourai/station-contracts/environment-security';
import {
  hostEnrollmentRequestsDirectory,
  hostTlsEndpointPath,
} from '@kontourai/station-shared/host-enrollment';
import {
  enrollWithPinnedHost,
  type PinnedHost,
  PinnedHostError,
  pinnedHostRequest,
  requestPinnedBrowserSignIn,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import {
  assertWindowsPathsTrusted,
  runWindowsTrustCommand,
} from '@kontourai/station-shared/windows-path-trust';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  PINNED_HOST_PROBE_PATH,
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  hostIdentityPaths,
  loadOrCreateHostIdentity,
} from '../../security/host-identity.js';
import {
  findUnclassifiedRuntimeHttpRoutes,
  requiredExternalSurfaceCapability,
} from '../../security/pairing-route-scopes.js';
import { privateLanInterfaces } from '../../services/connections/lan-listener.js';
import { PinnedHostListener } from '../../services/connections/pinned-host-listener.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';

const PROBE_PATH = PINNED_HOST_PROBE_PATH;
const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startStation(
  options: {
    homeDir?: string;
    privateConnection?: boolean;
    onProbe?: (request: Request) => void | Promise<void>;
  } = {},
) {
  const station = await startPinnedHostStation({
    homeDir: options.homeDir ?? makeTempDir('station-pinned-host-'),
    ...(options.privateConnection === undefined
      ? {}
      : { privateConnection: options.privateConnection }),
    ...(options.onProbe ? { onProbe: options.onProbe } : {}),
  });
  cleanups.push(() => station.stop());
  return station;
}

type Station = PinnedHostStation;

function enroll(
  station: Station,
  overrides: Partial<Parameters<typeof enrollWithPinnedHost>[0]> = {},
) {
  return enrollWithPinnedHost({
    home: station.homeDir,
    purpose: 'desktop',
    clientId: randomUUID(),
    deviceName: 'Station app',
    ...overrides,
  });
}

async function probe(host: PinnedHost, credential: string) {
  const response = await pinnedHostRequest(host, {
    method: 'GET',
    path: PROBE_PATH,
    headers: { authorization: `Bearer ${credential}` },
  });
  return {
    status: response.status,
    body: response.status === 200 ? JSON.parse(response.body.toString()) : null,
  };
}

/** A browser on the Station's own origin redeeming a sign-in link. */
function redeem(station: Station, token: string) {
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

async function failure(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof PinnedHostError) return error.state;
    throw error;
  }
  throw new Error('expected a refusal');
}

async function listen(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        (
          server as { closeAllConnections?: () => void }
        ).closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
}

describe('#6019 pinned local listener', () => {
  test('a client that proves access to the home is issued a credential that works only over the pinned connection', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    expect(host.tlsPort).toBe(station.pinned.port());
    expect(host.pin).toBe(station.pinned.pin());

    const enrolled = await enroll(station);

    expect(enrolled.pin).toBe(host.pin);
    expect(enrolled.device.name).toBe('Station app');
    expect(await probe(host, enrolled.credential)).toEqual({
      status: 200,
      body: {
        mintKind: 'desktop-host',
        locality: 'home-possession',
        localOperator: true,
        // Deciding for the person takes a device proof as well
        // (pinned-host-device-proof.test.ts).
        mayApprove: false,
      },
    });
    // The same bearer, replayed to the genuine Station's plain listener.
    const replayed = await fetch(`${station.plain}${PROBE_PATH}`, {
      headers: { authorization: `Bearer ${enrolled.credential}` },
    });
    expect(replayed.status).toBe(401);
    // It is in the Devices list, where it can be revoked.
    expect(
      station.security.devicePairing
        .listDevices()
        .some((device) => device.id === enrolled.device.id),
    ).toBe(true);
    expect(station.audit.at(-1)).toMatchObject({
      event: 'station.host_enrollment.issued',
      purpose: 'desktop',
      deviceId: enrolled.device.id,
    });
    expect(station.issued).toEqual([
      {
        purpose: 'desktop',
        deviceId: enrolled.device.id,
        deviceName: 'Station app',
      },
    ]);
    // No request file is left behind.
    expect(
      readdirSync(hostEnrollmentRequestsDirectory(station.homeDir)),
    ).toEqual([]);
  });

  test('the CLI kind is a local operator that may not approve for the person', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);

    const enrolled = await enroll(station, {
      purpose: 'cli',
      deviceName: 'Station CLI',
    });

    expect((await probe(host, enrolled.credential)).body).toEqual({
      mintKind: 'cli-host',
      locality: 'home-possession',
      localOperator: true,
      mayApprove: false,
    });
  });

  test('the registry stays readable to an earlier Station, which can never match the credential', async () => {
    const station = await startStation();
    const enrolled = await enroll(station);
    const securityDir = join(station.homeDir, 'security');

    const registry = JSON.parse(
      readFileSync(join(securityDir, 'paired-devices.json'), 'utf8'),
    ) as { devices: Array<Record<string, unknown>> };
    const record = registry.devices.find(
      (device) => device.id === enrolled.device.id,
    );
    // An ordinary record: no key or kind an earlier reader would refuse.
    expect(record).toBeDefined();
    expect(Object.keys(record ?? {})).not.toEqual(
      expect.arrayContaining(['mintKind']),
    );
    expect(record).not.toHaveProperty('hostEnrollment');
    expect(record).not.toHaveProperty('locality');
    // An earlier Station hashes the bearer the ordinary way.
    expect(record?.credentialHash).not.toBe(
      createHash('sha256').update(enrolled.credential).digest('base64url'),
    );
    expect(
      JSON.parse(
        readFileSync(join(securityDir, 'host-enrolled-devices.json'), 'utf8'),
      ),
    ).toEqual({
      schemaVersion: 1,
      devices: {
        [enrolled.device.id]: {
          mintKind: 'desktop-host',
          pin: enrolled.pin,
          deviceKey: expect.stringMatching(/^[A-Za-z0-9_-]{87}$/),
        },
      },
    });

    // A restart reads both files back into the same device.
    await station.stop();
    const restarted = await startStation({ homeDir: station.homeDir });
    expect(
      (await probe(resolvePinnedHost(station.homeDir), enrolled.credential))
        .status,
    ).toBe(200);

    // Without its binding the record authenticates nowhere.
    await restarted.stop();
    rmSync(join(securityDir, 'host-enrolled-devices.json'));
    const withoutBinding = await startStation({ homeDir: station.homeDir });
    expect(
      (await probe(resolvePinnedHost(station.homeDir), enrolled.credential))
        .status,
    ).toBe(401);
    expect(
      (
        await fetch(`${withoutBinding.plain}${PROBE_PATH}`, {
          headers: { authorization: `Bearer ${enrolled.credential}` },
        })
      ).status,
    ).toBe(401);
  });

  test('enrollment is refused on the plain listener, whatever the request proves', async () => {
    const station = await startStation();
    const response = await fetch(
      `${station.plain}${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'pinned_listener_required',
    });
    const complete = await fetch(
      `${station.plain}${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/${'0'.repeat(64)}/complete`,
      { method: 'POST', body: '{}' },
    );
    expect(complete.status).toBe(403);
  });

  test('a request carrying any credential, or arriving through a proxy, is refused before it is read', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    const post = (headers: Record<string, string>) =>
      pinnedHostRequest(host, {
        method: 'POST',
        path: PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
        headers: { 'content-type': 'application/json', ...headers },
        body: '{}',
      });

    const credentialed: Array<Record<string, string>> = [
      { authorization: `Bearer ${enrolled.credential}` },
      { cookie: `station-device=${enrolled.credential}` },
    ];
    for (const headers of credentialed) {
      const response = await post(headers);
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect(JSON.parse(response.body.toString())).toEqual({
        error: 'credential_not_allowed',
      });
    }
    // A browser page: the security boundary refuses its origin first.
    const fromPage = await post({ origin: 'https://station.example.test' });
    expect(fromPage.status).toBe(403);
    expect(JSON.parse(fromPage.body.toString())).toEqual({
      error: { code: 'origin_forbidden' },
    });
    const forwarded: Array<Record<string, string>> = [
      { 'x-forwarded-for': '203.0.113.7' },
      { forwarded: 'for=203.0.113.7' },
      { 'tailscale-user-login': 'someone@example.test' },
      // Station's own per-boot token: an agent's tool call carries it.
      {
        [INTERNAL_API_TOKEN_HEADER]: getInternalApiToken(),
        [INTERNAL_PROXY_CALLER_HEADER]: 'local',
      },
    ];
    for (const headers of forwarded) {
      const response = await post(headers);
      expect(response.status, JSON.stringify(headers)).toBe(400);
      expect(JSON.parse(response.body.toString())).toEqual({
        error: { code: 'direct_connection_required' },
      });
    }
    // A well-formed empty request reaches the route and is merely invalid.
    expect((await post({})).status).toBe(400);
    expect(station.audit.at(-1)).toMatchObject({
      event: 'station.host_enrollment.refused',
      reason: 'invalid_request',
    });
  });

  test('a host-enrolled credential presented as a browser session is refused', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);

    const response = await pinnedHostRequest(host, {
      method: 'GET',
      path: PROBE_PATH,
      headers: { cookie: `station-device=${enrolled.credential}` },
    });

    expect(response.status).toBe(401);
  });

  test('a client id belongs to its device key: the same key replaces, another key is refused', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const clientId = randomUUID();
    const first = await enroll(station, { clientId });

    const again = await enroll(station, {
      clientId,
      deviceKey: first.deviceKey,
    });
    expect((await probe(host, first.credential)).status).toBe(401);
    expect((await probe(host, again.credential)).status).toBe(200);

    expect(
      await failure(() =>
        enroll(station, {
          clientId,
          deviceKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
            .privateKey,
        }),
      ),
    ).toBe('enrollment-refused');
    expect((await probe(host, again.credential)).status).toBe(200);
  });

  test('the API docs link has a slot of its own: neither browser link spends the other, and neither issues a credential (#1259)', async () => {
    const station = await startStation();
    const launcher = await requestPinnedBrowserSignIn({
      home: station.homeDir,
      deviceName: 'Station app',
    });
    const apiDocs = await requestPinnedBrowserSignIn({
      home: station.homeDir,
      deviceName: 'Station app',
      purpose: 'api-docs',
    });

    expect(apiDocs.token).not.toBe(launcher.token);
    expect(station.uiBootstrap.get('launcher')).toBe(launcher.token);
    expect(station.uiBootstrap.get('api-docs')).toBe(apiDocs.token);
    // Minting enrolled nothing: no device, no host credential.
    expect(station.security.devicePairing.listDevices()).toEqual([]);
    expect(station.issued).toEqual([]);
    expect(station.audit.map((record) => record.purpose)).toEqual([
      'browser',
      'api-docs',
    ]);
    // Each is redeemed once on the ordinary sign-in route, for an ordinary
    // HttpOnly browser session.
    for (const token of [launcher.token, apiDocs.token]) {
      const redeemed = await redeem(station, token);
      expect(redeemed.status).toBe(200);
      expect(await redeemed.json()).not.toHaveProperty('credential');
      const cookie = redeemed.headers.get('set-cookie') ?? '';
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      const session = /=([^;]+)/.exec(cookie)?.[1];
      expect(station.security.credentialMintKind(session!)).toBe(
        'ui-bootstrap',
      );
      expect((await redeem(station, token)).status).toBe(403);
    }
    expect(station.issued).toEqual([]);
  });

  // The app checks both before it believes the port, and refuses otherwise.
  test.runIf(process.platform === 'win32')(
    'the published port and its folder belong to this user alone on Windows',
    async () => {
      const station = await startStation();
      const path = hostTlsEndpointPath(station.homeDir);
      assertWindowsPathsTrusted(runWindowsTrustCommand, [
        { kind: 'directory', path: dirname(path) },
        { kind: 'file', path },
      ]);
    },
    120_000,
  );

  /** The listener alone, over a stand-in that can be made to fail. */
  async function failingListener(homeDir: string) {
    const state = { broken: true, preview: true, time: Date.now() };
    const listen = vi.fn(
      (server: Server, address: { port: number; host: string }) =>
        state.broken
          ? Promise.reject(new Error('the stand-in fails'))
          : new Promise((resolve) =>
              server.listen(address, () => resolve(null)),
            ),
    );
    const pinned = new PinnedHostListener({
      homeDir,
      intervalMs: 5,
      retryAfterFailureMs: 60_000,
      now: () => state.time,
    });
    cleanups.push(() => pinned.detach());
    pinned.setSwitch(() => state.preview);
    await pinned.attach({
      fetch: () => new Response(null),
      configure: () => {},
      listen,
    });
    return { state, listen, pinned };
  }

  test('waits after a failed start instead of trying at every check', async () => {
    const { state, listen, pinned } = await failingListener(
      makeTempDir('station-pinned-host-'),
    );
    expect(pinned.lastFailure()).toBe('the stand-in fails');
    // Many checks later, still the one try.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await pinned.reconcile();
    expect(listen).toHaveBeenCalledTimes(1);

    // Choosing the private connection anew does not wait.
    state.preview = false;
    await pinned.reconcile();
    state.preview = true;
    await pinned.reconcile();
    expect(listen).toHaveBeenCalledTimes(2);

    state.broken = false;
    await pinned.reconcile();
    expect(listen).toHaveBeenCalledTimes(2);
    state.time += 60_000;
    await pinned.reconcile();
    expect(listen).toHaveBeenCalledTimes(3);
    expect(pinned.port()).toBeGreaterThan(0);
    expect(pinned.lastFailure()).toBeUndefined();
  });

  test('turning the private connection off closes the listener and refuses enrollment; turning it on brings both back', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);

    await station.setPrivateConnection(false);

    expect(existsSync(hostTlsEndpointPath(station.homeDir))).toBe(false);
    expect(await failure(() => probe(host, enrolled.credential))).toBe(
      'unreachable',
    );
    expect(() => resolvePinnedHost(station.homeDir)).toThrowError(
      PinnedHostError,
    );

    await station.setPrivateConnection(true);

    const reopened = resolvePinnedHost(station.homeDir, enrolled.pin);
    expect((await probe(reopened, enrolled.credential)).status).toBe(200);
  });

  test('a Station that never had the private connection on creates no key and binds no listener', async () => {
    const station = await startStation({ privateConnection: false });

    expect(station.pinned.port()).toBeUndefined();
    expect(existsSync(hostIdentityPaths(station.homeDir).keyPath)).toBe(false);
    expect(existsSync(hostTlsEndpointPath(station.homeDir))).toBe(false);
    expect(await failure(async () => resolvePinnedHost(station.homeDir))).toBe(
      'host-too-old',
    );
  });

  test('a credential is bound to the identity it was issued under', async () => {
    const station = await startStation();
    const enrolled = await enroll(station);
    await station.stop();
    // The home's key is replaced: a new identity.
    rmSync(hostIdentityPaths(station.homeDir).keyPath);
    rmSync(hostIdentityPaths(station.homeDir).certificatePath);
    await startStation({ homeDir: station.homeDir });

    // The client refuses the home before it connects...
    expect(
      await failure(async () =>
        resolvePinnedHost(station.homeDir, enrolled.pin),
      ),
    ).toBe('identity-changed');
    // ...and the host refuses the old credential if it is presented anyway.
    const underNewIdentity = resolvePinnedHost(station.homeDir);
    expect(underNewIdentity.pin).not.toBe(enrolled.pin);
    expect((await probe(underNewIdentity, enrolled.credential)).status).toBe(
      401,
    );
  });
});

describe('#6019 the enrollment routes in the capability table', () => {
  test('both routes are classified public and nothing beside them is', () => {
    const id = 'a'.repeat(64);
    const capability = (path: string) =>
      requiredExternalSurfaceCapability('http', 'POST', path)?.capability;

    expect(capability(PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH)).toBe('public');
    expect(
      capability(`${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/${id}/complete`),
    ).toBe('public');
    // As Hono registers it: what the startup guard reads.
    expect(
      findUnclassifiedRuntimeHttpRoutes([
        { method: 'POST', path: PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH },
        {
          method: 'POST',
          path: `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/:id/complete`,
        },
      ]),
    ).toEqual([]);
    for (const path of [
      `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/${id}`,
      `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/${id}/other`,
      `${PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH}/${id}/complete/more`,
    ]) {
      expect(capability(path), path).toBeUndefined();
    }
    expect(
      requiredExternalSurfaceCapability(
        'http',
        'GET',
        PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH,
      ),
    ).toBeUndefined();
  });
});

describe('#6019 what a pinned request leaves behind', () => {
  test('a listener opened while a pinned request is handled does not accept the credential', async () => {
    // What turning on the Wi-Fi listener from the Station app does: a plain
    // server is created and bound inside the request that asked for it.
    let credential = '';
    let side: { origin: string; server: Server } | undefined;
    let station: Station | undefined;
    const openSideListener = async () => {
      if (side || !station) return;
      const pairing = station.security.devicePairing;
      const server = createHttpServer((_incoming, response) =>
        response.end(String(pairing.verifyCredential(credential))),
      );
      await listen(server, 0);
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      side = { origin: `http://127.0.0.1:${port}`, server };
    };
    station = await startStation({ onProbe: openSideListener });
    const host = resolvePinnedHost(station.homeDir);
    credential = (await enroll(station)).credential;

    expect((await probe(host, credential)).status).toBe(200);

    expect(side).toBeDefined();
    // The pinned request is over. Its listener is an ordinary one.
    const origin = side?.origin ?? '';
    await expect
      .poll(async () => (await fetch(origin)).text(), { timeout: 2000 })
      .toBe('false');
    expect(await (await fetch(origin)).text()).toBe('false');
    // The pinned listener itself still accepts it.
    expect((await probe(host, credential)).status).toBe(200);
  });

  test('a pinned request’s principal can be checked again from elsewhere, until it is revoked', async () => {
    let captured: Request | undefined;
    const station = await startStation({
      onProbe: (request) => {
        captured = request;
      },
    });
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    expect((await probe(host, enrolled.credential)).status).toBe(200);
    const pinnedRequest = captured as Request;

    // From the test's own context, after the response was sent: what a
    // stream does when another request causes an event for it.
    expect(station.isCurrent(pinnedRequest)).toBe(true);

    station.security.devicePairing.revokeDevice(
      enrolled.device.id,
      'operator-credential',
    );
    expect(station.isCurrent(pinnedRequest)).toBe(false);
    expect((await probe(host, enrolled.credential)).status).toBe(401);
  });
});

describe('#6019 something else on the Station’s port', () => {
  test('a TLS listener with another key receives no request', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    await station.stop();

    const impostorIdentity = loadOrCreateHostIdentity(
      makeTempDir('station-pinned-host-impostor-'),
    ).issueListenerCertificate();
    const requests: string[] = [];
    const impostor = createHttpsServer(
      { key: impostorIdentity.key, cert: impostorIdentity.cert },
      (incoming, response) => {
        requests.push(
          `${incoming.method} ${incoming.url} ${incoming.headers.authorization ?? ''}`,
        );
        response.end('{}');
      },
    );
    await listen(impostor, host.tlsPort);

    expect(await failure(() => probe(host, enrolled.credential))).toBe(
      'identity-mismatch',
    );
    expect(requests).toEqual([]);
  });

  test('a plain listener receives a TLS hello and nothing of the request', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    await station.stop();

    const received: Buffer[] = [];
    const impostor = createTcpServer((socket) => {
      socket.on('data', (chunk) => received.push(Buffer.from(chunk)));
      socket.on('error', () => undefined);
      // Answer as an HTTP server would.
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}');
    });
    await listen(impostor, host.tlsPort);

    expect(await failure(() => probe(host, enrolled.credential))).toBe(
      'identity-mismatch',
    );
    const bytes = Buffer.concat(received).toString('latin1');
    expect(bytes).not.toContain(enrolled.credential);
    expect(bytes).not.toContain('Authorization');
    expect(bytes).not.toContain('authorization');
    expect(bytes).not.toContain(PROBE_PATH);
  });

  test('an HTTP server that redirects is not followed', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    await station.stop();

    const requests: string[] = [];
    const impostor = createHttpServer((incoming, response) => {
      requests.push(incoming.url ?? '');
      response.writeHead(307, { location: 'http://127.0.0.1:9/' }).end();
    });
    await listen(impostor, host.tlsPort);

    expect(await failure(() => probe(host, enrolled.credential))).toBe(
      'identity-mismatch',
    );
    expect(requests).toEqual([]);
  });

  test('nothing on the port is unreachable, not a reason to try another way', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);
    await station.stop();

    expect(await failure(() => probe(host, enrolled.credential))).toBe(
      'unreachable',
    );
  });
});

describe('#6019 the listener’s TLS', () => {
  test('never resumes a session: every connection is a full handshake', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const connectOnce = (session?: Buffer) =>
      new Promise<{ reused: boolean; session?: Buffer; protocol: string }>(
        (resolve, reject) => {
          let offered: Buffer | undefined;
          const socket = tlsConnect({
            host: '127.0.0.1',
            port: host.tlsPort,
            ca: [host.certificatePem],
            ...(session ? { session } : {}),
          });
          socket.on('session', (next) => {
            offered = next;
          });
          socket.on('error', reject);
          socket.on('secureConnect', () => {
            const protocol = socket.getProtocol() ?? '';
            const reused = socket.isSessionReused();
            // Leave time for any ticket the server would send.
            setTimeout(() => {
              socket.destroy();
              resolve({ reused, session: offered, protocol });
            }, 100);
          });
        },
      );

    const first = await connectOnce();
    expect(first.protocol).toBe('TLSv1.3');
    expect(first.reused).toBe(false);
    // Whether or not the server offered one, a second connection that
    // presents it is not resumed.
    const second = await connectOnce(first.session);
    expect(second.reused).toBe(false);
  });

  test('refuses TLS 1.2', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);

    const error = await new Promise<Error | undefined>((resolve) => {
      const socket = tlsConnect({
        host: '127.0.0.1',
        port: host.tlsPort,
        ca: [host.certificatePem],
        maxVersion: 'TLSv1.2',
      });
      socket.on('secureConnect', () => {
        socket.destroy();
        resolve(undefined);
      });
      socket.on('error', resolve);
    });

    expect(error).toBeInstanceOf(Error);
  });

  test('does not answer on this computer’s network address', async () => {
    const address = privateLanInterfaces()[0]?.address;
    expect(
      address,
      'a private IPv4 interface is required for this bind proof',
    ).toBeDefined();
    const station = await startStation();
    const port = station.pinned.port() as number;

    const outcome = await new Promise<string>((resolve) => {
      const socket = connectTcp({ host: address as string, port });
      socket.setTimeout(2000, () => {
        socket.destroy();
        resolve('timeout');
      });
      socket.on('connect', () => {
        socket.destroy();
        resolve('connected');
      });
      socket.on('error', (error: NodeJS.ErrnoException) =>
        resolve(error.code ?? 'error'),
      );
    });

    expect(outcome).not.toBe('connected');
  });
});
