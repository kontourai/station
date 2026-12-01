import { afterEach, describe, expect, test, vi } from 'vitest';
import { engineProxyLaunch } from '../engine-proxy-routing.js';
import { resolveLaunchCredential } from '../launch-credential.js';

const locked = vi.hoisted(() => ({ value: false }));
vi.mock('../../../security/managed-engine-limits.js', async (original) => ({
  ...(await original<
    typeof import('../../../security/managed-engine-limits.js')
  >()),
  managedEngineEnvironmentLocked: () => locked.value,
}));

afterEach(() => {
  locked.value = false;
});

const proxyConnection = {
  id: 'proxy',
  name: 'Work proxy',
  type: 'openai-compat',
  enabled: true,
  config: { baseUrl: 'https://proxy.example.test/v1', apiKey: 'proxy-key-1' },
} as never;

describe('resolveLaunchCredential: what authenticates the launch, from the settings alone', () => {
  test.each(['claude', 'codex'] as const)(
    '%s: no route and no explicit credential means the CLI login',
    (engine) => {
      expect(resolveLaunchCredential(engine, undefined)).toEqual({
        kind: 'cli-login',
      });
      expect(
        resolveLaunchCredential(engine, { env: { HTTP_PROXY: 'x' } }),
      ).toEqual({ kind: 'cli-login' });
    },
  );

  test.each(['claude', 'codex'] as const)(
    '%s: a Connect through route replaces the CLI login, and the launch really uses the proxy key',
    (engine) => {
      const config = { proxyConnectionId: 'proxy' };
      expect(resolveLaunchCredential(engine, config)).toEqual({
        kind: 'proxy',
      });
      // The launch projection from the same settings carries the proxy's key.
      const launch = engineProxyLaunch(engine, config, [proxyConnection]);
      expect(launch.route?.connectionId).toBe('proxy');
      expect(
        engine === 'claude'
          ? launch.env?.ANTHROPIC_AUTH_TOKEN
          : launch.env?.STATION_ENGINE_PROXY_KEY,
      ).toBe('proxy-key-1');
    },
  );

  test.each([
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'anthropic_api_key',
    'Claude_Code_Oauth_Token',
  ])(
    'claude: an explicit %s in the connection environment replaces the CLI login',
    (name) => {
      expect(
        resolveLaunchCredential('claude', { env: { [name]: 'sk-explicit' } }),
      ).toEqual({ kind: 'override' });
    },
  );

  test.each(['CODEX_ACCESS_TOKEN', 'codex_access_token'])(
    'codex: an explicit %s in the connection environment replaces the stored login',
    (name) => {
      expect(
        resolveLaunchCredential('codex', { env: { [name]: 'tok-explicit' } }),
      ).toEqual({ kind: 'override' });
    },
  );

  test.each(['OPENAI_API_KEY', 'CODEX_API_KEY', 'openai_api_key'])(
    'codex: %s is ignored by app-server, so it leaves the stored login in charge',
    (name) => {
      expect(
        resolveLaunchCredential('codex', { env: { [name]: 'sk-ignored' } }),
      ).toEqual({ kind: 'cli-login' });
    },
  );

  test('an empty value masks an inherited credential and supplies none', () => {
    expect(
      resolveLaunchCredential('claude', {
        env: { ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '   ' },
      }),
    ).toEqual({ kind: 'cli-login' });
  });

  test("another engine's credential name is not this engine's override", () => {
    expect(
      resolveLaunchCredential('claude', { env: { OPENAI_API_KEY: 'sk-x' } }),
    ).toEqual({ kind: 'cli-login' });
    expect(
      resolveLaunchCredential('codex', { env: { ANTHROPIC_API_KEY: 'sk-x' } }),
    ).toEqual({ kind: 'cli-login' });
  });

  test('a locked managed environment applies neither route nor overlay, as the launch does', () => {
    locked.value = true;
    const config = {
      proxyConnectionId: 'proxy',
      env: { ANTHROPIC_API_KEY: 'sk-explicit' },
    };
    expect(resolveLaunchCredential('claude', config)).toEqual({
      kind: 'cli-login',
    });
    expect(engineProxyLaunch('claude', config, [proxyConnection])).toEqual({
      env: undefined,
      args: [],
    });
  });
});
