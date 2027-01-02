import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { PeerCredentialStore } from '../../peers/peer-credential-store.js';
import { PeerReadinessService } from '../../peers/peer-readiness-service.js';
import {
  createRemoteStationForwarder,
  fetchRemoteStation,
  fetchRemoteStationBytes,
  isRemoteStationTarget,
  PeerStationNotReadyError,
  REMOTE_STATION_REQUEST_TIMEOUT_MS,
  RemoteStationPeerRequiredError,
  RemoteStationTimeoutError,
  remoteStationRequestTimeoutMs,
  streamRemoteStation,
} from '../remote-station-forwarder.js';

describe('live peer responses', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test('is incremental, backpressured and guarded at each publication', async () => {
    let current = true;
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const cancelled = vi.fn();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>(
          {
            start(controller) {
              upstream = controller;
            },
            cancel: cancelled,
          },
          { highWaterMark: 0 },
        ),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const response = await streamRemoteStation(
      'https://peer.test/events',
      {},
      100,
      () => current,
    );
    const reader = response.body!.getReader();
    upstream!.enqueue(new Uint8Array([0, 255, 10]));
    expect((await reader.read()).value).toEqual(new Uint8Array([0, 255, 10]));
    const waiting = reader.read();
    current = false;
    upstream!.enqueue(new Uint8Array([42]));
    await expect(waiting).rejects.toThrow('authority ended');
    expect(cancelled).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      redirect: 'error',
      credentials: 'omit',
    });
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  });

  test('headers-only deadline does not time out a live body; idle revocation still terminates it', async () => {
    vi.useFakeTimers();
    let current = true;
    const cancelled = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(new ReadableStream({ cancel: cancelled })),
        ),
    );
    const response = await streamRemoteStation(
      'https://peer.test/events',
      {},
      100,
      () => current,
    );
    const reader = response.body!.getReader();
    await vi.advanceTimersByTimeAsync(101);
    current = false;
    const outcome = reader.read();
    const refused = expect(outcome).rejects.toThrow('authority ended');
    await vi.advanceTimersByTimeAsync(250);
    await refused;
    expect(cancelled).toHaveBeenCalledOnce();
  });

  test('client cancellation aborts upstream and releases the idle timer', async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(new ReadableStream({ cancel: cancelled })),
      );
    vi.stubGlobal('fetch', fetcher);
    const response = await streamRemoteStation(
      'https://peer.test/events',
      {},
      100,
      () => true,
    );
    await response.body!.cancel();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('media preserves arbitrary bytes and refuses overflow', async () => {
    const bytes = new Uint8Array([0, 128, 255, 13, 10]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response(bytes)),
    );
    const response = await fetchRemoteStationBytes(
      'https://peer.test/attachment',
      {},
      1000,
      () => true,
      bytes.length,
    );
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    await expect(
      fetchRemoteStationBytes(
        'https://peer.test/attachment',
        {},
        1000,
        () => true,
        bytes.length - 1,
      ),
    ).rejects.toThrow('byte limit');
  });
});

const ENV = 'environment-remote-b';
// Synthetic bearer assembled from parts so no credential-shaped literal is
// committed (gitleaks generic-api-key); it only has to round-trip unchanged.
const SECRET = ['peer', 'forwarder', 'fixture', '0123456789'].join('-');

function sshView(
  overrides: {
    profileId?: string;
    environmentId?: string;
    verifiedProjectPath?: string | null;
    phase?: string;
    localUrl?: string;
    action?: string;
  } = {},
) {
  return {
    profile: {
      id: overrides.profileId ?? 'ssh-profile-1',
      name: 'Box B',
      environmentId: overrides.environmentId ?? ENV,
      verifiedProjectPath:
        overrides.verifiedProjectPath === undefined
          ? '/srv/project'
          : overrides.verifiedProjectPath,
      remoteHome: '/home/b',
    },
    state: {
      phase: overrides.phase ?? 'connected',
      localUrl: overrides.localUrl ?? 'http://127.0.0.1:47001',
      ...(overrides.action ? { action: overrides.action } : {}),
    },
  } as never;
}

const makeTempDir = trackTempDirs();

async function realPeerStore(withPeer: boolean) {
  const home = makeTempDir('station-forwarder-');
  mkdirSync(join(home, 'security'), { mode: 0o700 });
  const store = new PeerCredentialStore(home);
  if (withPeer) {
    await store.upsert({
      environmentId: ENV,
      apiBase: 'https://peer-b.example.test',
      scope: 'orchestration:read orchestration:operate',
      credential: SECRET,
      label: 'Peer B',
    });
  }
  return store;
}

describe('RemoteStationForwarder (#2377 C2b)', () => {
  test('a peer with no SSH profile resolves to its origin with its bearer, from the real store', async () => {
    const connect = vi.fn();
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [], connect },
      peers: await realPeerStore(true),
    });
    const target = await forwarder.resolve(ENV);
    expect(target).toMatchObject({
      kind: 'peer',
      apiBase: 'https://peer-b.example.test',
      environmentId: ENV,
      environmentName: 'Peer B',
      requestOptions: { headers: { Authorization: `Bearer ${SECRET}` } },
    });
    expect(connect).not.toHaveBeenCalled();
    expect(isRemoteStationTarget(target)).toBe(true);
    expect(Object.isFrozen(target)).toBe(true);
  });

  test('removing a peer during the readiness probe refuses the dispatch', async () => {
    const peers = await realPeerStore(true);
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [], connect: vi.fn() },
      peers,
      readiness: {
        probe: async () => {
          await peers.remove(ENV);
          return { status: 'online', checkedAt: Date.now() };
        },
      },
    });
    await expect(forwarder.resolve(ENV)).rejects.toThrow('connection changed');
  });

  test('removing a peer while the tunnel opens cannot downgrade to an uncredentialed request', async () => {
    const peers = await realPeerStore(true);
    const forwarder = createRemoteStationForwarder({
      ssh: {
        list: () => [sshView()],
        connect: async () => {
          await peers.remove(ENV);
          return sshView();
        },
      },
      peers,
    });
    await expect(forwarder.resolve(ENV)).rejects.toThrow('connection changed');
  });

  test.each(['ssh', 'peer'])(
    'rechecks %s credentials when preparing each outbound request',
    async (kind) => {
      const peers = await realPeerStore(true);
      const forwarder = createRemoteStationForwarder({
        ssh: {
          list: () => (kind === 'ssh' ? [sshView()] : []),
          connect: async () => sshView(),
        },
        peers,
      });
      const target = await forwarder.resolve(ENV);
      expect(target.peerUpdatedAt).toBe(
        kind === 'peer' ? peers.get(ENV)!.updatedAt : undefined,
      );
      expect({ ...target.requestOptions.headers }).toEqual({
        Authorization: `Bearer ${SECRET}`,
        // RD-10: this Station reads its own station principal in answers.
        'X-Station-Principal-Kinds': 'station',
      });
      await peers.upsert({
        environmentId: ENV,
        apiBase: 'https://peer-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        credential: `${SECRET}-replacement`,
      });
      expect(() => ({ ...target.requestOptions.headers })).toThrow(
        'connection changed',
      );
    },
  );

  test.each(['missing', 'also over SSH'])(
    'a peer-only selection refuses a destination that is %s before opening a tunnel',
    async (state) => {
      const connect = vi.fn();
      const present = state !== 'missing';
      const forwarder = createRemoteStationForwarder({
        ssh: { list: () => (present ? [sshView()] : []), connect },
        peers: await realPeerStore(present),
      });
      await expect(
        forwarder.resolve(ENV, undefined, { peerOnly: true }),
      ).rejects.toBeInstanceOf(RemoteStationPeerRequiredError);
      expect(connect).not.toHaveBeenCalled();
    },
  );

  test('an SSH profile wins over a peer credential, and carries the bearer through the tunnel', async () => {
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [sshView()], connect: async () => sshView() },
      peers: await realPeerStore(true),
    });
    const target = await forwarder.resolve(ENV);
    expect(target).toMatchObject({
      kind: 'ssh',
      apiBase: 'http://127.0.0.1:47001',
      projectPath: '/srv/project',
      remoteHome: '/home/b',
      requestOptions: { headers: { Authorization: `Bearer ${SECRET}` } },
    });
  });

  test('neither an SSH profile nor a peer: the not-found error', async () => {
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [], connect: vi.fn() },
      peers: await realPeerStore(false),
    });
    await expect(forwarder.resolve(ENV)).rejects.toThrow(
      'not a saved, verified SSH environment',
    );
  });

  test.each([
    [
      'an unverified profile',
      { verifiedProjectPath: null },
      undefined,
      /not yet verified/,
    ],
    [
      'a project path other than the verified one',
      {},
      '/elsewhere',
      /does not match the verified SSH environment binding/,
    ],
    [
      'a tunnel that is not loopback',
      { localUrl: 'http://10.0.0.8:47001' },
      undefined,
      /non-loopback tunnel/,
    ],
    [
      'a profile that is not connected',
      { phase: 'failed', action: 'Reconnect Box B' },
      undefined,
      /Reconnect Box B/,
    ],
  ] as const)(
    '%s is refused and never falls through to the peer credential',
    async (_name, overrides, requestedPath, message) => {
      const peers = await realPeerStore(true);
      const get = vi.spyOn(peers, 'get');
      const forwarder = createRemoteStationForwarder({
        ssh: {
          list: () => [sshView(overrides)],
          connect: async () => sshView(overrides),
        },
        peers,
      });
      await expect(forwarder.resolve(ENV, requestedPath)).rejects.toThrow(
        message,
      );
      // At most the tunnel's initial credential snapshot. No peer fallback.
      expect(get.mock.calls.length).toBeLessThanOrEqual(1);
    },
  );

  test('two saved SSH folders on one Station cannot silently select the first folder or fall back to a peer', async () => {
    const connect = vi.fn(async () => sshView());
    const forwarder = createRemoteStationForwarder({
      ssh: {
        list: () => [
          sshView(),
          sshView({ profileId: 'other', verifiedProjectPath: '/srv/other' }),
        ],
        connect,
      },
      peers: await realPeerStore(true),
    });
    await expect(forwarder.resolve(ENV)).rejects.toThrow(/multiple SSH/i);
    expect(connect).not.toHaveBeenCalled();
  });

  test('removing an SSH profile while reconnecting invalidates the returned tunnel', async () => {
    const saved = [sshView()];
    const forwarder = createRemoteStationForwarder({
      ssh: {
        list: () => saved,
        connect: async () => {
          saved.pop();
          return sshView();
        },
      },
      peers: await realPeerStore(true),
    });
    await expect(forwarder.resolve(ENV)).rejects.toThrow(/binding changed/);
  });

  test('a binding that changes while connecting is refused', async () => {
    const forwarder = createRemoteStationForwarder({
      ssh: {
        list: () => [sshView()],
        connect: async () => sshView({ environmentId: 'environment-other' }),
      },
      peers: await realPeerStore(false),
    });
    await expect(forwarder.resolve(ENV)).rejects.toThrow(/binding changed/);
  });

  test('a failed credential read keeps the tunnel and is reported, never silent', async () => {
    const warn = vi.fn();
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [sshView()], connect: async () => sshView() },
      peers: {
        get: () => {
          throw new Error('store unreadable');
        },
      },
      warn,
    });
    const target = await forwarder.resolve(ENV);
    expect(target.kind).toBe('ssh');
    // No bearer, but still the route's bound.
    expect(target.requestOptions).toEqual({ headers: {}, timeoutMs: 30_000 });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('store unreadable'),
    );
  });

  test('a look-alike object is not a forwarder target', () => {
    expect(
      isRemoteStationTarget({
        kind: 'peer',
        apiBase: 'https://peer-b.example.test',
        environmentId: ENV,
        environmentName: 'forged',
      }),
    ).toBe(false);
    expect(isRemoteStationTarget(null)).toBe(false);
  });
});

describe('RemoteStationForwarder refuses a peer that is not ready', () => {
  /** The peer's handshake answer, served through the real readiness service. */
  function readinessAnswering(answers: Array<() => Response | Promise<never>>) {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const service = new PeerReadinessService({
      fetch: async (input, init) => {
        calls.push({ url: String(input), headers: new Headers(init?.headers) });
        const next = answers[Math.min(calls.length, answers.length) - 1]!;
        return next();
      },
    });
    return { service, calls };
  }
  const online = () =>
    new Response(JSON.stringify({ schemaVersion: 1, environmentId: ENV }), {
      status: 200,
    });
  const recovering = () =>
    new Response(JSON.stringify({ ready: false, status: 'unavailable' }), {
      status: 503,
    });
  const refused = () => Promise.reject(new TypeError('fetch failed'));

  test.each([
    ['recovering', recovering, 'Recovering · server down or restarting'],
    ['unreachable', refused, 'Unreachable'],
    [
      'answering as another Station',
      () =>
        new Response(
          JSON.stringify({ schemaVersion: 1, environmentId: 'env-other' }),
          { status: 200 },
        ),
      'Identity mismatch',
    ],
  ] as const)(
    'a peer that is %s is refused with that reason before any target is minted',
    async (_name, answer, reason) => {
      const { service, calls } = readinessAnswering([answer]);
      const forwarder = createRemoteStationForwarder({
        ssh: { list: () => [], connect: vi.fn() },
        peers: await realPeerStore(true),
        readiness: service,
      });
      const refusal = await forwarder.resolve(ENV).catch((error) => error);
      expect(refusal).toBeInstanceOf(PeerStationNotReadyError);
      expect(refusal.message).toContain("Paired Station 'Peer B' is not ready");
      expect(refusal.message).toContain(reason);
      // Probed at the peer's own handshake, never with its bearer.
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(
        'https://peer-b.example.test/.well-known/station/v1',
      );
      expect(calls[0]!.headers.get('authorization')).toBeNull();
    },
  );

  test('an online peer resolves; a cached refusal is never reused, the next resolve probes afresh', async () => {
    const { service, calls } = readinessAnswering([recovering, online]);
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [], connect: vi.fn() },
      peers: await realPeerStore(true),
      readiness: service,
    });
    await expect(forwarder.resolve(ENV)).rejects.toBeInstanceOf(
      PeerStationNotReadyError,
    );
    const target = await forwarder.resolve(ENV);
    expect(target).toMatchObject({ kind: 'peer', environmentId: ENV });
    expect(calls).toHaveLength(2);
    // Online is reused briefly: no third probe.
    await forwarder.resolve(ENV);
    expect(calls).toHaveLength(2);
  });

  test('an SSH profile is never probed as a peer', async () => {
    const { service, calls } = readinessAnswering([refused]);
    const forwarder = createRemoteStationForwarder({
      ssh: { list: () => [sshView()], connect: async () => sshView() },
      peers: await realPeerStore(true),
      readiness: service,
    });
    expect((await forwarder.resolve(ENV)).kind).toBe('ssh');
    expect(calls).toHaveLength(0);
  });
});

describe('the route-owned remote request bound (#2377 C2b)', () => {
  test('defaults to 30 s and accepts an override inside 1..600000', () => {
    expect(REMOTE_STATION_REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(remoteStationRequestTimeoutMs({})).toBe(30_000);
    expect(
      remoteStationRequestTimeoutMs({ STATION_REMOTE_REQUEST_TIMEOUT_MS: '1' }),
    ).toBe(1);
    expect(
      remoteStationRequestTimeoutMs({
        STATION_REMOTE_REQUEST_TIMEOUT_MS: '600000',
      }),
    ).toBe(600_000);
  });

  test.each(['0', '600001', '-5', '1.5', '30s', ' 30'])(
    'refuses %j rather than clamping it',
    (value) => {
      expect(() =>
        remoteStationRequestTimeoutMs({
          STATION_REMOTE_REQUEST_TIMEOUT_MS: value,
        }),
      ).toThrow(/must be an integer from 1 to 600000/);
    },
  );
});

describe('the bound is fixed when the forwarder is built (#2377 C2b review)', () => {
  test('an invalid override fails the composition with its own message', () => {
    expect(() =>
      createRemoteStationForwarder({
        env: { STATION_REMOTE_REQUEST_TIMEOUT_MS: '30s' },
        ssh: { list: () => [], connect: vi.fn() },
        peers: { get: () => null },
      }),
    ).toThrow(
      'STATION_REMOTE_REQUEST_TIMEOUT_MS must be an integer from 1 to 600000',
    );
  });

  test('every minted target carries the bound it was built with', async () => {
    const forwarder = createRemoteStationForwarder({
      env: { STATION_REMOTE_REQUEST_TIMEOUT_MS: '1234' },
      ssh: { list: () => [], connect: vi.fn() },
      peers: await realPeerStore(true),
    });
    expect((await forwarder.resolve(ENV)).requestOptions.timeoutMs).toBe(1234);
  });
});

describe('fetchRemoteStation bounds the body as well as the headers', () => {
  test('a peer that sends its headers and then stalls is reported at the bound', async () => {
    let timer: NodeJS.Timeout | undefined;
    const server = createServer((_request, response) => {
      response.statusCode = 200;
      response.setHeader('content-type', 'application/json');
      response.flushHeaders();
      response.write('{"success":');
      timer = setTimeout(() => response.end('true}'), 3_000);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
      const started = Date.now();
      const error = await fetchRemoteStation(url, {}, 200).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(RemoteStationTimeoutError);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      if (timer) clearTimeout(timer);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
