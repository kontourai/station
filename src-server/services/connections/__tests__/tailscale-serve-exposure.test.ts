import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { TAILSCALE_MACOS_APP_CLI } from '@kontourai/station-shared/tailscale';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  createStationEndpointProbe,
  createStationInvitationProbe,
  createTailscaleRunner,
  diagnoseStationReachability,
  parseTailscaleNodeState,
  publishStationOnTailnet,
  type StationEndpointProbe,
  serveListenerPorts,
  type TailscaleRunResult,
  unpublishStationFromTailnet,
} from '../tailscale-serve-exposure.js';

const HOST = 'anderson.python-smelt.ts.net';
const API_PORT = 3481;

/**
 * Recorded from the operator's machine on 2026-12-08 (`tailscale status
 * --json`, fields this code does not read trimmed and the node's addresses
 * replaced with examples; `tailscale serve status --json` verbatim): 443
 * serves another app on 3773, 8443 serves their Station Nightly on 38141.
 */
const TAILSCALE_IPS = ['100.101.102.103', 'fd7a:115c:a1e0::1'];
const STATUS = {
  BackendState: 'Running',
  Self: { DNSName: `${HOST}.`, Online: true, TailscaleIPs: TAILSCALE_IPS },
  CurrentTailnet: {
    Name: 'operator@example.test',
    MagicDNSSuffix: 'python-smelt.ts.net',
    MagicDNSEnabled: true,
  },
  MagicDNSSuffix: 'python-smelt.ts.net',
  CertDomains: [HOST],
};
const SERVE = {
  TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
  Web: {
    [`${HOST}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } } },
    [`${HOST}:8443`]: {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:38141' } },
    },
  },
};

const ok = (stdout = ''): TailscaleRunResult => ({
  stdout,
  stderr: '',
  exitCode: 0,
});

type ServeConfig = {
  TCP?: Record<string, unknown>;
  Web?: Record<string, unknown>;
  AllowFunnel?: Record<string, unknown>;
};

function daemon(
  options: {
    status?: unknown;
    serve?: unknown;
    absent?: boolean;
    /** Serve status reads that fail right after a `serve --bg` write. */
    statusFailuresAfterWrite?: number;
    /** `serve --https=<port> off` exits non-zero and changes nothing. */
    offFails?: boolean;
    /** Someone else changes Serve before the n-th (1-based) status read. */
    before?: { read: number; change: (serve: ServeConfig) => ServeConfig };
  } = {},
) {
  let serve = structuredClone(options.serve ?? SERVE) as ServeConfig;
  const calls: string[][] = [];
  let statusReads = 0;
  let failingReads = 0;
  const failed = { stdout: '', stderr: 'daemon busy', exitCode: 1 };
  const runner = vi.fn(async (args: readonly string[]) => {
    calls.push([...args]);
    if (options.absent)
      return { stdout: '', stderr: '', exitCode: null, unavailable: true };
    if (args[0] === 'status')
      return ok(JSON.stringify(options.status ?? STATUS));
    if (args[0] === 'serve' && args[1] === 'status') {
      statusReads += 1;
      if (options.before?.read === statusReads)
        serve = options.before.change(serve);
      if (failingReads > 0) {
        failingReads -= 1;
        return failed;
      }
      return ok(JSON.stringify(serve));
    }
    if (args[0] === 'serve' && args[1] === '--bg') {
      failingReads = options.statusFailuresAfterWrite ?? 0;
      const port = args[2]!.replace('--https=', '');
      serve = {
        ...serve,
        TCP: { ...serve.TCP, [port]: { HTTPS: true } },
        Web: {
          ...serve.Web,
          [`${HOST}:${port}`]: { Handlers: { '/': { Proxy: args[3] } } },
        },
      };
      return ok();
    }
    if (args[0] === 'serve' && args[2] === 'off') {
      if (options.offFails) return failed;
      const port = args[1]!.replace('--https=', '');
      const { [port]: _tcp, ...tcp } = serve.TCP ?? {};
      const { [`${HOST}:${port}`]: _web, ...web } = serve.Web ?? {};
      serve = { ...serve, TCP: tcp, Web: web };
      return ok();
    }
    return { stdout: '', stderr: 'unexpected', exitCode: 1 };
  });
  return { runner, calls, serve: () => serve };
}

const writes = (calls: string[][]) =>
  calls.filter((args) => args[0] === 'serve' && args[1] !== 'status');

describe('parseTailscaleNodeState', () => {
  test('ready on the recorded node', () => {
    expect(parseTailscaleNodeState(JSON.stringify(STATUS))).toEqual({
      state: 'ready',
      host: HOST,
      addresses: TAILSCALE_IPS,
    });
  });
  test.each([
    [{ ...STATUS, BackendState: 'NeedsLogin' }, 'signed-out'],
    [{ ...STATUS, BackendState: 'Stopped' }, 'stopped'],
    [{ ...STATUS, Self: { ...STATUS.Self, Online: false } }, 'stopped'],
    [
      {
        ...STATUS,
        CurrentTailnet: { ...STATUS.CurrentTailnet, MagicDNSEnabled: false },
      },
      'magicdns-off',
    ],
    [{ ...STATUS, CertDomains: null }, 'https-off'],
  ])('%#: %s', (status, state) => {
    expect(parseTailscaleNodeState(JSON.stringify(status)).state).toBe(state);
  });
});

describe('serveListenerPorts', () => {
  test('counts web, TCP, Funnel and foreground listeners', () => {
    expect(
      serveListenerPorts(
        JSON.stringify({
          ...SERVE,
          AllowFunnel: { [`${HOST}:10000`]: true },
          Foreground: {
            session: { TCP: { '8444': { TCPForward: '127.0.0.1:22' } } },
          },
        }),
      ),
    ).toEqual(new Set([443, 8443, 10000, 8444]));
    expect(serveListenerPorts('{}')).toEqual(new Set());
    expect(serveListenerPorts('')).toEqual(new Set());
  });
  test('an unreadable shape is not read as free ports', () => {
    expect(serveListenerPorts('{"TCP": []}')).toBeUndefined();
    expect(serveListenerPorts('not json')).toBeUndefined();
  });
});

describe('diagnoseStationReachability', () => {
  const diagnose = (
    tailscale: ReturnType<typeof daemon>,
    routes: {
      kind: 'lan' | 'tailscale' | 'tailscale-https';
      url: string;
    }[] = [],
  ) =>
    diagnoseStationReachability({
      runner: tailscale.runner,
      routes,
      loopbackOnly: routes.length === 0,
      apiPort: API_PORT,
    });

  test('serve-elsewhere on the recorded node, with the loopback listener named', async () => {
    expect(await diagnose(daemon())).toEqual({
      code: 'serve-elsewhere',
      listener: 'loopback',
      tailnetHost: HOST,
      published: [],
    });
  });
  test('not-published when Serve is empty', async () => {
    expect((await diagnose(daemon({ serve: {} }))).code).toBe('not-published');
  });
  test('reachable once an HTTPS route exists', async () => {
    expect(
      (
        await diagnose(daemon(), [
          { kind: 'tailscale-https', url: `https://${HOST}:8444` },
        ])
      ).code,
    ).toBe('reachable');
  });
  test('no-tailscale when the command is missing, lan-http-only with a LAN listener', async () => {
    expect(await diagnose(daemon({ absent: true }))).toEqual({
      code: 'no-tailscale',
      detail: 'not-installed',
      listener: 'loopback',
      published: [],
    });
    expect(
      await diagnose(daemon({ absent: true }), [
        { kind: 'lan', url: 'http://192.168.1.20:3481' },
      ]),
    ).toMatchObject({ code: 'lan-http-only', listener: 'network' });
  });
  test('magicdns-off with its detail', async () => {
    expect(
      await diagnose(daemon({ status: { ...STATUS, CertDomains: [] } })),
    ).toMatchObject({ code: 'magicdns-off', detail: 'https-off' });
  });
});

describe('publishStationOnTailnet', () => {
  const publish = (
    tailscale: ReturnType<typeof daemon>,
    probe: StationEndpointProbe = vi.fn(async () => 'same-station' as const),
    extra: Partial<Parameters<typeof publishStationOnTailnet>[0]> = {},
  ) =>
    publishStationOnTailnet({
      runner: tailscale.runner,
      apiPort: API_PORT,
      environmentId: 'env-this',
      probe,
      probeDeadlineMs: 0,
      probeIntervalMs: 0,
      ...extra,
    });

  test('takes 8444 when 443 and 8443 belong to other apps, then verifies it', async () => {
    const tailscale = daemon();
    const probe = vi.fn(async () => 'same-station' as const);
    expect(await publish(tailscale, probe)).toEqual({
      ok: true,
      origin: `https://${HOST}:8444`,
      configured: true,
    });
    expect(writes(tailscale.calls)).toEqual([
      ['serve', '--bg', '--https=8444', `http://127.0.0.1:${API_PORT}`],
    ]);
    // The probe dials this node's own Tailscale address, not its MagicDNS
    // name, which the host itself may not resolve.
    expect(probe).toHaveBeenCalledWith(
      `https://${HOST}:8444`,
      'env-this',
      TAILSCALE_IPS,
    );
    expect(tailscale.serve().Web?.[`${HOST}:443`]).toEqual(
      SERVE.Web[`${HOST}:443`],
    );
    expect(tailscale.serve().Web?.[`${HOST}:8443`]).toEqual(
      SERVE.Web[`${HOST}:8443`],
    );
    // Never Funnel.
    expect(tailscale.calls.flat().join(' ')).not.toMatch(/funnel/i);
  });

  test('takes 443 when Serve is empty', async () => {
    expect(await publish(daemon({ serve: {} }))).toMatchObject({
      origin: `https://${HOST}`,
    });
  });

  test('reuses a mapping already serving only this Station', async () => {
    const tailscale = daemon({
      serve: {
        TCP: { '9000': { HTTPS: true } },
        Web: {
          [`${HOST}:9000`]: {
            Handlers: { '/': { Proxy: `http://127.0.0.1:${API_PORT}` } },
          },
        },
      },
    });
    expect(await publish(tailscale)).toEqual({
      ok: true,
      origin: `https://${HOST}:9000`,
      configured: false,
    });
    expect(writes(tailscale.calls)).toEqual([]);
  });

  test('a different Station answering removes the new mapping again', async () => {
    const tailscale = daemon();
    expect(
      await publish(
        tailscale,
        vi.fn(async () => 'different-station' as const),
      ),
    ).toEqual({ ok: false, error: 'probe_mismatch' });
    expect(writes(tailscale.calls)).toEqual([
      ['serve', '--bg', '--https=8444', `http://127.0.0.1:${API_PORT}`],
      ['serve', '--https=8444', 'off'],
    ]);
    expect(tailscale.serve()).toEqual(SERVE);
  });

  test('an address that never answers is removed after the deadline', async () => {
    const tailscale = daemon();
    let clock = 0;
    const probe = vi.fn(async () => 'unreachable' as const);
    expect(
      await publish(tailscale, probe, {
        probeDeadlineMs: 3_000,
        probeIntervalMs: 1_000,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
    ).toEqual({ ok: false, error: 'probe_unreachable' });
    expect(probe).toHaveBeenCalledTimes(4);
    expect(writes(tailscale.calls).at(-1)).toEqual([
      'serve',
      '--https=8444',
      'off',
    ]);
  });

  test('refuses without a free port, without Tailscale, or with MagicDNS off', async () => {
    expect(await publish(daemon(), undefined, { ports: [443, 8443] })).toEqual({
      ok: false,
      error: 'no_free_port',
    });
    expect(await publish(daemon({ absent: true }))).toEqual({
      ok: false,
      error: 'tailscale_unavailable',
      detail: 'not-installed',
    });
    const off = daemon({
      status: {
        ...STATUS,
        CurrentTailnet: { ...STATUS.CurrentTailnet, MagicDNSEnabled: false },
      },
    });
    expect(await publish(off)).toEqual({
      ok: false,
      error: 'magicdns_off',
      detail: 'magicdns-off',
    });
    expect(writes(off.calls)).toEqual([]);
  });

  // Serve status reads during a publish: 1 chooses the port, 2 re-checks it
  // right before writing, 3+ confirm the write.
  const anotherStation = (port: string) => (serve: ServeConfig) => ({
    ...serve,
    TCP: { ...serve.TCP, [port]: { HTTPS: true } },
    Web: {
      ...serve.Web,
      [`${HOST}:${port}`]: {
        Handlers: { '/': { Proxy: 'http://127.0.0.1:3999' } },
      },
    },
  });

  test('refuses a port another Station took between choosing and writing it', async () => {
    const tailscale = daemon({
      before: { read: 2, change: anotherStation('8444') },
    });
    expect(await publish(tailscale)).toEqual({
      ok: false,
      error: 'port_taken',
    });
    expect(writes(tailscale.calls)).toEqual([]);
  });

  test('retries a status read that fails right after the write', async () => {
    const tailscale = daemon({ statusFailuresAfterWrite: 2 });
    const sleep = vi.fn(async () => undefined);
    expect(await publish(tailscale, undefined, { sleep })).toEqual({
      ok: true,
      origin: `https://${HOST}:8444`,
      configured: true,
    });
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  test('a write it cannot read back is reported as possibly shared, with the command that undoes it', async () => {
    const tailscale = daemon({ statusFailuresAfterWrite: 3 });
    const probe = vi.fn(async () => 'same-station' as const);
    expect(await publish(tailscale, probe)).toEqual({
      ok: false,
      error: 'serve_unverified',
      origin: `https://${HOST}:8444`,
      teardown: 'tailscale serve --https=8444 off',
    });
    // Not removed blind, and never advertised unverified.
    expect(writes(tailscale.calls)).toEqual([
      ['serve', '--bg', '--https=8444', `http://127.0.0.1:${API_PORT}`],
    ]);
    expect(probe).not.toHaveBeenCalled();
  });

  test('leaves a listener someone else put on the port, and says when it may still be this Station', async () => {
    const replaced = daemon({
      before: { read: 3, change: anotherStation('8444') },
    });
    expect(await publish(replaced)).toEqual({
      ok: false,
      error: 'serve_failed',
    });
    expect(writes(replaced.calls).at(-1)?.[2]).not.toBe('off');

    const funnelled = daemon({
      before: {
        read: 3,
        change: (serve) => ({
          ...serve,
          AllowFunnel: { [`${HOST}:8444`]: true },
        }),
      },
    });
    expect(await publish(funnelled)).toEqual({
      ok: false,
      error: 'serve_unverified',
      origin: `https://${HOST}:8444`,
      teardown: 'tailscale serve --https=8444 off',
    });
    expect(writes(funnelled.calls)).toHaveLength(1);
  });

  test('a removal that fails after a failed probe is reported, not claimed', async () => {
    const tailscale = daemon({ offFails: true });
    expect(
      await publish(
        tailscale,
        vi.fn(async () => 'different-station' as const),
      ),
    ).toEqual({
      ok: false,
      error: 'remove_failed',
      origin: `https://${HOST}:8444`,
      teardown: 'tailscale serve --https=8444 off',
    });
    expect(tailscale.serve().Web?.[`${HOST}:8444`]).toBeDefined();
  });
});

describe('unpublishStationFromTailnet', () => {
  test('removes only a listener serving this Station alone', async () => {
    const tailscale = daemon();
    expect(
      await unpublishStationFromTailnet({
        runner: tailscale.runner,
        apiPort: API_PORT,
        origin: `https://${HOST}:8443`,
      }),
    ).toEqual({ ok: false, error: 'not_owned' });
    expect(writes(tailscale.calls)).toEqual([]);

    await publishStationOnTailnet({
      runner: tailscale.runner,
      apiPort: API_PORT,
      environmentId: 'env-this',
      probe: async () => 'same-station',
    });
    expect(
      await unpublishStationFromTailnet({
        runner: tailscale.runner,
        apiPort: API_PORT,
        origin: `https://${HOST}:8444`,
      }),
    ).toEqual({ ok: true });
    expect(tailscale.serve()).toEqual(SERVE);
  });

  test('a removal Tailscale refuses names the address and the command', async () => {
    const tailscale = daemon({
      offFails: true,
      serve: {
        TCP: { '8444': { HTTPS: true } },
        Web: {
          [`${HOST}:8444`]: {
            Handlers: { '/': { Proxy: `http://127.0.0.1:${API_PORT}` } },
          },
        },
      },
    });
    expect(
      await unpublishStationFromTailnet({
        runner: tailscale.runner,
        apiPort: API_PORT,
        origin: `https://${HOST}:8444`,
      }),
    ).toEqual({
      ok: false,
      error: 'remove_failed',
      origin: `https://${HOST}:8444`,
      teardown: 'tailscale serve --https=8444 off',
    });
  });
});

describe('createTailscaleRunner', () => {
  test('tries the macOS app bundle first, then PATH', async () => {
    const tried: string[] = [];
    const runner = createTailscaleRunner({
      platform: 'darwin',
      execute: async (executable) => {
        tried.push(executable);
        return executable === TAILSCALE_MACOS_APP_CLI
          ? { stdout: '', stderr: '', exitCode: null, unavailable: true }
          : ok('{}');
      },
    });
    expect(await runner(['serve', 'status', '--json'])).toEqual(ok('{}'));
    expect(tried).toEqual([TAILSCALE_MACOS_APP_CLI, 'tailscale']);
  });
  test('reports unavailable only when no executable exists', async () => {
    const absent = createTailscaleRunner({
      platform: 'linux',
      execute: async () => ({
        stdout: '',
        stderr: '',
        exitCode: null,
        unavailable: true,
      }),
    });
    expect((await absent(['status'])).unavailable).toBe(true);
    const failing = createTailscaleRunner({
      platform: 'darwin',
      execute: async (executable) =>
        executable === TAILSCALE_MACOS_APP_CLI
          ? { stdout: '', stderr: 'denied', exitCode: 1 }
          : { stdout: '', stderr: '', exitCode: null, unavailable: true },
    });
    expect(await failing(['status'])).toEqual({
      stdout: '',
      stderr: 'denied',
      exitCode: 1,
    });
  });
});

describe('createStationEndpointProbe', () => {
  // A real TLS server for `logical.test`, a name no resolver answers (RFC
  // 6761): the probe reaches it only by dialling the address it is given
  // while keeping the name for SNI, the certificate check and Host, which is
  // how it reaches this node when the host cannot resolve its own MagicDNS
  // name.
  const fixture = (name: string) =>
    readFileSync(
      new URL(
        `../../../../packages/cli/src/__tests__/fixtures/${name}`,
        import.meta.url,
      ),
    );
  const cert = fixture('logical.test-cert.pem');
  let server: Server;
  let origin: string;
  const hosts: (string | undefined)[] = [];
  let body = JSON.stringify({ schemaVersion: 1, environmentId: 'env-this' });
  // When set, the answer never finishes: one byte at this interval, always
  // inside any idle timeout.
  let dribbleEveryMs: number | undefined;
  let joinStatus = 404;
  let accountIssuer = '';
  const received: { url?: string; credential?: string }[] = [];

  beforeAll(async () => {
    server = createServer(
      { cert, key: fixture('logical.test-key.pem') },
      (request, response) => {
        hosts.push(request.headers.host);
        received.push({
          url: request.url,
          credential: request.headers.authorization ?? request.headers.cookie,
        });
        if (request.url === '/account/join') {
          response
            .writeHead(joinStatus, {
              'content-type': 'text/html; charset=utf-8',
            })
            .end(
              '<meta name="station-eager-entry" content="main" /><div id="root"></div>',
            );
          return;
        }
        if (request.url === '/api/account-auth') {
          response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(
              JSON.stringify({
                data: {
                  issuer: accountIssuer,
                  login: { kind: 'username-password' },
                },
              }),
            );
          return;
        }
        if (request.url !== '/.well-known/station/v1') {
          response.writeHead(404).end();
          return;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        if (dribbleEveryMs !== undefined) {
          response.write('{');
          const drip = setInterval(() => response.write(' '), dribbleEveryMs);
          response.on('close', () => clearInterval(drip));
          return;
        }
        response.end(body);
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    origin = `https://logical.test:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const probe = createStationEndpointProbe({ ca: cert, timeoutMs: 3_000 });

  test('an API-only origin works for pairing but an invitation requires the UI and matching password issuer', async () => {
    const invite = createStationInvitationProbe({ ca: cert, timeoutMs: 3000 });
    const check = () => invite(origin, 'env-this', ['127.0.0.1']);
    body = JSON.stringify({ environmentId: 'env-this' });
    accountIssuer = 'urn:station:local-accounts:env-this';
    expect(await probe(origin, 'env-this', ['127.0.0.1'])).toBe('same-station');
    expect(await check()).toBe('unreachable');
    joinStatus = 302;
    expect(await check()).toBe('unreachable');
    joinStatus = 200;
    accountIssuer = 'urn:station:local-accounts:unrelated';
    expect(await check()).toBe('unreachable');
    accountIssuer = 'urn:station:local-accounts:env-this';
    received.length = 0;
    expect(await check()).toBe('same-station');
    expect(received.map((request) => request.url).sort()).toEqual([
      '/.well-known/station/v1',
      '/account/join',
      '/api/account-auth',
    ]);
    expect(received.every((request) => request.credential === undefined)).toBe(
      true,
    );
  });

  test('dials the given Tailscale address and verifies the name', async () => {
    body = JSON.stringify({ schemaVersion: 1, environmentId: 'env-this' });
    await expect(probe(origin, 'env-this', ['127.0.0.1'])).resolves.toBe(
      'same-station',
    );
    expect(hosts.at(-1)).toBe(new URL(origin).host);
    await expect(probe(origin, 'env-other', ['127.0.0.1'])).resolves.toBe(
      'different-station',
    );
  });

  test('prefers the IPv4 address', async () => {
    await expect(probe(origin, 'env-this', ['::1', '127.0.0.1'])).resolves.toBe(
      'same-station',
    );
  });

  test('without an address it falls back to DNS, which cannot find this name', async () => {
    await expect(probe(origin, 'env-this', [])).resolves.toBe('unreachable');
  });

  test('refuses a certificate for another name', async () => {
    const wrongName = origin.replace('logical.test', 'other.test');
    await expect(probe(wrongName, 'env-this', ['127.0.0.1'])).resolves.toBe(
      'unreachable',
    );
  });

  test('an answer that never finishes is cut off at the overall deadline', async () => {
    dribbleEveryMs = 50;
    try {
      const bounded = createStationEndpointProbe({ ca: cert, timeoutMs: 400 });
      const started = performance.now();
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const answer = await Promise.race([
        bounded(origin, 'env-this', ['127.0.0.1']),
        new Promise<'still running'>((resolve) => {
          watchdog = setTimeout(() => resolve('still running'), 2_500);
        }),
      ]).finally(() => clearTimeout(watchdog));
      expect(answer).toBe('unreachable');
      expect(performance.now() - started).toBeGreaterThanOrEqual(350);
    } finally {
      dribbleEveryMs = undefined;
    }
  });

  test('a non-JSON answer is unreachable, not a match', async () => {
    body = 'not json';
    await expect(probe(origin, 'env-this', ['127.0.0.1'])).resolves.toBe(
      'unreachable',
    );
    body = JSON.stringify({ schemaVersion: 1, environmentId: 'env-this' });
  });
});
