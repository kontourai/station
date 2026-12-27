import { describe, expect, test } from 'vitest';
import {
  getAgentModelBreakdown,
  getTopUsageEntries,
  getTotalUsageConversations,
  getUsageModelDisplayName,
  getUsageModelNames,
} from '../components/usage-stats/utils';

describe('usage-stats utils', () => {
  test('getTotalUsageConversations handles fallback values', () => {
    expect(getTotalUsageConversations({ totalSessions: 9 })).toBe(9);
  });

  test('getTopUsageEntries sorts by message volume', () => {
    expect(
      getTopUsageEntries({
        a: { messages: 1 },
        b: { messages: 7 },
        c: { messages: 3 },
      }),
    ).toEqual([
      ['b', { messages: 7 }],
      ['c', { messages: 3 }],
      ['a', { messages: 1 }],
    ]);
  });

  test('two routes to one recorded model each name their route', () => {
    const route = (id: string) => ({ id, name: 'GLM 5.3', originalId: id });
    const ids = ['zai/glm-5.3', 'openrouter/glm-5.3', 'gpt-6'];
    const nameOf = getUsageModelNames([route(ids[0]), route(ids[1])], ids);
    expect(ids.map(nameOf)).toEqual([
      'GLM 5.3 · zai',
      'GLM 5.3 · openrouter',
      'GPT 6',
    ]);
  });

  test('model and agent helpers resolve display and model breakdowns', () => {
    const models = [{ id: 'model-a', name: 'Model A' }];
    expect(getUsageModelDisplayName(models, 'model-a')).toBe('Model A');
    expect(
      getAgentModelBreakdown({
        agentStats: {
          models: {
            'model-a': { messages: 4, cost: 2 },
          },
        },
        models,
      }),
    ).toEqual([
      {
        modelId: 'model-a',
        displayName: 'Model A',
        messages: 4,
        cost: 2,
      },
    ]);
  });
});
