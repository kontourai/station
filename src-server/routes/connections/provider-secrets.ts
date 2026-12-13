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

type ProviderConfigOwner = {
  config?: Record<string, unknown>;
};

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
  const config = withoutStationRecords(connection.config ?? {});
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
  constructor() {
    super(
      'This key was saved for another address. Enter the key again to use it with this one.',
    );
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
 * key they never held at a server of their choosing.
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
    ...persistedConfig
  } = incomingConfig;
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
  if (
    restoresSavedKey &&
    (destinationOf(existing?.config) !== destinationOf(persistedConfig) ||
      ('type' in incoming &&
        'type' in (existing ?? {}) &&
        (incoming as { type?: unknown }).type !==
          (existing as { type?: unknown }).type))
  ) {
    throw new ProviderKeyDestinationError();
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
