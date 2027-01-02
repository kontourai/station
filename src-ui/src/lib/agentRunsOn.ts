import type { EngineAccounts } from '@kontourai/station-contracts/engine-accounts';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  classifyManagedModelBinding,
  managedModelPreference,
} from '@kontourai/station-contracts/managed-model-binding';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import type { AgentData } from '../contexts/AgentsContext';
import { connectionEngineId } from '../utils/execution';
import { modelDisplayLabel } from '../utils/modelCapabilities';
import { subscriptionName } from '../views/providers/provider-rows';

type RunsOnAgent = Pick<
  AgentData,
  | 'execution'
  | 'engineDisplayName'
  | 'connectionName'
  | 'engineId'
  | 'model'
  | 'modelOptions'
>;

export function agentRunsOn(
  agent: RunsOnAgent,
  engines: readonly ConnectionConfig[] = [],
  providers?: readonly ConnectionConfig[],
  defaults?: {
    providerId?: string;
    model?: string;
    accounts?: EngineAccounts;
  },
) {
  const connectionId = agent.execution?.agentConnectionId;
  const connection = engines.find((item) => item.id === connectionId);
  const engineId = connection
    ? (connectionEngineId(connection) ?? agent.engineId ?? connection.type)
    : (agent.engineId ??
      (!connectionId || connectionId === 'station' ? 'station' : undefined));
  const engine =
    connection?.name ??
    agent.engineDisplayName ??
    agent.connectionName ??
    (engineId ? engineDisplayLabel(engineId) : undefined) ??
    'Engine unavailable';
  const managedBinding =
    engineId === 'station'
      ? classifyManagedModelBinding({
          declaredConnectionId: agent.execution?.modelConnectionId,
          appDefaultConnectionId: defaults?.providerId,
          connections: providers ?? [],
        })
      : undefined;
  const providerId =
    managedBinding?.kind === 'resolved'
      ? managedBinding.connectionId
      : connection?.config.proxyConnectionId;
  const providerConnection = providers?.find((item) => item.id === providerId);
  const subscription =
    !providerId &&
    (engineId === 'claude' || engineId === 'codex' || engineId === 'muse');
  const provider =
    providerConnection?.name ??
    (subscription ? subscriptionName(engineId) : undefined);
  const accounts = subscription ? defaults?.accounts : undefined;
  const accountRef =
    agent.execution?.credentialProfileRef ?? accounts?.activeProfileRef;
  const account =
    accounts && accounts.accounts.length > 1
      ? accounts.accounts.find((item) => item.ref === accountRef)?.label
      : undefined;
  const modelSelection = resolveEngineCapabilityMatrix(
    connectionId ?? engineId,
    connection,
  ).modelSelection;
  const modelId =
    engineId === 'station'
      ? managedBinding?.kind === 'resolved' ||
        (providers === undefined && defaults === undefined)
        ? managedModelPreference(
            agent.execution?.modelId,
            agent.model,
            providerConnection?.config.defaultModel,
            defaults?.model,
          )
        : undefined
      : engineId && modelSelection.state !== 'unsupported'
        ? agent.execution?.modelId?.trim() || undefined
        : undefined;
  const model = modelId
    ? modelDisplayLabel(modelId, agent.modelOptions ?? [])
    : undefined;

  return {
    engine,
    engineId,
    provider,
    providerId: providerConnection?.id,
    account,
    model,
    modelId,
    text: [engine, provider, account, model].filter(Boolean).join(' · '),
  };
}
