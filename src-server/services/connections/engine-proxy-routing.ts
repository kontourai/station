import {
  ENGINE_PROXY_FORMAT,
  type ProviderConnectionConfig,
  type ProviderFormatAnswer,
} from '@kontourai/station-contracts/tool';
import { managedEngineEnvironmentLocked } from '../../security/managed-engine-limits.js';
import { connectionSpawnEnv } from './connection-env.js';

/**
 * A proxy choice that cannot be used: the provider is missing, disabled, not
 * OpenAI-compatible, has no usable address, or has no key. Its message is one
 * of the fixed sentences below, and every writer of an engine's route refuses
 * with it, so the connection route, the app config route and a provider edit
 * all say the same thing.
 */
export class EngineProxyConfigurationError extends Error {
  readonly code = 'engine_proxy_unavailable';

  constructor(message: string) {
    super(message);
    this.name = 'EngineProxyConfigurationError';
  }
}

/**
 * A proxy that was asked for an engine's format and did not answer it. The
 * message is one of two fixed sentences, chosen by the answer and the engine,
 * so a route can say it as it is.
 */
export class EngineProxyFormatError extends Error {
  /** What the page keys its own words on: the answer that was found. */
  readonly code:
    | 'engine_proxy_format_unanswered'
    | 'engine_proxy_format_unconfirmed';

  constructor(code: EngineProxyFormatError['code'], message: string) {
    super(message);
    this.name = 'EngineProxyFormatError';
    this.code = code;
  }
}

const ENGINE_FORMAT_WORDS = {
  claude: { engine: 'Claude Code', format: "Anthropic's format" },
  codex: { engine: 'Codex', format: "OpenAI's Responses format" },
} as const;

/** The engines Station routes through a proxy: those with a format they need. */
export function engineNeedsProxyFormat(
  engine: string,
): engine is keyof typeof ENGINE_PROXY_FORMAT {
  return Object.hasOwn(ENGINE_PROXY_FORMAT, engine);
}

/** What a proxy's answer, short of `answers`, means for routing this engine. */
export function proxyFormatRefusal(
  engine: keyof typeof ENGINE_PROXY_FORMAT,
  answer: ProviderFormatAnswer,
): EngineProxyFormatError {
  const { engine: name, format } = ENGINE_FORMAT_WORDS[engine];
  return new EngineProxyFormatError(
    answer === 'does-not-answer'
      ? 'engine_proxy_format_unanswered'
      : 'engine_proxy_format_unconfirmed',
    answer === 'does-not-answer'
      ? `This proxy does not answer ${format}, which ${name} needs. Station does not translate between formats.`
      : `Station could not confirm that this proxy answers ${format}, which ${name} needs. Check its address and key on its provider page, then try again.`,
  );
}

/**
 * An edit to a provider an engine routes through, after which the provider no
 * longer answers that engine's format. Fixed sentences chosen by the answer and
 * the engine, so the refusal can say what to change first.
 */
export function proxyProviderEditRefusal(
  engine: keyof typeof ENGINE_PROXY_FORMAT,
  answer: ProviderFormatAnswer,
): EngineProxyFormatError {
  const { engine: name } = ENGINE_FORMAT_WORDS[engine];
  return new EngineProxyFormatError(
    answer === 'does-not-answer'
      ? 'engine_proxy_format_unanswered'
      : 'engine_proxy_format_unconfirmed',
    answer === 'does-not-answer'
      ? `${name} runs through this proxy, and it doesn't answer ${name}'s format at the new address. Change ${name}'s provider first.`
      : `${name} runs through this proxy, and Station couldn't confirm it still answers ${name}'s format with this change. Change ${name}'s provider first.`,
  );
}

/**
 * A launch through a route that was loaded from the stored config and has no
 * passing check for its current configuration. One fixed sentence, so the
 * person is told where to check it, and Station never falls back to another
 * connection in its place.
 */
export function proxyLaunchRefusal(
  engine: keyof typeof ENGINE_PROXY_FORMAT,
): EngineProxyFormatError {
  const { engine: name, format } = ENGINE_FORMAT_WORDS[engine];
  return new EngineProxyFormatError(
    'engine_proxy_format_unconfirmed',
    `Station has not confirmed that this proxy answers ${format}, which ${name} needs. Check the proxy under Providers, then try again.`,
  );
}

export interface EngineProxyRoute {
  connectionId: string;
  label: string;
  endpoint: string;
}

/** Resolve only an explicitly selected, operator-owned model connection. */
export function resolveEngineProxy(
  config: Record<string, unknown> | undefined,
  connections: readonly ProviderConnectionConfig[],
): { route: EngineProxyRoute; baseUrl: string; apiKey: string } | undefined {
  const id = config?.proxyConnectionId;
  if (typeof id !== 'string' || !id) return undefined;
  const connection = connections.find((candidate) => candidate.id === id);
  if (!connection?.enabled || connection.type !== 'openai-compat') {
    throw new EngineProxyConfigurationError(
      'Choose an available proxy connection under Providers.',
    );
  }
  const value = connection.config.baseUrl;
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value : '');
  } catch {
    throw new EngineProxyConfigurationError(
      'The selected proxy needs a valid address.',
    );
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new EngineProxyConfigurationError(
      'The selected proxy needs an HTTP or HTTPS address without embedded credentials.',
    );
  }
  const apiKey = connection.config.apiKey;
  if (typeof apiKey !== 'string' || !apiKey.trim()) {
    throw new EngineProxyConfigurationError(
      'Add a key to the selected proxy connection under Providers.',
    );
  }
  return {
    route: { connectionId: id, label: connection.name, endpoint: url.origin },
    baseUrl: proxyBaseUrl(url),
    apiKey,
  };
}

/** A proxy's saved address as the engines are given it: no trailing slash. */
function proxyBaseUrl(url: URL): string {
  return url.href.replace(/\/$/, '');
}

/** What Claude Code is given as its base: the address without `/v1`. */
function claudeProxyBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/v1$/, '');
}

/** What Codex is given as its base: the address, with `/v1` added when missing. */
function codexProxyBaseUrl(baseUrl: string): string {
  return baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
}

/**
 * The address a request for an engine's format is sent to, built by the same
 * functions engine launch uses to give the engine its base. Claude Code appends
 * `/v1/messages` to its base and Codex appends `/responses` to its own, so the
 * format check asks exactly where the engine will.
 */
export function engineFormatRouteUrl(
  engine: keyof typeof ENGINE_PROXY_FORMAT,
  address: string,
): string {
  let base = address.trim().replace(/\/+$/, '');
  try {
    base = proxyBaseUrl(new URL(base));
  } catch {
    // An address that is not a URL is asked as typed, and fails as itself.
  }
  return engine === 'claude'
    ? `${claudeProxyBaseUrl(base)}/v1/messages`
    : `${codexProxyBaseUrl(base)}/responses`;
}

export function engineProxyLaunch(
  engine: 'claude' | 'codex',
  config: Record<string, unknown> | undefined,
  connections: readonly ProviderConnectionConfig[],
): {
  env: Record<string, string> | undefined;
  args: string[];
  binaryPath?: unknown;
  route?: EngineProxyRoute;
} {
  const program =
    config?.binaryPath === undefined ? {} : { binaryPath: config.binaryPath };
  // #4520: under a locked managed environment the user's model-proxy route
  // is not applied either; it would send the engine's traffic to an
  // endpoint the administrator did not choose.
  if (managedEngineEnvironmentLocked(engine))
    return { ...program, env: undefined, args: [] };
  const env = connectionSpawnEnv(config, engine);
  const proxy = resolveEngineProxy(config, connections);
  if (!proxy) return { ...program, env, args: [] };
  if (engine === 'claude') {
    return {
      ...program,
      env: {
        ...env,
        ANTHROPIC_BASE_URL: claudeProxyBaseUrl(proxy.baseUrl),
        ANTHROPIC_AUTH_TOKEN: proxy.apiKey,
        ANTHROPIC_API_KEY: '',
        CLAUDE_CODE_OAUTH_TOKEN: '',
        CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
      },
      args: [],
      route: proxy.route,
    };
  }
  const baseUrl = codexProxyBaseUrl(proxy.baseUrl);
  // Command overrides preserve the user's home and native resume history.
  // The credential travels only in the child environment, never argv.
  const overrides = {
    model_provider: 'station-proxy',
    'features.api_key_model_discovery': true,
    'model_providers.station-proxy': {
      name: proxy.route.label,
      base_url: baseUrl,
      wire_api: 'responses',
      env_key: 'STATION_ENGINE_PROXY_KEY',
      model_catalog_url: `${baseUrl}/models`,
    },
  };
  const args = Object.entries(overrides).flatMap(([key, value]) => {
    const toml =
      typeof value === 'object'
        ? `{${Object.entries(value)
            .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
            .join(',')}}`
        : JSON.stringify(value);
    return ['-c', `${key}=${toml}`];
  });
  return {
    ...program,
    env: { ...env, STATION_ENGINE_PROXY_KEY: proxy.apiKey },
    args,
    route: proxy.route,
  };
}
