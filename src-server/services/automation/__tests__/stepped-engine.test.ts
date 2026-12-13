/**
 * #5869: what a stepped run's Session answers from is decided from one read
 * of the saved model provider. The digest that says "this is the provider
 * the run started on" and the client the Session then uses come from the
 * same row, so a provider saved again between two reads can never hand the
 * Session a client the digest did not vouch for.
 */
import { describe, expect, test, vi } from 'vitest';
import {
  createSteppedEngine,
  type SavedModelProvider,
} from '../stepped-engine.js';

const ENGINE = {
  provider: 'fixture-text',
  modelProviderId: 'saved-one',
  modelProviderDigest: 'digest-at-start',
  modelId: 'model-a',
} as const;

function engineOver(rows: SavedModelProvider[]) {
  const read = vi.fn((_id: string) => rows.shift());
  const engine = createSteppedEngine({
    resolveEngine: async () => ({
      provider: 'station-agent',
      stationEngine: true,
    }),
    refreshing: () => false,
    projectSlug: () => 'project',
    engines: () => [
      {
        provider: 'fixture-text',
        displayName: 'Fixture text',
        ground: 'text-only',
        modelProviderTypes: ['fixture-model'],
      },
    ],
    engineName: () => 'Fixture text',
    agentModelProvider: async () => ({
      id: 'saved-one',
      type: 'fixture-model',
      name: 'Saved one',
      digest: 'digest-at-start',
      modelId: 'model-a',
    }),
    savedModelProvider: read,
    agentInstructions: async () => 'Answer briefly.',
  });
  return { engine, read };
}

const row = (
  digest: string,
  client: object,
  enabled = true,
): SavedModelProvider => ({
  type: 'fixture-model',
  enabled,
  digest,
  client: () => client as ReturnType<SavedModelProvider['client']>,
});

describe('what a stepped run’s Session answers from (#5869)', () => {
  test('the saved provider is read once: the row whose digest was checked is the row the client is built from', async () => {
    const started = { name: 'the client of the provider the run started on' };
    const savedAgain = { name: 'the client of the provider as saved again' };
    // A store whose second read returns the provider as it was saved again
    // in between, with other settings.
    const { engine, read } = engineOver([
      row('digest-at-start', started),
      row('digest-after-an-edit', savedAgain),
    ]);
    const bound = await engine.modelProvider(ENGINE, 'writer');
    expect(read).toHaveBeenCalledTimes(1);
    expect(bound?.llm).toBe(started);
    expect(bound).toMatchObject({
      modelId: 'model-a',
      systemPrompt: 'Answer briefly.',
    });
  });

  test.each([
    ['edited', row('digest-after-an-edit', {})],
    ['turned off', row('digest-at-start', {}, false)],
    ['removed', undefined],
  ] as const)(
    'a provider %s since the run started gives the Session no client, from one read',
    async (_name, saved) => {
      const fallback = { name: 'a row a second read would have returned' };
      const { engine, read } = engineOver([
        ...(saved ? [saved] : []),
        ...(saved ? [row('digest-at-start', fallback)] : []),
      ]);
      await expect(engine.modelProvider(ENGINE, 'writer')).rejects.toThrow(
        /changed, turned off or removed/,
      );
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
});
