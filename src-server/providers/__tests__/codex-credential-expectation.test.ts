/**
 * A first send that was shown an account is judged where the Codex adapter
 * selects its credential and launch environment, not only at the early
 * admission check. The deferred race: admission passes on one read of the
 * connection's settings, the settings change, and the adapter's own read must
 * refuse before a process is spawned.
 */
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { selectCredentialFromSettings } from '../../routes/connections/app-home.js';
import { CodexAdapter } from '../adapters/codex-adapter.js';
import { createCredentialProfileAppHomeEnvResolver } from '../app-home/credential-profile-env.js';

const makeTempDir = trackTempDirs();

type Settings = {
  credentialRecovery?: unknown;
  config?: Record<string, unknown>;
};

function adapterOn(
  current: { settings: Settings },
  extra: Partial<ConstructorParameters<typeof CodexAdapter>[0]> = {},
) {
  const processFactory = vi.fn(() => {
    throw new Error('no process may be spawned');
  });
  const adapter = new CodexAdapter({
    processFactory: processFactory as never,
    getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
      engine: 'codex',
      homeDir: makeTempDir('station-codex-expectation-'),
      loadConnectionSettings: async () => current.settings,
      selectCredential: (settings) =>
        selectCredentialFromSettings('codex', settings),
    }),
    ...extra,
  });
  return { adapter, processFactory };
}

const shownDefault = (settings: Settings) => ({
  profileRef: null,
  namespace: selectCredentialFromSettings('codex', settings).namespace,
});

describe('Codex start: the credential a first send was shown', () => {
  test('settings that change after admission and before the provider start are refused, and nothing spawns', async () => {
    const current = { settings: {} as Settings };
    const { adapter, processFactory } = adapterOn(current);
    // Admission saw the default account in its namespace.
    const expectedCredential = shownDefault(current.settings);
    // A saved account becomes the one sessions run on before the adapter reads.
    current.settings = {
      credentialRecovery: {
        profiles: [{ ref: 'work' }],
        activeProfileRef: 'work',
      },
    };

    await expect(
      adapter.startSession({
        provider: 'codex',
        threadId: 'thread-account-moved',
        cwd: makeTempDir('station-codex-cwd-'),
        expectedCredential,
      }),
    ).rejects.toMatchObject({
      code: 'execution_credential_changed',
      failurePhase: 'refused',
    });
    expect(processFactory).not.toHaveBeenCalled();
  });

  test('a default account that gains a config home of its own after admission is refused, and nothing spawns', async () => {
    const current = { settings: {} as Settings };
    const { adapter, processFactory } = adapterOn(current);
    const expectedCredential = shownDefault(current.settings);
    current.settings = { config: { configHome: '/elsewhere/codex' } };

    await expect(
      adapter.startSession({
        provider: 'codex',
        threadId: 'thread-namespace-moved',
        cwd: makeTempDir('station-codex-cwd-'),
        expectedCredential,
      }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    expect(processFactory).not.toHaveBeenCalled();
  });

  test('CODEX_ACCESS_TOKEN added after the sheet was shown refuses the held start and spawns nothing', async () => {
    const current = { settings: {} as Settings };
    const { adapter, processFactory } = adapterOn(current);
    const expectedCredential = shownDefault(current.settings);
    current.settings = { config: { env: { CODEX_ACCESS_TOKEN: 'tok-x' } } };

    await expect(
      adapter.startSession({
        provider: 'codex',
        threadId: 'thread-access-token',
        cwd: makeTempDir('station-codex-cwd-'),
        expectedCredential,
      }),
    ).rejects.toMatchObject({
      code: 'execution_credential_changed',
      failurePhase: 'refused',
    });
    expect(processFactory).not.toHaveBeenCalled();
  });

  test.each(['OPENAI_API_KEY', 'CODEX_API_KEY'])(
    '%s added after the sheet was shown does not refuse: app-server ignores it',
    async (name) => {
      const current = { settings: {} as Settings };
      const { adapter, processFactory } = adapterOn(current);
      const expectedCredential = shownDefault(current.settings);
      current.settings = { config: { env: { [name]: 'sk-ignored' } } };

      // It gets past the credential check to the process factory (which this
      // test makes throw), never to a credential refusal.
      await expect(
        adapter.startSession({
          provider: 'codex',
          threadId: 'thread-ignored-key',
          cwd: makeTempDir('station-codex-cwd-'),
          expectedCredential,
        }),
      ).rejects.not.toMatchObject({ code: 'execution_credential_changed' });
      expect(processFactory).toHaveBeenCalled();
    },
  );

  test('the connection launch read is judged too, and refuses before the process starts', async () => {
    const current = { settings: {} as Settings };
    const seen: unknown[] = [];
    const { adapter, processFactory } = adapterOn(current, {
      getConnectionLaunch: async (guard) => {
        seen.push(guard);
        throw Object.assign(new Error('moved'), {
          code: 'execution_credential_changed',
        });
      },
    });
    const expectedCredential = shownDefault(current.settings);

    await expect(
      adapter.startSession({
        provider: 'codex',
        threadId: 'thread-launch-read',
        cwd: makeTempDir('station-codex-cwd-'),
        expectedCredential,
      }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    expect(seen).toEqual([{ expectedCredential }]);
    expect(processFactory).not.toHaveBeenCalled();
  });

  test('an adapter with no reader for the selection refuses an expectation instead of launching unchecked', async () => {
    const processFactory = vi.fn();
    const adapter = new CodexAdapter({
      processFactory: processFactory as never,
    });

    await expect(
      adapter.startSession({
        provider: 'codex',
        threadId: 'thread-unverifiable',
        cwd: makeTempDir('station-codex-cwd-'),
        expectedCredential: { profileRef: null },
      }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    expect(processFactory).not.toHaveBeenCalled();
  });
});

describe('#6857 Codex: a login Station inherited', () => {
  test.each([
    ['a saved account does not use it', 'work', undefined, ''],
    ['the default account keeps it', undefined, undefined, undefined],
    ['one set on the connection counts', 'work', 'configured', 'configured'],
  ])('%s', async (_name, activeProfileRef, configured, expected) => {
    const { adapter, processFactory } = adapterOn(
      {
        settings: {
          credentialRecovery: {
            profiles: [{ ref: 'work' }],
            ...(activeProfileRef ? { activeProfileRef } : {}),
          },
        },
      },
      {
        getConnectionEnv: async () =>
          configured ? { CODEX_ACCESS_TOKEN: configured } : undefined,
      },
    );
    await adapter
      .startSession({
        provider: 'codex',
        threadId: 'thread-inherited-login',
        cwd: makeTempDir('station-codex-cwd-'),
      })
      .catch(() => undefined);
    // Laid over Station's own environment; undefined leaves that as it is.
    const [env] = processFactory.mock.calls[0] as unknown as [
      Record<string, string> | undefined,
    ];
    expect(env?.CODEX_ACCESS_TOKEN).toBe(expected);
  });
});
