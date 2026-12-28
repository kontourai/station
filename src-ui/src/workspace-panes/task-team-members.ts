import type { ApiRequestScope } from '@kontourai/station-sdk';
import {
  discoverDelegationOptions,
  fetchAgentCatalog,
} from '@kontourai/station-sdk/agent';
import { isRecord } from '../utils/isRecord';
import { mayTakeWork } from '../utils/readiness-wait';
import { sha256Hex } from '../utils/sha256';

export type TeamScope = ApiRequestScope & {
  isCurrent(): boolean;
  draftRecoveryKey?: string;
};
export const teamLimit = 12;

interface PickedMember {
  id: string;
  revision: string;
}

export function readTeam(key: string) {
  try {
    const entries: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
    if (!Array.isArray(entries) || entries.length > teamLimit) return;
    const picks: PickedMember[] = [];
    for (const entry of entries) {
      // Older teams stored only IDs. Require a fresh selection before reuse.
      const pick: unknown =
        typeof entry === 'string' ? { id: entry, revision: '' } : entry;
      if (
        !isRecord(pick) ||
        typeof pick.id !== 'string' ||
        !pick.id ||
        pick.id.length > 160 ||
        typeof pick.revision !== 'string' ||
        !/^(?:[a-f0-9]{64})?$/.test(pick.revision) ||
        picks.some(({ id }) => id === pick.id)
      )
        return;
      picks.push({ id: pick.id, revision: pick.revision });
    }
    return picks;
  } catch {
    // A one-time invitation still works without browser storage.
  }
}

export async function readMembers(
  scope: TeamScope,
  projectSlug: string,
  signal: AbortSignal,
) {
  const options = { requestScope: scope, signal, readOnly: true };
  const [catalog, delegation] = await Promise.all([
    fetchAgentCatalog(scope.apiBase, options),
    discoverDelegationOptions(scope.apiBase, { projectSlug }, options),
  ]);
  const agents = catalog.agents.filter(
    (agent) => agent.project === projectSlug,
  );
  const targets = new Map(
    delegation.targets.map((target) => [target.id, target]),
  );
  if (
    !scope.isCurrent() ||
    catalog.catalogState === 'reconciling' ||
    delegation.environment?.kind !== 'current' ||
    delegation.project?.slug !== projectSlug ||
    delegation.project.slugJoin !== 'local' ||
    targets.size !== delegation.targets.length ||
    new Set(agents.map((agent) => agent.slug)).size !== agents.length
  )
    throw new Error('Project agents are unavailable.');
  return Promise.all(
    agents.map(async (agent) => {
      const target = targets.get(agent.slug);
      const verified =
        target?.kind === 'agent' &&
        typeof target.ready === 'boolean' &&
        /^sha256:[a-f0-9]{64}$/.test(agent.definitionFingerprint ?? '') &&
        agent.definitionFingerprint === target.definitionFingerprint &&
        agent.execution?.agentConnectionId === target.engineConnectionId &&
        (!agent.engineId || agent.engineId === target.engineId);
      const engine = agent.engineDisplayName ?? agent.engineId;
      // The catalog fingerprint excludes execution. Keep binding details out
      // of tab storage and out of the message shared with Task readers.
      const revision = await sha256Hex(
        new TextEncoder().encode(
          JSON.stringify([
            agent.slug,
            agent.name,
            agent.definitionFingerprint,
            agent.execution,
            agent.engineId,
            engine,
          ]),
        ),
      );
      return {
        id: agent.slug,
        name: agent.name,
        engine,
        revision,
        defaultModel: target?.defaultModel,
        ready:
          agent.available === false
            ? false
            : verified
              ? mayTakeWork(target)
              : undefined,
      };
    }),
  );
}

export function selection(
  members: Awaited<ReturnType<typeof readMembers>>,
  picks: PickedMember[],
) {
  return picks.map(({ id, revision }) =>
    members.find((member) => member.id === id && member.revision === revision),
  );
}
