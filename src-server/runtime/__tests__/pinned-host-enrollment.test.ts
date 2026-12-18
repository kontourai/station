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
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { PUBLIC_HOST_ENROLLMENT_REQUESTS_PATH } from '@kontourai/station-contracts/environment-security';
import {
  hostEnrollmentRequestsDirectory,
  hostTlsEndpointPath,
} from '@kontourai/station-shared/host-enrollment';
import {
  enrollWithPinnedHost,
  type PinnedHost,
  PinnedHostError,
  pinnedHostRequest,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import type { ServerProviderDeps } from '@voltagent/core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import {
  hostIdentityPaths,
  loadOrCreateHostIdentity,
} from '../../security/host-identity.js';
import {
  getRuntimeAuthenticatedRequestPrincipal,
  isBoundLocalGrantMintedOperator,
  isBoundRuntimeLocalOperator,
} from '../../security/runtime-request-security.js';
import { privateLanInterfaces } from '../../services/connections/lan-listener.js';
import { PinnedHostListener } from '../../services/connections/pinned-host-listener.js';
import type { EventBus } from '../../services/orchestration/event-bus.js';
import { EnvironmentSecurityService } from '../../services/ssh/environment-security-service.js';
import {
  getInternalApiToken,
  INTERNAL_API_TOKEN_HEADER,
  INTERNAL_PROXY_CALLER_HEADER,
} from '../../utils/internal-api-token.js';
import type { Logger } from '../../utils/logger.js';
import { configureRuntimeHttp } from '../bootstrap/runtime-http.js';
import { DIRECT_LISTENER_LINK } from '../bootstrap/supervisor-link.js';
import { stationHonoServer } from '../frameworks/voltagent-hono-runtime.js';
import {
  configureHostEnrollmentRoutes,
  type HostEnrollmentAuditRecord,
} from '../routes/host-enrollment-routes.js';
import { configureRuntimePublicRoutes } from '../routes/runtime-routes.js';

const PROBE_PATH = '/api/auth/status';
const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const logger: Logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn().mockReturnThis(),
  setLevel: vi.fn(),
  getLevel: vi.fn(() => 'info' as const),
};

async function startStation(
  options: { homeDir?: string; preview?: boolean } = {},
) {
  const homeDir = options.homeDir ?? makeTempDir('station-pinned-host-');
  const security = new EnvironmentSecurityService({ homeDir });
  await security.initialize();
  const state = { preview: options.preview ?? true };
  const audit: HostEnrollmentAuditRecord[] = [];
  const issued: Array<{ purpose: string; deviceName: string }> = [];
  const pinned = new PinnedHostListener({ homeDir, intervalMs: 20 });
  pinned.setPreview(() => state.preview);
  const provider = stationHonoServer(
    {
      port: 0,
      hostname: '127.0.0.1',
      enableWebSocket: false,
      configureFullApp: ({ app }) => {
        configureRuntimePublicRoutes(app as never, security);
        configureHostEnrollmentRoutes(app as never, {
          pairing: security.devicePairing,
          listener: () => pinned,
          audit: (record) => audit.push(record),
          issued: (event) => issued.push(event),
        });
        configureRuntimeHttp({
          app: app as never,
          logger,
          eventBus: { emit: vi.fn() } as unknown as EventBus,
          security: {
            verifyCredential: (credential, request) =>
              request
                ? security.authorizeCredential(credential, request)
                : security.verifyCredential(credential),
            recognizeCredential: (credential) =>
              security.verifyCredential(credential),
            resolveGrantedScope: (credential) =>
              security.resolveGrantedScope(credential),
            resolveCredentialAuthority: (credential) =>
              security.devicePairing.identifyDevice(credential)
                ? 'device-credential'
                : undefined,
            resolveCredentialDeviceId: (credential) =>
              security.identifyDevice(credential)?.id,
            resolveCredentialLocality: (credential) =>
              security.credentialLocality(credential),
            resolveCredentialMintKind: (credential) =>
              security.credentialMintKind(credential),
            allowedOrigins: [],
          },
        });
        // What the middleware decided about the caller.
        (app as unknown as { get: (...args: unknown[]) => void }).get(
          PROBE_PATH,
          (c: { req: { raw: Request }; json: (body: unknown) => Response }) => {
            const principal = getRuntimeAuthenticatedRequestPrincipal(
              c.req.raw,
            );
            return c.json({
              mintKind: principal?.mintKind ?? null,
              locality: principal?.locality ?? null,
              localOperator: isBoundRuntimeLocalOperator(c.req.raw),
              mayApprove: isBoundLocalGrantMintedOperator(c.req.raw),
            });
          },
        );
      },
    } as Parameters<typeof stationHonoServer>[0],
    () => DIRECT_LISTENER_LINK,
    undefined,
    undefined,
    pinned,
  )({} as ServerProviderDeps);
  cleanups.push(() => provider.stop());
  const { port } = await provider.start();
  return {
    homeDir,
    security,
    pinned,
    audit,
    issued,
    plain: `http://127.0.0.1:${port}`,
    setPreview: async (enabled: boolean) => {
      state.preview = enabled;
      await pinned.reconcile();
    },
    stop: () => provider.stop(),
  };
}

type Station = Awaited<ReturnType<typeof startStation>>;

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
        mayApprove: true,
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
      { origin: 'https://station.example.test' },
    ];
    for (const headers of credentialed) {
      const response = await post(headers);
      expect(response.status, JSON.stringify(headers)).toBe(403);
      expect(JSON.parse(response.body.toString())).toEqual({
        error: 'credential_not_allowed',
      });
    }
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

  test('turning the preview off closes the listener and refuses enrollment; turning it on brings both back', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const enrolled = await enroll(station);

    await station.setPreview(false);

    expect(existsSync(hostTlsEndpointPath(station.homeDir))).toBe(false);
    expect(await failure(() => probe(host, enrolled.credential))).toBe(
      'unreachable',
    );
    expect(() => resolvePinnedHost(station.homeDir)).toThrowError(
      PinnedHostError,
    );

    await station.setPreview(true);

    const reopened = resolvePinnedHost(station.homeDir, enrolled.pin);
    expect((await probe(reopened, enrolled.credential)).status).toBe(200);
  });

  test('a Station that never had the preview on creates no key and binds no listener', async () => {
    const station = await startStation({ preview: false });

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
