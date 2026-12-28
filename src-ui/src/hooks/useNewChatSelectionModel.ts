import {
  type AgentId,
  type EngineConnectionId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { projectLastUsedModelFor } from '@kontourai/station-contracts/project-chat-defaults';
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
import { projectAgentScopeAllows } from '../components/agent-selection-policy';
import type { SettledAgent } from '../components/chat-start/start-agent-problem';
import {
  agentIsUpdating,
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
  resolveEffectiveModel,
  resolveGlobalProviderManagedExecution,
  resolveProjectProviderManagedExecution,
  supportsProviderManagedBinding,
} from '../utils/execution';
import type { NewChatModelChoice } from '../utils/modelCapabilities';
import { useLastChosenModelMap } from './lastChosenModel';
import {
  type ACPSelectionConnection,
  useAgentModelCatalog,
} from './useAgentModelCatalog';

export type { ACPSelectionConnection } from './useAgentModelCatalog';

export {
  acpCatalogModelOptions,
  stationEligibleModels,
} from './useAgentModelCatalog';

import { useStationReachable } from './useOwnFailure';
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
import { useIsStationMember } from './useStationPolicyReadOnly';

/**
 * Keep a surface that reads agents (the new-chat picker, a schedule, an
 * Agent's page) converging while the server calls its own agents read
 * reconciling. The enriched list serves its last stable snapshot during
 * post-write reconciliation, and this surface fetches once per mount with a
 * multi-minute cache: without a refresh, a just-created agent can miss the
 * surface for the whole cache lifetime even though the server converges
 * seconds later. Each reconciling response re-arms exactly one delayed
 * refetch; a stable read (or unmount) stops the loop, so a wedged server
 * costs one lightweight read per second only while that surface is open.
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
  const { namespace, status } = useAuthorityPersistence();
  const reachable = useStationReachable();
  const member = useIsStationMember();
  const agentCatalog = useAgentsQuery();
  // A restored list or the last answer before a disconnect can show a known
  // Agent, but can't establish that one is gone. Wait for the next answer.
  const [lastOfflineRead, setLastOfflineRead] = useState(
    performance.timeOrigin,
  );
  useEffect(() => {
    if (!reachable && agentCatalog.dataUpdatedAt > lastOfflineRead)
      setLastOfflineRead(agentCatalog.dataUpdatedAt);
  }, [reachable, agentCatalog.dataUpdatedAt, lastOfflineRead]);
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
  const picker = useModelPickerCatalogQuery({ enabled: !member });
  const acp = useACPConnectionsQuery({ enabled: !member }) as {
    data?: ACPSelectionConnection[];
    isFetching?: boolean;
    error?: unknown;
    refetch: (options?: { throwOnError?: boolean }) => Promise<unknown>;
  };
  // A disabled observer still sees other readers' cached results and errors.
  const pickerCatalog = member ? undefined : picker.data;
  const agentConnections = pickerCatalog?.agentConnections ?? EMPTY_CONNECTIONS;
  const modelConnections = pickerCatalog?.modelConnections ?? EMPTY_CONNECTIONS;
  const acpConnections = member
    ? EMPTY_CONNECTIONS
    : (acp.data ?? EMPTY_CONNECTIONS);
  const catalogLoading = !member && picker.isLoading;
  const catalogFetching = !member && picker.isFetching;
  const catalogError = member ? null : picker.error;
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
  // The Station's default for new chats (#5401), recorded once when a single
  // engine is ready and read after every closer default below.
  const storedNewChatDefaultSlug = appConfig?.newChatDefault?.agent;
  const storedProjectDefaultSlug = selectedProjectSlug
    ? selectedProjectConfig?.defaultAgent
    : undefined;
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
        savedDefaults: [storedProjectDefaultSlug, storedNewChatDefaultSlug],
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
      storedProjectDefaultSlug,
      storedNewChatDefaultSlug,
    ],
  );
  const recordChosen = useRecordNewChatDefault({
    stored: !member && appConfig ? appConfig.newChatDefault : null,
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
  /** Whether chats in this context may use it, also one Station doesn't have. */
  const offers = (agent: Pick<AgentData, 'slug' | 'project'>) =>
    projectAgentScopeAllows(
      selectedProjectSlug ?? undefined,
      selectedProjectConfig?.agents,
      agent,
    );
  // The list leaves out an Agent the Station calls available whose engine takes
  // no chat now. It is here all the same, and can't start.
  const knownAgents = [
    ...listedAgents,
    ...(pickerCatalog ? modalAgents : [])
      .filter(
        (agent) =>
          offers(agent) &&
          !listedAgents.some(({ slug }) => slug === agent.slug),
      )
      .map((agent) => ({
        ...agent,
        available: false,
        unavailableReason: "Its engine isn't ready for chats.",
      })),
  ];
  // What the Project doesn't offer doesn't count in it.
  const offered = (slug: string | undefined) =>
    slug &&
    offers(
      modalAgents.find((agent) => agent.slug === slug) ?? {
        slug: slug as AgentData['slug'],
      },
    )
      ? slug
      : undefined;
  // The stored default as the row the menu shows: an engine's alias row
  // that another of that engine's own Agents stands in for resolves to it,
  // for the selection and the tag alike.
  const newChatDefaultSlug = newChatDefaultRow(
    knownAgents,
    storedNewChatDefaultSlug,
  );
  // What somebody saved as the default, for the Project or the Station. The
  // chat starts on nothing else until a person picks it.
  const projectDefaultSlug = newChatDefaultRow(
    knownAgents,
    storedProjectDefaultSlug,
  );
  const savedDefaults = [projectDefaultSlug, newChatDefaultSlug].map(offered);
  // Station recorded the first engine that was signed in by itself; once that
  // Agent doesn't exist any more, nobody is waiting for it.
  const chosenDefaults = [
    projectDefaultSlug,
    appConfig?.newChatDefault?.reason === 'chosen'
      ? newChatDefaultSlug
      : undefined,
  ].map(offered);
  const lastUsedSlug = offered(
    selectedProjectSlug ? projectChatDefaults?.lastAgent : rememberedAgentSlug,
  );
  // The list may still lack some, or say of each that it is on its way.
  const agentsUpdating =
    agentCatalog.catalogState === 'reconciling' ||
    modalAgents.some(agentIsUpdating);
  const agentsRead =
    agentCatalog.data !== undefined &&
    !agentCatalog.error &&
    !!pickerCatalog &&
    !agentsUpdating;
  const preferredAgentSlug = preferredStartAgentSlug(
    knownAgents,
    selectedProjectSlug
      ? projectAgentOrder({
          projectDefault: offered(projectDefaultSlug),
          lastUsedHere: lastUsedSlug,
          layoutDefault: layout?.defaultAgent,
        })
      : [
          lastUsedSlug,
          ...getRecentAgentSlugsForContext(
            activeChatsSnapshot,
            selectedContext,
            [],
          ),
          layout?.defaultAgent,
        ],
    {
      savedDefaults,
      chosenDefaults,
      lastUsed: lastUsedSlug,
      agentsUpdating: !agentsRead,
    },
  );
  const settledAgent: SettledAgent | undefined =
    preferredAgentSlug === undefined
      ? undefined
      : savedDefaults.includes(preferredAgentSlug)
        ? { slug: preferredAgentSlug, by: 'default' }
        : preferredAgentSlug === lastUsedSlug
          ? { slug: preferredAgentSlug, by: 'last' }
          : undefined;
  const defaultSelection = resolveNewChatDefaultSelection({
    flatList: viewModel.flatList,
    listedAgents: knownAgents,
    agentConnections,
    modelConnections,
    acpConnections,
    projectDefaultModel: selectedProjectConfig?.defaultModel,
    projectChatDefaults: selectedProjectSlug ? projectChatDefaults : undefined,
    preferredAgentSlug,
    keepPreferred: settledAgent !== undefined,
    agentsUpdating: !agentsRead,
    lastChosenModelByBinding,
  });
  // Reading it again takes nothing back, so nothing flickers meanwhile.
  const agentsConfirmed =
    agentsRead &&
    reachable &&
    status === 'verified' &&
    agentCatalog.isSuccess &&
    !agentCatalog.isPlaceholderData &&
    agentCatalog.dataUpdatedAt > lastOfflineRead;
  const settledListed = knownAgents.some(
    ({ slug }) => slug === settledAgent?.slug,
  );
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
  const {
    modelConnectionForAgent,
    modelsForAgent,
    executionModelsForAgent,
    stillAnsweringFor,
  } = useAgentModelCatalog({
    agents: modalAgents,
    agentConnections,
    modelConnections,
    acpConnections,
  });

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
    catalogError ??
    (member ? null : acp.error) ??
    agentCatalog.error ??
    projectCatalog.error ??
    selectedProjectQuery.error;
  /** Which of these it was, for a place that says it in its own words. */
  const setupErrorOf =
    setupError === undefined || setupError === null
      ? undefined
      : setupError === (catalogError ?? (member ? null : acp.error))
        ? ('engines' as const)
        : setupError === agentCatalog.error
          ? ('agents' as const)
          : ('projects' as const);
  // Keep the error in the start checks. If only the Agent list failed,
  // offer its retry in the space already held for the Agent it is about.
  const retrySettledAgent =
    settledAgent &&
    !settledListed &&
    agentCatalog.error &&
    setupError === agentCatalog.error &&
    !projectCatalog.error &&
    !selectedProjectQuery.error
      ? reachable && !agentCatalog.isFetching
        ? () => void agentCatalog.refetch()
        : null
      : undefined;
  const setupFetching = Boolean(
    catalogFetching ||
      (!member && acp.isFetching) ||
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
      ...(!member ? [picker.refetch(options), acp.refetch(options)] : []),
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
    /** Whom the person counts on, when they picked nobody in this tab. */
    settledAgent,
    /**
     * Station is updating its Agents, or still asks the engines it could take
     * one of; what nobody picked waits for them.
     */
    agentsUpdating: agentsUpdating || defaultSelection.stillChecking,
    /** The Agents and their engines were read; only then can one be missing. */
    agentsRead,
    /** That list is from now: only then is one missing from it gone. */
    agentsConfirmed,
    retrySettledAgent,
    /** Every Agent this context offers, also one the list leaves out. */
    knownAgents,
    /** Whether Station has it at all, offered in this context or not. */
    onStation: (slug: string) =>
      modalAgents.some((agent) => agent.slug === slug),
    /** The Agent the Station's default for new chats names, if one is recorded. */
    newChatDefaultSlug,
    /**
     * A chat was started on `agent`, which the person picked. When Station has
     * no default and several are ready, that pick is its default from now on,
     * so an engine that turns up later changes nothing. A default that only
     * can't start right now is left as it is.
     */
    recordAnswer: (agent: AgentData) => {
      if (
        !member &&
        !selectedProjectSlug &&
        appConfig &&
        !appConfig.newChatDefault &&
        defaultSelection.severalReady
      )
        recordChosen(agent);
    },
    agentConnections,
    modelConnections,
    acpConnections,
    refreshACPConnections: member ? undefined : acp.refetch,
    selectedProjectConfig,
    /** The selected Project's new-chat defaults; absent for No project. */
    projectChatDefaults: selectedProjectSlug ? projectChatDefaults : undefined,
    refetchProjectChatDefaults: projectChatDefaultsQuery.refetch,
    /** A Project is selected and its new-chat defaults could not be read. */
    projectChatDefaultsUnavailable:
      !!selectedProjectSlug && projectChatDefaultsQuery.data === undefined,
    runtimeLoading: catalogLoading,
    modelsLoading: catalogLoading,
    runtimeFetching: catalogFetching,
    modelsFetching: catalogFetching,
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
    setupErrorOf,
    refreshSetup,
    // archive#771: both flow into a single `flatList.length === 0` gate in
    // `NewChatModal` that previously only checked `runtimeLoading ||
    // modelsLoading` — a settled error rendered as "Nothing to chat with
    // yet" (a fabricated negative fact), never as a read failure.
    runtimeError: catalogError,
    modelsError: catalogError,
    refetchAgentConnections: member ? undefined : picker.refetch,
    refetchModelConnections: member ? undefined : picker.refetch,
    lastChosenModelByBinding,
    modelChoices,
    setModelChoices,
    modelPickerAgent,
    setModelPickerAgent,
    modelsForAgent,
    executionModelsForAgent,
    stillAnsweringFor,
    modelChoiceKey,
    defaultEffectiveModelForAgent,
  };
}

/**
 * Which Agent a new chat in a Project starts with, best first. The same on
 * every device: the Project's own choice, then the one Station remembers this
 * person used last in the Project. What a browser remembers has no say here.
 */
export function projectAgentOrder(choices: {
  projectDefault?: string;
  lastUsedHere?: string;
  layoutDefault?: string;
}): readonly (string | undefined)[] {
  return [choices.projectDefault, choices.lastUsedHere, choices.layoutDefault];
}

/**
 * The new chat's preferred Agent: the first of the remembered, recent and
 * configured Agents, then of the saved defaults, that can start. The one used
 * last and a saved default count while they can't start, too, and while the
 * list lacks them because Station is updating its Agents: the box says what is
 * wrong, and nothing goes to another Agent unless the person picks one.
 *
 * One that this Station really doesn't have any more:
 * - used last: a saved default takes its place, which is the person's own
 *   choice as well. Without one it is kept, so it is reported.
 * - a default somebody chose: kept, and reported.
 * - the default Station recorded by itself: passed over.
 */
export function preferredStartAgentSlug(
  agents: readonly AgentData[],
  candidates: readonly (string | undefined)[],
  {
    savedDefaults = [],
    chosenDefaults = savedDefaults,
    lastUsed,
    agentsUpdating = false,
  }: {
    savedDefaults?: readonly (string | undefined)[];
    /** Those of them that a person chose. */
    chosenDefaults?: readonly (string | undefined)[];
    lastUsed?: string;
    agentsUpdating?: boolean;
  } = {},
): string | undefined {
  const find = (slug: string | undefined) =>
    slug ? agents.find((candidate) => candidate.slug === slug) : undefined;
  const named = candidates.filter((slug): slug is string => Boolean(slug));
  for (const slug of [...named, ...savedDefaults]) {
    if (!slug) continue;
    const agent = find(slug);
    const saved = savedDefaults.includes(slug);
    if (agent) {
      if (saved || slug === lastUsed || agentRunnability(agent).runnable)
        return slug;
    } else if (agentsUpdating) {
      if (saved || slug === lastUsed) return slug;
    } else if (chosenDefaults.includes(slug)) return slug;
    else if (slug === lastUsed)
      return savedDefaults.find(find) ?? chosenDefaults.find(Boolean) ?? slug;
  }
  return undefined;
}
