import { agentId } from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { expect, test } from 'vitest';
import { toolServerUsers } from '../agentAttachments';

test('Used by lists agents that name a server and the implicit Station Assistant users of built-ins', () => {
  const agents: EnrichedAgentProjection[] = [
    {
      slug: agentId('research'),
      name: 'Research',
      toolsConfig: { mcpServers: ['library'] },
    },
    {
      slug: agentId('support'),
      name: 'Support',
      toolsConfig: { mcpServers: ['library', 'station-docs'] },
    },
    { slug: agentId('writer'), name: 'Writer' },
  ];
  expect(toolServerUsers('library', agents).map((user) => user.name)).toEqual([
    'Research',
    'Support',
  ]);
  expect(
    toolServerUsers('station-docs', agents).map((user) => user.name),
  ).toEqual([
    'Station Assistant (always)',
    'Support',
    'Agents on custom engines (always)',
  ]);
  expect(
    toolServerUsers('station-docs', agents, false).map((user) => user.name),
  ).toEqual(['Support']);
});
