/**
 * What a provider's page says when it needs you: the failure in plain words,
 * what it stops, and whether a new key is the fix. The verdict itself is not
 * decided here. The Customize dot and count, the Providers row and this page
 * all read `deriveConnectionHealth` and `connectionProblem`, so they cannot
 * disagree; this only words the page's notice from the same verdict.
 */

import type {
  AgentConnectionView,
  ConnectionCheckEvidence,
} from '@kontourai/station-contracts/tool';
import { joinNames } from '../../utils/joinNames';
import type { ConnectionProblem } from '../connections-hub/connection-problems';
import type { ProviderConnection } from '../provider-settings/types';

/** Something that picks this provider: Station's chats, an engine, an agent, or Knowledge. */
export interface ProviderUse {
  key: string;
  kind: 'station' | 'engine' | 'agent' | 'knowledge';
  name: string;
  /** The engine's type, for its icon. */
  slug?: string;
  /** What it uses: "Connects through this provider", or the model it picked. */
  detail: string;
}

/**
 * Station's own chats lead, because every provider Station keeps feeds the
 * model picker. Then the engines routed through the provider, the agents that
 * picked one of its models, and Knowledge search when it is the search model.
 * Which chats and automations picked a model is not recorded anywhere Station
 * can read, so the chats row names no count.
 */
export function providerUses(input: {
  provider: Pick<ProviderConnection, 'id' | 'config'>;
  engines: readonly AgentConnectionView[];
  agents: ReadonlyArray<{
    slug?: string;
    name?: string;
    execution?: {
      modelConnectionId?: string | null;
      modelId?: string | null;
    };
  }>;
  searchesWithIt: boolean;
}): ProviderUse[] {
  const listed = Array.isArray(input.provider.config.modelOptions)
    ? (input.provider.config.modelOptions as Array<{
        id: string;
        name?: string;
      }>)
    : [];
  /** The model as a person reads it: the name the provider lists, else its id. */
  const modelName = (id: string) =>
    listed.find((model) => model.id === id)?.name?.trim() || id;
  const uses: ProviderUse[] = [
    {
      key: 'station',
      kind: 'station',
      name: 'Station chats',
      detail: 'Any chat or automation that picks one of its models',
    },
    ...input.engines
      .filter(
        (engine) =>
          engine.enabled &&
          engine.config.proxyConnectionId === input.provider.id,
      )
      .map((engine) => ({
        key: `engine:${engine.id}`,
        kind: 'engine' as const,
        name: engine.name,
        slug: engine.type,
        detail: 'Connects through this provider',
      })),
  ];
  for (const agent of input.agents) {
    if (agent.execution?.modelConnectionId !== input.provider.id) continue;
    const name = agent.name ?? agent.slug;
    if (!name) continue;
    uses.push({
      key: `agent:${agent.slug ?? name}`,
      kind: 'agent',
      name,
      detail: agent.execution.modelId
        ? `Picked ${modelName(agent.execution.modelId)}`
        : 'Picked this provider',
    });
  }
  if (input.searchesWithIt)
    uses.push({
      key: 'knowledge',
      kind: 'knowledge',
      name: 'Knowledge search',
      detail: 'Searches your files with it',
    });
  return uses;
}

/**
 * "Claude Code and 2 agents": the named uses, by kind, in a clause. Station's
 * chats are left out because the sentence around the clause names them.
 */
function usesClause(uses: readonly ProviderUse[]): string {
  const engines = uses.filter((use) => use.kind === 'engine');
  const agents = uses.filter((use) => use.kind === 'agent');
  return joinNames([
    ...engines.map((use) => use.name),
    ...(agents.length === 1
      ? [`the agent ${agents[0].name}`]
      : agents.length > 1
        ? [`${agents.length} agents`]
        : []),
    ...uses.filter((use) => use.kind === 'knowledge').map((use) => use.name),
  ]);
}

/** Whether this provider's key is something a person pastes in. */
export function takesPastedKey(
  provider: Pick<ProviderConnection, 'type' | 'config'>,
): boolean {
  if (provider.type === 'bedrock')
    return provider.config.authMode === 'api-key';
  return (
    provider.type === 'openai-compat' ||
    provider.type === 'anthropic' ||
    provider.type === 'google'
  );
}

export interface ProviderAttention {
  /** One line naming the failure. */
  title: string;
  /** The reason and what it stops, in plain words. */
  body: string;
  /** A new key is the fix, so the page asks for one inline. */
  askForKey: boolean;
}

/** The time of a check, "10:42", in the reader's own format. */
function checkTime(checkedAt: string | undefined): string | undefined {
  const at = checkedAt ? Date.parse(checkedAt) : Number.NaN;
  return Number.isFinite(at)
    ? new Date(at).toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      })
    : undefined;
}

/**
 * The notice for a provider that raises a problem, or null when it raises
 * none. A refused key names itself and asks for a new one; a provider Station
 * cannot reach says so, and a new key would not help it; anything else
 * carries the words the Customize page already uses for it.
 */
export function providerAttention(input: {
  provider: ProviderConnection;
  problem: ConnectionProblem | null;
  check: ConnectionCheckEvidence | undefined;
  uses: readonly ProviderUse[];
}): ProviderAttention | null {
  const { provider, problem, check, uses } = input;
  if (!problem) return null;
  const refused = check?.status === 'failed';
  const keyed = takesPastedKey(provider);
  const missingKey = !keyed
    ? false
    : problem.fix.label === 'Update key' ||
      /needs an API key$/.test(problem.words);
  const askForKey = keyed && (refused || missingKey);
  const until = askForKey
    ? 'a new key works'
    : check?.status === 'unreachable'
      ? 'Station can reach it'
      : 'it works';
  const named = usesClause(uses);
  const impact = named
    ? `${named.charAt(0).toUpperCase()}${named.slice(1)} will fail until ${until}, and so will any chat that picks one of its models. Other providers keep working.`
    : `Any chat that picks one of its models will fail until ${until}. Other providers keep working.`;
  const time = checkTime(check?.checkedAt);
  const title =
    refused && keyed
      ? `${provider.name} rejected the key`
      : `${problem.words.charAt(0).toUpperCase()}${problem.words.slice(1)}`;
  const what =
    refused && keyed
      ? `The last check${time ? ` at ${time}` : ''} was refused.`
      : check?.status === 'unreachable'
        ? `Station could not reach it${time ? ` at ${time}` : ''}. Check that it is running and that its address is right, then choose Retry check.`
        : missingKey
          ? 'It has no key yet.'
          : refused
            ? `The last check${time ? ` at ${time}` : ''} failed.`
            : '';
  return {
    title,
    body: [what, impact].filter(Boolean).join(' '),
    askForKey,
  };
}
