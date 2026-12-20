import {
  createTailscaleCli,
  parseMagicDnsHost,
  parseServeOwnedOrigins,
  parseServePublicOrigins,
  TAILSCALE_MACOS_APP_CLI,
  type TailscaleCliResult,
} from '@kontourai/station-shared/tailscale';
import { describe, expect, test } from 'vitest';
import {
  createPublicIngressOriginResolver,
  inspectServePort,
} from '../public-ingress-origin.js';

/**
 * Captured verbatim from `tailscale status --json` / `tailscale serve status
 * --json` on a real node (fields this code does not read are trimmed). The
 * shapes are the contract: a hand-invented fixture would prove only that the
 * parser matches itself.
 */
const STATUS_JSON = JSON.stringify({
  Self: { DNSName: 'station.example.ts.net.', Online: true },
});

const SERVE_JSON = JSON.stringify({
  TCP: { '443': { HTTPS: true }, '8090': { HTTPS: true } },
  Web: {
    'station.example.ts.net:443': {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
    },
    'station.example.ts.net:8090': {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:8080' } },
    },
  },
});

/** SERVE_JSON after Station published itself on the free port 8444 (#6048). */
const SERVE_PUBLISHED_JSON = JSON.stringify({
  TCP: { ...JSON.parse(SERVE_JSON).TCP, '8444': { HTTPS: true } },
  Web: {
    ...JSON.parse(SERVE_JSON).Web,
    'station.example.ts.net:8444': {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
    },
  },
});

describe('parseMagicDnsHost', () => {
  test('reads the node name and drops the trailing dot', () => {
    expect(parseMagicDnsHost(STATUS_JSON)).toBe('station.example.ts.net');
  });

  test('refuses a node that is offline, unnamed, or not a ts.net host', () => {
    // Each is a case where publishing an endpoint would hand a device an
    // address that does not belong to this node.
    expect(
      parseMagicDnsHost(
        JSON.stringify({
          Self: { DNSName: 'station.example.ts.net.', Online: false },
        }),
      ),
    ).toBeUndefined();
    expect(parseMagicDnsHost(JSON.stringify({ Self: {} }))).toBeUndefined();
    expect(
      parseMagicDnsHost(
        JSON.stringify({ Self: { DNSName: 'evil.example.com.' } }),
      ),
    ).toBeUndefined();
    expect(parseMagicDnsHost('not json')).toBeUndefined();
    expect(parseMagicDnsHost(JSON.stringify({}))).toBeUndefined();
  });
});

describe('parseServePublicOrigins', () => {
  const host = 'station.example.ts.net';

  test('finds the origin serving the UI proxy port', () => {
    // The topology that actually ships: serve fronts the UI proxy, which
    // forwards the pairing paths to the API.
    expect(parseServePublicOrigins(SERVE_JSON, host, [3141, 3000])).toEqual([
      'https://station.example.ts.net',
    ]);
  });

  test('finds the origin serving the API port directly', () => {
    const serve = JSON.stringify({
      Web: {
        [`${host}:443`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3141' } },
        },
      },
    });
    expect(parseServePublicOrigins(serve, host, [3141, 3000])).toEqual([
      'https://station.example.ts.net',
    ]);
  });

  test('keeps a non-default serve port in the origin', () => {
    const serve = JSON.stringify({
      Web: {
        [`${host}:8443`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
        },
      },
    });
    expect(parseServePublicOrigins(serve, host, [3000])).toEqual([
      'https://station.example.ts.net:8443',
    ]);
  });

  test('ignores mappings that are not this Station', () => {
    // A serve config routinely carries unrelated mappings; claiming one of
    // them would publish another service's address as a pairing endpoint.
    expect(parseServePublicOrigins(SERVE_JSON, host, [3141])).toBeUndefined();
  });

  test('ignores a mapping published for a different host', () => {
    const serve = JSON.stringify({
      Web: {
        'other-node.example.ts.net:443': {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
        },
      },
    });
    expect(parseServePublicOrigins(serve, host, [3000])).toBeUndefined();
  });

  test('ignores a mapping that only serves a subpath', () => {
    // The device resolves pairing paths against the origin, so a prefixed
    // mount would send it somewhere that does not answer.
    const serve = JSON.stringify({
      Web: {
        [`${host}:443`]: {
          Handlers: { '/station': { Proxy: 'http://127.0.0.1:3000' } },
        },
      },
    });
    expect(parseServePublicOrigins(serve, host, [3000])).toBeUndefined();
  });

  test('ignores a proxy target that is not loopback', () => {
    const serve = JSON.stringify({
      Web: {
        [`${host}:443`]: {
          Handlers: { '/': { Proxy: 'http://10.0.0.5:3000' } },
        },
      },
    });
    expect(parseServePublicOrigins(serve, host, [3000])).toBeUndefined();
  });

  test('prefers the default HTTPS port when several listeners reach it', () => {
    const serve = JSON.stringify({
      Web: {
        [`${host}:8443`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
        },
        [`${host}:443`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
        },
      },
    });
    expect(parseServePublicOrigins(serve, host, [3000])).toEqual([
      'https://station.example.ts.net',
      'https://station.example.ts.net:8443',
    ]);
  });

  test('retains every daemon-validated listener targeting the same local port', () => {
    // A live node may deliberately publish several HTTPS listeners for one
    // Station server. The direct route must match its exact Host rather than
    // silently selecting the canonical first listener.
    const serve = JSON.stringify({
      Web: {
        [`${host}:8444`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:38141' } },
        },
        [`${host}:3773`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:38141' } },
        },
      },
    });

    expect(parseServePublicOrigins(serve, host, [38141])).toEqual([
      'https://station.example.ts.net:3773',
      'https://station.example.ts.net:8444',
    ]);
  });

  test('survives malformed serve output', () => {
    expect(parseServePublicOrigins('not json', host, [3000])).toBeUndefined();
    expect(
      parseServePublicOrigins(JSON.stringify({}), host, [3000]),
    ).toBeUndefined();
  });
});

describe('parseServeOwnedOrigins', () => {
  const owned = (config: Record<string, unknown>) =>
    parseServeOwnedOrigins(
      JSON.stringify(config),
      'station.example.ts.net',
      [3000, 3141],
    );
  const web = {
    'station.example.ts.net:443': {
      Handlers: {
        '/': { Proxy: 'http://127.0.0.1:3000' },
        '/api/': { Proxy: 'http://localhost:3141' },
      },
    },
  };

  test('owns an origin whose every handler is this Station', () => {
    expect(owned({ TCP: { '443': { HTTPS: true } }, Web: web })).toEqual([
      'https://station.example.ts.net',
    ]);
    // Same daemon snapshot as the endpoint resolver: owned is a subset.
    expect(owned(JSON.parse(SERVE_JSON))).toEqual([
      'https://station.example.ts.net',
    ]);
  });

  test('disowns an origin a foreground session or a raw TCP forward can override', () => {
    expect(
      owned({
        Web: web,
        Foreground: {
          session: {
            Web: {
              'station.example.ts.net:443': {
                Handlers: { '/': { Proxy: 'http://127.0.0.1:9000' } },
              },
            },
          },
        },
      }),
    ).toEqual([]);
    expect(
      owned({
        Web: web,
        Foreground: {
          session: { AllowFunnel: { 'station.example.ts.net:443': true } },
        },
      }),
    ).toEqual([]);
    expect(
      owned({ TCP: { '443': { TCPForward: '127.0.0.1:22' } }, Web: web }),
    ).toEqual([]);
  });

  test('a disowned origin remains a valid pairing endpoint', () => {
    const config = {
      Web: web,
      AllowFunnel: { 'station.example.ts.net:443': true },
    };
    expect(owned(config)).toEqual([]);
    expect(
      parseServePublicOrigins(
        JSON.stringify(config),
        'station.example.ts.net',
        [3000],
      ),
    ).toEqual(['https://station.example.ts.net']);
  });
});

describe('createPublicIngressOriginResolver', () => {
  function cliFrom(
    responses: Record<string, TailscaleCliResult>,
    calls: string[][] = [],
  ) {
    return {
      calls,
      cli: async (args: readonly string[]) => {
        calls.push([...args]);
        return responses[args.join(' ')] ?? { stdout: '', exitCode: 1 };
      },
    };
  }

  const ok = {
    'status --json': { stdout: STATUS_JSON, exitCode: 0 },
    'serve status --json': { stdout: SERVE_JSON, exitCode: 0 },
  } satisfies Record<string, TailscaleCliResult>;

  test('isOwnedOrigin matches only the exact canonical owned origin', async () => {
    const { cli, calls } = cliFrom(ok);
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
    });
    // Refused without a lookup: not HTTPS, not canonical, not a tailnet name.
    for (const origin of [
      'http://station.example.ts.net',
      'https://station.example.ts.net:443',
      'https://station.example.ts.net/',
      'https://station.example.com',
      'null',
    ]) {
      await expect(resolver.isOwnedOrigin(origin)).resolves.toBe(false);
    }
    expect(calls).toEqual([]);
    await expect(
      resolver.isOwnedOrigin('https://station.example.ts.net'),
    ).resolves.toBe(true);
    // :8090 serves port 8080, which is not this Station.
    await expect(
      resolver.isOwnedOrigin('https://station.example.ts.net:8090'),
    ).resolves.toBe(false);
  });

  test('resolves the origin from the daemon', async () => {
    const { cli } = cliFrom(ok);
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3141, 3000],
      cli,
    });
    await expect(resolver.resolve()).resolves.toEqual([
      'https://station.example.ts.net',
    ]);
  });

  test('resolveOwned offers only the origins this Station owns, from the same cached lookup (#6048)', async () => {
    // :443 serves this Station alone; :8443 also hands /other/ to another
    // app, so a page there is refused as Origin and must not be offered.
    const serve = JSON.stringify({
      TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
      Web: {
        'station.example.ts.net:443': {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } },
        },
        'station.example.ts.net:8443': {
          Handlers: {
            '/': { Proxy: 'http://127.0.0.1:3000' },
            '/other/': { Proxy: 'http://127.0.0.1:5000' },
          },
        },
      },
    });
    const { cli, calls } = cliFrom({
      'status --json': { stdout: STATUS_JSON, exitCode: 0 },
      'serve status --json': { stdout: serve, exitCode: 0 },
    });
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
    });
    await expect(resolver.resolve()).resolves.toEqual([
      'https://station.example.ts.net',
      'https://station.example.ts.net:8443',
    ]);
    await expect(resolver.resolveOwned()).resolves.toEqual([
      'https://station.example.ts.net',
    ]);
    // One daemon read answered both.
    expect(calls).toHaveLength(2);
  });

  test('resolveOwned is undefined when Serve shares every Station origin with another app', async () => {
    const serve = JSON.stringify({
      TCP: { '443': { HTTPS: true } },
      Web: {
        'station.example.ts.net:443': {
          Handlers: {
            '/': { Proxy: 'http://127.0.0.1:3000' },
            '/other/': { Proxy: 'http://127.0.0.1:5000' },
          },
        },
      },
    });
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli: cliFrom({
        'status --json': { stdout: STATUS_JSON, exitCode: 0 },
        'serve status --json': { stdout: serve, exitCode: 0 },
      }).cli,
    });
    await expect(resolver.resolve()).resolves.toEqual([
      'https://station.example.ts.net',
    ]);
    await expect(resolver.resolveOwned()).resolves.toBeUndefined();
  });

  test('reports the MagicDNS name from the same cached lookup, even without Serve', async () => {
    const calls: string[][] = [];
    const { cli } = cliFrom(
      { 'status --json': { stdout: STATUS_JSON, exitCode: 0 } },
      calls,
    );
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
    });
    await expect(resolver.resolve()).resolves.toBeUndefined();
    await expect(resolver.magicDnsHost()).resolves.toBe(
      'station.example.ts.net',
    );
    expect(calls).toHaveLength(2);
  });

  test('caches within the TTL and re-reads after it', async () => {
    // An operator can change `tailscale serve` while Station runs, so a value
    // pinned forever would go silently stale; a value never cached would
    // spawn two processes per pairing request.
    const calls: string[][] = [];
    const { cli } = cliFrom(ok, calls);
    let clock = 1_000;
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
      ttlMs: 30_000,
      now: () => clock,
    });
    await resolver.resolve();
    await resolver.resolve();
    expect(calls).toHaveLength(2);
    clock += 30_001;
    await resolver.resolve();
    expect(calls).toHaveLength(4);
  });

  test('caches an unresolved lookup too, so an absent CLI is not re-spawned', async () => {
    const calls: string[][] = [];
    const { cli } = cliFrom(
      { 'status --json': { stdout: '', exitCode: null } },
      calls,
    );
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
      now: () => 5_000,
    });
    await expect(resolver.resolve()).resolves.toBeUndefined();
    await expect(resolver.resolve()).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  test('never throws when the CLI misbehaves', async () => {
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli: async () => {
        throw new Error('spawn EPERM');
      },
    });
    await expect(resolver.resolve()).resolves.toBeUndefined();
  });

  test('collapses concurrent lookups into one', async () => {
    const calls: string[][] = [];
    const { cli } = cliFrom(ok, calls);
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
      now: () => 0,
    });
    const [first, second] = await Promise.all([
      resolver.resolve(),
      resolver.resolve(),
    ]);
    expect(first).toEqual(['https://station.example.ts.net']);
    expect(second).toBe(first);
    expect(calls).toHaveLength(2);
  });
  test('invalidate keeps a lookup that was already running from caching its stale answer (#6048)', async () => {
    // Station publishes itself on Serve while an admission lookup (one per
    // UI POST) is mid-flight. That lookup read the configuration before the
    // publish; without the generation guard it would land in both caches
    // and hide the new origin from routes for 30 s and from admission for 1 s.
    const published = 'https://station.example.ts.net:8444';
    let serveJson = SERVE_JSON;
    let releaseStale: (() => void) | undefined;
    let staleServeRead: (() => void) | undefined;
    const staleServeReadStarted = new Promise<void>((resolve) => {
      staleServeRead = resolve;
    });
    let serveReads = 0;
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      now: () => 0,
      cli: async (args) => {
        if (args.join(' ') === 'status --json')
          return { stdout: STATUS_JSON, exitCode: 0 };
        serveReads += 1;
        const answer = serveJson;
        if (serveReads === 1) {
          // The first Serve read stalls with the pre-publish configuration.
          staleServeRead?.();
          await new Promise<void>((resolve) => {
            releaseStale = resolve;
          });
        }
        return { stdout: answer, exitCode: 0 };
      },
    });

    const stale = resolver.isOwnedOrigin(published);
    await staleServeReadStarted;
    serveJson = SERVE_PUBLISHED_JSON;
    resolver.invalidate();
    // A caller after the invalidation does not join the stale lookup.
    const fresh = resolver.isOwnedOrigin(published);
    releaseStale?.();
    await expect(stale).resolves.toBe(false);
    await expect(fresh).resolves.toBe(true);

    // Neither cache holds the pre-publish snapshot.
    await expect(resolver.resolve()).resolves.toContain(published);
    await expect(resolver.isOwnedOrigin(published)).resolves.toBe(true);
    await expect(resolver.ownedOrigins()).resolves.toContain(published);
  });

  test('invalidate after the stale lookup settles still drops what it cached', async () => {
    const published = 'https://station.example.ts.net:8444';
    let serveJson = SERVE_JSON;
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      now: () => 0,
      cli: async (args) =>
        args.join(' ') === 'status --json'
          ? { stdout: STATUS_JSON, exitCode: 0 }
          : { stdout: serveJson, exitCode: 0 },
    });
    await expect(resolver.isOwnedOrigin(published)).resolves.toBe(false);
    await expect(resolver.resolve()).resolves.not.toContain(published);
    serveJson = SERVE_PUBLISHED_JSON;
    resolver.invalidate();
    await expect(resolver.resolve()).resolves.toContain(published);
    await expect(resolver.isOwnedOrigin(published)).resolves.toBe(true);
  });
});

describe('Tailscale CLI executable discovery', () => {
  test('outside macOS it invokes only the ordinary PATH command', async () => {
    const calls: string[] = [];
    const cli = createTailscaleCli({
      platform: 'linux',
      execute: async (executable) => {
        calls.push(executable);
        return { stdout: '', exitCode: null };
      },
    });

    await expect(cli(['status', '--json'])).resolves.toEqual({
      stdout: '',
      exitCode: null,
    });
    expect(calls).toEqual(['tailscale']);
  });

  test('uses the official macOS app-bundle binary when the GUI PATH has no tailscale command', async () => {
    const calls: string[] = [];
    const cli = createTailscaleCli({
      platform: 'darwin',
      execute: async (executable) => {
        calls.push(executable);
        return { stdout: STATUS_JSON, exitCode: 0 };
      },
    });

    await expect(cli(['status', '--json'])).resolves.toEqual({
      stdout: STATUS_JSON,
      exitCode: 0,
    });
    expect(calls).toEqual([TAILSCALE_MACOS_APP_CLI]);
  });

  test.each([
    // The executor reports a missing, non-executable, or timed-out command
    // alike: no exit code.
    ['unrunnable', { stdout: '', exitCode: null }],
    ['non-zero', { stdout: 'daemon unavailable', exitCode: 1 }],
  ] as const)(
    'falls back from a %s official candidate and remains fail-closed when PATH also fails',
    async (_label, official) => {
      const calls: string[] = [];
      const cli = createTailscaleCli({
        platform: 'darwin',
        execute: async (executable) => {
          calls.push(executable);
          return executable === TAILSCALE_MACOS_APP_CLI
            ? official
            : { stdout: '', exitCode: null };
        },
      });

      await expect(cli(['status', '--json'])).resolves.toEqual({
        stdout: '',
        exitCode: null,
      });
      expect(calls).toEqual([TAILSCALE_MACOS_APP_CLI, 'tailscale']);
    },
  );

  test('falls back to the ordinary PATH installation without executing any caller-controlled candidate', async () => {
    const calls: string[] = [];
    const cli = createTailscaleCli({
      platform: 'darwin',
      execute: async (executable) => {
        calls.push(executable);
        return executable === TAILSCALE_MACOS_APP_CLI
          ? { stdout: '', exitCode: null }
          : { stdout: STATUS_JSON, exitCode: 0 };
      },
    });

    await expect(cli(['status', '--json'])).resolves.toEqual({
      stdout: STATUS_JSON,
      exitCode: 0,
    });
    expect(calls).toEqual([TAILSCALE_MACOS_APP_CLI, 'tailscale']);
  });

  test('resolves a real Serve origin through PATH fallback when the app-bundle command is unavailable', async () => {
    const calls: string[] = [];
    const cli = createTailscaleCli({
      platform: 'darwin',
      execute: async (executable, args) => {
        calls.push(`${executable} ${args.join(' ')}`);
        if (executable === TAILSCALE_MACOS_APP_CLI)
          return { stdout: '', exitCode: null };
        return args[0] === 'status'
          ? { stdout: STATUS_JSON, exitCode: 0 }
          : { stdout: SERVE_JSON, exitCode: 0 };
      },
    });
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3141, 3000],
      cli,
    });

    await expect(resolver.resolve()).resolves.toEqual([
      'https://station.example.ts.net',
    ]);
    expect(calls).toEqual([
      `${TAILSCALE_MACOS_APP_CLI} status --json`,
      'tailscale status --json',
      `${TAILSCALE_MACOS_APP_CLI} serve status --json`,
      'tailscale serve status --json',
    ]);
  });

  test('fails closed on malformed successful CLI output instead of treating another executable as its result', async () => {
    const calls: string[] = [];
    const cli = createTailscaleCli({
      platform: 'darwin',
      execute: async (executable) => {
        calls.push(executable);
        return executable === TAILSCALE_MACOS_APP_CLI
          ? { stdout: 'not json', exitCode: 0 }
          : { stdout: STATUS_JSON, exitCode: 0 };
      },
    });
    const resolver = createPublicIngressOriginResolver({
      localPorts: [3000],
      cli,
    });

    await expect(resolver.resolve()).resolves.toBeUndefined();
    expect(calls).toEqual([TAILSCALE_MACOS_APP_CLI]);
  });

  test.each([
    ['missing', { stdout: '', exitCode: null, unavailable: true }, true],
    [
      'not executable',
      { stdout: '', exitCode: null, notExecutable: true },
      true,
    ],
    ['non-zero', { stdout: 'denied', exitCode: 7 }, false],
    ['timed out', { stdout: '', exitCode: null }, false],
  ] as const)(
    "fallThrough 'unavailable' moves past a %s candidate only when it could not run",
    async (_label, official, fallsThrough) => {
      const calls: string[] = [];
      const cli = createTailscaleCli({
        platform: 'darwin',
        fallThrough: 'unavailable',
        execute: async (executable) => {
          calls.push(executable);
          return executable === TAILSCALE_MACOS_APP_CLI
            ? official
            : { stdout: 'path', exitCode: 0 };
        },
      });

      const result = await cli(['serve', '--bg', '--https=443', 'x']);

      if (fallsThrough) {
        expect(result).toEqual({ stdout: 'path', exitCode: 0 });
        expect(calls).toEqual([TAILSCALE_MACOS_APP_CLI, 'tailscale']);
      } else {
        // The real result, exit code included, and no second install.
        expect(result).toEqual(official);
        expect(calls).toEqual([TAILSCALE_MACOS_APP_CLI]);
      }
    },
  );

  test('returns no successful result when an executor throws', async () => {
    const cli = createTailscaleCli({
      platform: 'darwin',
      execute: async () => {
        throw new Error('hostile executor');
      },
    });

    await expect(cli(['status', '--json'])).resolves.toEqual({
      stdout: '',
      exitCode: null,
    });
  });
});

describe('negative Serve exposure proof', () => {
  test.each([
    [
      {
        TCP: { '443': { HTTPS: true } },
        Web: {
          'any.test:443': {
            Handlers: { '/sub': { Proxy: 'http://localhost:43141/path' } },
          },
        },
      },
      'mapped',
    ],
    [{ TCP: { '443': { TCPForward: '127.0.0.1:43141' } } }, 'mapped'],
    [
      { Web: { 'host:443': { Handlers: { '/': { Proxy: '43141' } } } } },
      'mapped',
    ],
    [
      { Web: { 'host:443': { Handlers: { '/': { Proxy: '43142' } } } } },
      'clear',
    ],
    [{ TCP: { '443': { TCPForward: '43141' } } }, 'mapped'],
    [
      {
        Foreground: {
          session: { TCP: { '443': { TCPForward: '[::1]:43141' } } },
        },
      },
      'mapped',
    ],
    [
      {
        Web: {
          'host:443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:43142' } },
          },
        },
      },
      'clear',
    ],
    [{ Web: 'bad' }, 'unverifiable'],
    [{ FutureForwarder: '127.0.0.1:43141' }, 'unverifiable'],
  ])(
    'inspects all subpaths/TCP/foreground mappings and refuses unknown schemas %j',
    async (config, expected) => {
      expect(
        await inspectServePort(43141, async () => ({
          stdout: JSON.stringify(config),
          exitCode: 0,
        })),
      ).toBe(expected);
    },
  );
  test('absent CLI is clear, installed failure or malformed status is not', async () => {
    expect(
      await inspectServePort(43141, async () => ({
        stdout: '',
        exitCode: null,
        unavailable: true,
      })),
    ).toBe('clear');
    for (const result of [
      { stdout: '', exitCode: null },
      { stdout: '', exitCode: 1 },
      { stdout: 'not json', exitCode: 0 },
      { stdout: 'null', exitCode: 0 },
    ])
      expect(await inspectServePort(43141, async () => result)).toBe(
        'unverifiable',
      );
    const fallback = createTailscaleCli({
      platform: 'darwin',
      execute: async (executable) => ({
        stdout: '',
        exitCode: executable === 'tailscale' ? null : 1,
        unavailable: executable === 'tailscale',
      }),
    });
    expect(await inspectServePort(43141, fallback)).toBe('unverifiable');
  });
});
