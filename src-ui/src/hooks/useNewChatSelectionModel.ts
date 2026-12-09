import {
  type AgentId,
  type EngineConnectionId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { projectLastUsedModelFor } from '@kontourai/station-contracts/project-chat-defaults';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import {
  useACPConnectionsQuery,
  useAgentsQuery,
  useModelPickerCatalogQuery,
  useProjectLayoutQuery,
} from '@kontourai/station-sdk';
import type { RefetchOptions } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { agentRunnability } from '../components/agent-runnability';
import {
  buildNewChatModalViewModel,
  buildNewChatModelOverrideKey,
  GLOBAL_CONTEXT,
  getRecentAgentSlugsForContext,
  newChatDefaultRow,
  newChatLastChosenModel,
  newChatProjectDefaultModel,
  resolveNewChatDefaultSelection,
} from '../components/modals/new-chat-modal-utils';
import { activeChatsStore } from '../contexts/ActiveChatsContext';
import type { AgentData } from '../contexts/AgentsContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { useConfig } from '../contexts/ConfigContext';
import { useNavigation } from '../contexts/NavigationContext';
import {
  type ProjectMetadata,
  useScopedProjectChatDefaultsQuery,
  useScopedProjectQuery,
  useScopedProjectsQuery,
} from '../contexts/ProjectsContext';
import {
  acpAdvertisedModels,
  defaultManagedRuntimeConnection,
  guaranteeConcreteModel,
  resolveBindingStatus,
  resolveEffectiveModel,
  resolveGlobalProviderManagedExecution,
  resolveProjectProviderManagedExecution,
  runtimeCatalogVisibleModels,
  supportsProviderManagedBinding,
} from '../utils/execution';
import type {
  NewChatModelChoice,
  SelectableModel,
} from '../utils/modelCapabilities';
import { profileCompatibilityReason } from '../utils/modelCapabilities';
import { useLastChosenModelMap } from './lastChosenModel';
import { useRecordNewChatDefault } from './useRecordNewChatDefault';

const EMPTY_CONNECTIONS: never[] = [];

/**
 * The engine binding a provider-managed row should carry: the Agent's own, or
 * the loaded managed-runtime connection's — and NOTHING when neither exists.
 *
 * It used to fall back to `engineConnectionId('station')` (archive#3662). That
 * id can never name an engine connection — the registry throws
 * `ReservedStationIdentityError` for one — so the fallback minted, on the
 * client, exactly the impossible binding the seed used to persist: the
 * picker's own dispatch check (`canAgentStartChat`) then looked it up, found
 * nothing, and refused the row it had just rewritten. Absent is the honest
 * answer and the one every other seam already reads as Station's own engine.
 */
export function resolveProviderManagedAgentConnectionId(
  existing: EngineConnectionId | undefined,
  managedRuntimeId: string | undefined,
): EngineConnectionId | undefined {
  if (existing) return existing;
  return managedRuntimeId ? engineConnectionId(managedRuntimeId) : undefined;
}

import { getRecentAgentSlugs, useContextAgent } from './useRecentAgents';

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
 * Keep the new-chat picker converging while the server calls its own agents
 * read reconciling. The enriched list serves its last stable snapshot during
 * post-write reconciliation, and this surface fetches once per mount with a
 * multi-minute cache: without a refresh, a just-created agent can miss the
 * picker for the whole cache lifetime even though the server converges
 * seconds later. Each reconciling response re-arms exactly one delayed
 * refetch; a stable read (or unmount) stops the loop, so a wedged server
 * costs one lightweight read per second only while the picker is open.
 */
export function useReconcilingCatalogRefresh(
  catalogState: string | undefined,
  data: unknown,
  refetch: (options?: RefetchOptions) => void,
  delayMs = 1000,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: `data` is an identity trigger, not a read — each reconciling response must re-arm exactly one delayed refetch or polling stops after the first fire.
  useEffect(() => {
    if (catalogState !== 'reconciling') return;
    const timer = setTimeout(() => refetch({ cancelRefetch: false }), delayMs);
    return () => clearTimeout(timer);
  }, [catalogState, data, refetch, delayMs]);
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
        candidate.kind === 'model' &&
        candidate.enabled &&
        candidate.status === 'ready',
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

export function useNewChatSelectionModel({
  agents,
  projects,
  selectedContext,
  contextSearch = '',
  agentSearch = '',
  revalidateSelection = false,
}: {
  agents: AgentData[];
  projects: ProjectMetadata[];
  selectedContext: string;
  contextSearch?: string;
  agentSearch?: string;
  revalidateSelection?: boolean;
}) {
  const { selectedProject: activeLayoutProject, selectedProjectLayout } =
    useNavigation((state) => ({
      selectedProject: state.selectedProject,
      selectedProjectLayout: state.selectedProjectLayout,
    }));
  const appConfig = useConfig();
  const { namespace } = useAuthorityPersistence();
  const agentCatalog = useAgentsQuery();
  useReconcilingCatalogRefresh(
    agentCatalog.catalogState,
    agentCatalog.dataUpdatedAt,
    agentCatalog.refetch,
  );
  const projectCatalog = useScopedProjectsQuery();
  const qualifiedAgents = useMemo(
    () =>
      revalidateSelection
        ? agents.flatMap((agent) => {
            const current = agentCatalog.data?.find(
              (candidate) => candidate.slug === agent.slug,
            );
            return current ? [current] : [];
          })
        : agents,
    [agents, agentCatalog.data, revalidateSelection],
  );
  const qualifiedProjects = useMemo(
    () =>
      revalidateSelection
        ? projects.flatMap((project) => {
            const current = (
              projectCatalog.data as ProjectMetadata[] | undefined
            )?.find((candidate) => candidate.slug === project.slug);
            if (!current) return [];
            // `runsAt` comes from the separate run-locations read (#3391),
            // never from the catalogue, so the fresh record keeps it.
            return [
              project.runsAt ? { ...current, runsAt: project.runsAt } : current,
            ];
          })
        : projects,
    [projects, projectCatalog.data, revalidateSelection],
  );
  const { data: layout } = useProjectLayoutQuery(
    activeLayoutProject || '',
    selectedProjectLayout || '',
    { enabled: !!activeLayoutProject && !!selectedProjectLayout },
  );
  // Same credential-free catalog Home and Chat already persist to IndexedDB.
  // Raw `connections` queries stay out of persistence because `config` can
  // hold credentials; using them here left New Chat empty on relaunch until
  // the network returned.
  const {
    data: pickerCatalog,
    isLoading: catalogLoading,
    isFetching: catalogFetching,
    error: catalogError,
    refetch: refetchPickerCatalog,
  } = useModelPickerCatalogQuery();
  const agentConnections = pickerCatalog?.agentConnections ?? EMPTY_CONNECTIONS;
  const modelConnections = pickerCatalog?.modelConnections ?? EMPTY_CONNECTIONS;
  const runtimeLoading = catalogLoading;
  const modelsLoading = catalogLoading;
  const runtimeFetching = catalogFetching;
  const modelsFetching = catalogFetching;
  const runtimeError = catalogError;
  const modelsError = catalogError;
  const refetchAgentConnections = refetchPickerCatalog;
  const refetchModelConnections = refetchPickerCatalog;
  const {
    data: acpConnections = [],
    refetch: refreshACPConnections,
    isFetching: acpFetching,
    error: acpError,
  } = useACPConnectionsQuery() as {
    data?: ACPSelectionConnection[];
    isFetching?: boolean;
    error?: unknown;
    refetch: (options?: { throwOnError?: boolean }) => Promise<unknown>;
  };
  const selectedProjectSlug =
    selectedContext !== GLOBAL_CONTEXT ? selectedContext : null;
  const selectedProjectQuery = useScopedProjectQuery(
    selectedProjectSlug ?? '',
    {
      enabled: !!selectedProjectSlug,
    },
  );
  const { data: selectedProjectConfig } = selectedProjectQuery as {
    data?: {
      agents?: AgentId[];
      defaultProviderId?: string;
      defaultModel?: string;
      defaultAgent?: AgentId;
    };
  };

  // What `last-used` would preselect in this Project, recorded server-side
  // by each successful chat start (`project-chat-defaults.ts`).
  const projectChatDefaultsQuery =
    useScopedProjectChatDefaultsQuery(selectedProjectSlug);
  const { refetch: refetchProjectChatDefaults } = projectChatDefaultsQuery;
  const noCommit = projectChatDefaultsQuery.data?.worktreeBase === 'no-commits';
  useEffect(() => {
    if (!selectedProjectSlug || !noCommit) return;
    const recheck = () => {
      if (document.visibilityState === 'visible')
        void refetchProjectChatDefaults({ cancelRefetch: false });
    };
    const interval = window.setInterval(recheck, 2_000);
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [noCommit, refetchProjectChatDefaults, selectedProjectSlug]);
  // `null`: this Station applies no Project layer here (an older Station, or
  // one that does not compose it); `undefined`: no answer yet.
  const projectChatDefaults = projectChatDefaultsQuery.data ?? undefined;
  const globalProviderManagedExecution = useMemo(
    () => resolveGlobalProviderManagedExecution(appConfig, modelConnections),
    [appConfig, modelConnections],
  );
  const providerManagedExecution = useMemo(
    () =>
      selectedProjectSlug
        ? (resolveProjectProviderManagedExecution(
            selectedProjectConfig,
            modelConnections,
          ) ?? globalProviderManagedExecution)
        : globalProviderManagedExecution,
    [
      globalProviderManagedExecution,
      modelConnections,
      selectedProjectConfig,
      selectedProjectSlug,
    ],
  );
  const managedRuntime = useMemo(
    () => defaultManagedRuntimeConnection(agentConnections),
    [agentConnections],
  );
  const modalAgents = useMemo(() => {
    if (!providerManagedExecution) return qualifiedAgents;
    return qualifiedAgents.map((agent) =>
      supportsProviderManagedBinding(agent, agentConnections)
        ? {
            ...agent,
            execution: {
              agentConnectionId: resolveProviderManagedAgentConnectionId(
                agent.execution?.agentConnectionId,
                managedRuntime?.id,
              ),
              modelId: agent.execution?.modelId ?? null,
              runtimeOptions: {
                ...(agent.execution?.runtimeOptions ?? {}),
                executionMode: EXECUTION_MODE.STATION,
                executionScope: providerManagedExecution.executionScope,
                providerId: providerManagedExecution.providerId,
                providerKind: providerManagedExecution.provider,
                displayModel: providerManagedExecution.model,
              },
            },
            model: providerManagedExecution.model,
          }
        : agent,
    );
  }, [
    qualifiedAgents,
    agentConnections,
    managedRuntime?.id,
    providerManagedExecution,
  ]);
  const providerManagedAgentSlugs = useMemo(
    () =>
      providerManagedExecution
        ? modalAgents
            .filter(
              (agent) =>
                agent.execution?.runtimeOptions?.executionMode ===
                EXECUTION_MODE.STATION,
            )
            .map((agent) => agent.slug)
        : [],
    [modalAgents, providerManagedExecution],
  );

  // Read live: a surface that stays mounted (Home) must see a model chosen
  // in a docked chat meanwhile. The pure resolver/view-model functions stay
  // localStorage-free.
  const lastChosenModelByBinding = useLastChosenModelMap();
  const activeChatsSnapshot = activeChatsStore.getSnapshot();
  // Live, like the Model memory above: a choice remembered on one surface
  // re-derives the other surface's default Agent.
  const rememberedAgentSlug = useContextAgent(namespace, selectedContext);
  const viewModel = useMemo(
    () =>
      buildNewChatModalViewModel({
        agents: modalAgents,
        projects: qualifiedProjects,
        agentConnections,
        selectedContext,
        contextSearch,
        agentSearch,
        selectedProjectAgentFilter: selectedProjectConfig?.agents,
        layoutAvailableAgents: layout?.availableAgents || [],
        layoutName: layout?.name,
        layoutIcon: layout?.icon,
        providerManagedAgentSlugs,
        recentSlugs: getRecentAgentSlugsForContext(
          activeChatsSnapshot,
          selectedContext,
          getRecentAgentSlugs(),
        ),
      }),
    [
      activeChatsSnapshot,
      agentConnections,
      agentSearch,
      contextSearch,
      layout?.availableAgents,
      layout?.icon,
      layout?.name,
      modalAgents,
      qualifiedProjects,
      providerManagedAgentSlugs,
      selectedContext,
      selectedProjectConfig?.agents,
    ],
  );
  // The Station's default for new chats (#5401), recorded once from the
  // fixed order and read after every closer default below.
  const storedNewChatDefaultSlug = appConfig?.newChatDefault?.agent;
  useRecordNewChatDefault({
    stored: appConfig ? appConfig.newChatDefault : null,
    agents: modalAgents,
    agentConnections,
    settled:
      !!pickerCatalog &&
      !catalogFetching &&
      !!agentCatalog.data &&
      !agentCatalog.isFetching &&
      agentCatalog.catalogState !== 'reconciling',
  });
  const listedAgents = viewModel.scopedAgents ?? viewModel.flatList;
  // The stored default as the row the menu shows: an engine's alias row
  // that another of that engine's own Agents stands in for resolves to it,
  // for the selection and the tag alike.
  const newChatDefaultSlug = newChatDefaultRow(
    listedAgents,
    storedNewChatDefaultSlug,
  );
  const defaultSelection = resolveNewChatDefaultSelection({
    flatList: viewModel.flatList,
    listedAgents,
    agentConnections,
    modelConnections,
    acpConnections,
    projectDefaultModel: selectedProjectConfig?.defaultModel,
    projectChatDefaults: selectedProjectSlug ? projectChatDefaults : undefined,
    preferredAgentSlug: firstStartableAgentSlug(
      listedAgents,
      [
        rememberedAgentSlug,
        ...getRecentAgentSlugsForContext(
          activeChatsSnapshot,
          selectedContext,
          [],
        ),
        selectedProjectConfig?.defaultAgent,
        layout?.defaultAgent,
      ],
      newChatDefaultSlug,
    ),

    lastChosenModelByBinding,
  });
  const [modelChoices, setModelChoices] = useState<
    Record<string, NewChatModelChoice>
  >({});
  // Keep only the stable identity in state. Provider-managed execution can be
  // projected onto modalAgents after a model catalog resolves; retaining the
  // clicked Agent object would leave an open picker on the pre-projection
  // binding until it is closed and reopened.
  const [modelPickerAgentSlug, setModelPickerAgentSlug] = useState<
    AgentData['slug'] | null
  >(null);
  const modelPickerAgent = useMemo(
    () =>
      modalAgents.find((agent) => agent.slug === modelPickerAgentSlug) ?? null,
    [modalAgents, modelPickerAgentSlug],
  );
  const setModelPickerAgent = useCallback((agent: AgentData | null) => {
    setModelPickerAgentSlug(agent?.slug ?? null);
  }, []);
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
      agent.execution?.runtimeOptions?.executionMode === EXECUTION_MODE.STATION;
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
    return models.map((model) => ({
      ...model,
      providerId: connection?.id,
      providerName: connection?.name,
      providerType: connection?.type,
    }));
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
        stationEngine || (connection?.enabled && connection.status === 'ready');
      const incompatibility = override
        ? profileCompatibilityReason(
            profile.profileCapabilities,
            binding.unsupportedProfileCapabilities,
          )
        : undefined;
      const unavailableReason =
        profile.available === false
          ? (profile.unavailableReason ?? 'This Agent is not ready.')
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
        engineName: binding.engineDisplayName ?? connection?.name ?? 'Station',
        available: unavailableReason ? false : model.available,
        unavailableReason: unavailableReason ?? model.unavailableReason,
      }));
    };
    const defaults = describe(profile, false);
    const boundConnection = profile.execution?.agentConnectionId;
    const alternatives = modalAgents.filter(
      (binding) =>
        binding.executionDefault &&
        binding.slug !== profile.slug &&
        binding.execution?.agentConnectionId !== boundConnection,
    );
    return [
      ...defaults,
      ...alternatives.flatMap((binding) => describe(binding, true)),
    ];
  };

  const modelChoiceKey = (agent: AgentData) =>
    buildNewChatModelOverrideKey(agent, selectedContext);
  const defaultEffectiveModelForAgent = (agent: AgentData) => {
    const runtimeConnection = agentConnections.find(
      (connection) => connection.id === agent.execution?.agentConnectionId,
    );
    const acpConnection = acpConnections.find(
      (connection) => connection.id === runtimeConnection?.id,
    );
    return {
      ...guaranteeConcreteModel(
        resolveEffectiveModel({
          agent,
          runtimeConnection: modelConnectionForAgent(agent),
          runtimeCurrentModel: acpConnection?.currentModel,
          runtimeCurrentMode: acpConnection?.configOptions?.find(
            (option) => option.category === 'mode',
          )?.currentValue,
          advertisedModels: acpAdvertisedModels(acpConnection),
          projectDefaultModel: newChatProjectDefaultModel(
            agent,
            selectedProjectConfig?.defaultModel,
          ),
          projectLastUsedModel: selectedProjectSlug
            ? projectLastUsedModelFor(projectChatDefaults, agent.slug)?.modelId
            : undefined,
          newChat: true,
          lastChosenModel: newChatLastChosenModel(
            agent,
            lastChosenModelByBinding,
          ),
        }),
      ),
      // The default model resolves against this binding. Keep that exact
      // provider instance with the model so an earlier inventory entry with a
      // duplicate model id cannot supply the wrong capability controls.
      providerId: modelConnectionForAgent(agent)?.id,
    };
  };

  const setupError =
    runtimeError ??
    modelsError ??
    acpError ??
    agentCatalog.error ??
    projectCatalog.error ??
    selectedProjectQuery.error;
  const setupFetching = Boolean(
    runtimeFetching ||
      modelsFetching ||
      acpFetching ||
      agentCatalog.isFetching ||
      projectCatalog.isFetching ||
      selectedProjectQuery.isFetching ||
      agentCatalog.catalogState === 'reconciling',
  );
  const refreshSetup = async () => {
    const options = { throwOnError: true };
    const projectsRead = projectCatalog.refetch(options);
    const selectedProjectRead = projectsRead.then((result) => {
      // The authorized list proves absence before a detail request is needed.
      // Avoid retrying a known missing/revoked Project; keep its selection for
      // explicit replacement instead of interpreting it as another Project.
      const exists = (result.data as ProjectMetadata[] | undefined)?.some(
        (project) => project.slug === selectedProjectSlug,
      );
      return selectedProjectSlug && exists
        ? selectedProjectQuery.refetch(options)
        : undefined;
    });
    const outcomes = await Promise.allSettled([
      refetchAgentConnections(options),
      refetchModelConnections(options),
      refreshACPConnections(options),
      agentCatalog.refetch(options),
      projectsRead,
      selectedProjectRead,
    ]);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') throw outcome.reason;
      const result = outcome.value;
      if (
        result &&
        typeof result === 'object' &&
        'isError' in result &&
        result.isError
      ) {
        throw 'error' in result
          ? result.error
          : new Error('Chat setup could not be verified.');
      }
    }
  };
  return {
    viewModel,
    defaultSelection,
    /** The Agent the Station's default for new chats names, if one is recorded. */
    newChatDefaultSlug,
    agentConnections,
    modelConnections,
    acpConnections,
    refreshACPConnections,
    selectedProjectConfig,
    /** The selected Project's new-chat defaults; absent for No project. */
    projectChatDefaults: selectedProjectSlug ? projectChatDefaults : undefined,
    /** A Project is selected and its new-chat defaults could not be read. */
    projectChatDefaultsUnavailable:
      !!selectedProjectSlug && projectChatDefaultsQuery.data === undefined,
    runtimeLoading,
    modelsLoading,
    runtimeFetching,
    modelsFetching,
    setupFetching,
    projectCatalogResolved:
      projectCatalog.isSuccess && !projectCatalog.isFetching,
    /**
     * True once `defaultSelection` reflects `selectedContext`: always for the
     * global context, and for a project only after its detail (default
     * Model, default Agent, Agents filter) and its new-chat defaults have
     * answered (a failed read counts: the Project's fixed chain then
     * applies). Until then the default
     * selection is the global one, which a project chat would not use.
     */
    selectedContextResolved:
      !selectedProjectSlug ||
      (selectedProjectQuery.isSuccess && !projectChatDefaultsQuery.isPending),
    setupError,
    refreshSetup,
    // archive#771: both flow into a single `flatList.length === 0` gate in
    // `NewChatModal` that previously only checked `runtimeLoading ||
    // modelsLoading` — a settled error rendered as "Nothing to chat with
    // yet" (a fabricated negative fact), never as a read failure.
    runtimeError,
    modelsError,
    refetchAgentConnections,
    refetchModelConnections,
    lastChosenModelByBinding,
    modelChoices,
    setModelChoices,
    modelPickerAgent,
    setModelPickerAgent,
    modelsForAgent,
    executionModelsForAgent,
    modelChoiceKey,
    defaultEffectiveModelForAgent,
  };
}

/**
 * The new chat's preferred Agent: the first of the remembered, recent and
 * configured Agents that can start, then the Station's default for new chats
 * if it can start. One that needs setup is passed over, so a stale memory
 * never outranks a working default. When none can start, the first one named
 * is kept, so a missing Agent is still reported as missing; the Station's
 * default never is: a stale record is passed over everywhere, and the fixed
 * order (or quick-start preparation) takes it from there.
 */
export function firstStartableAgentSlug(
  agents: readonly AgentData[],
  candidates: readonly (string | undefined)[],
  stationDefault?: string,
): string | undefined {
  const named = candidates.filter((slug): slug is string => Boolean(slug));
  const startable = (slug: string) => {
    const agent = agents.find((candidate) => candidate.slug === slug);
    return agent !== undefined && agentRunnability(agent).runnable;
  };
  return (
    named.find(startable) ??
    (stationDefault && startable(stationDefault) ? stationDefault : named[0])
  );
}
