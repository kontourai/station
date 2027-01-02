/**
 * What will actually authenticate an engine's session, derived from the
 * connection's saved settings alone.
 *
 * The engine's own CLI login is only one of the things that can: a **Connect
 * through** route replaces it with the proxy's key, and a supported explicit
 * credential in the connection's environment (`ANTHROPIC_API_KEY`,
 * `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, and Codex's
 * `CODEX_ACCESS_TOKEN`) does the same. A sign-in to the engine's
 * default account is only meaningful where a launch would use that account, so
 * the account read, the sign-in route and the check a held first send meets at
 * the adapter all call this one derivation (through `defaultAccountTarget`),
 * and a launch can never authenticate with something the sign-in was not for.
 *
 * Pure on the settings it is given: it never reads anything, so a caller that
 * judges a start against the same read the spawn is built from cannot disagree
 * with the launch projection (`engineProxyLaunch`).
 */

import { ENGINE_LOGIN_ENV } from '../../providers/auth/saved-account-env.js';
import { managedEngineEnvironmentLocked } from '../../security/managed-engine-limits.js';
import {
  type ConnectionEnvEngine,
  connectionSpawnEnv,
} from './connection-env.js';

export type LaunchCredential =
  /** The engine's own login for its default account authenticates the launch. */
  | { kind: 'cli-login' }
  /** A saved **Runs through** route's key replaces the CLI login. */
  | { kind: 'proxy' }
  /** An explicit credential in the connection's environment replaces it. */
  | { kind: 'override' };

/** Credentials an engine honours from its environment ahead of its CLI login. */
const OVERRIDE_ENV: Record<ConnectionEnvEngine, readonly string[]> = {
  claude: ENGINE_LOGIN_ENV.claude,
  // Codex 0.172.0 (the `codex app-server` Station launches): `OPENAI_API_KEY`
  // and `CODEX_API_KEY` are NOT read, because app-server builds its auth manager
  // with `enable_codex_api_key_env` false and the stored login is still required
  // (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/app-server/src/lib.rs#L605-L613,
  // shared with thread setup at .../app-server/src/message_processor.rs#L381-L399).
  // It does read `CODEX_ACCESS_TOKEN` ahead of the persistent store
  // (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/login/src/auth/manager.rs#L1619-L1709),
  // so only that one replaces the stored account.
  codex: ENGINE_LOGIN_ENV.codex,
};

export function resolveLaunchCredential(
  engine: ConnectionEnvEngine,
  config: Record<string, unknown> | undefined,
): LaunchCredential {
  // A locked managed environment applies neither the route nor the overlay:
  // the administrator's launch environment is what runs, as in the launch.
  if (managedEngineEnvironmentLocked(engine)) return { kind: 'cli-login' };
  const route = config?.proxyConnectionId;
  if (typeof route === 'string' && route.length > 0) return { kind: 'proxy' };
  const names = new Set(OVERRIDE_ENV[engine].map((name) => name.toUpperCase()));
  for (const [name, value] of Object.entries(
    connectionSpawnEnv(config, engine) ?? {},
  )) {
    // An empty value masks an inherited credential rather than supplying one.
    if (names.has(name.toUpperCase()) && value.trim().length > 0)
      return { kind: 'override' };
  }
  return { kind: 'cli-login' };
}
