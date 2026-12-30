import { isDetectedEngineApp } from '@kontourai/station-contracts/agent-identity';
import {
  type ConnectionConfig,
  EXECUTION_MODE,
} from '@kontourai/station-contracts/tool';
import { useMemo } from 'react';
import { agentUnavailableReason } from '../components/agent-runnability';
import type { AgentData } from '../contexts/AgentsContext';
import {
  acpAdvertisedModels,
  resolveBindingStatus,
  runtimeCatalogVisibleModels,
} from '../utils/execution';
import {
  profileCompatibilityReason,
  type SelectableModel,
} from '../utils/modelCapabilities';
import { modelRouteFailureLabel } from '../utils/modelRouteFailure';
import {
  connectionMayStart,
  type StillAnswering,
  stillAnswering,
} from '../utils/readiness-wait';

export interface ACPSelectionConnection {
  id: string;
  /**
   * archive#1089: the connection's configured Working Directory. Read by
   * `resolveNewChatWorkspaceHint` so the new-chat picker names the directory
   * the engine will actually be launched in instead of asserting `$HOME`.
   */
  cwd?: string;
  currentModel: string | null;
  configOptions?: Array<{
    category: string;
    currentValue?: string;
    /** ACP select options are { value, name } objects; bare strings tolerated. */
    options?: Array<string | { value: string; name?: string }>;
  }>;
  /** The served model catalog (config option, else the `models` list). */
  advertisedModels?: Array<
    Pick<SelectableModel, 'id' | 'name' | 'catalogRoute'>
  >;
}

/**
 * #3028: an ACP engine's model catalog arrives on the connection's served
 * `advertisedModels` (its model config option, else its `models` list; from
 * an older server, its model config option), a channel neither the runtime
 * catalog nor `agent.modelOptions` carries. Exported pure so the contract — an engine
 * advertising models yields selectable models — is directly testable.
 */
export function acpCatalogModelOptions(
  acpConnections: ACPSelectionConnection[],
  agentConnectionId: string | undefined,
): Array<Pick<SelectableModel, 'id' | 'name' | 'catalogRoute'>> {
  if (!agentConnectionId) return [];
  return acpAdvertisedModels(
    acpConnections.find((acp) => acp.id === agentConnectionId),
  );
}

/**
 * Station's model inventory can retain cached catalogs for connections that
 * are disabled or unhealthy. Only a ready, enabled model connection is a
 * launchable provider; keep this predicate aligned with the active composer.
 */
export function stationEligibleModels(
  modelConnections: ConnectionConfig[],
): SelectableModel[] {
  return modelConnections
    .filter(
      (candidate) =>
        candidate.kind === 'model' && connectionMayStart(candidate),
    )
    .flatMap((candidate) =>
      runtimeCatalogVisibleModels(candidate).map((model) => ({
        ...model,
        providerId: candidate.id,
        providerName: candidate.name,
        providerType: candidate.type,
      })),
    );
}

export function useAgentModelCatalog({
  agents,
  agentConnections,
  modelConnections,
  acpConnections,
}: {
  agents: readonly AgentData[];
  agentConnections: ConnectionConfig[];
  modelConnections: ConnectionConfig[];
  acpConnections: ACPSelectionConnection[];
}) {
  return useMemo(() => {
    const modelConnectionForAgent = (agent: AgentData) => {
      const providerId = agent.execution?.runtimeOptions?.providerId;
      return (
        modelConnections.find((connection) => connection.id === providerId) ??
        agentConnections.find(
          (connection) => connection.id === agent.execution?.agentConnectionId,
        )
      );
    };
    const modelsForAgent = (agent: AgentData): SelectableModel[] => {
      const stationMode =
        agent.execution?.runtimeOptions?.executionMode ===
        EXECUTION_MODE.STATION;
      const connection = modelConnectionForAgent(agent);
      if (stationMode) {
        // A Station-mode Agent may start on every eligible model connection.
        // Preserve each instance identity so duplicate model IDs do not collapse
        // and the shared picker can expose its provider rail.
        return stationEligibleModels(modelConnections);
      }
      const bindingModels = resolveBindingStatus({
        agent,
        runtimeConnection: connection,
      }).visibleModels;
      // #3028: an ACP engine's catalog arrives on the connection's served
      // `advertisedModels` (its model config option, else its #352 `models`
      // list), a channel neither the runtime catalog nor agent.modelOptions
      // carries — OpenCode advertised a full model select while this picker
      // rendered no affordance at all.
      const acpModelOptions = acpCatalogModelOptions(
        acpConnections,
        agent.execution?.agentConnectionId,
      );
      const models = bindingModels.length > 0 ? bindingModels : acpModelOptions;
      const failures = new Map(
        agent.routeFailures?.map(({ model, reason }) => [
          model,
          modelRouteFailureLabel(reason),
        ]),
      );
      return models.map((model) => ({
        ...model,
        routeWarning: failures.get(model.id),
        providerId: connection?.id,
        providerName: connection?.name,
        providerType: connection?.type,
      }));
    };
    /** The other engines' own Agents that can run this one's profile. */
    const alternativesFor = (profile: AgentData) =>
      isDetectedEngineApp(profile)
        ? []
        : agents.filter(
            (binding) =>
              binding.executionDefault &&
              binding.slug !== profile.slug &&
              binding.execution?.agentConnectionId !==
                profile.execution?.agentConnectionId,
          );
    /** Whose models `executionModelsForAgent` may still be missing. */
    const stillAnsweringFor = (profile: AgentData): StillAnswering[] => {
      const connections = [profile, ...alternativesFor(profile)].flatMap(
        (agent) =>
          agent.execution?.runtimeOptions?.executionMode ===
          EXECUTION_MODE.STATION
            ? modelConnections
            : (modelConnectionForAgent(agent) ?? []),
      );
      return stillAnswering([...new Set(connections)]);
    };
    const executionModelsForAgent = (profile: AgentData): SelectableModel[] => {
      const describe = (
        binding: AgentData,
        override: boolean,
      ): SelectableModel[] => {
        const connection = agentConnections.find(
          (entry) => entry.id === binding.execution?.agentConnectionId,
        );
        const stationEngine = !binding.execution?.agentConnectionId;
        const ready =
          stationEngine ||
          Boolean(binding.readiness) ||
          (connection && connectionMayStart(connection));
        const incompatibility = override
          ? profileCompatibilityReason(
              profile.profileCapabilities,
              binding.unsupportedProfileCapabilities,
            )
          : undefined;
        const unavailableReason =
          profile.available === false
            ? (agentUnavailableReason(profile) ?? 'This agent needs setup.')
            : incompatibility
              ? incompatibility
              : override && stationEngine
                ? 'This Station engine cannot apply an external Agent profile as an override.'
                : !ready
                  ? 'Engine connection is not ready.'
                  : undefined;
        return modelsForAgent(binding).map((model) => ({
          ...model,
          ...(override
            ? {
                executionAgentId: binding.slug,
                expectedDefinitionFingerprint: profile.definitionFingerprint,
              }
            : {}),
          engineId: binding.engineId,
          engineName:
            binding.engineDisplayName ?? connection?.name ?? 'Station',
          available: unavailableReason ? false : model.available,
          unavailableReason: unavailableReason ?? model.unavailableReason,
        }));
      };
      return [
        ...describe(profile, false),
        ...alternativesFor(profile).flatMap((binding) =>
          describe(binding, true),
        ),
      ];
    };

    return {
      modelConnectionForAgent,
      modelsForAgent,
      executionModelsForAgent,
      stillAnsweringFor,
    };
  }, [agents, agentConnections, modelConnections, acpConnections]);
}

export interface AgentModelEntry {
  slug: string;
  name: string;
  engineId?: string;
  icon?: string;
  iconUrl?: string;
  engineDefault?: boolean;
  provenance?: AgentData['provenance'];
  available?: boolean;
  unavailableReason?: string;
  unavailableFix?: AgentData['unavailableFix'];
  enable?: AgentData['enable'];
  engineDisplayName?: string;
  models: readonly SelectableModel[];
  /** Whose models may still be missing here. */
  stillAnswering?: readonly StillAnswering[];
}
