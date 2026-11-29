/**
 * Signing in the default account (the one an engine's own CLI keeps) through
 * the account-login routes Home's sign-in sheet drives. A saved profile signs in
 * under a config home Station owns; the default account must sign in under the
 * environment its sessions run with, so the credential lands where a chat looks.
 *
 * The login manager is real (a fake child only), so these tests reach the
 * route → manager → spawn path a caller drives.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import {
  CODEX_DEVICE_CODE_STDOUT,
  CODEX_LOGIN_HELP_STDOUT,
} from '../../../services/connections/__tests__/device-code-cli-output.js';
import {
  type DeviceCodeChildProcess,
  DeviceCodeLoginManager,
} from '../../../services/connections/device-code-login.js';
import { createEngineLoginCapabilityObserver } from '../../../services/connections/engine-login-capabilities.js';
import { createAppHomeRoutes } from '../app-home.js';

const makeTempDir = trackTempDirs();

const browserStart = vi.hoisted(() => vi.fn());
vi.mock('../../../services/connections/browser-code-login.js', () => ({
  browserCodeLoginManager: () => ({
    start: browserStart,
    get: () => undefined,
    cancel: () => undefined,
  }),
}));

afterEach(() => {
  browserStart.mockReset();
});

function connectionService(config: Record<string, unknown>) {
  return {
    getConnection: vi.fn(async (id: string) => ({
      id,
      kind: 'agent',
      enabled: true,
      capabilities: ['agent-runtime'],
      config,
    })),
    getCredentialRecovery: vi.fn(async () => ({
      profiles: [],
      group: { profileRefs: [], enrolledProfileRefs: [] },
      policy: { automatic: false },
      application: {
        capability: 'restart_resume' as const,
        outcome: 'adopted' as const,
      },
    })),
  };
}

function fakeChild() {
  let onData: ((chunk: unknown) => void) | undefined;
  const stream = {
    on(_event: 'data', listener: (chunk: unknown) => void) {
      onData = listener;
      return stream;
    },
  };
  return {
    emitPrompt: () => onData?.(Buffer.from(CODEX_DEVICE_CODE_STDOUT, 'utf8')),
    child: {
      stdout: stream as unknown as NodeJS.ReadableStream,
      stderr: null,
      on: () => undefined,
      stop: vi.fn(async () => undefined),
    } as unknown as DeviceCodeChildProcess,
  };
}

function codexRoutes(config: Record<string, unknown>) {
  const spawned = fakeChild();
  const spawnLogin = vi.fn(() => spawned.child);
  const probe = vi.fn(async (command: string, args: string[]) =>
    command === '/opt/codex/bin/codex' && args.join(' ') === 'login --help'
      ? { stdout: CODEX_LOGIN_HELP_STDOUT, stderr: '', code: 0 }
      : null,
  );
  const capabilities = createEngineLoginCapabilityObserver({
    runCommand: probe as never,
    findBinary: async (command: string) =>
      command === 'codex' ? '/opt/codex/bin/codex' : null,
    now: () => new Date('2026-11-29T12:00:00.000Z'),
  });
  const verify = vi.fn(async () => ({ state: 'unauthenticated' as const }));
  const app = createAppHomeRoutes({
    connectionService: connectionService(config) as never,
    isLoginReadCurrent: () => true,
    loginCapabilities: capabilities,
    accountAuth: (async () => ({ state: 'unauthenticated' })) as never,
    deviceCodeLogins: new DeviceCodeLoginManager({
      spawnLogin: spawnLogin as never,
      baseEnv: async () => ({ PATH: '/usr/bin' }),
      capabilities,
      verify,
      now: () => new Date('2026-11-29T12:00:00.000Z'),
      schedule: () => () => undefined,
    }),
  });
  return { app, spawned, spawnLogin, verify };
}

const post = (app: ReturnType<typeof createAppHomeRoutes>, url: string) =>
  app.request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });

describe('the default account signs in through the account-login routes', () => {
  test('offers the default account the login its CLI advertises', async () => {
    const home = makeTempDir('station-default-codex-');
    const { app } = codexRoutes({ configHome: home });
    const res = await app.request('/agent/codex/accounts');
    expect(res.status).toBe(200);
    const body = await readJson<{
      data: { accounts: Array<{ ref: string | null; login: string }> };
    }>(res);
    expect(body.data.accounts).toEqual([
      expect.objectContaining({ ref: null, login: 'device-code' }),
    ]);
  });

  test('starts Codex under the home its sessions run with, shows the code, and cancels', async () => {
    const home = makeTempDir('station-default-codex-');
    const { app, spawned, spawnLogin, verify } = codexRoutes({
      configHome: home,
    });

    const started = await post(app, '/agent/codex/account-login');
    expect(started.status).toBe(200);
    const [command, args, options] = spawnLogin.mock.calls[0] as unknown as [
      string,
      string[],
      { env: Record<string, string> },
    ];
    expect(command).toBe('codex');
    expect(args).toEqual(['login', '--device-auth']);
    // The connection's own config home, the one a chat is started under.
    expect(options.env).toEqual({ PATH: '/usr/bin', CODEX_HOME: home });
    expect(verify).toHaveBeenCalledWith('codex', home, { CODEX_HOME: home });

    spawned.emitPrompt();
    const read = await readJson<{ data: { login: Record<string, unknown> } }>(
      await app.request('/agent/codex/account-login'),
    );
    expect(read.data.login).toMatchObject({
      engine: 'codex',
      phase: 'awaiting-approval',
    });
    expect(read.data.login.userCode).toEqual(expect.any(String));

    const cancelled = await readJson<{ data: { login: { phase: string } } }>(
      await app.request('/agent/codex/account-login', { method: 'DELETE' }),
    );
    expect(cancelled.data.login.phase).toBe('cancelled');
  });

  test('refuses to start while the default account is already signed in', async () => {
    const home = makeTempDir('station-default-codex-');
    const { app, spawnLogin, verify } = codexRoutes({ configHome: home });
    verify.mockResolvedValue({ state: 'authenticated' } as never);

    const started = await post(app, '/agent/codex/account-login');

    // Station never replaces the account a chat already runs on.
    expect(started.status).toBe(409);
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('starts Claude with the default account’s own environment, not a derived home', async () => {
    const home = makeTempDir('station-default-claude-');
    browserStart.mockResolvedValue({
      engine: 'claude',
      mechanism: 'browser-code',
      phase: 'starting',
      startedAt: '2026-11-29T12:00:00.000Z',
      expiresAt: '2026-11-29T12:15:00.000Z',
    });
    const { app } = codexRoutes({ configHome: home });

    const started = await post(app, '/agent/claude/account-login');

    expect(started.status).toBe(200);
    expect(browserStart).toHaveBeenCalledTimes(1);
    const [dir, , homeEnv] = browserStart.mock.calls[0] as unknown as [
      string,
      unknown,
      Record<string, string> | undefined,
    ];
    expect(dir).toBe(home);
    // The default account's environment: only what the connection declares
    // (here its config home), never an override Station made up for a profile.
    expect(homeEnv).toEqual({ CLAUDE_CONFIG_DIR: home });
  });

  test('an unknown saved profile is still refused, not answered by the default account', async () => {
    const { app } = codexRoutes({});
    const refused = await post(
      app,
      '/agent/codex/account-login?profileRef=missing',
    );
    // An unknown saved profile is still unavailable; the default is not a fallback for it.
    expect(refused.status).toBe(404);
  });
});
