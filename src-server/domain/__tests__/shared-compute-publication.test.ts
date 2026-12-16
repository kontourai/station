import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../__test-utils__/temp-dirs.js';
import { StationRuntime } from '../../runtime/bootstrap/station-runtime.js';
import { EventStore } from '../../services/orchestration/event-store.js';
import { ConfigLoader } from '../config-loader.js';
import { FileStorageAdapter } from '../file-storage-adapter.js';
import type { SharedComputePublication } from '../shared-compute-publication.js';

const temp = trackTempDirs();
const agent = { name: 'Writer', prompt: 'Private draft' };
const provider: ProviderConnectionConfig = {
  id: 'local',
  name: 'Local model',
  type: 'ollama',
  enabled: true,
  capabilities: ['llm'],
  config: {},
};

test('runtime file owners retire previous generations across edits, deletes and identical recreation', async () => {
  const home = temp('publication-runtime-');
  const runtime = new StationRuntime({
    projectHomeDir: home,
    port: 43281,
    logLevel: 'error',
  });
  try {
    const loader = runtime['configLoader'];
    const files = runtime['storageAdapter'];
    const owner = runtime['orchestrationEventStore'].sharedComputeGenerations();
    const agentGeneration = (spec: object) =>
      owner.capture('agent', 'writer', spec)?.generation;
    const providerGeneration = () =>
      owner.capture('provider', provider.id, provider)?.generation;

    const created = await loader.createAgent(agent);
    expect(created.slug).toBe('writer');
    expect(agentGeneration(agent)).toBe(1);
    let entered!: () => void;
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resumed = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const update = loader.updateAgent(
      'writer',
      {},
      {
        async prepareUpdate() {
          entered();
          await resumed;
          return { prompt: 'Reviewed' };
        },
      },
    );
    await paused;
    const queuedSave = loader.saveAgent('writer', agent);
    try {
      expect(agentGeneration(agent)).toBe(1);
    } finally {
      resume();
    }
    await Promise.all([update, queuedSave]);
    expect(agentGeneration(agent)).toBe(3);
    expect(await loader.mutateAgent('writer', () => null)).toBeNull();
    expect(agentGeneration(agent)).toBe(3);
    const next = await loader.mutateAgent('writer', (current) => ({
      ...current,
      prompt: 'Changed',
    }));
    expect(agentGeneration(agent)).toBeUndefined();
    expect(agentGeneration(next!)).toBe(4);
    await loader.deleteAgent('writer');
    expect(agentGeneration(next!)).toBeUndefined();
    await loader.createAgent(agent);
    expect(agentGeneration(agent)).toBe(6);

    await files.saveProviderConnection(provider);
    expect(providerGeneration()).toBe(1);
    await expect(
      files.updateProviderConnection(provider.id, () => ({
        ...provider,
        toJSON: () => ({ ...provider, id: 'redirected' }),
      })),
    ).rejects.toThrow('identity changed before publication');
    expect(files.listProviderConnections()).toEqual([provider]);
    expect(providerGeneration()).toBe(1);
    expect(
      await files.updateProviderConnection(provider.id, (current) => {
        current!.name = 'Declined';
        return undefined;
      }),
    ).toBe(false);
    expect(files.getProviderConnection(provider.id)).toEqual(provider);
    expect(providerGeneration()).toBe(1);
    await files.updateProviderConnection(provider.id, (current) => ({
      ...current!,
      enabled: false,
    }));
    expect(providerGeneration()).toBeUndefined();
    expect(
      owner.capture(
        'provider',
        provider.id,
        files.getProviderConnection(provider.id),
      )?.generation,
    ).toBe(2);
    await files.saveProviderConnection(provider);
    expect(providerGeneration()).toBe(3);
    await files.deleteProviderConnection(provider.id);
    expect(providerGeneration()).toBeUndefined();
    await files.saveProviderConnection(provider);
    expect(providerGeneration()).toBe(5);
  } finally {
    await runtime.shutdown();
  }
});

test.each(['agent', 'provider'] as const)(
  '%s invalidates before rename and finishes with the exact published record',
  async (kind) => {
    const home = temp('publication-ordered-');
    const store = new EventStore(join(home, 'orchestration.sqlite'));
    const generations = store.sharedComputeGenerations();
    const input = kind === 'agent' ? { ...agent } : { ...provider };
    const id = kind === 'agent' ? 'writer' : provider.id;
    const original = structuredClone(input);
    const read = () =>
      kind === 'agent'
        ? JSON.parse(
            readFileSync(join(home, 'agents', id, 'agent.json'), 'utf8'),
          )
        : JSON.parse(
            readFileSync(join(home, 'config', 'providers.json'), 'utf8'),
          )[0];
    let phase: 'initial' | 'edit' | 'refuse' | 'interrupt' = 'initial';
    const publication: SharedComputePublication = {
      begin(resource, subject) {
        expect([resource, subject]).toEqual([kind, id]);
        if (phase === 'refuse') throw new Error('Generation unavailable');
        const finish = generations.begin(resource, subject);
        if (phase === 'edit') {
          expect(read()).toEqual(original);
          expect(generations.capture(kind, id, original)).toBeUndefined();
          input.name = 'Mutated by caller after serialization';
        }
        return (committed) => {
          expect(committed).toEqual(read());
          expect(generations.capture(kind, id, read())).toBeUndefined();
          if (phase === 'interrupt') throw new Error('Finish interrupted');
          finish(committed);
        };
      },
    };
    const loader = new ConfigLoader({
      projectHomeDir: home,
      sharedComputePublication: publication,
    });
    const files = new FileStorageAdapter(home, undefined, publication);
    const write = () =>
      'prompt' in input
        ? loader.saveAgent(id, input)
        : files.saveProviderConnection(input);
    try {
      await write();
      phase = 'edit';
      input.name = 'Saved value';
      await write();
      expect(read().name).toBe('Saved value');
      expect(generations.capture(kind, id, input)).toBeUndefined();
      expect(generations.capture(kind, id, read())?.generation).toBe(2);
      phase = 'refuse';
      await expect(write()).rejects.toThrow('Generation unavailable');
      expect(read().name).toBe('Saved value');
      expect(generations.capture(kind, id, read())?.generation).toBe(2);
      phase = 'interrupt';
      input.name = 'Committed but unavailable';
      await expect(write()).rejects.toThrow('Finish interrupted');
      expect(read().name).toBe('Committed but unavailable');
      expect(generations.capture(kind, id, read())).toBeUndefined();
    } finally {
      await loader.dispose();
      store.close();
    }
  },
);
