/**
 * A saved model connection that cannot be used (an OpenAI-compatible record
 * with no server URL, left by a save made before addresses were required) is
 * never the Knowledge search model.
 *
 * Everything here is composed the way Station composes it: a real file-backed
 * storage adapter holding the records, the real `ProviderService`, the real
 * runtime resolver feeding the index routes' `getEmbedder`, the real provider
 * factory building the embedder, and the real cross-project status route. The
 * only thing faked is the HTTP server the ready connection points at, so a
 * request that reaches it proves which record was chosen.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { readJson } from '../../../__test-utils__/read-json.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import { KnowledgeStoreProvider } from '../../../knowledge-store/knowledge-store-provider.js';
import { resolveRuntimeEmbeddingProvider } from '../../../runtime/plugins/runtime-provider-resolution.js';
import { ProviderService } from '../../../services/connections/provider-service.js';
import type { KnowledgeService } from '../../../services/knowledge/knowledge-service.js';
import { createCrossProjectKnowledgeRoutes } from '../knowledge-cross-project.js';
import { createKnowledgeIndexRoutes } from '../knowledge-index-routes.js';

const NO_ADDRESS =
  'This connection has no server URL. Add one, turn the connection off, or delete it.';

const makeTempDir = trackTempDirs();
const servers: Server[] = [];

/** An embeddings endpoint that records every request it is asked. */
async function startEmbeddingsStub(): Promise<{
  baseUrl: string;
  requests: Array<{ url: string; body: string }>;
}> {
  const requests: Array<{ url: string; body: string }> = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      requests.push({ url: req.url ?? '', body });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, requests };
}

function embeddingConnection(
  id: string,
  config: Record<string, unknown>,
  overrides: Partial<ProviderConnectionConfig> = {},
): ProviderConnectionConfig {
  return {
    id,
    name: id,
    type: 'openai-compat',
    enabled: true,
    capabilities: ['embedding'],
    config,
    ...overrides,
  };
}

describe('Knowledge search model selection skips an unusable connection', () => {
  let storage: FileStorageAdapter;
  let providers: ProviderService;

  beforeEach(() => {
    storage = new FileStorageAdapter(makeTempDir('knowledge-capability-home-'));
    providers = new ProviderService(storage, async () => ({}) as never);
  });

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
          }),
      ),
    );
  });

  /**
   * The shape a pre-fix save wrote: written straight through the storage
   * path, because the routes now refuse it (`connection_address_required`).
   */
  const legacyNoAddress = (id: string) =>
    embeddingConnection(id, {
      baseUrl: '',
      apiKey: '',
      model: 'unusable-model',
    });

  const knowledgeService = {
    listDocuments: async () => [],
  } as unknown as KnowledgeService;

  function statusApp() {
    return createCrossProjectKnowledgeRoutes(
      knowledgeService,
      storage,
      providers,
    );
  }

  function indexApp() {
    return createKnowledgeIndexRoutes({
      store: new KnowledgeStoreProvider({
        listKnowledgeStoreRoots: () => [],
        saveKnowledgeStoreRoot: () => undefined,
        removeKnowledgeStoreRoot: () => undefined,
      }),
      indexProvider: {} as never,
      dataDir: makeTempDir('knowledge-capability-data-'),
      // The wiring `runtime-routes.ts` uses, over this home's connections.
      getEmbedder: () => resolveRuntimeEmbeddingProvider(providers),
    });
  }

  test.each([
    ['unusable first', ['no-address', 'ready']],
    ['ready first', ['ready', 'no-address']],
  ] as const)(
    'with one ready and one address-less connection (%s), the ready one is the search model',
    async (_order, order) => {
      const stub = await startEmbeddingsStub();
      const records: Record<string, ProviderConnectionConfig> = {
        'no-address': legacyNoAddress('no-address'),
        ready: embeddingConnection('ready', {
          baseUrl: stub.baseUrl,
          apiKey: 'stub-key',
          model: 'ready-model',
        }),
      };
      for (const id of order)
        await providers.saveProviderConnection(records[id]);

      const embedder = resolveRuntimeEmbeddingProvider(providers);
      expect(embedder?.embeddingIdentity?.()).toBe(
        'openai-compat-embedding:model=ready-model',
      );
      await embedder?.embed(['hello']);
      expect(stub.requests).toHaveLength(1);
      expect(stub.requests[0].url).toBe('/v1/embeddings');
      expect(JSON.parse(stub.requests[0].body).model).toBe('ready-model');

      const status = await readJson<{
        data: { embedding: { id: string } | null };
      }>(await statusApp().request('/status'));
      expect(status.data.embedding?.id).toBe('ready');

      // The index routes get an embedder, so a rebuild is not refused.
      const rebuild = await indexApp().request('/index/rebuild', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(rebuild.status).not.toBe(400);
    },
  );

  test('with only the address-less connection, no search model is ready and the record is not picked', async () => {
    await providers.saveProviderConnection(legacyNoAddress('no-address'));

    expect(resolveRuntimeEmbeddingProvider(providers)).toBeNull();

    const status = await readJson<{
      data: { embedding: { id: string } | null };
    }>(await statusApp().request('/status'));
    expect(status.data.embedding).toBeNull();

    const rebuild = await indexApp().request('/index/rebuild', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const body = await readJson<{
      success: boolean;
      code: string;
      error: string;
    }>(rebuild);
    expect(rebuild.status).toBe(400);
    expect(body.success).toBe(false);
    // #5915: the stable code, not the sentence, identifies this refusal.
    expect(body.code).toBe('no_embedding_provider');
    expect(body.error).toMatch(/embedding provider/i);
    expect(JSON.stringify(body)).not.toMatch(/parse URL|undefined/);
  });

  test('a record that is turned off or lacks the capability is still skipped, and the first usable one wins', async () => {
    const stub = await startEmbeddingsStub();
    const address = { baseUrl: stub.baseUrl, apiKey: 'stub-key' };
    await providers.saveProviderConnection(
      embeddingConnection(
        'off',
        { ...address, model: 'off-model' },
        { enabled: false },
      ),
    );
    await providers.saveProviderConnection(
      embeddingConnection('chat-only', address, { capabilities: ['llm'] }),
    );
    await providers.saveProviderConnection(
      embeddingConnection('first-usable', { ...address, model: 'first-model' }),
    );
    await providers.saveProviderConnection(
      embeddingConnection('second-usable', {
        ...address,
        model: 'second-model',
      }),
    );

    expect(
      resolveRuntimeEmbeddingProvider(providers)?.embeddingIdentity?.(),
    ).toBe('openai-compat-embedding:model=first-model');
  });

  test('an embedding provider built from an address-less record names what is missing, not a URL parse error', async () => {
    const { createEmbeddingProvider } = await import(
      '../../../providers/connection-factories.js'
    );
    const embedder = createEmbeddingProvider(legacyNoAddress('no-address'));

    await expect(embedder?.embed(['hello'])).rejects.toThrow(NO_ADDRESS);
    expect(await embedder?.healthCheck?.()).toBe(false);
  });
});
