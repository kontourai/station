import { isConnectionUsable } from '@kontourai/station-contracts/connection-usability';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { describe, expect, it } from 'vitest';
import {
  findModelConnectionById,
  getKnowledgeInventory,
} from '../views/connectionInventory';

describe('connectionInventory', () => {
  it('prefers enabled knowledge connections and resolves model ids directly', () => {
    const connections: ConnectionConfig[] = [
      {
        id: 'lancedb-disabled',
        kind: 'model' as const,
        type: 'lancedb',
        name: 'Disabled DB',
        enabled: false,
        status: 'disabled',
        capabilities: ['vectordb'],
        config: {},
        prerequisites: [],
      },
      {
        id: 'lancedb-enabled',
        kind: 'model' as const,
        type: 'lancedb',
        name: 'Enabled DB',
        enabled: true,
        status: 'ready',
        capabilities: ['vectordb'],
        config: {},
        prerequisites: [],
      },
      {
        id: 'ollama-local',
        kind: 'model' as const,
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        status: 'ready',
        capabilities: ['llm', 'embedding'],
        config: {},
        prerequisites: [],
      },
    ];

    const inventory = getKnowledgeInventory(connections);
    expect(inventory.vectorDb?.id).toBe('lancedb-enabled');
    expect(inventory.embeddingProvider?.id).toBe('ollama-local');
    expect(findModelConnectionById(connections, 'lancedb-disabled')?.name).toBe(
      'Disabled DB',
    );
  });

  it('never names an OpenAI-compatible connection with no server URL as the search model', () => {
    const embedding = (id: string, config: Record<string, unknown>) => ({
      id,
      kind: 'model' as const,
      type: 'openai-compat',
      name: id,
      enabled: true,
      status: 'ready' as const,
      capabilities: ['embedding' as const],
      config,
      prerequisites: [],
    });
    const noAddress = embedding('no-address', { baseUrl: '' });
    const ready = embedding('ready', { baseUrl: 'http://models.example/v1' });

    expect(
      getKnowledgeInventory([noAddress, ready]).embeddingProvider?.id,
    ).toBe('ready');
    expect(
      getKnowledgeInventory([ready, noAddress]).embeddingProvider?.id,
    ).toBe('ready');
    expect(getKnowledgeInventory([noAddress]).embeddingProvider).toBeNull();
  });

  describe('blockedEmbedding', () => {
    const embedding = (
      id: string,
      config: Record<string, unknown>,
      enabled = true,
    ) => ({
      id,
      kind: 'model' as const,
      type: 'openai-compat',
      name: id,
      enabled,
      status: 'ready' as const,
      capabilities: ['embedding' as const],
      config,
      prerequisites: [],
    });
    const noAddress = embedding('no-address', { baseUrl: '' });
    const ready = embedding('ready', { baseUrl: 'http://models.example/v1' });

    it('names the connection that is on and can make embeddings but has no address', () => {
      const inventory = getKnowledgeInventory([noAddress]);
      expect(inventory.embeddingProvider).toBeNull();
      expect(inventory.blockedEmbedding?.id).toBe('no-address');
    });

    it('is null whenever a ready connection exists, in either order', () => {
      expect(getKnowledgeInventory([noAddress, ready]).blockedEmbedding).toBe(
        null,
      );
      expect(getKnowledgeInventory([ready, noAddress]).blockedEmbedding).toBe(
        null,
      );
    });

    it('is null for a connection that is turned off or cannot make embeddings', () => {
      const off = embedding('off', { baseUrl: '' }, false);
      const chatOnly = {
        ...embedding('chat-only', { baseUrl: '' }),
        capabilities: ['llm' as const],
      };
      expect(
        getKnowledgeInventory([off, chatOnly]).blockedEmbedding,
      ).toBeNull();
    });
  });

  it('keeps an address-less connection out of a picker built on the shared usability check', () => {
    // The public inventory shape: what the connections list returns for an
    // OpenAI-compatible record saved without an address.
    const legacy = {
      id: 'legacy',
      kind: 'model' as const,
      type: 'openai-compat',
      name: 'Legacy',
      enabled: true,
      status: 'missing_prerequisites' as const,
      capabilities: ['llm' as const],
      config: {},
      prerequisites: [
        {
          id: 'openai-compat-base-url',
          name: 'OpenAI-Compatible Endpoint',
          description: 'Base URL for an OpenAI-compatible API',
          status: 'missing' as const,
        },
      ],
    };
    const addressed = {
      ...legacy,
      id: 'addressed',
      status: 'ready' as const,
      config: { baseUrl: 'http://models.example/v1' },
    };

    expect(isConnectionUsable(legacy)).toBe(false);
    expect(isConnectionUsable(addressed)).toBe(true);
    expect(
      [legacy, addressed]
        .filter((item) => isConnectionUsable(item))
        .map((item) => item.id),
    ).toEqual(['addressed']);
  });
});
