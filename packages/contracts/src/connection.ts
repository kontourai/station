import { isRecord } from './record-guard.js';

/** Domain types owned by the connection registry, not the tool-server API. */
export type ConnectionKind = 'model' | 'agent';

const ENGINE_PROGRAM_COMMANDS = {
  claude: 'claude',
  codex: 'codex',
  muse: 'muse',
  'copilot-sdk': 'copilot',
} as const;

export type ConfigurableProgramEngine = keyof typeof ENGINE_PROGRAM_COMMANDS;

export function hasConfigurableEngineProgram(
  engine: string,
): engine is ConfigurableProgramEngine {
  // Own keys only. `in` would count Object.prototype, and Object.hasOwn is
  // ES2022, which the published SDK does not typecheck (lib ES2020).
  return Object.keys(ENGINE_PROGRAM_COMMANDS).includes(engine);
}

export function engineProgramCommand(
  engine: ConfigurableProgramEngine,
): string {
  return ENGINE_PROGRAM_COMMANDS[engine];
}

/** A host path preserved as authored, with home expansion left to Station. */
export function sanitizeConnectionBinaryPath(
  value: unknown,
  platform?: 'win32' | 'posix',
): string | undefined {
  if (
    typeof value !== 'string' ||
    value.includes('\0') ||
    value.includes('\r') ||
    value.includes('\n')
  )
    return undefined;
  const path = value.trim();
  if (!path || path.length > 4096) return undefined;

  // `~\` is a Windows home path; on a POSIX host it is an ordinary file name.
  const home =
    path.startsWith('~/') || (platform !== 'posix' && path.startsWith('~\\'));
  const windowsPath =
    /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path);
  if (
    platform !== 'posix' &&
    (platform === 'win32' || windowsPath) &&
    /[&|<>^%"]/.test(path)
  )
    return undefined;
  if (
    home ||
    (platform !== 'posix' && windowsPath) ||
    (platform !== 'win32' && path.startsWith('/'))
  )
    return path;
  return undefined;
}

export const CONNECTION_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Boot secrets stay in Station, and Station owns the engine spawn directory. */
export const CONNECTION_ENV_REFUSED_KEYS: ReadonlySet<string> = new Set([
  'STATION_INTERNAL_API_TOKEN',
  'STATION_UI_BOOTSTRAP_TOKEN',
  'TMPDIR',
]);
export const CONNECTION_ENV_MAX_ENTRIES = 64;
export const CONNECTION_ENV_VALUE_MAX_LENGTH = 32 * 1024;

export const NAMESPACE_SELECTOR_ENV =
  /^(?:CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CODEX_HOME)$/i;

export function isConnectionEnvName(name: string): boolean {
  return (
    CONNECTION_ENV_NAME_PATTERN.test(name) &&
    !/\s/.test(name) &&
    name.toLowerCase() !== '__proto__' &&
    !CONNECTION_ENV_REFUSED_KEYS.has(name.toUpperCase())
  );
}

const ROUTING_ENV_FRAGMENTS =
  /URL|URI|HOST|ENDPOINT|PROXY|HOME|PATH|DIR|FILE|CERT|CA_|OPTIONS|COMMAND|PRELOAD|CONFIG|SHELL/i;
const ROUTING_ENV_SELECTORS =
  /^(?:(?:CLAUDE_CODE_USE|DYLD|LD|GIT_SSH|GIT_SSL|NODE_TLS|SSL|TLS|PYTHON|BUNDLE)_|(?:APPDATA|USERPROFILE|SYSTEMROOT|COMSPEC|BASH_ENV|ENV|IFS|GIT_SSH|RUBYOPT|RUBYLIB|PERL5OPT|PERL5LIB|OPENSSL_CONF|OPENSSL_MODULES|AWS_PROFILE|AWS_REGION|AWS_DEFAULT_REGION|ANTHROPIC_CUSTOM_HEADERS)$)/i;

/** Changes to these settings can move a credential or change what runs. */
export function isRoutingConnectionEnvName(name: string): boolean {
  return (
    !isConnectionEnvName(name) ||
    NAMESPACE_SELECTOR_ENV.test(name) ||
    ROUTING_ENV_FRAGMENTS.test(name) ||
    ROUTING_ENV_SELECTORS.test(name)
  );
}

export function isInertCredentialEnvName(name: string): boolean {
  return (
    !isRoutingConnectionEnvName(name) &&
    /(?:^|_)(?:KEYS?|TOKENS?|SECRETS?|PASSWORDS?|PASSWD|CREDENTIALS?|PAT)$/i.test(
      name,
    )
  );
}

/** Keep valid string values, including empty strings that mask inherited values. */
export function sanitizeConnectionEnvMap(
  value: unknown,
): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const sanitized: Record<string, string> = {};
  for (const [name, entry] of Object.entries(value)) {
    if (
      !isConnectionEnvName(name) ||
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
