import type {
  ConnectionConfig,
  ProviderConnectionConfig,
} from '@kontourai/station-contracts/tool';
import {
  projectConnectionEnv,
  restoreConnectionEnv,
} from '../../services/connections/connection-env.js';
import {
  FORMAT_EVIDENCE_FIELD,
  retainFormatEvidence,
  settleCredentialRevision,
  withoutCredentialRevision,
  withoutStationRecords,
} from '../../services/connections/provider-format-evidence.js';

const API_KEY_CONFIGURED_FIELD = 'apiKeyConfigured';
const API_KEY_CLEAR_FIELD = 'apiKeyClearRequested';
/** Out: the shown address is not all of it. In: let go of the hidden part. */
const ADDRESS_HIDDEN_FIELD = 'baseUrlHiddenPart';
const ADDRESS_CLEAR_FIELD = 'baseUrlHiddenPartClear';
/** The names of saved settings whose values are not shown. */
const HIDDEN_FIELDS_FIELD = 'hiddenFields';

/**
 * The settings Station uses on a provider and shows. Any other can hold a key,
 * such as a header somebody wrote into the file, so only its name goes out.
 */
const SHOWN_SETTINGS: ReadonlySet<string> = new Set([
  'apiFormat',
  'authMode',
  'baseUrl',
  'dataDir',
  'defaultModel',
  'embeddingModel',
  'isProxy',
  'model',
  'modelOptions',
  'profile',
  'region',
]);

/** The saved settings of which a client gets only the names. */
function hiddenSettings(config: Record<string, unknown>): string[] {
  return Object.keys(withoutStationRecords(config)).filter(
    (name) =>
      !SHOWN_SETTINGS.has(name) &&
      // The key has its own markers and its own rule for a new address.
      name !== 'apiKey' &&
      name !== API_KEY_CONFIGURED_FIELD,
  );
}

type ProviderConfigOwner = {
  config?: Record<string, unknown>;
};

/**
 * An address without the parts that can hold a key: user, password and
 * query. Unchanged, byte for byte, when it has none of them.
 */
function addressWithoutSecrets(address: unknown): unknown {
  if (typeof address !== 'string') return address;
  if (/^\s*https?:\/\//i.test(address) && URL.canParse(address.trim())) {
    const url = new URL(address.trim());
    if (!url.username && !url.password && !url.search) return address;
    url.username = '';
    url.password = '';
    url.search = '';
    return url.toString().replace(/\/$/, '');
  }
  // Written without "https://", or no address at all. What stands before an
  // "@" or after a "?" could still be a key.
  return address.replace(/^.*@/s, '').replace(/\?.*$/s, '');
}

/**
 * What a client was not shown, put back: the hidden part of the address when
 * it sends back the one it was shown, and each hidden setting it names. Any
 * other address is new and is taken as written.
 */
function withHiddenParts(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const {
    [ADDRESS_HIDDEN_FIELD]: _hidden,
    [ADDRESS_CLEAR_FIELD]: clear,
    [HIDDEN_FIELDS_FIELD]: names,
    ...config
  } = incoming;
  const named: unknown[] = Array.isArray(names) ? names : [];
  const kept = Object.fromEntries(
    hiddenSettings(existing ?? {})
      .filter((name) => named.includes(name) && !Object.hasOwn(config, name))
      .map((name) => [name, existing?.[name]]),
  );
  return {
    ...kept,
    ...(clear === true ? config : withSavedAddress(config, existing)),
  };
}

function withSavedAddress(
  config: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const saved = existing?.baseUrl;
  const shown = addressWithoutSecrets(saved);
  // A form may add or drop the last slash, and capitals in a host are nothing.
  const plain = (address: unknown) =>
    typeof address === 'string' && addressWithoutSecrets(address) === address
      ? destinationOf({ baseUrl: address })
      : address;
  return shown !== saved && plain(config.baseUrl) === plain(shown)
    ? { ...config, baseUrl: saved }
    : config;
}

/** What another Station needs of a provider to offer its models, no more. */
const SHOWN_TO_STATIONS = ['defaultModel', 'modelOptions'] as const;
export function providerForStation(
  connection: ConnectionConfig,
): ConnectionConfig {
  if (connection.kind !== 'model') return redactConnectionSecrets(connection);
  const { id, kind, type, name, enabled, capabilities, status, config } =
    connection;
  const { readiness } = connection;
  return {
    id,
    kind,
    type,
    name,
    enabled,
    capabilities,
    status,
    ...(readiness ? { readiness } : {}),
    prerequisites: [],
    config: Object.fromEntries(
      SHOWN_TO_STATIONS.flatMap((key) =>
        config[key] === undefined ? [] : [[key, config[key]]],
      ),
    ),
  };
}

/**
 * Provider responses may say that a secret exists, but must never return its
 * value. This marker is safe for device clients and lets an edit preserve the
 * saved secret without copying it through the browser.
 */
function redactProviderSecrets<T extends ProviderConfigOwner>(
  connection: T,
): T {
  // What a format check saw, and the credential revision it was taken at, stay
  // on the server: the answers are read back through the provider's check
  // evidence, and a client never writes either.
  const saved = withoutStationRecords(connection.config ?? {});
  const hidden = hiddenSettings(saved);
  const config: Record<string, unknown> = Object.fromEntries(
    Object.entries(saved).filter(([name]) => !hidden.includes(name)),
  );
  const shownAddress = addressWithoutSecrets(config.baseUrl);
  if (shownAddress !== config.baseUrl) {
    config.baseUrl = shownAddress;
    config[ADDRESS_HIDDEN_FIELD] = true;
  }
  if (hidden.length) config[HIDDEN_FIELDS_FIELD] = hidden;
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : '';
  if (!apiKey) {
    const { [API_KEY_CONFIGURED_FIELD]: _configured, ...safeConfig } = config;
    return {
      ...connection,
      config: safeConfig,
    };
  }
  const { apiKey: _apiKey, ...safeConfig } = config;
  return {
    ...connection,
    config: {
      ...safeConfig,
      [API_KEY_CONFIGURED_FIELD]: Boolean(apiKey),
    },
  };
}

export function redactConnectionSecrets<T extends ConnectionConfig>(
  connection: T,
): T {
  if (connection.kind === 'model') return redactProviderSecrets(connection);
  return { ...connection, config: projectConnectionEnv(connection.config) };
}

/** Thrown when a save would send a saved key to an address the key was not saved for. */
export class ProviderKeyDestinationError extends Error {
  constructor(
    message = 'This key was saved for another address. Enter the key again to use it with this one.',
  ) {
    super(message);
    this.name = 'ProviderKeyDestinationError';
  }
}

/**
 * Where a provider's requests go. Scheme and host are case-insensitive and URL
 * parsing normalises them (and drops a default port); the path and query are
 * case-sensitive on a server, so they are kept exactly. An address that does
 * not parse is compared as written, apart from a trailing slash.
 */
function destinationOf(config: Record<string, unknown> | undefined): string {
  const address =
    typeof config?.baseUrl === 'string' ? config.baseUrl.trim() : '';
  if (!address) return '';
  try {
    const url = new URL(address);
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`;
  } catch {
    return address.replace(/\/+$/, '');
  }
}

/**
 * A client that received `apiKeyConfigured: true` can save another field
 * without receiving or resubmitting the secret. A non-empty new apiKey
 * deliberately replaces it. The response-only marker is never persisted.
 *
 * The saved key stays bound to the address (and the provider type) it was saved
 * for. A save that would carry it to another address, or to another kind of
 * provider, is refused with {@link ProviderKeyDestinationError}: the person
 * enters the key again, so a caller who can edit an address cannot point the
 * key they never held at a server of their choosing. The hidden settings are
 * bound the same way, because Station sends some of them with each request.
 */
function restoreProviderSecrets<T extends ProviderConfigOwner>(
  incoming: T,
  existing?: ProviderConfigOwner | null,
): T {
  const incomingConfig = incoming.config ?? {};
  const {
    [API_KEY_CONFIGURED_FIELD]: configured,
    [API_KEY_CLEAR_FIELD]: clearRequested,
    apiKey: incomingApiKey,
    ...writtenConfig
  } = incomingConfig;
  const persistedConfig = withHiddenParts(writtenConfig, existing?.config);
  const replacement =
    typeof incomingApiKey === 'string' ? incomingApiKey.trim() : '';
  const existingApiKey =
    typeof existing?.config?.apiKey === 'string'
      ? existing.config.apiKey
      : undefined;
  const restoresSavedKey =
    !replacement &&
    clearRequested !== true &&
    configured === true &&
    Boolean(existingApiKey);
  // Letting go of the hidden part leaves the same server and path.
  const savedDestination = destinationOf(
    writtenConfig[ADDRESS_CLEAR_FIELD] === true
      ? { baseUrl: addressWithoutSecrets(existing?.config?.baseUrl) }
      : existing?.config,
  );
  const goesElsewhere =
    savedDestination !== destinationOf(persistedConfig) ||
    ('type' in incoming &&
      'type' in (existing ?? {}) &&
      (incoming as { type?: unknown }).type !==
        (existing as { type?: unknown }).type);
  if (restoresSavedKey && goesElsewhere) {
    throw new ProviderKeyDestinationError();
  }
  if (
    writtenConfig[ADDRESS_HIDDEN_FIELD] === true &&
    writtenConfig[ADDRESS_CLEAR_FIELD] !== true &&
    existing?.config?.baseUrl !== persistedConfig.baseUrl &&
    addressWithoutSecrets(persistedConfig.baseUrl) === persistedConfig.baseUrl
  ) {
    // Without this the provider would only stop working, and nobody be told.
    throw new ProviderKeyDestinationError(
      'The saved address has a hidden part, such as a password, that doesn’t go along to another address. Enter the whole new address, or add a new provider for it.',
    );
  }
  const restoresHiddenSetting = hiddenSettings(existing?.config ?? {}).some(
    (name) =>
      Object.hasOwn(persistedConfig, name) &&
      !Object.hasOwn(writtenConfig, name),
  );
  if (restoresHiddenSetting && goesElsewhere) {
    throw new ProviderKeyDestinationError(
      'Some of this provider’s settings aren’t shown and belong to its saved address. Add a new provider for the other address.',
    );
  }

  // Stored answers and the credential revision are never taken from a client.
  // The revision moves with the key, and the saved record's own answers are
  // kept only while they still describe the configuration being saved, so an
  // edit to the address, the named format or the key retires them.
  return {
    ...incoming,
    config: retainFormatEvidence(
      settleCredentialRevision(existing?.config, {
        ...withoutCredentialRevision(persistedConfig),
        ...(replacement
          ? { apiKey: replacement }
          : clearRequested !== true && configured === true && existingApiKey
            ? { apiKey: existingApiKey }
            : {}),
      }),
      existing?.config?.[FORMAT_EVIDENCE_FIELD],
    ),
  };
}

export function restoreConnectionSecrets(
  incoming: ConnectionConfig,
  existing?: ConnectionConfig | null,
): ConnectionConfig {
  if (incoming.kind === 'model') {
    return restoreProviderSecrets(
      incoming,
      existing?.kind === 'model' ? existing : null,
    );
  }
  const previous =
    existing?.kind === 'agent' &&
    incoming.id === existing.id &&
    incoming.type === existing.type
      ? existing.config
      : undefined;
  return {
    ...incoming,
    config: restoreConnectionEnv(incoming.config, previous),
  };
}

/**
 * A provider to check before it is saved: the hidden part of its saved address
 * put back when the shown address came back unchanged, and nothing else of
 * what is saved. The saved key is not used, and the hidden part goes only to
 * the address it already belongs to.
 */
export function providerToCheck(
  incoming: ConnectionConfig,
  saved: Pick<ProviderConnectionConfig, 'type' | 'config'> | undefined,
): ConnectionConfig {
  const address =
    saved?.type === incoming.type
      ? { baseUrl: saved.config.baseUrl }
      : undefined;
  return restoreConnectionSecrets({
    ...incoming,
    id: 'unsaved-check',
    config: withHiddenParts(incoming.config, address),
  });
}

export function redactLegacyProviderSecrets(
  connection: ProviderConnectionConfig,
): ProviderConnectionConfig {
  return redactProviderSecrets(connection) as ProviderConnectionConfig;
}

export function restoreLegacyProviderSecrets(
  incoming: ProviderConnectionConfig,
  existing?: ProviderConnectionConfig | null,
): ProviderConnectionConfig {
  return restoreProviderSecrets(incoming, existing) as ProviderConnectionConfig;
}
