import { isRecord } from './record-guard.js';

/** Domain types owned by the connection registry, not the tool-server API. */
export type ConnectionKind = 'model' | 'agent';

export const CONNECTION_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function projectConnectionEnv(
  config: Record<string, unknown>,
  configuredNames = connectionEnvNames(config.env),
): Record<string, unknown> & { envConfigured?: string[] } {
  const { env: _env, envConfigured: _configured, ...publicConfig } = config;
  return configuredNames.length
    ? { ...publicConfig, envConfigured: configuredNames }
    : publicConfig;
}

function connectionEnvNames(env: unknown): string[] {
  return isRecord(env)
    ? Object.entries(env)
        .filter(
          ([name, value]) =>
            CONNECTION_ENV_NAME_PATTERN.test(name) && typeof value === 'string',
        )
        .map(([name]) => name)
    : [];
}

export function projectAgentConnectionEnvironments(settings: unknown): unknown {
  if (!isRecord(settings)) return settings;
  return Object.fromEntries(
    Object.entries(settings).map(([id, connection]) => [
      id,
      isRecord(connection) && isRecord(connection.config)
        ? { ...connection, config: projectConnectionEnv(connection.config) }
        : connection,
    ]),
  );
}

/** The single Station-engine ownership derivation. */
export function isStationEngine(engineId: unknown): boolean {
  return engineId === 'station';
}

/** A nonempty home path preserved as authored, with tilde expansion left to spawn. */
export function sanitizeConnectionConfigHome(
  value: unknown,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\u0000')) return undefined;
  return trimmed;
}

/** A configured connection home takes precedence over the Station-managed opt-in. */
export function appHomeActive(
  config: Record<string, unknown> | undefined,
): boolean {
  return (
    config?.useAppHome === true &&
    !sanitizeConnectionConfigHome(config.configHome)
  );
}

export const CLAUDE_PROXY_VERSION_FAILURE =
  'Claude reported a client version requirement. If the connection uses a model proxy, check the proxy’s upstream client version.';
