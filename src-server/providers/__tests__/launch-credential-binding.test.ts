/**
 * A held first send is bound to the default account the person signed in to.
 * What actually authenticates a launch can be something else the same settings
 * select: a Connect through proxy key, or an explicit credential in the
 * connection's environment. Switching to one after the sign-in sheet was shown
 * must refuse the start, from the same settings read the launch is built from,
 * and start nothing. The chain is the production one: the account read's
 * selection, the target resolver, the app-home resolver, the launch check and
 * the launch projection.
 */
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { selectCredentialFromSettings } from '../../routes/connections/app-home.js';
import { engineProxyLaunch } from '../../services/connections/engine-proxy-routing.js';
import { CodexAdapter } from '../adapters/codex-adapter.js';
import { CredentialSelectionChangedError } from '../app-home/credential-expectation.js';
import {
  assertSettingsCredentialExpectation,
  createCredentialProfileAppHomeEnvResolver,
} from '../app-home/credential-profile-env.js';

const makeTempDir = trackTempDirs();

type Settings = {
  credentialRecovery?: unknown;
  config?: Record<string, unknown>;
};
type Engine = 'claude' | 'codex';

const proxyConnection = {
  id: 'proxy',
  name: 'Work proxy',
  type: 'openai-compat',
  enabled: true,
  config: { baseUrl: 'https://proxy.example.test/v1', apiKey: 'proxy-key-1' },
} as never;

const SWITCHES: Array<[Engine, string, Settings]> = [
  [
    'claude',
    'Connect through a saved proxy',
    { config: { proxyConnectionId: 'proxy' } },
  ],
  [
    'claude',
    'an explicit ANTHROPIC_API_KEY',
    { config: { env: { ANTHROPIC_API_KEY: 'sk-x' } } },
  ],
  [
    'claude',
    'an explicit ANTHROPIC_AUTH_TOKEN',
    { config: { env: { ANTHROPIC_AUTH_TOKEN: 'tok' } } },
  ],
  [
    'claude',
    'an explicit CLAUDE_CODE_OAUTH_TOKEN',
    { config: { env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' } } },
  ],
  [
    'codex',
    'Connect through a saved proxy',
    { config: { proxyConnectionId: 'proxy' } },
  ],
  [
    'codex',
    'an explicit CODEX_ACCESS_TOKEN',
    { config: { env: { CODEX_ACCESS_TOKEN: 'tok-x' } } },
  ],
];

/** What the sign-in sheet was shown, before anything below changed. */
const shown = (engine: Engine) => ({
  profileRef: null,
  namespace: selectCredentialFromSettings(engine, {}).namespace,
});

describe.each(SWITCHES)(
  '%s: switching to %s after the sign-in sheet was shown',
  (engine, _what, changed) => {
    test('the selection no longer names the namespace that was shown', () => {
      const selection = selectCredentialFromSettings(engine, changed);
      expect(selection).toMatchObject({
        activeProfileRef: null,
        launch: expect.stringMatching(/^(proxy|override)$/),
      });
      expect(selection).not.toHaveProperty('namespace');
      expect(shown(engine).namespace).toEqual(expect.any(String));
    });

    test('the app-home read refuses before any home is created', async () => {
      const resolve = createCredentialProfileAppHomeEnvResolver({
        engine,
        homeDir: makeTempDir('station-launch-credential-'),
        loadConnectionSettings: async () => changed,
        selectCredential: (settings) =>
          selectCredentialFromSettings(engine, settings),
      });
      await expect(resolve(undefined, shown(engine))).rejects.toMatchObject({
        code: 'execution_credential_changed',
      });
      // An ordinary start with no expectation is unchanged.
      await expect(resolve(undefined)).resolves.toEqual({ profileRef: null });
    });

    test('the launch check refuses from the same settings read', () => {
      expect(() =>
        assertSettingsCredentialExpectation(
          {
            selectCredential: (settings) =>
              selectCredentialFromSettings(engine, settings),
          },
          changed,
          undefined,
          shown(engine),
        ),
      ).toThrow(CredentialSelectionChangedError);
    });
  },
);

describe.each(['claude', 'codex'] as const)(
  '%s: the launch really would have used the proxy',
  (engine) => {
    test('the launch projection from the settings that were refused carries the proxy key', () => {
      const launch = engineProxyLaunch(engine, { proxyConnectionId: 'proxy' }, [
        proxyConnection,
      ]);
      expect(launch.route?.connectionId).toBe('proxy');
      expect(
        engine === 'claude'
          ? launch.env?.ANTHROPIC_AUTH_TOKEN
          : launch.env?.STATION_ENGINE_PROXY_KEY,
      ).toBe('proxy-key-1');
      if (engine === 'claude')
        expect(launch.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe('');
    });
  },
);

describe('Codex: the adapter starts no process when the launch selects something else', () => {
  test.each(SWITCHES.filter(([engine]) => engine === 'codex'))(
    '%s: %s',
    async (_engine, _what, changed) => {
      const current = { settings: {} as Settings };
      const processFactory = vi.fn(() => {
        throw new Error('no process may be spawned');
      });
      const adapter = new CodexAdapter({
        processFactory: processFactory as never,
        getAppHomeEnv: createCredentialProfileAppHomeEnvResolver({
          engine: 'codex',
          homeDir: makeTempDir('station-launch-credential-'),
          loadConnectionSettings: async () => current.settings,
          selectCredential: (settings) =>
            selectCredentialFromSettings('codex', settings),
        }),
      });
      const expectedCredential = shown('codex');
      current.settings = changed;

      await expect(
        adapter.startSession({
          provider: 'codex',
          threadId: 'thread-launch-switched',
          cwd: makeTempDir('station-launch-credential-cwd-'),
          expectedCredential,
        }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
      expect(processFactory).not.toHaveBeenCalled();
    },
  );
});
