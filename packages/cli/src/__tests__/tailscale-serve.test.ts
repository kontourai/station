import { TAILSCALE_MACOS_APP_CLI } from '@kontourai/station-shared/tailscale';
import { describe, expect, test, vi } from 'vitest';
import {
  createTailscaleCommand,
  resolveTailscaleOfferEndpoint,
  type TailscaleCommand,
} from '../commands/tailscale-serve.js';

const LOCAL_API = 'http://127.0.0.1:43141';
const ORIGIN = 'https://station.tailnet.ts.net';
const ENVIRONMENT_ID = 'environment-local';

function status() {
  return JSON.stringify({
    Self: { DNSName: 'station.tailnet.ts.net.', Online: true },
  });
}

function emptyServe() {
  return JSON.stringify({ Web: {} });
}

function serveTo(proxy: string) {
  return JSON.stringify({
    Web: {
      'station.tailnet.ts.net:443': {
        Handlers: { '/': { Proxy: proxy } },
      },
    },
  });
}

function canonicalHttpsServeTo(proxy: string) {
  return JSON.stringify({
    TCP: { '443': { HTTPS: true } },
    Web: {
      'station.tailnet.ts.net:443': {
        Handlers: { '/': { Proxy: proxy } },
      },
    },
  });
}

function commandWith(serveStatus: string): TailscaleCommand & {
  calls: string[][];
} {
  const calls: string[][] = [];
  const command = (async (args) => {
    calls.push([...args]);
    if (args[0] === 'status')
      return { exitCode: 0, stdout: status(), stderr: '' };
    if (args[0] === 'serve' && args[1] === 'status') {
      return { exitCode: 0, stdout: serveStatus, stderr: '' };
    }
    if (args[0] === 'serve') return { exitCode: 0, stdout: '', stderr: '' };
    throw new Error(`unexpected tailscale args: ${args.join(' ')}`);
  }) as TailscaleCommand & { calls: string[][] };
  command.calls = calls;
  return command;
}

describe('Tailscale Serve pairing endpoint', () => {
  test('publishes a missing HTTPS mapping to the current Station server port', async () => {
    const command = commandWith(emptyServe());

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'unreachable' },
    });

    expect(result).toEqual({ endpoint: ORIGIN, configured: true });
    expect(command.calls).toContainEqual([
      'serve',
      '--bg',
      '--https=443',
      'http://127.0.0.1:43141',
    ]);
  });

  test('preserves an IPv6 loopback publish target', async () => {
    const command = commandWith(emptyServe());
    await resolveTailscaleOfferEndpoint({
      localApiBase: 'http://[::1]:43141',
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'unreachable' },
    });
    expect(command.calls.at(-1)).toEqual([
      'serve',
      '--bg',
      '--https=443',
      'http://[::1]:43141',
    ]);
  });

  test.each([8441, 8442, 8444])(
    'publishes and returns alternate HTTPS port %i',
    async (servePort) => {
      const command = commandWith(emptyServe());
      const result = await resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort,
        dependencies: { command, probe: async () => 'unreachable' },
      });
      expect(result).toEqual({
        endpoint: `${ORIGIN}:${servePort}`,
        configured: true,
      });
      expect(command.calls).toContainEqual([
        'serve',
        '--bg',
        `--https=${servePort}`,
        'http://127.0.0.1:43141',
      ]);
    },
  );

  test('leaves a nonselected HTTPS listener untouched', async () => {
    const command = commandWith(serveTo(LOCAL_API));
    await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      servePort: 8444,
      dependencies: { command, probe: async () => 'unreachable' },
    });
    expect(command.calls.at(-1)).toEqual([
      'serve',
      '--bg',
      '--https=8444',
      'http://127.0.0.1:43141',
    ]);
  });

  test('refuses a Funnel mapping on the selected listener', async () => {
    const command = commandWith(
      JSON.stringify({
        Web: {
          'station.tailnet.ts.net:8444': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
        AllowFunnel: { 'station.tailnet.ts.net:8444': true },
      }),
    );
    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 8444,
        dependencies: { command, probe: async () => 'same-station' },
      }),
    ).rejects.toThrow(/foreign or unrecognized/);
    expect(command.calls).toHaveLength(2);
  });

  test('refuses case-variant selected Funnel entries', async () => {
    const command = commandWith(
      JSON.stringify({
        Web: {
          'station.tailnet.ts.net:8444': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
        AllowFunnel: {
          'station.tailnet.ts.net:8444': false,
          'STATION.TAILNET.TS.NET:8444': true,
        },
      }),
    );
    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 8444,
        dependencies: { command, probe: async () => 'same-station' },
      }),
    ).rejects.toThrow(/foreign or unrecognized/);
    expect(command.calls).toHaveLength(2);
  });

  test.each([0, -1, 65_536, 1.5])(
    'rejects invalid alternate HTTPS port %s before effects',
    async (servePort) => {
      const command = commandWith(emptyServe());
      await expect(
        resolveTailscaleOfferEndpoint({
          localApiBase: LOCAL_API,
          environmentId: ENVIRONMENT_ID,
          servePort,
          dependencies: { command },
        }),
      ).rejects.toThrow(/1 through 65535/);
      expect(command.calls).toHaveLength(0);
    },
  );

  test('keeps a reachable mapping that already proxies to this Station', async () => {
    const command = commandWith(serveTo(`${LOCAL_API}/`));

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'same-station' },
    });

    expect(result).toEqual({ endpoint: ORIGIN, configured: false });
    expect(command.calls).toHaveLength(2);
  });

  test('recognizes the canonical TCP HTTPS companion for an exact Web proxy', async () => {
    const command = commandWith(canonicalHttpsServeTo(`${LOCAL_API}/`));

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'same-station' },
    });

    expect(result).toEqual({ endpoint: ORIGIN, configured: false });
    expect(command.calls).toHaveLength(2);
  });

  test('refuses an unrecognized TCP 443 entry even when the Web proxy matches (explicit 443)', async () => {
    const command = commandWith(
      JSON.stringify({
        TCP: { '443': { HTTPS: true, TCPForward: '127.0.0.1:22' } },
        Web: {
          'station.tailnet.ts.net:443': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
      }),
    );

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'same-station' },
      }),
    ).rejects.toThrow(/foreign or unrecognized mapping/);
  });

  test('refuses a TCP-only HTTPS listener instead of overwriting it (explicit 443)', async () => {
    const command = commandWith(
      JSON.stringify({ TCP: { '443': { HTTPS: true } }, Web: {} }),
    );

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(/foreign or unrecognized mapping/);
    expect(command.calls).toHaveLength(2);
  });

  test('refuses a matching root proxy with a shadowing path handler (explicit 443)', async () => {
    const command = commandWith(
      JSON.stringify({
        TCP: { '443': { HTTPS: true } },
        Web: {
          'station.tailnet.ts.net:443': {
            Handlers: {
              '/': { Proxy: LOCAL_API },
              '/api/pairing': { Proxy: 'http://127.0.0.1:5000' },
            },
          },
        },
      }),
    );

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'same-station' },
      }),
    ).rejects.toThrow(/foreign or unrecognized mapping/);
  });

  test('refuses duplicate case-variant listeners for the same HTTPS origin (explicit 443)', async () => {
    const command = commandWith(
      JSON.stringify({
        TCP: { '443': { HTTPS: true } },
        Web: {
          'station.tailnet.ts.net:443': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
          'STATION.TAILNET.TS.NET:443': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
      }),
    );

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'same-station' },
      }),
    ).rejects.toThrow(/foreign or unrecognized mapping/);
  });

  test('accepts a UI-proxy mapping when the live endpoint proves this Station (#2284)', async () => {
    // The real desktop-win topology: Serve fronts the UI listener (3000),
    // which itself proxies API routes — so the public origin answers the
    // Station identity handshake while the proxy target is NOT the API port.
    // Live identity is the stronger proof; the working publication must be
    // left untouched and the offer minted anyway.
    const command = commandWith(serveTo('http://127.0.0.1:3000'));

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'same-station' },
    });

    expect(result.configured).toBe(false);
    // Exactly status + serve-status: NO serve --bg was issued, so the UI
    // publication was not replaced with a bare API mapping.
    expect(command.calls).toHaveLength(2);
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });

  test('still refuses an identity-mismatched UI-proxy mapping (explicit 443)', async () => {
    // The other direction of the same rule: port mismatch AND no live
    // identity proof stays fail-closed exactly as before.
    const command = commandWith(serveTo('http://127.0.0.1:3000'));

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(/not provably this Station/);
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });

  test('repairs an unreachable mapping only when it is already this exact Station target', async () => {
    const command = commandWith(serveTo(LOCAL_API));

    await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'unreachable' },
    });

    expect(command.calls.at(-1)).toEqual([
      'serve',
      '--bg',
      '--https=443',
      'http://127.0.0.1:43141',
    ]);
  });

  test('refuses an unreachable proxy that targets a different local service (explicit 443)', async () => {
    const command = commandWith(serveTo('http://127.0.0.1:5000'));

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(/not provably this Station/);
    expect(command.calls).toHaveLength(2);
  });

  test('refuses a foreign mapping without leaking command stderr (explicit 443)', async () => {
    const command = commandWith(serveTo('http://127.0.0.1:5000'));

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'different-station' },
      }),
    ).rejects.toThrow(/different Station environment/);
    expect(command.calls).toHaveLength(2);
  });

  test('fails loudly when status lacks a usable MagicDNS name', async () => {
    const command = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ Self: { Online: true } }),
      stderr: 'sensitive diagnostic text',
    }));

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(/MagicDNS is unavailable/);
  });
});

/**
 * `tailscale serve status --json` recorded on a macOS host where another app
 * holds 443 and a Nightly Station holds 8443 (#6048). Host name replaced.
 */
const RECORDED_SERVE_STATUS = {
  TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
  Web: {
    'station.tailnet.ts.net:443': {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } },
    },
    'station.tailnet.ts.net:8443': {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:38141' } },
    },
  },
};

/** What each published origin answers: a Station identity or nothing. */
function probeByEndpoint(
  answers: Record<string, 'same-station' | 'different-station'>,
) {
  return async (endpoint: string) => answers[endpoint] ?? 'unreachable';
}

describe('Tailscale Serve port without --tailscale-serve-port (#6048)', () => {
  test('takes the first free port when 443 and 8443 serve something else, and says so', async () => {
    const command = commandWith(JSON.stringify(RECORDED_SERVE_STATUS));

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: {
        command,
        probe: probeByEndpoint({
          [`${ORIGIN}:8443`]: 'different-station',
        }),
      },
    });

    expect(result).toEqual({
      endpoint: `${ORIGIN}:8444`,
      configured: true,
      note: 'Tailscale Serve: HTTPS ports 443 and 8443 already serve something else, so this offer uses port 8444.',
    });
    // Only the free port is written; 443 and 8443 are never touched.
    expect(command.calls.filter((call) => call.includes('--bg'))).toEqual([
      ['serve', '--bg', '--https=8444', LOCAL_API],
    ]);
  });

  test('reuses an address that already serves this Station instead of adding another', async () => {
    const command = commandWith(
      JSON.stringify({
        TCP: { ...RECORDED_SERVE_STATUS.TCP, '8470': { HTTPS: true } },
        Web: {
          ...RECORDED_SERVE_STATUS.Web,
          'station.tailnet.ts.net:8470': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
      }),
    );

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: {
        command,
        probe: probeByEndpoint({ [`${ORIGIN}:8470`]: 'same-station' }),
      },
    });

    expect(result).toEqual({
      endpoint: `${ORIGIN}:8470`,
      configured: false,
      note: "Tailscale Serve: reusing this Station's HTTPS address on port 8470.",
    });
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });

  test('prefers an existing address for this Station even when 443 is free', async () => {
    const command = commandWith(
      JSON.stringify({
        TCP: { '8444': { HTTPS: true } },
        Web: {
          'station.tailnet.ts.net:8444': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
      }),
    );

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: {
        command,
        probe: probeByEndpoint({ [`${ORIGIN}:8444`]: 'same-station' }),
      },
    });

    expect(result.endpoint).toBe(`${ORIGIN}:8444`);
    expect(result.configured).toBe(false);
  });

  test('skips an address that points here but the server would not own (Funnel on)', async () => {
    const command = commandWith(
      JSON.stringify({
        TCP: { '443': { HTTPS: true }, '8443': { HTTPS: true } },
        Web: {
          'station.tailnet.ts.net:443': {
            Handlers: { '/': { Proxy: 'http://127.0.0.1:3773' } },
          },
          'station.tailnet.ts.net:8443': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
        AllowFunnel: { 'station.tailnet.ts.net:8443': true },
      }),
    );

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'unreachable' },
    });

    expect(result.endpoint).toBe(`${ORIGIN}:8444`);
    expect(command.calls.at(-1)).toEqual([
      'serve',
      '--bg',
      '--https=8444',
      LOCAL_API,
    ]);
  });

  test('keeps 443 and prints nothing extra when 443 is free', async () => {
    const command = commandWith(emptyServe());

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'unreachable' },
    });

    expect(result).toEqual({ endpoint: ORIGIN, configured: true });
  });

  test('refuses without writing anything when every port it tries is taken', async () => {
    const taken = (port: number) => [
      `station.tailnet.ts.net:${port}`,
      { Handlers: { '/': { Proxy: `http://127.0.0.1:${20_000 + port}` } } },
    ];
    const command = commandWith(
      JSON.stringify({
        Web: Object.fromEntries(
          [443, 8443, 8444, 8445, 10000].map((port) => taken(port)),
        ),
      }),
    );

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(
      /Every HTTPS Serve port Station tries \(443, 8443, 8444, 8445, 10000\).*--tailscale-serve-port=<port>/,
    );
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });

  test('an explicit port keeps the strict refusal even when another port is free', async () => {
    const command = commandWith(JSON.stringify(RECORDED_SERVE_STATUS));

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        servePort: 443,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(/not provably this Station/);
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });
});

/** Answers `serve status` from `statuses` in order, repeating the last. */
function commandWithServeSequence(statuses: string[]): TailscaleCommand & {
  calls: string[][];
} {
  const calls: string[][] = [];
  let read = 0;
  const command = (async (args) => {
    calls.push([...args]);
    if (args[0] === 'status')
      return { exitCode: 0, stdout: status(), stderr: '' };
    if (args[0] === 'serve' && args[1] === 'status') {
      const stdout = statuses[Math.min(read, statuses.length - 1)] ?? '';
      read += 1;
      return { exitCode: 0, stdout, stderr: '' };
    }
    if (args[0] === 'serve') return { exitCode: 0, stdout: '', stderr: '' };
    throw new Error(`unexpected tailscale args: ${args.join(' ')}`);
  }) as TailscaleCommand & { calls: string[][] };
  command.calls = calls;
  return command;
}

describe('Serve changes while an offer is choosing a port', () => {
  test('refuses without writing when another service took the chosen port meanwhile', async () => {
    const command = commandWithServeSequence([
      emptyServe(),
      canonicalHttpsServeTo('http://127.0.0.1:5000'),
    ]);

    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        dependencies: { command, probe: async () => 'unreachable' },
      }),
    ).rejects.toThrow(
      `Tailscale HTTPS Serve on ${ORIGIN} changed while this offer was checking it. Nothing was overwritten`,
    );
    expect(command.calls.filter((call) => call[1] === 'status')).toHaveLength(
      2,
    );
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });

  test('a concurrent offer for this same Station publishing the port is kept, not rewritten', async () => {
    const command = commandWithServeSequence([
      JSON.stringify(RECORDED_SERVE_STATUS),
      JSON.stringify({
        TCP: { ...RECORDED_SERVE_STATUS.TCP, '8444': { HTTPS: true } },
        Web: {
          ...RECORDED_SERVE_STATUS.Web,
          'station.tailnet.ts.net:8444': {
            Handlers: { '/': { Proxy: LOCAL_API } },
          },
        },
      }),
    ]);

    const result = await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: {
        command,
        probe: probeByEndpoint({ [`${ORIGIN}:8443`]: 'different-station' }),
      },
    });

    expect(result.endpoint).toBe(`${ORIGIN}:8444`);
    expect(result.configured).toBe(false);
    expect(command.calls.some((call) => call.includes('--bg'))).toBe(false);
  });

  test('publishes when the second read still shows the port as judged', async () => {
    const command = commandWithServeSequence([emptyServe(), emptyServe()]);

    await resolveTailscaleOfferEndpoint({
      localApiBase: LOCAL_API,
      environmentId: ENVIRONMENT_ID,
      dependencies: { command, probe: async () => 'unreachable' },
    });

    expect(command.calls.slice(-2)).toEqual([
      ['serve', 'status', '--json'],
      ['serve', '--bg', '--https=443', LOCAL_API],
    ]);
  });
});

describe('which Tailscale install runs each offer command', () => {
  const recordingExecutor = (
    answers: Record<
      string,
      { stdout: string; exitCode: number | null; unavailable?: boolean }
    >,
  ) => {
    const calls: string[] = [];
    const execute = async (executable: string, args: readonly string[]) => {
      calls.push(`${executable} ${args.join(' ')}`);
      return answers[executable] ?? { stdout: '', exitCode: null };
    };
    return { calls, execute };
  };

  test('a failed serve change keeps its exit code and is not repeated with another install', async () => {
    const { calls, execute } = recordingExecutor({
      [TAILSCALE_MACOS_APP_CLI]: { stdout: '', exitCode: 1 },
      tailscale: { stdout: '', exitCode: 0 },
    });
    const command = createTailscaleCommand({ platform: 'darwin', execute });

    const result = await command(['serve', '--bg', '--https=8444', LOCAL_API]);

    expect(result).toMatchObject({ exitCode: 1, unavailable: false });
    expect(calls).toEqual([
      `${TAILSCALE_MACOS_APP_CLI} serve --bg --https=8444 ${LOCAL_API}`,
    ]);
  });

  test('a timed-out serve change (no exit code) is not repeated either', async () => {
    const { calls, execute } = recordingExecutor({
      [TAILSCALE_MACOS_APP_CLI]: { stdout: '', exitCode: null },
      tailscale: { stdout: '', exitCode: 0 },
    });
    const command = createTailscaleCommand({ platform: 'darwin', execute });

    const result = await command(['serve', '--bg', '--https=443', LOCAL_API]);

    expect(result.exitCode).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test('a serve change moves to PATH only when the app bundle is missing', async () => {
    const { calls, execute } = recordingExecutor({
      [TAILSCALE_MACOS_APP_CLI]: {
        stdout: '',
        exitCode: null,
        unavailable: true,
      },
      tailscale: { stdout: '', exitCode: 0 },
    });
    const command = createTailscaleCommand({ platform: 'darwin', execute });

    await expect(
      command(['serve', '--bg', '--https=443', LOCAL_API]),
    ).resolves.toMatchObject({ exitCode: 0 });
    expect(calls).toEqual([
      `${TAILSCALE_MACOS_APP_CLI} serve --bg --https=443 ${LOCAL_API}`,
      `tailscale serve --bg --https=443 ${LOCAL_API}`,
    ]);
  });

  test('a read still falls back to PATH when the app bundle fails, as the server does', async () => {
    const { calls, execute } = recordingExecutor({
      [TAILSCALE_MACOS_APP_CLI]: { stdout: '', exitCode: 1 },
      tailscale: { stdout: status(), exitCode: 0 },
    });
    const command = createTailscaleCommand({ platform: 'darwin', execute });

    await expect(command(['status', '--json'])).resolves.toMatchObject({
      exitCode: 0,
      stdout: status(),
    });
    expect(calls).toEqual([
      `${TAILSCALE_MACOS_APP_CLI} status --json`,
      'tailscale status --json',
    ]);
  });
});

describe('managed policy without remote clients (#4519)', () => {
  const loaded =
    (clients: Array<'desktop' | 'local-browser' | 'remote'>) => () =>
      ({
        source: { kind: 'file', location: '/etc/station/policy.json' },
        digest: `sha256:${'a'.repeat(64)}`,
        document: {
          schemaVersion: 1,
          organization: 'Acme',
          limits: { clients },
        },
        summary: {
          organization: 'Acme',
          supportUrl: null,
          lockedSettings: [],
          limits: { clients },
        },
      }) as never;

  test('refuses Serve setup before running any Tailscale command', async () => {
    const command = vi.fn<TailscaleCommand>();
    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        dependencies: {
          command,
          loadManagedPolicy: loaded(['desktop', 'local-browser']),
        },
      }),
    ).rejects.toThrow(
      "Acme's policy manages remote access: only this computer can connect to Station. Contact your administrator for help. Station cannot set up Tailscale Serve.",
    );
    expect(command).not.toHaveBeenCalled();
  });

  test('an installed policy that cannot be loaded refuses too, and one listing remote does not', async () => {
    const command = vi.fn<TailscaleCommand>(async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'stop here',
    }));
    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        dependencies: {
          command,
          loadManagedPolicy: () => {
            throw new Error('STATION_MANAGED_POLICY_INVALID: unreadable');
          },
        },
      }),
    ).rejects.toThrow('STATION_MANAGED_POLICY_INVALID');
    expect(command).not.toHaveBeenCalled();
    await expect(
      resolveTailscaleOfferEndpoint({
        localApiBase: LOCAL_API,
        environmentId: ENVIRONMENT_ID,
        dependencies: {
          command,
          loadManagedPolicy: loaded(['desktop', 'local-browser', 'remote']),
        },
      }),
    ).rejects.toThrow('Tailscale could not read Tailscale status');
    expect(command).toHaveBeenCalledOnce();
  });
});
