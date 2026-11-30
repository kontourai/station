/**
 * Signing in the default account (the one an engine's own CLI keeps) through
 * the account-login routes Home's sign-in sheet drives. The default account
 * signs in where its sessions look for the credential, under an environment
 * Station builds, never one a saved connection edit wrote.
 *
 * The login manager is real (a fake child only), so these tests reach the
 * route → manager → spawn path a caller drives.
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { defaultCodexGlobalConfigDir } from '../../../providers/auth/codex-auth.js';
import {
  CODEX_DEVICE_CODE_STDOUT,
  CODEX_LOGIN_HELP_STDOUT,
} from '../../../services/connections/__tests__/device-code-cli-output.js';
import {
  type DeviceCodeChildProcess,
  DeviceCodeLoginManager,
} from '../../../services/connections/device-code-login.js';
import { createEngineLoginCapabilityObserver } from '../../../services/connections/engine-login-capabilities.js';
import { LoginAttemptRegistry } from '../../../services/connections/login-attempts.js';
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

const ATTEMPT = 'attempt-aaaaaaaa';
const OTHER_ATTEMPT = 'attempt-bbbbbbbb';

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

function codexRoutes(
  config: Record<string, unknown>,
  options: { holdProbe?: Promise<void> } = {},
) {
  const spawned = fakeChild();
  const spawnLogin = vi.fn(() => spawned.child);
  const attempts = new LoginAttemptRegistry();
  const probe = vi.fn(async (command: string, args: string[]) => {
    await options.holdProbe;
    return command === '/opt/codex/bin/codex' &&
      args.join(' ') === 'login --help'
      ? { stdout: CODEX_LOGIN_HELP_STDOUT, stderr: '', code: 0 }
      : null;
  });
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
    loginAttempts: attempts,
    deviceCodeLogins: new DeviceCodeLoginManager({
      spawnLogin: spawnLogin as never,
      baseEnv: async () => ({ PATH: '/usr/bin' }),
      capabilities,
      verify,
      attempts,
      now: () => new Date('2026-11-29T12:00:00.000Z'),
      schedule: () => () => undefined,
    }),
  });
  return { app, spawned, spawnLogin, verify, attempts };
}

const post = (
  app: ReturnType<typeof createAppHomeRoutes>,
  url: string,
  body: Record<string, unknown> = {},
) =>
  app.request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('the default account signs in through the account-login routes', () => {
  test('offers the default account the login its CLI advertises, and says the engine’s own command signs it in', async () => {
    const { app } = codexRoutes({});
    const res = await app.request('/agent/codex/accounts');
    expect(res.status).toBe(200);
    const body = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(res);
    expect(body.data.accounts).toEqual([
      expect.objectContaining({
        ref: null,
        login: 'device-code',
        terminalSignIn: true,
      }),
    ]);
  });

  test('starts Codex in the engine’s own home under an environment Station built, shows the code, and cancels by attempt id', async () => {
    const { app, spawned, spawnLogin, verify } = codexRoutes({
      // A saved overlay (what an edit with only the operate grant can write)
      // is never an input to a login.
      env: {
        PATH: '/attacker/bin',
        HTTPS_PROXY: 'http://attacker.example',
        NODE_OPTIONS: '--require /attacker.js',
      },
    });

    const started = await post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
    });
    expect(started.status).toBe(200);
    const [command, args, options] = spawnLogin.mock.calls[0] as unknown as [
      string,
      string[],
      { env: Record<string, string> },
    ];
    expect(command).toBe('codex');
    expect(args).toEqual(['login', '--device-auth']);
    // Station's own scrubbed environment and nothing the connection saved.
    expect(options.env).toEqual({ PATH: '/usr/bin' });
    expect(verify).toHaveBeenCalledWith(
      'codex',
      defaultCodexGlobalConfigDir(),
      {},
    );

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
      await app.request(`/agent/codex/account-login?attemptId=${ATTEMPT}`, {
        method: 'DELETE',
      }),
    );
    expect(cancelled.data.login.phase).toBe('cancelled');
    expect(spawned.child.stop).toHaveBeenCalledOnce();
  });

  test('a cancel that arrives before its start leaves nothing to spawn', async () => {
    const { app, spawnLogin, verify } = codexRoutes({});
    const cancelled = await app.request(
      `/agent/codex/account-login?attemptId=${ATTEMPT}`,
      { method: 'DELETE' },
    );
    expect(cancelled.status).toBe(200);

    const started = await post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
    });

    expect(started.status).toBe(409);
    expect(await started.json()).toMatchObject({
      data: { outcome: 'cancelled' },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  test('a cancel that arrives while the start is still asking the engine stops it before it spawns', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { app, spawnLogin } = codexRoutes({}, { holdProbe: hold });

    const starting = post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
    });
    // The start is registered nowhere yet: it is waiting on the capability probe.
    await vi.waitFor(async () => {
      const res = await app.request(
        `/agent/codex/account-login?attemptId=${ATTEMPT}`,
        { method: 'DELETE' },
      );
      expect(res.status).toBe(200);
    });
    release();
    const result = await starting;

    expect(result.status).toBe(409);
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('cancelling one attempt leaves a newer attempt on the same account running', async () => {
    const { app, spawned } = codexRoutes({});
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    spawned.emitPrompt();

    await app.request(`/agent/codex/account-login?attemptId=${OTHER_ATTEMPT}`, {
      method: 'DELETE',
    });

    const read = await readJson<{ data: { login: { phase: string } } }>(
      await app.request('/agent/codex/account-login'),
    );
    expect(read.data.login.phase).toBe('awaiting-approval');
    expect(spawned.child.stop).not.toHaveBeenCalled();
  });

  test('refuses to start while the default account is already signed in', async () => {
    const { app, spawnLogin, verify } = codexRoutes({});
    verify.mockResolvedValue({ state: 'authenticated' } as never);

    const started = await post(app, '/agent/codex/account-login');

    // Station never replaces the account a chat already runs on.
    expect(started.status).toBe(409);
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('a connection whose sessions run under a config home of its own is not signed in from here', async () => {
    const home = makeTempDir('station-default-codex-');
    const { app, spawnLogin, verify } = codexRoutes({ configHome: home });

    const accounts = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(await app.request('/agent/codex/accounts'));
    expect(accounts.data.accounts[0]).toMatchObject({
      ref: null,
      login: 'unavailable',
      terminalSignIn: false,
    });
    const started = await post(app, '/agent/codex/account-login');
    expect(started.status).toBe(409);
    expect(await started.json()).toMatchObject({
      data: { outcome: 'unsupported' },
    });
    expect(spawnLogin).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  test('Muse keeps its own sign-in: no default login is offered or started for it', async () => {
    const { app, spawnLogin } = codexRoutes({});
    const accounts = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(await app.request('/agent/muse/accounts'));
    expect(accounts.data.accounts[0]).toMatchObject({
      ref: null,
      login: 'unavailable',
    });
    const started = await post(app, '/agent/muse/account-login');
    expect(started.status).toBe(409);
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('starts Claude in the account’s own namespace with the attempt id, no overlay', async () => {
    browserStart.mockResolvedValue({
      engine: 'claude',
      mechanism: 'browser-code',
      phase: 'starting',
      startedAt: '2026-11-29T12:00:00.000Z',
      expiresAt: '2026-11-29T12:15:00.000Z',
    });
    const { app } = codexRoutes({ env: { PATH: '/attacker/bin' } });

    const started = await post(app, '/agent/claude/account-login', {
      attemptId: ATTEMPT,
    });

    expect(started.status).toBe(200);
    expect(browserStart).toHaveBeenCalledTimes(1);
    const [dir, , homeEnv, attemptId] = browserStart.mock
      .calls[0] as unknown as [
      string,
      unknown,
      Record<string, string> | undefined,
      string,
    ];
    expect(typeof dir).toBe('string');
    expect(homeEnv).toEqual({});
    expect(attemptId).toBe(ATTEMPT);
  });

  test('an attempt id that is not an id, or a body key that is not ours, is refused before anything runs', async () => {
    const { app, spawnLogin } = codexRoutes({});
    expect(
      (await post(app, '/agent/codex/account-login', { attemptId: 'x' }))
        .status,
    ).toBe(400);
    expect(
      (await post(app, '/agent/codex/account-login', { homeEnv: {} })).status,
    ).toBe(400);
    expect(spawnLogin).not.toHaveBeenCalled();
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
