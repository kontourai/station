// @vitest-environment node
/**
 * #6019 (evidence slice S8): the CLI against the production host's pinned
 * local listener. The real enrollment routes, authentication middleware,
 * pairing store and pinned TLS listener are served in process by
 * `startPinnedHostStation`; the CLI's own credential configuration, SDK
 * transport and `station open` reach them over real sockets.
 */
import { existsSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createTcpServer, type Server } from 'node:net';
import { join } from 'node:path';
import type { StationProfile } from '@kontourai/station-contracts';
import { PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_PATH } from '@kontourai/station-contracts/environment-security';
import {
  authenticatedFetch,
  setClientCredentialResolver,
} from '@kontourai/station-sdk/client';
import {
  hostEnrollmentRequestsDirectory,
  hostTlsEndpointPath,
} from '@kontourai/station-shared/host-enrollment';
import { writeOwnerOnlyFileSync } from '@kontourai/station-shared/owner-only-file';
import { resolvePinnedHost } from '@kontourai/station-shared/pinned-host-client';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  configureApiCredential,
  parseCoreArgs,
  resolveApiBaseDetailed,
} from '../../../packages/cli/src/commands/core-api.js';
import { pairSavedStation } from '../../../packages/cli/src/commands/environment.js';
import { readRunningTurns } from '../../../packages/cli/src/commands/lifecycle.js';
import { runOpenCommand } from '../../../packages/cli/src/commands/local-browser.js';
import {
  getProfileCredentialStore,
  type ProfileCredentialStore,
  setProfileCredentialStore,
} from '../../../packages/cli/src/commands/profile-credentials.js';
import {
  findProfile,
  upsertProfile,
} from '../../../packages/cli/src/commands/profile-store.js';
import {
  PINNED_HOST_PROBE_PATH,
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { loadOrCreateHostIdentity } from '../../security/host-identity.js';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
let store: ProfileCredentialStore & { values: Map<string, string> };
let previousStore: ProfileCredentialStore;
const savedEnv: Record<string, string | undefined> = {};

function memoryCredentialStore() {
  const values = new Map<string, string>();
  return {
    values,
    get: (ref: { id: string }) => values.get(ref.id),
    set: (ref: { id: string }, credential: string) =>
      void values.set(ref.id, credential),
    delete: (ref: { id: string }) => void values.delete(ref.id),
    status: (ref: { id: string }) =>
      values.has(ref.id) ? ('available' as const) : ('missing' as const),
  };
}

beforeEach(() => {
  const root = makeTempDir('station-pinned-cli-root-');
  for (const key of [
    'STATION_HOME',
    'STATION_ROOT',
    'STATION_TARGET',
    'STATION_API_CREDENTIAL',
  ])
    savedEnv[key] = process.env[key];
  process.env.STATION_ROOT = root;
  process.env.STATION_HOME = join(root, 'instances', 'stable');
  delete process.env.STATION_TARGET;
  delete process.env.STATION_API_CREDENTIAL;
  previousStore = getProfileCredentialStore();
  store = memoryCredentialStore();
  setProfileCredentialStore(store);
});

afterEach(async () => {
  setClientCredentialResolver(undefined);
  setProfileCredentialStore(previousStore);
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startStation(
  options: {
    homeDir?: string;
    privateConnection?: boolean;
    localGrant?: boolean;
  } = {},
) {
  const probes: Request[] = [];
  const station = await startPinnedHostStation({
    homeDir: options.homeDir ?? makeTempDir('station-pinned-cli-home-'),
    ...(options.privateConnection === undefined
      ? {}
      : { privateConnection: options.privateConnection }),
    ...(options.localGrant ? { localGrant: true } : {}),
    onProbe: (request) => void probes.push(request),
  });
  cleanups.push(() => station.stop());
  return Object.assign(station, { probes });
}

/** The saved Station `station setup local` writes, with no credential yet. */
function saveLocalStation(station: PinnedHostStation): StationProfile {
  return upsertProfile({
    name: 'kontour',
    endpoint: station.plain,
    setupSource: 'local',
    configurationState: 'configured',
    localService: {
      instanceId: 'stable',
      baseDir: station.homeDir,
      serverPort: Number(new URL(station.plain).port),
      uiPort: Number(new URL(station.plain).port),
    },
    makeDefault: true,
    force: true,
  }).profile;
}

/** One CLI invocation: resolve the target and configure its credential. */
function configureCli(): string {
  setClientCredentialResolver(undefined);
  const parsed = parseCoreArgs(['--station=kontour']);
  const { apiBase } = resolveApiBaseDetailed(parsed);
  configureApiCredential(parsed, apiBase);
  return apiBase;
}

/** What the probe route reports about the request that reached it. */
interface ProbeBody {
  mintKind: string | null;
  locality: string | null;
  localOperator: boolean;
  mayApprove: boolean;
}

async function probe(
  apiBase: string,
): Promise<{ status: number; body: ProbeBody | null }> {
  const response = await authenticatedFetch(
    `${apiBase}${PINNED_HOST_PROBE_PATH}`,
  );
  return {
    status: response.status,
    body:
      response.status === 200 ? ((await response.json()) as ProbeBody) : null,
  };
}

async function failure(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return error instanceof Error
      ? `${(error as { state?: string }).state ?? ''} ${error.message}`
      : String(error);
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

/** What a Station that stopped without cleaning up leaves: a stale port. */
function publishStalePort(home: string, tlsPort: number): void {
  writeOwnerOnlyFileSync(
    hostTlsEndpointPath(home),
    Buffer.from(
      JSON.stringify({ schemaVersion: 1, tlsPort, ownerPid: process.pid }),
    ),
  );
}

/** Enrolls the CLI the way its first command does, then stops the Station. */
async function enrolledThenStopped() {
  const station = await startStation();
  saveLocalStation(station);
  const apiBase = configureCli();
  expect((await probe(apiBase)).body?.mintKind).toBe('cli-host');
  const credential = JSON.parse(
    [...store.values.values()][0] ?? '{}',
  ).credential;
  const { tlsPort } = resolvePinnedHost(station.homeDir);
  await station.stop();
  return { station, apiBase, credential: credential as string, tlsPort };
}

describe('#6019 the CLI over the pinned local listener', () => {
  test('its first command enrolls as cli-host, and every request goes to the pinned listener', async () => {
    const station = await startStation();
    saveLocalStation(station);

    const apiBase = configureCli();
    const first = await probe(apiBase);
    expect(first).toEqual({
      status: 200,
      body: expect.objectContaining({
        mintKind: 'cli-host',
        locality: 'home-possession',
        mayApprove: false,
      }),
    });
    // The credential lives in the keychain with its pin and home beside it;
    // the shared saved-Station metadata names only the reference.
    const saved = findProfile('kontour');
    expect(saved?.credentialRef?.id).toMatch(
      /^host-enrolled:cli:[0-9a-f-]{36}$/,
    );
    // Nothing that binds the credential to a listener is in shared metadata.
    expect(JSON.stringify(saved)).not.toContain('"pin"');
    expect(JSON.stringify(saved)).not.toContain('deviceKey');
    const custody = JSON.parse(store.values.get(saved!.credentialRef!.id)!);
    expect(custody).toMatchObject({
      schema: 'station-cli-host-credential/v1',
      pin: resolvePinnedHost(station.homeDir).pin,
      home: station.homeDir,
    });
    // No path but the pinned transport reads it.
    expect(() =>
      getProfileCredentialStore().get(saved!.credentialRef!),
    ).toThrow(/private connection/);
    expect(
      existsSync(join(station.homeDir, 'runtime', 'local-grant.secret')),
    ).toBe(false);

    // A later invocation uses the stored credential: no second enrollment.
    const later = configureCli();
    expect((await probe(later)).body?.mintKind).toBe('cli-host');
    expect(station.issued.map((event) => event.purpose)).toEqual(['cli']);
    expect(station.probes).toHaveLength(2);

    // The same credential on the plain listener is refused by the host.
    const plain = await fetch(`${station.plain}${PINNED_HOST_PROBE_PATH}`, {
      headers: { authorization: `Bearer ${custody.credential}` },
    });
    expect(plain.status).toBe(401);
  });

  test('a restart reads its running turns over the pinned listener with the CLI host credential', async () => {
    const station = await startStation();
    saveLocalStation(station);
    expect((await probe(configureCli())).body?.mintKind).toBe('cli-host');

    const report = await readRunningTurns({
      serverPort: Number(new URL(station.plain).port),
    });
    expect(report?.turns).toEqual([{ title: 'cli-host', engine: 'probe' }]);
  });

  test('pairing again finds the CLI host enrollment without reading it', async () => {
    const station = await startStation();
    saveLocalStation(station);
    expect((await probe(configureCli())).body?.mintKind).toBe('cli-host');
    const lines: string[] = [];
    const outcome = await pairSavedStation(
      { endpoint: station.plain, name: 'kontour' },
      {
        stdout: (line) => void lines.push(line),
        requestAccess: async () => {
          throw new Error('pairing must not start');
        },
      },
    );
    expect(outcome).toMatchObject({ alreadyPaired: true });
    expect(lines.join('\n')).toContain('Re-pair with --force');
  });

  test('re-authorizing replaces its own device instead of adding one', async () => {
    const station = await startStation();
    saveLocalStation(station);
    expect((await probe(configureCli())).body?.mintKind).toBe('cli-host');
    const { selfAuthorizeLocalProfile } = await import(
      '../../../packages/cli/src/commands/local-self-auth.js'
    );
    const outcome = await selfAuthorizeLocalProfile(findProfile('kontour')!);
    expect(outcome.status).toBe('authorized');
    expect((await probe(configureCli())).body?.mintKind).toBe('cli-host');
    const devices = station.security.devicePairing
      .listDevices()
      .filter((device) => device.revokedAt === null);
    expect(devices).toHaveLength(1);
    expect(store.values.size).toBe(1);
  });

  test('a Station that comes back on another port is followed; whatever holds the old port gets nothing', async () => {
    const { station, apiBase, credential, tlsPort } =
      await enrolledThenStopped();
    const requests: string[] = [];
    const impostorIdentity = loadOrCreateHostIdentity(
      makeTempDir('station-pinned-cli-impostor-'),
    ).issueListenerCertificate();
    await listen(
      createHttpsServer(
        { key: impostorIdentity.key, cert: impostorIdentity.cert },
        (incoming, response) => {
          requests.push(`${incoming.url} ${incoming.headers.authorization}`);
          response.end('{}');
        },
      ),
      tlsPort,
    );

    const restarted = await startStation({ homeDir: station.homeDir });
    expect(resolvePinnedHost(restarted.homeDir).tlsPort).not.toBe(tlsPort);
    expect((await probe(apiBase)).body?.mintKind).toBe('cli-host');
    expect(restarted.probes).toHaveLength(1);
    expect(requests).toEqual([]);
    expect(JSON.stringify(requests)).not.toContain(credential);
  });
});

describe('#6019 something else on the port the home names (S5 for the CLI)', () => {
  test('a TLS listener with another key receives no request', async () => {
    const { station, apiBase, tlsPort } = await enrolledThenStopped();
    publishStalePort(station.homeDir, tlsPort);
    const requests: string[] = [];
    const impostorIdentity = loadOrCreateHostIdentity(
      makeTempDir('station-pinned-cli-impostor-'),
    ).issueListenerCertificate();
    await listen(
      createHttpsServer(
        { key: impostorIdentity.key, cert: impostorIdentity.cert },
        (incoming, response) => {
          requests.push(`${incoming.url} ${incoming.headers.authorization}`);
          response.end('{}');
        },
      ),
      tlsPort,
    );

    expect(await failure(() => probe(apiBase))).toMatch(/^identity-mismatch/);
    expect(requests).toEqual([]);
  });

  test('a plain listener receives a TLS hello and nothing of the request', async () => {
    const { station, apiBase, credential, tlsPort } =
      await enrolledThenStopped();
    publishStalePort(station.homeDir, tlsPort);
    const received: Buffer[] = [];
    await listen(
      createTcpServer((socket) => {
        socket.on('data', (chunk) => received.push(Buffer.from(chunk)));
        socket.on('error', () => undefined);
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}');
      }),
      tlsPort,
    );

    expect(await failure(() => probe(apiBase))).toMatch(/^identity-mismatch/);
    const bytes = Buffer.concat(received).toString('latin1');
    expect(bytes).not.toContain(credential);
    expect(bytes.toLowerCase()).not.toContain('authorization');
    expect(bytes).not.toContain(PINNED_HOST_PROBE_PATH);
  });

  test('a redirect from the pinned key is not followed', async () => {
    const { station, apiBase, credential, tlsPort } =
      await enrolledThenStopped();
    publishStalePort(station.homeDir, tlsPort);
    const elsewhere: string[] = [];
    const target = createHttpServer((incoming, response) => {
      elsewhere.push(`${incoming.url} ${incoming.headers.authorization}`);
      response.end('{}');
    });
    await listen(target, 0);
    const targetPort = (target.address() as { port: number }).port;
    // Even a listener proving the home's own key cannot send the CLI on.
    const genuine = loadOrCreateHostIdentity(
      station.homeDir,
    ).issueListenerCertificate();
    await listen(
      createHttpsServer(
        { key: genuine.key, cert: genuine.cert, minVersion: 'TLSv1.3' },
        (_incoming, response) => {
          response
            .writeHead(307, {
              location: `http://127.0.0.1:${targetPort}${PINNED_HOST_PROBE_PATH}`,
            })
            .end();
        },
      ),
      tlsPort,
    );

    expect((await probe(apiBase)).status).toBe(307);
    expect(elsewhere).toEqual([]);
    expect(JSON.stringify(elsewhere)).not.toContain(credential);
  });

  test('a home whose listener is gone is refused, and nothing goes to the plain listener', async () => {
    const station = await startStation();
    saveLocalStation(station);
    const apiBase = configureCli();
    expect((await probe(apiBase)).body?.mintKind).toBe('cli-host');
    // The private connection turned off: the plain listener stays, the pinned one goes.
    await station.setPrivateConnection(false);
    expect(existsSync(hostTlsEndpointPath(station.homeDir))).toBe(false);

    expect(await failure(() => probe(configureCli()))).toMatch(/^unreachable/);
    expect(station.probes).toHaveLength(1);
  });

  test('a lost keychain entry re-enrolls over the pinned listener, never the local-grant exchange', async () => {
    const station = await startStation({ localGrant: true });
    saveLocalStation(station);
    expect((await probe(configureCli())).body?.mintKind).toBe('cli-host');
    store.values.clear();

    expect((await probe(configureCli())).body?.mintKind).toBe('cli-host');
    expect(station.issued.map((event) => event.purpose)).toEqual([
      'cli',
      'cli',
    ]);
    expect(findProfile('kontour')?.credentialRef?.id).toMatch(
      /^host-enrolled:cli:/,
    );
  });
});

describe('#6019 with the private connection off, the CLI is unchanged', () => {
  test('it self-authorizes through the local-grant exchange over the plain listener', async () => {
    const station = await startStation({
      privateConnection: false,
      localGrant: true,
    });
    saveLocalStation(station);

    const apiBase = configureCli();
    expect(await probe(apiBase)).toEqual({
      status: 200,
      body: expect.objectContaining({ mintKind: 'local-grant' }),
    });
    expect(findProfile('kontour')?.credentialRef?.id).toMatch(/^local-grant:/);
    expect(station.issued).toEqual([]);
    expect(
      existsSync(join(station.homeDir, 'security', 'host-identity.crt')),
    ).toBe(false);
    expect(existsSync(hostTlsEndpointPath(station.homeDir))).toBe(false);
    expect(existsSync(hostEnrollmentRequestsDirectory(station.homeDir))).toBe(
      false,
    );
  });

  test('a home that gains its identity after the CLI chose the plain path still sends the credential only pinned', async () => {
    const station = await startStation({
      privateConnection: false,
      localGrant: true,
    });
    saveLocalStation(station);
    // The choice is made with no identity key in the home.
    const apiBase = configureCli();
    // The Station turns the private connection on before the first request.
    await station.setPrivateConnection(true);
    expect(
      existsSync(join(station.homeDir, 'security', 'host-identity.crt')),
    ).toBe(true);

    // Self-authorization enrolls over the pinned listener, and the request
    // goes there too: the plain listener would refuse a cli-host bearer.
    expect(await probe(apiBase)).toEqual({
      status: 200,
      body: expect.objectContaining({ mintKind: 'cli-host' }),
    });
    expect(station.issued.map((event) => event.purpose)).toEqual(['cli']);
  });

  test('station open --print mints its link with the local-grant secret', async () => {
    const station = await startStation({
      privateConnection: false,
      localGrant: true,
    });
    const lines = await openPrint(station);
    expect(lines[1]).toMatch(/#station-ui-bootstrap=[A-Za-z0-9_-]{43}$/);
    expect(station.audit).toEqual([]);
  });
});

async function openPrint(station: PinnedHostStation): Promise<string[]> {
  const port = Number(new URL(station.plain).port);
  const lines: string[] = [];
  await runOpenCommand(['--print', `--home=${station.homeDir}`], {
    readRegistry: () => ({
      version: 1,
      instances: {
        stable: { type: 'sidecar', port, uiPort: port, pid: process.pid },
      },
    }),
    isLive: () => true,
    stdout: (line) => void lines.push(line),
  });
  return lines;
}

function redeem(station: PinnedHostStation, token: string) {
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

describe('#6019 station open against a pinned host', () => {
  test('--print mints a single-use browser link over the pinned listener, and the browser gets no host bearer', async () => {
    const station = await startStation({ localGrant: true });
    const lines = await openPrint(station);
    expect(lines[0]).toMatch(/One-time sign-in link for Station stable/);
    const token = /#station-ui-bootstrap=([A-Za-z0-9_-]{43})$/.exec(
      lines[1] ?? '',
    )?.[1];
    expect(token).toBeDefined();
    // The pinned exchange minted it, not the local-grant secret's route.
    expect(station.audit).toEqual([
      expect.objectContaining({
        event: 'station.host_enrollment.issued',
        purpose: 'browser',
      }),
    ]);
    expect(station.issued).toEqual([]);

    const redeemed = await redeem(station, token!);
    expect(redeemed.status).toBe(200);
    const body = (await redeemed.json()) as Record<string, unknown>;
    expect(body).not.toHaveProperty('credential');
    const cookie = redeemed.headers.get('set-cookie') ?? '';
    const session = /=([^;]+)/.exec(cookie)?.[1];
    expect(session).toBeDefined();
    expect(station.security.credentialMintKind(session!)).toBe('ui-bootstrap');
    // Single use.
    expect((await redeem(station, token!)).status).toBe(403);
  });

  test('an impostor on the published port gets no request and no link is printed', async () => {
    const station = await startStation();
    const { tlsPort } = resolvePinnedHost(station.homeDir);
    await station.stop();
    publishStalePort(station.homeDir, tlsPort);
    const requests: string[] = [];
    const impostorIdentity = loadOrCreateHostIdentity(
      makeTempDir('station-pinned-cli-impostor-'),
    ).issueListenerCertificate();
    await listen(
      createHttpsServer(
        { key: impostorIdentity.key, cert: impostorIdentity.cert },
        (incoming, response) => {
          requests.push(incoming.url ?? '');
          response.end('{}');
        },
      ),
      tlsPort,
    );

    await expect(openPrint(station)).rejects.toThrow(/identity-mismatch/);
    expect(requests).toEqual([]);
  });

  test('a private connection turned off gives signed-out recovery steps and reopens only on the same pin', async () => {
    const station = await startStation({ localGrant: true });
    const { pin } = resolvePinnedHost(station.homeDir);
    await station.setPrivateConnection(false);
    await expect(openPrint(station)).rejects.toThrow(
      /unreachable.*config\/app\.json.*"pinnedLocalHost": true/s,
    );
    expect(station.audit).toEqual([]);
    expect(station.issued).toEqual([]);

    await station.setPrivateConnection(true);
    expect(resolvePinnedHost(station.homeDir).pin).toBe(pin);
    const lines = await openPrint(station);
    const token = new URL(lines[1]!).hash.split('=')[1];
    expect((await redeem(station, token!)).status).toBe(200);
    expect(station.audit).toEqual([
      expect.objectContaining({
        event: 'station.host_enrollment.issued',
        purpose: 'browser',
      }),
    ]);
    expect(station.issued).toEqual([]);
  });
});
