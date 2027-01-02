// @vitest-environment node
/**
 * #6019 Lifecycle events, "Compromise or reset": the operator replaces the
 * home's identity key (`host-identity-rotation-routes.ts`).
 *
 * The real enrollment, authority and rotation routes are served by the real
 * API server provider with the real pinned listener beside the plain one
 * (`startPinnedHostStation`), and the real Node client enrolls and talks to
 * both over real sockets. Every home is a temporary directory.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Agent, request as tlsRequest } from 'node:https';
import { join } from 'node:path';
import {
  HOST_ENROLLMENT_REQUEST_LIFETIME_MS,
  hostEnrollmentRequestsDirectory,
} from '@kontourai/station-shared/host-enrollment';
import {
  enrollWithPinnedHost,
  type HostEnrollmentResult,
  type PinnedHost,
  PinnedHostError,
  pinnedHostRequest,
  resolvePinnedHost,
} from '@kontourai/station-shared/pinned-host-client';
import { ensureStationHomeSchemaSync } from '@kontourai/station-shared/station-home-schema';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runEnvironmentCommand } from '../../../packages/cli/src/commands/environment.js';
import {
  PINNED_HOST_PROBE_PATH,
  type PinnedHostStation,
  startPinnedHostStation,
} from '../../__test-utils__/pinned-host-station.js';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { hostIdentityPaths } from '../../security/host-identity.js';
import { HOST_IDENTITY_ROTATION_PATH } from '../routes/host-identity-rotation-routes.js';

const makeTempDir = trackTempDirs();
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startStation(
  options: Partial<Parameters<typeof startPinnedHostStation>[0]> = {},
): Promise<PinnedHostStation> {
  const homeDir = makeTempDir('station-identity-rotation-');
  // A Station home as production starts one: its schema marker first, so
  // the CLI's own home check and record read see a real home.
  ensureStationHomeSchemaSync(homeDir);
  const station = await startPinnedHostStation({ homeDir, ...options });
  cleanups.push(() => station.stop());
  return station;
}

function enroll(station: PinnedHostStation) {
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

/** A request to the plain listener, as `station environment identity` sends it. */
async function plain(
  station: PinnedHostStation,
  init: { method: 'GET' | 'POST'; credential?: string; body?: unknown },
) {
  const response = await fetch(
    `${station.plain}${HOST_IDENTITY_ROTATION_PATH}`,
    {
      method: init.method,
      headers: {
        ...(init.credential
          ? { authorization: `Bearer ${init.credential}` }
          : {}),
        ...(init.body === undefined
          ? {}
          : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    },
  );
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

async function probe(host: PinnedHost, credential: string): Promise<number> {
  return (
    await pinnedHostRequest(host, {
      method: 'GET',
      path: PINNED_HOST_PROBE_PATH,
      headers: { authorization: `Bearer ${credential}` },
    })
  ).status;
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

function revoked(station: PinnedHostStation, device: HostEnrollmentResult) {
  return (
    station.security.devicePairing
      .listDevices()
      .find((listed) => listed.id === device.device.id)?.revokedAt ?? null
  );
}

describe('replacing the host identity key (#6019)', () => {
  test('the preview names the identity and what would end, and changes nothing', async () => {
    const station = await startStation();
    const app = await enroll(station);
    const host = resolvePinnedHost(station.homeDir);

    const preview = await plain(station, {
      method: 'GET',
      credential: operatorCredential(station),
    });

    expect(preview).toEqual({
      status: 200,
      body: {
        pin: host.pin,
        listening: true,
        devicesToRevoke: 1,
        pendingRequests: 0,
      },
    });
    expect(resolvePinnedHost(station.homeDir).pin).toBe(host.pin);
    expect(await probe(host, app.credential)).toBe(200);
  });

  test('only the operator credential may preview or replace, and never on the pinned listener', async () => {
    const station = await startStation();
    const app = await enroll(station);
    const host = resolvePinnedHost(station.homeDir);
    const keyBefore = readFileSync(hostIdentityPaths(station.homeDir).keyPath);

    // No credential: the pairing family's boundary refuses it.
    expect(
      (await plain(station, { method: 'POST', body: { confirmPin: host.pin } }))
        .status,
    ).toBeGreaterThanOrEqual(401);
    // The Station app's own credential, on its own listener.
    for (const method of ['GET', 'POST'] as const) {
      const response = await pinnedHostRequest(host, {
        method,
        path: HOST_IDENTITY_ROTATION_PATH,
        headers: {
          authorization: `Bearer ${app.credential}`,
          'content-type': 'application/json',
        },
        ...(method === 'POST'
          ? { body: JSON.stringify({ confirmPin: host.pin }) }
          : {}),
      });
      expect(response.status, method).toBe(403);
    }
    // The operator credential carried over the pinned listener: refused,
    // because the replacement ends that listener's connections.
    const pinnedOperator = await pinnedHostRequest(host, {
      method: 'POST',
      path: HOST_IDENTITY_ROTATION_PATH,
      headers: {
        authorization: `Bearer ${operatorCredential(station)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ confirmPin: host.pin }),
    });
    expect(pinnedOperator.status).toBe(409);
    expect(JSON.parse(pinnedOperator.body.toString()).error).toBe(
      'local_operator_channel_required',
    );

    expect(readFileSync(hostIdentityPaths(station.homeDir).keyPath)).toEqual(
      keyBefore,
    );
    expect(await probe(host, app.credential)).toBe(200);
    expect(station.identityAudit).toEqual([]);
  });

  test('a replacement needs the previewed pin: none, or another, approves nothing', async () => {
    const station = await startStation();
    const host = resolvePinnedHost(station.homeDir);
    const credential = operatorCredential(station);

    expect(await plain(station, { method: 'POST', credential })).toMatchObject({
      status: 400,
      body: { error: 'confirmation_required' },
    });
    const other = randomBytes(32).toString('base64url');
    expect(
      await plain(station, {
        method: 'POST',
        credential,
        body: { confirmPin: other },
      }),
    ).toMatchObject({
      status: 409,
      body: { error: 'identity_changed', pin: host.pin },
    });
    expect(resolvePinnedHost(station.homeDir).pin).toBe(host.pin);
  });

  test('a replacement retires the old identity, its records, its connections and its pending requests', async () => {
    const station = await startStation();
    const first = await enroll(station);
    const second = await enroll(station);
    const old = resolvePinnedHost(station.homeDir);
    const keyBefore = readFileSync(hostIdentityPaths(station.homeDir).keyPath);

    // A connection the old listener holds open, idle in a keep-alive pool.
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    cleanups.push(() => agent.destroy());
    const held = await new Promise<{
      open: () => boolean;
      closed: Promise<void>;
    }>((resolve, reject) => {
      const request = tlsRequest(
        {
          host: '127.0.0.1',
          port: old.tlsPort,
          method: 'GET',
          path: PINNED_HOST_PROBE_PATH,
          ca: old.certificatePem,
          headers: { authorization: `Bearer ${first.credential}` },
          agent,
        },
        (response) => {
          const socket = response.socket;
          const closed = new Promise<void>((done) =>
            socket.once('close', () => done()),
          );
          response.resume();
          response.once('end', () =>
            resolve({ open: () => !socket.destroyed, closed }),
          );
        },
      );
      request.once('error', reject);
      request.end();
    });
    expect(held.open()).toBe(true);
    // A request file a client wrote and the host has not taken yet.
    const pendingFile = join(
      hostEnrollmentRequestsDirectory(station.homeDir),
      randomBytes(32).toString('hex'),
    );
    writeFileSync(
      pendingFile,
      JSON.stringify({
        schemaVersion: 1,
        nonce: randomBytes(32).toString('base64url'),
        expiresAt: Date.now() + HOST_ENROLLMENT_REQUEST_LIFETIME_MS / 2,
      }),
      { mode: 0o600 },
    );

    const replaced = await plain(station, {
      method: 'POST',
      credential: operatorCredential(station),
      body: { confirmPin: old.pin },
    });

    expect(replaced.status).toBe(200);
    const fresh = resolvePinnedHost(station.homeDir);
    expect(replaced.body).toEqual({
      previousPin: old.pin,
      pin: fresh.pin,
      revokedDevices: 2,
      discardedRequests: 1,
      listening: true,
    });
    expect(fresh.pin).not.toBe(old.pin);
    expect(
      readFileSync(hostIdentityPaths(station.homeDir).keyPath),
    ).not.toEqual(keyBefore);
    // The open connection was ended.
    await held.closed;
    // Nothing answers under the old identity.
    expect(
      await failure(() =>
        probe({ ...old, tlsPort: fresh.tlsPort }, first.credential),
      ),
    ).toBe('identity-mismatch');
    // The records are revoked, and their credentials fail under the new one.
    expect(revoked(station, first)).not.toBeNull();
    expect(revoked(station, second)).not.toBeNull();
    expect(await probe(fresh, first.credential)).toBe(401);
    expect(await probe(fresh, second.credential)).toBe(401);
    // The pending request file is gone.
    expect(existsSync(pendingFile)).toBe(false);
    expect(
      readdirSync(hostEnrollmentRequestsDirectory(station.homeDir)),
    ).toEqual([]);
    // A client that pinned the old identity refuses on its own.
    expect(
      await failure(() =>
        enrollWithPinnedHost({
          home: station.homeDir,
          purpose: 'desktop',
          clientId: randomUUID(),
          deviceName: 'Old app',
          expectedPin: old.pin,
        }),
      ),
    ).toBe('identity-changed');
    // A person who reconnects enrolls under the new identity.
    const reconnected = await enroll(station);
    expect(reconnected.pin).toBe(fresh.pin);
    expect(await probe(fresh, reconnected.credential)).toBe(200);

    // The audit names pins and counts, never key material.
    expect(station.identityAudit).toEqual([
      expect.objectContaining({
        event: 'station.local_host.identity_replaced',
        actor: 'operator-credential',
        previousPin: old.pin,
        pin: fresh.pin,
        revokedDevices: 2,
        unrevokedDevices: 0,
        discardedRequests: 1,
      }),
    ]);
    const recorded = JSON.stringify(station.identityAudit);
    expect(recorded).not.toContain('PRIVATE KEY');
    expect(recorded).not.toContain(keyBefore.toString('utf8').split('\n')[1]);
  });

  test('two replacements approved for one identity: one replaces it, the other changes nothing', async () => {
    const station = await startStation();
    const app = await enroll(station);
    const old = resolvePinnedHost(station.homeDir);
    const credential = operatorCredential(station);

    const [first, second] = await Promise.all([
      plain(station, {
        method: 'POST',
        credential,
        body: { confirmPin: old.pin },
      }),
      plain(station, {
        method: 'POST',
        credential,
        body: { confirmPin: old.pin },
      }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const winner = first.status === 200 ? first : second;
    const loser = first.status === 200 ? second : first;
    const fresh = resolvePinnedHost(station.homeDir);
    expect(winner.body.pin).toBe(fresh.pin);
    expect(loser.body).toEqual({ error: 'identity_changed', pin: fresh.pin });
    // Replaced once: one audit record, one revocation, and the identity the
    // winner reported is the one served.
    expect(station.identityAudit).toHaveLength(1);
    expect(winner.body.revokedDevices).toBe(1);
    expect(revoked(station, app)).not.toBeNull();
    const reconnected = await enroll(station);
    expect(await probe(fresh, reconnected.credential)).toBe(200);
  });

  test('a key replaced on disk behind the listener is not replaced again', async () => {
    const station = await startStation();
    const app = await enroll(station);
    const host = resolvePinnedHost(station.homeDir);
    // Another process replaced the key; this listener still serves the old one.
    const { generateKeyPairSync } = await import('node:crypto');
    writeFileSync(
      hostIdentityPaths(station.homeDir).keyPath,
      generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export(
        { type: 'pkcs8', format: 'pem' },
      ),
      { mode: 0o600 },
    );
    const keyOnDisk = readFileSync(hostIdentityPaths(station.homeDir).keyPath);

    const refused = await plain(station, {
      method: 'POST',
      credential: operatorCredential(station),
      body: { confirmPin: host.pin },
    });

    expect(refused).toMatchObject({
      status: 409,
      body: { error: 'identity_changed' },
    });
    expect(readFileSync(hostIdentityPaths(station.homeDir).keyPath)).toEqual(
      keyOnDisk,
    );
    expect(revoked(station, app)).toBeNull();
    expect(station.identityAudit).toEqual([]);
    // The listener was left alone: the app still reaches it as before.
    expect(await probe(host, app.credential)).toBe(200);
  });

  test('a key that cannot be written leaves the old identity, its records and its listener as they were', async () => {
    const station = await startStation({
      identityReplacement: {
        writeKey: () => {
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        },
      },
    });
    const app = await enroll(station);
    const host = resolvePinnedHost(station.homeDir);
    const keyBefore = readFileSync(hostIdentityPaths(station.homeDir).keyPath);

    const refused = await plain(station, {
      method: 'POST',
      credential: operatorCredential(station),
      body: { confirmPin: host.pin },
    });

    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({
      error: 'identity_not_replaced',
      previousPin: host.pin,
      pin: host.pin,
      revokedDevices: 0,
      listening: true,
    });
    expect(readFileSync(hostIdentityPaths(station.homeDir).keyPath)).toEqual(
      keyBefore,
    );
    const after = resolvePinnedHost(station.homeDir);
    expect(after.pin).toBe(host.pin);
    expect(revoked(station, app)).toBeNull();
    expect(await probe(after, app.credential)).toBe(200);
    expect(station.identityAudit).toEqual([
      expect.objectContaining({
        previousPin: host.pin,
        failure: 'key-not-replaced',
        revokedDevices: 0,
      }),
    ]);
    expect(station.identityAudit[0]).not.toHaveProperty('pin');
  });

  test('with the private connection off there is nothing to replace', async () => {
    const station = await startStation({ privateConnection: false });
    const response = await plain(station, {
      method: 'GET',
      credential: operatorCredential(station),
    });
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({
      code: 'feature_preview_disabled',
      previewId: 'pinned-local-host',
      setting: 'pinnedLocalHost',
      settingsPath:
        '/settings?view=host-runtime&highlight=private-local-connection',
    });
    expect(existsSync(hostIdentityPaths(station.homeDir).keyPath)).toBe(false);
  });
});

describe('station environment identity (#6019)', () => {
  /** The real CLI, over real HTTP to the Station serving the home. */
  function cli(
    station: PinnedHostStation,
    args: string[],
    options: {
      interactive?: boolean;
      confirm?: boolean;
      /** Replaces the Station's answer to the identity route. */
      rewrite?: (method: string, answer: unknown) => unknown;
      apiBase?: string;
    } = {},
  ) {
    const stdout = vi.fn();
    const confirm = vi.fn(async () => options.confirm ?? false);
    const rewrite = options.rewrite;
    const done = runEnvironmentCommand(
      ['identity', ...args, `--api-base=${options.apiBase ?? station.plain}`],
      {
        projectHome: station.homeDir,
        stdout,
        stderr: vi.fn(),
        isInteractive: options.interactive ?? false,
        confirm,
        ...(rewrite
          ? {
              // The real HTTP exchange, with the identity route's answer
              // replaced after the Station gave it.
              request: async (
                apiBase: string,
                path: string,
                init?: RequestInit,
              ) => {
                const response = await fetch(`${apiBase}${path}`, init);
                const answer: unknown = await response.json();
                if (!response.ok)
                  throw Object.assign(new Error(`HTTP ${response.status}`), {
                    status: response.status,
                    code: (answer as { error?: unknown }).error,
                  });
                return path === HOST_IDENTITY_ROTATION_PATH
                  ? rewrite(init?.method ?? 'GET', answer)
                  : answer;
              },
            }
          : {}),
      },
    );
    return {
      done,
      confirm,
      printed: () => stdout.mock.calls.map((call) => call[0]).join('\n'),
    };
  }

  test('show previews the identity and what a replacement would end', async () => {
    const station = await startStation();
    await enroll(station);
    const host = resolvePinnedHost(station.homeDir);
    const run = cli(station, ['--json']);
    await run.done;
    expect(JSON.parse(run.printed())).toEqual({
      pin: host.pin,
      listening: true,
      devicesToRevoke: 1,
      pendingRequests: 0,
    });
  });

  test('rotate asks first: declined or unattended without --force, nothing changes', async () => {
    const station = await startStation();
    const app = await enroll(station);
    const host = resolvePinnedHost(station.homeDir);

    const declined = cli(station, ['rotate'], {
      interactive: true,
      confirm: false,
    });
    await declined.done;
    expect(declined.confirm).toHaveBeenCalledOnce();
    expect(declined.printed()).toContain('Cancelled.');

    await expect(cli(station, ['rotate']).done).rejects.toThrow(/--force/);

    expect(resolvePinnedHost(station.homeDir).pin).toBe(host.pin);
    expect(await probe(host, app.credential)).toBe(200);
  });

  test('rotate --force replaces the identity and revokes the apps connected under it', async () => {
    const station = await startStation();
    const app = await enroll(station);
    const old = resolvePinnedHost(station.homeDir);

    const run = cli(station, ['rotate', '--force']);
    await run.done;

    const fresh = resolvePinnedHost(station.homeDir);
    expect(fresh.pin).not.toBe(old.pin);
    expect(run.printed()).toContain(`New identity pin: ${fresh.pin}`);
    expect(run.printed()).toContain('Revoked 1 Station app connection(s).');
    expect(revoked(station, app)).not.toBeNull();
    expect(await probe(fresh, app.credential)).toBe(401);
    // The operator credential never reaches the output.
    expect(run.printed()).not.toContain(operatorCredential(station));
  });

  test.each([
    ['a negative count', { devicesToRevoke: -1 }],
    ['a missing listening flag', { listening: undefined }],
    ['a malformed pin', { pin: 'not-a-pin' }],
  ])(
    'a preview with %s is refused before anything is asked or sent',
    async (_name, change) => {
      const station = await startStation();
      const host = resolvePinnedHost(station.homeDir);
      const run = cli(station, ['rotate'], {
        interactive: true,
        confirm: true,
        rewrite: (method, answer) =>
          method === 'GET' ? { ...(answer as object), ...change } : answer,
      });
      await expect(run.done).rejects.toThrow(
        'Station returned a malformed identity preview. Nothing was replaced.',
      );
      expect(run.confirm).not.toHaveBeenCalled();
      expect(resolvePinnedHost(station.homeDir).pin).toBe(host.pin);
    },
  );

  test.each([
    ['the same pin', (old: string) => ({ pin: old })],
    ['no revocation count', () => ({ revokedDevices: undefined })],
    ['another previous pin', () => ({ previousPin: 'A'.repeat(43) })],
  ])(
    'a result with %s is an unknown outcome, never reported as success',
    async (_name, change) => {
      const station = await startStation();
      const host = resolvePinnedHost(station.homeDir);
      const run = cli(station, ['rotate', '--force'], {
        rewrite: (method, answer) =>
          method === 'POST'
            ? { ...(answer as object), ...change(host.pin) }
            : answer,
      });
      await expect(run.done).rejects.toThrow(
        /whether the identity changed is unknown/,
      );
      expect(run.printed()).not.toContain('Replaced.');
    },
  );

  test.each([
    ['in plain text', 'text/plain', '404 Not Found'],
    ['as JSON', 'application/json', JSON.stringify({ error: 'not_found' })],
  ])(
    'an older Station without the route, answering 404 %s, is told to update',
    async (_name, type, body) => {
      const station = await startStation();
      const host = resolvePinnedHost(station.homeDir);
      // The same Station in front of a host that predates the identity route:
      // every other request reaches it unchanged.
      const older = createServer(async (request, response) => {
        if (request.url?.startsWith(HOST_IDENTITY_ROTATION_PATH)) {
          response.writeHead(404, { 'content-type': type }).end(body);
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        const forwarded = await fetch(`${station.plain}${request.url}`, {
          method: request.method ?? 'GET',
          headers: Object.fromEntries(
            Object.entries(request.headers).filter(
              (entry): entry is [string, string] =>
                typeof entry[1] === 'string' &&
                ![
                  'host',
                  'connection',
                  'content-length',
                  'transfer-encoding',
                  'keep-alive',
                ].includes(entry[0]),
            ),
          ),
          ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        response
          .writeHead(forwarded.status, {
            'content-type': forwarded.headers.get('content-type') ?? '',
          })
          .end(Buffer.from(await forwarded.arrayBuffer()));
      });
      await new Promise<void>((resolve) =>
        older.listen(0, '127.0.0.1', resolve),
      );
      cleanups.push(
        () => new Promise<void>((resolve) => older.close(() => resolve())),
      );
      const address = older.address();
      if (!address || typeof address === 'string') throw new Error('no port');

      for (const args of [[], ['rotate', '--force']]) {
        await expect(
          cli(station, args, { apiBase: `http://127.0.0.1:${address.port}` })
            .done,
        ).rejects.toThrow(
          'This Station is too old to replace its identity key. Update Station, then run this again.',
        );
      }
      expect(resolvePinnedHost(station.homeDir).pin).toBe(host.pin);
    },
  );

  test('a Station with the private connection off is named as the reason', async () => {
    const station = await startStation({ privateConnection: false });
    await expect(cli(station, ['rotate', '--force']).done).rejects.toThrow(
      /Private connection for the Station app is off/,
    );
  });
});
