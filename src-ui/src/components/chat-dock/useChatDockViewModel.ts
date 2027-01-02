import {
  ENGINE_CAPABILITY_MATRICES,
  resolveComposerImageSupport,
  resolveEngineCapabilityMatrix,
  type ToolPolicyDelivery,
} from '@kontourai/station-contracts/engine-capability-matrix';
import {
  findPrimaryChatLayout,
  type LayoutMetadataReadView,
} from '@kontourai/station-contracts/layout';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import {
  type OrchestrationSessionSummary,
  useAgentsQuery,
  useEngineConnectionsQuery,
  useModelPickerCatalogQuery,
  useOrchestrationSessionActivityQuery,
  useProjectLayoutsQuery,
} from '@kontourai/station-sdk';
import { useMemo } from 'react';
import type { StationConnection } from '../../connections/station-connection';
import { chatBelongsToStation } from '../../connections/station-state';
import { useChatStationConnection } from '../../connections/use-chat-station-connection';
import type { AgentData } from '../../contexts/AgentsContext';
import { useModelImageSupport } from '../../contexts/ModelCapabilitiesContext';
import { useProject } from '../../contexts/ProjectsContext';
import { useGitStatus } from '../../hooks/useGitStatus';
import { useReadRecently } from '../../hooks/useReadRecently';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import type { ChatSession } from '../../types';
import { chatExecutionBinding } from '../../utils/engine';
import {
  catalogModelImageSupport,
  connectionEngineId,
  connectionStatusLabel,
  resolveBindingStatus,
  resolveModelProviderLabel,
  resolveSessionEngineConnectionId,
  resolveSessionExecutionSummary,
  runtimeCatalogVisibleModels,
} from '../../utils/execution';
import {
  type ModelProviderOption,
  modelIdentityLabel,
  type SelectableModel,
} from '../../utils/modelCapabilities';
import { connectionMayStart, waitLabel } from '../../utils/readiness-wait';
import { conversationWorkplace } from '../../workspace-panes/conversationWorkplace';

type ModelOption = { id: string; name: string };

/**
 * Engines whose handshake answers image support for the whole engine while
 * the model it routes to decides whether an image is read, keyed by the
 * registry connection id. OpenCode is the observed case: its ACP handshake
 * says `image: true`, then `provider/transform.ts` swaps the image for an
 * error text when the selected model lacks image input, and nothing in ACP
 * reports per-model modalities. Parsing model ids for "several providers"
 * was a guess in both directions (single-prefix routers, `org/model` ids), so
 * this names the evidence instead; an engine without it gets no note. The
 * server fills `capabilities.imageInput` on each model from OpenCode's own
 * listing; the note now appears only for a model that listing did not cover.
 */
const PER_MODEL_IMAGE_SUPPORT_ENGINES = new Set(['opencode']);
const EMPTY_CONNECTIONS: never[] = [];
const EMPTY_ORCHESTRATION_SESSIONS: never[] = [];

function ensureActiveModelOption(
  models: SelectableModel[],
  currentModelId: string | null | undefined,
  providerId?: string,
  providerName?: string,
  providerType?: string,
  providerAvailable = true,
  unavailableReason?: string,
): SelectableModel[] {
  if (
    !currentModelId ||
    models.some(
      (model) =>
        model.id === currentModelId &&
        (!providerId || model.providerId === providerId),
    )
  ) {
    return models;
  }
  return [
    {
      id: currentModelId,
      name: modelIdentityLabel(
        currentModelId,
        providerId
          ? models.filter((model) => model.providerId === providerId)
          : models,
      ),
      providerId,
      providerName,
      providerType,
      available: providerAvailable,
      unavailableReason,
      unlisted: true,
    },
    ...models,
  ];
}

interface UseChatDockViewModelArgs {
  connection?: StationConnection;
  activeSessionId: string | null;
  availableModels: ModelOption[];
  globalModelsLoading?: boolean;
  globalModelsLiveConfirmed?: boolean;
  globalModelsFetching?: boolean;
  globalModelsFailed?: boolean;
  agents: AgentData[];
  sessions: ChatSession[];
  /**
   * station#1146: the server's own record of every live/persisted session,
   * already fetched by the dock (`ChatDock.tsx`'s
   * `useOrchestrationSessionsQuery`). Passed in rather than queried again
   * here so the two reads can never disagree. Optional so callers that only
   * need the model/binding half of this hook (its unit tests) stay unchanged.
   */
  orchestrationSessions?: OrchestrationSessionSummary[];
  /**
   * UX audit T5: what the sessions query itself is doing. `orchestrationSessions`
   * defaults to `[]` while the query is still loading or has failed, and an
   * empty array is indistinguishable from "this session is genuinely not on
   * the server" — which is how a healthy session rendered "Session record
   * missing" for about a second on EVERY reload. Absence is only established
   * once the read has SUCCEEDED.
   */
  orchestrationSessionsStatus?: 'pending' | 'error' | 'success';
  /**
   * Whether the sessions query currently has a request in flight — including
   * a background refetch where `status` stays `success` with stale data.
   * After a send invalidates `orchestration-sessions`, the dock looks for the
   * new child session in the pre-child cache until that refetch lands; that
   * window must read as `pending`, never as established `absent`.
   * A getter is read only when the active session is missing from the list,
   * so a dock showing a listed session never subscribes to the flag.
   */
  orchestrationSessionsFetching?: boolean | (() => boolean);
}

export function useChatDockViewModel({
  connection,
  activeSessionId,
  availableModels,
  globalModelsLoading = false,
  globalModelsLiveConfirmed = false,
  globalModelsFetching = false,
  globalModelsFailed = false,
  agents,
  sessions,
  orchestrationSessions = EMPTY_ORCHESTRATION_SESSIONS,
  orchestrationSessionsStatus = 'success',
  orchestrationSessionsFetching = false,
}: UseChatDockViewModelArgs) {
  const activeSession =
    sessions.find((session) => session.id === activeSessionId) || null;
  const activeSessionForHook = activeSession;
  const owner = useChatStationConnection(activeSession, connection);
  connection = owner.connection;
  const remote = Boolean(activeSession && !chatBelongsToStation(activeSession));
  const readsOwnStation =
    !remote ||
    Boolean(
      connection &&
        activeSession &&
        chatBelongsToStation(activeSession, connection),
    );
  const member = useIsStationMember();
  const readConnections = readsOwnStation && (!member || remote);
  const sessionThreadId =
    activeSessionForHook?.currentSessionId ||
    activeSessionForHook?.conversationId ||
    activeSessionForHook?.id ||
    null;
  // New remote tabs propose a conversation id before dispatch creates its
  // execution. Only the receipt/open resolution establishes a readable child.
  const remoteSessionThreadId = activeSessionForHook?.currentSessionId ?? '';
  // Relays authorize a bounded read of this execution, not a Station inventory.
  const remoteSession = useOrchestrationSessionActivityQuery(
    remote ? remoteSessionThreadId : (sessionThreadId ?? ''),
    connection?.targetApiBase,
    {
      enabled: remote && Boolean(connection) && Boolean(remoteSessionThreadId),
      readTarget: connection,
      refetchInterval: 60_000,
    },
  );
  const remoteAgents = useAgentsQuery({
    enabled: remote && Boolean(connection),
    readTarget: connection,
  });
  if (remote && connection) {
    orchestrationSessions = remoteSession.data
      ? [remoteSession.data.session]
      : EMPTY_ORCHESTRATION_SESSIONS;
    orchestrationSessionsStatus = remoteSession.status;
    orchestrationSessionsFetching = () => remoteSession.isFetching;
    agents = remoteAgents.data ?? [];
  }
  if (remote) {
    availableModels = [];
    globalModelsLoading = false;
    globalModelsLiveConfirmed = false;
    globalModelsFetching = false;
    globalModelsFailed = false;
  }
  if (!readsOwnStation) {
    orchestrationSessions = EMPTY_ORCHESTRATION_SESSIONS;
    orchestrationSessionsStatus = 'pending';
    orchestrationSessionsFetching = false;
    agents = [];
    availableModels = [];
  }
  const agentForHook: AgentData | null = activeSessionForHook
    ? agents.find((agent) => agent.slug === activeSessionForHook.agentSlug) ||
      null
    : null;
  const executionAgent = activeSessionForHook
    ? chatExecutionBinding(activeSessionForHook, agents)
    : null;

  const sessionProjectSlug = activeSessionForHook?.projectSlug ?? null;
  const { project: sessionProject } = useProject(
    // The relay lists Projects but has no detail route. Keep the chat's label.
    !readsOwnStation || connection?.routeKind === 'relay'
      ? ''
      : (sessionProjectSlug ?? ''),
    connection,
  );
  const sessionWorkingDir = sessionProject?.workingDirectory ?? null;
  const sessionProjectName =
    sessionProject?.name ??
    activeSessionForHook?.projectName ??
    sessionProjectSlug ??
    null;
  // station#1146: the dock reports on a session that has ALREADY started, so
  // the directory it names must be the one that session was started in, not
  // the one this project would hand a NEW chat. A chat on an engine
  // connection carrying its own Working Directory runs there even when its
  // project has none, and the dock said "~ (defaults to home)".
  //
  // `OrchestrationSessionSummary extends ProviderSession`, whose `cwd`
  // (`packages/contracts/src/provider.ts`) is the persisted, server-resolved
  // directory — `orchestration-service.ts`'s `resolveStartSessionCwd`
  // followed by the adapter's own chain (`acp-adapter.ts`:
  // `input.cwd || connectionCwd || safeHomeDirectory()`). Reading it is a
  // report, not a second guess at the resolver, and it cannot go stale when a
  // connection is later edited.
  //
  // Correlate to the exact current execution Session once the bounded
  // Conversation window has supplied it. Legacy one-Session conversations
  // retain the established Conversation/store-key fallbacks.
  /**
   * The serving Station's own record of the chat this dock is showing, found
   * by the correlation key documented above. station#3213 named it: the dock
   * had no way to say a session had FAILED because it never held this record,
   * only the local `ChatSession` tab state. One `.find()` now serves both the
   * directory label below and the failure banner in `ChatDockBody`, so the two
   * cannot correlate to different sessions.
   */
  const activeOrchestrationSession = sessionThreadId
    ? (orchestrationSessions.find(
        (session) => session.threadId === sessionThreadId,
      ) ?? null)
    : null;
  /**
   * UX audit T5: what this dock actually knows about the serving Station's
   * record for the chat on screen. `null` above answers "not in the array I
   * was handed", which is a different question — the array is `[]` while the
   * read is pending and while it has failed. Only `absent` is established
   * absence; `pending` and `error` are the read's own state and must render
   * as such.
   */
  const activeOrchestrationSessionRead:
    | 'pending'
    | 'error'
    | 'present'
    | 'absent' =
    !sessionThreadId || activeOrchestrationSession
      ? 'present'
      : orchestrationSessionsStatus === 'pending' ||
          (typeof orchestrationSessionsFetching === 'function'
            ? orchestrationSessionsFetching()
            : orchestrationSessionsFetching)
        ? 'pending'
        : orchestrationSessionsStatus === 'error'
          ? 'error'
          : 'absent';
  // A Session that has just taken over may not name its folder yet: the chat
  // then still works where it worked, as the tools beside it say
  // (`usePanelFolder`), so the two never name different folders.
  const sessionCwd =
    (
      activeOrchestrationSession?.cwd ||
      conversationWorkplace(
        orchestrationSessions,
        activeSession?.conversationId ?? sessionThreadId ?? '',
      )?.folder
    )?.trim() ?? '';
  /**
   * What the dock's directory label shows, in order:
   *
   * 1. the correlated session's own `cwd` — the truth, whatever it is
   *    (a project directory, a connection's directory, or the resolver's
   *    `$HOME` default, which now reads as the home path rather than
   *    "~ (defaults to home)": post-start the parenthetical answers a
   *    question that is no longer open, and the concrete path is what
   *    someone reading a RUNNING conversation needs);
   * 2. failing that, the project's `workingDirectory` — reached when there
   *    is no correlated session at all (a chat before its first send, or a
   *    chat on the direct `/chat` path, which never starts one). With
   *    nothing to report, the project's binding is the best statement
   *    available and matches the previous behaviour exactly;
   * 3. failing that, the home-folder fallback —
   *    still correct as a statement about what an unbound chat gets, and
   *    still only reached when nothing better is known.
   *
   * The git badge, the composer "+" menu's file count, the mobile header's
   * branch and Changed files read the same directory: a chat in a separate copy
   * speaks about that copy, never about the project's folder. A file opens
   * from the directory its list was read in (`useChangedFileOpener`).
   */
  const sessionDisplayCwd = sessionCwd || sessionWorkingDir;
  const { data: gitStatus } = useGitStatus(
    remote ? null : sessionProjectSlug,
    remote ? null : sessionDisplayCwd,
  );
  // Whether that directory is a folder Station made for this chat rather than
  // one the user chose — the server's call (`cwdManagedWorkspace`), read only
  // when the label above is showing that session's own `cwd`.
  const sessionCwdManaged = Boolean(
    sessionCwd && activeOrchestrationSession?.cwdManagedWorkspace,
  );
  const { data: projectLayouts = [] } = useProjectLayoutsQuery(
    sessionProjectSlug ?? '',
    { enabled: !!sessionProjectSlug && !remote },
  );
  const sessionLayouts = remote ? [] : projectLayouts;
  const {
    data: modelPickerCatalog,
    dataUpdatedAt,
    isFetchedAfterMount,
    error,
    isLoading: stationModelsLoading,
    isFetching: stationModelsFetching,
  } = useModelPickerCatalogQuery({
    enabled: readConnections,
    readTarget: connection,
  });
  const readRecently = useReadRecently();
  const modelCatalogLiveConfirmed =
    !error && (isFetchedAfterMount || readRecently(dataUpdatedAt));
  const agentConnections =
    modelPickerCatalog?.agentConnections ?? EMPTY_CONNECTIONS;
  const modelConnectionsData = modelPickerCatalog?.modelConnections;
  const modelConnections =
    modelConnectionsData && modelConnectionsData.length > 0
      ? modelConnectionsData
      : EMPTY_CONNECTIONS;
  // The session's Project layout that owns Chat (`primary: 'chat'`): where
  // "open this conversation in its layout" and its file links go (#2995).
  const sessionCodingLayout = findPrimaryChatLayout(
    sessionLayouts as LayoutMetadataReadView[],
  );

  // Shared with the send path so the approval chip and the dispatched
  // posture can never be resolved off different bindings (#2169).
  const agentConnectionId = resolveSessionEngineConnectionId({
    conversationOpenState: activeSessionForHook?.conversationOpenState,
    currentSessionId: activeSessionForHook?.currentSessionId,
    chatStateConnectionId: activeSessionForHook?.agentConnectionId,
    agentBoundConnectionId: executionAgent?.execution?.agentConnectionId,
  });
  const runtimeConnection = agentConnections.find(
    (connection) => connection.id === agentConnectionId,
  );
  const usesConfiguredEngine =
    !runtimeConnection ||
    activeSessionForHook?.executionMode === EXECUTION_MODE.STATION ||
    runtimeConnection.id === executionAgent?.execution?.agentConnectionId;
  const agentDefaultModelId = !usesConfiguredEngine
    ? undefined
    : activeSessionForHook?.executionAgentId
      ? executionAgent?.model
      : (activeSessionForHook?.defaultModel ?? executionAgent?.model);
  const providerConnection = modelConnections.find(
    (connection) => connection.id === activeSessionForHook?.providerId,
  );
  const modelProviderLabel = resolveModelProviderLabel({
    executionMode: activeSessionForHook?.executionMode,
    providerConnectionName: providerConnection?.name,
    runtimeConnectionName: runtimeConnection?.name,
    provider: activeSessionForHook?.provider,
    agentName: activeSessionForHook?.agentName,
  });
  // The session's Agent's own default approval posture (#2436,
  // `AgentSpec.execution.approvalMode`): the layer the server applies below
  // the session's own pick.
  const agentApprovalModeDefault = agentForHook?.execution?.approvalMode;
  // The connection object, not its display/id string, is the authoritative
  // input to the matrix resolver. Undefined remains visibly unknown in the
  // composer while the connection query has not resolved.
  const toolPolicyDelivery: ToolPolicyDelivery | undefined = runtimeConnection
    ? resolveEngineCapabilityMatrix(agentConnectionId, runtimeConnection)
        .toolPolicy
    : undefined;
  const currentModelId = activeSession?.model || agentDefaultModelId;
  // Memoized: `bindingStatus`/`effectiveModels` are passed straight through to
  // the memoized ChatDockContentArea (as `availableModels`) — recomputing
  // fresh objects/arrays every render would defeat that memo on every
  // unrelated re-render (e.g. the resize drag's per-frame renders), since
  // `agentForHook`/`activeSessionForHook`/`providerConnection`/
  // `runtimeConnection` are themselves stable object references (`.find()`
  // results from otherwise-unchanged source arrays) whenever nothing here
  // actually changed.
  // The one connection record this chat's engine identity and catalog come
  // from — shared by bindingStatus and the composer's capability-matrix
  // resolution so the two can never disagree about which engine this is.
  const chatEngineConnection =
    activeSessionForHook?.executionMode === EXECUTION_MODE.STATION
      ? (providerConnection ?? runtimeConnection)
      : runtimeConnection;
  const bindingStatus = useMemo(
    () =>
      resolveBindingStatus({
        agent: executionAgent,
        chatState: activeSessionForHook,
        runtimeConnection: chatEngineConnection,
        globalModels: availableModels.map((model) => ({
          id: model.id,
          name: model.name,
          originalId: model.id,
        })),
      }),
    [
      executionAgent,
      activeSessionForHook,
      chatEngineConnection,
      availableModels,
    ],
  );
  const usesGlobalCatalog =
    activeSessionForHook?.executionMode !== EXECUTION_MODE.STATION &&
    connectionEngineId(chatEngineConnection) === 'station' &&
    (!runtimeConnection ||
      runtimeCatalogVisibleModels(runtimeConnection).length === 0);
  const modelsLoading = usesGlobalCatalog
    ? globalModelsLoading
    : stationModelsLoading;
  const modelsStale = usesGlobalCatalog
    ? !globalModelsLiveConfirmed
    : !modelCatalogLiveConfirmed;
  // Stale says the list is unconfirmed, not that anything is confirming it: a
  // cached list is not read again on every mount, and a failed read has ended.
  const modelsChecking = usesGlobalCatalog
    ? globalModelsFetching
    : stationModelsFetching;
  // An engine that could not list its models, or listed only some, is read
  // successfully and still cannot say that a model is gone.
  const engineCatalog =
    usesGlobalCatalog ||
    activeSessionForHook?.executionMode === EXECUTION_MODE.STATION
      ? undefined
      : runtimeConnection?.runtimeCatalog;
  const modelsPartial = Boolean(
    engineCatalog &&
      (engineCatalog.source !== 'live' || engineCatalog.truncated),
  );
  const modelsUnchecked =
    !modelsLoading &&
    !modelsChecking &&
    (modelsPartial ||
      (usesGlobalCatalog ? globalModelsFailed : Boolean(error)));
  const modelProviders = useMemo<ModelProviderOption[]>(() => {
    if (activeSessionForHook?.executionMode !== EXECUTION_MODE.STATION) {
      return runtimeConnection
        ? [
            {
              id: runtimeConnection.id,
              name: runtimeConnection.name,
              available: connectionMayStart(runtimeConnection),
              detail:
                waitLabel(runtimeConnection) ??
                connectionStatusLabel(runtimeConnection.status ?? 'unknown'),
            },
          ]
        : [];
    }
    // station#3747: `/api/connections/models` IS the LLM-capable inventory now.
    // Re-asking `capabilities.includes('llm')` here was a second derivation of
    // a question the route already answers.
    return modelConnections
      .filter((connection) => connection.kind === 'model')
      .map((connection) => ({
        id: connection.id,
        name: connection.name,
        available: connectionMayStart(connection),
        detail:
          waitLabel(connection) ?? connectionStatusLabel(connection.status),
      }));
  }, [
    activeSessionForHook?.executionMode,
    modelConnections,
    runtimeConnection,
  ]);
  const effectiveModels = useMemo(() => {
    const models =
      activeSessionForHook?.executionMode === EXECUTION_MODE.STATION
        ? modelConnections
            .filter(
              (connection) =>
                connection.kind === 'model' && connectionMayStart(connection),
            )
            .flatMap((connection) =>
              runtimeCatalogVisibleModels(connection).map((model) => ({
                ...model,
                providerId: connection.id,
                providerName: connection.name,
                providerType: connection.type,
              })),
            )
        : (bindingStatus.visibleModels as SelectableModel[]).map((model) => ({
            ...model,
            providerId: runtimeConnection?.id,
            providerName: runtimeConnection?.name,
            providerType: runtimeConnection?.type,
          }));
    return ensureActiveModelOption(
      models,
      currentModelId,
      activeSessionForHook?.providerId,
      providerConnection?.name ?? modelProviderLabel,
      providerConnection?.type ?? activeSessionForHook?.provider,
      activeSessionForHook?.executionMode !== EXECUTION_MODE.STATION &&
        (!providerConnection || connectionMayStart(providerConnection)),
      providerConnection
        ? connectionStatusLabel(providerConnection.status)
        : undefined,
    );
  }, [
    activeSessionForHook?.executionMode,
    activeSessionForHook?.provider,
    activeSessionForHook?.providerId,
    bindingStatus.visibleModels,
    currentModelId,
    modelConnections,
    modelProviderLabel,
    providerConnection,
    runtimeConnection?.id,
    runtimeConnection?.name,
    runtimeConnection?.type,
  ]);
  // station#3344: the paste-time image answer comes from the engine's DECLARED
  // `imageInput` cell — the same matrix the tool-policy chip above reads —
  // narrowed only by a model catalog row that positively says no. It used to
  // be inferred from three signals that are all false for an ordinary
  // Station-engine chat (empty Bedrock catalog, no engine connection to read
  // capabilities off, and an `agent.supportsAttachments` field no server code
  // ever wrote), so the composer refused every pasted image on the one engine
  // whose relay was built to carry them. The resolver's own no-connection
  // default is `station`, which is exactly the unbound Station agent's engine.
  const bedrockModelImageSupport = useModelImageSupport(
    typeof currentModelId === 'string' ? currentModelId : undefined,
  );
  // The connected engine's own per-model answer (OpenCode's listing, filled
  // server-side after the handshake) is about THIS connection's model, so it
  // outranks the Bedrock-only catalog, which has no row for an ACP model id.
  const engineModelImageSupport = catalogModelImageSupport(
    runtimeConnection,
    typeof currentModelId === 'string' ? currentModelId : undefined,
  );
  const selectedModelImageSupport =
    engineModelImageSupport !== 'unknown'
      ? engineModelImageSupport
      : remote
        ? 'unknown'
        : bedrockModelImageSupport;
  // `resolveEngineCapabilityMatrix` reads CONNECTION records, and its
  // no-id-no-connection default only fires when `agentConnectionId` is
  // genuinely absent. A live Station session can carry an `agentConnectionId`
  // that names no loaded engine connection, and the resolver then correctly
  // refuses to guess and answers `unknown` — right for a connected engine
  // whose record is missing, wrong for the Station engine, which is named by
  // the session's own `executionMode`, not by a connection at all. Reading
  // the session's declared execution mode first is the same discriminator
  // `chatEngineConnection` above already uses.
  const engineCapabilityMatrix =
    activeSessionForHook?.executionMode === EXECUTION_MODE.STATION
      ? ENGINE_CAPABILITY_MATRICES.station
      : resolveEngineCapabilityMatrix(agentConnectionId, runtimeConnection);
  // The live handshake answer lives on the connection's capability
  // inventory, which the credential-free picker projection above does not
  // carry — reading it off `runtimeConnection` always found nothing, so a
  // Grok Build chat (handshake: `promptCapabilities.image: false`) attached
  // images and only learned otherwise on send. The engine inventory query is
  // the same read the send path already subscribes to.
  const { data: engineConnections } = useEngineConnectionsQuery({
    enabled: readConnections,
    readTarget: connection,
  });
  const observedImagePrompt = engineConnections?.find(
    (connection) => connection.id === agentConnectionId,
  )?.capabilityInventory?.sessionSurfaces?.promptImage;
  const composerImageSupport = resolveComposerImageSupport(
    engineCapabilityMatrix,
    {
      ...(runtimeConnection
        ? {
            connectionCapabilities: runtimeConnection.capabilities,
            connectionLabel: runtimeConnection.name,
            // Present only for an engine whose cell demands an observation
            // (ACP); `undefined` stays unobserved, never a refusal.
            ...(typeof observedImagePrompt === 'boolean'
              ? { observedImagePrompt }
              : {}),
          }
        : {}),
      modelSupport: selectedModelImageSupport,
      modelSupportVaries: PER_MODEL_IMAGE_SUPPORT_ENGINES.has(
        agentConnectionId ?? '',
      ),
      ...(typeof currentModelId === 'string'
        ? { modelLabel: modelIdentityLabel(currentModelId, effectiveModels) }
        : {}),
    },
  );
  const modelSupportsAttachments = composerImageSupport.attachable;
  const imageAttachmentRefusal = composerImageSupport.refusal;
  const imageAttachmentCaveat = composerImageSupport.caveat;
  const fileAttachmentsSupported =
    runtimeConnection?.capabilities.includes('file-input') ?? false;
  const executionSummary = resolveSessionExecutionSummary(activeSession);

  return {
    conversationConnection: connection,
    conversationAgents: agents,
    activeSession,
    activeOrchestrationSession,
    activeOrchestrationSessionRead,
    retryRemoteSessionRead: remote ? remoteSession.refetch : undefined,
    activeSessionForHook,
    agentDefaultModelId,
    chatEngineConnection,
    bindingStatus,
    agentApprovalModeDefault,
    toolPolicyDelivery,
    effectiveModels,
    executionSummary,
    gitStatus,
    sessionWorkingDir,
    fileAttachmentsSupported,
    imageAttachmentCaveat,
    imageAttachmentRefusal,
    modelSupportsAttachments,
    modelProviderLabel,
    modelProviders,
    modelConnections,
    modelsLoading,
    modelsStale,
    modelsChecking,
    modelsPartial,
    modelsUnchecked,
    sessionCodingLayout,
    sessionDisplayCwd,
    sessionCwdManaged,
    sessionProjectName,
  };
}
