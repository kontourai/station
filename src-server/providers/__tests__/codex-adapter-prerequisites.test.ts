import { afterEach, describe, expect, test, vi } from 'vitest';

// Keep the real `parseCliAuthState` (the non-proxy branch's parser under
// test); replace only the probe runner and the prerequisite builder, whose
// handed-through `detectAuthState` is what these tests drive.
vi.mock('../auth/cli-auth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth/cli-auth.js')>()),
  buildCliRuntimePrerequisites: vi.fn(async () => []),
  runReadinessProbe: vi.fn(),
}));

const { buildCliRuntimePrerequisites, runReadinessProbe } = await import(
  '../auth/cli-auth.js'
);
const { CodexAdapter } = await import('../adapters/codex-adapter.js');

const mockBuildCliRuntimePrerequisites = vi.mocked(
  buildCliRuntimePrerequisites,
);
const mockRunReadinessProbe = vi.mocked(runReadinessProbe);

type DetectedAuthState = () => Promise<
  'authenticated' | 'unauthenticated' | 'unknown' | 'silent'
>;

/** Drives the adapter's readiness derivation and evaluates the auth detector it handed the shared builder. */
async function readinessAuthState(
  options: ConstructorParameters<typeof CodexAdapter>[0],
): Promise<Awaited<ReturnType<DetectedAuthState>>> {
  const adapter = new CodexAdapter(options);
  await adapter.getPrerequisites?.();
  const call = mockBuildCliRuntimePrerequisites.mock.calls.at(-1)?.[0];
  if (!call?.detectAuthState) {
    throw new Error('detectAuthState was not handed to the builder');
  }
  return (call.detectAuthState as DetectedAuthState)();
}

describe('codex connection readiness auth state', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  test('a proxy-routed connection counts as authenticated without probing the CLI login', async () => {
    await expect(
      readinessAuthState({
        getConnectionLaunch: async () => ({
          env: {
            STATION_ENGINE_PROXY_KEY: 'proxy-key',
            CODEX_HOME: '/home/u/.station/codex-config-home',
          },
          args: ['-c', 'model_provider="station-proxy"'],
          route: {
            connectionId: 'proxy-connection',
            label: 'CLI Proxy',
            endpoint: 'https://studio.example:8317',
          },
        }),
        findBinary: () => '/usr/bin/codex',
      }),
    ).resolves.toBe('authenticated');
    // The proxy decision is made from the route alone: the CLI's own login
    // state is never consulted (it cannot see the proxy and would report
    // "Not logged in" for a connection that works).
    expect(mockRunReadinessProbe).not.toHaveBeenCalled();
  });

  test('without a proxy route the plain login probe runs under the connection env', async () => {
    mockRunReadinessProbe.mockResolvedValue({
      stdout: 'Not logged in',
      stderr: '',
      code: 0,
    });
    await expect(
      readinessAuthState({
        getConnectionLaunch: async () => ({
          env: { CODEX_HOME: '/home/u/.codex' },
          args: [],
        }),
        findBinary: () => '/usr/bin/codex',
      }),
    ).resolves.toBe('unauthenticated');
    expect(mockRunReadinessProbe).toHaveBeenCalledWith(
      'codex',
      ['login', 'status'],
      undefined,
      { CODEX_HOME: '/home/u/.codex' },
    );
  });

  test('without a proxy route a logged-in CLI status answers authenticated', async () => {
    mockRunReadinessProbe.mockResolvedValue({
      stdout: 'Logged in using an API key - abcd1234***wxyz9',
      stderr: '',
      code: 0,
    });
    await expect(
      readinessAuthState({
        getConnectionLaunch: async () => ({
          env: undefined,
          args: [],
        }),
        findBinary: () => '/usr/bin/codex',
      }),
    ).resolves.toBe('authenticated');
  });

  test('an adapter without a launch seam keeps the plain probe with no env overlay', async () => {
    mockRunReadinessProbe.mockResolvedValue({
      stdout: '',
      stderr: '',
      code: 1,
    });
    await expect(
      readinessAuthState({
        findBinary: () => '/usr/bin/codex',
      }),
    ).resolves.toBe('unknown');
    expect(mockRunReadinessProbe).toHaveBeenCalledWith(
      'codex',
      ['login', 'status'],
      undefined,
      undefined,
    );
  });

  test('a status that is not answered in time is silence, not a sign-in problem', async () => {
    mockRunReadinessProbe.mockResolvedValue({
      stdout: '',
      stderr: '',
      code: 1,
      timedOut: true,
    });
    await expect(
      readinessAuthState({ findBinary: () => '/usr/bin/codex' }),
    ).resolves.toBe('silent');
  });

  test('a rejected probe answers unknown instead of guessing', async () => {
    mockRunReadinessProbe.mockResolvedValue(null);
    await expect(
      readinessAuthState({
        findBinary: () => '/usr/bin/codex',
      }),
    ).resolves.toBe('unknown');
  });
});
