import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { selectCredentialFromSettings } from '../../../routes/connections/app-home.js';
import {
  assertCredentialExpectation,
  CREDENTIAL_REFUSAL_TEXT,
  CredentialSelectionChangedError,
} from '../credential-expectation.js';
import {
  assertSettingsCredentialExpectation,
  createCredentialProfileAppHomeEnvPeek,
  createCredentialProfileAppHomeEnvResolver,
} from '../credential-profile-env.js';

const makeTempDir = trackTempDirs();

type Settings = {
  credentialRecovery?: unknown;
  config?: Record<string, unknown>;
};

function resolverOn(
  current: { settings: Settings | (() => Promise<Settings>) },
  engine: 'claude' | 'codex' = 'codex',
  wired = true,
) {
  return createCredentialProfileAppHomeEnvResolver({
    engine,
    homeDir: makeTempDir('station-expectation-'),
    loadConnectionSettings: async () =>
      typeof current.settings === 'function'
        ? current.settings()
        : current.settings,
    ...(wired
      ? {
          selectCredential: (settings: Settings | undefined) =>
            selectCredentialFromSettings(engine, settings),
        }
      : {}),
  });
}

const shown = (settings: Settings, engine: 'claude' | 'codex' = 'codex') => ({
  profileRef: null,
  namespace: selectCredentialFromSettings(engine, settings).namespace,
});

describe('a credential expectation is judged against the settings the environment is built from', () => {
  test('holds for the default account in the namespace that was shown, and for the active saved account', async () => {
    const current = { settings: {} as Settings };
    await expect(
      resolverOn(current)(undefined, shown(current.settings)),
    ).resolves.toEqual({ profileRef: null });

    const saved: Settings = {
      credentialRecovery: {
        profiles: [{ ref: 'work' }],
        activeProfileRef: 'work',
      },
    };
    const withSaved = { settings: saved };
    await expect(
      resolverOn(withSaved)(undefined, { profileRef: 'work' }),
    ).resolves.toMatchObject({ profileRef: 'work' });
  });

  test('a settings change after the check that admitted a start is refused by the read its environment is built from', async () => {
    const current = { settings: {} as Settings };
    const resolve = resolverOn(current);
    // What admission was shown and judged against its own read.
    const expected = shown(current.settings);
    expect(
      selectCredentialFromSettings('codex', current.settings).namespace,
    ).toBe(expected.namespace);
    // The connection's settings change before the adapter reads them again.
    current.settings = {
      credentialRecovery: {
        profiles: [{ ref: 'work' }],
        activeProfileRef: 'work',
      },
    };

    await expect(resolve(undefined, expected)).rejects.toMatchObject({
      code: 'execution_credential_changed',
    });
  });

  test.each([
    [
      'another account became the active one',
      {
        credentialRecovery: {
          profiles: [{ ref: 'work' }],
          activeProfileRef: 'work',
        },
      },
    ],
    [
      'the default account moved to an app home',
      { config: { useAppHome: true } },
    ],
    [
      'the default account moved to a config home of its own',
      { config: { configHome: '/elsewhere/codex' } },
    ],
  ] as Array<[string, Settings]>)(
    'refuses a default-account expectation when %s, before any home is created',
    async (_what, changed) => {
      const expected = shown({});
      const homeDir = makeTempDir('station-expectation-nohome-');
      const resolve = createCredentialProfileAppHomeEnvResolver({
        engine: 'codex',
        homeDir,
        loadConnectionSettings: async () => changed,
        selectCredential: (settings) =>
          selectCredentialFromSettings('codex', settings),
      });
      await expect(resolve(undefined, expected)).rejects.toBeInstanceOf(
        CredentialSelectionChangedError,
      );
    },
  );

  test('a saved-account expectation is refused when the active account moved on, and the Agent’s pin wins over the active one', async () => {
    const active = (ref: string): Settings => ({
      credentialRecovery: {
        profiles: [{ ref: 'work' }, { ref: 'other' }],
        activeProfileRef: ref,
      },
    });
    await expect(
      resolverOn({ settings: active('other') })(undefined, {
        profileRef: 'work',
      }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    await expect(
      resolverOn({ settings: active('other') })('work', { profileRef: 'work' }),
    ).resolves.toMatchObject({ profileRef: 'work' });
    await expect(
      resolverOn({ settings: active('work') })('other', { profileRef: 'work' }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
  });

  test('a resolver that cannot read the selection, or whose read fails, refuses rather than running unchecked', async () => {
    await expect(
      resolverOn(
        { settings: {} },
        'codex',
        false,
      )(undefined, {
        profileRef: null,
      }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    const failing = resolverOn({
      settings: async () => {
        throw new Error('config unreadable');
      },
    });
    await expect(
      failing(undefined, { profileRef: null }),
    ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    // Without an expectation the same failure degrades to the global config,
    // exactly as before.
    await expect(failing(undefined)).resolves.toBeUndefined();
  });

  test('a start that carries no expectation is untouched, with or without the reader wired', async () => {
    const current = { settings: {} as Settings };
    const select = vi.fn();
    const resolve = createCredentialProfileAppHomeEnvResolver({
      engine: 'codex',
      homeDir: makeTempDir('station-expectation-'),
      loadConnectionSettings: async () => current.settings,
      selectCredential: select,
    });
    await expect(resolve(undefined)).resolves.toEqual({ profileRef: null });
    expect(select).not.toHaveBeenCalled();
  });

  test('the peek resolver judges the same way', async () => {
    const peek = createCredentialProfileAppHomeEnvPeek({
      engine: 'codex',
      homeDir: makeTempDir('station-expectation-'),
      loadConnectionSettings: async () => ({ config: { useAppHome: true } }),
      selectCredential: (settings) =>
        selectCredentialFromSettings('codex', settings),
    });
    await expect(peek(undefined, shown({}))).rejects.toMatchObject({
      code: 'execution_credential_changed',
    });
  });

  test('the connection launch read judges the same expectation against its own snapshot', () => {
    const options = {
      selectCredential: (settings: Settings | undefined) =>
        selectCredentialFromSettings('claude', settings),
    };
    const expected = shown({}, 'claude');
    expect(() =>
      assertSettingsCredentialExpectation(options, {}, undefined, expected),
    ).not.toThrow();
    expect(() =>
      assertSettingsCredentialExpectation(
        options,
        { config: { env: { claude_securestorage_config_dir: '/x' } } },
        undefined,
        expected,
      ),
    ).toThrow(CredentialSelectionChangedError);
    expect(() =>
      assertSettingsCredentialExpectation({}, {}, undefined, expected),
    ).toThrow(CREDENTIAL_REFUSAL_TEXT.unreadable);
  });

  test.each(['proxy', 'override'] as const)(
    'a default-account expectation is refused when the launch authenticates with a %s, with or without a namespace',
    (launch) => {
      for (const expected of [
        { profileRef: null },
        { profileRef: null, namespace: 'ns-the-sheet-showed' },
      ])
        expect(() =>
          assertCredentialExpectation(expected, {
            activeProfileRef: null,
            namespace: 'ns-the-sheet-showed',
            launch,
          }),
        ).toThrow(CREDENTIAL_REFUSAL_TEXT[launch]);
      // The Agent's own saved account is the credential then, as at start.
      expect(() =>
        assertCredentialExpectation(
          { profileRef: 'work' },
          { activeProfileRef: null, launch },
          'work',
        ),
      ).not.toThrow();
      // Without a proxy or override, the same selection holds.
      expect(() =>
        assertCredentialExpectation(
          { profileRef: null, namespace: 'ns-the-sheet-showed' },
          { activeProfileRef: null, namespace: 'ns-the-sheet-showed' },
        ),
      ).not.toThrow();
    },
  );

  test('the refusal is a definitive pre-launch one that names no account and no path', () => {
    let failure: unknown;
    try {
      assertCredentialExpectation(
        { profileRef: 'secret-account', namespace: 'ns-secret-namespace' },
        { activeProfileRef: 'other' },
      );
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(CredentialSelectionChangedError);
    expect(failure).toMatchObject({
      code: 'execution_credential_changed',
      failurePhase: 'refused',
      kind: 'conflict',
      retryable: false,
    });
    expect((failure as Error).message).not.toMatch(
      /secret-account|ns-secret-namespace/,
    );
  });
});
