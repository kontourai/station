import { createHash } from 'node:crypto';
import { AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE } from '@kontourai/station-contracts/managed-model-binding';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  captureLoggerLines,
  stopLoggerCaptures,
} from '../../../__test-utils__/logger-capture.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';

// A capture is process-wide, and every use in this file asserts BEFORE its own
// `stop()`. Without this, one failing assertion leaks the sink — and any raised
// debug level — into every test after it.
afterEach(stopLoggerCaptures);
const makeTempDir = trackTempDirs();

vi.mock('../../../telemetry/metrics.js', () => ({
  providerOps: { add: vi.fn() },
}));
vi.mock('../../../providers/connection-factories.js', () => ({
  createLLMProvider: vi.fn(),
}));

const { ProviderService, providerTypeLabel } = await import(
  '../provider-service.js'
);
const { createLLMProvider } = await import(
  '../../../providers/connection-factories.js'
);

beforeEach(() => {
  vi.mocked(createLLMProvider).mockReset();
});

function createMockStorageAdapter() {
  const connections: any[] = [];
  return {
    listProviderConnections: vi.fn(() => connections),
    saveProviderConnection: vi.fn((c: any) => connections.push(c)),
    deleteProviderConnection: vi.fn((id: string) => {
      const idx = connections.findIndex((c) => c.id === id);
      if (idx >= 0) connections.splice(idx, 1);
    }),
    getProject: vi.fn().mockResolvedValue({
      defaultProviderId: 'bedrock',
      defaultModel: 'claude-3',
    }),
    listProjects: vi.fn(() => []),
  };
}

describe('ProviderService', () => {
  test('keeps configured failover order for usable accounts of the same provider', async () => {
    const storage = new FileStorageAdapter(makeTempDir('station-failovers-'));
    const backup = (
      id: string,
      baseUrl?: string,
    ): ProviderConnectionConfig => ({
      id,
      name: id,
      type: 'openai-compat',
      enabled: true,
      capabilities: ['llm'],
      config: { defaultModel: 'shared-model', ...(baseUrl ? { baseUrl } : {}) },
    });
    const first = backup('first', 'https://first.example/v1');
    const second = backup('second', 'https://second.example/v1');
    // Read a legacy stored record that predates required server URLs.
    await storage.saveProviderConnection(backup('missing-address'));
    await storage.saveProviderConnection(second);
    await storage.saveProviderConnection(first);

    const service = new ProviderService(storage, async () => ({
      defaultModel: 'shared-model',
      invokeModel: 'shared-model',
      structureModel: 'shared-model',
      modelConnectionFallbacks: {
        primary: ['missing-address', 'first', 'second'],
      },
    }));

    expect(await service.resolveModelFailovers('primary')).toEqual([
      { connection: first, modelId: 'shared-model' },
      { connection: second, modelId: 'shared-model' },
    ]);
  });

  test('saves, updates, lists and deletes connections through real file storage', async () => {
    const svc = new ProviderService(
      new FileStorageAdapter(makeTempDir('station-provider-service-')),
      async () => ({}) as any,
    );
    const ollama = {
      id: 'ollama-1',
      type: 'ollama',
      name: 'Ollama',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: 'http://127.0.0.1:11434' },
    } as any;

    await svc.saveProviderConnection(ollama);
    expect(svc.listProviderConnections()).toEqual([ollama]);

    await svc.deleteProviderConnection('ollama-1');
    expect(svc.listProviderConnections()).toEqual([]);
  });

  test('publishes a launchability revision only after a provider mutation commits', async () => {
    const adapter = createMockStorageAdapter();
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    const revisions: number[] = [];
    const unsubscribe = svc.onLaunchabilityChange((revision) => {
      revisions.push(revision);
    });

    await svc.saveProviderConnection({ id: 'p1', type: 'bedrock' } as any);
    await svc.deleteProviderConnection('p1');
    unsubscribe();
    await svc.saveProviderConnection({ id: 'p2', type: 'ollama' } as any);

    expect(revisions).toEqual([1, 2]);
    expect(svc.getLaunchabilityRevision()).toBe(3);
  });

  test('detects provider changes committed outside ProviderService', () => {
    const adapter = createMockStorageAdapter();
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    expect(svc.getLaunchabilityRevision()).toBe(0);

    adapter.saveProviderConnection({
      id: 'external',
      type: 'ollama',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });

    expect(svc.getLaunchabilityRevision()).toBe(1);
  });

  test('captures provider connections and their revision from one read', () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection({ id: 'a', type: 'ollama' });
    const svc = new ProviderService(adapter as any, async () => ({}) as any);

    expect(svc.captureLaunchabilitySnapshot()).toEqual({
      revision: 0,
      connections: [{ id: 'a', type: 'ollama' }],
    });
    expect(adapter.listProviderConnections).toHaveBeenCalledTimes(1);
  });

  test('retains only a digest of credential-bearing provider state', () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection({
      id: 'secret-provider',
      type: 'custom',
      config: { apiKey: ['must-not-remain', 'in-fingerprint'].join('-') },
    });
    const svc = new ProviderService(adapter as any, async () => ({}) as any);

    svc.captureLaunchabilitySnapshot();

    const fingerprint = (svc as any).providerConnectionsFingerprint as string;
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(fingerprint).not.toContain('must-not-remain-in-fingerprint');
  });

  test('invalidates launchability before rejecting malformed external provider config', () => {
    const adapter = createMockStorageAdapter();
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    expect(svc.getLaunchabilityRevision()).toBe(0);
    const listener = vi.fn();
    svc.onLaunchabilityChange(listener);
    adapter.listProviderConnections.mockImplementation(() => {
      throw new Error('provider config malformed');
    });

    expect(() => svc.getLaunchabilityRevision()).toThrow(
      'provider config malformed',
    );
    expect(listener).toHaveBeenCalledWith(1);
  });

  test('does not advance launchability revision when persistence fails', async () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    const listener = vi.fn();
    svc.onLaunchabilityChange(listener);

    await expect(
      svc.saveProviderConnection({ id: 'p1', type: 'bedrock' } as any),
    ).rejects.toThrow('disk full');
    expect(listener).not.toHaveBeenCalled();
    expect(svc.getLaunchabilityRevision()).toBe(0);
  });

  test('does not let a revision listener fail a committed provider mutation', async () => {
    const captured = captureLoggerLines('debug');
    const adapter = createMockStorageAdapter();
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    const laterListener = vi.fn();
    svc.onLaunchabilityChange(() => {
      throw new Error('listener failed');
    });
    svc.onLaunchabilityChange(laterListener);

    await expect(
      svc.saveProviderConnection({ id: 'p1', type: 'bedrock' } as any),
    ).resolves.toBeUndefined();
    expect(adapter.saveProviderConnection).toHaveBeenCalled();
    expect(svc.getLaunchabilityRevision()).toBe(1);
    expect(laterListener).toHaveBeenCalledWith(1);
    expect(
      captured
        .at('debug')
        .some((line) => line.msg === 'Launchability revision listener failed.'),
    ).toBe(true);
    captured.stop();
  });

  test('resolveProvider uses conversation-level override', async () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection({
      id: 'openai',
      type: 'openai-compat',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => [{ id: 'gpt-4', name: 'GPT-4' }]),
    } as any);
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    const result = await svc.resolveProvider({
      conversationProviderId: 'openai',
      conversationModel: 'gpt-4',
    });
    expect(result).toEqual({ providerId: 'openai', model: 'gpt-4' });
  });

  test('names a connection nobody answers at, never one with a wrong key or no address', async () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection({
      id: 'local',
      name: 'Ollama',
      type: 'ollama',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    const failsWith = (error: Error) =>
      vi.mocked(createLLMProvider).mockReturnValue({
        listModels: vi.fn(async () => {
          throw error;
        }),
      } as any);
    failsWith(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
      }),
    );
    await expect(svc.readModelCatalog('local')).resolves.toMatchObject({
      source: 'unavailable',
      unreachable: 'Ollama',
    });
    for (const error of [
      Object.assign(new Error('Unauthorized'), { statusCode: 401 }),
      Object.assign(new Error('Forbidden'), { statusCode: 403 }),
      new Error('This connection has no address.'),
      new Error('API key is missing.'),
    ]) {
      failsWith(error);
      await expect(
        svc.readModelCatalog('local'),
        error.message,
      ).resolves.not.toHaveProperty('unreachable');
    }
    // It takes the connection and never answers, or its computer is off.
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(
        ({ signal }: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
          }),
      ),
    } as any);
    await expect(svc.readModelCatalog('local', 20)).resolves.toMatchObject({
      source: 'unavailable',
      unreachable: 'Ollama',
    });
  });

  test('resolveProvider rejects partial conversation overrides', async () => {
    const adapter = createMockStorageAdapter();
    const svc = new ProviderService(adapter as any, async () => ({}) as any);

    await expect(
      svc.resolveProvider({ conversationProviderId: 'openai' }),
    ).rejects.toThrow('must be supplied together');
    expect(createLLMProvider).not.toHaveBeenCalled();
  });

  describe('resolveProvider allowModelOnlyFallback (#1288)', () => {
    // Round-2 review finding: resolveDefaultProviderId's project leg must
    // require BOTH defaultProviderId AND defaultModel, exactly like the
    // sibling no-override cascade a few lines below — otherwise a project
    // with only a defaultProviderId set (unreachable via today's UI, but
    // readable from hand-edited config) would resolve a DIFFERENT
    // connection through the model-only fallback than the no-override path
    // would, contradicting the parity this helper exists to guarantee.
    test('a project with defaultProviderId but no defaultModel falls through to the app default, not the project connection', async () => {
      const adapter = createMockStorageAdapter();
      adapter.getProject.mockResolvedValue({
        defaultProviderId: 'bedrock',
        // defaultModel intentionally absent — the project leg must be
        // skipped, not partially honored.
      });
      adapter.saveProviderConnection({
        id: 'bedrock',
        type: 'bedrock',
        enabled: true,
        capabilities: ['llm'],
        config: {},
      });
      adapter.saveProviderConnection({
        id: 'ollama-local',
        type: 'ollama',
        enabled: true,
        capabilities: ['llm'],
        config: {},
      });
      vi.mocked(createLLMProvider).mockReturnValue({
        listModels: vi.fn(async () => [
          { id: 'qwen3-coder:latest', name: 'Qwen3 Coder' },
        ]),
      } as any);
      const svc = new ProviderService(
        adapter as any,
        async () => ({ defaultLLMProvider: 'ollama-local' }) as any,
      );

      await expect(
        svc.resolveProvider({
          conversationModel: 'qwen3-coder:latest',
          projectSlug: 'proj-1',
          allowModelOnlyFallback: true,
        }),
      ).resolves.toEqual({
        providerId: 'ollama-local',
        model: 'qwen3-coder:latest',
      });
    });

    test('multiple enabled connections with no app default hits the ambiguity guard through the model-only path', async () => {
      const adapter = createMockStorageAdapter();
      adapter.getProject.mockRejectedValue(new Error('not found'));
      // Three, not two: the refusal (and the UI sentence keyed on it) is for
      // any number of enabled connections above one.
      for (const id of ['provider-a', 'provider-b', 'provider-c']) {
        adapter.saveProviderConnection({
          id,
          type: 'ollama',
          enabled: true,
          capabilities: ['llm'],
          config: {},
        });
      }
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      await expect(
        svc.resolveProvider({
          conversationModel: 'qwen3-coder:latest',
          projectSlug: 'missing',
          allowModelOnlyFallback: true,
        }),
      ).rejects.toThrow(AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE);
      expect(createLLMProvider).not.toHaveBeenCalled();
    });
  });

  test('resolveProvider falls back to project config', async () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection({
      id: 'bedrock',
      type: 'bedrock',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => [{ id: 'claude-3', name: 'Claude 3' }]),
    } as any);
    const svc = new ProviderService(adapter as any, async () => ({}) as any);
    const result = await svc.resolveProvider({ projectSlug: 'my-project' });
    expect(result).toEqual({ providerId: 'bedrock', model: 'claude-3' });
  });

  test('resolveProvider falls back to app config', async () => {
    const adapter = createMockStorageAdapter();
    adapter.getProject.mockRejectedValue(new Error('not found'));
    adapter.saveProviderConnection({
      id: 'anthropic',
      type: 'anthropic',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => [{ id: 'claude-3.5', name: 'Claude 3.5' }]),
    } as any);
    const svc = new ProviderService(
      adapter as any,
      async () =>
        ({
          defaultLLMProvider: 'anthropic',
          defaultModel: 'claude-3.5',
        }) as any,
    );
    const result = await svc.resolveProvider({ projectSlug: 'missing' });
    expect(result).toEqual({ providerId: 'anthropic', model: 'claude-3.5' });
  });

  test('resolveProvider uses the only enabled application provider without ranking', async () => {
    const adapter = createMockStorageAdapter();
    adapter.getProject.mockRejectedValue(new Error('not found'));
    adapter.saveProviderConnection({
      id: 'ollama-local',
      type: 'ollama',
      enabled: true,
      capabilities: ['llm'],
    });
    const svc = new ProviderService(
      adapter as any,
      async () =>
        ({
          defaultModel: 'llama3.2',
        }) as any,
    );
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => [{ id: 'llama3.2', name: 'Llama 3.2' }]),
    } as any);

    await expect(
      svc.resolveProvider({ projectSlug: 'missing' }),
    ).resolves.toEqual({ providerId: 'ollama-local', model: 'llama3.2' });
  });

  test('resolveProvider uses the sole connection default when the application model is blank', async () => {
    const adapter = createMockStorageAdapter();
    adapter.saveProviderConnection({
      id: 'ollama-local',
      type: 'ollama',
      enabled: true,
      capabilities: ['llm'],
      config: { defaultModel: 'qwen3:30b' },
    });
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => [{ id: 'qwen3:30b', name: 'Qwen 3 30B' }]),
    } as any);
    const svc = new ProviderService(
      adapter as any,
      async () => ({ defaultModel: '' }) as any,
    );

    await expect(svc.resolveProvider({})).resolves.toEqual({
      providerId: 'ollama-local',
      model: 'qwen3:30b',
    });
  });

  test('resolveProvider rejects ambiguous application providers', async () => {
    const adapter = createMockStorageAdapter();
    adapter.getProject.mockRejectedValue(new Error('not found'));
    for (const id of ['provider-a', 'provider-b']) {
      adapter.saveProviderConnection({
        id,
        type: 'ollama',
        enabled: true,
        capabilities: ['llm'],
        config: {},
      });
    }
    const svc = new ProviderService(
      adapter as any,
      async () => ({ defaultModel: 'model-a' }) as any,
    );

    await expect(
      svc.resolveProvider({ projectSlug: 'missing' }),
    ).rejects.toThrow(AMBIGUOUS_DEFAULT_MODEL_CONNECTION_MESSAGE);
    expect(createLLMProvider).not.toHaveBeenCalled();
  });

  test('resolveProvider rejects an application model without an enabled provider', async () => {
    const adapter = createMockStorageAdapter();
    adapter.getProject.mockRejectedValue(new Error('not found'));
    const svc = new ProviderService(
      adapter as any,
      async () => ({ defaultModel: 'model-a' }) as any,
    );

    await expect(
      svc.resolveProvider({ projectSlug: 'missing' }),
    ).rejects.toThrow('default LLM provider and model must be configured');
    expect(createLLMProvider).not.toHaveBeenCalled();
  });

  test('resolveProvider rejects an unsupported model instead of selecting the first available model', async () => {
    const adapter = createMockStorageAdapter();
    adapter.getProject.mockRejectedValue(new Error('not found'));
    adapter.saveProviderConnection({
      id: 'ollama-local',
      type: 'ollama',
      name: 'Ollama',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });
    const svc = new ProviderService(
      adapter as any,
      async () =>
        ({
          defaultLLMProvider: 'ollama-local',
          defaultModel: 'us.anthropic.claude-sonnet-4-6',
        }) as any,
    );
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => [{ id: 'llama3.2', name: 'Llama 3.2' }]),
    } as any);

    await expect(
      svc.resolveProvider({ projectSlug: 'missing' }),
    ).rejects.toThrow('is not launchable for this provider');
  });

  test('resolveProvider throws when a non-bedrock provider has no available models', async () => {
    const adapter = createMockStorageAdapter();
    adapter.getProject.mockRejectedValue(new Error('not found'));
    adapter.saveProviderConnection({
      id: 'ollama-local',
      type: 'ollama',
      name: 'Ollama',
      enabled: true,
      capabilities: ['llm'],
      config: {},
    });
    const svc = new ProviderService(
      adapter as any,
      async () =>
        ({
          defaultLLMProvider: 'ollama-local',
          defaultModel: 'us.anthropic.claude-sonnet-4-6',
        }) as any,
    );
    vi.mocked(createLLMProvider).mockReturnValue({
      listModels: vi.fn(async () => []),
    } as any);

    await expect(
      svc.resolveProvider({ projectSlug: 'missing' }),
    ).rejects.toThrow('is not launchable for this provider');
  });

  test('checkHealth reports a provider with no healthCheck as unhealthy', async () => {
    const adapter = createMockStorageAdapter();
    const svc = new ProviderService(adapter as any, async () => ({}) as any);

    // The discriminating case. `checkHealth` is
    // `(await provider.healthCheck?.()) ?? false`, and a provider that
    // implements no probe has observed nothing -- reporting it healthy would
    // be a health claim nothing derives. This case is what separates `?? false`
    // from `?? true`; the assertion below only re-read a mock's own return
    // value, which held whichever default the implementation chose.
    expect(await svc.checkHealth({} as any, 'test')).toBe(false);

    const probed = { healthCheck: vi.fn().mockResolvedValue(true) };
    expect(await svc.checkHealth(probed as any, 'test')).toBe(true);
    expect(probed.healthCheck).toHaveBeenCalledTimes(1);
  });

  describe('findDuplicateConnection (#191 R5)', () => {
    test('rejects a second enabled Ollama connection at the same baseUrl', () => {
      const adapter = createMockStorageAdapter();
      adapter.saveProviderConnection({
        id: 'ollama-1',
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'http://127.0.0.1:11434' },
      });
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      const duplicate = svc.findDuplicateConnection('ollama', {
        baseUrl: 'http://127.0.0.1:11434',
      });

      expect(duplicate?.id).toBe('ollama-1');
    });

    test('treats trailing slashes and case as the same identity', () => {
      const adapter = createMockStorageAdapter();
      adapter.saveProviderConnection({
        id: 'ollama-1',
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'HTTP://127.0.0.1:11434/' },
      });
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      const duplicate = svc.findDuplicateConnection('ollama', {
        baseUrl: 'http://127.0.0.1:11434',
      });

      expect(duplicate?.id).toBe('ollama-1');
    });

    test('defaults an unset baseUrl to the default Ollama endpoint on both sides', () => {
      const adapter = createMockStorageAdapter();
      adapter.saveProviderConnection({
        id: 'ollama-1',
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        capabilities: ['llm'],
        config: {},
      });
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      const duplicate = svc.findDuplicateConnection('ollama', {});

      expect(duplicate?.id).toBe('ollama-1');
    });

    test('allows a distinct baseUrl to create', () => {
      const adapter = createMockStorageAdapter();
      adapter.saveProviderConnection({
        id: 'ollama-1',
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'http://127.0.0.1:11434' },
      });
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      const duplicate = svc.findDuplicateConnection('ollama', {
        baseUrl: 'http://remote-host:11434',
      });

      expect(duplicate).toBeUndefined();
    });

    test('ignores a disabled connection at the same baseUrl', () => {
      const adapter = createMockStorageAdapter();
      adapter.saveProviderConnection({
        id: 'ollama-1',
        type: 'ollama',
        name: 'Ollama',
        enabled: false,
        capabilities: ['llm'],
        config: { baseUrl: 'http://127.0.0.1:11434' },
      });
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      const duplicate = svc.findDuplicateConnection('ollama', {
        baseUrl: 'http://127.0.0.1:11434',
      });

      expect(duplicate).toBeUndefined();
    });

    test('does not check identity for non-host-identified provider types', () => {
      const adapter = createMockStorageAdapter();
      adapter.saveProviderConnection({
        id: 'bedrock-1',
        type: 'bedrock',
        name: 'Bedrock',
        enabled: true,
        capabilities: ['llm'],
        config: {},
      });
      const svc = new ProviderService(adapter as any, async () => ({}) as any);

      const duplicate = svc.findDuplicateConnection('bedrock', {});

      expect(duplicate).toBeUndefined();
    });

    test('an update (PUT-equivalent save of an already-persisted connection) is never blocked by the check', async () => {
      const svc = new ProviderService(
        new FileStorageAdapter(makeTempDir('station-provider-service-')),
        async () => ({}) as any,
      );
      const existing = {
        id: 'ollama-1',
        type: 'ollama',
        name: 'Ollama',
        enabled: true,
        capabilities: ['llm'],
        config: { baseUrl: 'http://127.0.0.1:11434' },
      } as any;
      await svc.saveProviderConnection(existing);

      // The PUT route never calls findDuplicateConnection at all — this test
      // documents that saveProviderConnection itself has no dedup gate, so
      // renaming/re-saving an existing row always succeeds.
      const renamed = { ...existing, name: 'Ollama (renamed)' };
      await expect(
        svc.saveProviderConnection(renamed),
      ).resolves.toBeUndefined();
      expect(svc.listProviderConnections()).toEqual([renamed]);
    });
  });

  // archive#191 code-review M2: the dedup-conflict message must not hardcode a
  // single provider name, since HOST_IDENTIFIED_PROVIDER_TYPES is designed
  // to grow beyond Ollama.
  describe('providerTypeLabel (#191 code-review M2)', () => {
    test('title-cases a simple provider type', () => {
      expect(providerTypeLabel('ollama')).toBe('Ollama');
    });

    test('title-cases each hyphen/underscore-separated segment', () => {
      expect(providerTypeLabel('openai-compat')).toBe('Openai Compat');
      expect(providerTypeLabel('some_type')).toBe('Some Type');
    });
  });
});

describe('ProviderService credential revision', () => {
  const save = (svc: InstanceType<typeof ProviderService>, config: object) =>
    svc.saveProviderConnection({
      id: 'proxy-1',
      type: 'openai-compat',
      name: 'Proxy',
      enabled: true,
      capabilities: ['llm'],
      config: { baseUrl: 'http://127.0.0.1:9/v1', ...config },
    } as never);
  const revisionOf = (svc: InstanceType<typeof ProviderService>) =>
    svc.listProviderConnections()[0]?.config.credentialRevision;

  test('every writer moves the revision with the key, and with nothing else', async () => {
    const svc = new ProviderService(
      new FileStorageAdapter(makeTempDir('station-credential-revision-')),
      async () => ({}) as any,
    );

    await save(svc, { apiKey: 'sk-one' });
    const first = revisionOf(svc);
    expect(typeof first).toBe('string');

    // The same key, another setting: the revision is the one it had.
    await save(svc, { apiKey: 'sk-one', defaultModel: 'm' });
    expect(revisionOf(svc)).toBe(first);

    // Another key: another revision, and the old one is not reused.
    await save(svc, { apiKey: 'sk-two', defaultModel: 'm' });
    const second = revisionOf(svc);
    expect(second).not.toBe(first);

    // A revision the caller carries cannot hold the old one in place.
    await save(svc, { apiKey: 'sk-three', credentialRevision: second });
    expect(revisionOf(svc)).not.toBe(second);

    // No key, no revision, and a key given back is a new one.
    await save(svc, {});
    expect(revisionOf(svc)).toBeUndefined();
    const before = revisionOf(svc);
    await save(svc, { apiKey: 'sk-three' });
    expect(revisionOf(svc)).not.toBe(before);
    expect(JSON.stringify(svc.listProviderConnections())).not.toContain(
      createHash('sha256').update('sk-three').digest('hex'),
    );
  });
});
