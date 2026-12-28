import type { StartAgentChip } from '../components/chat-start/StartComposer';
import { withProjectRunLocations } from '../components/modals/new-chat-modal-utils';
import { useAgents } from '../contexts/AgentsContext';
import {
  useScopedProjectRunLocationsQuery,
  useScopedProjectsQuery,
} from '../contexts/ProjectsContext';
import { connectionEngineId } from '../utils/execution';
import { subscriptionName } from '../views/providers/provider-rows';
import { useNewChatSelectionModel } from './useNewChatSelectionModel';

export type ProjectStartDefaults = {
  agent: ReturnType<
    typeof useNewChatSelectionModel
  >['defaultSelection']['agent'];
  engineLabel?: string;
  externalEngine: boolean;
  modelLabel?: string;
  models?: Selection['defaultSelection']['effectiveModel']['selectableModels'];
  providerLabel?: string;
  engineConnectionId?: string;
  approvals: Pick<
    Extract<StartAgentChip, { status: 'ready' }>,
    | 'approvalProjectDefault'
    | 'approvalProjectDefaultUnavailable'
    | 'approvalConnections'
  >;
};

type Selection = ReturnType<typeof useNewChatSelectionModel>;

export function describeProjectChatDefault(
  selection: Selection,
  agent = selection.defaultSelection.agent,
): ProjectStartDefaults {
  const connection = selection.agentConnections.find(
    ({ id }) => id === agent?.execution?.agentConnectionId,
  );
  const proxyId = connection?.config.proxyConnectionId;
  const providerId =
    typeof proxyId === 'string' && proxyId
      ? proxyId
      : (agent?.execution?.runtimeOptions?.providerId ??
        agent?.execution?.modelConnectionId);
  const model =
    agent && agent.slug !== selection.defaultSelection.agent?.slug
      ? selection.defaultEffectiveModelForAgent(agent)
      : selection.defaultSelection.effectiveModel;
  return {
    agent,
    engineLabel: connection?.name,
    models: model.selectableModels,
    modelLabel: model.id ? model.label : undefined,
    providerLabel: providerId
      ? selection.modelConnections.find(({ id }) => id === providerId)?.name
      : connection
        ? subscriptionName(connection.type)
        : undefined,
    engineConnectionId: connection?.id,
    externalEngine:
      !!connection && connectionEngineId(connection) !== 'station',
    approvals: {
      approvalProjectDefault:
        selection.projectChatDefaults?.approvalMode.resolved,
      approvalProjectDefaultUnavailable:
        selection.projectChatDefaultsUnavailable,
      approvalConnections: selection.acpConnections,
    },
  };
}

export function useResolvedProjectChatDefault(
  slug: string,
  agentSlug?: string,
) {
  const agents = useAgents();
  const projects = useScopedProjectsQuery().data;
  const locations = useScopedProjectRunLocationsQuery().data;
  const selection = useNewChatSelectionModel({
    agents,
    projects: withProjectRunLocations(projects ?? [], locations),
    selectedContext: slug,
    revalidateSelection: true,
  });
  const agent = agents.find(({ slug }) => slug === agentSlug);
  return { ...describeProjectChatDefault(selection, agent), selection };
}
