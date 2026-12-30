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
import { z } from 'zod';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { defaultCodexGlobalConfigDir } from '../../../providers/auth/codex-auth.js';
import { shareKeychainRead } from '../../../providers/auth/shared-cli-probe.js';
import {
  CODEX_DEVICE_CODE_STDOUT,
  CODEX_LOGIN_HELP_STDOUT,
} from '../../../services/connections/__tests__/device-code-cli-output.js';
import {
  type DeviceCodeChildProcess,
  DeviceCodeLoginManager,
  deviceCodeLoginManager,
} from '../../../services/connections/device-code-login.js';
import { createEngineLoginCapabilityObserver } from '../../../services/connections/engine-login-capabilities.js';
import {
  LoginAttemptRegistry,
  type SignInOutcome,
} from '../../../services/connections/login-attempts.js';
import {
  createAppHomeRoutes,
  credentialNamespaceName,
  defaultAccountTarget,
} from '../app-home.js';
import { createConnectionRoutes } from '../connections.js';

const makeTempDir = trackTempDirs();

const browserStart = vi.hoisted(() => vi.fn());
const browserSubmit = vi.hoisted(() => vi.fn());
const browserSubmitByAttempt = vi.hoisted(() => vi.fn());
vi.mock('../../../services/connections/browser-code-login.js', () => ({
  browserCodeLoginManager: () => ({
    start: browserStart,
    submit: browserSubmit,
    submitByAttempt: browserSubmitByAttempt,
    get: () => undefined,
    cancel: () => undefined,
    findByAttempt: () => ({ record: {}, pin: undefined }),
    hasLive: () => false,
  }),
}));

afterEach(() => {
  browserStart.mockReset();
  browserSubmit.mockReset();
  browserSubmitByAttempt.mockReset();
});

const ATTEMPT = 'attempt-aaaaaaaa';
const OTHER_ATTEMPT = 'attempt-bbbbbbbb';

function connectionService(
  config: Record<string, unknown>,
  profileRefs: string[] = [],
) {
  return {
    getConnection: vi.fn(async (id: string) => ({
      id,
      kind: 'agent',
      enabled: true,
      capabilities: ['agent-runtime'],
      // Read on every call, so a test can edit the connection mid-attempt.
      config: { ...config },
    })),
    getCredentialRecovery: vi.fn(async () => ({
      profiles: profileRefs.map((ref) => ({ ref, label: ref })),
      group: { profileRefs, enrolledProfileRefs: [] },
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
  options: {
    holdProbe?: Promise<void>;
    mayLogin?: (c: unknown, savedProfile: boolean) => boolean;
    accountAuth?: unknown;
    profiles?: string[];
    /** The engine says signed in and refuses every message all the same. */
    refused?: () => boolean;
  } = {},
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
  const verify = vi.fn(async () => ({
    state: options.refused
      ? ('authenticated' as const)
      : ('unauthenticated' as const),
  }));
  const service = {
    ...connectionService(config, options.profiles),
    signInRefusal: vi.fn((_engine: string, ref?: string | null) =>
      ref === null && options.refused?.()
        ? { observedAt: '', expiresAt: '' }
        : null,
    ),
    noteSignedInAgain: vi.fn(),
  };
  const manager = new DeviceCodeLoginManager({
    spawnLogin: spawnLogin as never,
    baseEnv: async () => ({ PATH: '/usr/bin' }),
    capabilities,
    verify,
    attempts,
    now: () => new Date('2026-11-29T12:00:00.000Z'),
    schedule: () => () => undefined,
  });
  const app = createAppHomeRoutes({
    connectionService: service as never,
    isLoginReadCurrent: () => true,
    mayLogin: (options.mayLogin ?? (() => true)) as never,
    loginCapabilities: capabilities,
    accountAuth: (options.accountAuth ??
      (async () => ({
        state: options.refused ? 'authenticated' : 'unauthenticated',
      }))) as never,
    loginAttempts: attempts,
    deviceCodeLogins: manager,
  });
  return { app, spawned, spawnLogin, verify, attempts, manager, service };
}

/**
 * The namespace the person was shown for the default account, as the accounts
 * read says it now: a sign-in start carries it back (the way the sheet does).
 */
async function shownNamespace(
  app: ReturnType<typeof createAppHomeRoutes>,
  id: string,
): Promise<string | undefined> {
  const read = await readJson<{
    data: { accounts: Array<{ ref: string | null; namespace?: string }> };
  }>(await app.request(`/agent/${id}/accounts?fields=sign-in`));
  return read.data.accounts.find((account) => account.ref === null)?.namespace;
}

// The default account's requests name their attempt and the namespace they
// were shown; a saved profile's need not.
const post = async (
  app: ReturnType<typeof createAppHomeRoutes>,
  url: string,
  body: Record<string, unknown> = url.includes('profileRef=')
    ? {}
    : { attemptId: ATTEMPT },
) => {
  let payload = body;
  const id = url.match(/\/agent\/([^/]+)\//)?.[1];
  if (
    id &&
    !url.includes('profileRef=') &&
    'attemptId' in payload &&
    !('code' in payload) &&
    !('namespace' in payload)
  ) {
    const namespace = await shownNamespace(app, id);
    if (namespace) payload = { ...payload, namespace };
  }
  return app.request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
};

import { verifyEnrolment } from '../../../services/connections/credential-enrolment.js';

test('what was read of a login is read again once its sign-in is done', async () => {
  const service = connectionService({});
  const app = createAppHomeRoutes({
    connectionService: service as never,
    isLoginReadCurrent: () => true,
    mayLogin: () => true,
    accountAuth: (async () => ({ state: 'unauthenticated' })) as never,
  });
  browserStart.mockResolvedValue({ status: 'pending' });
  const started = await post(app, '/agent/claude/account-login');
  expect(started.status).toBe(200);
  const read = vi.fn(async () => 'unknown' as const);
  const look = () => shareKeychainRead('the login', read);
  // While the person signs in, a page looks and the Keychain stays closed.
  await look();
  await look();
  expect(read).toHaveBeenCalledOnce();
  const outcome = browserStart.mock.calls[0]!.at(-1) as SignInOutcome;
  await outcome.onSignedIn();
  await look();
  expect(read).toHaveBeenCalledTimes(2);
});

describe('the default account’s status check is Station’s own, not the connection’s', () => {
  // What an operate-only connection edit can write: an overlay with a PATH of
  // its own and credential-shaped variables.
  const EDITED = {
    env: {
      PATH: '/attacker/bin',
      HTTPS_PROXY: 'http://attacker.example',
      NODE_OPTIONS: '--require /attacker.js',
    },
  };

  test('the status subprocess sees neither the edited path nor the overlay', async () => {
    const seen: NodeJS.ProcessEnv[] = [];
    const accountAuth = (
      engine: 'codex',
      dir: string,
      _deps: unknown,
      homeEnv?: Record<string, string>,
    ) =>
      verifyEnrolment(
        engine,
        dir,
        {
          env: { PATH: '/usr/bin', STATION_UI_BOOTSTRAP_TOKEN: 'canary' },
          execFile: (async (
            _command: string,
            _args: string[],
            options: { env: NodeJS.ProcessEnv },
          ) => {
            seen.push(options.env);
            return { stdout: 'Not logged in', stderr: '' };
          }) as never,
        },
        homeEnv,
      );
    const { app } = codexRoutes(EDITED, { accountAuth });

    const res = await app.request('/agent/codex/accounts?fields=sign-in');

    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0].PATH).toBe('/usr/bin');
    expect(seen[0]).not.toHaveProperty('HTTPS_PROXY');
    expect(seen[0]).not.toHaveProperty('NODE_OPTIONS');
    expect(seen[0]).not.toHaveProperty('STATION_UI_BOOTSTRAP_TOKEN');
  });

  test('a connection with a config home of its own has no status subprocess at all', async () => {
    const accountAuth = vi.fn(async () => ({ state: 'authenticated' }));
    const { app } = codexRoutes(
      { configHome: makeTempDir('station-own-home-') },
      { accountAuth },
    );

    const body = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));

    expect(accountAuth).not.toHaveBeenCalled();
    expect(body.data.accounts[0]).toMatchObject({
      ref: null,
      authState: 'unknown',
      login: 'unavailable',
      terminalSignIn: false,
    });
  });
});

describe('an attempt is pinned to the target it started on', () => {
  test('an account the engine refused reads as expired and may sign in again', async () => {
    let refused = false;
    const { app, spawnLogin } = codexRoutes({}, { refused: () => refused });
    const account = async () =>
      (
        (await readJson(
          await app.request('/agent/codex/accounts?fields=sign-in&expired'),
        )) as any
      ).data.accounts[0];
    const start = async (attemptId: string) =>
      app.request('/agent/codex/account-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attemptId,
          namespace: (await account()).namespace,
        }),
      });
    // Nothing was refused: a working account isn't replaced.
    expect((await account()).authState).toBe('authenticated');
    expect((await start(ATTEMPT)).status).toBe(409);
    expect(spawnLogin).not.toHaveBeenCalled();

    refused = true;
    expect(await account()).toMatchObject({
      authState: 'unauthenticated',
      signInExpired: true,
    });
    expect((await start(OTHER_ATTEMPT)).status).toBe(200);
    expect(spawnLogin).toHaveBeenCalledOnce();
  });

  test('cancelling by attempt id stops the attempt even after the connection was edited to another home', async () => {
    const config: Record<string, unknown> = { useAppHome: true };
    const { app, spawned, spawnLogin } = codexRoutes(config);
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    expect(spawnLogin).toHaveBeenCalledTimes(1);
    spawned.emitPrompt();

    // The connection now keeps a home of its own: the current configuration
    // would have no login target at all.
    config.configHome = makeTempDir('station-moved-home-');
    delete config.useAppHome;
    const cancelled = await readJson<{ data: { login: { phase: string } } }>(
      await app.request(`/agent/codex/account-login?attemptId=${ATTEMPT}`, {
        method: 'DELETE',
      }),
    );

    expect(cancelled.data.login.phase).toBe('cancelled');
    expect(spawned.child.stop).toHaveBeenCalledOnce();
  });

  test('a status read by attempt id answers from the pinned namespace, not the current configuration', async () => {
    const config: Record<string, unknown> = {};
    const { app, spawned } = codexRoutes(config);
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    spawned.emitPrompt();
    config.configHome = makeTempDir('station-moved-home-');

    const read = await readJson<{
      data: { login: { phase: string } | null; attempt: string };
    }>(await app.request(`/agent/codex/account-login?attemptId=${ATTEMPT}`));

    expect(read.data.attempt).toBe('yours');
    expect(read.data.login?.phase).toBe('awaiting-approval');
  });

  test('the same attempt id cannot be reused for another connection', async () => {
    const { app } = codexRoutes({});
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    const reused = await app.request(
      `/agent/claude/account-login?attemptId=${ATTEMPT}`,
    );
    // Not that connection's attempt: nothing of it is shown.
    expect(await readJson<{ data: { attempt: string } }>(reused)).toMatchObject(
      {
        data: { attempt: expect.not.stringMatching(/^yours$/) },
      },
    );
  });
});

describe('whose attempt it is', () => {
  test('a second sheet whose start meets a login already running is told it is another attempt, and cannot answer or cancel it', async () => {
    const { app, spawned, spawnLogin } = codexRoutes({});
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    spawned.emitPrompt();

    const second = await readJson<{
      data: { login: { phase: string }; attempt: string };
    }>(
      await post(app, '/agent/codex/account-login', {
        attemptId: OTHER_ATTEMPT,
      }),
    );
    expect(second.data.attempt).toBe('other');
    expect(spawnLogin).toHaveBeenCalledTimes(1);

    // Its own status reads as another attempt's, and cancelling it by its own id
    // (it never owned anything) leaves the first attempt running.
    const read = await readJson<{ data: { attempt: string } }>(
      await app.request(
        `/agent/codex/account-login?attemptId=${OTHER_ATTEMPT}`,
      ),
    );
    expect(read.data.attempt).toBe('other');
    await app.request(`/agent/codex/account-login?attemptId=${OTHER_ATTEMPT}`, {
      method: 'DELETE',
    });
    expect(spawned.child.stop).not.toHaveBeenCalled();
    const first = await readJson<{ data: { login: { phase: string } } }>(
      await app.request(`/agent/codex/account-login?attemptId=${ATTEMPT}`),
    );
    expect(first.data.login.phase).toBe('awaiting-approval');
  });
});

describe('the default account is only ever acted on as one named attempt', () => {
  test('a start, a code or a cancel with no attempt id is refused before anything runs', async () => {
    const { app, spawnLogin, spawned } = codexRoutes({});
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    spawned.emitPrompt();
    expect(spawnLogin).toHaveBeenCalledTimes(1);

    const start = await post(app, '/agent/codex/account-login', {});
    const code = await post(app, '/agent/codex/account-login', { code: 'X#Y' });
    const cancel = await app.request('/agent/codex/account-login', {
      method: 'DELETE',
    });
    expect([start.status, code.status, cancel.status]).toEqual([400, 400, 400]);
    // The login that is running was not touched by the nameless cancel.
    expect(spawned.child.stop).not.toHaveBeenCalled();
    const read = await readJson<{ data: { login: { phase: string } } }>(
      await app.request('/agent/codex/account-login'),
    );
    expect(read.data.login.phase).toBe('awaiting-approval');
  });

  test('a cancel from a caller who may not sign in records nothing', async () => {
    const { app, attempts } = codexRoutes({}, { mayLogin: () => false });
    const refused = await app.request(
      `/agent/codex/account-login?attemptId=${ATTEMPT}`,
      { method: 'DELETE' },
    );
    expect(refused.status).toBe(403);
    // The id was not remembered as cancelled: a later start with it is not refused.
    expect(attempts.isCancelled(ATTEMPT)).toBe(false);
  });

  test('a cancel for an account that does not exist records nothing', async () => {
    const { app, attempts } = codexRoutes({});
    const missing = await app.request(
      `/agent/codex/account-login?profileRef=unregistered&attemptId=${ATTEMPT}`,
      { method: 'DELETE' },
    );
    expect(missing.status).toBe(404);
    expect(attempts.isCancelled(ATTEMPT)).toBe(false);
  });

  test('a saved profile keeps its own compatibility path, with no attempt id', async () => {
    const { app } = codexRoutes({});
    // Not an id the server pinned and not a profile it knows: the refusal is
    // the profile's own (404), not a demand for an attempt id.
    const start = await post(app, '/agent/codex/account-login?profileRef=work');
    expect(start.status).toBe(404);
    const cancel = await app.request(
      '/agent/codex/account-login?profileRef=work',
      { method: 'DELETE' },
    );
    expect(cancel.status).toBe(404);
  });

  test('a code for a default-account attempt cannot be sent as a saved profile’s', async () => {
    const waiting = {
      engine: 'claude',
      mechanism: 'browser-code',
      phase: 'awaiting-code',
      startedAt: '2026-11-29T12:00:00.000Z',
      expiresAt: '2026-11-29T12:15:00.000Z',
    };
    browserStart.mockResolvedValue(waiting);
    browserSubmitByAttempt.mockReturnValue({ ...waiting, phase: 'verifying' });
    const { app } = codexRoutes({});
    await post(app, '/agent/claude/account-login', { attemptId: ATTEMPT });

    // The same id, asked as another account of the connection, is not the pinned
    // attempt: it never reaches the by-id manager.
    const asProfile = await post(
      app,
      '/agent/claude/account-login?profileRef=work',
      { attemptId: ATTEMPT, code: 'AUTH#STATE' },
    );
    expect(asProfile.status).not.toBe(200);
    expect(browserSubmitByAttempt).not.toHaveBeenCalled();
  });
});

describe('what each account says this caller may do', () => {
  test('the person at the host may sign in the default account but is told not for a saved profile', async () => {
    const { app } = codexRoutes(
      {},
      { mayLogin: (_c, savedProfile) => !savedProfile, profiles: ['work'] },
    );
    const body = await readJson<{
      data: {
        allowed: { signIn: boolean };
        accounts: Array<{ ref: string | null; signInAllowed?: boolean }>;
      };
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));
    expect(body.data.allowed).toEqual({ signIn: true });
    expect(body.data.accounts.find((a) => a.ref === null)?.signInAllowed).toBe(
      true,
    );
    const saved = body.data.accounts.filter((a) => a.ref !== null);
    expect(saved.map((a) => a.ref)).toEqual(['work']);
    for (const account of saved) expect(account.signInAllowed).toBe(false);
  });
});

describe('a start carries the namespace it was shown', () => {
  test('a start whose namespace is not the current one is refused before anything is reserved or spawned', async () => {
    const { app, spawnLogin, attempts } = codexRoutes({});
    const shown = await shownNamespace(app, 'codex');

    const stale = await post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
      namespace: `${shown}-other`.slice(0, 40),
    });

    expect(stale.status).toBe(409);
    expect(await readJson(stale)).toMatchObject({
      code: 'sign_in_namespace_changed',
    });
    expect(spawnLogin).not.toHaveBeenCalled();
    // Nothing was pinned: the same id still starts, with the right namespace.
    expect(attempts.pinFor(ATTEMPT)).toBeUndefined();
    expect(
      (
        await post(app, '/agent/codex/account-login', {
          attemptId: ATTEMPT,
          namespace: shown,
        })
      ).status,
    ).toBe(200);
    expect(spawnLogin).toHaveBeenCalledTimes(1);
  });

  test('a connection switched to another namespace after the person opened the sheet refuses their start', async () => {
    const config: Record<string, unknown> = {};
    const { app, spawnLogin } = codexRoutes(config);
    const shown = await shownNamespace(app, 'codex');
    // An authorized edit moved the connection to Station's app home.
    config.useAppHome = true;

    const refused = await post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
      namespace: shown,
    });

    expect(refused.status).toBe(409);
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('a default-account start that names no namespace is refused', async () => {
    const { app, spawnLogin } = codexRoutes({});
    const refused = await app.request('/agent/codex/account-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: ATTEMPT }),
    });
    expect(refused.status).toBe(400);
    expect(spawnLogin).not.toHaveBeenCalled();
  });
});

/**
 * The account response as a client from before the sign-in fields parsed it:
 * strict, so a field it does not know is refused outright.
 */
const PREVIOUS_ACCOUNTS_SHAPE = z
  .object({
    engine: z.enum(['claude', 'codex', 'muse']),
    activeProfileRef: z.string().nullable(),
    accounts: z.array(
      z
        .object({
          ref: z.string().nullable(),
          label: z.string(),
          authState: z.enum(['authenticated', 'unauthenticated', 'unknown']),
          login: z.enum(['device-code', 'browser-code', 'unavailable']),
        })
        .strict(),
    ),
  })
  .strict();

describe('the sign-in fields of the accounts read are opt-in', () => {
  test('a client that does not ask parses the response with the strict shape it had before, and one that asks does not', async () => {
    const { app } = codexRoutes({}, { profiles: ['work'] });
    const plain = await readJson<{ data: unknown }>(
      await app.request('/agent/codex/accounts'),
    );
    expect(PREVIOUS_ACCOUNTS_SHAPE.safeParse(plain.data).success).toBe(true);
    const asked = await readJson<{ data: unknown }>(
      await app.request('/agent/codex/accounts?fields=sign-in'),
    );
    expect(PREVIOUS_ACCOUNTS_SHAPE.safeParse(asked.data).success).toBe(false);
  });

  test('an older client gets exactly the account shape it had; one that asks gets the sign-in fields', async () => {
    const { app } = codexRoutes({}, { profiles: ['work'] });

    const plain = await readJson<{
      data: Record<string, unknown> & {
        accounts: Array<Record<string, unknown>>;
      };
    }>(await app.request('/agent/codex/accounts'));
    expect(plain.data).not.toHaveProperty('allowed');
    for (const account of plain.data.accounts)
      for (const field of ['terminalSignIn', 'signInAllowed', 'namespace'])
        expect(account).not.toHaveProperty(field);

    const asked = await readJson<{
      data: Record<string, unknown> & {
        accounts: Array<Record<string, unknown>>;
      };
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));
    expect(asked.data).toHaveProperty('allowed');
    expect(asked.data.accounts[0]).toMatchObject({
      ref: null,
      terminalSignIn: true,
      signInAllowed: true,
      namespace: expect.any(String),
    });
  });
});

describe('an explicit account selector and a pre-start cancel are scoped to the target', () => {
  test('a read or a cancel that names a saved account does not reach the default account’s attempt', async () => {
    const { app, spawned } = codexRoutes({}, { profiles: ['work'] });
    await post(app, '/agent/codex/account-login', { attemptId: ATTEMPT });
    spawned.emitPrompt();

    const read = await readJson<{
      data: { login: unknown; attempt: string };
    }>(
      await app.request(
        `/agent/codex/account-login?profileRef=work&attemptId=${ATTEMPT}`,
      ),
    );
    expect(read.data).toEqual({ login: null, attempt: 'none' });
    await app.request(
      `/agent/codex/account-login?profileRef=work&attemptId=${ATTEMPT}`,
      { method: 'DELETE' },
    );
    expect(spawned.child.stop).not.toHaveBeenCalled();

    // The same attempt, asked for as what it is, is still there to be stopped.
    const own = await readJson<{ data: { attempt: string } }>(
      await app.request(`/agent/codex/account-login?attemptId=${ATTEMPT}`),
    );
    expect(own.data.attempt).toBe('yours');
  });

  test('a cancel recorded before any pin exists is scoped to its namespace: the same id still starts elsewhere', async () => {
    const config: Record<string, unknown> = {};
    const { app, spawnLogin } = codexRoutes(config);
    const shown = await shownNamespace(app, 'codex');
    // A cancel for this id arrives while the connection is in app-home...
    config.useAppHome = true;
    await app.request(`/agent/codex/account-login?attemptId=${ATTEMPT}`, {
      method: 'DELETE',
    });
    // ...and does not cancel the same id's start in the namespace it was shown.
    delete config.useAppHome;
    const started = await post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
      namespace: shown,
    });
    expect(started.status).toBe(200);
    expect(spawnLogin).toHaveBeenCalledTimes(1);
  });
});

describe('a namespace write and a sign-in start share one critical section', () => {
  test('a write admitted before a start commits first, and the start then meets what was written instead of spawning in the old namespace', async () => {
    let commit: () => void = () => undefined;
    const committing = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const config: Record<string, unknown> = {};
    const { app, spawnLogin, service } = codexRoutes(config);
    const committed: Array<Record<string, unknown>> = [];
    const connectionRoutes = createConnectionRoutes(
      {
        getConnection: service.getConnection,
        saveConnection: vi.fn(
          async (next: { config: Record<string, unknown> }) => {
            // The write has been admitted; its commit is still on its way.
            await committing;
            committed.push(next.config);
            Object.assign(config, next.config);
            return { ...next, id: 'codex' };
          },
        ),
      } as never,
      {
        applyConfigurationMutation: async (operation) =>
          operation(() => undefined),
        maySignIn: () => true,
      },
    );
    const shown = await shownNamespace(app, 'codex');

    const writing = connectionRoutes.request('/codex', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        config: { useAppHome: true },
        capabilities: ['agent-runtime'],
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The start arrives while that write is mid-commit.
    const starting = post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
      namespace: shown,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // It waits its turn: nothing has spawned.
    expect(spawnLogin).not.toHaveBeenCalled();

    commit();
    expect((await writing).status).toBe(200);
    expect(committed).toEqual([{ useAppHome: true }]);
    // Then it reads the namespace that was written, and the person's shown
    // namespace no longer matches: refused, nothing spawned.
    const refused = await starting;
    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({
      code: 'sign_in_namespace_changed',
    });
    expect(spawnLogin).not.toHaveBeenCalled();
  });

  test('a write admitted before a start cannot commit during the start’s capability probe, and is refused once the login is live', async () => {
    let release: () => void = () => undefined;
    const holdProbe = new Promise<void>((resolve) => {
      release = resolve;
    });
    const config: Record<string, unknown> = {};
    const { app, spawnLogin, manager, service } = codexRoutes(config, {
      holdProbe,
    });
    // The connection routes, over the same saved settings and the same manager.
    vi.spyOn(deviceCodeLoginManager(), 'hasLive').mockImplementation((id) =>
      manager.hasLive(id),
    );
    const committed: Array<Record<string, unknown>> = [];
    const connectionRoutes = createConnectionRoutes(
      {
        getConnection: service.getConnection,
        saveConnection: vi.fn(
          async (next: { config: Record<string, unknown> }) => {
            committed.push(next.config);
            Object.assign(config, next.config);
            return { ...next, id: 'codex' };
          },
        ),
      } as never,
      {
        applyConfigurationMutation: async (operation) =>
          operation(() => undefined),
        maySignIn: () => true,
      },
    );
    // What the accounts read said before the probe was held.
    const target = defaultAccountTarget('codex', config);
    if (!target.ok) throw new Error('codex has a default account target');
    const shown = credentialNamespaceName(
      target.engine,
      target.dir,
      target.homeEnv,
    );

    // The start is under way, held in its capability probe...
    const starting = post(app, '/agent/codex/account-login', {
      attemptId: ATTEMPT,
      namespace: shown,
    });
    await vi.waitFor(() => expect(manager.hasLive('codex')).toBe(true));
    // ...and a write that would change the namespace arrives meanwhile.
    const writing = connectionRoutes.request('/codex', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        config: { useAppHome: true },
        capabilities: ['agent-runtime'],
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    // It has not committed while the start holds the connection.
    expect(committed).toEqual([]);

    release();
    expect((await starting).status).toBe(200);
    expect(spawnLogin).toHaveBeenCalledTimes(1);
    // The write then meets the live login and is refused; nothing was written.
    expect((await writing).status).toBe(409);
    expect(committed).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe('who may sign in, and what the accounts read says', () => {
  test('the person at the host reaches the default account, not a saved profile; the read says so', async () => {
    // The shared predicate as the host session answers it: default account only.
    const { app, spawnLogin } = codexRoutes(
      {},
      { mayLogin: (_c, savedProfile) => !savedProfile },
    );

    const accounts = await readJson<{
      data: { allowed?: { signIn: boolean } };
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));
    expect(accounts.data.allowed).toEqual({ signIn: true });
    expect((await post(app, '/agent/codex/account-login')).status).toBe(200);

    for (const method of ['GET', 'POST', 'DELETE']) {
      const refused = await app.request(
        '/agent/codex/account-login?profileRef=work',
        method === 'POST'
          ? {
              method,
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            }
          : { method },
      );
      expect(refused.status, `saved profile ${method}`).toBe(403);
    }
    expect(spawnLogin).toHaveBeenCalledTimes(1);
  });

  test('a caller who may not sign in is told so by the read, and the route refuses the same caller', async () => {
    const { app, spawnLogin } = codexRoutes({}, { mayLogin: () => false });

    const accounts = await readJson<{
      data: { allowed?: { signIn: boolean } };
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));
    expect(accounts.data.allowed).toEqual({ signIn: false });
    expect((await post(app, '/agent/codex/account-login')).status).toBe(403);
    expect(spawnLogin).not.toHaveBeenCalled();
  });
});

describe('the default account signs in through the account-login routes', () => {
  test('offers the default account the login its CLI advertises, and says the engine’s own command signs it in', async () => {
    const { app } = codexRoutes({});
    const res = await app.request('/agent/codex/accounts?fields=sign-in');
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
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));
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
    }>(await app.request('/agent/muse/accounts?fields=sign-in'));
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

  test.each([
    'CLAUDE_SECURESTORAGE_CONFIG_DIR',
    'claude_securestorage_config_dir',
    'Claude_SecureStorage_Config_Dir',
  ])(
    'a Claude connection that moves the credential store with %s keeps its sign-in somewhere of its own: no sign-in is offered or started',
    async (key) => {
      browserStart.mockClear();
      const config = { env: { [key]: makeTempDir('station-secure-store-') } };
      const { app } = codexRoutes(config);

      const accounts = await readJson<{
        data: { accounts: Array<Record<string, unknown>> };
      }>(await app.request('/agent/claude/accounts?fields=sign-in'));
      expect(accounts.data.accounts[0]).toMatchObject({
        ref: null,
        login: 'unavailable',
        terminalSignIn: false,
      });
      // No namespace is named for it either: there is no default one to expect.
      expect(accounts.data.accounts[0]).not.toHaveProperty('namespace');
      expect(defaultAccountTarget('claude', config)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('folder of its own'),
      });
      const started = await post(app, '/agent/claude/account-login', {
        attemptId: ATTEMPT,
      });
      expect(started.status).toBe(409);
      expect(browserStart).not.toHaveBeenCalled();
    },
  );

  test.each([
    ['claude', 'a Runs through route', { proxyConnectionId: 'proxy' }],
    [
      'claude',
      'an explicit ANTHROPIC_API_KEY',
      { env: { ANTHROPIC_API_KEY: 'sk-x' } },
    ],
    [
      'claude',
      'an explicit ANTHROPIC_AUTH_TOKEN',
      { env: { anthropic_auth_token: 'tok' } },
    ],
    [
      'claude',
      'an explicit CLAUDE_CODE_OAUTH_TOKEN',
      { env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' } },
    ],
    ['codex', 'a Runs through route', { proxyConnectionId: 'proxy' }],
    [
      'codex',
      'an explicit CODEX_ACCESS_TOKEN',
      { env: { CODEX_ACCESS_TOKEN: 'tok-x' } },
    ],
  ] as const)(
    '%s: a launch that authenticates with %s is not offered the default account sign-in, and a start is refused',
    async (engine, _what, config) => {
      browserStart.mockClear();
      const accountAuth = vi.fn(async () => ({ state: 'unauthenticated' }));
      const { app, spawnLogin } = codexRoutes({ ...config }, { accountAuth });

      const accounts = await readJson<{
        data: { accounts: Array<Record<string, unknown>> };
      }>(await app.request(`/agent/${engine}/accounts?fields=sign-in`));
      expect(accounts.data.accounts[0]).toMatchObject({
        ref: null,
        login: 'unavailable',
        terminalSignIn: false,
      });
      // No namespace is named: there is no default sign-in to expect.
      expect(accounts.data.accounts[0]).not.toHaveProperty('namespace');
      // The CLI login is still a fact worth showing, so its state is read.
      expect(accountAuth).toHaveBeenCalledTimes(1);
      expect(defaultAccountTarget(engine, config)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('don’t use the engine’s own sign-in'),
      });

      const started = await post(app, `/agent/${engine}/account-login`, {
        attemptId: ATTEMPT,
      });
      expect(started.status).toBe(409);
      expect(await readJson(started)).toMatchObject({
        data: { outcome: 'unsupported' },
      });
      expect(spawnLogin).not.toHaveBeenCalled();
      expect(browserStart).not.toHaveBeenCalled();
    },
  );

  test.each(['OPENAI_API_KEY', 'CODEX_API_KEY', 'codex_api_key'])(
    'codex: %s is ignored by app-server, so the default account sign-in stays available',
    async (name) => {
      const config = { env: { [name]: 'sk-ignored' } };
      const { app } = codexRoutes({ ...config });
      const accounts = await readJson<{
        data: { accounts: Array<Record<string, unknown>> };
      }>(await app.request('/agent/codex/accounts?fields=sign-in'));
      expect(accounts.data.accounts[0]).toMatchObject({
        ref: null,
        terminalSignIn: true,
        namespace: expect.any(String),
      });
      expect(accounts.data.accounts[0]?.login).not.toBe('unavailable');
      expect(defaultAccountTarget('codex', config)).toMatchObject({ ok: true });
    },
  );

  test.each([
    ['claude', 'own-folder', { configHome: '/elsewhere/claude' }],
    [
      'claude',
      'own-folder',
      { env: { claude_securestorage_config_dir: '/elsewhere/store' } },
    ],
    ['codex', 'own-folder', { configHome: '/elsewhere/codex' }],
    ['claude', 'connect-through', { proxyConnectionId: 'proxy' }],
    ['codex', 'connect-through', { proxyConnectionId: 'proxy' }],
    ['claude', 'connection-key', { env: { ANTHROPIC_API_KEY: 'sk-x' } }],
    ['claude', 'connection-key', { env: { ANTHROPIC_AUTH_TOKEN: 'tok' } }],
    ['claude', 'connection-key', { env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' } }],
    ['codex', 'connection-key', { env: { CODEX_ACCESS_TOKEN: 'tok' } }],
  ] as const)(
    '%s: the accounts read says why sign-in is unavailable (%s), and the refused start says the same',
    async (engine, reason, config) => {
      const { app } = codexRoutes({ ...config });
      const accounts = await readJson<{
        data: { accounts: Array<Record<string, unknown>> };
      }>(await app.request(`/agent/${engine}/accounts?fields=sign-in`));
      expect(accounts.data.accounts[0]).toMatchObject({
        ref: null,
        login: 'unavailable',
        terminalSignIn: false,
        signInUnavailable: reason,
      });

      const started = await post(app, `/agent/${engine}/account-login`, {
        attemptId: ATTEMPT,
      });
      expect(started.status).toBe(409);
      const refused = await readJson<{ error: string }>(started);
      expect(refused.error).toBe(
        {
          'own-folder':
            'This connection keeps its sign-in in a folder of its own. Sign in with the engine’s own command on the computer Station runs on.',
          'connect-through':
            'This connection goes through a saved proxy, so its chats don’t use the engine’s own sign-in. Choose the engine’s own account under Runs through to sign in here.',
          'connection-key':
            'This connection’s custom settings give the engine a key of its own, so its chats don’t use the engine’s own sign-in. Choose the engine’s own account under Runs through to sign in here.',
        }[reason],
      );
    },
  );

  test.each([
    ['claude', 'connection-key', { env: { ANTHROPIC_API_KEY: 'sk-x' } }],
    ['claude', 'connect-through', { proxyConnectionId: 'proxy' }],
    ['codex', 'connection-key', { env: { CODEX_ACCESS_TOKEN: 'tok' } }],
    ['codex', 'connect-through', { proxyConnectionId: 'proxy' }],
  ] as const)(
    '%s: a config home of its own combined with a launch that uses %s explains the launch credential, not the home, and reads no status from that home',
    async (engine, reason, combined) => {
      browserStart.mockClear();
      const accountAuth = vi.fn(async () => ({ state: 'authenticated' }));
      const config = {
        configHome: makeTempDir('station-combined-home-'),
        ...combined,
      };
      const { app, spawnLogin } = codexRoutes({ ...config }, { accountAuth });

      const accounts = await readJson<{
        data: { accounts: Array<Record<string, unknown>> };
      }>(await app.request(`/agent/${engine}/accounts?fields=sign-in`));
      expect(accounts.data.accounts[0]).toMatchObject({
        ref: null,
        login: 'unavailable',
        terminalSignIn: false,
        signInUnavailable: reason,
      });
      expect(accounts.data.accounts[0]).not.toHaveProperty('namespace');
      // The custom home's restriction holds: no status probe runs against it.
      expect(accountAuth).not.toHaveBeenCalled();
      expect(defaultAccountTarget(engine, config)).toMatchObject({
        ok: false,
        unavailable: reason,
      });
      expect(defaultAccountTarget(engine, config)).not.toHaveProperty(
        'statusHome',
      );

      // And nothing is signed in, here or in that home.
      const started = await post(app, `/agent/${engine}/account-login`, {
        attemptId: ATTEMPT,
      });
      expect(started.status).toBe(409);
      expect(spawnLogin).not.toHaveBeenCalled();
      expect(browserStart).not.toHaveBeenCalled();
    },
  );

  test('claude: the secure-storage override combined with an explicit key explains the key, not the folder', () => {
    expect(
      defaultAccountTarget('claude', {
        env: {
          CLAUDE_SECURESTORAGE_CONFIG_DIR: '/elsewhere/store',
          ANTHROPIC_API_KEY: 'sk-x',
        },
      }),
    ).toMatchObject({ ok: false, unavailable: 'connection-key' });
  });

  test('a config home of its own with only a credential the engine ignores is still a folder of its own', async () => {
    const config = {
      configHome: makeTempDir('station-ignored-key-home-'),
      env: { OPENAI_API_KEY: 'sk-ignored', CODEX_API_KEY: 'sk-ignored' },
    };
    const { app } = codexRoutes({ ...config });
    const accounts = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(await app.request('/agent/codex/accounts?fields=sign-in'));
    expect(accounts.data.accounts[0]).toMatchObject({
      login: 'unavailable',
      signInUnavailable: 'own-folder',
    });
  });

  test('codex: Station’s app home reads terminalSignIn: false and is signed in from here, so it reports no reason and offers the login', async () => {
    const { app } = codexRoutes({ useAppHome: true });
    const accounts = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(await app.request(`/agent/codex/accounts?fields=sign-in`));

    // The bare command misses the account (no terminal sign-in), but Station
    // signs it in: a login is offered, a namespace is named, and no reason.
    expect(accounts.data.accounts[0]).toMatchObject({
      ref: null,
      terminalSignIn: false,
      namespace: expect.any(String),
    });
    expect(accounts.data.accounts[0]?.login).not.toBe('unavailable');
    expect(accounts.data.accounts[0]).not.toHaveProperty('signInUnavailable');
  });

  test.each(['OPENAI_API_KEY', 'CODEX_API_KEY'])(
    'codex: only %s set reports no reason and keeps sign-in available',
    async (name) => {
      const { app } = codexRoutes({ env: { [name]: 'sk-ignored' } });
      const accounts = await readJson<{
        data: { accounts: Array<Record<string, unknown>> };
      }>(await app.request('/agent/codex/accounts?fields=sign-in'));
      expect(accounts.data.accounts[0]).not.toHaveProperty('signInUnavailable');
    },
  );

  test('the reason is only sent to a client that asked for the sign-in fields', async () => {
    const { app } = codexRoutes({ proxyConnectionId: 'proxy' });
    const plain = await readJson<{
      data: { accounts: Array<Record<string, unknown>> };
    }>(await app.request('/agent/codex/accounts'));
    expect(plain.data.accounts[0]).not.toHaveProperty('signInUnavailable');
    expect(plain.data.accounts[0]).not.toHaveProperty('terminalSignIn');
  });

  test('an empty credential value, and another engine’s credential name, leave the default account signable', async () => {
    expect(
      defaultAccountTarget('codex', { env: { CODEX_ACCESS_TOKEN: '' } }),
    ).toMatchObject({ ok: true });
    expect(
      defaultAccountTarget('claude', { env: { ANTHROPIC_API_KEY: '' } }),
    ).toMatchObject({ ok: true });
    expect(
      defaultAccountTarget('claude', { env: { OPENAI_API_KEY: 'sk-x' } }),
    ).toMatchObject({ ok: true });
    expect(
      defaultAccountTarget('codex', { env: { ANTHROPIC_API_KEY: 'sk-x' } }),
    ).toMatchObject({ ok: true });
  });

  test('the secure-storage override is not a selector for Codex, and the plain Claude connection keeps its default account', () => {
    expect(
      defaultAccountTarget('codex', {
        env: { CLAUDE_SECURESTORAGE_CONFIG_DIR: '/elsewhere' },
      }),
    ).toMatchObject({ ok: true });
    expect(
      defaultAccountTarget('claude', { env: { FOO: 'bar' } }),
    ).toMatchObject({ ok: true, terminalSignIn: true });
  });

  test('a Claude code goes to the login of the attempt that sent it, never to whichever login waits on the namespace', async () => {
    const waiting = {
      engine: 'claude',
      mechanism: 'browser-code',
      phase: 'awaiting-code',
      startedAt: '2026-11-29T12:00:00.000Z',
      expiresAt: '2026-11-29T12:15:00.000Z',
    };
    browserStart.mockResolvedValue(waiting);
    browserSubmitByAttempt.mockReturnValue({ ...waiting, phase: 'verifying' });
    const { app } = codexRoutes({});
    await post(app, '/agent/claude/account-login', { attemptId: ATTEMPT });

    const sent = await post(app, '/agent/claude/account-login', {
      attemptId: ATTEMPT,
      code: 'AUTH#STATE',
    });

    expect(sent.status).toBe(200);
    expect(browserSubmitByAttempt).toHaveBeenCalledTimes(1);
    expect(browserSubmitByAttempt.mock.calls[0].slice(0, 2)).toEqual([
      ATTEMPT,
      'AUTH#STATE',
    ]);
    // Not the namespace's login: that is whichever attempt happens to be there.
    expect(browserSubmit).not.toHaveBeenCalled();

    // A code with no attempt of its own for a default account is refused: it
    // would otherwise reach somebody else's login on the same namespace.
    const anonymous = await post(app, '/agent/claude/account-login', {
      code: 'AUTH#STATE',
    });
    expect(anonymous.status).toBe(400);
    expect(browserSubmit).not.toHaveBeenCalled();
    expect(browserSubmitByAttempt).toHaveBeenCalledTimes(1);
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
