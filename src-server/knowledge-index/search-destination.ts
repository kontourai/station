import { createHash } from 'node:crypto';
import type { ModelConnectionConfig } from '@kontourai/station-contracts/tool';
import { DEFAULT_OLLAMA_BASE_URL } from '../constants.js';
import { isLoopbackAuthority } from '../security/runtime-request-security.js';

/** A saved refusal takes precedence even over a matching destination.
 * The old on switch never authorizes sending text outside Station. */
export function pastChatAgreement(
  config: Readonly<Record<string, unknown>> | null,
) {
  if (config?.knowledgeStores === false) return false;
  const saved = config?.pastChatSearchDestination;
  return typeof saved === 'string' ? saved : undefined;
}

/**
 * Only treat a loopback Ollama endpoint without a cloud model as local.
 * Other compatible endpoints may forward the request.
 */
export function runsOnThisComputer({
  type,
  config,
}: Pick<ModelConnectionConfig, 'type' | 'config'>): boolean {
  if (
    type !== 'ollama' ||
    (typeof config.model === 'string' &&
      /(?:-|:)cloud$/i.test(config.model.trim()))
  )
    return false;
  const address = config.baseUrl;
  if (address !== undefined && typeof address !== 'string') return false;
  try {
    return isLoopbackAuthority(
      new URL(
        typeof address === 'string' && address.trim()
          ? address
          : DEFAULT_OLLAMA_BASE_URL,
      ).host,
    );
  } catch {
    return false;
  }
}

type Connection = Pick<
  ModelConnectionConfig,
  'id' | 'name' | 'type' | 'config'
>;

export function searchDestinationLabel(connection: Connection) {
  const { type, name, config } = connection;
  if (type === 'bedrock')
    return config.region
      ? `Amazon Bedrock (${config.region})`
      : 'Amazon Bedrock';
  try {
    const host = new URL(String(config.baseUrl || DEFAULT_OLLAMA_BASE_URL))
      .host;
    return host
      ? `${name} (${host}${type === 'ollama' && /(?:-|:)cloud$/i.test(String(config.model).trim()) ? ', Ollama Cloud' : ''})`
      : name;
  } catch {
    return name;
  }
}

// Never store a URL, credentials or a model name in the agreement.
export function searchDestination(connection?: Connection) {
  if (!connection || runsOnThisComputer(connection)) return undefined;
  const { id, type, config } = connection;
  return createHash('sha256')
    .update(JSON.stringify([id, type, config.baseUrl, config.region]))
    .digest('hex');
}
