import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { LanceDBProvider } from './lancedb-provider.js';
import { AnthropicLLMProvider } from './llm/anthropic-llm-provider.js';
import { BedrockEmbeddingProvider } from './llm/bedrock-embedding-provider.js';
import { BedrockLLMProvider } from './llm/bedrock-llm-provider.js';
import { GoogleLLMProvider } from './llm/google-llm-provider.js';
import type {
  IEmbeddingProvider,
  ILLMProvider,
  IVectorDbProvider,
} from './llm/model-provider-types.js';
import {
  OllamaEmbeddingProvider,
  OllamaLLMProvider,
} from './llm/ollama-provider.js';
import {
  OpenAICompatEmbeddingProvider,
  OpenAICompatLLMProvider,
} from './llm/openai-compat-provider.js';

/**
 * What a caller may hand a factory beside the saved settings. It is never
 * persisted: a provider check passes the `fetch` that holds its requests to the
 * check's destination policy.
 */
export interface ProviderFactoryOptions {
  fetch?: typeof fetch;
}

interface OllamaConfig {
  baseUrl?: string;
  locality?: 'local' | 'remote' | 'unknown';
}

interface OpenAICompatConfig {
  baseUrl: string;
  apiKey?: string;
  /** archive#1994: provider-wire completion-body defaults. */
  modelRequestOptions?: Record<string, unknown>;
}

interface BedrockProviderConfig {
  region?: string;
  authMode?: 'chain' | 'profile' | 'api-key';
  profile?: string;
  apiKey?: string;
}

interface ApiKeyProviderConfig {
  apiKey?: string;
  baseUrl?: string;
  /** archive#1994: provider-wire completion-body defaults. */
  modelRequestOptions?: Record<string, unknown>;
}

interface LanceDBConfig {
  dataDir?: string;
}

interface BedrockEmbeddingConfig {
  region?: string;
  embeddingModel?: string;
  authMode?: 'chain' | 'profile' | 'api-key';
  profile?: string;
  apiKey?: string;
}

export interface ProviderConnectionFactories {
  createLLM?: (
    connection: ProviderConnectionConfig,
    options?: ProviderFactoryOptions,
  ) => ILLMProvider | null | undefined;
  createEmbedding?: (
    connection: ProviderConnectionConfig,
  ) => IEmbeddingProvider | null | undefined;
  createVectorDb?: (
    connection: ProviderConnectionConfig,
  ) => IVectorDbProvider | null | undefined;
}

const connectionFactoryRegistry = new Map<
  string,
  ProviderConnectionFactories
>();

function registerConnectionFactory(
  type: string,
  factories: ProviderConnectionFactories,
): void {
  const existing = connectionFactoryRegistry.get(type) ?? {};
  connectionFactoryRegistry.set(type, {
    ...existing,
    ...factories,
  });
}

function getConnectionFactory(
  type: string,
): ProviderConnectionFactories | undefined {
  return connectionFactoryRegistry.get(type);
}

export function createLLMProvider(
  conn: ProviderConnectionConfig,
  options?: ProviderFactoryOptions,
): ILLMProvider | null {
  return getConnectionFactory(conn.type)?.createLLM?.(conn, options) ?? null;
}

export function createVectorDbProvider(
  conn: ProviderConnectionConfig,
): IVectorDbProvider | null {
  return getConnectionFactory(conn.type)?.createVectorDb?.(conn) ?? null;
}

export function createEmbeddingProvider(
  conn: ProviderConnectionConfig,
): IEmbeddingProvider | null {
  return getConnectionFactory(conn.type)?.createEmbedding?.(conn) ?? null;
}

/**
 * The adapter settings for one request: the saved settings, then the caller's
 * trusted `fetch` and nothing else. A saved connection is JSON a person can
 * write, so a stored `fetch` field is dropped here and can never stand in for
 * (or shadow) the function the caller passes.
 */
function adapterSettings<T extends object>(
  saved: T,
  options?: ProviderFactoryOptions,
): Omit<T, 'fetch'> & ProviderFactoryOptions {
  const { fetch: _stored, ...persisted } = saved as T & { fetch?: unknown };
  return {
    ...persisted,
    ...(options?.fetch ? { fetch: options.fetch } : {}),
  } as Omit<T, 'fetch'> & ProviderFactoryOptions;
}

registerConnectionFactory('ollama', {
  createLLM: (conn, options) =>
    new OllamaLLMProvider(
      adapterSettings(conn.config as OllamaConfig, options),
    ),
  createEmbedding: (conn) =>
    new OllamaEmbeddingProvider(conn.config as OllamaConfig),
});

registerConnectionFactory('openai-compat', {
  createLLM: (conn, options) =>
    new OpenAICompatLLMProvider(
      adapterSettings(conn.config as unknown as OpenAICompatConfig, options),
    ),
  createEmbedding: (conn) =>
    new OpenAICompatEmbeddingProvider(
      conn.config as unknown as OpenAICompatConfig,
    ),
});

registerConnectionFactory('bedrock', {
  createLLM: (conn) =>
    new BedrockLLMProvider(conn.config as unknown as BedrockProviderConfig),
  createEmbedding: (conn) =>
    new BedrockEmbeddingProvider(
      conn.config as unknown as BedrockEmbeddingConfig,
    ),
});

registerConnectionFactory('anthropic', {
  createLLM: (conn, options) =>
    new AnthropicLLMProvider(
      adapterSettings(conn.config as unknown as ApiKeyProviderConfig, options),
    ),
});

registerConnectionFactory('google', {
  createLLM: (conn, options) =>
    new GoogleLLMProvider(
      adapterSettings(conn.config as unknown as ApiKeyProviderConfig, options),
    ),
});

registerConnectionFactory('lancedb', {
  createVectorDb: (conn) => new LanceDBProvider(conn.config as LanceDBConfig),
});
