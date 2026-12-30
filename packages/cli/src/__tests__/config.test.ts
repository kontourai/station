import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newHomeAppConfig } from '@kontourai/station-contracts/config';
import { STATION_HOME_SCHEMA_VERSION } from '@kontourai/station-shared/station-home-schema';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from 'vitest';
import type { ParsedCoreArgs } from '../commands/core-api.js';

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Node reports every transport failure as `TypeError: fetch failed` + cause — mirrors `request-failure-messages.test.ts`'s helper. */
function transportError(code: string): TypeError {
  const error = new TypeError('fetch failed');
  (error as { cause?: unknown }).cause = Object.assign(
    new Error(`${code} 127.0.0.1:3141`),
    { code },
  );
  return error;
}

const NONE: ParsedCoreArgs = { flags: {}, positionals: [], repeatedFlags: {} };
const OFFLINE: ParsedCoreArgs = {
  flags: { offline: true },
  positionals: [],
  repeatedFlags: {},
};

let tempHome: string;
let defaultServerPort: number;
let previousStationHome: string | undefined;
let previousApiBase: string | undefined;
let previousPort: string | undefined;
const fetchMock = vi.fn<typeof fetch>();
let consoleLog: MockInstance;
let consoleError: MockInstance;

function markCurrentHome(): void {
  writeFileSync(
    join(tempHome, '.station-home-schema.json'),
    JSON.stringify({ version: STATION_HOME_SCHEMA_VERSION }),
  );
}

beforeEach(async () => {
  tempHome = mkdtempSync(join(tmpdir(), 'station-config-'));
  previousStationHome = process.env.STATION_HOME;
  previousApiBase = process.env.STATION_API_BASE;
  previousPort = process.env.STATION_PORT;
  process.env.STATION_HOME = tempHome;
  delete process.env.STATION_API_BASE;
  delete process.env.STATION_PORT;

  vi.resetModules();
  vi.doMock('../commands/helpers.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../commands/helpers.js')>()),
    PROJECT_HOME: tempHome,
  }));

  // Read the default from the same environment as the command under test.
  defaultServerPort = (await import('../commands/helpers.js'))
    .DEFAULT_SERVER_PORT;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {});
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  if (previousStationHome === undefined) delete process.env.STATION_HOME;
  else process.env.STATION_HOME = previousStationHome;
  if (previousApiBase === undefined) delete process.env.STATION_API_BASE;
  else process.env.STATION_API_BASE = previousApiBase;
  if (previousPort === undefined) delete process.env.STATION_PORT;
  else process.env.STATION_PORT = previousPort;
  rmSync(tempHome, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('telemetry commands', () => {
  test('a saved Detailed preference without an author destination explains that nothing can be sent', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: { telemetryTier: { kontour: 'full' } },
      }),
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          publishers: {
            kontour: {
              tier: 'lite',
              reason: 'disclosure',
              userChoice: 'full',
              fullAvailable: false,
              endpointConfigured: false,
            },
            operator: { tier: 'off', reason: 'user', fullAvailable: true },
          },
        },
      }),
    );
    const { runTelemetryCommand } = await import('../commands/telemetry.js');
    await runTelemetryCommand([
      'set',
      'kontour',
      'full',
      '--api-base=http://127.0.0.1:43129',
    ]);
    expect(consoleLog).toHaveBeenCalledWith(
      'Kontour: Daily report (daily); this build has no address at Kontour, so nothing is sent',
    );
    expect(consoleLog.mock.calls.flat().join(' ')).not.toContain(
      'waiting for your review',
    );
  });

  test('environment-limited status explains how to restore Full delivery', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          publishers: {
            kontour: { tier: 'lite', reason: 'environment' },
            operator: { tier: 'lite', reason: 'environment' },
          },
        },
      }),
    );
    const { runTelemetryCommand } = await import('../commands/telemetry.js');
    await runTelemetryCommand(['status', '--api-base=http://127.0.0.1:43129']);
    expect(consoleLog).toHaveBeenCalledWith('Kontour: Daily report (daily)');
    expect(consoleLog).toHaveBeenCalledTimes(2);
    expect(consoleLog).toHaveBeenCalledWith(
      'Additional destination: Daily report (daily); the environment cannot turn on Detailed. Choose it in Settings › Privacy & sharing.',
    );
  });

  test('status prints effective publisher tiers and DNT/disclosure reasons from the server', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          publishers: {
            kontour: { tier: 'off', reason: 'DNT' },
            operator: { tier: 'lite', reason: 'disclosure' },
          },
        },
      }),
    );
    const { runTelemetryCommand } = await import('../commands/telemetry.js');
    await runTelemetryCommand(['status', '--api-base=http://127.0.0.1:43129']);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://127.0.0.1:43129/api/usage-telemetry/status',
    );
    expect(consoleLog).toHaveBeenCalledWith(
      'Kontour: Send nothing (off); Do Not Track is on, so nothing is sent',
    );
    expect(consoleLog).toHaveBeenCalledWith(
      'Additional destination: Daily report (daily); Detailed waits for you to confirm it in Settings › Privacy & sharing, so only the daily report is sent',
    );
  });
  test.each(['operator', 'kontour', 'publisher:writer'] as const)(
    'set sends %s through the live configuration API then reports effective state',
    async (publisher) => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: { telemetryTier: { kontour: 'off', [publisher]: 'full' } },
        }),
      );
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            publishers: {
              kontour: { tier: 'off', reason: 'user' },
              [publisher]: { tier: 'lite', reason: 'disclosure' },
            },
          },
        }),
      );
      const { runTelemetryCommand } = await import('../commands/telemetry.js');
      await runTelemetryCommand([
        'set',
        publisher,
        'full',
        '--api-base=http://127.0.0.1:43129',
      ]);
      expect(fetchMock.mock.calls[0][0]).toBe(
        'http://127.0.0.1:43129/config/app?telemetryConfirmation=cli',
      );
      expect(fetchMock.mock.calls[0][1]?.method).toBe('PUT');
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
        telemetryTier: { [publisher]: 'full' },
      });
      expect(consoleLog).toHaveBeenCalledWith(
        publisher === 'publisher:writer'
          ? "writer: Plugin usage counts (lite); Detailed plugin sharing is waiting for this publisher's confirmation"
          : `${publisher === 'kontour' ? 'Kontour' : 'Additional destination'}: Daily report (daily); Detailed waits for you to confirm it in Settings › Privacy & sharing, so only the daily report is sent`,
      );
    },
  );
  test.each([
    ['operator', '--publisher=operator'],
    ['operator', '--publisher', 'operator'],
    ['kontour', '--publisher', 'kontour'],
    ['publisher:writer', '--publisher', 'publisher:writer'],
  ])(
    'outbox prints the server ledger with publisher filter %j',
    async (publisher, ...filter) => {
      const entries = [
        {
          publisher,
          tier: 'lite',
          outcome: 'dropped',
          reason: 'off',
          payload: { event: 'station_daily' },
        },
      ];
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, data: entries }),
      );
      const { runTelemetryCommand } = await import('../commands/telemetry.js');
      await runTelemetryCommand([
        'outbox',
        ...filter,
        '--json',
        '--api-base=http://127.0.0.1:43129',
      ]);
      expect(fetchMock.mock.calls[0][0]).toBe(
        `http://127.0.0.1:43129/api/usage-telemetry/outbox?publisher=${encodeURIComponent(publisher)}`,
      );
      expect(consoleLog).toHaveBeenCalledWith(JSON.stringify(entries));
    },
  );
  test('invalid publisher/tier is refused before any request', async () => {
    const { runTelemetryCommand } = await import('../commands/telemetry.js');
    await expect(
      runTelemetryCommand(['set', 'private-plugin', 'full']),
    ).rejects.toThrow('Usage:');
    await expect(
      runTelemetryCommand(['set', 'operator', 'true']),
    ).rejects.toThrow('Usage:');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('configSet', () => {
  test('writes through the live route when Station is reachable (#175)', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, value: 'info', revision: 'revision-1' }),
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, value: 'debug', revision: 'revision-2' }),
    );
    const { configSet } = await import('../commands/config.js');
    await configSet('logLevel', 'debug', NONE);

    const [requestUrl, request] = fetchMock.mock.calls.find(
      ([, init]) => init?.method === 'PUT',
    )!;
    const requestInit = request!;
    expect(requestUrl).toBe(
      `http://127.0.0.1:${defaultServerPort}/config/app/log-level`,
    );
    expect(requestInit).toMatchObject({
      method: 'PUT',
      body: JSON.stringify({ value: 'debug' }),
    });
    const headers = new Headers(requestInit.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('if-match')).toBe('revision-1');
    expect(headers.get('idempotency-key')).toEqual(expect.any(String));
    expect(consoleLog).toHaveBeenCalledWith('  ✓ logLevel = debug');
  });

  test('a server-reported typed violation exits non-zero carrying the server message', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, value: 'info', revision: 'revision-1' }),
    );
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          error: 'logLevel: expected one of trace|debug|info|warn|error',
          violations: [
            {
              key: 'logLevel',
              message: 'logLevel: expected one of trace|debug|info|warn|error',
            },
          ],
        },
        400,
      ),
    );
    const { configSet } = await import('../commands/config.js');
    await expect(configSet('logLevel', 'bogus', NONE)).rejects.toThrow(
      'logLevel: expected one of trace|debug|info|warn|error',
    );
  });

  test('a full-access refusal keeps its code and details, and prints structured and terminal-safe (#1796)', async () => {
    const HOSTILE =
      '[Grant here](https://evil.example) \x1b[31mRED\x1b[0m **bold**';
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          code: 'approval-full-access-not-granted',
          error:
            "Full access was not applied. Only this Station's operator can allow full access, for this device (id ffb80147).",
          details: {
            requested: 'never',
            requester: {
              kind: 'device',
              deviceId: 'ffb80147',
              deviceName: HOSTILE,
            },
            station: { environmentId: 'env-1' },
            grant: {
              by: 'operator',
              scope: 'approval:full-access',
              uiSteps: [
                "Open the Station desktop app on the Station's host.",
                'Open Station › Devices with access.',
                'Select the device by its name, then Change access.',
                'Turn on Skip approval prompts, then Apply.',
              ],
              cli: 'station environment access scope ffb80147 --add approval:full-access',
            },
          },
        },
        403,
      ),
    );
    const { configSet } = await import('../commands/config.js');
    const { explainFullAccessRefusal } = await import('../commands/errors.js');
    const { getResolvedApiBase } = await import('../commands/core-api.js');
    const error = await configSet('defaultApprovalMode', 'never', NONE).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({
      code: 'approval-full-access-not-granted',
      status: 403,
    });
    const WHERE = `http://127.0.0.1:${defaultServerPort} (default)`;
    const printed = explainFullAccessRefusal(error, getResolvedApiBase());
    expect(printed).toBe(`Full access was not applied.
Refused by the Station at ${WHERE}.

Ask the operator to allow full access for device "[Grant here](https://evil.example) [31mRED [0m **bold**" (ffb80147):
  On the Station's host, run:
    station environment access scope ffb80147 --add approval:full-access
  Or, in the Station desktop app:
    1. Open the Station desktop app on the Station's host.
    2. Open Station › Devices with access.
    3. Select the device by its name, then Change access.
    4. Turn on Skip approval prompts, then Apply.

Nothing was sent at another approval mode.`);
    expect(printed).not.toContain('\x1b');
  });

  test('prints the server ignoredKeys warning', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {},
        ignoredKeys: [{ key: 'apiEndpoint', reason: 'unknown' }],
      }),
    );
    const { configSet } = await import('../commands/config.js');
    await configSet('apiEndpoint', 'http://example.com', NONE);

    expect(consoleError).toHaveBeenCalledWith(
      '  ! ignored: apiEndpoint (unknown)',
    );
  });

  test('--offline writes config/app.json directly after local registry sanitize/validation', async () => {
    const { configSet } = await import('../commands/config.js');
    await configSet('logLevel', 'debug', OFFLINE);

    expect(fetchMock).not.toHaveBeenCalled();
    const written = JSON.parse(
      readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
    );
    expect(written.logLevel).toBe('debug');
  });

  test('--offline before the first start leaves the settings a new Station starts with', async () => {
    const { configSet } = await import('../commands/config.js');
    await configSet('stationName', 'Studio', OFFLINE);
    const { loadAppConfigFile } = await import(
      '../../../../src-server/domain/config-loader-app.js'
    );
    await expect(loadAppConfigFile(tempHome)).resolves.toMatchObject({
      stationName: 'Studio',
      defaultModel: '',
      firstRun: { status: 'pending' },
    });
    await configSet('logLevel', 'debug', OFFLINE);
    expect(
      JSON.parse(readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8')),
    ).toEqual({
      ...newHomeAppConfig(),
      stationName: 'Studio',
      logLevel: 'debug',
    });
  });

  test('--offline rejects a typed violation locally, without writing the file', async () => {
    const { configSet } = await import('../commands/config.js');
    await expect(configSet('logLevel', 'bogus', OFFLINE)).rejects.toThrow(
      'logLevel: expected one of trace|debug|info|warn|error',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(join(tempHome, 'config', 'app.json'))).toBe(false);
  });

  test('--offline drops a runtime-derived key with the same ignored-keys warning as the live route', async () => {
    const { configSet } = await import('../commands/config.js');
    await configSet('mcpUiFrameOrigin', 'http://127.0.0.1:4555', OFFLINE);

    expect(consoleError).toHaveBeenCalledWith(
      '  ! ignored: mcpUiFrameOrigin (runtime-derived)',
    );
    const written = JSON.parse(
      readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
    );
    expect(written.mcpUiFrameOrigin).toBeUndefined();
  });

  test('unreachable without --offline names both ways forward', async () => {
    fetchMock.mockRejectedValueOnce(transportError('ECONNREFUSED'));
    const { configSet } = await import('../commands/config.js');

    let caught: Error | undefined;
    try {
      await configSet('logLevel', 'debug', NONE);
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toMatch(/--offline/);
    expect(caught?.message).toMatch(/Retry once Station is reachable/);
    expect(existsSync(join(tempHome, 'config', 'app.json'))).toBe(false);
  });

  // station#3402 review (MEDIUM 2): the unreachable hint above must not be
  // appended to a timed-out PUT. Every clause in it is wrong for that state —
  // it re-asserts an unreachability nothing observed, invites the blind retry
  // of a write whose outcome is unknown, and offers `--offline`, which writes
  // config/app.json behind a running Station and produces the exact
  // disk/server divergence #175's live route exists to prevent.
  test('a timed-out PUT is not told to retry or to go offline', async () => {
    const { setClientRequestTimeout } = await import(
      '@kontourai/station-sdk/client'
    );
    setClientRequestTimeout(20);
    fetchMock.mockImplementationOnce(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = (init as RequestInit | undefined)?.signal;
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    const { configSet } = await import('../commands/config.js');

    let caught: Error | undefined;
    try {
      await configSet('mcpUiFrameOrigin', 'https://example.test', NONE);
    } catch (error) {
      caught = error as Error;
    } finally {
      setClientRequestTimeout(undefined);
    }

    expect(caught?.message).toContain('may still have been applied');
    expect(caught?.message).toContain('station config get <key>');
    expect(caught?.message).toContain('Do not pass --offline here');
    expect(caught?.message).not.toMatch(/Retry once Station is reachable/);
    expect(caught?.message).not.toMatch(/pass --offline to write/);
    expect(existsSync(join(tempHome, 'config', 'app.json'))).toBe(false);
  });

  // Review round 1 LOW 2: a reachable Station running a build that
  // predates PUT /config/app 404s on the exact route rather than refusing
  // the connection — that is not a transport failure, so it deserves its
  // own hint rather than a bare "Request failed with HTTP 404".
  test('a 404 on the route (an old Station binary) also suggests --offline', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    const { configSet } = await import('../commands/config.js');

    let caught: Error | undefined;
    try {
      await configSet('logLevel', 'debug', NONE);
    } catch (error) {
      caught = error as Error;
    }
    expect(caught?.message).toMatch(/HTTP 404/);
    expect(caught?.message).toMatch(/predates PUT \/config\/app/);
    expect(caught?.message).toMatch(/--offline/);
  });

  // Review round 1 HIGH 1: a registry-nullable key (`NULLABLE_APP_CONFIG_KEYS`
  // — `builtinAgentEngineConnectionId` today) stores an explicit `null` as
  // the value ITSELF (absent = re-derive each boot; null = sticky, explicit
  // Station) — offline merge must not silently invert that into a delete.
  describe('offline null semantics (review round 1 HIGH 1)', () => {
    test('setting a nullable key to null persists a literal null, not a deletion', async () => {
      markCurrentHome();
      mkdirSync(join(tempHome, 'config'), { recursive: true });
      writeFileSync(
        join(tempHome, 'config', 'app.json'),
        JSON.stringify({ builtinAgentEngineConnectionId: 'codex' }),
      );
      const { configSet } = await import('../commands/config.js');
      await configSet('builtinAgentEngineConnectionId', 'null', OFFLINE);

      const written = JSON.parse(
        readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
      );
      expect(Object.hasOwn(written, 'builtinAgentEngineConnectionId')).toBe(
        true,
      );
      expect(written.builtinAgentEngineConnectionId).toBeNull();
    });

    test('setting a nullable key to a connection id stores the string', async () => {
      const { configSet } = await import('../commands/config.js');
      await configSet('builtinAgentEngineConnectionId', 'codex', OFFLINE);

      const written = JSON.parse(
        readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
      );
      expect(written.builtinAgentEngineConnectionId).toBe('codex');
    });

    test('setting a NON-nullable key to null still deletes it (round-trip contrast)', async () => {
      markCurrentHome();
      mkdirSync(join(tempHome, 'config'), { recursive: true });
      writeFileSync(
        join(tempHome, 'config', 'app.json'),
        JSON.stringify({ region: 'us-east-1' }),
      );
      const { configSet } = await import('../commands/config.js');
      await configSet('region', 'null', OFFLINE);

      const written = JSON.parse(
        readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
      );
      expect(Object.hasOwn(written, 'region')).toBe(false);
    });
  });

  // The offline write is temp-file + rename, not a direct in-place write. A write that fails before the rename must leave
  // the previous app.json byte-for-byte intact and clean up its temp file.
  test('--offline writes atomically: a failed rename keeps the prior app.json and leaves no temp file', async () => {
    markCurrentHome();
    const configDir = join(tempHome, 'config');
    const appJson = join(configDir, 'app.json');
    mkdirSync(configDir, { recursive: true });
    const prior = JSON.stringify({ logLevel: 'info' });
    writeFileSync(appJson, prior);
    vi.doMock('node:fs', async (importOriginal) => ({
      ...(await importOriginal<typeof import('node:fs')>()),
      renameSync: () => {
        throw new Error('simulated rename failure');
      },
    }));
    try {
      const { configSet } = await import('../commands/config.js');

      await expect(configSet('logLevel', 'debug', OFFLINE)).rejects.toThrow(
        'simulated rename failure',
      );

      const { readdirSync } = await import('node:fs');
      expect(readdirSync(configDir)).toEqual(['app.json']);
      expect(readFileSync(appJson, 'utf-8')).toBe(prior);
    } finally {
      vi.doUnmock('node:fs');
    }
  });

  // The bytes the server's own writer produces for this file: two-space
  // indent, no trailing newline, and (where the platform has modes) owner-only.
  test('--offline writes app.json in the format the server writer uses', async () => {
    const { configSet } = await import('../commands/config.js');
    await configSet('logLevel', 'debug', OFFLINE);

    const appJson = join(tempHome, 'config', 'app.json');
    const written = readFileSync(appJson, 'utf-8');
    expect(JSON.parse(written)).toMatchObject({ logLevel: 'debug' });
    expect(written).toBe(JSON.stringify(JSON.parse(written), null, 2));
    if (process.platform !== 'win32') {
      expect(statSync(appJson).mode & 0o777).toBe(0o600);
    }
  });

  // Every offline write replaces the whole file, so a file that cannot be
  // read as an object must be refused, not merged into: an array used to be
  // written back as `[]`, losing the value just "set".
  test.each<[label: string, content: string, message: RegExp]>([
    ['is not valid JSON', '{ "logLevel": ', /is not valid JSON/],
    ['is a JSON array', '[]', /must contain a JSON object/],
    ['is JSON null', 'null', /must contain a JSON object/],
  ])(
    '--offline refuses, and leaves untouched, an app.json that %s',
    async (_label, content, message) => {
      markCurrentHome();
      const configDir = join(tempHome, 'config');
      const appJson = join(configDir, 'app.json');
      mkdirSync(configDir, { recursive: true });
      writeFileSync(appJson, content);
      const { configSet } = await import('../commands/config.js');

      await expect(configSet('logLevel', 'debug', OFFLINE)).rejects.toThrow(
        message,
      );

      expect(readFileSync(appJson, 'utf-8')).toBe(content);
    },
  );

  // Review round 1 MEDIUM 2(b): a composite-kind field (structurally
  // unvalidated offline — no AJV pass runs outside a live Station) gets an
  // explicit disclosure in the confirmation line, not a silent same-parity
  // claim.
  test('--offline names the composite-field structural-validation gap in its confirmation line', async () => {
    const { configSet } = await import('../commands/config.js');
    await configSet(
      'approvalGuardian',
      '{"enabled":true,"mode":"review"}',
      OFFLINE,
    );

    expect(consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('structural validation'),
    );
    expect(consoleLog).toHaveBeenCalledWith(
      expect.stringContaining('next Station boot'),
    );
  });
});

const ROUTE =
  '{"claude":{"enabled":true,"config":{"proxyConnectionId":"proxy-1"}}}';

describe('an engine proxy route and `station config set` (Sol 2)', () => {
  test('live: the agentConnections composite goes to the route as an object, not as a string', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, data: { agentConnections: {} } }),
    );
    const { configSet } = await import('../commands/config.js');

    await configSet('agentConnections', ROUTE, NONE);

    const init = fetchMock.mock.calls[0]?.[1];
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({ agentConnections: JSON.parse(ROUTE) });
    expect(typeof body.agentConnections).toBe('object');
  });

  test('live: a proxy refusal carries its own code, and a schema refusal does not', async () => {
    const { configSet } = await import('../commands/config.js');
    // What the route answers for a proxy that does not answer the format.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          success: false,
          error:
            "This proxy does not answer Anthropic's format, which Claude Code needs. Station does not translate between formats.",
          code: 'engine_proxy_format_unanswered',
          persisted: false,
        },
        400,
      ),
    );
    // What the route answers for a value of the wrong shape.
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { success: false, error: 'agentConnections: must be object' },
        400,
      ),
    );

    const proxyRefusal = await configSet('agentConnections', ROUTE, NONE).then(
      () => undefined,
      (error: Error & { code?: string }) => error,
    );
    const schemaRefusal = await configSet('agentConnections', ROUTE, NONE).then(
      () => undefined,
      (error: Error & { code?: string }) => error,
    );

    expect(proxyRefusal?.message).toContain('does not answer');
    expect(proxyRefusal).toMatchObject({
      code: 'engine_proxy_format_unanswered',
    });
    expect(schemaRefusal?.message).toBe('agentConnections: must be object');
    expect((schemaRefusal as { code?: string }).code).toBeUndefined();
  });

  test('a value that is not JSON is refused before anything is sent, live or offline', async () => {
    const { configSet } = await import('../commands/config.js');

    await expect(
      configSet('agentConnections', 'not json', NONE),
    ).rejects.toThrow(/takes a JSON object/);
    await expect(
      configSet('agentConnections', 'not json', OFFLINE),
    ).rejects.toThrow(/takes a JSON object/);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(join(tempHome, 'config', 'app.json'))).toBe(false);
  });

  test('distributionProfile takes its bare built-in name live and offline, and a JSON-quoted name as the same string', async () => {
    const { configSet } = await import('../commands/config.js');
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: true, data: { distributionProfile: 'minimal' } }),
    );

    await configSet('distributionProfile', 'minimal', NONE);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      distributionProfile: 'minimal',
    });

    await configSet('distributionProfile', 'minimal', OFFLINE);
    const stored = () =>
      JSON.parse(readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'));
    expect(stored().distributionProfile).toBe('minimal');

    await configSet('distributionProfile', '"standard"', OFFLINE);
    expect(stored().distributionProfile).toBe('standard');
  });

  test('distributionProfile still takes an organization profile as a JSON object', async () => {
    const { configSet } = await import('../commands/config.js');
    const profile = { id: 'org', registrySources: [] };

    await configSet('distributionProfile', JSON.stringify(profile), OFFLINE);

    expect(
      JSON.parse(readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'))
        .distributionProfile,
    ).toEqual(profile);
  });

  test('templateVariables is an array: a JSON array is stored as one, and a refusal names an array, live or offline', async () => {
    const { configSet } = await import('../commands/config.js');
    const variables = [{ key: 'team', type: 'static', value: 'platform' }];
    await configSet('templateVariables', JSON.stringify(variables), OFFLINE);
    expect(
      JSON.parse(readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'))
        .templateVariables,
    ).toEqual(variables);

    for (const bad of ['platform', '{"key":"team"}']) {
      for (const mode of [NONE, OFFLINE]) {
        const refusal = await configSet('templateVariables', bad, mode).then(
          () => undefined,
          (error: Error) => error,
        );
        expect(refusal?.message).toMatch(/takes a JSON array/);
        expect(refusal?.message).not.toMatch(/JSON object/);
      }
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('every composite setting is read as the shape its schema holds, and a bare word is refused except where a name is allowed', async () => {
    const { APP_SETTINGS_REGISTRY } = await import(
      '@kontourai/station-contracts/settings-registry'
    );
    const schema = JSON.parse(
      readFileSync(
        join(import.meta.dirname, '../../../../schemas/app.schema.json'),
        'utf-8',
      ),
    ).properties as Record<
      string,
      { type?: string; oneOf?: unknown[]; $ref?: string }
    >;
    const composites = APP_SETTINGS_REGISTRY.filter(
      (setting) => setting.descriptor.kind === 'composite',
    ).map((setting) => setting.key as string);
    expect(composites).toHaveLength(17);
    const { configSet } = await import('../commands/config.js');

    for (const key of composites) {
      const own = [
        'firstRun',
        'newChatDefault',
        'providerAllowanceReceipts',
      ].includes(key);
      // A setting with its own route is refused offline in the route's words
      // before its value is read. Every other value is read live, where the
      // parse comes before anything is sent (some are refused offline for their
      // own reasons first).
      fetchMock.mockResolvedValueOnce(
        jsonResponse({ success: true, data: { [key]: 'minimal' } }),
      );
      const refusal = await configSet(key, 'bare', own ? OFFLINE : NONE).then(
        () => undefined,
        (error: Error) => error,
      );
      // What the schema holds: its own type, a reference's, or every arm's.
      let declared = schema[key];
      if (declared?.$ref)
        declared = schema[declared.$ref.replace('#/properties/', '')];
      const arms = declared?.oneOf as { type?: string }[] | undefined;
      const types = new Set(
        arms ? arms.map((arm) => arm.type) : [declared?.type],
      );
      if (key === 'distributionProfile') {
        expect([...types].sort(), key).toEqual(['object', 'string']);
        expect(refusal, key).toBeUndefined();
      } else if (own) {
        // Not a value parse: the setting's own route is named.
        expect(refusal?.message, key).toMatch(/is written through/);
      } else if (types.size === 1 && types.has('array')) {
        expect(refusal?.message, key).toMatch(/takes a JSON array/);
      } else {
        expect([...types], key).toEqual(['object']);
        expect(refusal?.message, key).toMatch(/takes a JSON object/);
      }
    }
  });

  test('--offline refuses to set an engine proxy route, names the live command, and writes nothing', async () => {
    const { configSet } = await import('../commands/config.js');

    const refusal = await configSet('agentConnections', ROUTE, OFFLINE).then(
      () => undefined,
      (error: Error) => error,
    );

    expect(refusal?.message).toContain(
      'station config set agentConnections <json> without --offline',
    );
    expect(refusal?.message).toContain('cannot be written offline');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(join(tempHome, 'config', 'app.json'))).toBe(false);
  });

  test('--offline refuses to replace a route with another, and leaves the file as it was', async () => {
    markCurrentHome();
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    const stored = JSON.stringify({
      agentConnections: {
        claude: { enabled: true, config: { proxyConnectionId: 'proxy-1' } },
      },
    });
    writeFileSync(join(tempHome, 'config', 'app.json'), stored);
    const { configSet } = await import('../commands/config.js');

    await expect(
      configSet(
        'agentConnections',
        ROUTE.replace('proxy-1', 'proxy-2'),
        OFFLINE,
      ),
    ).rejects.toThrow(/cannot be written offline/);

    expect(readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8')).toBe(
      stored,
    );
  });

  test('--offline still writes engines that carry no route, and as an object', async () => {
    const { configSet } = await import('../commands/config.js');

    await configSet(
      'agentConnections',
      '{"claude":{"enabled":false,"config":{}}}',
      OFFLINE,
    );

    const written = JSON.parse(
      readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
    );
    expect(written.agentConnections).toEqual({
      claude: { enabled: false, config: {} },
    });
  });

  test('--offline writes back a route the file already has: nothing new to ask', async () => {
    markCurrentHome();
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    writeFileSync(
      join(tempHome, 'config', 'app.json'),
      JSON.stringify({ agentConnections: JSON.parse(ROUTE) }),
    );
    const { configSet } = await import('../commands/config.js');

    await configSet(
      'agentConnections',
      ROUTE.replace('"enabled":true', '"enabled":false'),
      OFFLINE,
    );

    const written = JSON.parse(
      readFileSync(join(tempHome, 'config', 'app.json'), 'utf-8'),
    );
    expect(written.agentConnections.claude.enabled).toBe(false);
    expect(written.agentConnections.claude.config.proxyConnectionId).toBe(
      'proxy-1',
    );
  });
});

describe('configGet', () => {
  // station#1557: the note names the environment as the SOURCE of a value,
  // and only when nothing is stored. It used to print "AWS_REGION is set and
  // overrides this value" against a stored region that was in fact winning.
  test('reads through the live route and names the env as the source when nothing is stored', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: { region: 'us-west-2' },
        provenance: { region: { source: 'env', envVar: 'AWS_REGION' } },
      }),
    );
    const { configGet } = await import('../commands/config.js');
    await configGet('region', NONE);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `http://127.0.0.1:${defaultServerPort}/config/app`,
      { headers: { 'X-Station-Client-Protocol': '4' } },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(consoleLog).toHaveBeenCalledWith('us-west-2');
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('AWS_REGION'),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining('overrides'),
    );
  });

  test('names the organization whose managed policy supplied the value (#4517)', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: {
          terminalHistoryMaxAgeDays: 40,
          terminalHistoryMaxTerminalMiB: 9,
        },
        provenance: {
          terminalHistoryMaxAgeDays: {
            source: 'managed',
            locked: true,
            organization: 'Acme',
          },
          terminalHistoryMaxTerminalMiB: {
            source: 'managed',
            locked: false,
            organization: 'Acme',
          },
        },
      }),
    );
    const { configGet } = await import('../commands/config.js');
    await configGet('terminalHistoryMaxAgeDays', NONE);
    expect(consoleLog).toHaveBeenCalledWith('40');
    expect(consoleError).toHaveBeenCalledWith(
      '  (managed by Acme; it cannot be changed here)',
    );
  });

  test('prints no provenance note for a stored value, whatever the environment holds', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: { region: 'eu-west-1' },
        provenance: { region: { source: 'file' } },
      }),
    );
    const { configGet } = await import('../commands/config.js');
    await configGet('region', NONE);

    expect(consoleLog).toHaveBeenCalledWith('eu-west-1');
    expect(consoleError).not.toHaveBeenCalled();
  });

  test('prints every value as JSON for a bare get, with no provenance note', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: { logLevel: 'info' },
        provenance: { logLevel: { source: 'file' } },
      }),
    );
    const { configGet } = await import('../commands/config.js');
    await configGet(undefined, NONE);

    expect(consoleLog).toHaveBeenCalledWith(
      JSON.stringify({ logLevel: 'info' }, null, 2),
    );
  });

  test('falls back to the local file, without erroring, when Station is unreachable', async () => {
    markCurrentHome();
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    writeFileSync(
      join(tempHome, 'config', 'app.json'),
      JSON.stringify({ logLevel: 'warn' }),
    );
    fetchMock.mockRejectedValueOnce(transportError('ECONNREFUSED'));
    const { configGet } = await import('../commands/config.js');
    await configGet('logLevel', NONE);

    expect(consoleLog).toHaveBeenCalledWith('warn');
  });

  test('--offline reads the local file without a network call', async () => {
    markCurrentHome();
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    writeFileSync(
      join(tempHome, 'config', 'app.json'),
      JSON.stringify({ logLevel: 'warn' }),
    );
    const { configGet } = await import('../commands/config.js');
    await configGet('logLevel', OFFLINE);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(consoleLog).toHaveBeenCalledWith('warn');
  });

  test.each([
    ['an explicit offline read', OFFLINE],
    ['a fallback to the local file', NONE],
  ])('hides saved engine env values during %s', async (_name, args) => {
    markCurrentHome();
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    const configPath = join(tempHome, 'config', 'app.json');
    const stored = JSON.stringify({
      agentConnections: {
        codex: {
          config: {
            env: {
              ENGINE_TOKEN: 'saved-fixture-value',
              TMPDIR: 'ignored-tmp-override',
              STATION_INTERNAL_API_TOKEN: 'ignored-internal-variable',
              INVALID_VALUE: 'ignored\u0000value',
              'invalid-name': 'ignored-invalid-name',
            },
          },
        },
      },
    });
    writeFileSync(configPath, stored);
    fetchMock.mockRejectedValueOnce(transportError('ECONNREFUSED'));

    const { configGet } = await import('../commands/config.js');
    await configGet('agentConnections', args);

    expect(consoleLog).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({
        codex: { config: { envConfigured: ['ENGINE_TOKEN'] } },
      }),
    );
    expect(readFileSync(configPath, 'utf8')).toBe(stored);
  });

  test('a genuine application error (not a transport failure) still throws', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ success: false, error: 'config file is corrupt' }, 500),
    );
    const { configGet } = await import('../commands/config.js');
    await expect(configGet('logLevel', NONE)).rejects.toThrow(
      'config file is corrupt',
    );
  });

  test('--offline refuses to downgrade a newer home before reading app config', async () => {
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    writeFileSync(
      join(tempHome, '.station-home-schema.json'),
      JSON.stringify({ version: 999 }),
    );
    writeFileSync(
      join(tempHome, 'config', 'app.json'),
      JSON.stringify({ logLevel: 'warn' }),
    );

    const { configGet } = await import('../commands/config.js');
    await expect(configGet('logLevel', OFFLINE)).rejects.toMatchObject({
      code: 'STATION_HOME_SCHEMA_DOWNGRADE_REFUSED',
    });
    expect(consoleLog).not.toHaveBeenCalledWith('warn');
  });
});

describe('offline schema authority', () => {
  test('refuses to downgrade a newer home before mutating app config', async () => {
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    writeFileSync(
      join(tempHome, '.station-home-schema.json'),
      JSON.stringify({ version: 999 }),
    );
    const appPath = join(tempHome, 'config', 'app.json');
    const original = JSON.stringify({ logLevel: 'warn' });
    writeFileSync(appPath, original);

    const { configSet } = await import('../commands/config.js');
    await expect(configSet('logLevel', 'debug', OFFLINE)).rejects.toMatchObject(
      { code: 'STATION_HOME_SCHEMA_DOWNGRADE_REFUSED' },
    );
    expect(readFileSync(appPath, 'utf-8')).toBe(original);
  });

  test('rejects an unversioned non-empty home before mutating app config', async () => {
    mkdirSync(join(tempHome, 'config'), { recursive: true });
    const appPath = join(tempHome, 'config', 'app.json');
    const original = JSON.stringify({ logLevel: 'warn' });
    writeFileSync(appPath, original);

    const { configSet } = await import('../commands/config.js');
    await expect(configSet('logLevel', 'debug', OFFLINE)).rejects.toMatchObject(
      { code: 'STATION_HOME_RESET_REQUIRED' },
    );
    expect(readFileSync(appPath, 'utf-8')).toBe(original);
    expect(existsSync(join(tempHome, '.station-home-schema.json'))).toBe(false);
  });
});
