import { isRecord } from './record-guard.js';

/** Domain types owned by the connection registry, not the tool-server API. */
export type ConnectionKind = 'model' | 'agent';

export const CONNECTION_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Boot secrets stay in Station, and Station owns the engine spawn directory. */
export const CONNECTION_ENV_REFUSED_KEYS: ReadonlySet<string> = new Set([
  'STATION_INTERNAL_API_TOKEN',
  'STATION_UI_BOOTSTRAP_TOKEN',
  'TMPDIR',
]);
export const CONNECTION_ENV_MAX_ENTRIES = 64;
export const CONNECTION_ENV_VALUE_MAX_LENGTH = 32 * 1024;

/** Keep valid string values, including empty strings that mask inherited values. */
export function sanitizeConnectionEnvMap(
  value: unknown,
): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const sanitized: Record<string, string> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (
      !CONNECTION_ENV_NAME_PATTERN.test(name) ||
      CONNECTION_ENV_REFUSED_KEYS.has(name) ||
      typeof entry !== 'string' ||
      entry.length > CONNECTION_ENV_VALUE_MAX_LENGTH ||
      entry.includes('\u0000')
    ) {
      continue;
    }
    if (Object.keys(sanitized).length >= CONNECTION_ENV_MAX_ENTRIES) break;
    sanitized[name] = entry;
  }
  return sanitized;
}

export function projectConnectionEnv(
  config: Record<string, unknown>,
): Record<string, unknown> & { envConfigured?: string[] } {
  const { env, envConfigured: _configured, ...publicConfig } = config;
  const configuredNames = Object.keys(sanitizeConnectionEnvMap(env));
  return configuredNames.length
    ? { ...publicConfig, envConfigured: configuredNames }
    : publicConfig;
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
