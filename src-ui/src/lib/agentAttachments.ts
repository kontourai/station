import { matchesSkillSource } from '@kontourai/station-contracts/agent';
import type { Skill } from '@kontourai/station-contracts/catalog';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { toolPosture } from '../views/agent-editor/toolPosture';

const STATION_ASSISTANT_SERVERS = new Set([
  'station-control',
  'station-knowledge',
  'station-docs',
]);

export function toolServerUsers(
  serverId: string,
  agents: readonly EnrichedAgentProjection[],
  enabled = true,
) {
  const implicit = enabled && STATION_ASSISTANT_SERVERS.has(serverId);
  const users = agents
    .filter(
      (agent) =>
        agent.toolsConfig?.mcpServers?.includes(serverId) &&
        (!implicit || agent.slug !== 'station'),
    )
    .map((agent) => ({
      slug: String(agent.slug),
      name: agent.name,
      posture: toolPosture(agent, serverId),
      implicit: false,
    }));
  if (implicit) {
    users.unshift({
      slug: 'station',
      name: 'Station Assistant (always)',
      posture: 'always',
      implicit: true,
    });
    if (serverId === 'station-docs')
      users.push({
        slug: '',
        name: 'Agents on custom engines (always)',
        posture: 'engine',
        implicit: true,
      });
  }
  return users;
}

export function skillUsers(
  skill: Pick<Skill, 'name' | 'sourceId'>,
  agents: readonly Pick<
    EnrichedAgentProjection,
    'name' | 'skills' | 'slug' | 'skillBindings'
  >[],
) {
  return agents.filter(
    (agent) =>
      agent.skills?.includes(skill.name) &&
      matchesSkillSource(skill, agent.skillBindings),
  );
}
