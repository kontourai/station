import { surfaceDeepLink } from '@kontourai/station-contracts/surface-deep-link';
import { AfterFirstView } from '../../app-shell/AfterFirstView';
import { idleAfterFirstView } from '../../app-shell/after-home-paint';
import {
  requestCenterChatPage,
  subscribeChatListRequests,
  useLayoutChatPlacement,
} from '../../app-shell/chat-placement';
import { useChatWorkspacePreview } from '../../app-shell/chat-workspace-preview';
import { DEVELOPER_TOOLS_FLAG } from '../../app-shell/destination-registry';
import {
  RequiredSlotRenderBoundary,
  registerBuiltinRecovery,
} from '../../app-shell/RequiredSlotRenderRecovery';
import { conversationAccessFor } from '../../connections/station-connection';
import { chatBelongsToStation } from '../../connections/station-state';
import {
  useAuthorityPersistence,
  useClientBootstrapReadiness,
} from '../../contexts/AuthorityPersistenceContext';
import { chatDraftsStore } from '../../contexts/chat-drafts-store';
import { usePublishConversationOnScreen } from '../../contexts/conversation-on-screen-store';
import { readPendingHandoffIntent } from '../../hooks/pendingHandoffIntent';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { ContinuedConversation } from '../../lib/continue-in-project';
import { approvalModeLabel } from '../../utils/approvalMode';
import { continuationRecovery } from '../../utils/continuationRecovery';
import {
  describeFailedAction,
  describeStationFailure,
} from '../../utils/stationFailure';
import { setPageChat, usePageChat } from '../../workspace-panes/page-chat';
import { useRegionChromeSlots } from '../../workspace-panes/RegionChromeSlots';
import { RequiredSlotHost } from '../../workspace-panes/RequiredSlotHost';
import {
  projectAgentScopeAllows,
  selectChatReadyAgents,
} from '../agent-selection-policy';
import { requestTurnBrowser } from '../chat/transcript-turn-browser-events';
import {
  comparisonModelEffort,
  comparisonModelLabel,
  ModelComparisonPreview,
  readStartChatSelection,
  type SeveralModelStart,
  type StartAnother,
  type StartChatSelection,
} from '../chat-start/startChatSelection';
import type { ChatInspectorTab } from '../coding-layout/ChatCodingInspectorPanel';
import { ConversationHeaderActionSlot } from '../conversation/ConversationHeaderActionSlot';
import {
  SessionReaderBindingProvider,
  type TaskDetailsTarget,
} from '../conversation/SessionReaderBinding';
import { SharedChatUsage } from '../conversation-stats/ContextPercentage';
import { useDialogHistoryHost } from '../DialogHistoryHost';
import {
  DIALOG_HISTORY_KEY,
  MOBILE_READER_HISTORY_PREFIX,
  registerDialogHistory,
} from '../dialog-history';
import { RefreshGlyph } from '../icons/Glyph';
import { refreshListQueries, useListRefresh } from '../refresh/ListRefresh';
import { createUpdatingSource } from '../refresh/updatingSource';
import { WorkListsUpdatingProbe } from '../refresh/WorkListsUpdatingProbe';
import { pairedStationName } from '../StationRunLabel';
import { sessionChatOpenTarget } from '../session-detail/sessionDetailPresentation';
import { ChildChatNavigation } from './ChildChatNavigation';
import type {
  ChildChatController,
  ChildChatTarget,
} from './ChildChatNavigationContext';
import { ChildChatOutlet } from './ChildChatNavigationContext';
import { ClosedDockChats } from './ClosedDockChats';
import {
  acceptConversationHandoffUiState,
  beginConversationHandoffUiState,
  refuseConversationHandoffUiState,
} from './conversationHandoffUiState';
import { inboxRetryable, refreshInboxActionList } from './inboxRetry';
import '../chat/TaskShaping.css';
import './ChatDockDeepLinkOpening.css';
import { resolveEngineCapabilityMatrix } from '@kontourai/station-contracts/engine-capability-matrix';
import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import {
  CONVERSATION_FORK_REFUSAL_CODES,
  SIDE_CHATS_PREVIEW,
} from '@kontourai/station-contracts/orchestration';
import { EXECUTION_MODE } from '@kontourai/station-contracts/tool';
import type { WorkspacePaneInstance } from '@kontourai/station-contracts/workspace-pane';
import {
  conversationQueries,
  forkConversation,
  orchestrationQueries,
  telemetry,
  useAcknowledgeConversationMutation,
  useConversationInventoryQuery,
  useDismissSessionSummaryMutation,
  useGenerateSessionSummaryMutation,
  useInvalidateQuery,
  useOrchestrationSessionsQuery,
  useRemoteSessionsQuery,
  useSessionSummaryQuery,
  useShowSessionSummaryMutation,
  useTasksQuery,
} from '@kontourai/station-sdk';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  applyReturnFocus,
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import { useQueryClient } from '@tanstack/react-query';
import {
  type ComponentProps,
  type ContextType,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { getPathForView, legacyCodingChatPath } from '../../app-shell/routing';
import {
  activeChatsStore,
  useActiveChatActions,
} from '../../contexts/ActiveChatsContext';
import {
  type AgentData,
  useAgents,
  useAgentsLoaded,
} from '../../contexts/AgentsContext';
import {
  useApiBase,
  useHostRequestAuthorityScope,
} from '../../contexts/ApiBaseContext';
import { activeChatDurableId } from '../../contexts/active-chats-state';
import { CONFIG_DEFAULTS, useConfig } from '../../contexts/ConfigContext';
import {
  conversationCanMutate as canMutateConversation,
  conversationOpenPhase,
} from '../../contexts/conversation-open-policy';
import { useDeviceSettingsActions } from '../../contexts/DeviceSettingsContext';
import {
  setShortcutContext,
  useKeyboardShortcuts,
} from '../../contexts/KeyboardShortcutsContext';
import { ModelNameContext } from '../../contexts/ModelNameContext';
import { useModelsCatalog } from '../../contexts/ModelsContext';
import {
  navigationStore,
  useNavigation,
} from '../../contexts/NavigationContext';
import {
  isTranscriptChatLinkEntry,
  readerNavigationEntryIndex,
} from '../../contexts/navigation-store';
import {
  type ChatFocusTarget,
  openChatsStore,
} from '../../contexts/open-chats-store';
import { usePublishOpenerSelection } from '../../contexts/PaneRelationsContext';
import { useProjects } from '../../contexts/ProjectsContext';
import { useToast } from '../../contexts/ToastContext';
import { UnsavedGuardOwnerContext } from '../../contexts/UnsavedGuardOwnerContext';
import { useDismissPhoneLayer } from '../../contexts/useDismissPhoneLayer';
import { useShowSurface } from '../../contexts/useShowSurface';
import { useWorkObservation } from '../../contexts/work-observation';
import {
  registerChatReaderCover,
  registerFullscreenChatSurface,
} from '../../hooks/orchestration/chatForeground';
import {
  ensureOrchestrationEventStream,
  resyncOrchestrationEventStream,
} from '../../hooks/orchestration/ensureOrchestrationEventStream';
import { useConversationActivityFeed } from '../../hooks/orchestration/useConversationActivityFeed';
import { useOpenTurnCheck } from '../../hooks/orchestration/useOpenTurnCheck';
import { TranscriptPrefetchTargetProvider } from '../../hooks/orchestration/useSessionEventWindow';
import { useACPConnections } from '../../hooks/useACPConnections';
import { useSendMessage } from '../../hooks/useActiveChatSessionMessaging';
import { useRehydrateSessions } from '../../hooks/useActiveChatSessions';
import { useActiveProject } from '../../hooks/useActiveProject';
import { useChatBackgroundTasksRunningCount } from '../../hooks/useBackgroundTasks';
import { useCatalogModelLabel } from '../../hooks/useCatalogModelLabel';
import { useChatAgentCounts } from '../../hooks/useChatAgentCounts';
import {
  type OpenConversationOptions,
  useChatDockActions,
} from '../../hooks/useChatDockActions';
import { useChatDockKeyboardShortcuts } from '../../hooks/useChatDockKeyboardShortcuts';
import { useChatDockState } from '../../hooks/useChatDockState';
import { useCoarseNow } from '../../hooks/useCoarseNow';
import { useDerivedSessions } from '../../hooks/useDerivedSessions';
import {
  type DockShellChrome,
  useDockShellChrome,
} from '../../hooks/useDockShellChrome';
import { useDocumentFocused } from '../../hooks/useDocumentFocused';
import { useFoldSplit } from '../../hooks/useFoldSplit';
import { useGitLocationByThreadId } from '../../hooks/useGitLocationByThreadId';
import { useDockFoldsToOneRegion } from '../../hooks/useIsMobile';
import { useKeyboardShortcut } from '../../hooks/useKeyboardShortcut';
import { useNeedsYou } from '../../hooks/useNeedsYou';
import { useNewChatSelectionModel } from '../../hooks/useNewChatSelectionModel';
import { useProjectAccents } from '../../hooks/useProjectAccents';
import { useProjectIcons } from '../../hooks/useProjectIcons';
import { useWorkingChatFocus } from '../../hooks/useWorkingChatFocus';
import { revealChatMessage } from '../../lib/chat-message-link';
import {
  admitBoundNewChatIntent,
  dockAcceptsNewChatIntent,
  type NewChatIntent,
  newChatIntentCarriesPayload,
  readNewChatIntent,
  stationIdentityKey,
} from '../../lib/newChatIntent';
import { openingConversationLabel } from '../../lib/notificationStationOpen';
import {
  OPEN_PROJECT_CHATS_EVENT,
  type OpenProjectChatsDetail,
  type ProjectChatComposerDraft,
  UNNAMED_PROJECT_CHAT_ENTRY_SOURCE,
} from '../../lib/projectChatEvents';
import {
  isRemoteInventoryUnavailable,
  optionalRemoteInventoryRefetch,
  remoteInventoryBlocked,
  stationViewReadQueryOptions,
} from '../../lib/queryDefaults';
import { motionTokenMs, prefersReducedMotion } from '../../lib/reduced-motion';
import {
  requestTaskShaping,
  TASK_SHAPING_INSTRUCTION,
} from '../../lib/task-shaping';
import {
  conversationSelectionKey,
  WORKSPACE_CHAT_OPENER,
} from '../../regions/pane-opener';
import type { ChatSession, DockMode, FileAttachment } from '../../types';
import { chatExecutionBinding } from '../../utils/engine';
import { userFacingErrorMessage } from '../../utils/errorText';
import {
  type EffectiveModelSource,
  isSessionWorkActive,
} from '../../utils/execution';
import {
  displayProvider,
  sessionProjectLabel,
  sessionTitle,
} from '../../utils/sessionDisplay';
import { COMPUTERS_PATH } from '../../views/connections-hub/connection-sections';
import { withConversationInventory } from '../../views/home/conversation-inventory-facts';
import {
  isCurrentInboxItem,
  rowReadsUnread,
} from '../../views/home/conversation-read-state';
import { useHomeTaskStatus } from '../../views/home/home-task-status-loader';
import { chatTaskSessionId } from '../../views/home/home-view-model';
import {
  openChatInboxRows,
  useInboxWorkItems,
} from '../../views/home/useInboxWorkItems';
import { useOptionalObservedWorkStatus } from '../../views/home/useObservedWorkStatus';
import { useWorkFacts } from '../../views/home/useWorkFacts';
import type {
  ConversationOpenResult,
  WorkItemOpenHandlers,
} from '../../views/home/work-item-open-policy';
import { workRequestIds } from '../../views/home/work-needs-you';
import { workStatusText } from '../../views/home/work-status';
import {
  threadInChat,
  uniqueChatKey,
} from '../../workspace-panes/agents/childWorkSelectors';
import { agentRunnability } from '../agent-runnability';
import { Button } from '../Button';
import {
  ConversationCompanionContext,
  useDockCompanion,
} from '../chat/ChatInteractionContexts';
import type { ChatTurnPatchTarget } from '../chat/ChatTurnPatchContext';
import { durableMentionAuthority } from '../chat/composer-mention-authority';
import { publishReferenceableConversations } from '../chat/conversationReferenceDrag';
import type {
  ForkTurnSource,
  MessageResendRequest,
} from '../chat/fork-turn-source';
import { MarkdownLinkContext } from '../chat/MarkdownLinkContext';
import { ShareIntakeController } from '../chat/ShareIntakeController';
import { requestProjectShell } from '../coding-layout/terminalShellRequest';
import type { ConversationTranscriptSnapshot } from '../conversation/ConversationBody';
import {
  AutomationChatHeldContext,
  useAutomationChatHold,
} from '../conversation/ConversationConnectionContext';
import { chatUsageSource } from '../conversation-stats/chatUsageSource';
import { FlowGatedChip } from '../flow/FlowGatedChip';
import { LandscapeSlot } from '../LandscapeSlot';
import { LazyBoundary, noCard } from '../LazyBoundary';
import {
  GLOBAL_CONTEXT,
  NO_PROJECT_LABEL,
  PROJECT_PENDING_LABEL,
} from '../modals/new-chat-modal-utils';
import { WorkspaceStationState } from '../notifications/StationConditions';
import { SkillShortcutRegistrar } from '../SkillShortcutRegistrar';
import { SplitPaneCompanion } from '../SplitPaneCompanion';
import { ErrorState, SkeletonBlock } from '../state';
import {
  OPEN_APPROVAL_CHAT_EVENT,
  type RevealApprovalDetail,
} from '../status/approvalReveal';
import { ActiveWorkBackground } from './ActiveWorkBackground';
import type { ActiveWorkPanel } from './ActiveWorkContextFrame';
import { OwningAutomations } from './AutomationOwnerTag';
import {
  BackgroundDraftStart,
  type BackgroundDraftStartRequest,
  useDockChatInput,
  useHeldStart,
} from './BackgroundDraftStart';
import { sendBoundFirstMessage } from './boundFirstSend';
import { useChatAuthRecovery } from './ChatAuthRecoveryContext';
import {
  ChatDockActiveIdentity,
  DelegationStart,
  delegatedTaskLabel,
} from './ChatDockActiveIdentity';
import { ChatDockContentArea } from './ChatDockContentArea';
import { ChatDockHeader } from './ChatDockHeader';
import type { DockMoreAction } from './ChatDockHeaderMoreMenu';
import { ChatDockInboxSlot } from './ChatDockInboxSlot';
import {
  ChatPaneFileDropBoundary,
  isChatPaneFileDropEnabled,
} from './ChatPaneFileDropBoundary';
import { type ChatScope, ChatScopeLine } from './ChatScopeLine';
import { useListedChats } from './listed-chats';
import { withOpenRequests } from './row-requests';
import './ChatWorkspaceHeader.css';
import { useIsStationMember } from '../../hooks/useStationPolicyReadOnly';
import { giveTypingTo } from '../../lib/typing-ahead';
import { AnswerDetailsContext } from './answerDetails';
import type { ComposerActionsMenuProps } from './ComposerActionsMenu';
import { ConversationPickerRecovery } from './ConversationPickerRecovery';
import type { ContinuedOnStation } from './ConversationStationHandoff';
import {
  chatIdentityLine,
  chatModelLabel,
  chatModelProvider,
  chatProjectLabel,
  effectiveChatModelId,
  inboxPanelMounts,
  resolveNewChatModalDefaultProjectSlug,
  shouldRouteScopedChatProject,
} from './chat-dock-utils';
import {
  type ChatDetailsIntent,
  ChatDetailsIntentContext,
} from './chatDetailsIntent';
import type {
  ChatActionsInput,
  ChatWorkspaceAction,
} from './chatHeaderActions';
import { ambientChatPaneFailureContext } from './chatPaneFailureContext';
import { claimComposerDraftRequest } from './composerDraftRequest';
import type { ConversationOpenRecovery } from './conversationOpenController';
import { dockMayClaimPageFocus } from './dockFocus';
import { publishDockNewChatDraftOpen } from './dockNewChatDraftPresence';
import { commitForkOpenBoundary } from './forkOpenBoundary';
import { mobileChatActionsTrigger } from './mobileChatActionsTrigger';
import { NewChatUnavailableError } from './newChatErrors';
import { canPutInOrbit, orbitChatCommands } from './orbitChatCommands';
import { PendingMobileHeader } from './PendingMobileHeader';
import {
  activateProjectChat,
  focusRoutableChatSession,
  shouldClearProjectChatScope,
} from './projectChatRequest';
import type { StationToolsInput } from './SessionContextCard';
import { SessionContextChip } from './SessionContextChip';
import {
  latestSideChatSource,
  SIDE_CHAT_NEEDS_REPLY,
  SIDE_CHAT_NESTED,
  SIDE_CHAT_NOT_HERE,
  sideChatMenuRow,
} from './sideChat';
import { submitCommandLauncherIntent } from './submitCommandLauncherIntent';
import { useAcknowledgeVisibleConversation } from './useAcknowledgeVisibleConversation';
import { useBoundSendOwnership } from './useBoundSendOwnership';
import { useChatDockActiveChatSync } from './useChatDockActiveChatSync';
import { useChatDockOverlays, type WorkingParent } from './useChatDockOverlays';
import { useChatDockViewModel } from './useChatDockViewModel';
import { useChatMemoryAction } from './useChatMemoryAction';
import { useChatWorkspaceStatus } from './useChatWorkspaceStatus';
import {
  type ForkFollowUp,
  useConversationBoundaryDialogs,
} from './useConversationBoundaryDialogs';
import { useConversationWorkState } from './useConversationWorkState';
import { useCoordinatorDockActions } from './useCoordinatorDockActions';
import { useDockCopyActions } from './useDockCopyActions';
import { useFirstRunDockNudge } from './useFirstRunDockNudge';
import { inboxWorkingKey, useInboxWorking } from './useInboxGroups';
import { useSessionWorktreeFacts } from './useSessionWorktree';
import {
  useConversationPointRead,
  useSideChatRelation,
} from './useSideChatRelation';
import { useStagedAgentChange } from './useStagedAgentChange';
import { useTaskStartedNotice } from './useTaskStartedNotice';

/**
 * Re-open an offline queued turn from what its owning session persistently
 * knows. This deliberately carries no execution or capability metadata: the
 * session can vouch only for its agent identity, and resolveAgentExecution
 * already degrades an identity-only agent to honest unknown execution data.
 */
/** What the fork draft's Agent pick chose; absent, the source's own. */
type ForkAgentChoice = Pick<
  OpenConversationOptions,
  | 'modelSource'
  | 'defaultModel'
  | 'defaultModelSource'
  | 'providerId'
  | 'providerType'
> & {
  modelOverride?: string;
  providerOptions?: Record<string, unknown>;
};

function agentIdentityFromSession(
  session: Pick<ChatSession, 'agentSlug' | 'agentName'>,
): Pick<AgentData, 'slug' | 'name'> | null {
  if (!session.agentSlug || !session.agentName?.trim()) return null;
  return { slug: session.agentSlug, name: session.agentName };
}

export async function startNewChatWithMessage({
  initialMessage,
  attachments,
  migratedTurnId,
  activeSession,
  agents,
  openChatForAgent,
}: {
  initialMessage?: string;
  attachments?: FileAttachment[];
  migratedTurnId?: string;
  activeSession: ChatSession | undefined;
  agents: AgentData[];
  openChatForAgent: (
    agent: Pick<AgentData, 'slug' | 'name'>,
    projectSlug?: string,
    projectName?: string,
    initialMessage?: string,
    modelOverride?: string,
    modelSource?: EffectiveModelSource,
    defaultModel?: string,
    defaultModelSource?: EffectiveModelSource,
    providerOptions?: Record<string, unknown>,
    initialAttachments?: FileAttachment[],
    providerId?: string,
    providerType?: string,
  ) => void;
}): Promise<void> {
  if (!activeSession) {
    throw new NewChatUnavailableError('no active conversation to copy from');
  }
  const agent =
    agents.find((candidate) => candidate.slug === activeSession.agentSlug) ??
    agentIdentityFromSession(activeSession);
  if (!agent) {
    throw new NewChatUnavailableError(
      'the active conversation has no agent identity to copy from',
    );
  }
  openChatForAgent(
    agent,
    activeSession.projectSlug,
    undefined,
    initialMessage,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    attachments,
    undefined,
    undefined,
  );
  if (migratedTurnId) {
    const { outboundDispatch } = await import('../../lib/outboundQueue');
    await outboundDispatch.discard(migratedTurnId);
  }
}

/**
 * Both launchers are overlays behind an explicit action and render nothing until
 * opened, so neither belongs in the entry chunk. `DelegationLauncher` alone is
 * ~460 lines; its data queries are already `enabled: isOpen`, and remounting it
 * per open matches the reset its own open-transition ref performs. The entry
 * budget in scripts/ui-bundle-budget.mjs is tight enough that this matters (see
 * the note there).
 */
/** Built-in Coding's entry: it opens this chat on the Chats page. */
const OPEN_IN_CHATS_LABEL = 'Open in Chats';

const loadCommandLauncher = () =>
  import('./CommandLauncher').then((module) => ({
    default: module.CommandLauncher,
  }));

const loadDelegationLauncher = () =>
  import('./DelegationLauncher').then((module) => ({
    default: module.DelegationLauncher,
  }));

/**
 * station#1301 slice 1: an overlay behind an explicit trigger (the tab bar's
 * Agents button, or the phone's ⋯ sheet row) that
 * renders nothing until opened — same lazy-load rationale as the two
 * launchers above. Keeps the sheet's markup and its per-row expand state out
 * of the entry chunk; only the small trigger button + the store it reads a
 * running count from ship eagerly.
 */
const loadAgentsSheet = () =>
  import('../status/ChatAgentsSheet').then((module) => ({
    default: module.ChatAgentsSheet,
  }));
const loadRunningWork = () =>
  import('../../workspace-panes/AgentsWorkspacePane').then((module) => ({
    default: module.AgentsWorkspacePane,
  }));

/**
 * The session context card (inline beside the transcript) and its sheet
 * (behind the header chip, or the phone's Chat actions row): lazy, loaded
 * when either first shows. The chip and the fit measurement are the only
 * eager parts.
 */
const loadChatInspectorPanel = () =>
  import('../coding-layout/ChatCodingInspectorPanel').then(
    ({ ChatInspectorPanel }) => ({ default: ChatInspectorPanel }),
  );
const loadChatDetailsUsage = () =>
  import('../conversation-stats/ChatDetailsUsage').then((module) => ({
    default: module.ChatDetailsUsage,
  }));
const loadChatDetailsNow = () =>
  import('../coding-layout/ChatDetailsInspectorBlocks').then((module) => ({
    default: module.ChatDetailsNow,
  }));
const loadChatDetailsOverview = () =>
  import('../coding-layout/ChatDetailsInspectorBlocks').then((module) => ({
    default: module.ChatDetailsOverview,
  }));
const loadChatDetailsBlock =
  <
    Name extends
      keyof typeof import('../coding-layout/ChatDetailsInspectorBlocks'),
  >(
    name: Name,
  ) =>
  () =>
    import('../coding-layout/ChatDetailsInspectorBlocks').then((module) => ({
      default: module[name],
    }));
const loadChatDetailsSetupSummary = loadChatDetailsBlock(
  'ChatDetailsSetupSummary',
);
const loadChatDetailsUsageSummary = loadChatDetailsBlock(
  'ChatDetailsUsageSummary',
);
const loadChatDetailsWorkSummary = loadChatDetailsBlock(
  'ChatDetailsWorkSummary',
);
const loadChatDetailsCustomize = loadChatDetailsBlock('ChatDetailsCustomize');
const loadChatDetailsUsageMore = () =>
  import('../coding-layout/ChatDetailsInspectorBlocks').then((module) => ({
    default: module.ChatDetailsUsageMore,
  }));
const loadChatDetailsSetup = () =>
  import('./ChatDetailsSetup').then((module) => ({
    default: module.ChatDetailsSetup,
  }));
const loadChatDetailsWork = () =>
  import('./ChatDetailsWork').then((module) => ({
    default: module.ChatDetailsWork,
  }));
const loadSessionContextSheet = () =>
  import('./SessionContextSheet').then((module) => ({
    default: module.SessionContextSheet,
  }));
const loadActiveWorkContextFrame = () =>
  import('./ActiveWorkContextFrame').then((module) => ({
    default: module.ActiveWorkContextFrame,
  }));

const loadHandoffConfirm = () =>
  import('../agent-model/HandoffConfirm').then((module) => ({
    default: module.HandoffConfirm,
  }));

function HandoffConfirm(
  props: ComponentProps<
    typeof import('../agent-model/HandoffConfirm').HandoffConfirm
  >,
) {
  return (
    <LazyBoundary
      load={loadHandoffConfirm}
      pending={<SkeletonBlock label="Loading agent switch" />}
      componentProps={props}
    />
  );
}

/** What the chat's lines read from the chat they stand in. */
function ChatLineContexts({
  links,
  modelName,
  children,
}: {
  links: ContextType<typeof MarkdownLinkContext>;
  modelName: ContextType<typeof ModelNameContext>;
  children: ReactNode;
}) {
  return (
    <ModelNameContext.Provider value={modelName}>
      <MarkdownLinkContext.Provider value={links}>
        {children}
      </MarkdownLinkContext.Provider>
    </ModelNameContext.Provider>
  );
}

const loadWorkspaceHeader = () =>
  import('./ChatWorkspaceHeader').then((module) => ({
    default: module.ChatWorkspaceHeader,
  }));

function ChatWorkspaceHeader(
  props: ComponentProps<
    typeof import('./ChatWorkspaceHeader').ChatWorkspaceHeader
  >,
) {
  // In a panel it goes into the panel's own row, so it holds no place here:
  // below that row it made a closed panel 44px higher until it had loaded.
  const slots = useRegionChromeSlots();
  const inPanelRow = slots && !props.fullscreen && !props.isMobile;
  return (
    <LazyBoundary
      load={loadWorkspaceHeader}
      pending={
        inPanelRow ? null : (
          <div className="chat-workspace-header" aria-hidden="true" />
        )
      }
      componentProps={props}
    />
  );
}

const loadMobileHeader = () =>
  import('./ChatDockMobileHeader').then((module) => ({
    default: module.ChatDockMobileHeader,
  }));

function ChatDockMobileHeader(
  props: ComponentProps<
    typeof import('./ChatDockMobileHeader').ChatDockMobileHeader
  >,
) {
  return (
    <LazyBoundary
      load={loadMobileHeader}
      pending={<PendingMobileHeader {...props} />}
      componentProps={props}
    />
  );
}

const loadBackgroundStarts = () => import('./BackgroundStarts');
const loadChatWorkspaceLists = () =>
  import('./ChatWorkspaceLists').then((module) => ({
    default: module.ChatWorkspaceLists,
  }));

const loadChatDockInboxPanel = () =>
  import('./ChatDockInboxPanel').then((module) => ({
    default: module.ChatDockInboxPanel,
  }));

const loadChatsSplit = () =>
  import('./ChatsSplit').then(({ ChatsSplit }) => ({ default: ChatsSplit }));

const loadMobileInboxPanel = () =>
  import('./MobileInboxPanel').then((module) => ({
    default: module.MobileInboxPanel,
  }));

const loadChatRenameDialog = () =>
  import('./ChatRenameDialog').then((module) => ({
    default: module.ChatRenameDialog,
  }));

const loadContinueInProject = () =>
  import('./ContinueInProjectDialog').then((module) => ({
    default: module.ContinueInProjectDialog,
  }));

const loadDockStartComposer = () =>
  import('./DockStartComposer').then((module) => ({
    default: module.DockStartComposer,
  }));
const loadChatMemory = () => import('./ChatMemoryDialog');
const loadChatDockModalStack = () =>
  import('./ChatDockModalStack').then((module) => ({
    default: module.ChatDockModalStack,
  }));

/**
 * The Agent-handoff and context-reset dialogs, and the props that drive them,
 * as ONE chunk. It is mounted only while `handoffSource` or
 * `contextResetSource` is set — the two states that actually render
 * something — so this import runs on the first open of either dialog, where
 * the two dialogs' own imports used to run, and never at dock mount.
 *
 * A fork is deliberately NOT a trigger. It renders nothing here, so mounting
 * on it would buy a prefetch at the price of a failure mode the dock did not
 * have: a rejected chunk import puts `LazyBoundary`'s inline `role="alert"`
 * retry notice in the dock — announced by screen readers — for a surface the
 * user never opened, and it would stay until the fork settles or is
 * cancelled.
 */
const loadConversationBoundaryDialogs = () =>
  import('./ConversationBoundaryDialogs').then((module) => ({
    default: module.ConversationBoundaryDialogs,
  }));

const loadImportedConversationPane = () => import('./ImportedConversationPane');
const loadConversationOpenController = () =>
  import('./conversationOpenController');
const loadConversationOpenRevalidator = () =>
  import('./ConversationOpenRevalidator').then((module) => ({
    default: module.ConversationOpenRevalidator,
  }));

/**
 * The first open after a page load otherwise waits on the revalidator chunk
 * and then its controller chunk (which carries the SDK open client) before
 * its `/open` request starts. Fetch both when the dock mounts, at the first
 * idle period after the person's first view (`idleAfterFirstView`: on Home,
 * once its composer has painted), so that request starts on the first effect
 * without adding to what Home's first view waits on. Fire-and-forget: the
 * boundaries report a failed import where they render.
 */
export function preloadConversationOpenChunks(): Promise<unknown> {
  return Promise.all([
    loadConversationOpenRevalidator(),
    loadConversationOpenController(),
  ]).catch(() => undefined);
}

function useConversationOpenPreload() {
  useEffect(
    () => idleAfterFirstView(() => void preloadConversationOpenChunks()),
    [],
  );
}

/**
 * The pane-host machinery is ~17KB of entry budget the dock does not need at
 * parse time, so it stays a chunk. But the dock is a persistent shell
 * affordance: waiting for a user gesture to start the request would leave it
 * absent on first paint. The request is therefore started when this module is
 * evaluated — entry time — so the chunk arrives alongside the entry rather
 * than after it, and the boundary resolves without a visible gap.
 *
 * Every call returns a NEW promise; the module registry makes the repeat
 * `import()` free. Memoizing it froze the tab on the dock's second mount
 * (kontourai/station#1301: React's `lazy` livelocks on a promise it has
 * already settled), and App.tsx's `showAmbientChatDock` remounts the dock on
 * ordinary navigation.
 */
const loadRegionPaneHost = () =>
  import('../../workspace-panes/RegionPaneHost').then((module) => ({
    default: module.RegionPaneHost,
  }));

void loadRegionPaneHost().catch(() => {
  // The boundary reports a failed import where it renders; the warm-up has
  // no surface of its own.
});

/** What the chats say while another tab covers Chat and it is not mounted. */
export const loadCoveredChatWork = () =>
  import('../../workspace-panes/CoveredChatWork').then((module) => ({
    default: module.CoveredChatWork,
  }));

/**
 * Chat as a region pane: what `RegionPaneHost` renders for the canonical
 * Chat occurrence, whichever dock region holds it (#2045). Exported for
 * `RegionShells`, which hands it to each region's host; the chat stack this
 * pane mounts stays in this module.
 */
export function renderAmbientChatPane(
  _instance: WorkspacePaneInstance,
  onRequestAuth: (() => Promise<boolean> | undefined) | undefined,
  shellChrome: DockShellChrome,
) {
  return (
    <ChatWorkspacePane
      placement="dock"
      onRequestAuth={onRequestAuth}
      shellChrome={shellChrome}
    />
  );
}

export type ChatWorkspacePanePlacement = 'dock' | 'fullscreen';

interface ChatWorkspacePaneSharedProps {
  /** A layout-bound pane has an immutable Project scope. */
  projectSlug?: string;
  /** Required by every fullscreen entry point for cross-project routing. */
  layoutSlug?: string;
  onRequestAuth?: () => Promise<boolean> | undefined;
}

/**
 * Discriminated on `placement` (station#4460 review M3): a docked pane MUST
 * carry the ambient `DockShell`'s chrome (geometry, snap, placement,
 * `dock.toggle`/`dock.maximize`, the project binding) — the shell is the
 * single, persistent owner of that state, so a docked Chat consumes it
 * rather than keeping its own copy. A full-screen placement never mounts
 * inside `DockShell` and so never receives one; it owns an independent local
 * instance instead (see `ChatWorkspacePane` below). Typing it this way lets
 * the compiler prove `shellChrome` is defined wherever `placement === 'dock'`,
 * instead of a non-null assertion at every read.
 */
type ChatWorkspacePaneProps = ChatWorkspacePaneSharedProps &
  (
    | {
        placement: 'dock';
        shellChrome: DockShellChrome;
        ownsDockShortcuts?: never;
        onPresentationTitleChange?: never;
        onInboxNeedsYouChange?: never;
        conversationScope?: never;
        onScreen?: never;
      }
    | {
        placement: 'fullscreen';
        shellChrome?: never;
        /**
         * Whether this full-screen placement registers the dock's maximize
         * chord. True for the Chat layout, which owns the whole viewport. The
         * Coding layout's centre passes false: its page has nothing to
         * maximize, and the chord would write the (suspended) dock region.
         */
        ownsDockShortcuts?: boolean;
        /** The title a host's breadcrumb shows for the conversation on screen. */
        onPresentationTitleChange?: (title: string) => void;
        /**
         * How many conversations need the reader (the inbox's own "Needs
         * you" lane), published to a host that folds the inbox and must
         * still show that something is waiting (#3046 round).
         */
        onInboxNeedsYouChange?: (count: number) => void;
        /**
         * `project` (the default): the Chat layout's pane belongs to its
         * Project — its inbox lists that Project's conversations and a chat of
         * another Project routes there. `ambient`: the Coding layout's centre
         * holds the Chat the dock would otherwise hold, so it keeps the dock's
         * scope — every conversation, with the dock's optional Project filter
         * — and a sidebar or notification can open any conversation in it.
         */
        conversationScope?: 'project' | 'ambient';
        chatsRouteId?: string | null;
        chatsRouteUsage?: true;
        /**
         * Whether the reader can see this placement now. The Coding stack
         * keeps its Chat page mounted behind a drill-in; while it is hidden,
         * the conversation is not in the foreground, so end-of-turn and
         * approval toasts must still reach the reader. Default true.
         */
        onScreen?: boolean;
      }
  );

const chatRecovery = registerBuiltinRecovery('Chat');

export function ChatWorkspacePane(props: ChatWorkspacePaneProps) {
  const companion = useDockCompanion();
  return (
    <ConversationCompanionContext.Provider
      value={props.placement === 'dock' ? companion : null}
    >
      <RequiredSlotHost
        slot="chat"
        defaultContent={
          <RequiredSlotRenderBoundary registration={chatRecovery}>
            <BuiltinChatWorkspacePane {...props} />
          </RequiredSlotRenderBoundary>
        }
      />
    </ConversationCompanionContext.Provider>
  );
}

function BuiltinChatWorkspacePane(props: ChatWorkspacePaneProps) {
  const { placement, projectSlug, layoutSlug, onRequestAuth } = props;
  useConversationOpenPreload();
  const isFullscreenPlacement = placement === 'fullscreen';
  const chatsRouteId =
    props.placement === 'fullscreen' ? props.chatsRouteId : undefined;
  const inChatsRoute = chatsRouteId !== undefined;
  const usageRoute =
    props.placement === 'fullscreen' && props.chatsRouteUsage === true;
  // A full-screen Chat shows its active chat without opening the dock; end-of-
  // turn toasts must treat that chat as on screen (`isChatInForeground`).
  const fullscreenOnScreen = isFullscreenPlacement && props.onScreen !== false;
  // A full-screen placement never mounts inside the ambient `DockShell`, so
  // it owns an independent chrome instance (cmd+D / cmd+M keep working
  // there, and it never reserves ambient route space). A docked placement
  // consumes the shell's own instance instead of a second local copy — this
  // hook call still has to happen unconditionally (rules of hooks), but its
  // effects/state are simply unused when docked (`chrome` below reads from
  // `props.shellChrome` in that case). `registersDockShortcuts` is the other
  // half of that: this LOCAL instance must only register `dock.toggle` /
  // `dock.maximize` for the full-screen case — a docked Chat's local
  // instance registering too would fight `DockShell`'s real registration for
  // the same ids (station#4460 review H1).
  const localShellChrome = useDockShellChrome({
    publishesDockSlotClearance: false,
    registersDockShortcuts:
      isFullscreenPlacement && props.ownsDockShortcuts !== false,
  });
  // Narrowed on `props.placement` directly (not a destructured alias) so
  // TypeScript proves `props.shellChrome` is defined in the docked branch —
  // no non-null assertion (station#4460 review M3).
  const chrome =
    props.placement === 'fullscreen' ? localShellChrome : props.shellChrome;
  const recoverAuth = useChatAuthRecovery();
  const requestAuth = onRequestAuth ?? recoverAuth;
  const composerMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const activeWorkPanelTriggerRef = useRef<HTMLElement | null>(null);
  const composerAgentTriggerRef = useRef<HTMLButtonElement>(null);
  const inboxTriggerRef = useRef<HTMLButtonElement>(null);
  // Get data from contexts
  const { apiBase } = useApiBase();
  const workObservation = useWorkObservation();
  const requestAuthority = useHostRequestAuthorityScope();
  const {
    namespace: authorityNamespace,
    observation: authorityObservation,
    status: authorityStatus,
  } = useAuthorityPersistence();
  // Inbox rows warm this Station's transcript windows under the same key the
  // dock's readers use (`useTranscriptWindowPrefetch`).
  const transcriptPrefetchTarget = useMemo(
    () => ({
      apiBase,
      ...(requestAuthority ? { requestScope: requestAuthority } : {}),
      namespace: authorityNamespace,
    }),
    [apiBase, requestAuthority, authorityNamespace],
  );
  // #3159: inbox rows drag a conversation reference under this scope;
  // stable across renders for the inbox panel's `memo()`.
  const [pendingGoalSend, setPendingGoalSend] = useState<{
    sessionId: string;
    /** Absent: only stage `files` into the new chat's composer. */
    prompt?: string;
    ambientContext?: string;
    authority: typeof requestAuthority;
    /** Start's files: staged by this chat's own intake before the send. */
    files?: File[];
    /** #4406: a re-sent message's own attachments, sent with its prompt. */
    attachments?: FileAttachment[];
    several?: Pick<
      BackgroundDraftStartRequest,
      'run' | 'abandon' | 'isCurrent'
    >;
    /**
     * A start held for a sign-in: told whether its first send was admitted
     * (`verified`) or refused, left unanswered or never made (`refused`).
     */
    onBoundSend?: (result: 'verified' | 'refused') => void;
  } | null>(null);
  const boundSend = useBoundSendOwnership(pendingGoalSend);
  const { captureCredentialEvidence } = useConnections();
  const mentionCredentialEvidence = captureCredentialEvidence();
  const mentionAuthority = mentionCredentialEvidence
    ? durableMentionAuthority({
        apiBase: mentionCredentialEvidence.origin,
        connectionId: mentionCredentialEvidence.connectionId,
        authorityGeneration: mentionCredentialEvidence.authorityGeneration,
        credentialState: mentionCredentialEvidence.credentialState,
      })
    : null;
  const timelineSourceRef = useRef<string | null>(null);
  const {
    // Legacy placement preference remains exposed to the Chat settings
    // surface until shell chrome absorbs that control. // #928 step 3
    dockMode,
    activeChat: dockActiveChat,
    pathname,
    navigate,
    updateParams,
    setActiveChat: setDockChat,
    setDockState,
    setProject,
    setLayout,
    lastDockMaximized,
    collapseMaximizedDock,
  } = useNavigation();
  const activeChat = inChatsRoute ? chatsRouteId : dockActiveChat;
  const selectChatsRouteChat = useCallback(
    (id: string | null, history?: 'replace' | 'replace-empty') => {
      const path = getPathForView({
        type: 'chats',
        chatId: id ?? undefined,
        usage: usageRoute || undefined,
      });
      const currentPath = navigationStore.getSnapshot().pathname;
      if (path && path !== currentPath)
        navigate(
          path,
          { chat: null },
          {
            replace:
              history === 'replace' ||
              (history === 'replace-empty' && currentPath === '/chats'),
          },
        );
    },
    [navigate, usageRoute],
  );
  const backToChats = useCallback(() => {
    if (navigationStore.adjacentLocation(-1)?.pathname === '/chats')
      window.history.back();
    else selectChatsRouteChat(null, 'replace');
  }, [selectChatsRouteChat]);
  const setActiveChat = inChatsRoute ? selectChatsRouteChat : setDockChat;
  const dismissPhoneLayer = useDismissPhoneLayer();
  const showSurface = useShowSurface();
  // Placement and viewport are shell chrome (station#4460)
  // — read from `chrome` (the shared ambient instance when docked, this
  // placement's own instance when full-screen) rather than a second local
  // derivation, so Chat, Home and Activity never disagree about them.
  const { isDockOpen, isDockMaximized, isMobile, effectiveDockSlotPlacement } =
    chrome;
  const agents = useAgents();
  const agentsLoaded = useAgentsLoaded();
  const {
    projects,
    isConfirmedLoaded: projectsConfirmed,
    isLoading: projectsLoading,
  } = useProjects();
  const { showToast, upsertToast, dismissToast } = useToast();
  // station#3687 seams 3/5: an inbox click that opened nothing says so.
  const showInboxOpenFailure = useCallback(
    (message: string) => void showToast(message, { tone: 'error' }),
    [showToast],
  );
  const invalidate = useInvalidateQuery();
  // station#4525 review MED-3: the New Chat modal's project-step default,
  // for the ambient dock, falls back to this (the route-level "project I
  // am currently viewing") only when there is no shell-owned binding —
  // restoring the pre-station#4525 behavior for a user who has never bound
  // one. See `resolveNewChatModalDefaultProjectSlug`.
  const { projectSlug: routeActiveProjectSlug } = useActiveProject();
  const {
    models: availableModels,
    isLiveConfirmed: globalModelsLiveConfirmed,
    modelsLoading: globalModelsLoading,
    modelsFetching: globalModelsFetching,
    modelsFailed: globalModelsFailed,
  } = useModelsCatalog();
  const appConfig = useConfig();
  const { isMac } = useKeyboardShortcuts();
  const defaultFontSize =
    appConfig?.defaultChatFontSize ?? CONFIG_DEFAULTS.defaultChatFontSize;

  // A full-screen layout is a placement of this exact controller, not a
  // maximized dock. It remains usable when the ambient dock is collapsed and
  // intentionally leaves that dock's persisted snap state untouched.
  // Fullscreen remains a surface-side placement API during the staged
  // inversion; the region-owned dock branch now arrives through `chrome`.
  // #928 step 5
  const isPaneOpen = isFullscreenPlacement || isDockOpen;
  const isPaneMaximized = isFullscreenPlacement || isDockMaximized;

  // Derive sessions first so activeSessionCount is available for useChatDockState
  const [projectFilter, _setProjectFilter] = useState<string | null>(null);
  const hasImmutableProjectScope =
    isFullscreenPlacement && props.conversationScope !== 'ambient';
  const scopedProjectSlug = hasImmutableProjectScope
    ? projectSlug
    : projectFilter;
  const setProjectFilter = useCallback(
    (nextProjectSlug: string | null) => {
      if (!hasImmutableProjectScope) _setProjectFilter(nextProjectSlug);
    },
    [hasImmutableProjectScope],
  );
  const [newChatProjectOverride, setNewChatProjectOverride] = useState<{
    slug: string | null;
    name: string;
    composerDraft?: ProjectChatComposerDraft;
  } | null>(null);
  // The Project the open New chat draft was opened for, set each render below.
  const newChatScopeRef = useRef('');
  // Scope is a dock presentation filter over the active tabs, not a separate
  // inventory. Keep the unfiltered source for a new sidebar request: React
  // has not applied `_setProjectFilter` yet while that handler is selecting
  // the latest matching tab.
  // The dock and its Inbox are global surfaces. A route-selected Agent (for
  // example while editing /agents/codex) is page context, not a hidden dock
  // filter; applying it here made the header count disagree with the global
  // Inbox rows. Explicit Project scope remains a presentation filter below.
  const allSessions = useDerivedSessions(apiBase, null);
  const sessions = useMemo(
    () =>
      scopedProjectSlug
        ? allSessions.filter(
            (session) => session.projectSlug === scopedProjectSlug,
          )
        : allSessions,
    [allSessions, scopedProjectSlug],
  );
  // Stabilized for `ChatDockInboxPanel`'s `memo()` wrap (review r1 MEDIUM
  // finding): mapping `sessions` inline at the call site allocated a new
  // array every render, which defeats `React.memo`'s shallow prop
  // comparison regardless of the wrap.
  const openInboxChatSessionIds = useMemo(
    () => sessions.map((session) => session.id),
    [sessions],
  );
  // UX audit T5: the query's own state travels with its data. `data` defaults
  // to `[]` while the read is pending or failed, and the dock used to read
  // that empty array as "this session does not exist on the server".
  // `isFetching` is read only when the view model needs it: the list is read
  // again about once a second while any session runs, and reading the flag
  // here re-rendered the whole dock as each of those reads started and ended.
  const orchestrationSessionsQuery = useOrchestrationSessionsQuery(
    useOpenTurnCheck(allSessions),
  );
  const {
    data: orchestrationSessions = [],
    status: orchestrationSessionsStatus,
    isError: orchestrationSessionsFailed,
    error: orchestrationSessionsError,
    refetch: refetchOrchestrationSessions,
    isFetchedAfterMount: orchestrationSessionsFetchedAfterMount,
  } = orchestrationSessionsQuery;
  const orchestrationSessionsFetching = () =>
    orchestrationSessionsQuery.isFetching;
  // The inbox rows' hover cards resolve git facts against the row's local
  // session working directory — the one derivation Home's rows share.
  const gitLocationByThreadId = useGitLocationByThreadId();
  // The sidebar's project colours, so a row's swatch matches its project.
  const projectAccentBySlug = useProjectAccents();
  const projectIconBySlug = useProjectIcons();
  // archive#3391: the inboxes name models through the catalog, as Home does.
  const { resolveModelLabel } = useCatalogModelLabel();
  // The one inbox derivation, shared with the sidebar's Open-chats rows.
  const durableTasks = useTasksQuery();
  // Tasks are held back until their wording has loaded (#5057).
  const durableTaskStatus = useHomeTaskStatus(durableTasks.data);
  // RD-7: remote work and the host's conversations are the owner's.
  const stationMember = useIsStationMember();
  const remoteBlocked =
    stationMember || remoteInventoryBlocked(authorityObservation);
  const remoteInboxSessions = useRemoteSessionsQuery({
    ...stationViewReadQueryOptions,
    enabled: !remoteBlocked,
  });
  const remoteInboxUnavailable =
    remoteBlocked || isRemoteInventoryUnavailable(remoteInboxSessions.error);
  const inboxItems = useInboxWorkItems(
    agents,
    orchestrationSessions,
    resolveModelLabel,
    durableTasks.data,
    remoteInboxUnavailable ? undefined : remoteInboxSessions.data?.environments,
  );
  const inventoryQuery = useConversationInventoryQuery({
    enabled: !stationMember,
  });
  const inventory = stationMember ? undefined : inventoryQuery;
  useConversationActivityFeed({
    sessions: orchestrationSessions,
    sessionsFetchedAfterMount: orchestrationSessionsFetchedAfterMount,
    conversations: inventory?.data,
    conversationsFetchedAfterMount: inventory?.isFetchedAfterMount ?? false,
  });
  const taskItemsPending =
    orchestrationSessionsStatus === 'pending' ||
    durableTasks.isPending ||
    durableTaskStatus.pending ||
    inventory?.isLoading ||
    remoteInboxSessions.isLoading ||
    !agentsLoaded;
  const remoteInboxFailed =
    remoteInboxSessions.isError && !remoteInboxUnavailable;
  const taskItemsFailed =
    orchestrationSessionsFailed ||
    inventory?.isError ||
    durableTasks.isError ||
    remoteInboxFailed;
  const refetchInventory = inventory?.refetch;
  const refetchTasks = durableTasks.refetch;
  const refetchRemote = remoteInboxSessions.refetch;
  const refreshInbox = useCallback(
    async (recover: boolean) => {
      if (!requestAuthority?.isCurrent()) {
        throw new Error('The Station connection changed');
      }
      if (recover) resyncOrchestrationEventStream(apiBase);
      await refreshListQueries(
        refetchOrchestrationSessions,
        ...(refetchInventory ? [refetchInventory] : []),
        refetchTasks,
        ...(remoteInboxUnavailable
          ? []
          : [optionalRemoteInventoryRefetch(refetchRemote)]),
      );
    },
    [
      apiBase,
      requestAuthority,
      refetchOrchestrationSessions,
      refetchInventory,
      refetchTasks,
      refetchRemote,
      remoteInboxUnavailable,
    ],
  );
  const inboxRefresh = useListRefresh({
    scope: JSON.stringify([apiBase, requestAuthority?.authorityKey]),
    enabled: Boolean(requestAuthority),
    refresh: refreshInbox,
  });
  // Fed by `WorkListsUpdatingProbe` below and read only by the inbox status.
  const [inboxUpdating] = useState(createUpdatingSource);
  // The newest answer any of the lists gave: what "As of 4:52 PM" says when a
  // later refresh fails and the rows are the ones already held.
  const inboxHeldSince = Math.max(
    inventory?.dataUpdatedAt ?? 0,
    durableTasks.dataUpdatedAt ?? 0,
  );
  // Retry is offered unless a read that failed names a refusal Retry cannot fix.
  const inboxRetryableNow = inboxRetryable({
    inventory: inventory?.error,
    tasks: durableTasks.error,
    remote: remoteInboxSessions.error,
    orchestration: orchestrationSessionsError,
  });
  const inboxSync = useMemo(
    () => ({
      retryable: inboxRetryableNow,
      failed: taskItemsFailed,
      pending: taskItemsPending,
      updating: inboxUpdating,
      refresh: requestAuthority ? inboxRefresh : undefined,
      heldSince: inboxHeldSince,
    }),
    [
      inboxRetryableNow,
      inboxHeldSince,
      taskItemsFailed,
      taskItemsPending,
      inboxUpdating,
      inboxRefresh,
      requestAuthority,
    ],
  );
  const { mutate: acknowledgeConversation } =
    useAcknowledgeConversationMutation();
  const inventoryById = useMemo(
    () =>
      new Map(
        (inventory?.data ?? []).map((conversation) => [
          conversation.id,
          conversation,
        ]),
      ),
    [inventory?.data],
  );
  // Which Automation owns each listed chat, for the inbox rows' Automation
  // tag (kept off the work items: see `OwningAutomations`).
  const owningAutomations = useMemo(
    () =>
      new Map(
        [...inventoryById].flatMap(([id, conversation]) =>
          conversation.automation
            ? [[id, conversation.automation] as const]
            : [],
        ),
      ),
    [inventoryById],
  );
  // #3159: publish which conversations a message may reference (the
  // inventory's `referenceEligibility`) for this Station, so Activity and
  // inbox rows can offer themselves as drag sources onto a composer.
  const referenceApiBase = requestAuthority?.apiBase;
  useEffect(() => {
    if (referenceApiBase === undefined) return;
    return publishReferenceableConversations({
      apiBase: referenceApiBase,
      ids: new Set(
        [...inventoryById.values()]
          .filter((conversation) => conversation.referenceEligibility?.eligible)
          .map((conversation) => conversation.id),
      ),
    });
  }, [referenceApiBase, inventoryById]);
  // The chats open in this tab as the inbox lists them, for the context
  // meter's membership check.
  const openChatRows = useMemo(
    () => openChatInboxRows(inboxItems),
    [inboxItems],
  );
  // The inventory's per-conversation facts (last view, finish time, engines
  // run) are presentation layered on the shared items; no status word reads
  // them.
  const taskItems = useMemo(
    () => withConversationInventory(inboxItems, inventoryById),
    [inboxItems, inventoryById],
  );
  const acknowledgeTaskConversation = useCallback(
    (item: {
      id: string;
      conversationUpdatedAt?: string;
      readVersion?: number;
    }) => {
      if (!item.conversationUpdatedAt) return;
      acknowledgeConversation({
        conversationId: item.id,
        updatedAt: item.conversationUpdatedAt,
        ...(item.readVersion === undefined
          ? {}
          : { readVersion: item.readVersion }),
      });
    },
    [acknowledgeConversation],
  );
  const activeSessionCount = sessions.filter(isSessionWorkActive).length;

  // Dock CHROME (snap/geometry/dragging) lives in `chrome` now — owned by
  // the persistent DockShell (or, for a full-screen placement, this
  // placement's own local instance), never reset by an ambient occupant
  // switch. Aliased to the SAME names the rest of this component already
  // used them by, so the (large, pre-existing) body below needed no further
  // changes.
  const {
    dockSnap,
    dockHeight,
    applyDockSnap,
    toggleDockMaximize,
    restoreDockFromMaximized,
    restoreDockToDocked,
    onHeaderDragPointerDown,
    onHeaderDragClickCapture,
    // A drag that starts from Collapsed previews the real body at the live
    // pointer height without committing the open/half navigation state — the
    // release snap is the only owner of that transition. Derived once inside
    // `useDockShellChrome` (station#4460 review L4), not re-derived here, so
    // `DockShell` and this occupant can never disagree about it mid-render.
    isCollapsedDragPreview,
    // station#4525: the dock's own remembered project binding — destructured
    // (not read through `chrome.foo`) so these stay the SAME stable
    // `useCallback` references `useDockShellChrome` returns, matching every
    // other chrome field aliased here.
    activeProjectSlug: dockChromeProjectSlug,
    setActiveProjectSlug,
  } = chrome;
  // The dock body is on screen: open, or previewing a drag from Collapsed.
  const workspaceShown = isPaneOpen || isCollapsedDragPreview;

  // Idle auto-collapse: collapse an open, idle dock down to the Collapsed bar.
  // This reuses the Collapsed snap path so the bar and its drag/resize handle
  // stay mounted on-screen — the dock never hides or translates off-screen.
  const handleAutoCollapse = useCallback(() => {
    applyDockSnap('collapsed');
  }, [applyDockSnap]);

  // Consolidated UI state — occupant-owned display preferences only; dock
  // chrome moved to `chrome` above (station#4460).
  const {
    chatFontSize,
    showNewChatModal,
    setShowNewChatModal: setShowNewChatModalState,
    showSessionPicker,
    setShowSessionPicker,
    activeSessionId: selectedSessionId,
    setActiveSessionId,
    resetAutoHide,
  } = useChatDockState({
    defaultFontSize,
    isDockOpen: isPaneOpen,
    isDockMaximized: isPaneMaximized,
    activeSessionCount,
    onAutoCollapse: handleAutoCollapse,
  });

  const selectedSession = allSessions.find(
    (session) => session.id === selectedSessionId,
  );
  const [backgroundDraftStarts, setBackgroundDraftStarts] = useState<
    BackgroundDraftStartRequest[]
  >([]);
  const activeSessionId =
    inChatsRoute &&
    (!chatsRouteId ||
      (selectedSessionId !== chatsRouteId &&
        selectedSession?.conversationId !== chatsRouteId))
      ? null
      : selectedSessionId;

  // A non-tab recovery is still committed UI state (not a toast). It is used
  // only when Station cannot safely hydrate an existing transcript into a
  // tab; once a tab exists its `conversationOpenState` is the canonical copy.
  const [conversationOpenRecovery, setConversationOpenRecovery] =
    useState<ConversationOpenRecovery | null>(null);
  // Read by a failed picker retry, which keeps the server's last answer on
  // what this caller may do; a ref so the open callback stays stable.
  const conversationOpenRecoveryRef = useRef(conversationOpenRecovery);
  conversationOpenRecoveryRef.current = conversationOpenRecovery;

  // #869 / #1298: a maximized dock is opaque and full-height, so navigating
  // to another part of the app changed the view *underneath* it and nothing
  // moved — from the user's side the click did nothing. `chrome.restoreDockToDocked`
  // (and the pathname-watching effect that drives it on every plain route
  // change) now lives in `useDockShellChrome` — this is the one remaining
  // explicit-seam caller (#1298), for a navigation that only changes a query
  // param and so never fires that effect's pathname delta.
  //
  // #1298: a pathname-only backstop misses a real case — a dock-owned
  // surface (an inbox row, the project badge, a delegation toast) can
  // navigate to a route that is ALREADY the current pathname with just a
  // different query param (e.g. two inbox rows that both fall back to
  // the Activity region for a session Station can't rehydrate, each
  // naming a different session). The effect above only fires on a pathname
  // CHANGE, so that case would never collapse the dock even though the
  // content underneath it just changed. Call this explicitly at each such
  // seam instead of only reacting to `pathname`.
  const collapseDockForNavigation = useCallback(() => {
    if (!isFullscreenPlacement && isDockMaximized) restoreDockToDocked();
  }, [isDockMaximized, isFullscreenPlacement, restoreDockToDocked]);
  const notifyTaskStarted = useTaskStartedNotice(collapseDockForNavigation);

  const childChatController = useRef<ChildChatController | null>(null);
  const hostSessionRef = useRef<WorkingParent | null>(null);
  const heldChildIntentRef = useRef<(() => void) | null>(null);
  const readerIntent = useRef(0);
  const pendingReaderOpen = useRef<{ accepted: boolean } | null>(null);
  const cancelReaderOpen = useCallback(() => {
    readerIntent.current += 1;
    pendingReaderOpen.current = null;
  }, []);
  useEffect(
    () => () => {
      // Accepted cross-project opens finish binding after this pane unmounts.
      if (!pendingReaderOpen.current?.accepted) cancelReaderOpen();
    },
    [cancelReaderOpen],
  );
  const cancelReaderOpenAndChildren = useCallback(() => {
    cancelReaderOpen();
    heldChildIntentRef.current?.();
    childChatController.current?.reset();
  }, [cancelReaderOpen]);
  const beginReaderOpen = useCallback(
    (callerCurrent?: () => boolean) => {
      cancelReaderOpenAndChildren();
      const intent = readerIntent.current;
      const navigation = navigationStore.getSnapshot();
      const generation = workObservation?.streamEpochGeneration();
      const request = { accepted: false };
      pendingReaderOpen.current = request;
      const dataCurrent = () =>
        requestAuthority?.isCurrent() !== false &&
        workObservation?.streamEpochGeneration() === generation &&
        callerCurrent?.() !== false;
      const ownsRequest = () =>
        readerIntent.current === intent && dataCurrent();
      const selectionCurrent = () => {
        const current = navigationStore.getSnapshot();
        return (
          readerIntent.current === intent &&
          (request.accepted ||
            (current.activeChat === navigation.activeChat &&
              current.pathname === navigation.pathname))
        );
      };
      return {
        dataCurrent,
        ownsRequest,
        current: () => selectionCurrent() && dataCurrent(),
        shouldRetry: () =>
          selectionCurrent() &&
          requestAuthority?.isCurrent() !== false &&
          workObservation?.streamEpochGeneration() !== generation,
        accept: () => {
          request.accepted = true;
        },
        finish: () => {
          if (pendingReaderOpen.current === request)
            pendingReaderOpen.current = null;
        },
      };
    },
    [cancelReaderOpenAndChildren, requestAuthority, workObservation],
  );
  const previewFlags = useSurfaceVisibilityFlags();
  const chatWorkspace = previewFlags.has('chat-workspace');
  // On a folded display the Inbox snaps to the crease (measured on the
  // workspace row), and without the Inbox the reader moves off it
  // (`.fold-avoid-crease`).
  const workspaceRowRef = useRef<HTMLDivElement>(null);
  const [inboxAvailableWidth, setInboxAvailableWidth] = useState(0);
  useLayoutEffect(() => {
    const workspace = workspaceRowRef.current;
    if (!chatWorkspace || isMobile || !workspaceShown || !workspace) return;
    const measure = () => setInboxAvailableWidth(workspace.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [chatWorkspace, isMobile, workspaceShown]);
  // Leave room for the reader's controls when the column is opened or resized.
  const inboxMaxWidth = Math.min(480, inboxAvailableWidth - 400);
  const previewDockInbox = chatWorkspace && !isMobile && !inChatsRoute;
  const previewInboxColumn = previewDockInbox && inboxMaxWidth >= 240;
  const compactDesktopInbox = previewDockInbox && !previewInboxColumn;
  const { setDeviceSetting } = useDeviceSettingsActions();
  // A cold load names a chat the store already holds before the dock makes
  // it the working chat. A child request waits for that, so its parent is
  // matched against the chat it was opened from.
  const requestedChatKey = useMemo(
    () =>
      activeChat
        ? uniqueChatKey(
            Object.fromEntries(
              allSessions.map((session) => [session.id, session]),
            ),
            activeChat,
          )
        : undefined,
    [activeChat, allSessions],
  );
  const transcriptChatLink = isTranscriptChatLinkEntry();
  const readerEntry = readerNavigationEntryIndex(window.history.state);
  const workingParentPending =
    requestedChatKey !== undefined && activeSessionId === null;
  const {
    importedSessionId,
    readerSurfaceIntent,
    readerIntentPending,
    consumeChildIntent,
    setImportedSessionId,
    onOpenInboxSession,
    newChatRequestEpoch,
    newChatRequest,
    newChatRestoresKept,
    keptNewChatTextFor,
    reserveNewChatText,
    takeNewChatBoundStart,
    onDraftFirstSend,
    reportNewChatDraft,
    newChatDraftHasContent,
    setShowNewChatModal,
    isInboxOpen,
    inboxPresence,
    toggleInbox,
    isCommandLauncherOpen,
    setIsCommandLauncherOpen,
    openCommandLauncher,
    isDelegationLauncherOpen,
    setIsDelegationLauncherOpen,
    openDelegationLauncher,
    activeWorkPanel,
    setActiveWorkPanel,
    mobileInboxOpen,
    setMobileInboxOpen,
    isBackgroundTasksOpen,
    setIsBackgroundTasksOpen,
    backgroundTasksTriggerRef,
    restoreComposerMenuFocus,
  } = useChatDockOverlays({
    isMobile,
    hasConversationIntent: Boolean(activeChat),
    transcriptChatLink,
    onReaderIntent: cancelReaderOpenAndChildren,
    hostSessionRef,
    workingParentPending,
    // A failed read ends the wait too: the request then opens the record.
    chatMembershipPending: orchestrationSessionsStatus === 'pending',
    heldChildIntentRef,
    composerMenuTriggerRef,
    setDeviceSetting,
    setShowNewChatModalState,
    newChatScopeRef,
  });
  const { workspaceWidth, bookPanels } = useChatWorkspacePreview();
  const mobileInboxShown = (isMobile || compactDesktopInbox) && mobileInboxOpen;
  const wasPreviewInboxColumn = useRef(previewInboxColumn);
  useLayoutEffect(() => {
    const wasColumn = wasPreviewInboxColumn.current;
    wasPreviewInboxColumn.current = previewInboxColumn;
    if (isMobile || !chatWorkspace || wasColumn === previewInboxColumn) return;
    if (previewInboxColumn) {
      if (mobileInboxOpen) setDeviceSetting('inboxOpen', true);
      setMobileInboxOpen(false);
    } else if (
      isInboxOpen &&
      !bookPanels &&
      // A page's own chat stays when a panel opens beside it, as in Chats.
      !(isFullscreenPlacement && activeChat) &&
      !readerRef.current?.contains(document.activeElement)
    ) {
      setMobileInboxOpen(true);
    }
  }, [
    activeChat,
    bookPanels,
    chatWorkspace,
    isFullscreenPlacement,
    isInboxOpen,
    isMobile,
    mobileInboxOpen,
    previewInboxColumn,
    setDeviceSetting,
    setMobileInboxOpen,
  ]);
  const [mobileInboxToolsHost, setMobileInboxToolsHost] =
    useState<HTMLDivElement | null>(null);
  const [isChildReaderOpen, setIsChildReaderOpen] = useState(false);
  const [mapCovered, setMapCovered] = useState(false);
  const readerCovered =
    mobileInboxShown || mapCovered || showNewChatModal || isChildReaderOpen;
  useLayoutEffect(() => {
    if (isMobile) setMobileInboxOpen(!activeChat && !showNewChatModal);
  }, [activeChat, isMobile, showNewChatModal, setMobileInboxOpen]);
  const closeMobileInbox = useCallback(() => {
    cancelReaderOpen();
    if (!activeChat && activeSessionId && !importedSessionId)
      setActiveChat(
        activeChatDurableId(
          activeSessionId,
          activeChatsStore.getSnapshot()[activeSessionId],
        ),
        'replace',
      );
    setMobileInboxOpen(false);
  }, [
    cancelReaderOpen,
    activeChat,
    activeSessionId,
    importedSessionId,
    setActiveChat,
    setMobileInboxOpen,
  ]);
  const toggleMobileInbox = useCallback(() => {
    cancelReaderOpen();
    if (!isPaneOpen) {
      setMobileInboxOpen(true);
      if (!isFullscreenPlacement) applyDockSnap('half');
    } else if (mobileInboxShown) closeMobileInbox();
    else setMobileInboxOpen(true);
  }, [
    isPaneOpen,
    isFullscreenPlacement,
    applyDockSnap,
    setMobileInboxOpen,
    cancelReaderOpen,
    mobileInboxShown,
    closeMobileInbox,
  ]);
  // A phone's sidebar asks for what this bar's Chats control does.
  useEffect(
    () =>
      subscribeChatListRequests(() => {
        if (!mobileInboxShown) toggleMobileInbox();
      }),
    [mobileInboxShown, toggleMobileInbox],
  );
  useEffect(
    () =>
      fullscreenOnScreen && !readerCovered
        ? registerFullscreenChatSurface()
        : undefined,
    [fullscreenOnScreen, readerCovered],
  );

  // #3042/#3043: the inbox rows' status facts, derived beside `taskItems`
  // (never carried on them).
  const sideChatsEnabled = previewFlags.has(SIDE_CHATS_PREVIEW);
  const severalModelsEnabled = previewFlags.has('several-model-start');
  const startAnotherEnabled = previewFlags.has('send-and-start-another');
  const severalModelsEnabledRef = useRef(severalModelsEnabled);
  const startAnotherEnabledRef = useRef(startAnotherEnabled);
  const severalStartLifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!requestAuthority) return;
    const lifetime = new AbortController();
    severalStartLifetime.current = lifetime;
    return () => {
      severalStartLifetime.current = null;
      lifetime.abort();
    };
  }, [requestAuthority]);
  useLayoutEffect(() => {
    severalModelsEnabledRef.current = severalModelsEnabled;
    startAnotherEnabledRef.current = startAnotherEnabled;
  }, [severalModelsEnabled, startAnotherEnabled]);
  const workFactSources = useMemo(
    () => ({ tasks: durableTasks.data ?? [], inventoryById }),
    [durableTasks.data, inventoryById],
  );
  const recordedFacts = useWorkFacts(
    taskItems,
    orchestrationSessions,
    workFactSources,
  );
  const needs = useNeedsYou();
  const workFacts = useMemo(
    () => withOpenRequests(taskItems, recordedFacts, needs),
    [taskItems, recordedFacts, needs],
  );
  // The side chat actions are defined with the fork actions, far below the
  // composer and the menu that offer them.
  // The live value of the preview, for work that began under an older render.
  const sideChatsEnabledRef = useRef(sideChatsEnabled);
  const sideChatActionsRef = useRef<{
    start: () => string | undefined;
    openParent: () => void;
  }>({
    start: () => undefined,
    openParent: () => undefined,
  });

  const rehydrateSessions = useRehydrateSessions(apiBase);
  const inspectorInline = inChatsRoute && !isMobile && workspaceWidth >= 800;
  const chatViewInputs = {
    activeSessionId,
    availableModels,
    globalModelsLoading,
    globalModelsLiveConfirmed,
    globalModelsFetching,
    globalModelsFailed,
    agents,
    sessions,
    orchestrationSessions,
    orchestrationSessionsStatus,
    orchestrationSessionsFetching,
  };
  const chatView = useChatDockViewModel(chatViewInputs);
  const {
    chatEngineConnection,
    activeSession,
    activeOrchestrationSession,
    activeOrchestrationSessionRead,
    retryRemoteSessionRead,
    activeSessionForHook,
    agentDefaultModelId,
    agentApprovalModeDefault,
    toolPolicyDelivery,
    effectiveModels,
    fileAttachmentsSupported,
    gitStatus,
    modelSupportsAttachments,
    modelProviderLabel,
    modelProviders,
    modelConnections,
    modelsLoading,
    modelsStale,
    modelsChecking,
    modelsPartial,
    sessionCodingLayout,
    sessionDisplayCwd,
    sessionCwdManaged,
    sessionProjectName,
    conversationConnection,
    conversationAgents,
  } = chatView;
  // The picker offers all Station connections. Their identical alias IDs can
  // name different models, so only this chat's binding can describe its model.
  const identityProviderId =
    activeSessionForHook?.executionMode === EXECUTION_MODE.STATION
      ? activeSessionForHook.providerId
      : undefined;
  const identityModels = useMemo(
    () =>
      identityProviderId
        ? effectiveModels.filter(
            (model) => model.providerId === identityProviderId,
          )
        : effectiveModels,
    [effectiveModels, identityProviderId],
  );
  // One model has one name in this chat: its bar, its message box and the lines
  // under its answers read the same list. An earlier answer's model, from
  // another engine, is looked up in all of them.
  const modelName = useCallback(
    (modelId: string | null | undefined) =>
      identityModels.some(
        ({ id, originalId }) => id === modelId || originalId === modelId,
      )
        ? shortModelLabel(
            modelIdentityLabel(modelId, identityModels),
            identityModels.map((model) => modelOptionLabel(model)),
          )
        : resolveModelLabel(modelId),
    [identityModels, resolveModelLabel],
  );
  // The person asked to go to an approval's chat (the queue card): when it
  // is this dock's chat, covered by the phone's Chats list, uncover it.
  useEffect(() => {
    if (!mobileInboxShown || !activeSession) return;
    const threads = new Set(
      [
        activeSession.id,
        activeSession.conversationId,
        activeSession.currentSessionId,
        activeSession.conversationActivity?.openTurn?.threadId,
      ].filter((id): id is string => Boolean(id)),
    );
    const onOpen = (event: Event) => {
      const threadId = (event as CustomEvent<RevealApprovalDetail>).detail
        ?.threadId;
      if (threadId && threads.has(threadId)) closeMobileInbox();
    };
    window.addEventListener(OPEN_APPROVAL_CHAT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_APPROVAL_CHAT_EVENT, onOpen);
  }, [mobileInboxShown, activeSession, closeMobileInbox]);
  // station#1301 slice 1: the active session's running-background-task count,
  // for the tab bar's badge and the Agents rows' labels.
  const runningWorkCount = useChatBackgroundTasksRunningCount(
    activeSessionId,
    conversationConnection ?? apiBase,
    activeOrchestrationSession,
  );
  const hostConversation =
    !activeSession || chatBelongsToStation(activeSession);
  const agentCounts = useChatAgentCounts(
    activeSessionId,
    conversationConnection ?? apiBase,
    hostConversation ? orchestrationSessions : [],
  );
  const backgroundTasksRunningCount = agentCounts.running + agentCounts.waiting;

  useEffect(() => {
    if (!isFullscreenPlacement && activeSession?.taskShaping)
      setDockState(true, true);
  }, [activeSession?.taskShaping, isFullscreenPlacement, setDockState]);
  const handleReplayConversation = useCallback(() => {
    const sourceThreadId =
      activeSession?.currentSessionId ??
      activeSession?.conversationId ??
      activeSession?.id;
    if (
      !sourceThreadId ||
      !activeSession ||
      activeSession.replay ||
      !chatBelongsToStation(activeSession)
    )
      return;
    void import('../../hooks/orchestration/replay/controller')
      .then(({ openReplayFromThread }) =>
        openReplayFromThread({
          apiBase,
          sourceThreadId,
          agentSlug: activeSession.agentSlug,
          agentName: activeSession.agentName,
          title: activeSession.title,
          provider: activeSession.provider,
        }),
      )
      .catch((error: unknown) => {
        showToast(
          describeFailedAction(
            "Couldn't open the event replay.",
            describeStationFailure(error),
          ),
          { tone: 'error' },
        );
      });
  }, [activeSession, apiBase, showToast]);
  const inventoryChatStoreId = activeSession?.id;
  // The card's pull-request and Scheduled rows read this Station's own
  // per-conversation records; a chat another Station owns has none here.
  const sessionContextConversationId = hostConversation
    ? (activeSession?.conversationId ?? null)
    : null;
  const conversationCanMutate =
    activeSession && hostConversation
      ? canMutateConversation(activeSession)
      : false;
  // Whether the chat on screen is a side chat, and of which chat, is the
  // answer of its own conversation point read: not the loaded inventory page,
  // not a record of chats made in this tab. Until it answers the relation is
  // unknown, and the chat has neither a way back nor a side chat row.
  const sideChatRelation = useSideChatRelation({
    enabled: sideChatsEnabled && hostConversation,
    previewOn: sideChatsEnabled,
    apiBase,
    conversationId: activeSession?.conversationId,
  });
  const inventoryExecutionId = conversationCanMutate
    ? (activeSession?.currentSessionId ?? inventoryChatStoreId)
    : undefined;
  const inventoryProjectSlug = activeSession?.projectSlug;
  // #5869: a chat an automation rule started, or one its Agent delegated
  // to, keeps its work here: nothing continues it in another conversation
  // and nothing copies it elsewhere. Read from this chat's own Station for
  // the Session on screen, whatever its id (a continuation's is not a
  // Task's).
  const automationHeldReason = useAutomationChatHold(
    hostConversation && activeSession && !activeSession.replay
      ? (activeOrchestrationSession?.threadId ??
          activeSession.currentSessionId ??
          activeSession.id)
      : undefined,
    {
      apiBase,
      ...(requestAuthority ? { requestScope: requestAuthority } : {}),
    },
  );
  const automationChatHeld = Boolean(automationHeldReason);
  // The Automation whose dedicated runs land in this chat, from the
  // inventory row this chat is listed by.
  const activeOwningAutomation =
    hostConversation && activeSession?.conversationId
      ? inventoryById.get(activeSession.conversationId)?.automation
      : undefined;
  const conversationBoundaryDialogs = useConversationBoundaryDialogs({
    ...(automationHeldReason
      ? { successorBlockedReason: automationHeldReason }
      : {}),
    apiBase,
    activeSession: hostConversation ? activeSession : null,
    allSessions: allSessions.filter((session) => chatBelongsToStation(session)),
    forkViewId: activeSession?.id,
    forkScope: JSON.stringify([
      apiBase,
      requestAuthority?.authorityKey,
      pathname,
      scopedProjectSlug,
    ]),
    contextBoundaryAuthority:
      authorityStatus === 'verified' &&
      authorityNamespace &&
      authorityObservation &&
      requestAuthority
        ? {
            namespace: authorityNamespace,
            actorId: authorityObservation.principal.id,
            requestScope: requestAuthority,
            isCurrent: requestAuthority.isCurrent,
          }
        : undefined,
  });
  const {
    handoffSource,
    setHandoffSource,
    handoffDisabledReason,
    openConversationHandoff,
    forkSource,
    setForkSource,
    forkOperation,
    setForkOperation,
    forkAbortRef,
    forkGenerationRef,
    cancelFork,
    retireMarkedFork,
    beginForkIntent,
    isForkIntentCurrent,
    moveForkIntentToLiveView,
    selectForkDestination,
    contextResetSource,
    setContextResetSource,
    contextBoundaryLabel,
  } = conversationBoundaryDialogs;
  // New chat is a draft in this dock's body, so asking for one shows this
  // dock: expanded when collapsed, and over a phone layer as focusing a chat
  // is (`useChatDockActions.focusSession`). A full-screen placement is
  // already showing.
  const conversationSurfaceRef = useRef<HTMLDivElement>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const previousReader = useRef({
    inbox: mobileInboxShown,
    imported: importedSessionId,
    linked: transcriptChatLink,
    entry: readerEntry,
  });
  const linkedReaderDirection = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const previous = previousReader.current;
    previousReader.current = {
      inbox: mobileInboxShown,
      imported: importedSessionId,
      linked: transcriptChatLink,
      entry: readerEntry,
    };
    if (
      (previous.linked || transcriptChatLink) &&
      previous.entry !== undefined &&
      readerEntry !== undefined &&
      previous.entry !== readerEntry
    ) {
      linkedReaderDirection.current = Math.sign(readerEntry - previous.entry);
    }
    const inboxChanged = previous.inbox !== mobileInboxShown;
    const linkedReaderChanged =
      previous.imported !== importedSessionId &&
      linkedReaderDirection.current !== undefined;
    if (!inboxChanged && !linkedReaderChanged) return;
    const direction = inboxChanged
      ? mobileInboxShown
        ? -1
        : 1
      : linkedReaderDirection.current;
    linkedReaderDirection.current = undefined;
    if (
      !isMobile ||
      !isPaneOpen ||
      (isFullscreenPlacement && !fullscreenOnScreen) ||
      prefersReducedMotion()
    )
      return;
    let animation: Animation | undefined;
    const frame = requestAnimationFrame(() => {
      const incoming = mobileInboxShown
        ? workspaceRowRef.current?.querySelector<HTMLElement>('.mobile-inbox')
        : readerRef.current?.querySelector<HTMLElement>(
            '.child-chat-pane, .chat-dock__conversation-surface',
          );
      if (!incoming?.animate) return;
      animation = incoming.animate(
        [
          {
            opacity: 0,
            translate:
              direction === -1
                ? 'calc(-1 * var(--k-space-2)) 0'
                : 'var(--k-space-2) 0',
          },
          { opacity: 1, translate: '0 0' },
        ],
        {
          duration: motionTokenMs(getComputedStyle(incoming), '--motion-fast'),
          easing: 'ease-out',
        },
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      animation?.cancel();
    };
  }, [
    isMobile,
    isPaneOpen,
    isFullscreenPlacement,
    fullscreenOnScreen,
    mobileInboxShown,
    importedSessionId,
    readerEntry,
    transcriptChatLink,
  ]);
  const [mobileReaderHistoryId] = useState(() => {
    const marker = window.history.state?.[DIALOG_HISTORY_KEY];
    return typeof marker === 'string' &&
      marker.startsWith(MOBILE_READER_HISTORY_PREFIX)
      ? marker
      : `${MOBILE_READER_HISTORY_PREFIX}${randomCorrelationId()}`;
  });
  const readerHistoryHost = useDialogHistoryHost();
  const readerHistoryVisible = useRef(false);
  readerHistoryVisible.current =
    !inChatsRoute &&
    isMobile &&
    isPaneOpen &&
    (!isFullscreenPlacement || fullscreenOnScreen);
  useLayoutEffect(() => {
    if (
      inChatsRoute ||
      !isMobile ||
      !isPaneOpen ||
      (isFullscreenPlacement && !fullscreenOnScreen) ||
      (mobileInboxShown && !activeChat) ||
      !(activeChat || importedSessionId)
    )
      return;
    return registerDialogHistory(
      mobileReaderHistoryId,
      (reason) => {
        if (reason !== 'back') return;
        cancelReaderOpenAndChildren();
        setMobileInboxOpen(true);
        setActiveChat(null);
      },
      {
        get removed() {
          return (
            !readerHistoryVisible.current ||
            !workspaceRowRef.current?.isConnected ||
            Boolean(readerHistoryHost?.removed)
          );
        },
      },
      { adoptLiveEntry: true },
    );
  }, [
    inChatsRoute,
    isMobile,
    isPaneOpen,
    isFullscreenPlacement,
    fullscreenOnScreen,
    mobileInboxShown,
    activeChat,
    importedSessionId,
    mobileReaderHistoryId,
    readerHistoryHost,
    cancelReaderOpenAndChildren,
    setMobileInboxOpen,
    setActiveChat,
  ]);
  const workspaceFold = useFoldSplit(workspaceRowRef);
  const desktopInboxMaxWidth =
    previewInboxColumn && workspaceFold?.axis !== 'vertical'
      ? inboxMaxWidth
      : undefined;
  useFoldSplit(conversationSurfaceRef);
  // #5592: a draft the dock opened on its own because it had no chat to
  // show (no "No chat open" card). Dismissing it has nothing to go back to,
  // so the dock folds to its toolbar instead of reopening the same draft.
  // It keeps the dock's size: only a draft someone asked for takes a phone
  // to full height.
  const restingDraft = useRef(false);
  const inboxDraftReturnFocus = useRef<HTMLElement[] | null>(null);
  const canFocusDraft = useCallback(() => {
    const opener = inboxDraftReturnFocus.current?.[0];
    if (!restingDraft.current && !opener) return true;
    const focused = document.activeElement;
    if (!focused || focused === document.body)
      return !restingDraft.current || dockMayClaimPageFocus();
    const draft =
      conversationSurfaceRef.current?.querySelector('.new-chat-modal');
    return focused === opener || draft?.contains(focused) === true;
  }, []);
  // Set when that draft is dismissed: the dock is folding, so the pane must
  // not open another one before it has. Cleared once the pane is closed.
  const restingSuppressed = useRef(false);
  // The dock as it was before a draft unfolded it, or a phone draft forced it
  // to full height, so a dismissed draft puts it back and a started one opens
  // its chat at that size. Includes the maximize memory the forcing overwrote.
  const dockBeforeDraft = useRef<{
    open: boolean;
    maximized: boolean;
    remembered: boolean;
    forced: boolean;
  } | null>(null);
  const revealDockForDraft = useCallback(() => {
    if (isFullscreenPlacement) return;
    dismissPhoneLayer();
    // A phone shows the draft full height, as a chat: a half sheet cannot
    // hold the composer above the keyboard (it pushed Start off-screen).
    if (!isDockOpen || (isMobile && !isDockMaximized)) {
      dockBeforeDraft.current ??= {
        open: isDockOpen,
        maximized: isDockMaximized,
        remembered: lastDockMaximized,
        forced: isMobile,
      };
      setDockState(true, isMobile || lastDockMaximized);
    }
  }, [
    isFullscreenPlacement,
    dismissPhoneLayer,
    isDockOpen,
    isDockMaximized,
    setDockState,
    isMobile,
    lastDockMaximized,
  ]);
  const revealNewChatDraft = useEffectEvent(() => {
    if (showNewChatModal && !restingDraft.current) revealDockForDraft();
  });
  useEffect(() => {
    if (newChatRequestEpoch > 0) revealNewChatDraft();
  }, [newChatRequestEpoch]);
  // What the dock's title slot calls an open draft, as the draft names itself.
  const newChatDraftTitle = newChatRequest?.taskShaping
    ? 'New Task'
    : 'New chat';
  // Closes the draft without touching the dock's size: leaving it for a chat
  // (a tab, the inbox, a toast's Open, `?chat=`, Back/Forward to a chat) is
  // going to that chat, which must stay on screen.
  const closeNewChatDraft = useCallback(() => {
    dockBeforeDraft.current = null;
    setShowNewChatModal(false);
    setNewChatProjectOverride(null);
    setHandoffSource(null);
  }, [setShowNewChatModal, setHandoffSource]);
  // The draft's own dismissal (Escape, Back): the dock goes back
  // to the size it had before the draft forced it, maximize memory included.
  const dismissNewChatDraft = useCallback(() => {
    // The dock's own draft has nothing behind it to return to: the dock
    // folds to its toolbar rather than reopening the same draft. A draft
    // someone asked for returns to the dock as it was (its text kept).
    if (restingDraft.current) {
      // A full-screen layout has no toolbar to fold to. Keep its draft,
      // including unsent text, without changing the ambient dock.
      if (isFullscreenPlacement) return;
      restingDraft.current = false;
      restingSuppressed.current = true;
      dockBeforeDraft.current = null;
      closeNewChatDraft();
      // A dock open from this device's memory is not in the address
      // (`dock=open`), so closing it there changes nothing and would leave an
      // open dock with neither a chat nor a draft: fold the dock itself.
      if (navigationStore.getSnapshot().isDockOpen)
        setDockState(false, lastDockMaximized);
      else applyDockSnap('collapsed');
      return;
    }
    if (inboxDraftReturnFocus.current)
      applyReturnFocus(
        inboxDraftReturnFocus.current,
        conversationSurfaceRef.current?.querySelector<HTMLElement>(
          '.new-chat-modal',
        ),
      );
    const before = dockBeforeDraft.current;
    if (before && !before.forced) {
      // Left open with no chat behind the draft, the dock would put up its own
      // draft at once, and Escape would seem to do nothing.
      if (!isMobile) {
        restingSuppressed.current = true;
        setDockState(false, lastDockMaximized);
      }
    } else if (before) {
      if (!before.open) setDockState(false, before.remembered);
      else if (before.remembered) collapseMaximizedDock();
      else setDockState(true, false);
    }
    closeNewChatDraft();
  }, [
    applyDockSnap,
    closeNewChatDraft,
    isFullscreenPlacement,
    isMobile,
    setDockState,
    collapseMaximizedDock,
    lastDockMaximized,
  ]);
  // Another page is not Escape: the dock's own draft stays as it is, with its
  // text and files, and the dock keeps its size. Going to a chat leaves the
  // draft for that chat. A draft someone asked for, and any draft on a phone,
  // is dismissed as before.
  const keepRestingDraftForPage = useCallback(() => {
    if (!restingDraft.current || isMobile) return false;
    if (navigationStore.getSnapshot().activeChat) closeNewChatDraft();
    return true;
  }, [closeNewChatDraft, isMobile]);
  // A started draft is a chat now: the dock stays open at the size it had,
  // as opening any chat does (`focusSession`); the full height was the draft's.
  // Called before Start navigates, whose collapse of the draft's Back entry
  // then finds nothing to restore.
  // #4391: a phone keeps the started chat full screen, as a messaging app
  // does; the half-height peek left ~100px of transcript above the composer.
  const settleDockForStartedDraft = useCallback(() => {
    const before = dockBeforeDraft.current;
    dockBeforeDraft.current = null;
    if (isMobile) return;
    if (before?.forced && !before.maximized) setDockState(true, false);
  }, [isMobile, setDockState]);
  useEffect(() => {
    if (!showNewChatModal) dockBeforeDraft.current = null;
  }, [showNewChatModal]);
  // Folded by hand while the draft is open, the dock is the person's again:
  // reopening it is their choice, which Escape must not undo. Keyed on the dock
  // alone, because the draft appears a render before the dock it asks for opens.
  useEffect(() => {
    if (!isDockOpen && !dockBeforeDraft.current?.forced)
      dockBeforeDraft.current = null;
  }, [isDockOpen]);
  // Home's start composer steps aside for the ambient dock's draft, as it
  // does for a chat the dock shows; a full-screen pane's draft is its own.
  useEffect(() => {
    if (isFullscreenPlacement) return;
    publishDockNewChatDraftOpen(showNewChatModal);
    return () => publishDockNewChatDraftOpen(false);
  }, [isFullscreenPlacement, showNewChatModal]);
  // The draft covers the chat on screen, so going to a chat (a tab, an inbox
  // row, a shortcut, an opened conversation) leaves it as 'dismissed', with
  // its text.
  const newChatDraftOpen = useRef(showNewChatModal);
  newChatDraftOpen.current = showNewChatModal;
  const paneOpen = useRef(isPaneOpen);
  paneOpen.current = isPaneOpen;
  const leaveNewChatDraft = useCallback(() => {
    if (newChatDraftOpen.current) closeNewChatDraft();
  }, [closeNewChatDraft]);
  // A plain New chat (the header, Cmd+T, the inbox, the palette) while a
  // draft is open keeps that draft rather than wiping what it holds: it is
  // shown and its text box focused. A request carrying something (a prompt,
  // files, choices, a hand-off, a Task) still replaces it, except one that
  // asks to fill only an empty draft (`fillOnlyIfEmpty`): this pane's own
  // draft, text and attachments both, decides, and a draft with anything in
  // it is kept as a plain New chat keeps it.
  const requestNewChat = useCallback(
    (intent?: NewChatIntent, inboxOpener?: HTMLButtonElement) => {
      inboxDraftReturnFocus.current = inboxOpener
        ? captureReturnFocus(inboxOpener)
        : null;
      // Asked for, it is an ordinary draft now, whoever opened it.
      restingDraft.current = false;
      cancelReaderOpen();
      setMobileInboxOpen(false);
      if (
        newChatDraftOpen.current &&
        (!newChatIntentCarriesPayload(intent) ||
          (intent?.fillOnlyIfEmpty && newChatDraftHasContent()))
      ) {
        revealDockForDraft();
        requestAnimationFrame(() => {
          if (!canFocusDraft()) return;
          conversationSurfaceRef.current
            ?.querySelector<HTMLTextAreaElement>('.new-chat-modal textarea')
            ?.focus();
        });
        intent?.onDraftKept?.();
        return;
      }
      setShowNewChatModal(true, intent);
    },
    [
      revealDockForDraft,
      setShowNewChatModal,
      newChatDraftHasContent,
      cancelReaderOpen,
      setMobileInboxOpen,
      canFocusDraft,
    ],
  );
  // Leaving the draft is also derived from state: when anything moves the
  // dock to another chat (the `?chat=` sync, a toast's Open, browser
  // Back/Forward), the draft no longer stands in front of the chat it opened
  // over, so it is dismissed with its text. The fast paths above leave it
  // first; a fork's own open is still in flight, so it is never cut short.
  //
  // "Another chat" is by identity, not by raw id: the draft records every
  // name the covered chat goes by (its tab id, the `?chat=` pointer, its
  // conversation and execution ids), so a cold `?chat=` hydrating into its tab
  // after the draft opened, or a chat promoted to its conversation id, is the
  // same chat. A send admission moving the dock (`onSessionMigrate`) is not a
  // person going somewhere either; it re-anchors instead.
  const draftOpenedOver = useRef<{
    ids: Set<string>;
    imported: string | null;
  } | null>(null);
  const chatIdentityIds = useCallback(
    (id: string | null | undefined) => {
      if (!id) return [];
      const session = allSessions.find(
        (entry) =>
          entry.id === id ||
          entry.conversationId === id ||
          entry.currentSessionId === id,
      );
      return [
        id,
        session?.id,
        session?.conversationId,
        session?.currentSessionId,
      ].filter((value): value is string => Boolean(value));
    },
    [allSessions],
  );
  // Captured per request (its epoch), not per active-chat change.
  const captureDraftOpenedOver = useEffectEvent(() => {
    draftOpenedOver.current = {
      ids: new Set([
        ...chatIdentityIds(activeSessionId),
        ...chatIdentityIds(activeChat),
      ]),
      imported: importedSessionId,
    };
  });
  useEffect(() => {
    void newChatRequestEpoch;
    captureDraftOpenedOver();
  }, [newChatRequestEpoch]);
  const reanchorNewChatDraft = useCallback(
    (id: string) => {
      for (const name of chatIdentityIds(id))
        draftOpenedOver.current?.ids.add(name);
    },
    [chatIdentityIds],
  );
  useEffect(() => {
    const over = draftOpenedOver.current;
    if (!showNewChatModal || !over || forkOperation.pending) return;
    if (over.imported !== importedSessionId) {
      closeNewChatDraft();
      return;
    }
    if (!activeSessionId) return;
    const current = chatIdentityIds(activeSessionId);
    if (current.some((id) => over.ids.has(id))) {
      // Still the same chat: remember any name it has gained since.
      for (const id of current) over.ids.add(id);
      return;
    }
    closeNewChatDraft();
  }, [
    showNewChatModal,
    activeSessionId,
    importedSessionId,
    forkOperation.pending,
    chatIdentityIds,
    closeNewChatDraft,
  ]);
  // Covered selections can keep body-portaled quote controls alive.
  useEffect(() => {
    if (!readerCovered) return;
    const selection = window.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      conversationSurfaceRef.current?.contains(selection.anchorNode)
    )
      selection.removeAllRanges();
    if (isPaneOpen && (!isFullscreenPlacement || fullscreenOnScreen))
      return registerChatReaderCover();
  }, [readerCovered, isPaneOpen, isFullscreenPlacement, fullscreenOnScreen]);
  // station#4525: the dock header's project binding is DockShell-owned state
  // (`chrome.activeProjectSlug`), not a derivation of the active session's
  // own `projectSlug` — that derivation was the actual reset mechanism (see
  // the Phase-1 investigation on the issue): a docked Chat occupant remounts
  // on every occupant switch (`WorkspacePaneHostTree`'s chromeless host only
  // ever renders the ONE active occupant) and a directly-created new chat
  // never carried a project at all, so a session-derived badge fell back to
  // null in both cases even though nothing the user did asked for that.
  // `chrome.activeProjectSlug` survives both because it is owned by the
  // persistent `DockShell`, not the remounting occupant, and persisted
  // (`chatDockProjectSlug`) so it also survives a reload. `scopedProjectSlug`
  // (the project CHAT-SCOPE filter, or a full-screen placement's own
  // immutable project) still wins when active — it is a stronger, explicit
  // statement of "only this project's chats" than the dock's ambient memory.
  const dockProjectSlug = scopedProjectSlug ?? dockChromeProjectSlug;
  const executionSelection = useNewChatSelectionModel({
    agents,
    projects,
    selectedContext:
      (hostConversation && activeSessionForHook?.projectSlug) || GLOBAL_CONTEXT,
  });
  const executionProfile = agents.find(
    (entry) => entry.slug === activeSessionForHook?.agentSlug,
  );
  const profileExecutionRoutes = executionProfile
    ? executionSelection.executionModelsForAgent(executionProfile)
    : effectiveModels;
  const currentExecutionAgentId = activeSessionForHook?.executionAgentId;
  // A direct Station runtime may leave the saved Agent's execution unset.
  // The open chat's Station binding owns its model routes in that case too.
  const executionRoutes =
    activeSessionForHook?.executionMode === EXECUTION_MODE.STATION
      ? [
          ...effectiveModels.map((model) => ({
            ...model,
            executionAgentId: currentExecutionAgentId,
            engineId: 'station' as const,
            engineName: 'Station',
          })),
          ...profileExecutionRoutes.filter(
            (route) =>
              route.executionAgentId !== undefined &&
              route.executionAgentId !== currentExecutionAgentId,
          ),
        ]
      : profileExecutionRoutes;
  // Chat input hook - encapsulates autocomplete, history, and input handling
  const sendReader = useRef({
    sessionId: activeSessionId,
    inboxShown: mobileInboxShown,
    importedSessionId,
    onScreen: isPaneOpen && (!isFullscreenPlacement || fullscreenOnScreen),
  });
  sendReader.current = {
    sessionId: activeSessionId,
    inboxShown: mobileInboxShown,
    importedSessionId,
    onScreen: isPaneOpen && (!isFullscreenPlacement || fullscreenOnScreen),
  };
  const stampStartedChat = (sessionId: string) => {
    setActiveChat(
      activeChatDurableId(sessionId, activeChatsStore.getSnapshot()[sessionId]),
      'replace',
    );
  };
  const backgroundStartPending = backgroundDraftStarts.some(
    (start) => start.sessionId === activeSessionId,
  );
  const localChatCommand = useRef<
    (command: string) => 'handled' | 'refused' | false
  >(() => false);
  const runLocalChatCommand = useCallback(
    (command: string) => localChatCommand.current(command),
    [],
  );
  const canStartFreshContext = Boolean(
    hostConversation &&
      conversationCanMutate &&
      !activeSession?.replay &&
      activeSession?.conversationId,
  );
  const chatInput = useDockChatInput({
    chat: chatView,
    apiBase,
    sessionId: activeSessionId,
    mentionRequestScope: requestAuthority,
    mentionAuthority,
    onSessionMigrate: (newSessionId) => {
      const navigation = navigationStore.getSnapshot();
      if (
        newSessionId !== sendReader.current.sessionId ||
        sendReader.current.inboxShown ||
        !sendReader.current.onScreen ||
        sendReader.current.importedSessionId !== importedSessionId ||
        !workspaceRowRef.current?.isConnected ||
        navigation.activeChat !== activeChat ||
        navigation.pathname !== pathname
      )
        return;
      // A send admission, not the person moving: a draft open over the dock
      // stays open.
      reanchorNewChatDraft(newSessionId);
      setActiveSessionId(newSessionId);
      // station#3782: stamp this chat's durable identity — the conversation id
      // its first successful turn just assigned, or its session id if that
      // promotion has not happened. This used to write `conversationId ?? null`
      // and so ERASED `?chat=` for exactly the chat the user is sending in,
      // leaving a reload with nothing to reopen (#3765).
      stampStartedChat(newSessionId);
    },
    onAuthError: () => requestAuth?.(),
    onOpenNewChat: () => requestNewChat(),
    chatDetailsCommands: chatWorkspace
      ? {
          canStartFresh: canStartFreshContext,
          run: runLocalChatCommand,
        }
      : undefined,
    // station#1294 review (SHOULD-FIX-4): a send failing while the dock is
    // collapsed has nowhere visible to render the transcript notice — the
    // generic toast must not be suppressed in that case.
    isChatVisible: isPaneOpen && !readerCovered && !backgroundStartPending,
  });
  const startSendWaitsForUploads = backgroundStartPending
    ? 'start'
    : Boolean(
        pendingGoalSend?.sessionId === activeSessionId &&
          pendingGoalSend?.prompt !== undefined &&
          pendingGoalSend.files?.length,
      );
  useHeldStart(
    pendingGoalSend,
    activeSessionForHook,
    conversationConnection,
    chatInput,
    {
      stageBeforeConnection: true,
      isCurrent: (start) =>
        activeSessionId === start.sessionId &&
        start.several?.isCurrent() !== false &&
        (!start.authority ||
          (!!requestAuthority &&
            stationIdentityKey(start.authority) ===
              stationIdentityKey(requestAuthority))),
      isReady: (start) => start.authority?.isCurrent() !== false,
      abandon: (start, reason) => {
        setPendingGoalSend(null);
        boundSend.take(start)?.('refused');
        start.several?.abandon(reason);
        if (
          reason &&
          start.files?.length &&
          !chatInput.attachmentError &&
          !chatInput.sendBlockedReason
        )
          showToast(reason, { tone: 'error', sessionId: start.sessionId });
      },
      run: (start) => {
        setPendingGoalSend(null);
        if (start.prompt === undefined) return;
        const bound = boundSend.take(start);
        if (start.several) {
          start.several.run(chatInput.handleSend);
          return;
        }
        const { prompt, attachments, ambientContext } = start;
        if (bound)
          void sendBoundFirstMessage(
            (onAdmission) =>
              new Promise<boolean>((resolve) => {
                void chatInput
                  .handleSend(prompt, attachments, {
                    ambientContext,
                    onAdmission,
                    onSent: resolve,
                  })
                  .finally(() => resolve(false));
              }),
            bound,
          );
        else void chatInput.handleSend(prompt, attachments, { ambientContext });
      },
    },
  );

  // The enriched catalog row for the chat the dock is showing, resolved once
  // for every surface that renders its identity (station#3309).
  const activeChatAgent = activeSession
    ? agents.find((agent) => agent.slug === activeSession.agentSlug)
    : undefined;
  // Only an ACP connection names a Session on the generic ACP provider; the
  // header's engine label reads it the same way the composer's chip does.
  const { data: acpConnections } = useACPConnections(!stationMember);
  // A conversation override runs on its execution Agent's engine; the header
  // and the composer chip both resolve that Agent with `chatExecutionBinding`.
  const activeExecutionAgent = activeSession
    ? chatExecutionBinding(activeSession, agents)
    : null;
  timelineSourceRef.current = activeSession?.id ?? null;

  // station#3309: the model the dock header names — the same answer the
  // composer's model pill gives, arrived at the same way. `effectiveChatModelId`
  // picks WHICH id; `chatModelLabel` then asks the one shared identity rule
  // (`modelIdentityLabel`, #1536 B5), so an alias the engine has resolved
  // renders as the concrete model it resolved TO (#1012) and an unresolved
  // engine default reads "Default" rather than the catalog's option copy.
  //
  // Caught live rather than reasoned about: before that rule was shared, the
  // header read "Default (recommended)" beside a composer pill naming the
  // actual model — one fact, two stories. No id reported means no chip, not a
  // placeholder.
  const activeChatModelId = effectiveChatModelId({
    composerModel: chatInput.currentModel,
    sessionModel: activeSession?.model,
    agentDefaultModel: agentDefaultModelId,
  });
  // The working chat runs on this Station: a host route, or a chat of this
  // Station that needs no route (a local chat resolves none).
  const hostBound = Boolean(
    activeSession &&
      (conversationConnection
        ? conversationConnection.routeKind === 'host'
        : chatBelongsToStation(activeSession)),
  );
  // A child request names its reporting session. It is this chat's when
  // that session is, by the Agents pane's own rule (`threadInChat`): this
  // chat's ids, or an earlier session of its conversation.
  hostSessionRef.current =
    hostBound && activeSession
      ? {
          id: activeSession.id,
          owns: threadInChat(
            {
              sessions: orchestrationSessions,
              chatKeyFor: (threadId) =>
                uniqueChatKey(activeChatsStore.getSnapshot(), threadId),
            },
            activeSession.id,
          ),
        }
      : null;
  const initialChildChat = useMemo<ChildChatTarget | undefined>(() => {
    if (
      !readerSurfaceIntent?.session ||
      !(readerSurfaceIntent.childId || readerSurfaceIntent.childSessionId)
    )
      return;
    const workingParent =
      importedSessionId === null &&
      readerSurfaceIntent.workingSessionId === activeSessionId &&
      hostBound;
    if (!workingParent && readerSurfaceIntent.session !== importedSessionId)
      return;
    return {
      title:
        readerSurfaceIntent.childTitle ??
        (readerSurfaceIntent.childSessionId ? 'Delegate' : 'Subagent'),
      threadId:
        readerSurfaceIntent.childSessionId ?? readerSurfaceIntent.session,
      childId: readerSurfaceIntent.childSessionId
        ? undefined
        : readerSurfaceIntent.childId,
      connection:
        workingParent && conversationConnection
          ? {
              apiBase: conversationConnection.targetApiBase,
              requestScope: {
                ...conversationConnection.requestScope,
                isCurrent: conversationConnection.isCurrent,
              },
              station: conversationConnection,
            }
          : { apiBase, requestScope: requestAuthority },
    };
  }, [
    readerSurfaceIntent,
    importedSessionId,
    activeSessionId,
    hostBound,
    conversationConnection,
    apiBase,
    requestAuthority,
  ]);
  const consumeInitialChild = useCallback(() => {
    if (readerSurfaceIntent) consumeChildIntent(readerSurfaceIntent.token);
  }, [readerSurfaceIntent, consumeChildIntent]);
  const importedSession = orchestrationSessions.find(
    (session) => session.threadId === importedSessionId,
  );
  const importedTitle = importedSession
    ? sessionTitle(importedSession)
    : 'Chat';
  const [importedActionSlot, setImportedActionSlot] =
    useState<HTMLElement | null>(null);
  const taskStation =
    importedSession?.delegation?.environmentKind === 'peer'
      ? pairedStationName(importedSession.delegation.environmentName)
      : undefined;
  const importedOrigin = taskStation
    ? `Task on ${taskStation}`
    : importedSession
      ? `Started in ${displayProvider(importedSession)}`
      : 'Started in another app';
  // The same title the header leads with, published to a host that shows it
  // elsewhere (the Coding stack's breadcrumb).
  const presentationTitle = importedSessionId
    ? importedTitle
    : activeSession?.title || 'Chat';
  const onPresentationTitleChange = props.onPresentationTitleChange;
  useEffect(() => {
    onPresentationTitleChange?.(presentationTitle);
  }, [onPresentationTitleChange, presentationTitle]);
  // How many chats need the person, by the bell (`useNeedsYou`): named on the
  // inbox toggle while the inbox is hidden, and handed to a host that folds
  // the inbox (the Coding edge's tooltip).
  const onInboxNeedsYouChange = props.onInboxNeedsYouChange;
  const showWorkspaceControls =
    workspaceShown ||
    Boolean(activeChat || importedSessionId || showNewChatModal);
  const inboxClock = useCoarseNow(undefined, {
    enabled:
      showWorkspaceControls || Boolean(activeSession || onInboxNeedsYouChange),
  });
  const inboxNeedsYou = needs.chats;
  const inboxWorkingChats = useInboxWorking(taskItems, inboxClock, workFacts);
  const inboxWorking = inboxWorkingChats.size;
  useEffect(() => {
    onInboxNeedsYouChange?.(inboxNeedsYou);
  }, [inboxNeedsYou, onInboxNeedsYouChange]);
  // The session context card's Activity line and its chip's word: the inbox
  // row's own status read for this chat (same item, facts and clock), so the
  // card, chip and row cannot word one session two ways.
  const activeTaskItem = activeSession
    ? taskItems.find((item) => chatTaskSessionId(item) === activeSession.id)
    : undefined;
  const othersNeedYou = activeTaskItem
    ? inboxNeedsYou -
      needs.chatsOf(
        workRequestIds(activeTaskItem, workFacts.get(activeTaskItem.id)),
      )
    : inboxNeedsYou;
  // #4266: the chat on screen is viewed. Watching a thread finish clears it
  // from "Just finished" on every device; the phone's task switcher and a
  // New chat draft cover the transcript, so neither counts as viewing it.
  // #3075: the same answer decides which inbox row is being read.
  const activeChatOnScreen = isPaneOpen && !readerCovered;
  useAcknowledgeVisibleConversation(activeTaskItem, activeChatOnScreen);
  // #3075: every surface that draws a work row reads which one is on screen.
  usePublishConversationOnScreen(
    activeChatOnScreen ? (importedSessionId ?? activeSessionId) : null,
  );
  // #3075: the header's unread count is the inbox rows' own server answer.
  const documentFocused = useDocumentFocused();
  const inboxActiveChatId = importedSessionId ?? activeSessionId;
  const listedChats = useListedChats(taskItems, inboxClock, workFacts);
  // The phone bar counts the open chats at work, of those the list has.
  const openChatsAtWork = useMemo(() => {
    const listed = new Set(listedChats);
    const leftOut = new Set(
      taskItems.filter((item) => !listed.has(item)).map(chatTaskSessionId),
    );
    return new Set(
      sessions.flatMap((session) =>
        isSessionWorkActive(session) && !leftOut.has(session.id)
          ? [session.id]
          : [],
      ),
    );
  }, [listedChats, taskItems, sessions]);
  const unreadCount = useMemo(
    () =>
      listedChats.filter((item) =>
        rowReadsUnread(
          item,
          activeChatOnScreen &&
            documentFocused &&
            isCurrentInboxItem(item, inboxActiveChatId),
        ),
      ).length,
    [listedChats, activeChatOnScreen, documentFocused, inboxActiveChatId],
  );
  const activeWorkStatus = useOptionalObservedWorkStatus(
    activeTaskItem,
    inboxClock,
    activeTaskItem ? workFacts.get(activeTaskItem.id) : undefined,
  );
  const statusWord = activeWorkStatus?.word;
  const statusTone = activeWorkStatus?.tone;
  const statusText = activeWorkStatus
    ? workStatusText(activeWorkStatus)
    : undefined;
  const sessionContextStatus = useMemo(
    () =>
      statusWord && statusTone && statusText
        ? { word: statusWord, tone: statusTone, text: statusText }
        : null,
    [statusWord, statusTone, statusText],
  );
  const activeChatModelLabel = chatModelLabel(
    activeChatModelId,
    identityModels,
  );
  const activeComparison = useSyncExternalStore(
    activeChatsStore.subscribe,
    () => {
      if (!severalModelsEnabled || !activeSessionId) return undefined;
      const chat = activeChatsStore.getSnapshot()[activeSessionId];
      return comparisonModelEffort(chat);
    },
    () => undefined,
  );
  const visibleModelLabel =
    activeComparison !== undefined
      ? comparisonModelLabel(
          activeChatModelLabel ?? undefined,
          activeComparison,
        )
      : activeChatModelLabel;

  // The panel belongs to one task. Close it instead of showing stale context
  // when the active session changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: activeSessionId is the reset signal
  useEffect(() => {
    setActiveWorkPanel(null);
    if (isCommandLauncherOpen || isDelegationLauncherOpen) {
      restoreComposerMenuFocus();
    }
    setIsCommandLauncherOpen(false);
    setIsDelegationLauncherOpen(false);
  }, [activeSessionId]);

  // #1298: the project-context badge is a dock-owned navigation seam —
  // collapse a maximized dock first so the destination project/layout is
  // actually visible.
  const routeToScopedChatProject = useCallback(
    (
      targetProjectSlug: string | undefined,
      preserveChatProjectDefault = false,
    ) => {
      if (
        !shouldRouteScopedChatProject({
          hasImmutableProjectScope,
          targetProjectSlug,
          currentProjectSlug: projectSlug,
          layoutSlug,
        })
      )
        return false;
      // The predicate guarantees layoutSlug here; the assertion keeps the
      // claim-equals-act contract visible at the only mutation site.
      setLayout(targetProjectSlug as string, layoutSlug as string, {
        preserveChatProjectDefault,
      });
      return true;
    },
    [hasImmutableProjectScope, layoutSlug, projectSlug, setLayout],
  );
  const handleOpenLayout = useCallback(
    (projectSlug: string, layoutSlug: string) => {
      collapseDockForNavigation();
      setLayout(projectSlug, layoutSlug);
    },
    [collapseDockForNavigation, setLayout],
  );
  // This chat on the Chats page, filtered to its Project: where the retired
  // Coding layout's address leads once it names the chat.
  const openChatInChats = useCallback(
    (projectSlug: string, chatId: string) => {
      collapseDockForNavigation();
      navigate(legacyCodingChatPath(chatId), { project: projectSlug });
    },
    [collapseDockForNavigation, navigate],
  );
  const worktreeFacts = useSessionWorktreeFacts(
    activeSession?.replay || importedSessionId
      ? undefined
      : (sessionContextConversationId ?? undefined),
    // What became of its copy is known a moment after its Session ended.
    activeOrchestrationSession?.status === 'closed'
      ? {
          endedAt:
            activeOrchestrationSession.lifecycleChangedAt ??
            activeOrchestrationSession.lastEventAt ??
            activeOrchestrationSession.updatedAt,
        }
      : undefined,
  ).data;
  const copyActions = useDockCopyActions({
    conversationId: activeSession?.conversationId,
    sessionId: activeSession?.currentSessionId,
    workingDirectory: sessionDisplayCwd,
    worktreeSettlement: worktreeFacts?.settlement,
  });
  // #3628: make this chat the person's coordinator, or stop.
  const coordinatorActions = useCoordinatorDockActions(
    hostConversation &&
      activeSession &&
      !activeSession.replay &&
      !importedSessionId
      ? activeSession.conversationId
      : undefined,
  );
  const openConversationHistory = () => {
    if (!activeSession || !hostConversation) return;
    void import('./timelineOpen').then((module) =>
      module.openTimeline(
        apiBase,
        activeSession,
        requestAuthority,
        showToast,
        dismissToast,
        (id) => timelineSourceRef.current === id,
        (storeId, routeId) => {
          setActiveSessionId(storeId);
          setActiveChat(routeId, 'replace');
        },
      ),
    );
  };
  /**
   * #1536 F: rows whose subject is the active CONVERSATION rather than the
   * dock's chrome, so the header takes them as data instead of deriving them.
   *
   * "Open in Chats" (once "Open in Coding") is here because the
   * project-context row lost the start-truncated path it used to hang that
   * link off — the path was eating the conversation title, and deleting the
   * link with it would have removed the dock's only route to a session's full
   * page when the shell is not already on a project page.
   *
   * It carries BOTH halves of the gate the retired link had, and they were
   * different things: the project is the SESSION's own (`activeSession`), which
   * is the fact the link was always about — station#4525 review HIGH-2 is
   * explicit that session facts never gate on the badge's bound project — while
   * `scopedProjectSlug` suppresses the row entirely, because a project
   * CHAT-SCOPE filter (or a full-screen placement's immutable project) has
   * never shown session-specific facts and navigating out of it is not this
   * row's business. Dropping either one silently changes what the row opens.
   */
  // #5071: Save to Project drafts from this chat without sending a turn.
  const [continueInProject, setContinueInProject] = useState<{
    conversation: ContinuedConversation;
    ownerKey: string;
    sourceProjectSlug?: string;
  } | null>(null);
  const transcriptSnapshotRef = useRef<ConversationTranscriptSnapshot | null>(
    null,
  );
  useEffect(() => {
    if (chatWorkspace && sideChatsEnabled)
      void refetchInventory?.({ cancelRefetch: false });
  }, [chatWorkspace, refetchInventory, sideChatsEnabled]);
  const [renameTrigger, setRenameTrigger] = useState<HTMLElement | null>(null);
  const continueInProjectEnabled = previewFlags.has('continue-in-project');
  // #5869: a new Task from a held chat would carry its content into another
  // Task; so would saving it to a Project.
  const turnIntoTaskOffered = Boolean(
    hostConversation &&
      activeSession &&
      !activeSession.replay &&
      !importedSessionId,
  );
  const turnIntoTask =
    turnIntoTaskOffered && activeSession && !automationChatHeld
      ? () =>
          activeSession.taskShaping
            ? updateChat(activeSessionId!, { taskShaping: false })
            : requestTaskShaping({
                projectSlug: activeSession.projectSlug,
                source: {
                  sessionId: activeSession.currentSessionId ?? activeSession.id,
                  conversationId: activeSession.conversationId,
                  agentSlug: activeSession.agentSlug,
                  agentName: activeSession.agentName,
                },
              })
      : undefined;
  const handleToggleActiveWorkPanel = useCallback(
    (panel: ActiveWorkPanel, trigger?: HTMLElement) => {
      activeWorkPanelTriggerRef.current = trigger ?? null;
      setActiveWorkPanel((current) => (current === panel ? null : panel));
    },
    [setActiveWorkPanel],
  );
  const desktopInboxAvailable = chatWorkspace
    ? previewInboxColumn
    : inboxPanelMounts({
        isMobile,
        dockMode: effectiveDockSlotPlacement,
        isFullscreenPlacement,
      });
  // Refresh the visible legacy list. Like the inline Retry, only while asking
  // again can help: a refusal that asking again cannot change offers none.
  const refreshChats =
    desktopInboxAvailable &&
    workspaceShown &&
    requestAuthority &&
    inboxRetryableNow
      ? () => inboxRefresh.run()
      : undefined;
  // Both handoffs require the visible transcript and its current Station authority.
  const currentTranscript = () => {
    const snapshot = transcriptSnapshotRef.current;
    if (
      !activeSession ||
      !requestAuthority?.isCurrent() ||
      snapshot?.chatId !== activeSession.id ||
      snapshot.conversationId !== activeSession.conversationId ||
      !snapshot.requestScope.isCurrent() ||
      snapshot.requestScope.apiBase !== requestAuthority.apiBase ||
      snapshot.requestScope.authorityKey !== requestAuthority.authorityKey
    ) {
      showToast('Chat history is unavailable right now.', { tone: 'error' });
      return;
    }
    return snapshot;
  };
  const saveToProject =
    turnIntoTask && continueInProjectEnabled
      ? async () => {
          if (!activeSession || !requestAuthority) return;
          const action = await import('../../lib/continue-in-project').catch(
            () => null,
          );
          if (!action)
            return void showToast("Couldn't load Save to Project.", {
              tone: 'error',
            });
          const snapshot = currentTranscript();
          if (!snapshot) return;
          const conversation = action.continuedConversationFromChat(
            { ...activeSession, messages: snapshot.messages },
            sessionDisplayCwd ?? undefined,
          );
          let sourceProjectSlug: string | undefined;
          if (conversation.latestTurnId) {
            const answerSession = orchestrationSessions.find(
              (session) =>
                session.threadId === conversation.sessionId &&
                (!session.conversationId ||
                  session.conversationId === conversation.conversationId),
            );
            const opening = activeSession.conversationOpenState;
            const openedProjectSlug =
              opening?.status === 'resolved' &&
              opening.conversation.id === conversation.conversationId
                ? opening.conversation.projectSlug
                : undefined;
            const answerProjectSlug = answerSession?.projectSlug;
            sourceProjectSlug = answerProjectSlug ?? openedProjectSlug;
            if (
              answerSession?.projectAttribution ||
              (answerProjectSlug &&
                openedProjectSlug &&
                answerProjectSlug !== openedProjectSlug) ||
              (!sourceProjectSlug && activeSession.projectSlug)
            ) {
              showToast('Couldn’t verify the Project that owns this answer.', {
                tone: 'error',
              });
              return;
            }
          }
          setContinueInProject({
            conversation,
            ownerKey: action.projectCreationRecoveryIdentity(requestAuthority),
            sourceProjectSlug,
          });
        }
      : undefined;

  // Put in Orbit: only this person's messages leave the chat, for review in
  // Orbit setup. Nothing is saved or sent until they save there.
  const putInOrbitEnabled = canPutInOrbit({
    flags: previewFlags,
    hostConversation,
    canMutate: conversationCanMutate,
    replay: Boolean(activeSession?.replay),
    imported: Boolean(importedSessionId),
    conversationId: activeSession?.conversationId,
  });
  const putInOrbit =
    putInOrbitEnabled && activeSession && requestAuthority
      ? async () => {
          const snapshot = currentTranscript();
          if (!snapshot) return;
          const orbitPath = getPathForView({ type: 'standing-agents' });
          if (!orbitPath) {
            showToast('Orbit is unavailable on this Station.', {
              tone: 'warning',
            });
            return;
          }
          // Navigate in the tap handler. Once the phone sheet unmounts its
          // history cleanup can otherwise take us back out of Orbit.
          const returnPath =
            pathname !== orbitPath
              ? pathname + window.location.search
              : undefined;
          if (returnPath) navigate(orbitPath, { dock: null });
          const action = await import('../../lib/put-in-orbit').catch(
            () => null,
          );
          if (!action)
            return void showToast("Couldn't load Orbit.", { tone: 'error' });
          if (
            !requestAuthority.isCurrent() ||
            !snapshot.requestScope.isCurrent()
          )
            return;
          action.offerOrbitChat({
            apiBase: requestAuthority.apiBase,
            authorityKey: requestAuthority.authorityKey,
            chatTitle: activeSession.title ?? '',
            agentSlug: activeSession.agentSlug,
            agentName: activeSession.agentName,
            requests: action.orbitChatRequests(snapshot.messages),
            returnPath,
          });
        }
      : undefined;

  // Files and Task context show a panel beside the chat, so they are rows of
  // the More menu's "This chat" group rather than composer actions.
  const panelActions: DockMoreAction[] =
    activeSession?.projectSlug && conversationCanMutate
      ? [
          {
            key: 'panel-files',
            group: 'chat',
            label: `Changed files${gitStatus?.isRepo && gitStatus.changes.length > 0 ? ` (${gitStatus.changes.length})` : ''}`,
            checked: activeWorkPanel === 'files',
            onSelect: (trigger) =>
              handleToggleActiveWorkPanel('files', trigger),
          },
          {
            key: 'panel-context',
            group: 'chat',
            label: 'Task context',
            checked: activeWorkPanel === 'context',
            onSelect: (trigger) =>
              handleToggleActiveWorkPanel('context', trigger),
          },
        ]
      : [];
  const refreshInboxActions: DockMoreAction[] = refreshInboxActionList(
    !chatWorkspace && Boolean(refreshChats) && isInboxOpen,
    // The overflow's Refresh follows the same decision as the inline Retry: a
    // refusal that asking again cannot change offers neither.
    inboxRetryableNow,
    {
      key: 'refresh-inbox',
      group: 'switch',
      label: 'Refresh chats',
      glyph: <RefreshGlyph />,
      onSelect: () => inboxRefresh.run(),
    },
  );
  const commandLauncherEnabled = Boolean(
    !importedSessionId &&
      isPaneOpen &&
      conversationCanMutate &&
      activeSession?.projectSlug &&
      activeSession.status !== 'sending',
  );
  useKeyboardShortcut(
    'active-command-launcher',
    'l',
    ['cmd', 'shift'],
    'Open active-work command launcher',
    openCommandLauncher,
    commandLauncherEnabled,
  );
  const commandLauncherShortcut = isMac ? '⌘⇧L' : 'Ctrl+Shift+L';

  // Project actions remain project-scoped. Agent handoff is a conversation
  // action, so the same menu is also present for global conversations.
  // The Terminal pane binds to the dock's Project (`useDockProject`): this
  // chat's where it is the page, else the dock's remembered binding or the
  // route's Project. The row opens only when that is the chat's own; otherwise
  // it would show another Project's shells under this chat.
  const pageChat = usePageChat();
  const terminalPaneProjectSlug = pageChat
    ? pageChat.projectSlug
    : (dockChromeProjectSlug ?? routeActiveProjectSlug ?? null);
  const terminalProjectMismatch = Boolean(
    activeSession?.projectSlug &&
      terminalPaneProjectSlug !== activeSession.projectSlug,
  );
  const openDockTerminal = () => {
    // Asked for by name, so the pane opens a shell rather than its chooser
    // (or adopts the Project's existing one). Opened through
    // `useShowSurface` (a Chat renderer does not read region state), in the
    // bottom dock beside Chat.
    if (terminalPaneProjectSlug) requestProjectShell(terminalPaneProjectSlug);
    showSurface('coding:terminal', undefined, { region: 'bottom' });
  };

  // Built-in Coding is no longer a place of its own: its address redirects to
  // Chats. Without the Chat workspace preview the entry opens this chat there
  // ("Open in Chats"); with it, the chat and its panels already sit side by
  // side, so the entry is not offered. A plugin layout that owns Chat is a
  // place of its own and keeps its entry.
  const builtinCodingEntry = sessionCodingLayout && !sessionCodingLayout.plugin;
  const codingLayoutAction =
    hostConversation &&
    !scopedProjectSlug &&
    sessionCodingLayout &&
    activeSession?.projectSlug &&
    !(
      builtinCodingEntry &&
      (chatWorkspace || !(activeSession.conversationId ?? activeSession.id))
    )
      ? {
          label: builtinCodingEntry
            ? OPEN_IN_CHATS_LABEL
            : `Open in ${sessionCodingLayout.name}`,
          // The layout shows the active chat, so switching moves this chat.
          onSelect: () =>
            builtinCodingEntry
              ? openChatInChats(
                  activeSession.projectSlug as string,
                  (activeSession.conversationId ?? activeSession.id) as string,
                )
              : handleOpenLayout(
                  activeSession.projectSlug as string,
                  sessionCodingLayout.slug,
                ),
        }
      : undefined;

  // The point read names a parent outside the loaded inventory or open tabs.
  const activeSideChatParentId =
    sideChatRelation.state === 'side-chat'
      ? sideChatRelation.parentId
      : undefined;
  const sideChatParentRead = useConversationPointRead({
    enabled: Boolean(activeSideChatParentId),
    apiBase,
    conversationId: activeSideChatParentId,
  });
  const sideChatParent = useMemo(() => {
    if (!activeSideChatParentId) return undefined;
    const tab = allSessions.find(
      (session) =>
        session.conversationId === activeSideChatParentId &&
        chatBelongsToStation(session),
    );
    const row = inventoryById.get(activeSideChatParentId);
    const read = sideChatParentRead.data ?? undefined;
    const agentSlug = tab?.agentSlug ?? row?.agentSlug ?? read?.agentSlug;
    if (!agentSlug) return undefined;
    return {
      conversation: {
        id: activeSideChatParentId,
        title: tab?.title || row?.title || read?.title || 'Chat',
      },
      tabId: tab?.id,
    };
  }, [
    activeSideChatParentId,
    allSessions,
    inventoryById,
    sideChatParentRead.data,
  ]);
  const sideChatParentLink = sideChatParent
    ? {
        title: sideChatParent.conversation.title,
        onOpen: () => sideChatActionsRef.current.openParent(),
      }
    : undefined;
  const sideChatMenuOffer = sideChatMenuRow({
    previewOn: sideChatsEnabled,
    canFork: conversationCanMutate,
    ...(automationHeldReason ? { heldReason: automationHeldReason } : {}),
    relation: sideChatRelation.state,
    conversationId: activeSession?.conversationId,
    // What this tab knows now. A reopened chat's rows are read by its
    // transcript, not held here; the action reads those when it runs.
    hasFinishedReply: !activeSession
      ? false
      : activeSession.messages.length === 0 ||
        latestSideChatSource(activeSession) !== null,
  });
  const sideChatMenuAction: ComposerActionsMenuProps['sideChat'] =
    sideChatMenuOffer.offered
      ? {
          onSelect: () => {
            const reason = sideChatActionsRef.current.start();
            if (reason) showToast(reason, { tone: 'error' });
          },
          disabledReason: sideChatMenuOffer.disabledReason,
        }
      : undefined;

  // Project actions remain project-scoped. Agent handoff is a conversation
  // action, so the same menu is also present for global conversations.
  const secondaryActions: ComposerActionsMenuProps | undefined =
    activeSession && conversationCanMutate
      ? {
          ...(!chatWorkspace && sideChatMenuAction
            ? { sideChat: sideChatMenuAction }
            : {}),
          triggerRef: composerMenuTriggerRef,
          projectActionsAvailable: Boolean(activeSession.projectSlug),
          commandLauncherDisabled: !commandLauncherEnabled,
          commandLauncherShortcut,
          onOpenDelegation: openDelegationLauncher,
          onOpenCommandLauncher: openCommandLauncher,
          ...(!isMobile
            ? {
                onOpenTerminal: openDockTerminal,
                terminalDisabledReason: !sessionDisplayCwd
                  ? 'Set a working directory first'
                  : terminalProjectMismatch
                    ? `Dock is on ${terminalPaneProjectSlug ?? 'no project'}`
                    : undefined,
              }
            : {}),
          ...(codingLayoutAction
            ? {
                onOpenCodingLayout: codingLayoutAction.onSelect,
                codingLayoutLabel: codingLayoutAction.label,
              }
            : {}),
          onOpenHandoff: !chatWorkspace
            ? () => openConversationHandoff(composerMenuTriggerRef.current)
            : undefined,
          handoffDisabled: Boolean(handoffDisabledReason),
          handoffDisabledReason,
          onOpenContextReset: !chatWorkspace
            ? () =>
                activeSession.conversationId &&
                setContextResetSource({ id: activeSession.conversationId })
            : undefined,
          contextBoundaryStatus: contextBoundaryLabel,
          detailsPreview: chatWorkspace,
        }
      : undefined;
  const commandLauncherModelId =
    chatInput.currentModel ?? activeSession?.model ?? agentDefaultModelId;
  const commandLauncherContext = useMemo(
    () => ({
      project: sessionProjectName,
      agent:
        activeSession?.agentName ||
        agents.find((agent) => agent.slug === activeSession?.agentSlug)?.name,
      model: commandLauncherModelId && modelName(commandLauncherModelId),
      mode: effectiveDockSlotPlacement,
      attachments: chatInput.attachments.map((attachment) => attachment.name),
    }),
    [
      activeSession,
      agents,
      chatInput.attachments,
      commandLauncherModelId,
      effectiveDockSlotPlacement,
      modelName,
      sessionProjectName,
    ],
  );

  // Rehydrate sessions on mount
  useEffect(() => {
    rehydrateSessions();
  }, [rehydrateSessions]);

  // First-run nudge (#2151): opens the dock once, on a known non-empty
  // inbox. The decision and the effect live in `useFirstRunDockNudge`.
  useFirstRunDockNudge({
    isFullscreenPlacement,
    sessionsStatus: orchestrationSessionsStatus,
    sessionCount: allSessions.length,
    isDockOpen,
    setDockState,
  });

  // Get updateChat from context
  const { updateChat } = useActiveChatActions();

  const stagedAgentChange = useStagedAgentChange({
    apiBase,
    chat: hostConversation ? activeSession : null,
    composer: chatInput,
    scope: requestAuthority,
    scopeIsCurrent: requestAuthority?.isCurrent,
    recoveryAuthority:
      authorityStatus === 'verified' &&
      authorityNamespace &&
      authorityObservation &&
      requestAuthority?.draftRecoveryKey
        ? JSON.stringify([
            authorityNamespace,
            authorityObservation.principal.id,
            requestAuthority.draftRecoveryKey,
          ])
        : undefined,
    agents: conversationAgents,
    blockedReason: !conversationCanMutate
      ? 'The current conversation cannot send.'
      : handoffDisabledReason,
    onAccepted: () => {
      invalidate(orchestrationQueries.sessions().queryKey);
      invalidate(conversationQueries.inventory().queryKey);
    },
    report: (message) => showToast(message, { tone: 'error' }),
  });
  const switchBlockedReason = !conversationCanMutate
    ? 'This chat can’t switch agents right now.'
    : stagedAgentChange.pending
      ? 'Check the pending agent change first.'
      : stagedAgentChange.previewChecking
        ? 'Checking agent change settings…'
        : handoffDisabledReason;
  const modelAgentChoices =
    activeSession && hostConversation
      ? {
          agents: () =>
            conversationAgents
              .filter((candidate) =>
                projectAgentScopeAllows(
                  activeSession.projectSlug,
                  executionSelection.selectedProjectConfig?.agents,
                  candidate,
                ),
              )
              .map((candidate) => ({
                ...candidate,
                stillAnswering: executionSelection.stillAnsweringFor(candidate),
                models: executionSelection
                  .executionModelsForAgent(candidate)
                  .map((model) =>
                    switchBlockedReason
                      ? {
                          ...model,
                          available: false,
                          unavailableReason: switchBlockedReason,
                        }
                      : model,
                  ),
              })),
          defaultAgentSlug: executionSelection.newChatDefaultSlug,
          renderConfirmation: (
            choice:
              | import('../agent-model/AgentModelPicker').AgentModelChoice
              | undefined,
            { cancel, close }: { cancel: () => void; close: () => void },
          ) => {
            const conversationId = activeSession.conversationId;
            if (!conversationId || !conversationCanMutate) return null;
            if (!choice) {
              if (!readPendingHandoffIntent(apiBase, conversationId))
                return null;
              return (
                <>
                  <p role="status">The last switch hasn't finished.</p>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      close();
                      openConversationHandoff(chatInput.textareaRef.current);
                    }}
                  >
                    Details
                  </Button>
                </>
              );
            }
            const candidates = selectChatReadyAgents({
              agents: conversationAgents,
              agentConnections: executionSelection.agentConnections,
              selectedProjectSlug: activeSession.projectSlug,
              selectedProjectAgentFilter:
                executionSelection.selectedProjectConfig?.agents,
            });
            const target = conversationAgents.find(
              (entry) => entry.slug === choice.agentSlug,
            );
            const executionAgentId = choice.model.executionAgentId;
            const executionTarget = executionAgentId
              ? conversationAgents.find(
                  (entry) => entry.slug === executionAgentId,
                )
              : target;
            const executionPreset =
              choice.agentSlug === activeSession.agentSlug || executionAgentId
                ? { executionAgentId, modelId: choice.model.id }
                : undefined;
            const sessionId = activeSession.id;
            return (
              <HandoffConfirm
                key={JSON.stringify([
                  conversationId,
                  choice.agentSlug,
                  executionAgentId,
                  choice.model.providerId,
                  choice.model.id,
                ])}
                onCancel={cancel}
                onDetails={() => {
                  close();
                  if (choice.agentSlug === activeSession.agentSlug) {
                    conversationBoundaryDialogs.openExecutionHandoff(
                      choice.model,
                      chatInput.textareaRef.current,
                    );
                  } else {
                    openConversationHandoff(
                      chatInput.textareaRef.current,
                      choice.agentSlug,
                      choice.model,
                    );
                  }
                }}
                run={{
                  apiBase,
                  conversationId,
                  sessionId,
                  projectSlug: activeSession.projectSlug,
                  initialMessage: chatInput.input,
                  draftQuotes: chatInput.quotes,
                  prepareDraft: chatInput.prepareOutgoingText,
                  hasAttachments: chatInput.attachments.length > 0,
                  busyTurnId:
                    activeChatsStore.getSnapshot()[sessionId]
                      ?.pendingClientTurnId,
                  blockedReason: switchBlockedReason,
                  executionPreset,
                  executionAgentId,
                  targetId: choice.agentSlug,
                  target,
                  executionTarget,
                  candidates,
                  targetModels: target
                    ? executionSelection
                        .executionModelsForAgent(target)
                        .filter(
                          (route) =>
                            route.executionAgentId === executionAgentId &&
                            route.available !== false,
                        )
                    : [],
                  targetName: target?.name ?? 'This agent',
                  engineLabel:
                    choice.model.engineName ??
                    executionTarget?.engineDisplayName,
                  modelId: choice.model.id,
                  modelOptions: {},
                  onStage:
                    stagedAgentChange.enabled && !switchBlockedReason
                      ? (agent, binding, modelId, resetEngine) =>
                          stagedAgentChange.stage(
                            agent,
                            binding,
                            modelId ?? choice.model.id,
                            resetEngine,
                          )
                      : undefined,
                  onDispatchStarted: (input) =>
                    updateChat(
                      sessionId,
                      beginConversationHandoffUiState(
                        activeChatsStore.getSnapshot()[sessionId],
                        { ...input, now: Date.now() },
                      ),
                    ),
                  onDefiniteFailure: (
                    clientTurnId,
                    error,
                    targetAgent,
                    withMessage,
                  ) => {
                    const state = activeChatsStore.getSnapshot()[sessionId];
                    updateChat(
                      sessionId,
                      refuseConversationHandoffUiState(state, clientTurnId),
                    );
                    const notice = continuationRecovery(
                      error,
                      targetAgent,
                      withMessage,
                    );
                    if (notice && state?.pendingClientTurnId === clientTurnId) {
                      activeChatsStore.addEphemeralMessage(sessionId, notice);
                      close();
                    }
                  },
                  onAccepted: ({
                    receipt,
                    target,
                    clearsComposer,
                    sentQuotes,
                  }) => {
                    updateChat(
                      sessionId,
                      acceptConversationHandoffUiState(
                        activeChatsStore.getSnapshot()[sessionId],
                        target,
                        receipt,
                        conversationAgents.find(
                          (entry) =>
                            entry.slug === receipt.target.executionAgentId,
                        ),
                      ),
                    );
                    if (clearsComposer) {
                      chatInput.handleClearInput();
                      chatDraftsStore.consumeQuotes(sessionId, sentQuotes);
                    }
                    invalidate(orchestrationQueries.sessions().queryKey);
                    invalidate(conversationQueries.inventory().queryKey);
                    close();
                  },
                  onClose: close,
                }}
              />
            );
          },
        }
      : undefined;
  const stagedSelection = stagedAgentChange.selected;
  const stagedBinding =
    stagedSelection?.executionAgent ?? stagedSelection?.agent;
  const stagedModelConnection = stagedSelection?.connectionId;
  const stagedComposer =
    stagedSelection || stagedAgentChange.pending
      ? {
          ...stagedAgentChange,
          selection: stagedSelection,
          models:
            stagedBinding && stagedModelConnection
              ? executionSelection
                  .modelsForAgent(stagedBinding)
                  .filter(
                    (model) =>
                      model.available !== false &&
                      model.providerId === stagedModelConnection,
                  )
              : [],
        }
      : undefined;

  // Stable identity for the memoized ChatDockContentArea subtree (see the
  // other stable callbacks above) — declared here since it depends on
  // `updateChat`, which isn't available until this destructure.
  const handleTitleUpdate = useCallback(
    (sessionId: string, title: string) => updateChat(sessionId, { title }),
    [updateChat],
  );

  // Session management actions
  const { focusSession, removeSession, openChatForAgent, openConversation } =
    useChatDockActions({
      // Project scope is presentation-only. Global focus events from the
      // sidebar/status surfaces must still resolve a tab from another project
      // so selecting it can clear the stale scope.
      sessions: allSessions,
      agents,
      activeSessionId,
      setActiveSessionId,
      onSelectChat: inChatsRoute ? selectChatsRouteChat : undefined,
    });
  const focusSessionInPane = useCallback(
    (sessionId: string) => {
      // Choosing a chat, even the parent of the subagent on screen, shows
      // that chat: the child reader closes with any pending reader open.
      cancelReaderOpenAndChildren();
      setMobileInboxOpen(false);
      leaveNewChatDraft();
      setImportedSessionId(null);
      focusSession(sessionId, !isFullscreenPlacement);
    },
    [
      focusSession,
      cancelReaderOpenAndChildren,
      isFullscreenPlacement,
      leaveNewChatDraft,
      setImportedSessionId,
      setMobileInboxOpen,
    ],
  );
  const focusSessionInPaneRef = useRef(focusSessionInPane);
  useLayoutEffect(() => {
    focusSessionInPaneRef.current = focusSessionInPane;
  }, [focusSessionInPane]);
  const sessionContextAvailable = Boolean(
    activeSession &&
      !importedSessionId &&
      !conversationOpenRecovery &&
      !showNewChatModal,
  );
  const [recordDetails, registerTaskDetails] =
    useState<TaskDetailsTarget | null>(null);
  // A delegated task's reader registers its own Details; it takes the
  // chat's Details control while it is on screen.
  const taskDetails =
    recordDetails?.threadId === importedSessionId && !readerCovered
      ? recordDetails
      : null;
  const hasDetails = sessionContextAvailable || !!taskDetails;
  // The composer's context meter: for a chat the inbox lists as open (the
  // same gate the header meter had), never for an imported session.
  const contextMeterShown = Boolean(
    !importedSessionId &&
      activeSession?.conversationId &&
      openChatRows.some((item) => chatTaskSessionId(item) === activeSession.id),
  );
  const [isSessionContextSheetOpen, setIsSessionContextSheetOpen] =
    useState(false);
  const sessionContextChipRef = useRef<HTMLButtonElement>(null);
  const detailsGearRef = useRef<HTMLButtonElement>(null);
  // On a phone the sheet opens from the ⋯ sheet's row, which is gone by the
  // time this one closes; focus returns to the ⋯ trigger it names.
  const [sessionContextReturnFocus, setSessionContextReturnFocus] =
    useState<HTMLElement | null>(null);
  // Keep the loading and loaded popovers on the same header button.
  // Transcript links and dedicated section actions still use the chip.
  const sheetAnchorRef =
    sessionContextReturnFocus &&
    sessionContextReturnFocus === detailsGearRef.current
      ? detailsGearRef
      : sessionContextChipRef;
  const sheetReturnFocus =
    isMobile || chatWorkspace
      ? sessionContextReturnFocus
      : sheetAnchorRef.current;
  const inspectorId = useId();
  const inspectorBesideChat =
    inspectorInline && (!chatWorkspace || workspaceWidth >= 1140);
  const [turnPatch, setTurnPatch] = useState<{
    chatId: string | null;
    target: ChatTurnPatchTarget;
  } | null>(null);
  type InspectorSelection = {
    chatId: string | null;
    tab: ChatInspectorTab | null;
    usageRoute: boolean;
  };
  const [inlineInspector, setInlineInspector] = useState<InspectorSelection>();
  const [overlayInspector, setOverlayInspector] =
    useState<InspectorSelection>();
  const inspectorSelection = inspectorBesideChat
    ? inlineInspector
    : overlayInspector;
  const inspectorTab =
    inspectorSelection?.chatId === activeSessionId &&
    inspectorSelection?.usageRoute === usageRoute
      ? inspectorSelection.tab
      : usageRoute
        ? 'usage'
        : !chatWorkspace && inspectorBesideChat
          ? 'details'
          : null;
  const selectInspectorTab = useCallback(
    (tab: ChatInspectorTab | null) => {
      const selection = { chatId: activeSessionId, tab, usageRoute };
      if (inspectorBesideChat) {
        setInlineInspector(selection);
      } else {
        setOverlayInspector(selection);
      }
      if (tab === null) {
        setTurnPatch(null);
        if (inspectorBesideChat)
          (sessionContextReturnFocus ?? sessionContextChipRef.current)?.focus();
      }
    },
    [
      activeSessionId,
      inspectorBesideChat,
      sessionContextReturnFocus,
      usageRoute,
    ],
  );
  const openTurnPatch = useCallback(
    (target: ChatTurnPatchTarget, trigger: HTMLElement) => {
      setSessionContextReturnFocus(trigger);
      setTurnPatch({ chatId: activeSessionId, target });
      selectInspectorTab('changes');
    },
    [activeSessionId, selectInspectorTab],
  );
  const detailsScope = conversationConnection?.requestScope ?? requestAuthority;
  const detailsOwner = JSON.stringify([
    activeSessionId,
    detailsScope?.apiBase,
    detailsScope?.authorityKey,
  ]);
  const detailsOwnerRef = useRef(detailsOwner);
  detailsOwnerRef.current = detailsOwner;
  const [detailsTarget, setDetailsTarget] = useState<{
    owner: string;
    intent: ChatDetailsIntent;
    revision: number;
  }>();
  const openDetailsAt = useCallback(
    (intent: ChatDetailsIntent, trigger?: HTMLElement) => {
      if (
        !sessionContextAvailable ||
        detailsOwnerRef.current !== detailsOwner ||
        requestAuthority?.isCurrent() === false ||
        conversationConnection?.isCurrent() === false
      )
        return false;
      setDetailsTarget((previous) => ({
        owner: detailsOwner,
        intent,
        revision: (previous?.revision ?? 0) + 1,
      }));
      setSessionContextReturnFocus(trigger ?? sessionContextChipRef.current);
      if (inChatsRoute) selectInspectorTab('details');
      else setIsSessionContextSheetOpen(true);
      return true;
    },
    [
      sessionContextAvailable,
      detailsOwner,
      requestAuthority,
      conversationConnection,
      inChatsRoute,
      selectInspectorTab,
    ],
  );
  const openChatDetails = (trigger: HTMLElement) => {
    if (taskDetails) taskDetails.show(trigger);
    else if (inChatsRoute && inspectorTab === 'details')
      selectInspectorTab(null);
    else openDetailsAt({}, trigger);
  };
  const openChatUsage = () => openDetailsAt({ section: 'usage' });
  const openChatSetup = () => openDetailsAt({ section: 'setup' });
  useKeyboardShortcut(
    'dock.details',
    'i',
    ['cmd'],
    'Show chat details',
    () =>
      taskDetails
        ? taskDetails.show(sessionContextChipRef.current)
        : openDetailsAt({}),
    hasDetails && isPaneOpen && !readerCovered,
  );
  // Details belongs to the chat and authority that opened it: a new owner
  // closes the sheet.
  const sheetOwnerRef = useRef(detailsOwner);
  useEffect(() => {
    if (sheetOwnerRef.current === detailsOwner) return;
    sheetOwnerRef.current = detailsOwner;
    setIsSessionContextSheetOpen(false);
  }, [detailsOwner]);
  const composerFocusPhase = activeSession
    ? conversationOpenPhase(activeSession)
    : null;
  const composerCanTakeFocus =
    !!executionProfile && isPaneOpen && !importedSessionId && !readerCovered;
  const { requestComposerFocus, onComposerEnabledChange } = useWorkingChatFocus(
    {
      activeSessionId,
      ready: composerFocusPhase === 'writable' && composerCanTakeFocus,
      // A busy chat's composer still takes a draft ("Draft a follow-up…"):
      // a chat just started from the draft focuses it then.
      draftable: composerFocusPhase === 'busy' && composerCanTakeFocus,
      terminal:
        !activeSession ||
        !!activeSession.replay ||
        composerFocusPhase === 'read-only' ||
        composerFocusPhase === 'unverified',
      surfaceRef: conversationSurfaceRef,
    },
  );
  const selectWorkingChat = useCallback(
    (sessionId: string) => {
      focusSessionInPane(sessionId);
      requestComposerFocus(sessionId);
    },
    [focusSessionInPane, requestComposerFocus],
  );
  const closeImportedSession = useCallback(() => {
    navigationStore.dismissTranscriptChatLink();
    setImportedSessionId(null);
  }, [setImportedSessionId]);
  const openImportedSessionInPane = useCallback(
    (threadId: string) => {
      leaveNewChatDraft();
      onOpenInboxSession(threadId);
      if (!isFullscreenPlacement && !isDockOpen)
        setDockState(true, isDockMaximized);
    },
    [
      leaveNewChatDraft,
      onOpenInboxSession,
      isFullscreenPlacement,
      isDockOpen,
      setDockState,
      isDockMaximized,
    ],
  );
  const openChatForAgentInScopedPane = useCallback(
    (
      agent: AgentData,
      targetProjectSlug?: string,
      targetProjectName?: string,
      initialMessage?: string,
      modelOverride?: string,
      modelSource?: EffectiveModelSource,
      defaultModel?: string,
      defaultModelSource?: EffectiveModelSource,
      providerOptions?: Record<string, unknown>,
      initialAttachments?: FileAttachment[],
      providerId?: string,
      providerType?: string,
      executionAgent?: AgentData,
      expectedDefinitionFingerprint?: string,
      executionOnCurrentStation?: boolean,
      options?: { activate?: false },
    ) => {
      if (routeToScopedChatProject(targetProjectSlug)) return;
      const effectiveProjectSlug = hasImmutableProjectScope
        ? projectSlug
        : targetProjectSlug;
      const effectiveProjectName = hasImmutableProjectScope
        ? (projects.find((project) => project.slug === projectSlug)?.name ??
          targetProjectName)
        : targetProjectName;
      const sessionId = openChatForAgent(
        agent,
        effectiveProjectSlug,
        effectiveProjectName,
        initialMessage,
        modelOverride,
        modelSource,
        defaultModel,
        defaultModelSource,
        providerOptions,
        !isFullscreenPlacement,
        initialAttachments,
        providerId,
        providerType,
        executionAgent,
        expectedDefinitionFingerprint,
        executionOnCurrentStation,
        options,
      );
      if (
        options?.activate !== false &&
        !hasImmutableProjectScope &&
        effectiveProjectSlug
      ) {
        setActiveProjectSlug(effectiveProjectSlug);
      }
      return sessionId;
    },
    [
      hasImmutableProjectScope,
      isFullscreenPlacement,
      openChatForAgent,
      projectSlug,
      projects,
      routeToScopedChatProject,
      setActiveProjectSlug,
    ],
  );
  const openSelectedChat = (
    selection: StartChatSelection,
    options?: { activate?: false },
  ) => {
    const {
      agent,
      projectSlug,
      projectName,
      initialMessage,
      modelOverride,
      modelSource,
      defaultModel,
      defaultModelSource,
      providerOptions,
      providerId,
      providerType,
      experienceDraft,
      sendInitialMessage,
      executionAgentId,
      expectedDefinitionFingerprint,
      executionOnCurrentStation,
      initialFiles,
      ambientContext,
    } = selection;
    const executionAgent = executionAgentId
      ? agents.find(
          (entry) => entry.slug === executionAgentId && entry.executionDefault,
        )
      : undefined;
    if (executionAgentId && !executionAgent) {
      throw new Error(
        "The selected engine isn't available. Choose an engine again.",
      );
    }
    const sessionId = openChatForAgentInScopedPane(
      agent,
      projectSlug,
      projectName,
      initialMessage,
      modelOverride,
      modelSource,
      defaultModel,
      defaultModelSource,
      providerOptions,
      undefined,
      providerId,
      providerType,
      executionAgent,
      expectedDefinitionFingerprint,
      executionOnCurrentStation,
      options,
    );
    if (sessionId && (selection.permissions || selection.workspaceMode))
      updateChat(sessionId, {
        ...selection.permissions,
        startWorkspaceMode: selection.workspaceMode,
      });
    return {
      sessionId,
      agentSlug: agent.slug,
      initialMessage,
      experienceDraft,
      sendInitialMessage,
      initialFiles,
      ambientContext,
    };
  };

  const sendSeveralModelMessage = useSendMessage(apiBase, (sessionId) => {
    if (
      requestAuthority?.isCurrent() &&
      (inChatsRoute ? activeChat : navigationStore.getSnapshot().activeChat) ===
        sessionId
    ) {
      stampStartedChat(sessionId);
    }
  });
  const sendSeveralModelMessageRef = useRef(sendSeveralModelMessage);
  useLayoutEffect(() => {
    sendSeveralModelMessageRef.current = sendSeveralModelMessage;
  }, [sendSeveralModelMessage]);
  const handleStartNewChatWithMessage = useCallback(
    async (
      initialMessage?: string,
      attachments?: FileAttachment[],
      migratedTurnId?: string,
    ) => {
      if (!initialMessage?.trim() && !attachments?.length) {
        requestNewChat();
        return;
      }
      await startNewChatWithMessage({
        initialMessage,
        attachments,
        migratedTurnId,
        activeSession: activeSession ?? undefined,
        agents,
        openChatForAgent: openChatForAgentInScopedPane,
      });
    },
    [activeSession, agents, openChatForAgentInScopedPane, requestNewChat],
  );
  // #3310: fires from the chat-settings menu; the transcript's summary card
  // observes progress/failure through the shared mutation key.
  const generateSessionSummary = useGenerateSessionSummaryMutation();
  // New chats inherit the dock’s bound project, including explicit No project.
  const openNewChatDirect = useCallback(() => {
    setImportedSessionId(null);
    requestNewChat();
  }, [requestNewChat, setImportedSessionId]);
  const [visibleNewChatEpoch, setVisibleNewChatEpoch] = useState<number>();
  const openNewChatFromDesktopInbox = useCallback(
    (opener: HTMLButtonElement) => {
      // A warm child focuses on mount, before the dock's reveal effect.
      if (
        isPaneOpen &&
        !isMobile &&
        !importedSessionId &&
        !isChildReaderOpen &&
        !newChatDraftOpen.current
      ) {
        setVisibleNewChatEpoch(newChatRequestEpoch + 1);
      }
      setImportedSessionId(null);
      requestNewChat(undefined, opener);
    },
    [
      isPaneOpen,
      isMobile,
      importedSessionId,
      isChildReaderOpen,
      newChatRequestEpoch,
      requestNewChat,
      setImportedSessionId,
    ],
  );
  const openConversationInScopedPane = useCallback(
    (
      conversationId: string,
      agentSlug: string,
      targetProjectSlug?: string,
      projectName?: string,
      model?: string,
      conversationUpdatedAt?: string,
      acceptedModel?: string,
      execution?: Pick<
        OpenConversationOptions,
        | 'modelSource'
        | 'defaultModel'
        | 'defaultModelSource'
        | 'providerOptions'
        | 'providerId'
        | 'providerType'
        | 'hydrateMessages'
        | 'signal'
        | 'beforeFocus'
        | 'isCurrent'
        | 'revealDock'
        | 'replaceChatHistory'
      > & { keepLayoutUntilOpened?: boolean },
    ) => {
      // #3724 review (BLOCKING): classify BEFORE navigating. Routing first
      // and then discovering the catalog cannot answer produced a
      // 'catalog-pending' whose "nothing was navigated" claim was false —
      // the user had already been teleported to the other project. An
      // unanswered catalog refuses here, before any navigation.
      if (
        !agentsLoaded ||
        execution?.signal?.aborted ||
        execution?.isCurrent?.() === false
      )
        return false;
      // Failed or superseded hydration must not switch Projects. Route only
      // after the focus guard accepts, and still complete the open (#3687).
      return openConversation(conversationId, agentSlug, {
        projectSlug: targetProjectSlug,
        projectName,
        model,
        acceptedModel,
        ...execution,
        beforeFocus: () => {
          if (
            execution?.signal?.aborted ||
            execution?.isCurrent?.() === false ||
            execution?.beforeFocus?.() === false
          )
            return false;
          if (!execution?.keepLayoutUntilOpened)
            routeToScopedChatProject(targetProjectSlug, true);
          return true;
        },
        revealDock: execution?.revealDock !== false && !isFullscreenPlacement,
        conversationUpdatedAt,
      });
    },
    [
      agentsLoaded,
      isFullscreenPlacement,
      openConversation,
      routeToScopedChatProject,
    ],
  );
  const openReaderConversation = useCallback(
    async (
      args: Parameters<typeof openConversationInScopedPane>,
      request: ReturnType<typeof beginReaderOpen>,
      revealReader = true,
    ): Promise<ConversationOpenResult> => {
      const execution = args[7];
      const isCurrent = () =>
        request.current() &&
        !execution?.signal?.aborted &&
        execution?.isCurrent?.() !== false;
      try {
        const opened = await openConversationInScopedPane(
          args[0],
          args[1],
          args[2],
          args[3],
          args[4],
          args[5],
          args[6],
          {
            ...execution,
            // Selecting another reader retires focus, not healthy history data.
            isCurrent: request.dataCurrent,
            beforeFocus: () => {
              if (!isCurrent() || execution?.beforeFocus?.() === false)
                return false;
              request.accept();
              return true;
            },
          },
        );
        if (!request.ownsRequest() || (!opened && !isCurrent()))
          return 'cancelled';
        if (!opened)
          return agentsLoaded && agents.some((agent) => agent.slug === args[1])
            ? 'unavailable'
            : false;
        if (revealReader) {
          setMobileInboxOpen(false);
          leaveNewChatDraft();
          setImportedSessionId(null);
        }
        return true;
      } catch (error) {
        if (!isCurrent()) return 'cancelled';
        throw error;
      }
    },
    [
      agents,
      agentsLoaded,
      leaveNewChatDraft,
      openConversationInScopedPane,
      setImportedSessionId,
      setMobileInboxOpen,
    ],
  );
  const openSelectedConversationInScopedPane = useCallback(
    async (...args: Parameters<typeof openConversationInScopedPane>) => {
      const request = beginReaderOpen(args[7]?.isCurrent);
      try {
        return await openReaderConversation(args, request);
      } finally {
        request.finish();
      }
    },
    [beginReaderOpen, openReaderConversation],
  );
  const openSavedConversationForDock = useCallback(
    async (
      conversation: ConversationOpenRecovery['conversation'] | string,
      isCurrent?: () => boolean,
      keepReader = false,
      {
        recoverOnAttachFailure,
        ...options
      }: Pick<
        OpenConversationOptions,
        'revealDock' | 'signal' | 'beforeFocus'
      > & { recoverOnAttachFailure?: boolean } = {},
    ): Promise<true | 'unavailable' | 'cancelled'> => {
      let focusAllowed = true;
      const request = beginReaderOpen(
        () => !options.signal?.aborted && isCurrent?.() !== false,
      );
      try {
        const controller = await loadConversationOpenController();
        if (!request.current()) return 'cancelled';
        const opened = await controller.openConversationForDock(conversation, {
          apiBase,
          observation: workObservation,
          open: async (
            id,
            agent,
            slug,
            name,
            model,
            updated,
            accepted,
            execution,
          ) =>
            (await openReaderConversation(
              [
                id,
                agent,
                slug,
                name,
                model,
                updated,
                accepted,
                {
                  ...execution,
                  ...options,
                  beforeFocus: () => {
                    focusAllowed =
                      execution?.beforeFocus?.() !== false &&
                      options.beforeFocus?.() !== false;
                    return focusAllowed;
                  },
                },
              ],
              request,
              !keepReader,
            )) === true,
          projectName: (slug) =>
            projects.find((project) => project.slug === slug)?.name,
          findTab: (conversationId, connection) =>
            Object.entries(activeChatsStore.getSnapshot()).find(
              ([, chat]) =>
                chat.conversationId === conversationId &&
                chatBelongsToStation(chat, connection),
            )?.[0],
          updateChat,
          readChat: (tabId) => activeChatsStore.getSnapshot()[tabId],
          agentName: (id) => agents.find((agent) => agent.slug === id)?.name,
          recoverOnAttachFailure,
          setRecovery: (recovery) => {
            if (recovery && !keepReader) {
              leaveNewChatDraft();
              setImportedSessionId(null);
            }
            setConversationOpenRecovery(recovery);
          },
          lastCallerAccess: (conversationId) => {
            const last = conversationOpenRecoveryRef.current;
            return last?.conversation.id === conversationId
              ? last.callerAccess
              : undefined;
          },
          isCurrent: () => focusAllowed && request.current(),
        });
        if (!focusAllowed || !request.current()) return 'cancelled';
        if (!opened) return 'unavailable';
        return true;
      } catch (error) {
        if (!request.current()) return 'cancelled';
        throw error;
      } finally {
        request.finish();
      }
    },
    [
      apiBase,
      workObservation,
      beginReaderOpen,
      openReaderConversation,
      leaveNewChatDraft,
      setImportedSessionId,
      projects,
      updateChat,
      agents,
    ],
  );
  const openConversationForDock = useCallback(
    async (...args: Parameters<typeof openSavedConversationForDock>) =>
      (await openSavedConversationForDock(...args)) === true,
    [openSavedConversationForDock],
  );
  const openSavedInboxConversation = useCallback<
    WorkItemOpenHandlers['onOpenConversation']
  >(
    async (
      id,
      agentSlug,
      _project,
      _name,
      _model,
      _updated,
      _accepted,
      activation,
    ) => {
      if (activation?.signal?.aborted || activation?.isCurrent?.() === false)
        return 'cancelled';
      if (!agentsLoaded || !agents.some((agent) => agent.slug === agentSlug))
        return false;
      const title = activation?.conversationTitle;
      return openSavedConversationForDock(
        title === undefined ? id : { id, title },
        activation?.isCurrent,
        false,
        { ...activation, recoverOnAttachFailure: false },
      );
    },
    [agents, agentsLoaded, openSavedConversationForDock],
  );
  const retryActiveConversationOpen = useCallback(async () => {
    if (!activeSession?.conversationId) return;
    const controller = await loadConversationOpenController();
    await controller.retryActiveConversationForDock(
      activeSession.id,
      activeSession.conversationId,
      apiBase,
      updateChat,
      () =>
        showToast('Conversation resolution is unavailable. Try again.', {
          tone: 'error',
        }),
      (tabId) => activeChatsStore.getSnapshot()[tabId],
      workObservation,
      conversationConnection,
    );
  }, [
    activeSession,
    apiBase,
    showToast,
    updateChat,
    workObservation,
    conversationConnection,
  ]);
  const retryConversationOpenRecovery = useCallback(async () => {
    if (!conversationOpenRecovery) return;
    await openConversationForDock(conversationOpenRecovery.conversation);
  }, [conversationOpenRecovery, openConversationForDock]);
  const startNewFromConversationRecovery = useCallback(() => {
    // New opens the picker and creates nothing synchronously (#3170), so keep
    // the failed recovery visible until the user has actually selected a
    // replacement there.
    const before = new Set(Object.keys(activeChatsStore.getSnapshot()));
    openNewChatDirect();
    if (
      Object.keys(activeChatsStore.getSnapshot()).some((id) => !before.has(id))
    ) {
      setConversationOpenRecovery(null);
    }
  }, [openNewChatDirect]);
  const openWorkItemConversationInScopedPane = useCallback(
    (
      conversationId: string,
      agentSlug: string,
      targetProjectSlug?: string,
      projectName?: string,
      model?: string,
      conversationUpdatedAt?: string,
      acceptedModel?: string,
    ) =>
      openSelectedConversationInScopedPane(
        conversationId,
        agentSlug,
        targetProjectSlug,
        projectName,
        model,
        conversationUpdatedAt,
        acceptedModel,
      ),
    [openSelectedConversationInScopedPane],
  );
  const openColdConversationInScopedPane = useCallback(
    (
      conversationId: string,
      agentSlug: string,
      options?: OpenConversationOptions,
    ) =>
      openConversationInScopedPane(
        conversationId,
        agentSlug,
        options?.projectSlug,
        options?.projectName,
        options?.model,
        options?.conversationUpdatedAt,
        options?.acceptedModel,
        inChatsRoute ? { ...options, replaceChatHistory: true } : options,
      ),
    [inChatsRoute, openConversationInScopedPane],
  );
  useEffect(() => {
    const openNewChat = (event: Event) => {
      const intent = readNewChatIntent(event);
      if (!dockAcceptsNewChatIntent(intent, hasImmutableProjectScope)) return;
      // Tell the sender a dock took it, so it may hand its draft over.
      event.preventDefault();
      // A start held for a sign-in is bound to what the person signed in to:
      // this dock starts it only on that same Station, else it keeps the draft.
      requestNewChat(
        admitBoundNewChatIntent(
          intent,
          requestAuthority ? stationIdentityKey(requestAuthority) : undefined,
        ),
      );
    };
    // station#1297: `HomeView.continueWork` / `ProjectSidebar` request focus
    // from outside the ChatDock subtree. The request used to carry only
    // `sessionId` and silently drop when that id wasn't a live in-memory
    // tab — the same rehydrate-vs-navigate accident the inbox had. Fall
    // through to `openConversation` (rehydrate) and finally Activity
    // (a session Station cannot rehydrate) instead of no-oping.
    const focusChat = (detail: ChatFocusTarget) => {
      cancelReaderOpenAndChildren();
      const {
        sessionId,
        conversationId,
        agentSlug,
        projectSlug,
        projectName,
        model,
        conversationUpdatedAt,
        messageId,
        threadId,
      } = detail;
      const focusedSession = sessionId
        ? allSessions.find((session) => session.id === sessionId)
        : undefined;
      // #3724 review (HIGH): these used to route and RETURN, leaving the
      // session unfocused / the conversation unopened after the teleport —
      // the same seam-2 shape on the external focus-event path. Route, then
      // fall through to the open below (focusRoutableChatSession focuses by
      // id and only clears a stale filter, so it is safe after setLayout).
      if (focusedSession) {
        routeToScopedChatProject(focusedSession.projectSlug, true);
      }
      // A bare project route (no session, no conversation) is a pure
      // navigation event and may still return; when a conversation is named,
      // openWorkItemConversationInScopedPane routes internally.
      if (
        !sessionId &&
        !conversationId &&
        projectSlug &&
        routeToScopedChatProject(projectSlug)
      )
        return;
      if (
        sessionId &&
        focusRoutableChatSession(
          allSessions,
          sessionId,
          scopedProjectSlug ?? null,
          () => setProjectFilter(null),
          focusSessionInPane,
        )
      ) {
        if (messageId) revealChatMessage(messageId);
        return;
      }
      if (conversationId && agentSlug) {
        void Promise.resolve(
          openWorkItemConversationInScopedPane(
            conversationId,
            agentSlug,
            projectSlug,
            projectName,
            model,
            conversationUpdatedAt,
          ),
        ).then((opened) => {
          if (
            opened === true &&
            messageId &&
            navigationStore.getSnapshot().activeChat === conversationId
          )
            revealChatMessage(messageId);
          if (opened === 'unavailable') {
            showInboxOpenFailure(
              'Could not open this conversation. Try again.',
            );
            return;
          }
          if (opened === false) {
            // Same catalog rule as the inbox click path (#3724 review): an
            // unanswered catalog is not a deleted agent — say to wait
            // instead of bouncing to Activity.
            if (!agentsLoaded) {
              showInboxOpenFailure(
                'Still loading your agents — try this item again in a moment.',
              );
              return;
            }
            if (threadId) {
              collapseDockForNavigation();
              showSurface('chat', { session: threadId });
            }
          }
        });
        return;
      }
      if (threadId) {
        openImportedSessionInPane(threadId);
        if (messageId) revealChatMessage(messageId);
      }
    };
    const unregisterOpenChatsNavigation = openChatsStore.registerNavigation({
      focus: focusChat,
      openConversation: (conversation, current, options) =>
        openConversationForDock(conversation, current, false, options),
      // Remote transcript rendering has no safe cross-Station reader in this
      // slice. Route selection to its named connection instead of treating an
      // opaque remote conversation ID as a local one.
      focusRemote: ({ sourceInstanceId }) => {
        collapseDockForNavigation();
        navigate(
          `${COMPUTERS_PATH}?environment=${encodeURIComponent(sourceInstanceId)}`,
        );
      },
    });
    window.addEventListener('station:open-new-chat', openNewChat);
    return () => {
      window.removeEventListener('station:open-new-chat', openNewChat);
      unregisterOpenChatsNavigation();
    };
  }, [
    hasImmutableProjectScope,
    cancelReaderOpenAndChildren,
    collapseDockForNavigation,
    focusSessionInPane,
    navigate,
    openWorkItemConversationInScopedPane,
    openImportedSessionInPane,
    openConversationForDock,
    allSessions,
    routeToScopedChatProject,
    scopedProjectSlug,
    setProjectFilter,
    showInboxOpenFailure,
    agentsLoaded,
    showSurface,
    requestNewChat,
    requestAuthority,
  ]);

  const [routeOpen, setRouteOpen] = useState<{
    chatId: string;
    pending: boolean;
  } | null>(null);
  const [retryingRouteChat, setRetryingRouteChat] = useState(false);
  const retryRouteChat = () => {
    setRouteOpen(null);
    setRetryingRouteChat(true);
  };
  const beginColdReaderOpen = useCallback(() => {
    const request = beginReaderOpen();
    const opening =
      inChatsRoute && chatsRouteId
        ? { chatId: chatsRouteId, pending: true }
        : null;
    if (opening) setRouteOpen(opening);
    return {
      current: request.current,
      isCurrent: request.dataCurrent,
      shouldRetry: request.shouldRetry,
      beforeFocus: () => {
        if (!request.current()) return false;
        request.accept();
        return true;
      },
      finish: () => {
        request.finish();
        if (opening)
          setRouteOpen((current) =>
            current === opening ? { ...opening, pending: false } : current,
          );
      },
    };
  }, [beginReaderOpen, chatsRouteId, inChatsRoute]);
  const { pendingChat: openingChat } = useChatDockActiveChatSync({
    activeChat: inChatsRoute && retryingRouteChat ? null : activeChat,
    agentCatalogKey: agents
      .map((agent) => agent.slug)
      .sort()
      .join('\u0000'),
    agentsLoaded,
    apiBase,
    sessions,
    openConversation: openColdConversationInScopedPane,
    beginOpen: beginColdReaderOpen,
    setActiveSessionId,
    updateParams: inChatsRoute ? () => {} : updateParams,
    showSurface: inChatsRoute ? () => {} : showSurface,
  });
  // Give the shared sync one render with no pointer so Retry starts a fresh
  // lookup without changing the URL.
  useEffect(() => {
    if (retryingRouteChat) setRetryingRouteChat(false);
  }, [retryingRouteChat]);
  const routeAttempt =
    inChatsRoute && routeOpen?.chatId === chatsRouteId ? routeOpen : null;
  // The dock still holds the conversation it showed before; until the one
  // the URL names opens, cover it with the opening state.
  const requestedChat = inChatsRoute ? chatsRouteId : openingChat;
  const coveringStaleChat =
    requestedChat !== null &&
    activeSession?.conversationId !== requestedChat &&
    activeSession?.id !== requestedChat;
  // The opening state replaces the previous conversation everywhere it is
  // named: the header, the inbox selection and the This Chat card. A draft
  // or an imported session in front of it keeps its own identity.
  const showOpeningIdentity =
    coveringStaleChat &&
    (!inChatsRoute || routeAttempt?.pending === true) &&
    !showNewChatModal &&
    !importedSessionId;
  const openingLabel = openingConversationLabel(requestedChat);
  // Where this chat is the page, the panels beside it work for it.
  const isPageChat =
    useLayoutChatPlacement() === 'viewport'
      ? isFullscreenPlacement
      : inChatsRoute;
  const pageChatId =
    !isPageChat || showNewChatModal
      ? null
      : (importedSessionId ??
        requestedChat ??
        activeSession?.conversationId ??
        activeSession?.id ??
        null);
  const pageChatPending = coveringStaleChat && !importedSessionId;
  const pageChatProject = importedSessionId
    ? importedSession?.projectSlug
    : (activeSession?.projectSlug ?? scopedProjectSlug);
  const pageChatRemote = Boolean(
    taskStation ||
      activeSession?.stationBinding ||
      activeSession?.stationBindingInvalid,
  );
  useLayoutEffect(() => {
    if (!isPageChat) return;
    setPageChat(
      pageChatId === null
        ? null
        : {
            id: pageChatId,
            projectSlug:
              pageChatPending || pageChatRemote
                ? null
                : (pageChatProject ?? null),
            pending: pageChatPending,
            remote: pageChatRemote && !pageChatPending,
          },
    );
  }, [
    isPageChat,
    pageChatId,
    pageChatPending,
    pageChatProject,
    pageChatRemote,
  ]);
  useLayoutEffect(
    () => (isPageChat ? () => setPageChat(null) : undefined),
    [isPageChat],
  );
  // What the pane holds, for the bar's New chat, size control and menu
  // (`dockChromeActions`). The phone's Chats list is the bar's own to know.
  const dockShowing = showNewChatModal
    ? ('start' as const)
    : activeSession || importedSessionId || isChildReaderOpen
      ? ('chat' as const)
      : ('none' as const);
  // The chat in front of the person, for a phone bar's Back mark: it speaks
  // for the working chats behind that one. A draft or an imported chat in
  // front is none of the working chats, so every one of them is behind it.
  const frontChat =
    showNewChatModal || importedSessionId ? undefined : activeSession;
  const frontWorking = Boolean(
    frontChat &&
      activeTaskItem &&
      inboxWorkingChats.has(inboxWorkingKey(activeTaskItem)),
  );
  const headerAutomation =
    !showNewChatModal && !showOpeningIdentity && !importedSessionId
      ? activeOwningAutomation
      : undefined;
  // A reopened tab can still say “New chat” while the inventory already
  // knows its title, and a name a person gave wins over the tab's own. Use the
  // same identity in all three header layouts.
  const restoredTitle =
    activeSession?.title === 'New chat' ||
    activeOrchestrationSession?.titleSource
      ? activeOrchestrationSession?.displayTitle
      : undefined;
  const headerTitle = showNewChatModal
    ? newChatDraftTitle
    : importedSessionId
      ? importedTitle
      : showOpeningIdentity
        ? 'Chat'
        : restoredTitle || activeSession?.title;
  // One line for the open chat's bar and the phone's minimised bar.
  const activeChatIdentityLine =
    !showNewChatModal && !showOpeningIdentity && activeSession
      ? chatIdentityLine(
          activeChatAgent?.name ?? activeSession.agentName,
          visibleModelLabel,
          effectiveModels,
        )
      : undefined;
  const binding = activeSession?.stationBinding;
  const chatStationName =
    taskStation && !showNewChatModal
      ? taskStation
      : showNewChatModal ||
          coveringStaleChat ||
          importedSessionId ||
          !binding ||
          activeSession?.stationBindingInvalid ||
          binding.affinity.kind === 'host'
        ? undefined
        : pairedStationName(
            conversationConnection?.stationName ?? binding.stationName,
          );
  const showChatContent =
    workspaceShown && !conversationOpenRecovery && !importedSessionId;
  // #5592: an open chat pane with no chat in it shows the New chat draft,
  // ready to type, instead of an empty "No chat open" card. Nothing is
  // created until the draft is sent. Only when nothing is on its way in: a
  // chat the URL names, a session it names (opening the draft clears the
  // reader that session is about to take), one opening, a child reader, the
  // phone inbox, or a recovery prompt each keep the pane.
  // Only the visible pane owns a resting draft. A hidden Coding tab
  // must not claim a draft or take focus from the selected pane.
  const paneHasNoChat =
    (isFullscreenPlacement ? fullscreenOnScreen : isDockOpen) &&
    !coveringStaleChat &&
    showChatContent &&
    !isCollapsedDragPreview &&
    !showNewChatModal &&
    !activeChat &&
    !activeSession &&
    openingChat === null &&
    !workingParentPending &&
    !readerIntentPending &&
    !mobileInboxShown &&
    !isChildReaderOpen;
  // Any other way the draft closes (it started, or a chat opened over it)
  // ends its resting role; a later empty pane opens a fresh one. Declared
  // before the effect below, which marks the next one as resting.
  useEffect(() => {
    if (!showNewChatModal) restingDraft.current = false;
  }, [showNewChatModal]);
  // A chat someone picked that could not be opened owns the pane: its
  // recovery (Retry, and Start new chat only where the server allows one)
  // replaces the dock's own draft rather than sitting under it.
  useEffect(() => {
    if (conversationOpenRecovery && restingDraft.current && showNewChatModal)
      closeNewChatDraft();
  }, [conversationOpenRecovery, showNewChatModal, closeNewChatDraft]);
  useEffect(() => {
    if (restingSuppressed.current) {
      if (!isPaneOpen) restingSuppressed.current = false;
      return;
    }
    if (!paneHasNoChat) return;
    // Escape from the phone list can uncover a reader
    // with no destination. Keep Chats and its New chat action available.
    if (isMobile) {
      setMobileInboxOpen(true);
      return;
    }
    restingDraft.current = true;
    inboxDraftReturnFocus.current = null;
    setShowNewChatModal(true);
  }, [
    paneHasNoChat,
    isPaneOpen,
    isMobile,
    setMobileInboxOpen,
    setShowNewChatModal,
  ]);

  useEffect(() => {
    const openProjectChats = (event: Event) => {
      const detail = (event as CustomEvent<OpenProjectChatsDetail>).detail;
      if (!detail) return;
      const projectName =
        detail.projectName || detail.projectSlug || 'No Project';
      // A composer draft is for a NEW chat. Focusing an existing chat, or
      // routing to a scoped layout's own pane, would drop the text the
      // requester asked to offer, so the claiming pane opens its picker
      // directly. Only one pane claims (and a pane bound to another Project
      // never does), so exactly one picker opens and its chat starts in the
      // requested Project. The draft reaches the composer only after the
      // person picks an Agent, and nothing is sent.
      if (detail.composerDraft) {
        const claimed = claimComposerDraftRequest(event, {
          hasImmutableProjectScope,
          projectSlug,
          authorityKey: requestAuthority?.authorityKey,
        });
        if (!claimed) return;
        setProjectFilter(claimed.projectSlug);
        setActiveSessionId(null);
        setActiveChat(null);
        setNewChatProjectOverride({
          slug: claimed.projectSlug,
          name: projectName,
          composerDraft: detail.composerDraft,
        });
        restingDraft.current = false;
        inboxDraftReturnFocus.current = null;
        setShowNewChatModal(true);
        telemetry.track('ui.chat.entry', {
          source: detail.source ?? UNNAMED_PROJECT_CHAT_ENTRY_SOURCE,
          outcome: 'new-chat',
          projectScoped: claimed.projectSlug ? 1 : 0,
        });
        return;
      }
      if (!detail.projectSlug) return;
      if (routeToScopedChatProject(detail.projectSlug)) return;

      setProjectFilter(detail.projectSlug);
      if (isFullscreenPlacement) {
        const session = allSessions.find(
          (candidate) => candidate.projectSlug === detail.projectSlug,
        );
        if (session) {
          focusSessionInPane(session.id);
          return;
        }
        setActiveSessionId(null);
        setActiveChat(null);
        setNewChatProjectOverride({
          slug: detail.projectSlug,
          name: projectName,
        });
        restingDraft.current = false;
        inboxDraftReturnFocus.current = null;
        setShowNewChatModal(true);
        return;
      }
      const outcome = activateProjectChat({
        sessions: allSessions,
        projectSlug: detail.projectSlug,
        focusSession: focusSessionInPane,
        applyDockSnap,
      });
      if (outcome === 'focused') {
        telemetry.track('ui.chat.entry', {
          // #1536 M6/D4: the DISPATCHER names itself. This used to hardcode
          // `project-sidebar`, a pill deleted in archive#1629 — a listener
          // cannot know who called it, and outlived the only caller that made
          // the name true.
          source: detail.source ?? UNNAMED_PROJECT_CHAT_ENTRY_SOURCE,
          outcome: 'focused',
          projectScoped: 1,
        });
        return;
      }

      setActiveSessionId(null);
      setActiveChat(null);
      setNewChatProjectOverride({
        slug: detail.projectSlug,
        name: projectName,
      });
      restingDraft.current = false;
      inboxDraftReturnFocus.current = null;
      setShowNewChatModal(true);
      telemetry.track('ui.chat.entry', {
        source: detail.source ?? UNNAMED_PROJECT_CHAT_ENTRY_SOURCE,
        outcome: 'new-chat',
        projectScoped: 1,
      });
    };
    window.addEventListener(OPEN_PROJECT_CHATS_EVENT, openProjectChats);
    return () => {
      window.removeEventListener(OPEN_PROJECT_CHATS_EVENT, openProjectChats);
    };
  }, [
    applyDockSnap,
    allSessions,
    focusSessionInPane,
    hasImmutableProjectScope,
    isFullscreenPlacement,
    projectSlug,
    routeToScopedChatProject,
    setActiveChat,
    setActiveSessionId,
    setProjectFilter,
    setShowNewChatModal,
    requestAuthority?.authorityKey,
  ]);

  // A global launcher (header help, skill chords, share intake) can activate a
  // chat while a prior project-only view is still scoped. Clear that stale
  // presentation filter before active-chat synchronization so the newly
  // selected tab cannot be hidden behind an unrelated project scope.
  useEffect(() => {
    if (
      !hasImmutableProjectScope &&
      shouldClearProjectChatScope(projectFilter, activeChat, allSessions)
    ) {
      setProjectFilter(null);
    }
  }, [
    activeChat,
    allSessions,
    hasImmutableProjectScope,
    projectFilter,
    setProjectFilter,
  ]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const paletteId = useId();
  const paletteAnchorRef = useRef<HTMLDivElement>(null);
  const paletteReturnTo = useRef<HTMLElement[]>([]);
  const workspaceStatus = useChatWorkspaceStatus();
  useEffect(() => {
    if (!chatWorkspace) setPaletteOpen(false);
  }, [chatWorkspace]);
  const openChatPalette = useCallback((opener?: HTMLElement) => {
    paletteReturnTo.current = captureReturnFocus(opener);
    setPaletteOpen(true);
  }, []);
  const closeChatPalette = useCallback(
    (returnFocus: boolean) => {
      setPaletteOpen(false);
      if (returnFocus) {
        restoreReturnFocus(
          paletteReturnTo.current,
          document.getElementById(paletteId),
        );
      }
    },
    [paletteId],
  );
  const paletteAnchor = useCallback(() => {
    const header = isPaneOpen
      ? paletteAnchorRef.current?.closest<HTMLElement>('.chat-workspace-header')
      : null;
    return header ?? document.getElementById('station-main');
  }, [isPaneOpen]);
  // Where the dock shows the chat list, finding a chat is its search field.
  // A phone, and a dock on the side, have no list beside them to search.
  const [chatSearchRequested, setChatSearchRequested] = useState(false);
  const answerChatSearch = useCallback(() => setChatSearchRequested(false), []);
  const searchChatList = () => {
    if (!isPaneOpen) setDockState(true, isDockMaximized);
    setDeviceSetting('inboxOpen', true);
    setChatSearchRequested(true);
  };
  const searchChats = chatWorkspace
    ? openChatPalette
    : desktopInboxAvailable
      ? searchChatList
      : undefined;
  const requestOpenConversation =
    searchChats ?? (() => setShowSessionPicker(true));

  // Keyboard shortcuts — chat's own (new chat, open conversation, close tab,
  // session switching, cancel). `dock.toggle` / `dock.maximize` are
  // registered by `chrome` (`useDockShellChrome`), not here.
  useChatDockKeyboardShortcuts({
    sessions,
    closeTabVisible:
      isPaneOpen &&
      !readerCovered &&
      (!isFullscreenPlacement || fullscreenOnScreen),
    activeSession:
      importedSessionId || isChildReaderOpen ? null : activeSession,
    onCloseCurrent: importedSessionId
      ? closeImportedSession
      : activeSession && !showOpeningIdentity
        ? () => removeSession(activeSession.id)
        : undefined,
    onNewChat: openNewChatDirect,
    setShowSessionPicker,
    onSearchChats: searchChats,
    focusSession: focusSessionInPane,
  });

  // #2307: this pane renders inside `AuthorityQueryProvider`'s protected
  // subtree, so this is the ACTIVE authority's client, and an authority change
  // remounts the subtree with a fresh one. Registering it here (and releasing
  // it on unmount) is what lets the stream's session read-model refresh and
  // reconnect refetch write into the right cache — see
  // `ensureOrchestrationEventStream`'s `streamQueryClients`.
  const queryClient = useQueryClient();
  const bootstrap = useClientBootstrapReadiness();
  const streamAuthorityKey = bootstrap.authorityKey;
  useEffect(() => {
    if (bootstrap.status !== 'settled') return;
    return ensureOrchestrationEventStream(
      apiBase,
      queryClient,
      streamAuthorityKey,
      false,
      bootstrap.sharedRealtime,
    );
  }, [
    apiBase,
    queryClient,
    streamAuthorityKey,
    bootstrap.status,
    bootstrap.sharedRealtime,
  ]);

  // #2049: what a link in this conversation's rendered markdown may open.
  // The CONVERSATION's project, not the dock's binding — a model's
  // repo-relative path names a file in the checkout it was running in — and
  // the dock's alongside it, because a dock pane binds the dock's project and
  // the two differing is what makes the pane route wrong rather than merely
  // unavailable. `openPathInMain` is the route a preview took before #2049
  // and still takes on a mismatched binding or when the model refuses the
  // pane; a bottom-only device opens the pane over Chat (the phone layer).
  const conversationProjectSlug = activeSession?.projectSlug ?? null;
  const conversationProjectId = conversationProjectSlug
    ? (projects.find((project) => project.slug === conversationProjectSlug)
        ?.id ?? null)
    : null;
  // The provider's own fold predicate, CONSUMED rather than copied
  // (`useDockFoldsToOneRegion`, which `RegionModelProvider` derives its
  // `bottomOnly` from): a device the model will refuse a side region on must
  // not be offered one here, and two spellings of that rule could drift.
  const dockBottomOnly = useDockFoldsToOneRegion();
  /**
   * #2050: where the "Agents — N running" affordance goes. With a
   * side dock region on this device it places the Agents PANE, so the list
   * sits beside the conversation and stays there; on a bottom-only device,
   * where a side region is not available, it opens the sheet it always did.
   * `useShowSurface` rather than the region model, because Chat is a pane
   * renderer and pane renderers do not read region state.
   */
  const backgroundTasksOpensPane =
    !dockBottomOnly &&
    !inChatsRoute &&
    (!conversationConnection || conversationConnection.routeKind === 'host');
  // Two meanings, kept apart: the More-menu row TOGGLES the sheet it
  // announces as a dialog, while the phone's ⋯ sheet row (which dismisses its
  // own sheet) and the transcript banner OPEN it. Folding them into one toggle
  // would let a second entry point close a sheet it never opened. The pane
  // branch is the same either way — revealing a tab that is already there is
  // a reveal.
  const closeBackgroundTasks = useCallback(
    () => setIsBackgroundTasksOpen(false),
    [setIsBackgroundTasksOpen],
  );
  const showBackgroundTasks = useCallback(() => {
    if (backgroundTasksOpensPane) {
      showSurface('workspace-agents');
      return;
    }
    setIsBackgroundTasksOpen(true);
  }, [backgroundTasksOpensPane, setIsBackgroundTasksOpen, showSurface]);
  const toggleBackgroundTasks = useCallback(() => {
    if (backgroundTasksOpensPane) {
      showSurface('workspace-agents');
      return;
    }
    setIsBackgroundTasksOpen((open) => !open);
  }, [backgroundTasksOpensPane, setIsBackgroundTasksOpen, showSurface]);
  const sessionInventoryOffered = Boolean(
    !importedSessionId && !conversationOpenRecovery && inventoryExecutionId,
  );
  /**
   * The card's actions read the dock's handlers through a ref written each
   * render, so the props below depend only on the facts they show and stay
   * one object across the dock's resize frames and stream renders.
   */
  const sessionContextActions = {
    openLayout: handleOpenLayout,
    openChatInChats,
    setProject,
    setActiveWorkPanel,
    showBackgroundTasks,
    collapseDockForNavigation,
    showSurface,
    showToast,
    navigate,
  };
  const sessionContextActionsRef = useRef(sessionContextActions);
  sessionContextActionsRef.current = sessionContextActions;
  const sessionContextProjectSlug = activeSession?.projectSlug;
  const sessionContextDetailsId =
    activeTaskItem?.orchestrationThreadId ??
    activeSession?.currentSessionId ??
    activeSession?.conversationId;
  // As the menu: built-in Coding opens this chat in Chats, and is not offered
  // with the Chat workspace preview on (the card then offers the project).
  const sessionContextOpensChats = Boolean(builtinCodingEntry);
  const sessionContextChatId =
    activeSession?.conversationId ?? activeSession?.id;
  // Without the chat's own id there is nothing to open in Chats: the card
  // offers the project instead.
  const sessionContextLayoutSlug =
    !scopedProjectSlug &&
    sessionContextProjectSlug &&
    !(sessionContextOpensChats && (chatWorkspace || !sessionContextChatId))
      ? (sessionCodingLayout?.slug ?? null)
      : null;
  // A plugin layout is named by its own name, as in the composer's menu.
  const sessionContextLayoutName = sessionCodingLayout?.name;
  /**
   * The card's rows, each from a fact this dock already holds and each
   * opening a surface that already exists. Rows a fact cannot fill are
   * omitted by the card rather than worded as a state nothing computes.
   */
  // A string, so the memoised card compares it by value: the origin record is
  // rebuilt on every session-list read.
  const sessionOriginLabel = activeOrchestrationSession?.inputOrigin
    ? delegatedTaskLabel(activeOrchestrationSession.inputOrigin)
    : undefined;
  // #6067: the chat's Station tools, only while their preview is on. Keyed
  // by value, so the memoised card is not rebuilt on every session read.
  const sessionStationToolsKey =
    previewFlags.has('station-default-tools') &&
    activeOrchestrationSession?.stationTools
      ? JSON.stringify({
          fact: activeOrchestrationSession.stationTools,
          engine:
            activeExecutionAgent?.engineDisplayName ??
            chatEngineConnection?.name,
          provider: activeOrchestrationSession.provider,
          agent: hostConversation ? activeSession?.agentSlug : undefined,
        } satisfies StationToolsInput)
      : undefined;
  const sessionContextCardProps = useMemo(() => {
    if (!sessionContextAvailable) return null;
    const actions = () => sessionContextActionsRef.current;
    const projectSlug = sessionContextProjectSlug;
    return {
      workspace: {
        projectName: projectSlug ? (sessionProjectName ?? projectSlug) : null,
        directory: sessionDisplayCwd ?? null,
        managed: sessionCwdManaged,
        // The composer menu's own gate (#1536 F): this chat in Chats, or a
        // plugin layout that owns Chat, else the session's project page.
        action:
          projectSlug && sessionContextLayoutSlug
            ? sessionContextOpensChats
              ? {
                  label: OPEN_IN_CHATS_LABEL,
                  onSelect: () =>
                    sessionContextChatId &&
                    actions().openChatInChats(
                      projectSlug,
                      sessionContextChatId,
                    ),
                }
              : {
                  label: `Open in ${sessionContextLayoutName}`,
                  onSelect: () =>
                    actions().openLayout(projectSlug, sessionContextLayoutSlug),
                }
            : // A line about a folder opens the folder: with Chat workspace
              // it offers only Open files, and the Project is one press away
              // in Details' first line (owner's drawing, 2026-12-26).
              projectSlug && !chatWorkspace
              ? {
                  label: 'Open project',
                  onSelect: () => actions().setProject(projectSlug),
                }
              : undefined,
      },
      gitStatus,
      // The Active work Changed files panel renders only for a chat with a
      // project, so the row opens it only then.
      onOpenChanges: projectSlug
        ? () => actions().setActiveWorkPanel('files')
        : undefined,
      backgroundTasksRunning: runningWorkCount,
      agentsLabel: agentCounts.label,
      onOpenBackgroundTasks: () => actions().showBackgroundTasks(),
      conversationId: sessionContextConversationId,
      chatAgent: activeChatAgent
        ? {
            name: activeChatAgent.name,
            engine: activeExecutionAgent?.engineDisplayName,
          }
        : undefined,
      worktreeFacts,
      onOpenChatDetails: sessionContextDetailsId
        ? () => {
            actions().collapseDockForNavigation();
            actions().showSurface('chat', {
              session: sessionContextDetailsId,
            });
          }
        : undefined,
      origin: sessionOriginLabel,
      copyActions,
      stationTools: sessionStationToolsKey
        ? {
            key: sessionStationToolsKey,
            onOpen: (path: string) => {
              actions().collapseDockForNavigation();
              actions().navigate(path);
            },
          }
        : undefined,
    };
  }, [
    sessionStationToolsKey,
    sessionOriginLabel,
    copyActions,
    sessionContextAvailable,
    sessionContextProjectSlug,
    sessionProjectName,
    sessionDisplayCwd,
    sessionCwdManaged,
    sessionContextLayoutSlug,
    sessionContextOpensChats,
    sessionContextChatId,
    sessionContextLayoutName,
    chatWorkspace,
    gitStatus,
    runningWorkCount,
    agentCounts.label,
    sessionContextConversationId,
    activeChatAgent,
    activeExecutionAgent,
    worktreeFacts,
    sessionContextDetailsId,
  ]);
  // The pane owns one host across desktop/mobile header replacement. Header
  // remounts must not retire an exact-answer inspection during streaming.
  const sessionInventoryControls =
    sessionInventoryOffered && inventoryExecutionId
      ? {
          chatStoreId: inventoryChatStoreId!,
          executionId: inventoryExecutionId,
        }
      : undefined;
  // The classic Basis chip opens Details › Work at its answer, for this
  // dock's recorded chat only (another chat's chip opens the Basis pane).
  const answerDetailsChat = sessionInventoryControls?.chatStoreId;
  const openAnswerDetails = useCallback(
    (
      target: { chatStoreId?: string; sessionId: string; turnId: string },
      trigger: HTMLElement,
    ) =>
      Boolean(
        answerDetailsChat &&
          (target.chatStoreId ?? target.sessionId) === answerDetailsChat &&
          openDetailsAt(
            {
              section: 'work',
              answer: { sessionId: target.sessionId, turnId: target.turnId },
            },
            trigger,
          ),
      ),
    [answerDetailsChat, openDetailsAt],
  );
  const visibleSessionGit =
    sessionContextAvailable && !readerCovered && !showOpeningIdentity
      ? gitStatus
      : undefined;
  const previewChangeCount = visibleSessionGit?.isRepo
    ? visibleSessionGit.changes.length
    : 0;
  const previewChangesOpen = inChatsRoute
    ? inspectorTab === 'changes'
    : activeWorkPanel === 'files';
  const openPreviewChanges = (trigger?: HTMLElement) => {
    if (inChatsRoute)
      selectInspectorTab(inspectorTab === 'changes' ? null : 'changes');
    else handleToggleActiveWorkPanel('files', trigger);
  };
  const revealChatInDock = (chatId: string | null) =>
    navigate('/', {
      chat: chatId,
      dock: 'open',
      maximize: isMobile ? 'true' : null,
    });
  const memory = useChatMemoryAction({
    authority: requestAuthority,
    session:
      previewFlags.has('private-memory') &&
      hostBound &&
      conversationCanMutate &&
      !readerCovered &&
      !coveringStaleChat &&
      !showNewChatModal &&
      !importedSessionId &&
      !conversationOpenRecovery
        ? activeSession
        : undefined,
    recordedThreadId:
      activeOrchestrationSessionRead === 'present'
        ? activeOrchestrationSession?.threadId
        : undefined,
  });
  const chatCommands = [
    // #5869: Put in Orbit carries this chat's messages out of it.
    ...orbitChatCommands(
      putInOrbit,
      putInOrbitEnabled ? automationHeldReason : undefined,
    ),
    ...memory.actions,
    ...coordinatorActions,
  ];
  const dockMoreActions: DockMoreAction[] = [
    ...refreshInboxActions,
    ...(turnIntoTask
      ? [
          {
            key: 'turn-into-task',
            group: 'chat' as const,
            label: activeSession?.taskShaping
              ? 'Stop shaping this Task'
              : 'Make this a Task',
            onSelect: turnIntoTask,
          },
        ]
      : turnIntoTaskOffered && automationHeldReason
        ? [
            {
              key: 'turn-into-task',
              group: 'chat' as const,
              label: 'Make this a Task',
              disabled: true,
              disabledReason: automationHeldReason,
              onSelect: () => {},
            },
          ]
        : []),
    ...(saveToProject
      ? [
          {
            key: 'continue-in-project',
            group: 'chat' as const,
            label: 'Save to Project…',
            onSelect: saveToProject,
          },
        ]
      : turnIntoTaskOffered && continueInProjectEnabled && automationHeldReason
        ? [
            {
              key: 'continue-in-project',
              group: 'chat' as const,
              label: 'Save to Project…',
              disabled: true,
              disabledReason: automationHeldReason,
              onSelect: () => {},
            },
          ]
        : []),
    ...panelActions,
    ...(hostConversation &&
    activeSession?.conversationId &&
    !activeSession.replay
      ? [
          {
            key: 'conversation-history',
            group: 'chat' as const,
            label: 'History',
            onSelect: openConversationHistory,
          },
        ]
      : []),
    ...chatCommands.map((action) => ({
      ...action,
      group: 'chat' as const,
    })),
    ...copyActions.map((action) => ({ ...action, group: 'copy' as const })),
    ...(activeOrchestrationSession?.inputOrigin
      ? [
          {
            key: 'input-origin',
            group: 'about' as const,
            label: delegatedTaskLabel(activeOrchestrationSession.inputOrigin),
            disabled: true,
            onSelect: () => {},
          },
        ]
      : []),
  ];

  // One set of reader actions for the workspace header and phone sheet.
  // History also stays hidden while a different chat is opening.
  const readerActionsVisible =
    !showNewChatModal && !showOpeningIdentity && !readerCovered;
  const headerCodingLayout = readerActionsVisible
    ? codingLayoutAction
    : undefined;
  const openSessionContext = sessionContextAvailable
    ? (trigger: HTMLElement | null) => {
        setSessionContextReturnFocus(trigger);
        setIsSessionContextSheetOpen(true);
      }
    : undefined;
  const phoneProject =
    isMobile && conversationProjectSlug
      ? {
          name: sessionProjectName ?? conversationProjectSlug,
          onSelect: () => setProject(conversationProjectSlug),
        }
      : undefined;
  const chatActions: ChatActionsInput = {
    workspacePreview: chatWorkspace,
    projectSlug: activeSession?.projectSlug,
    openInCoding: headerCodingLayout,
    openTerminal:
      !isMobile && readerActionsVisible && activeSession?.projectSlug
        ? {
            disabledReason: !sessionDisplayCwd
              ? 'Set a working directory first'
              : terminalProjectMismatch
                ? `Dock is on ${terminalPaneProjectSlug ?? 'no project'}`
                : undefined,
            onSelect: openDockTerminal,
          }
        : undefined,
    sideChat:
      chatWorkspace && readerActionsVisible ? sideChatMenuAction : undefined,
    ...(importedSessionId
      ? {}
      : {
          changedFiles:
            !showNewChatModal &&
            !showOpeningIdentity &&
            activeSession?.projectSlug &&
            conversationCanMutate
              ? {
                  count: chatWorkspace
                    ? previewChangeCount
                    : gitStatus?.isRepo
                      ? gitStatus.changes.length
                      : 0,
                  checked: chatWorkspace
                    ? previewChangesOpen
                    : activeWorkPanel === 'files',
                  onToggle: chatWorkspace
                    ? openPreviewChanges
                    : (trigger) =>
                        handleToggleActiveWorkPanel('files', trigger),
                }
              : undefined,
          taskContext:
            activeSession?.projectSlug && conversationCanMutate
              ? {
                  checked: activeWorkPanel === 'context',
                  onToggle: (trigger) =>
                    handleToggleActiveWorkPanel('context', trigger),
                }
              : undefined,
          browseTurns:
            activeSession &&
            !conversationOpenRecovery &&
            inventoryExecutionId &&
            activeOrchestrationSessionRead === 'present'
              ? () =>
                  requestTurnBrowser(inventoryChatStoreId ?? activeSession.id)
              : undefined,
          history:
            hostConversation &&
            activeSession?.conversationId &&
            !activeSession.replay
              ? openConversationHistory
              : undefined,
          chatCommands,
          turnIntoTask: turnIntoTask
            ? {
                shaping: Boolean(activeSession?.taskShaping),
                onSelect: turnIntoTask,
              }
            : undefined,
          saveToProject,
          ...(automationHeldReason && turnIntoTaskOffered
            ? {
                withheld: {
                  reason: automationHeldReason,
                  turnIntoTask: true,
                  saveToProject: continueInProjectEnabled,
                },
              }
            : {}),
          copy: chatWorkspace
            ? copyActions.filter((action) => action.key !== 'copy-session-id')
            : copyActions,
          origin: sessionOriginLabel,
        }),
    backgroundTasks:
      activeSessionId && !importedSessionId
        ? {
            runningCount: backgroundTasksRunningCount,
            agentsLabel: agentCounts.label,
            opensPane: backgroundTasksOpensPane,
            open: isBackgroundTasksOpen,
            onSelect: isMobile ? showBackgroundTasks : toggleBackgroundTasks,
          }
        : undefined,
    phone: isMobile
      ? {
          sessionContext:
            !chatWorkspace && sessionContextAvailable
              ? {
                  status: sessionContextStatus?.text,
                  onOpen: (trigger) => openDetailsAt({}, trigger ?? undefined),
                }
              : undefined,
          onOpenChats: mobileInboxShown ? undefined : toggleMobileInbox,
          openProject: phoneProject,
          fullScreen: isFullscreenPlacement
            ? undefined
            : {
                maximized: isPaneMaximized,
                onSelect: isPaneMaximized
                  ? restoreDockFromMaximized
                  : () => applyDockSnap('full'),
              },
          regionPanes: chrome.selectRegionPane
            ? {
                panes: chrome.regionPanes,
                onSelect: chrome.selectRegionPane,
              }
            : undefined,
          clearScope:
            scopedProjectSlug && !hasImmutableProjectScope
              ? {
                  name:
                    projects.find(
                      (project) => project.slug === scopedProjectSlug,
                    )?.name ?? scopedProjectSlug,
                  onSelect: () => setProjectFilter(null),
                }
              : undefined,
        }
      : undefined,
    onOpenInChats:
      chatWorkspace &&
      !isFullscreenPlacement &&
      !showNewChatModal &&
      !showOpeningIdentity &&
      !importedSessionId &&
      hostConversation &&
      activeSession?.conversationId
        ? () => selectChatsRouteChat(activeSession.conversationId!)
        : undefined,
    onOpenInDock:
      inChatsRoute && chatsRouteId
        ? () => revealChatInDock(chatsRouteId)
        : undefined,
    onChatSettings: openChatSetup,
  };
  const menuActions: ChatWorkspaceAction[] = [
    // New chat is on the bar wherever it is useful. The Chats page is the
    // exception: its list beside the chat has New chat and can be hidden.
    ...(!isMobile && inChatsRoute
      ? [
          {
            key: 'new-chat',
            label: 'New chat',
            onSelect: openNewChatDirect,
          },
        ]
      : []),
    ...(activeSession && !showNewChatModal && !showOpeningIdentity
      ? [
          {
            key: 'close-chat',
            group: 'settings' as const,
            label: 'Close chat',
            onSelect: () => {
              navigationStore.closeReaderChat(
                mobileReaderHistoryId,
                [
                  activeChat,
                  activeSession.id,
                  activeSession.conversationId,
                ].filter((id) => typeof id === 'string'),
              );
              removeSession(activeSession.id);
            },
          },
        ]
      : []),
  ];
  if (chatWorkspace && previewFlags.has(DEVELOPER_TOOLS_FLAG)) {
    const copySession = copyActions.find(
      (action) => action.key === 'copy-session-id',
    );
    if (copySession) menuActions.push({ ...copySession, group: 'developer' });
  }
  const workspaceConversation =
    chatWorkspace &&
    hostConversation &&
    conversationCanMutate &&
    !showNewChatModal &&
    !showOpeningIdentity &&
    !activeSession?.replay &&
    activeSession?.conversationId
      ? {
          conversationId: activeSession.conversationId,
          agentSlug: activeSession.agentSlug,
        }
      : undefined;
  // A writable chat on this Station can be summarized in every layout: from
  // the chat menu with a preview, from the classic More menu and phone sheet
  // without one.
  const summaryConversation =
    hostConversation &&
    conversationCanMutate &&
    !showNewChatModal &&
    !showOpeningIdentity &&
    !activeSession?.replay &&
    activeSession?.conversationId
      ? {
          conversationId: activeSession.conversationId,
          agentSlug: activeSession.agentSlug,
        }
      : undefined;
  const workState = useConversationWorkState();
  const summary = useSessionSummaryQuery(
    summaryConversation?.agentSlug,
    summaryConversation?.conversationId,
  );
  const hideSummary = useDismissSessionSummaryMutation();
  const restoreSummary = useShowSessionSummaryMutation();
  const openReplyModelPicker = () => {
    selectInspectorTab(null);
    setDockState(true, isMobile || isDockMaximized);
    setMobileInboxOpen(false);
    chatInput.openModelForExecution();
  };
  const startFreshContext = (returnFocusTarget: HTMLElement | null) => {
    if (
      !canStartFreshContext ||
      !activeSession?.conversationId ||
      !requestAuthority?.isCurrent()
    )
      return;
    setContextResetSource({
      id: activeSession.conversationId,
      returnFocusTarget,
    });
  };
  const freshContextRefusal = conversationConnection
    ? 'A chat on another Station can’t start fresh context here.'
    : activeSession?.replay
      ? 'A replay can’t start fresh context.'
      : !conversationCanMutate
        ? 'This chat can’t start fresh context.'
        : handoffDisabledReason;
  localChatCommand.current = (command) => {
    switch (command) {
      case '/usage':
      case '/stats':
        openChatUsage();
        return 'handled';
      case '/tools':
      case '/mcp':
        openDetailsAt({ section: 'setup', anchor: 'tool-servers' });
        return 'handled';
      case '/fresh':
        // Refused visibly, keeping what was typed: never a silent no-op.
        if (!canStartFreshContext || handoffDisabledReason) {
          showToast(
            freshContextRefusal ?? 'This chat can’t start fresh context.',
            { tone: 'error' },
          );
          return 'refused';
        }
        startFreshContext(chatInput.textareaRef.current);
        return 'handled';
      case '/new':
      case '/resume':
      case '/chat':
        requestNewChat();
        return 'handled';
      case '/model':
        openReplyModelPicker();
        return 'handled';
      default:
        return false;
    }
  };
  const switchAgent = workspaceConversation
    ? {
        disabledReason: stagedAgentChange.pending
          ? 'Check the pending Agent change first.'
          : stagedAgentChange.previewChecking
            ? 'Checking Agent change settings…'
            : !conversationCanMutate
              ? switchBlockedReason
              : handoffDisabledReason,
        // The menu row replaces the composer's Switch agent, held for the
        // same reason, and opens the same dialog.
        onSelect: () => openConversationHandoff(sessionContextChipRef.current),
      }
    : undefined;
  const summaryPending =
    !summary.isSuccess ||
    generateSessionSummary.isPending ||
    hideSummary.isPending ||
    restoreSummary.isPending;
  const toggleSummary = async (conversation: {
    conversationId: string;
    agentSlug: string;
  }) => {
    if (summary.data) {
      hideSummary.mutate(conversation);
      return;
    }
    try {
      await restoreSummary.mutateAsync(conversation);
      const restored = await summary.refetch({ throwOnError: true });
      if (!restored.data) generateSessionSummary.mutate(conversation);
    } catch {
      showToast('Could not add the summary. Try again.', { tone: 'error' });
    }
  };
  if (workspaceConversation) {
    menuActions.push({
      key: 'summary',
      label: summary.data ? 'Hide summary' : 'Add summary',
      disabled: summaryPending,
      onSelect: () => void toggleSummary(workspaceConversation),
    });
    if (switchAgent)
      menuActions.push({
        key: 'switch-agent',
        label: 'Switch agent…',
        haspopup: 'dialog',
        ...switchAgent,
        disabled: Boolean(switchAgent.disabledReason),
      });
    if (canStartFreshContext)
      menuActions.push({
        key: 'fresh-context',
        label: 'Start fresh context…',
        haspopup: 'dialog',
        // This row replaces the composer's, which was held, with its reason,
        // while the chat could not hand off; the context boundary's status
        // rode along.
        ...(handoffDisabledReason
          ? { disabled: true, disabledReason: handoffDisabledReason }
          : contextBoundaryLabel
            ? { hint: contextBoundaryLabel }
            : {}),
        onSelect: startFreshContext,
      });
    const { conversationId } = workspaceConversation;
    const settled = Boolean(workState.settled[conversationId]);
    // Settlement refuses work that is running or waiting on the person, as
    // the inbox row's Mark done does: marked done mid-turn, the reply would
    // arrive already put away. Reopen stays, so a settled chat can come back.
    if (
      workState.supported &&
      (settled || !isSessionWorkActive(activeSession))
    ) {
      menuActions.push({
        key: 'mark-done',
        label: settled ? 'Reopen' : 'Mark done',
        disabled: workState.change.isPending,
        onSelect: () =>
          workState.change.mutate({ conversationId, settled: !settled }),
      });
    }
  }
  if (
    previewFlags.has(DEVELOPER_TOOLS_FLAG) &&
    hostConversation &&
    activeSession &&
    !activeSession.replay &&
    !showNewChatModal &&
    !showOpeningIdentity
  ) {
    menuActions.push({
      key: 'event-replay',
      group: 'developer' as const,
      label: 'Event replay',
      onSelect: handleReplayConversation,
    });
  }
  // Without the Chat workspace preview there is no chat menu: the classic
  // More menu and the phone sheet keep Summarize and Event replay,
  // the two commands the retired Chat settings panel held.
  const classicChat = !chatWorkspace;
  const classicChatRows: DockMoreAction[] = [];
  if (classicChat && summaryConversation)
    classicChatRows.push({
      key: 'summary',
      group: 'chat',
      label: summary.data ? 'Hide summary' : 'Summarize chat',
      disabled: summaryPending,
      onSelect: () => void toggleSummary(summaryConversation),
    });
  if (
    classicChat &&
    previewFlags.has(DEVELOPER_TOOLS_FLAG) &&
    hostConversation &&
    activeSession &&
    !activeSession.replay &&
    !showNewChatModal &&
    !showOpeningIdentity
  )
    classicChatRows.push({
      key: 'event-replay',
      group: 'developer',
      // Main's name for it (its Chat settings panel's Event replay).
      label: 'Event replay',
      onSelect: handleReplayConversation,
    });
  dockMoreActions.push(...classicChatRows);
  if (
    chatWorkspace &&
    hostConversation &&
    // An engine's chat answers for itself; a file-store chat has no Session
    // (#6940).
    (activeOrchestrationSession?.canRename ??
      (conversationCanMutate && !activeSession?.orchestrationSessionStarted)) &&
    activeSession?.conversationId &&
    !activeSession.replay &&
    !showNewChatModal &&
    !showOpeningIdentity &&
    !importedSessionId
  )
    menuActions.unshift({
      key: 'rename',
      label: 'Rename',
      haspopup: 'dialog',
      expanded: renameTrigger !== null,
      onSelect: setRenameTrigger,
    });
  const [latestFork, setLatestFork] = useState<{
    chatId: string;
    turn: ForkTurnSource;
  } | null>(null);
  const paletteOnly: ChatWorkspaceAction[] = [];
  if (
    latestFork &&
    latestFork.chatId === activeSession?.id &&
    workspaceConversation
  ) {
    const action = {
      key: 'fork',
      label: 'New chat from latest answer',
      ...(automationHeldReason
        ? { disabled: true, disabledReason: automationHeldReason }
        : {}),
      onSelect: () => {
        if (!automationHeldReason) handleForkFromTurn(latestFork.turn);
      },
    };
    paletteOnly.push({ ...action, surface: 'palette' });
  }
  const ownsChatCommands = Boolean(
    chatWorkspace &&
      frontChat &&
      isPaneOpen &&
      !showOpeningIdentity &&
      !readerCovered &&
      !mobileInboxShown &&
      !isChildReaderOpen &&
      (!isFullscreenPlacement || fullscreenOnScreen),
  );
  const chatCommandIdentity = ownsChatCommands
    ? {
        key: detailsOwner,
        isCurrent: () =>
          detailsOwnerRef.current === detailsOwner &&
          navigationStore.getSnapshot().activeChat === activeChat &&
          requestAuthority?.isCurrent() === true &&
          conversationConnection?.isCurrent() !== false,
        trigger: () =>
          sessionContextChipRef.current ?? paletteAnchorRef.current,
      }
    : undefined;
  const previewChanges =
    previewChangeCount > 0 &&
    activeSession?.projectSlug &&
    conversationCanMutate
      ? {
          count: previewChangeCount,
          open: previewChangesOpen,
          onOpen: () => openPreviewChanges(),
        }
      : undefined;
  const runningWork =
    activeSessionId && runningWorkCount > 0 ? (
      <LazyBoundary
        load={loadRunningWork}
        componentProps={{
          station: conversationConnection,
          runningFor: activeSessionId,
        }}
        surface={{ id: 'running-work', label: 'running work' }}
        pending={<SkeletonBlock label="Loading running work" />}
      />
    ) : undefined;
  const detailsModel = activeSession
    ? {
        // One Details for everyone (owner, 2026-12-22): the short-opening
        // scroll with or without Chat workspace. The copy actions are the
        // chat menu's in both (owner, 2026-12-23).
        redesigned: true,
        // The Chat inventory line opens Work, offered once this chat's
        // inventory can be read here (its host and this Station's authority):
        // never a line that opens nothing.
        onOpenWork:
          sessionInventoryControls && requestAuthority
            ? () => openDetailsAt({ section: 'work' })
            : undefined,
        canMutate: conversationCanMutate,
        // The Usage route opens Details at Usage, which is a section of it.
        target:
          detailsTarget?.owner === detailsOwner
            ? detailsTarget
            : chatWorkspace && inChatsRoute && inspectorTab === 'usage'
              ? {
                  owner: detailsOwner,
                  intent: { section: 'usage' as const },
                  revision: 0,
                }
              : undefined,
        agentModel: [
          activeChatAgent?.name ?? activeSession.agentName,
          activeChatModelLabel,
        ]
          .filter(Boolean)
          .join(' · '),
        // The row's own time, so the two never tell a chat's age apart.
        activeAt: activeTaskItem?.updatedAt
          ? new Date(activeTaskItem.updatedAt).toISOString()
          : activeOrchestrationSession?.createdAt,
        approvals: activeSession.lastAppliedApprovalMode
          ? approvalModeLabel(activeSession.lastAppliedApprovalMode)
          : 'Not recorded',
        goalSessionId: hostConversation
          ? activeSession.currentSessionId
          : undefined,
        switchAgent,
        onOpenSettings: () => navigate('/settings', { view: 'chat' }),
        usage: (
          <LazyBoundary
            load={loadChatDetailsUsage}
            componentProps={{}}
            surface={{ id: 'chat-details-usage', label: 'chat usage' }}
            pending={<SkeletonBlock label="Loading chat usage" />}
          />
        ),
        setup: (
          <LazyBoundary
            load={loadChatDetailsSetup}
            surface={{ id: 'chat-details-setup', label: 'chat setup' }}
            pending={<SkeletonBlock label="Loading chat setup" />}
            componentProps={{
              agent: activeChatAgent?.name ?? activeSession.agentName,
              engine: (() => {
                const engine =
                  chatEngineConnection?.name ??
                  activeSession.orchestrationProvider;
                return engine && (engineDisplayLabel(engine) ?? engine);
              })(),
              model: activeChatModelLabel ?? undefined,
              effort:
                typeof activeOrchestrationSession?.effectiveModelOptions
                  ?.effort === 'string'
                  ? effortLabel(
                      activeOrchestrationSession.effectiveModelOptions.effort,
                    )
                  : undefined,
              // Setup names what can be changed: the chat's approval mode
              // stands here, once; nothing recorded leaves the row out.
              approvals: activeSession.lastAppliedApprovalMode
                ? approvalModeLabel(activeSession.lastAppliedApprovalMode)
                : undefined,
              showNewSession:
                resolveEngineCapabilityMatrix(
                  chatEngineConnection?.id,
                  chatEngineConnection,
                ).modelSelection.overridePerTurn === false,
              modelBlockedReason: chatInput.modelSelectionReason,
              // Like the sheet's own rows, these close the Details sheet
              // before opening their surface, so focus never lands behind
              // an open dialog (the inline /chats inspector stays open).
              onOpenModel: conversationCanMutate
                ? () => {
                    setIsSessionContextSheetOpen(false);
                    openReplyModelPicker();
                  }
                : undefined,
              // Switch agent stays behind Chat workspace.
              onSwitch:
                chatWorkspace && switchAgent
                  ? () => {
                      setIsSessionContextSheetOpen(false);
                      switchAgent.onSelect();
                    }
                  : undefined,
              stationName: conversationConnection?.stationName,
              sessionId: hostConversation
                ? activeSession.currentSessionId
                : undefined,
              conversationCanMutate,
              // As the inspector reads it: the chat's own engine when its
              // orchestration Session has not loaded yet, so Codex and Muse
              // chats keep their Goal block.
              provider:
                activeOrchestrationSession?.provider ??
                activeSession.orchestrationProvider ??
                activeSession.provider,
              toolServers: activeSession.engineMcpServers,
              toolServersComplete: activeSession.engineMcpComplete,
              toolServersReconnect: activeSession.engineMcpReconnect,
              manageToolServers: hostConversation,
              engineConnectionId: hostConversation
                ? chatEngineConnection?.id
                : undefined,
            }}
          />
        ),
        work: (
          <LazyBoundary
            load={loadChatDetailsWork}
            surface={{ id: 'chat-details-work', label: 'chat work' }}
            pending={<SkeletonBlock label="Loading chat work" />}
            key={
              detailsTarget?.owner === detailsOwner
                ? detailsTarget.revision
                : detailsOwner
            }
            componentProps={{
              sessionId: activeSession.currentSessionId,
              // Linked pull requests are listed once, under Work's Checks
              // with their CI state, so Produced does not join them.
              messages: activeSession.messages,
              readTranscript: () => {
                const snapshot = transcriptSnapshotRef.current;
                const scope =
                  conversationConnection?.requestScope ?? requestAuthority;
                if (
                  snapshot?.chatId === activeSession.id &&
                  snapshot.conversationId === activeSession.conversationId &&
                  snapshot.requestScope.authorityKey === scope?.authorityKey &&
                  snapshot.requestScope.apiBase === scope?.apiBase &&
                  snapshot.requestScope.isCurrent()
                )
                  return snapshot;
              },
              taskId: activeOrchestrationSession?.inputOrigin?.taskId,
              hostInventory: hostConversation && !activeSession.replay,
              stationName: chatStationName,
              // Tasks name their Project by the slug they were created with
              // (`TaskGraphService`), and the Task picker lists by it.
              projectId: inventoryProjectSlug,
              conversationCanMutate,
              answer:
                detailsTarget?.owner === detailsOwner
                  ? detailsTarget.intent.answer
                  : undefined,
              answerRecord:
                detailsTarget?.owner === detailsOwner
                  ? detailsTarget.intent.answerRecord
                  : undefined,
              onOpenChanges: sessionContextCardProps?.onOpenChanges,
              onCloseDetails: () => setIsSessionContextSheetOpen(false),
            }}
          />
        ),
      }
    : undefined;
  const previewDetails = detailsModel;
  // What the inspector's Details blocks read from, for the dock's Details
  // and /chats alike; building it reads nothing.
  const activeFork =
    activeSession?.conversationId && hostConversation
      ? inventoryById.get(activeSession.conversationId)?.forkProvenance
      : undefined;
  const inspectorEffort =
    activeOrchestrationSession?.effectiveModelOptions?.effort ??
    activeOrchestrationSession?.effectiveModelOptions?.reasoningEffort;
  const inspectorModelId =
    activeOrchestrationSession?.reportedModel ??
    activeOrchestrationSession?.appliedModel ??
    activeChatModelId ??
    undefined;
  const inspectorIdentity = useAgentModelLabel({
    modelId: inspectorModelId,
    models: identityModels,
    effort:
      typeof inspectorEffort === 'string'
        ? effortLabel(inspectorEffort)
        : undefined,
  });
  const inspectorEngine =
    activeOrchestrationSession?.provider ?? activeSession?.provider;
  const { activeConnection } = useConnections();
  const [draftScope, setDraftScope] = useState<ChatScope>();
  const currentStation = activeConnection?.name ?? 'This Station';
  const chatScope = (): ChatScope | undefined => {
    if (showNewChatModal)
      return draftScope ?? { project: PROJECT_PENDING_LABEL };
    if (importedSessionId) {
      if (!importedSession)
        return {
          project:
            orchestrationSessionsStatus === 'pending'
              ? PROJECT_PENDING_LABEL
              : 'Project unavailable',
        };
      const project = sessionProjectLabel(importedSession);
      return {
        project:
          (!importedSession.delegation &&
            projects.find(({ slug }) => slug === project)?.name) ||
          project ||
          NO_PROJECT_LABEL,
        station: taskStation ?? currentStation,
        agent: importedSession.assignedAgentSlug,
        provider: importedSession.modelRoute?.label,
        model:
          importedSession.reportedModel ??
          importedSession.appliedModel ??
          importedSession.effectiveModel,
        access: 'View only',
      };
    }
    if (coveringStaleChat)
      return {
        project: showOpeningIdentity
          ? PROJECT_PENDING_LABEL
          : 'Project unavailable',
      };
    if (!activeSession) return;
    const approval =
      activeOrchestrationSession?.appliedApprovalMode ??
      activeSession.lastAppliedApprovalMode;
    return {
      project: chatProjectLabel(
        activeSession,
        sessionProjectName,
        activeOrchestrationSession,
        activeOrchestrationSessionRead,
      ),
      station:
        chatStationName ??
        conversationConnection?.stationName ??
        (hostConversation ? currentStation : undefined),
      agent: activeChatAgent?.name ?? activeSession.agentName,
      provider:
        activeOrchestrationSession?.modelRoute?.label ??
        chatModelProvider(
          effectiveModels,
          inspectorModelId,
          activeSession.providerId,
        ) ??
        (activeSession.providerId
          ? modelConnections.find(({ id }) => id === activeSession.providerId)
              ?.name
          : undefined),
      model: inspectorIdentity.model,
      access:
        conversationAccessFor(activeSession, conversationConnection)
          ?.continue === false
          ? 'View only'
          : approval
            ? approvalModeLabel(approval)
            : undefined,
    };
  };
  const headerScope = chatScope();
  const chatInspectorData = activeSession?.conversationId
    ? {
        conversationId: activeSession?.conversationId ?? '',
        apiBase: conversationConnection?.targetApiBase ?? apiBase,
        requestScope: conversationConnection
          ? {
              ...conversationConnection.requestScope,
              isCurrent: conversationConnection.isCurrent,
            }
          : hostConversation
            ? requestAuthority
            : null,
        station: conversationConnection ?? undefined,
        accountScope: hostConversation
          ? (requestAuthority ?? undefined)
          : undefined,
        connectionId: chatEngineConnection?.id,
        agent: activeChatAgent?.name ?? activeSession?.agentName,
        engine: chatEngineConnection?.name ?? inspectorEngine,
        provider: inspectorEngine,
        model: inspectorIdentity.model,
        modelId: inspectorModelId,
        effort: inspectorIdentity.effort,
        where:
          conversationConnection?.stationName ??
          (hostConversation ? activeConnection?.name : undefined),
        since:
          activeSession?.openTurnStartedAt ??
          activeOrchestrationSession?.createdAt,
        toolServers: activeSession?.engineMcpServers,
        lineage: activeFork
          ? {
              parent: activeFork.forkedFrom?.sourceConversationId,
              children: (activeFork.forkedTo ?? [])
                .filter(({ relation }) => relation === 'side-chat')
                .map(({ targetConversationId }) => targetConversationId),
              inventory: inventoryById,
              onOpen: selectChatsRouteChat,
            }
          : undefined,
        onOpenModel: conversationCanMutate ? openReplyModelPicker : undefined,
        modelBlockedReason: conversationCanMutate
          ? undefined
          : switchBlockedReason,
      }
    : undefined;
  const inspectorData = inspectorTab ? chatInspectorData : undefined;
  // With Chat workspace, Details holds the inspector's blocks in its one
  // scroll (N-1): what is running and its checkout, linked changes, lineage
  // and delegated work at Work's top; the account's week and the engine
  // history in Usage. The same in the dock's sheet and in /chats.
  const detailsCheckout =
    hostConversation && activeSession?.projectSlug && sessionDisplayCwd
      ? {
          projectSlug: activeSession.projectSlug,
          workingDir: sessionDisplayCwd,
        }
      : undefined;
  // Details' checkout rows open Changes: the inspector's tab in /chats, the
  // changed files panel beside the dock's chat.
  const openDetailsChanges = () => {
    if (inChatsRoute) selectInspectorTab('changes');
    else {
      setIsSessionContextSheetOpen(false);
      setActiveWorkPanel('files');
    }
  };
  // Open files browses the checkout in /chats; the dock has no file browser,
  // so it shows the chat's changed files.
  const openDetailsFiles = () => {
    if (inChatsRoute) selectInspectorTab('files');
    else openDetailsChanges();
  };
  // The blocks read the chat's facts (approvals, goal, running work) from
  // the card's details, as the inspector's Details did.
  const blockDetails = (
    cardProps: SessionContextCardProps,
  ): SessionContextCardProps => {
    const action = cardProps.workspace?.action;
    return {
      ...cardProps,
      // Open in Coding leaves the chat; the dock's sheet closes first.
      workspace: cardProps.workspace && {
        ...cardProps.workspace,
        action: action && {
          ...action,
          onSelect: () => {
            setIsSessionContextSheetOpen(false);
            action.onSelect();
          },
        },
      },
      details: {
        ...cardProps.details,
        ...previewDetails,
        approvals: activeSession?.lastAppliedApprovalMode
          ? approvalModeLabel(activeSession.lastAppliedApprovalMode)
          : undefined,
        runningWork,
      },
    };
  };
  const detailsBlocks = (
    cardProps: SessionContextCardProps | null | undefined,
  ) =>
    chatInspectorData && cardProps
      ? {
          // Each folded section's one figure, read only once Details is
          // open; the account's name and week follow Usage's own gates.
          summaries: {
            setup: (
              <LazyBoundary
                load={loadChatDetailsSetupSummary}
                surface={{ id: 'chat-details-setup-summary', label: 'account' }}
                pending={
                  <span
                    className="session-context-card__summary-pending"
                    aria-hidden="true"
                  />
                }
                componentProps={{}}
              />
            ),
            usage: (
              <LazyBoundary
                load={loadChatDetailsUsageSummary}
                surface={{ id: 'chat-details-usage-summary', label: 'usage' }}
                pending={
                  <span
                    className="session-context-card__summary-pending"
                    aria-hidden="true"
                  />
                }
                componentProps={{}}
              />
            ),
            work: (
              <LazyBoundary
                load={loadChatDetailsWorkSummary}
                surface={{ id: 'chat-details-work-summary', label: 'work' }}
                pending={
                  <span
                    className="session-context-card__summary-pending"
                    aria-hidden="true"
                  />
                }
                componentProps={{
                  data: chatInspectorData,
                  details: blockDetails(cardProps),
                }}
              />
            ),
          },
          customize: (
            <LazyBoundary
              load={loadChatDetailsCustomize}
              surface={{ id: 'chat-details-customize', label: 'customize' }}
              pending={null}
              componentProps={{}}
            />
          ),
          now: (
            <LazyBoundary
              load={loadChatDetailsNow}
              surface={{ id: 'chat-details-now', label: 'what is running' }}
              pending={<SkeletonBlock label="Loading what is running" />}
              componentProps={{
                data: chatInspectorData,
                details: blockDetails(cardProps),
                checkout: detailsCheckout,
                onOpenChanges: openDetailsChanges,
                onOpenFiles: openDetailsFiles,
              }}
            />
          ),
          overview: (
            <LazyBoundary
              load={loadChatDetailsOverview}
              surface={{
                id: 'chat-details-overview',
                label: 'what is running',
              }}
              pending={<SkeletonBlock label="Loading what is running" />}
              componentProps={{
                data: chatInspectorData,
                details: blockDetails(cardProps),
                checkout: detailsCheckout,
                onOpenUsage: () => openDetailsAt({ section: 'usage' }),
                onOpenChanges: openDetailsChanges,
                onOpenFiles: openDetailsFiles,
              }}
            />
          ),
          usageMore: (
            <LazyBoundary
              load={loadChatDetailsUsageMore}
              surface={{
                id: 'chat-details-usage-more',
                label: 'engine history',
              }}
              pending={<SkeletonBlock label="Loading engine history" />}
              componentProps={{
                data: chatInspectorData,
                details: blockDetails(cardProps),
              }}
            />
          ),
        }
      : {};
  // A file opens in a contributed layout that owns Chat. The built-in Coding
  // layout's address leads to Chats, which would drop the file.
  const fileLayoutSlug = sessionCodingLayout?.plugin
    ? sessionCodingLayout.slug
    : null;
  const conversationProjectDirectory = conversationProjectSlug
    ? (projects.find((project) => project.slug === conversationProjectSlug)
        ?.workingDirectory ?? null)
    : null;
  const conversationId = activeSession?.conversationId ?? null;
  // This conversation as a pane opener (docs/design/pane-relationships.md):
  // its session is the selection its previews belong to, so a preview opened
  // for one session hides while another is on screen and returns with it.
  const openerOwner = useContext(UnsavedGuardOwnerContext);
  usePublishOpenerSelection(
    openerOwner ?? WORKSPACE_CHAT_OPENER,
    conversationSelectionKey({
      conversationId,
      threadId: activeOrchestrationSession?.threadId,
      projectSlug: conversationProjectSlug,
    }),
  );
  const openerLabel = activeSession?.title || 'Chat';
  const linkProject = isPageChat
    ? pageChatPending || pageChatRemote
      ? null
      : (pageChatProject ?? null)
    : dockProjectSlug;
  const markdownLinkContext = useMemo(
    () => ({
      projectSlug: conversationProjectSlug,
      projectId: conversationProjectId,
      remote: !hostConversation,
      dockProjectSlug: linkProject,
      // The project checkout, and the directory the session runs in with the
      // thread the server reads it through (#2476).
      projectRoots: conversationProjectDirectory
        ? [conversationProjectDirectory]
        : [],
      sessionDirectory: sessionDisplayCwd,
      threadId: activeOrchestrationSession?.threadId ?? null,
      conversationId,
      openerLabel,
      openPathInMain:
        !inChatsRoute && conversationProjectSlug && fileLayoutSlug
          ? (path: string, lineRange?: { start: number; end: number }) =>
              setLayout(conversationProjectSlug, fileLayoutSlug, {
                openFilePreviewIntent: {
                  projectSlug: conversationProjectSlug,
                  path,
                  ...(lineRange ? { lineRange } : {}),
                },
              })
          : null,
    }),
    [
      fileLayoutSlug,
      inChatsRoute,
      hostConversation,
      conversationId,
      openerLabel,
      conversationProjectDirectory,
      conversationProjectId,
      conversationProjectSlug,
      linkProject,
      sessionDisplayCwd,
      activeOrchestrationSession?.threadId,
      setLayout,
    ],
  );

  const beginCurrentForkIntent = (relation?: 'side-chat') => {
    const viewId = activeSession?.id ?? activeChat;
    const view = viewId ? activeChatsStore.getSnapshot()[viewId] : undefined;
    if (
      !viewId ||
      !view ||
      !chatBelongsToStation(view) ||
      requestAuthority?.isCurrent() === false
    )
      return null;
    const generation = beginForkIntent(
      { id: viewId, conversationId: view.conversationId },
      () => requestAuthority?.isCurrent() !== false,
      relation,
    );
    return { generation, viewId, view };
  };

  const openForkDraft = async (
    source: ForkTurnSource,
    followUp?: ForkFollowUp,
    quiet = false,
    intent = beginCurrentForkIntent(),
    /** `side-chat`: the fork is recorded as a side chat of this chat. */
    relation?: 'side-chat',
  ) => {
    if (!intent) return null;
    const [
      { resolveHistoricalForkExecution },
      {
        getActiveReplay,
        getConversationTimelineContext,
        returnToLatestConversation,
      },
    ] = await Promise.all([
      import('./forkSourceExecution'),
      import('../../hooks/orchestration/replay/controller'),
    ]);
    if (
      intent.generation !== forkGenerationRef.current ||
      !isForkIntentCurrent()
    )
      return null;
    const timeline =
      getActiveReplay()?.replayId === intent.viewId
        ? getConversationTimelineContext()
        : null;
    const conversationId =
      timeline?.sourceConversationId ?? intent.view.conversationId;
    if (
      !conversationId ||
      (timeline &&
        (!timeline.isAuthorityCurrent() ||
          activeChatsStore.getSnapshot()[timeline.sourceChatId]
            ?.conversationId !== conversationId))
    ) {
      cancelFork();
      return null;
    }
    const sourceExecution = resolveHistoricalForkExecution(
      source.sessionId,
      orchestrationSessions,
    );
    const next: NonNullable<typeof forkSource> = {
      id: conversationId,
      agentSlug: source.agentSlug,
      turnId: source.turnId,
      projectSlug: timeline?.sourceProjectSlug ?? intent.view.projectSlug,
      projectName: timeline?.sourceProjectName ?? intent.view.projectName,
      model: source.model,
      modelSource: source.model ? 'runtime' : undefined,
      defaultModel: source.model,
      defaultModelSource: source.model ? 'runtime' : undefined,
      providerType: source.provider ?? sourceExecution.providerType,
      providerId: sourceExecution.providerId,
      providerOptions: sourceExecution.providerOptions,
      sourceSessionId: source.sessionId,
      followUp,
      quiet,
      ...(relation ? { relation } : {}),
    };
    setForkSource(next);
    setForkOperation({ pending: false, error: null });
    if (timeline) {
      // Returning to live removes the replay tab. The picker now belongs to
      // the exact live view the timeline was opened from.
      moveForkIntentToLiveView({ id: timeline.sourceChatId, conversationId });
      returnToLatestConversation();
    }
    return next;
  };

  /** #4406: the fork's own chat, once open, gets the message back. */
  const applyForkFollowUp = (
    conversationId: string,
    followUp: ForkFollowUp,
  ) => {
    const sessionId = Object.entries(activeChatsStore.getSnapshot()).find(
      ([, chat]) => chat.conversationId === conversationId,
    )?.[0];
    if (!sessionId) return;
    updateChat(sessionId, {
      input: followUp.text,
      ...(followUp.mode !== 'regenerate' && followUp.attachments.length
        ? { attachments: followUp.attachments }
        : {}),
    });
    if (followUp.mode === 'regenerate')
      setPendingGoalSend({
        sessionId,
        prompt: followUp.text,
        authority: requestAuthority,
        attachments: followUp.attachments.length
          ? followUp.attachments
          : undefined,
      });
    requestComposerFocus(sessionId, { whileBusy: true });
  };

  /**
   * A handoff to a paired Station saved this chat's history there as a new
   * conversation. Open it the way a paired-Station start opens (the tab is
   * bound to that Station's connection) under the imported conversation id,
   * and send the first turn through the tab's owner, so delivery, retry and
   * refusal take the same durable path as any message to that Station.
   */
  const continueOnStation = (
    result: ContinuedOnStation,
    sourceTitle?: string,
  ) => {
    const agent = agents.find((entry) => entry.slug === result.agentSlug);
    if (!agent) {
      showToast('This chat’s Agent is no longer available.', { tone: 'error' });
      return;
    }
    const sessionId = openChatForAgentInScopedPane(agent, result.projectSlug);
    if (!sessionId) {
      showToast(
        `The chat was saved on ${result.connection.stationName} but could not be opened.`,
        { tone: 'error' },
      );
      return;
    }
    updateChat(sessionId, {
      stationBinding: result.connection.binding,
      conversationId: result.receipt.conversationId,
      projectSlug: result.projectSlug,
      projectName: result.projectName,
      provider: undefined,
      executionAgentId: result.executionAgentId,
      executionOnCurrentStation: true,
      expectedDefinitionFingerprint: result.expectedDefinitionFingerprint,
      requestedModel: result.modelId,
      requestedProviderOptions: result.providerOptions,
      conversationOpenPending: false,
      // The first send goes when the composer holds exactly this prompt.
      input: result.message,
      title: sourceTitle || result.message.trim().slice(0, 80) || 'Chat',
    });
    if (!inChatsRoute) navigate(pathname, { chat: sessionId });
    setPendingGoalSend({
      sessionId,
      prompt: result.message,
      // The tab resolves its persisted owner (the paired Station) before sending.
      authority: undefined,
    });
  };

  const runFork = async (
    source: NonNullable<typeof forkSource>,
    agent: AgentData,
    targetProjectSlug: string | undefined,
    targetProjectName: string | undefined,
    choice?: ForkAgentChoice,
  ) => {
    if (!isForkIntentCurrent()) return;
    // A request that asks to be a side chat is not made once the preview is
    // off, which is also how a dialog left open for it cannot retry it. The
    // live value is read, not the one this call was created with.
    if (source.relation && !sideChatsEnabledRef.current) {
      cancelFork();
      return;
    }
    const generation = ++forkGenerationRef.current;
    const controller = new AbortController();
    forkAbortRef.current = controller;
    setForkOperation({ pending: true, error: null });
    try {
      const [{ runForkAttempt }, { forkOpenExecution }] = await Promise.all([
        import('./forkAttemptKey'),
        import('./forkSourceExecution'),
      ]);
      if (generation !== forkGenerationRef.current || !isForkIntentCurrent())
        return;
      const opened = await runForkAttempt(
        {
          sourceConversationId: source.id,
          // A side chat is its own request: it never replays, or is replayed
          // by, an ordinary fork of the same turn to the same Agent.
          turnId: source.relation
            ? `${source.relation}:${source.turnId || 'latest'}`
            : source.turnId,
          targetAgentId: agent.slug,
        },
        async (idempotencyKey) => {
          // The last look before the request leaves.
          if (
            source.relation &&
            (!sideChatsEnabledRef.current || !isForkIntentCurrent())
          ) {
            cancelFork();
            throw new DOMException('Fork superseded', 'AbortError');
          }
          const result = await forkConversation(
            source.agentSlug,
            source.id,
            agent.slug,
            {
              // No turn named (a side chat of a chat whose engine records
              // none): Station forks at the latest completed turn.
              branchPointTurnId: source.turnId || undefined,
              targetProjectSlug,
              idempotencyKey,
              signal: controller.signal,
              ...(source.relation ? { relation: source.relation } : {}),
            },
          );
          // Superseded: throw rather than finish, so the key is kept and a
          // later attempt to this Agent replays the fork Station created. A
          // marked fork is also superseded by the preview being turned off.
          if (
            generation !== forkGenerationRef.current ||
            !isForkIntentCurrent() ||
            (source.relation && !sideChatsEnabledRef.current)
          )
            throw new DOMException('Fork superseded', 'AbortError');
          const open = await openConversation(
            result.conversationId,
            agent.slug,
            {
              projectSlug: targetProjectSlug,
              projectName: targetProjectName,
              ...forkOpenExecution(source, agent.slug, choice),
              hydrateMessages: true,
              signal: controller.signal,
              revealDock: !isFullscreenPlacement,
              beforeFocus: () => {
                // The fork's open navigates, which dismisses the draft's Back
                // entry: settle first.
                if (
                  !isForkIntentCurrent() ||
                  generation !== forkGenerationRef.current ||
                  (source.relation && !sideChatsEnabledRef.current)
                )
                  return false;
                selectForkDestination();
                settleDockForStartedDraft();
                return commitForkOpenBoundary({
                  signal: controller.signal,
                  generation,
                  currentGeneration: () => forkGenerationRef.current,
                  route: () => routeToScopedChatProject(targetProjectSlug),
                });
              },
            },
          );
          // Superseded: throw rather than finish, so the key is kept and a
          // later attempt to this Agent replays the fork Station created.
          if (
            generation !== forkGenerationRef.current ||
            !isForkIntentCurrent()
          )
            throw new DOMException('Fork superseded', 'AbortError');
          // A failed open keeps the attempt's key, so a retry replays this
          // same fork instead of creating a second one.
          if (!open)
            throw new Error('The fork was created but could not be opened.');
          return result.conversationId;
        },
        {
          isKeyConflict: (error) =>
            (error as { code?: unknown } | null)?.code ===
            CONVERSATION_FORK_REFUSAL_CODES.idempotencyConflict,
        },
      );
      if (generation !== forkGenerationRef.current) return;
      // Close the dialog first (its request is done, so nothing to abort):
      // its focus return then yields to the composer the follow-up focuses.
      if (forkAbortRef.current === controller) forkAbortRef.current = null;
      cancelFork();
      if (source.followUp) applyForkFollowUp(opened, source.followUp);
      invalidate(conversationQueries.inventory().queryKey);
      invalidate(orchestrationQueries.sessions().queryKey);
    } catch (error) {
      if (generation !== forkGenerationRef.current || controller.signal.aborted)
        return;
      const refusalCopy = await import('./conversationRefusalCopy').catch(
        () => undefined,
      );
      if (generation !== forkGenerationRef.current || controller.signal.aborted)
        return;
      // A quiet fork (Regenerate / Edit and resend) that failed now shows its
      // dialog, and keeps showing it through a retry from there.
      if (source.quiet) setForkSource({ ...source, quiet: false });
      setForkOperation({
        pending: false,
        error:
          error instanceof Error
            ? (refusalCopy?.conversationRefusalMessage(error) ??
              userFacingErrorMessage(error))
            : 'Could not create the fork. Try again.',
      });
    } finally {
      if (forkAbortRef.current === controller) forkAbortRef.current = null;
    }
  };

  /**
   * #4406: Regenerate and Edit and resend. Both fork just before the
   * person's message, so the original answer stays, and run with the
   * message's own Agent; the fork draft shows the pending fork and any error,
   * and stays on its Agent list when that Agent cannot run now.
   */
  const resendFromMessage = async (request: MessageResendRequest) => {
    const intent = request.fork ? beginCurrentForkIntent() : null;
    if (request.fork && !intent) return;
    let attachments: FileAttachment[];
    try {
      const { resolveRetryAttachments, retryAttachmentsFromParts } =
        await import('./retry-attachments');
      attachments = await resolveRetryAttachments(
        retryAttachmentsFromParts(request.parts, 'resend'),
        apiBase,
      );
    } catch (error) {
      if (intent && intent.generation !== forkGenerationRef.current) return;
      if (intent) cancelFork();
      showToast(
        describeFailedAction(
          "Couldn't read this message's files.",
          describeStationFailure(error),
        ),
        { tone: 'error' },
      );
      return;
    }
    const followUp: ForkFollowUp = {
      mode: request.mode,
      text: request.text,
      attachments,
    };
    if (!request.fork) {
      // The message opened the conversation, so a fork before it would be
      // empty: a new chat with the same Agent and Project is that fork.
      const agent = activeSession
        ? agents.find((entry) => entry.slug === activeSession.agentSlug)
        : undefined;
      if (!activeSession || !agent) {
        showToast('This chat’s Agent is no longer available.', {
          tone: 'error',
        });
        return;
      }
      const sessionId = openChatForAgentInScopedPane(
        agent,
        activeSession.projectSlug,
        activeSession.projectName,
        request.text,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        request.mode === 'edit' ? attachments : undefined,
      );
      if (!sessionId) return;
      if (request.mode === 'regenerate')
        setPendingGoalSend({
          sessionId,
          prompt: request.text,
          authority: requestAuthority,
          attachments: attachments.length ? attachments : undefined,
        });
      requestComposerFocus(sessionId, { whileBusy: true });
      return;
    }
    // The message's own Agent runs it: with that Agent runnable there is
    // nothing to pick, so the fork runs without the dialog, which shows only
    // if it fails (with the reason and a retry) or the Agent cannot run.
    const agent = agents.find(
      (entry) =>
        entry.slug === (request.targetAgent ?? request.fork?.agentSlug) &&
        agentRunnability(entry).runnable,
    );
    const source = await openForkDraft(
      request.fork,
      followUp,
      Boolean(agent),
      intent,
    );
    if (!source) return;
    if (agent) {
      // No dialog while it runs: say so, as a fork takes a moment to open.
      showToast(
        request.mode === 'continue'
          ? 'Opening a new chat…'
          : request.mode === 'regenerate'
            ? 'Regenerating…'
            : 'Opening the edit…',
        { tone: 'info' },
      );
      await runFork(source, agent, source.projectSlug, source.projectName);
    }
  };

  /**
   * #5865: open a side chat of this chat. It is an ordinary fork, through the
   * fork actions above (the ones Fork from here, Regenerate and Edit and resend
   * use): at this chat's latest completed turn, with the same Agent and
   * Project, an empty composer, and the side chat marker on the request. It
   * runs quietly, with the fork dialog only if it fails or the Agent cannot
   * run. It takes no question: the question is asked in the side chat.
   *
   * Returns why it cannot start, in a few words, or nothing once it has.
   */
  const startSideChat = (): string | undefined => {
    if (!sideChatsEnabled || !activeSession || !hostConversation)
      return SIDE_CHAT_NOT_HERE;
    if (sideChatRelation.state === 'side-chat') return SIDE_CHAT_NESTED;
    if (sideChatRelation.state === 'unknown') return SIDE_CHAT_NOT_HERE;
    if (!activeSession.conversationId) return SIDE_CHAT_NEEDS_REPLY;
    // The chat's rows as its transcript shows them, else the tab's own. A
    // reopened chat holds none in its tab until its transcript has loaded.
    const snapshot = transcriptSnapshotRef.current;
    const rows =
      snapshot?.chatId === activeSession.id &&
      snapshot.conversationId === activeSession.conversationId
        ? snapshot.messages
        : activeSession.messages;
    const known = latestSideChatSource({ ...activeSession, messages: rows });
    if (rows.length > 0 && !known) return SIDE_CHAT_NEEDS_REPLY;
    // No rows to read yet: Station picks the latest completed turn, and
    // refuses when there is none (the fork dialog then says so).
    const turn = known ?? { turnId: '', agentSlug: activeSession.agentSlug };
    const intent = beginCurrentForkIntent('side-chat');
    if (!intent) return 'Unavailable right now';
    const agent = agents.find(
      (entry) =>
        entry.slug === turn.agentSlug && agentRunnability(entry).runnable,
    );
    void (async () => {
      const source = await openForkDraft(
        turn,
        undefined,
        Boolean(agent),
        intent,
        'side-chat',
      );
      if (!source || !agent) return;
      showToast('Opening a side chat', { tone: 'info' });
      await runFork(source, agent, source.projectSlug, source.projectName);
    })();
    return undefined;
  };

  /** The side chat's parent's open tab, if it has one. */
  const findSideChatParentTab = () =>
    sideChatParent
      ? (sideChatParent.tabId ??
        Object.entries(activeChatsStore.getSnapshot()).find(
          ([, chat]) =>
            chat.conversationId === sideChatParent.conversation.id &&
            chatBelongsToStation(chat),
        )?.[0])
      : undefined;

  /** The side chat's parent on screen: its open tab, or opened from Station. */
  const returnToSideChatParent = async () => {
    if (!sideChatParent) return;
    if (inChatsRoute) {
      selectChatsRouteChat(sideChatParent.conversation.id);
      return;
    }
    const open = findSideChatParentTab();
    if (open) {
      focusSessionInPane(open);
      return;
    }
    const opened = await openSavedConversationForDock(
      sideChatParent.conversation,
    );
    if (opened === 'unavailable')
      showToast('That chat could not be opened.', { tone: 'error' });
  };

  // Turning the preview off retires a fork that asked to be a side chat. The
  // intent carries the relation from the moment it begins, so this also
  // reaches one still waiting on its imports, before a dialog or a request.
  useLayoutEffect(() => {
    sideChatsEnabledRef.current = sideChatsEnabled;
    if (!sideChatsEnabled) retireMarkedFork();
  }, [sideChatsEnabled, retireMarkedFork]);

  useLayoutEffect(() => {
    sideChatActionsRef.current = {
      start: startSideChat,
      openParent: () => void returnToSideChatParent(),
    };
  });

  const messageActionsRef = useRef({ openForkDraft, resendFromMessage });
  useLayoutEffect(() => {
    messageActionsRef.current = { openForkDraft, resendFromMessage };
  });
  const handleForkFromTurn = useCallback((source: ForkTurnSource) => {
    void messageActionsRef.current.openForkDraft(source);
  }, []);
  const handleResendFromMessage = useCallback(
    (request: MessageResendRequest) => {
      void messageActionsRef.current.resendFromMessage(request);
    },
    [],
  );

  const parentRequestScope =
    conversationConnection?.requestScope ?? requestAuthority;
  const canInstructChild =
    activeSession &&
    !activeSession.replay &&
    !importedSessionId &&
    parentRequestScope &&
    (conversationConnection
      ? conversationConnection.isCurrent()
      : requestAuthority?.isCurrent()) &&
    chatBelongsToStation(activeSession, conversationConnection) &&
    conversationAccessFor(activeSession, conversationConnection)?.continue;

  const finishStartedDraft = (sessionId: string) => {
    requestComposerFocus(sessionId, { whileBusy: true });
    giveTypingTo((typed) => {
      const input = `${activeChatsStore.getSnapshot()[sessionId]?.input ?? ''}${typed}`;
      updateChat(sessionId, { input });
      chatDraftsStore.set(sessionId, input);
    });
    // Settle before navigation dismisses the draft's Back entry.
    settleDockForStartedDraft();
    setShowNewChatModal(false, undefined, 'started');
    if (!inChatsRoute) navigate(pathname, { chat: sessionId });
    setNewChatProjectOverride(null);
    setHandoffSource(null);
  };
  const startSeveralModels = (
    runSeveralModelStart: typeof import('./severalModelStart').runSeveralModelStart,
    reportDraftStart: typeof import('./reportDraftStart').reportDraftStart,
    starts: SeveralModelStart[],
    draftText: string,
    another?: StartAnother,
    /** Sent by a page, which keeps its own text and hears the result. */
    fromPage = false,
  ) => {
    const lifetime = severalStartLifetime.current;
    if (!lifetime) {
      another?.onResult('not-sent', {
        text: 'The Station connection changed.',
      });
      return;
    }
    const settleText =
      another && !fromPage
        ? reserveNewChatText(newChatScopeRef.current, draftText)
        : undefined;
    if (another && !fromPage && !settleText) {
      another.onResult('reserved', {
        text: 'This message is already being sent.',
      });
      return;
    }
    let backgroundId: string | undefined;
    let prepared:
      | {
          message: string;
          connection?: NonNullable<
            Parameters<typeof sendSeveralModelMessage>[7]
          >['connection'];
        }
      | undefined;
    const reports = reportDraftStart({
      another,
      draftText,
      count: starts.length,
      lifetime: lifetime.signal,
      settleText,
      isCurrent: () => requestAuthority?.isCurrent() === true,
      draftOpen: () => fromPage || newChatDraftOpen.current,
      paneOpen: () => fromPage || paneOpen.current,
      releaseSender: () => {
        const sessionId = backgroundId;
        if (!sessionId) return;
        backgroundId = undefined;
        setBackgroundDraftStarts((current) =>
          current.filter((request) => request.sessionId !== sessionId),
        );
      },
      focusChat: (sessionId) => focusSessionInPaneRef.current(sessionId),
      getConnection: () => prepared?.connection,
      requestAuth,
      showToast,
      upsertToast,
    });
    const canStart = () =>
      Boolean(
        requestAuthority?.isCurrent() &&
          (starts.length === 1 || severalModelsEnabledRef.current) &&
          (!another ||
            fromPage ||
            reports.firstFinished ||
            startAnotherEnabledRef.current) &&
          prepared?.connection?.isCurrent() !== false,
      );
    return runSeveralModelStart(starts, {
      canStart,
      lifetime: lifetime.signal,
      onStopped: reports.onStopped,
      onSummary: reports.onSummary,
      onLateResult: reports.onLateResult,
      onFirstResult: reports.onFirstResult,
      open: (selection, first) => {
        const chat = openSelectedChat(
          selection,
          first && !another ? undefined : { activate: false },
        );
        if (chat.sessionId && starts.length > 1) {
          updateChat(chat.sessionId, { startComparison: true });
        }
        if (first) reports.setPrompt(chat.initialMessage);
        if (chat.sessionId) another?.onOpened?.();
        if (chat.sessionId && first && !another)
          finishStartedDraft(chat.sessionId);
        return chat.sessionId
          ? { ...chat, sessionId: chat.sessionId }
          : undefined;
      },
      send: async (chat, first, { onSending, ...observers }, signal) => {
        let admissionReported = false;
        let requestMade = false;
        const onForegroundRequest = (clientTurnId: string) => {
          requestMade = true;
          if (first) {
            reports.setTurn(clientTurnId);
            onSending();
          }
        };
        const onAdmission: NonNullable<typeof observers.onAdmission> = (
          status,
          error,
        ) => {
          admissionReported = true;
          observers.onAdmission?.(status, error);
        };
        const finish = (result: unknown) => {
          if (result === false && !admissionReported) {
            if (!requestMade && first)
              reports.setRefusal(
                activeChatsStore
                  .getSnapshot()
                  [chat.sessionId]?.ephemeralMessages?.at(-1)?.content,
              );
            onAdmission(requestMade ? 'indeterminate' : 'not-invoked');
          }
          return result === true;
        };
        if (!first) {
          if (!prepared) throw new Error('The start message was not prepared.');
          onSending();
          const admitted = await sendSeveralModelMessageRef.current(
            chat.sessionId,
            chat.agentSlug,
            undefined,
            prepared.message,
            undefined,
            chat.ambientContext,
            undefined,
            {
              ...observers,
              onAdmission,
              onForegroundRequest,
              onAuthError: requestAuth,
              connection: prepared.connection,
              restoreDraft: draftText,
            },
          );
          return finish(admitted);
        }
        return new Promise<boolean>((resolve, reject) => {
          const request: BackgroundDraftStartRequest = {
            sessionId: chat.sessionId,
            prompt: chat.initialMessage,
            files: chat.initialFiles?.length ? chat.initialFiles : undefined,
            isCurrent: () =>
              !signal.aborted &&
              canStart() &&
              Boolean(activeChatsStore.getSnapshot()[chat.sessionId]),
            abandon: (reason, changed) => {
              reports.setRefusal(reason, changed);
              onAdmission('not-invoked');
              resolve(finish(false));
            },
            run: (send) => {
              let result: boolean | undefined = false;
              void send(chat.initialMessage, undefined, {
                ambientContext: chat.ambientContext,
                startSignal: signal,
                onPrepared: (message, connection) => {
                  prepared = { message, connection };
                },
                onPreparationRefusal: (reason) => {
                  reports.setRefusal(reason);
                },
                onSent: (_admitted, rawResult) => {
                  if (rawResult === undefined) onSending();
                  result = rawResult;
                },
                ...observers,
                onAdmission,
                onForegroundRequest,
              }).then(() => resolve(finish(result)), reject);
            },
          };
          if (another) {
            backgroundId = chat.sessionId;
            setBackgroundDraftStarts((current) => [...current, request]);
          } else {
            setPendingGoalSend({
              ...request,
              authority: requestAuthority,
              ambientContext: chat.ambientContext,
              several: request,
            });
          }
        });
      },
    })
      .catch(reports.onFailure)
      .finally(reports.finish);
  };
  // Use the project shown by this dock, including explicit No project.
  // A fork keeps its own source project.
  const shownProjectSlug = resolveNewChatModalDefaultProjectSlug({
    forkProjectSlug: forkSource?.projectSlug,
    hasImmutableProjectScope,
    immutableProjectSlug: projectSlug,
    scopedProjectSlug,
    dockChromeProjectSlug,
    routeActiveProjectSlug,
  });
  // The dock's own draft outlives a change of page. With something in it, it
  // stays with the Project it was written for, or it would start in another
  // one; an empty draft follows the page. A Project chosen on the page (the
  // draft's chip) is meant, and moves the draft. The address changes together
  // with the dock's Project; `pathname` can follow later, after a page's
  // motion.
  const address = navigationStore.getSnapshot().pathname;
  const draftProject = useRef({
    slug: shownProjectSlug,
    held: false,
    shown: shownProjectSlug,
    address,
  });
  const was = draftProject.current;
  const holdsProject =
    showNewChatModal &&
    newChatDraftHasContent() &&
    (restingDraft.current || was.held);
  const chosenHere = was.shown !== shownProjectSlug && was.address === address;
  draftProject.current = {
    slug: holdsProject && !chosenHere ? was.slug : shownProjectSlug,
    held: holdsProject,
    shown: shownProjectSlug,
    address,
  };
  const newChatDefaultProjectSlug = draftProject.current.slug;
  // Choosing the Project the dock already shows changes no setting, so the
  // draft says it itself.
  const [, redrawDraft] = useReducer((count: number) => count + 1, 0);
  const moveDraftToProject = (slug: string | undefined) => {
    draftProject.current = { ...draftProject.current, slug };
    redrawDraft();
  };
  // The scope a New chat draft opens for, which its kept text belongs to.
  const newChatScope =
    (newChatProjectOverride
      ? newChatProjectOverride.slug
      : newChatDefaultProjectSlug) ?? '';
  newChatScopeRef.current = newChatScope;

  const startChatInProject = (
    project: { slug: string | null; name: string },
    opener?: HTMLButtonElement,
  ) => {
    if (newChatScopeRef.current === (project.slug ?? '')) {
      requestNewChat(undefined, opener);
      return;
    }
    leaveNewChatDraft();
    setNewChatProjectOverride(project);
    restingDraft.current = false;
    inboxDraftReturnFocus.current = opener ? captureReturnFocus(opener) : null;
    setShowNewChatModal(true);
  };
  const focusPaletteChatComposer = (item: (typeof taskItems)[number]) => {
    const id =
      item.chatSessionId ??
      (item.conversationId &&
        Object.entries(activeChatsStore.getSnapshot()).find(
          ([, chat]) =>
            chat.conversationId === item.conversationId &&
            chatBelongsToStation(chat, conversationConnection),
        )?.[0]);
    if (!id) return false;
    requestComposerFocus(id);
    return true;
  };
  const openPaletteChatInDock = (item: (typeof taskItems)[number]) => {
    if (item.environmentId) return false;
    if (isFullscreenPlacement) {
      if (
        item.controlMode === 'read-only-attached' &&
        item.orchestrationThreadId
      ) {
        navigate(
          surfaceDeepLink({
            surfaceId: 'chat',
            sessionId: item.orchestrationThreadId,
          }),
        );
        return false;
      }
      const selected = item.conversationId ?? item.chatSessionId;
      if (inChatsRoute) {
        revealChatInDock(selected ?? null);
        return focusPaletteChatComposer(item);
      }
      if (item.projectSlug && !workFacts.get(item.id)?.station) {
        setProject(item.projectSlug);
        if (selected) setActiveChat(selected);
      } else {
        navigate('/', { chat: selected ?? null });
      }
    }
    if (isMobile) setDockState(true, true);
    else if (isFullscreenPlacement) setDockState(true, false);
    else applyDockSnap('half');
    return focusPaletteChatComposer(item);
  };
  const paletteProjectSlug =
    routeActiveProjectSlug ?? newChatDefaultProjectSlug;
  const projectName = paletteProjectSlug
    ? (projects.find((candidate) => candidate.slug === paletteProjectSlug)
        ?.name ?? paletteProjectSlug)
    : null;
  const revealCenterChat = () => {
    if (
      !inChatsRoute &&
      isFullscreenPlacement &&
      props.conversationScope === 'ambient'
    ) {
      requestCenterChatPage();
    }
  };

  const chatMapSource = useMemo(
    () => ({
      openAgent: (session: string, childId: string, childTitle: string) =>
        showSurface('chat', { session, childId, childTitle }),
      sessions: orchestrationSessions,
      inventory: {
        authority:
          !remoteInboxUnavailable &&
          authorityStatus === 'verified' &&
          requestAuthority?.isCurrent()
            ? JSON.stringify([
                apiBase,
                authorityNamespace,
                requestAuthority.authorityKey,
              ])
            : undefined,
        data: remoteInboxUnavailable ? undefined : remoteInboxSessions.data,
        error: remoteInboxSessions.error,
        readAt: remoteInboxSessions.dataUpdatedAt,
      },
    }),
    [
      showSurface,
      orchestrationSessions,
      remoteInboxUnavailable,
      authorityStatus,
      requestAuthority,
      apiBase,
      authorityNamespace,
      remoteInboxSessions.data,
      remoteInboxSessions.error,
      remoteInboxSessions.dataUpdatedAt,
    ],
  );
  const desktopInboxPanelProps = {
    items: taskItems,
    authority: requestAuthority,
    agents,
    gitLocationByThreadId,
    projectAccentBySlug,
    projectIconBySlug,
    workFacts,
    needs,
    activeChatSessionId: showOpeningIdentity
      ? null
      : (importedSessionId ?? activeSessionId),
    openChatSessionIds: openInboxChatSessionIds,
    onFocusChat: focusSessionInPane,
    onOpenConversation: openSavedInboxConversation,
    onOpenSession: openImportedSessionInPane,
    onCloseChat: removeSession,
    onAcknowledgeConversation: acknowledgeTaskConversation,
    sync: inboxSync,
    agentsLoaded,
    onOpenFailed: showInboxOpenFailure,
  };

  const usageSource =
    (chatWorkspace ||
      usageRoute ||
      inspectorTab === 'usage' ||
      contextMeterShown ||
      isSessionContextSheetOpen ||
      inspectorTab === 'details') &&
    (hostConversation || conversationConnection)
      ? chatUsageSource({
          chat: activeSession,
          session: activeOrchestrationSession,
          execution: activeExecutionAgent?.execution,
          engine: chatEngineConnection,
          station: conversationConnection,
          scope: requestAuthority ?? undefined,
          apiBase,
          modelLabel:
            activeChatModelId && activeChatModelLabel
              ? { id: activeChatModelId, name: activeChatModelLabel }
              : undefined,
          poll: inspectorTab === 'usage',
          cachePreview: previewFlags.has('context-cache-inspector'),
        })
      : undefined;
  const pane = (
    <TranscriptPrefetchTargetProvider value={transcriptPrefetchTarget}>
      <WorkListsUpdatingProbe source={inboxUpdating} streamApiBase={apiBase} />
      {!hasImmutableProjectScope && (
        <AfterFirstView>
          <LazyBoundary
            load={loadBackgroundStarts}
            unavailable={noCard}
            pending={null}
            componentProps={{ start: startSeveralModels }}
          />
        </AfterFirstView>
      )}
      {backgroundDraftStarts.map((request) => (
        <BackgroundDraftStart
          key={request.sessionId}
          request={request}
          view={chatViewInputs}
          apiBase={apiBase}
          mentionAuthority={mentionAuthority}
          mentionRequestScope={requestAuthority}
          onAuthError={requestAuth}
        />
      ))}
      {chatWorkspace && (
        <LazyBoundary
          load={loadChatWorkspaceLists}
          shareAcrossMounts
          surface={{ id: 'chat-lists', label: 'your chats' }}
          pending={null}
          componentProps={{
            ...desktopInboxPanelProps,
            sideChatInventory: sideChatsEnabled ? inventoryById : undefined,
            paletteId,
            paletteOpen,
            anchor: paletteAnchor,
            isMobile,
            pending: taskItemsPending,
            loadError:
              taskItemsFailed || inboxSync.refresh?.recovering === true,
            retry:
              inboxSync.refresh && inboxRetryableNow
                ? () => void inboxSync.refresh?.run()
                : undefined,
            project:
              paletteProjectSlug && projectName
                ? { slug: paletteProjectSlug, name: projectName }
                : undefined,
            onClosePalette: closeChatPalette,
            onSelectChat: (item: (typeof taskItems)[number]) => {
              revealCenterChat();
              return focusPaletteChatComposer(item);
            },
            onOpenInDock: openPaletteChatInDock,
            onOpenDockConversation: (
              ...args: Parameters<typeof openSelectedConversationInScopedPane>
            ) =>
              openSelectedConversationInScopedPane(
                args[0],
                args[1],
                args[2],
                args[3],
                args[4],
                args[5],
                args[6],
                { ...args[7], keepLayoutUntilOpened: true },
              ),
            onNewChat: startChatInProject,
            onSearchMessages: (query: string) => {
              window.dispatchEvent(
                new CustomEvent('open-message-search', {
                  detail: { query, trigger: paletteReturnTo.current[0] },
                }),
              );
            },
          }}
        />
      )}
      <ChildChatNavigation
        dockOutlet
        rootKey={JSON.stringify([
          apiBase,
          requestAuthority?.authorityKey,
          conversationConnection?.runtimeKey,
          activeSessionId,
          importedSessionId,
        ])}
        title={headerTitle || presentationTitle}
        openDelegate={(threadId) => {
          const delegate = orchestrationSessions.find(
            (session) => session.threadId === threadId,
          );
          const target = delegate && sessionChatOpenTarget(delegate);
          if (target) openChatsStore.focus(target);
          else showSurface('chat', { session: threadId });
        }}
        writableParent={
          canInstructChild
            ? {
                threadId: activeSession.currentSessionId ?? activeSession.id,
                apiBase: conversationConnection?.targetApiBase ?? apiBase,
                authorityKey: parentRequestScope.authorityKey,
                ask: chatInput.askParent,
              }
            : undefined
        }
        initialChild={initialChildChat}
        controllerRef={childChatController}
        onSearchChats={chatWorkspace ? openChatPalette : undefined}
        onCoveredChange={setIsChildReaderOpen}
        onBeforeChildOpen={cancelReaderOpen}
        onInitialChildConsumed={consumeInitialChild}
      >
        <SessionReaderBindingProvider
          binding={{
            apiBase,
            sessionId: importedSessionId ?? undefined,
            registerTaskDetails,
            focus:
              readerSurfaceIntent?.session === importedSessionId
                ? readerSurfaceIntent.focus
                : undefined,
            messageAnchor:
              readerSurfaceIntent?.session === importedSessionId
                ? readerSurfaceIntent.messageAnchor
                : undefined,
            intentToken: readerSurfaceIntent?.token,
          }}
        >
          <ChatLineContexts links={markdownLinkContext} modelName={modelName}>
            <SkillShortcutRegistrar
              hasContext={Boolean(
                !importedSessionId && activeSessionId && activeSessionForHook,
              )}
              activeChat={activeSession ?? undefined}
              station={conversationConnection}
              onRun={useCallback(
                (target: { cmd: string; name: string }) => {
                  void chatInput.handleCommandSelect({
                    cmd: target.cmd,
                    description: target.name,
                  });
                },
                [chatInput.handleCommandSelect],
              )}
            />
            <ChatPaneFileDropBoundary
              id={isFullscreenPlacement ? 'chat-workspace-pane' : undefined}
              standaloneChatId={
                fullscreenOnScreen &&
                !usageRoute &&
                !readerCovered &&
                !coveringStaleChat &&
                !importedSessionId
                  ? chatsRouteId
                  : null
              }
              className={
                isFullscreenPlacement
                  ? 'chat-dock chat-workspace-pane chat-workspace-pane--fullscreen'
                  : undefined
              }
              style={
                isFullscreenPlacement
                  ? { minHeight: 0, height: '100%' }
                  : // Docked: `DockShell` already owns the `.chat-dock` box — its
                    // size, placement classes and transition. This boundary
                    // contributes file-drop behavior only, not a second box
                    // inside it (station#4460).
                    { display: 'contents' }
              }
              enabled={isChatPaneFileDropEnabled({
                // An open New chat draft owns drops (its own composer takes them);
                // the chat it covers must not stage a file dropped on the draft.
                hasAttachmentOwner:
                  !backgroundStartPending &&
                  !importedSessionId &&
                  !readerCovered &&
                  activeSessionForHook !== null,
                isPaneOpen,
                isCollapsedDragPreview,
              })}
              onActivity={resetAutoHide}
              onFocusWithinChange={(isFocused) => {
                setShortcutContext('dockFocused', isFocused);
              }}
              reportError={chatInput.setAttachmentError}
              resetKey={[
                pathname,
                activeSessionId ?? '',
                scopedProjectSlug ?? '',
                projectSlug ?? '',
                layoutSlug ?? '',
                placement,
                dockMode,
                isPaneMaximized ? 'pane-maximized' : 'pane-restored',
                isDockMaximized ? 'dock-maximized' : 'dock-restored',
                dockSnap,
                readerCovered ? 'covered-reader' : 'chat-reader',
                isPaneOpen ? 'open' : 'collapsed',
                isCollapsedDragPreview ? 'drag-preview' : 'stable',
              ].join('|')}
              selectFiles={chatInput.selectAttachmentFiles}
            >
              <ActiveWorkBackground
                active={Boolean(
                  isCommandLauncherOpen ||
                    isDelegationLauncherOpen ||
                    (isMobile && activeWorkPanel),
                )}
              >
                {/* The resize handle (bottom drag/snap, or the side-panel width
            grip) is `DockShell`'s job now for a docked placement —
            rendered once outside every occupant (station#4460). A
            full-screen placement never had one. */}
                {!isFullscreenPlacement && chrome.isClosedWithoutBar ? (
                  <ClosedDockChats
                    needsYou={inboxNeedsYou}
                    working={inboxWorking}
                    unread={unreadCount}
                  />
                ) : chatWorkspace &&
                  (!isMobile ||
                    (isPaneOpen && !mobileInboxShown && !isChildReaderOpen)) ? (
                  <ChatWorkspaceHeader
                    chrome={chrome}
                    fullscreen={isFullscreenPlacement}
                    isMobile={isMobile}
                    scope={headerScope}
                    title={headerTitle ?? 'Chat'}
                    untitled={headerTitle === 'New chat'}
                    stationName={chatStationName}
                    showMeta={
                      !importedSessionId && activeComparison !== undefined
                    }
                    flowStatus={
                      !readerCovered &&
                      !coveringStaleChat &&
                      frontChat?.flowRun && (
                        <FlowGatedChip binding={frontChat.flowRun} />
                      )
                    }
                    automationHeld={
                      automationChatHeld &&
                      !showNewChatModal &&
                      !showOpeningIdentity
                    }
                    automation={headerAutomation}
                    meta={
                      importedSessionId ? undefined : activeChatIdentityLine
                    }
                    paletteAnchor={paletteAnchorRef}
                    inbox={
                      !isMobile && inChatsRoute
                        ? undefined
                        : {
                            column: previewInboxColumn,
                            open: previewInboxColumn
                              ? isInboxOpen
                              : mobileInboxShown,
                            needsYou: inboxNeedsYou,
                            othersNeedYou,
                            working: inboxWorking,
                            workingHere: frontWorking,
                            unread: unreadCount,
                            trigger: inboxTriggerRef,
                            onToggle: previewInboxColumn
                              ? toggleInbox
                              : isMobile &&
                                  inChatsRoute &&
                                  chatsRouteId &&
                                  !showNewChatModal
                                ? backToChats
                                : toggleMobileInbox,
                          }
                    }
                    details={
                      hasDetails && !showOpeningIdentity
                        ? {
                            open:
                              taskDetails?.open ??
                              (inChatsRoute
                                ? inspectorTab === 'details'
                                : isSessionContextSheetOpen),
                            inline: !taskDetails && inspectorBesideChat,
                            trigger: sessionContextChipRef,
                            onOpen: openChatDetails,
                          }
                        : undefined
                    }
                    parentChat={
                      readerActionsVisible ? sideChatParentLink : undefined
                    }
                    changes={previewChanges}
                    codingLayout={headerCodingLayout}
                    showing={dockShowing}
                    inboxBeside={!isMobile && inChatsRoute}
                    onNewChat={openNewChatDirect}
                    chatActions={chatActions}
                    actions={menuActions}
                    paletteOnly={paletteOnly}
                    commandIdentity={chatCommandIdentity}
                    // A working chat already says so in the list and the row.
                    needsYou={
                      !showNewChatModal &&
                      !showOpeningIdentity &&
                      (statusTone === 'attention' || statusTone === 'broken')
                    }
                    notice={workspaceShown ? <WorkspaceStationState /> : null}
                  />
                ) : isMobile ? (
                  <ChatDockMobileHeader
                    taskStation={showNewChatModal ? undefined : taskStation}
                    inboxActive={mobileInboxShown}
                    isCollapsedDragPreview={isCollapsedDragPreview}
                    draftOpen={showNewChatModal}
                    hasConversation={Boolean(
                      activeChat || importedSessionId || showNewChatModal,
                    )}
                    // While a draft is open the header names the draft only: the
                    // covered chat's route and the dock's destination controls would
                    // disagree with the draft's own project chip (the one destination).
                    stationName={chatStationName}
                    identityLine={activeChatIdentityLine}
                    sentFromApp={
                      showNewChatModal || showOpeningIdentity
                        ? undefined
                        : activeSession?.sentFromApp
                    }
                    automationHeldReason={
                      !showNewChatModal && !showOpeningIdentity
                        ? automationHeldReason
                        : undefined
                    }
                    automationLabel={headerAutomation?.label}
                    inboxToolsHostRef={setMobileInboxToolsHost}
                    notice={
                      workspaceShown && chatWorkspace ? (
                        <WorkspaceStationState />
                      ) : null
                    }
                    showDrawerToggle={false}
                    showConnection={false}
                    sessionTitle={headerTitle || 'Chat'}
                    // station#3309: same identity the desktop header leads with,
                    // from the same session-committed slug — artwork only when the
                    // catalog resolved this agent, identicon from the slug otherwise.
                    agentIdentity={
                      !showNewChatModal &&
                      !importedSessionId &&
                      !showOpeningIdentity &&
                      activeSession
                        ? {
                            name:
                              activeChatAgent?.name ?? activeSession.agentName,
                            slug: activeSession.agentSlug,
                            icon: activeChatAgent?.icon,
                          }
                        : null
                    }
                    reportedStart={
                      hostBound &&
                      !showNewChatModal &&
                      !showOpeningIdentity &&
                      !importedSessionId &&
                      activeOrchestrationSession?.inputOrigin ? (
                        <DelegationStart
                          threadId={activeOrchestrationSession.threadId}
                          compact
                        />
                      ) : undefined
                    }
                    scope={headerScope}
                    activeCount={openChatsAtWork.size}
                    activeChatWorking={Boolean(
                      frontChat && openChatsAtWork.has(frontChat.id),
                    )}
                    othersNeedYou={othersNeedYou}
                    unreadCount={unreadCount}
                    inboxTriggerRef={inboxTriggerRef}
                    onToggleInbox={toggleMobileInbox}
                    onToggleSidebar={(trigger) =>
                      window.dispatchEvent(
                        new CustomEvent('toggle-sidebar', {
                          detail: { trigger },
                        }),
                      )
                    }
                    onDragPointerDown={
                      isFullscreenPlacement ? () => {} : onHeaderDragPointerDown
                    }
                    onDragClickCapture={
                      isFullscreenPlacement
                        ? () => {}
                        : onHeaderDragClickCapture
                    }
                    dockToggle={
                      isFullscreenPlacement
                        ? null
                        : {
                            state: isPaneOpen ? 'open' : 'collapsed',
                            onExpand: () => applyDockSnap('half'),
                            // Collapse clears Maximized too (#795) — same snap path
                            // the overflow action rides.
                            onCollapse: () => applyDockSnap('collapsed'),
                          }
                    }
                    extentToggle={
                      isFullscreenPlacement
                        ? null
                        : {
                            maximized: isPaneOpen && isDockMaximized,
                            onToggle: toggleDockMaximize,
                          }
                    }
                    // Shared creation action opens a draft without starting an engine.
                    onNewChat={openNewChatDirect}
                    overflow={{
                      onTurnIntoTask: turnIntoTask,
                      turnIntoTaskLabel: activeSession?.taskShaping
                        ? 'Stop shaping this Task'
                        : 'Make this a Task',
                      onOpenConversation: requestOpenConversation,
                      onOpenInbox: mobileInboxShown
                        ? undefined
                        : toggleMobileInbox,
                      onOpenChatSettings: openChatSetup,
                      openInCoding: headerCodingLayout,
                      onOpenConversationHistory:
                        activeSession?.conversationId && !activeSession.replay
                          ? openConversationHistory
                          : undefined,
                      onOpenProject: phoneProject?.onSelect ?? null,
                      openProjectName: phoneProject?.name ?? null,
                      inputOriginLabel: sessionOriginLabel,
                      sideChatParent: chatWorkspace
                        ? undefined
                        : sideChatParentLink,
                      onOpenProfile: () => navigate('/profile'),
                      onOpenAppSettings: () => navigate('/settings'),
                      // Mobile parity for the desktop More menu's clipboard rows —
                      // the sheet is a coarse device's only home for these IDs.
                      // The other chat commands share this list on the phone.
                      copyActions: [
                        ...chatCommands,
                        ...classicChatRows,
                        ...copyActions,
                      ],
                      panelActions,
                      sessionInventory:
                        !conversationOpenRecovery &&
                        inventoryExecutionId &&
                        activeOrchestrationSessionRead === 'present'
                          ? {
                              sessionId: inventoryExecutionId,
                              chatStoreId: activeSession!.id,
                            }
                          : undefined,
                      // Collapsing must clear Maximized (#795) — an independent
                      // `is-maximized` class surviving a collapse leaves a
                      // full-height dock with an emptied body.
                      onCollapseDock: () => applyDockSnap('collapsed'),
                      // Mirrors the drag-to-full gesture for keyboard/agent callers.
                      onExpandDock: () => applyDockSnap('full'),
                      onRestoreDock: restoreDockFromMaximized,
                      isDockMaximized: isPaneMaximized,
                      dockControls: !isFullscreenPlacement,
                      // The region's other panes (#2046 2b): a coarse device has
                      // no tab strip, so the sheet is where a pane sharing Chat's
                      // region is reached. From the chrome, which derives it from
                      // the region model this renderer may not read.
                      regionPanes: chrome.regionPanes,
                      onSelectRegionPane: chrome.selectRegionPane,
                      // #2510: the phone's entry to Agents, through the
                      // same router as the desktop row. The sheet only mounts for
                      // an active chat, so without one the row is omitted rather
                      // than offered as a tap that opens nothing. While an imported
                      // session is on screen the sheet would show the chat hidden
                      // behind it, so the row is omitted then too.
                      onOpenBackgroundTasks:
                        activeSessionId && !importedSessionId
                          ? showBackgroundTasks
                          : undefined,
                      backgroundTasksRunningCount,
                      agentsLabel: agentCounts.label,
                      onOpenSessionContext:
                        taskDetails?.show ?? openSessionContext,
                      sessionContextStatus: taskDetails
                        ? undefined
                        : sessionContextStatus?.text,
                    }}
                  />
                ) : (
                  <ChatDockHeader
                    retainIdentityInNamedPane={Boolean(importedSessionId)}
                    namedPaneScope={
                      headerScope && <ChatScopeLine scope={headerScope} />
                    }
                    chatIdentity={
                      showNewChatModal || showOpeningIdentity ? (
                        <div className="chat-dock__active-identity">
                          <div className="chat-dock__identity-lines">
                            <span className="chat-dock__active-identity-title">
                              {showNewChatModal
                                ? newChatDraftTitle
                                : workspaceShown
                                  ? 'Chat'
                                  : openingLabel}
                            </span>
                            {headerScope && (
                              <ChatScopeLine scope={headerScope} />
                            )}
                          </div>
                        </div>
                      ) : importedSessionId ? (
                        <>
                          <ChatDockActiveIdentity
                            scope={headerScope}
                            session={{
                              id: importedSessionId,
                              title: importedTitle,
                              agentName: importedSession
                                ? displayProvider(importedSession)
                                : 'Chat',
                            }}
                            originLabel={importedOrigin}
                            originProvider={importedSession?.provider}
                            onClose={() => setImportedSessionId(null)}
                          />
                          {/* The imported conversation's Continue sits beside
                        its origin, here in the title bar. */}
                          <span
                            className="chat-dock__header-action"
                            ref={setImportedActionSlot}
                          />
                        </>
                      ) : activeSession ? (
                        <ChatDockActiveIdentity
                          scope={headerScope}
                          session={
                            restoredTitle
                              ? { ...activeSession, title: restoredTitle }
                              : activeSession
                          }
                          agent={activeChatAgent}
                          acpConnections={acpConnections}
                          executionAgent={activeExecutionAgent}
                          modelLabel={visibleModelLabel}
                          stationName={chatStationName}
                          routeLabel={
                            activeOrchestrationSession?.modelRoute?.label
                          }
                          inputOrigin={activeOrchestrationSession?.inputOrigin}
                          sentFromApp={activeSession.sentFromApp}
                          reportedStartThreadId={
                            hostBound
                              ? activeOrchestrationSession?.threadId
                              : undefined
                          }
                          parentChat={
                            chatWorkspace ? undefined : sideChatParentLink
                          }
                          automationHeld={automationChatHeld}
                          automation={headerAutomation}
                          onClose={removeSession}
                        />
                      ) : null
                    }
                    chatControls={{
                      sessions,
                      unreadCount,
                      focusSession: selectWorkingChat,
                      onNewChat: () => requestNewChat(),
                      showing: dockShowing,
                      ...(sessionContextAvailable
                        ? {
                            detailsGearRef,
                            onOpenDetails: (trigger: HTMLButtonElement) =>
                              openDetailsAt({}, trigger),
                          }
                        : {}),
                    }}
                    // The region's own controls — placement, maximize, visibility,
                    // the tab strip — are the region bar's (`RegionChromeBar`,
                    // #2046 2b); this is Chat's toolbar content, rendered into
                    // that bar's slots.
                    fullscreen={isFullscreenPlacement}
                    regionVisible={isDockOpen}
                    sessionContextChip={
                      taskDetails ||
                      (sessionContextAvailable &&
                        (isPaneOpen || isCollapsedDragPreview)) ? (
                        <SessionContextChip
                          status={taskDetails ? null : sessionContextStatus}
                          triggerRef={sessionContextChipRef}
                          expanded={
                            taskDetails?.open ?? isSessionContextSheetOpen
                          }
                          onOpen={() =>
                            taskDetails
                              ? taskDetails.show(sessionContextChipRef.current)
                              : openDetailsAt({})
                          }
                        />
                      ) : null
                    }
                    moreActions={
                      importedSessionId ? refreshInboxActions : dockMoreActions
                    }
                    // #3309: the tab strip's controls fold into the header — one
                    // chrome bar. A selected conversation keeps its controls on collapse.
                    workspaceControls={
                      showWorkspaceControls
                        ? {
                            // Whether to OFFER the panel is the same question as
                            // whether it mounts, so it reads the same predicate
                            // rather than restating it — a third independent copy
                            // is how the toggle ends up advertising a panel that
                            // never appears (#3314 review SF-1, again).
                            showInboxToggle: desktopInboxAvailable,
                            isInboxOpen,
                            inboxNeedsYouCount: inboxNeedsYou,
                            inboxWorkingCount: inboxWorking,
                            onToggleInbox: toggleInbox,
                            backgroundTasksTriggerRef,
                            backgroundTasksRunningCount: importedSessionId
                              ? 0
                              : backgroundTasksRunningCount,
                            isBackgroundTasksOpen,
                            agentsLabel: importedSessionId
                              ? undefined
                              : agentCounts.label,
                            backgroundTasksOpensPane,
                            onToggleBackgroundTasks: toggleBackgroundTasks,
                            sessionInventory: sessionInventoryControls,
                            onOpenConversation: requestOpenConversation,
                            onNewChat: openNewChatDirect,
                          }
                        : undefined
                    }
                  />
                )}

                {(workspaceShown || showNewChatModal || isMobile) && (
                  <>
                    {/* The old second chrome bar (`ChatDockTabBar`) is retired on
                desktop too (#3309) — mobile absorbed its rows into one bar
                first (#1066), and the header above now carries its
                controls. #1064's no-third-bar decision stands. */}
                    {/* Keep drafts and the phone inbox mounted across dock collapse. */}
                    <div
                      className="chat-dock__workspace"
                      data-fold-aware={
                        (workspaceShown &&
                          (!isFullscreenPlacement || fullscreenOnScreen)) ||
                        undefined
                      }
                      ref={workspaceRowRef}
                      hidden={!workspaceShown}
                    >
                      {(isMobile || compactDesktopInbox) && (
                        <LazyBoundary
                          load={loadMobileInboxPanel}
                          surface={{ id: 'mobile-inbox', label: 'Chats' }}
                          componentProps={{
                            open: workspaceShown && mobileInboxShown,
                            toolsHost: isMobile
                              ? mobileInboxToolsHost
                              : undefined,
                            backInHeader: !isMobile,
                            onNewChat: openNewChatDirect,
                            tasks: taskItems,
                            status: chatWorkspace ? workspaceStatus : undefined,
                            mapSource:
                              chatWorkspace && inChatsRoute
                                ? chatMapSource
                                : undefined,
                            onOpenSearchPalette:
                              chatWorkspace && isMobile
                                ? openChatPalette
                                : undefined,
                            searchPaletteOpen:
                              chatWorkspace && isMobile
                                ? paletteOpen
                                : undefined,
                            authority: requestAuthority,
                            pending: taskItemsPending,
                            loadError: taskItemsFailed,
                            heldSince: inboxHeldSince,
                            retryable: inboxRetryableNow,
                            updating: inboxUpdating,
                            refresh: inboxSync.refresh,
                            agents,
                            workFacts,
                            needs,
                            gitLocationByThreadId,
                            projectAccentBySlug,
                            projectIconBySlug,
                            openChatSessionIds: openInboxChatSessionIds,
                            activeChatSessionId: showOpeningIdentity
                              ? null
                              : (importedSessionId ?? activeSessionId),
                            triggerRef: inboxTriggerRef,
                            onClose: closeMobileInbox,
                            onFocusChat: focusSessionInPane,
                            onOpenConversation: openSavedInboxConversation,
                            onCloseChat: removeSession,
                            onAcknowledgeConversation:
                              acknowledgeTaskConversation,
                            agentsLoaded,
                            onOpenFailed: showInboxOpenFailure,
                            onOpenSession: openImportedSessionInPane,
                          }}
                          pending={
                            mobileInboxShown ? (
                              <SkeletonBlock label="Loading chats" />
                            ) : null
                          }
                        />
                      )}
                      {workspaceShown &&
                        desktopInboxAvailable &&
                        inboxPresence.mounted && (
                          <LazyBoundary
                            load={loadChatDockInboxPanel}
                            shareAcrossMounts
                            componentProps={{
                              ...desktopInboxPanelProps,
                              onNewChat: openNewChatFromDesktopInbox,
                              searchRequested: chatSearchRequested,
                              onSearchFocused: answerChatSearch,
                              exiting: inboxPresence.exiting,
                              maxWidth: desktopInboxMaxWidth,
                            }}
                            pending={
                              <ChatDockInboxSlot
                                maxWidth={desktopInboxMaxWidth}
                              />
                            }
                          />
                        )}
                      {workspaceShown &&
                        !mobileInboxShown &&
                        activeWorkPanel &&
                        !importedSessionId &&
                        activeSession?.projectSlug &&
                        !isMobile && (
                          <LazyBoundary
                            load={loadActiveWorkContextFrame}
                            shareAcrossMounts
                            surface={{ id: 'active-work', label: 'this panel' }}
                            pending={null}
                            componentProps={{
                              panel: activeWorkPanel,
                              isMobile: false,
                              session: activeSession,
                              gitStatus,
                              link: markdownLinkContext,
                              onClose: () => setActiveWorkPanel(null),
                              onOpenProjectContext: () =>
                                setProject(activeSession.projectSlug!),
                            }}
                          />
                        )}
                      {workspaceShown &&
                        chatWorkspace &&
                        inChatsRoute &&
                        !isMobile && (
                          <LazyBoundary
                            load={loadChatsSplit}
                            shareAcrossMounts
                            componentProps={{
                              ...desktopInboxPanelProps,
                              status: workspaceStatus,
                              mapSource: showNewChatModal
                                ? undefined
                                : chatMapSource,
                              onMapCovered: setMapCovered,
                              onNewChat: openNewChatFromDesktopInbox,
                            }}
                            pending={<SkeletonBlock label="Loading chats" />}
                          />
                        )}
                      <div
                        className="chat-dock__reader"
                        ref={readerRef}
                        hidden={mobileInboxShown}
                        inert={mobileInboxShown || mapCovered}
                      >
                        <ChildChatOutlet />
                        <div
                          className="child-chat-parent-reader"
                          hidden={isChildReaderOpen}
                          inert={isChildReaderOpen}
                        >
                          <SplitPaneCompanion
                            className="chat-dock__conversation-surface fold-avoid-crease"
                            inspection={{
                              rootRef: conversationSurfaceRef,
                              containerFit:
                                !isFullscreenPlacement &&
                                (effectiveDockSlotPlacement === 'left' ||
                                  effectiveDockSlotPlacement === 'right'),
                            }}
                          >
                            {showNewChatModal ? (
                              <LazyBoundary
                                key={newChatRequestEpoch}
                                load={loadDockStartComposer}
                                shareAcrossMounts={
                                  visibleNewChatEpoch === newChatRequestEpoch
                                }
                                componentProps={{
                                  agents,
                                  projects:
                                    hasImmutableProjectScope && projectSlug
                                      ? projects.filter(
                                          (project) =>
                                            project.slug === projectSlug,
                                        )
                                      : projects,
                                  activeProjectSlug: newChatDefaultProjectSlug,
                                  newChatProjectOverride,
                                  startWithDefault:
                                    newChatRequest?.startWithDefault === true,
                                  taskShaping:
                                    newChatRequest?.taskShaping === true,
                                  initialPrompt:
                                    newChatRequest?.initialPrompt ??
                                    (newChatRestoresKept
                                      ? keptNewChatTextFor(newChatScope)
                                      : undefined),
                                  initialFiles: newChatRequest?.initialFiles,
                                  startSelection: newChatRequest?.selection,
                                  handoff: newChatRequest?.handoff,
                                  selectionInvalid:
                                    newChatRequest?.selectionInvalid === true,
                                  startBinding: newChatRequest?.binding,
                                  startBindingInvalid:
                                    newChatRequest?.bindingInvalid === true,
                                  onBoundStart: newChatRequest?.onBoundStart,
                                  onFirstSend: onDraftFirstSend,
                                  startRefusal: newChatRequest?.startRefusal,
                                  onDraftChange: reportNewChatDraft,
                                  onScopeChange: setDraftScope,
                                  projectsUnavailable:
                                    !projectsConfirmed && !projectsLoading,
                                  onProjectChosen: moveDraftToProject,
                                  projectBindable:
                                    !hasImmutableProjectScope && !forkSource,
                                  // A confirmed list only: an errored read must not resolve the
                                  // bound project to a guessed No project.
                                  projectsLoaded: projectsConfirmed,
                                  projectAccentBySlug,
                                  projectIconBySlug,
                                  onSelect: (...args) => {
                                    const {
                                      sessionId,
                                      initialMessage,
                                      experienceDraft,
                                      sendInitialMessage,
                                      initialFiles,
                                      ambientContext,
                                    } = openSelectedChat(
                                      readStartChatSelection(args),
                                    );
                                    // A start held for a sign-in: the first send carries the
                                    // account (and namespace) that was signed in to, and the
                                    // runtime refuses it if its own selection differs.
                                    const boundVerdict =
                                      takeNewChatBoundStart();
                                    if (sessionId && newChatRequest?.binding)
                                      updateChat(sessionId, {
                                        expectedCredential: {
                                          profileRef: null,
                                          ...(newChatRequest.binding.namespace
                                            ? {
                                                namespace:
                                                  newChatRequest.binding
                                                    .namespace,
                                              }
                                            : {}),
                                        },
                                      });
                                    if (
                                      sessionId &&
                                      ambientContext?.includes(
                                        TASK_SHAPING_INSTRUCTION,
                                      )
                                    )
                                      updateChat(sessionId, {
                                        taskShaping: true,
                                      });
                                    if (sessionId && experienceDraft)
                                      updateChat(sessionId, {
                                        skillExperienceDraft: experienceDraft,
                                        skillExperienceDraftInvalid: undefined,
                                        skillExperienceMode:
                                          experienceDraft.definition
                                            .presentation.defaultMode,
                                      });
                                    const files = initialFiles?.length
                                      ? initialFiles
                                      : undefined;
                                    const sendsFirst =
                                      (newChatRequest?.startWithDefault &&
                                        newChatRequest.initialPrompt?.trim()) ||
                                      (sendInitialMessage &&
                                        initialMessage?.trim());
                                    // With nothing to send yet (context or a visual skill) the
                                    // files still land in the new chat's composer, beside its draft.
                                    if (sessionId && (sendsFirst || files))
                                      setPendingGoalSend({
                                        sessionId,
                                        authority: requestAuthority,
                                        ambientContext,
                                        files,
                                        ...(sendsFirst
                                          ? {
                                              prompt: (sendInitialMessage
                                                ? initialMessage
                                                : newChatRequest?.initialPrompt)!,
                                              onBoundSend: boundVerdict,
                                            }
                                          : {}),
                                      });
                                    // No first send was scheduled for a bound start: it
                                    // cannot be admitted, so it records nothing.
                                    if (!sessionId || !sendsFirst)
                                      boundVerdict?.('refused');
                                    if (!sessionId)
                                      throw new Error(
                                        'The chat could not be opened. Check the selected Agent and try again.',
                                      );
                                    finishStartedDraft(sessionId);
                                  },
                                  onSelectSeveral:
                                    severalModelsEnabled && requestAuthority
                                      ? startSeveralModels
                                      : undefined,
                                  onStartAnother:
                                    startAnotherEnabled && requestAuthority
                                      ? startSeveralModels
                                      : undefined,
                                  onConversationStarted: (agent, start) => {
                                    const sessionId =
                                      openChatForAgentInScopedPane(
                                        agent,
                                        start.projectSlug,
                                      );
                                    if (!sessionId)
                                      throw new Error(
                                        'Could not open the chat.',
                                      );
                                    updateChat(sessionId, {
                                      stationBinding: start.connection.binding,
                                      projectSlug: start.projectSlug,
                                      projectName: start.projectName,
                                      provider: undefined,
                                      executionAgentId: start.executionAgentId,
                                      executionOnCurrentStation: true,
                                      expectedDefinitionFingerprint:
                                        start.expectedDefinitionFingerprint,
                                      requestedModel: start.model,
                                      requestedProviderOptions:
                                        start.providerOptions,
                                      conversationOpenPending: false,
                                      input: start.text,
                                      title:
                                        start.text.trim().slice(0, 80) ||
                                        'New chat',
                                    });
                                    settleDockForStartedDraft();
                                    setShowNewChatModal(
                                      false,
                                      undefined,
                                      'started',
                                    );
                                    setNewChatProjectOverride(null);
                                    setHandoffSource(null);
                                    if (!inChatsRoute)
                                      navigate(pathname, { chat: sessionId });
                                    if (start.text.trim())
                                      setPendingGoalSend({
                                        sessionId,
                                        prompt: start.text,
                                        // The start lease ends with the modal; the tab resolves its persisted owner before sending.
                                        authority: undefined,
                                      });
                                  },
                                  onTaskStarted: (task, stationName) => {
                                    setShowNewChatModal(
                                      false,
                                      undefined,
                                      'started',
                                    );
                                    setNewChatProjectOverride(null);
                                    setHandoffSource(null);
                                    invalidate(
                                      orchestrationQueries.sessions().queryKey,
                                    );
                                    notifyTaskStarted(task, stationName);
                                  },
                                  onClose: dismissNewChatDraft,
                                  onLeave: closeNewChatDraft,
                                  onPageChange: keepRestingDraftForPage,
                                  canFocusDraft,
                                  returnFocusOverride: inboxDraftReturnFocus,
                                  holdBackEntry: !(
                                    isFullscreenPlacement &&
                                    restingDraft.current
                                  ),
                                  historyActive:
                                    workspaceShown &&
                                    (!isFullscreenPlacement ||
                                      fullscreenOnScreen) &&
                                    !mobileInboxShown &&
                                    (!inChatsRoute || Boolean(chatsRouteId)),
                                  onReturnFromSetup: revealDockForDraft,
                                }}
                                pending={
                                  <SkeletonBlock
                                    count={1}
                                    label="Opening New chat"
                                  />
                                }
                              />
                            ) : null}
                            {workspaceShown &&
                            !showNewChatModal &&
                            conversationOpenRecovery &&
                            !importedSessionId ? (
                              <ConversationPickerRecovery
                                recovery={conversationOpenRecovery}
                                onRetry={() =>
                                  void retryConversationOpenRecovery()
                                }
                                onStartNew={startNewFromConversationRecovery}
                              />
                            ) : null}
                            {workspaceShown &&
                            !showNewChatModal &&
                            importedSessionId ? (
                              <ConversationHeaderActionSlot.Provider
                                value={importedActionSlot}
                              >
                                <LazyBoundary
                                  key={importedSessionId}
                                  load={loadImportedConversationPane}
                                  componentProps={{
                                    threadId: importedSessionId,
                                    apiBase,
                                    chatFontSize,
                                    originLabel: importedOrigin,
                                    showOrigin: isMobile,
                                    onRemoved: () => {
                                      closeImportedSession();
                                      if (isMobile) setMobileInboxOpen(true);
                                      invalidate(
                                        orchestrationQueries.sessions()
                                          .queryKey,
                                      );
                                      invalidate(
                                        conversationQueries.inventory()
                                          .queryKey,
                                      );
                                    },
                                    onContinueInDock: (
                                      id: string,
                                      isCurrent: () => boolean,
                                    ) =>
                                      openConversationForDock(
                                        id,
                                        isCurrent,
                                        true,
                                      ),
                                    onContinuationReady: () =>
                                      setImportedSessionId(null),
                                  }}
                                  pending={
                                    <SkeletonBlock
                                      count={1}
                                      label="Opening chat"
                                    />
                                  }
                                />
                              </ConversationHeaderActionSlot.Provider>
                            ) : null}
                            {/* A deep link (a notification tap) is opening another
                    conversation: say so instead of showing the previous one
                    until it opens. */}
                            {workspaceShown &&
                            coveringStaleChat &&
                            !showNewChatModal &&
                            !importedSessionId ? (
                              routeAttempt?.pending === false ? (
                                <ErrorState
                                  variant="compact"
                                  title="Could not open chat"
                                  description="Check the connection or return to your chats."
                                  action={
                                    <>
                                      <Button onClick={retryRouteChat}>
                                        Retry
                                      </Button>
                                      <Button
                                        variant="ghost"
                                        onClick={backToChats}
                                      >
                                        Back to chats
                                      </Button>
                                    </>
                                  }
                                />
                              ) : showOpeningIdentity ? (
                                <SkeletonBlock
                                  count={2}
                                  label={openingLabel}
                                  className="chat-dock__deep-link-opening"
                                />
                              ) : null
                            ) : null}
                            {/* The chat the draft opened over stays mounted under it,
                    hidden and inert, so its form answers, reply text and
                    scroll survive a draft that is dismissed. */}
                            {showChatContent ? (
                              <div
                                className="chat-dock__covered-chat"
                                hidden={showNewChatModal || coveringStaleChat}
                                inert={showNewChatModal || coveringStaleChat}
                              >
                                <AutomationChatHeldContext.Provider
                                  value={automationHeldReason}
                                >
                                  <ChatDockContentArea
                                    connection={conversationConnection}
                                    onLatestForkSource={
                                      chatWorkspace ? setLatestFork : undefined
                                    }
                                    // Details' Work reads the transcript's
                                    // answers (changed files included) for
                                    // everyone, not only with the previews
                                    // that also continue from it.
                                    transcriptSnapshotRef={
                                      hostConversation
                                        ? transcriptSnapshotRef
                                        : undefined
                                    }
                                    onNewChat={handleStartNewChatWithMessage}
                                    onEditPeerChatDraft={(intent) =>
                                      requestNewChat({
                                        ...intent,
                                        selection: intent.selection && {
                                          ...intent.selection,
                                          context:
                                            scopedProjectSlug ??
                                            intent.selection.context,
                                        },
                                      })
                                    }
                                    onRetryConversationOpen={
                                      retryActiveConversationOpen
                                    }
                                    activeSession={activeSession}
                                    workingDirectory={sessionDisplayCwd}
                                    activeOrchestrationSession={
                                      activeOrchestrationSession
                                    }
                                    activeOrchestrationSessionRead={
                                      activeOrchestrationSessionRead
                                    }
                                    onRetryOrchestrationSessions={() => {
                                      if (retryRemoteSessionRead)
                                        void retryRemoteSessionRead();
                                      else void refetchOrchestrationSessions();
                                    }}
                                    projectScope={
                                      scopedProjectSlug
                                        ? {
                                            slug: scopedProjectSlug,
                                            name:
                                              projects.find(
                                                (project) =>
                                                  project.slug ===
                                                  scopedProjectSlug,
                                              )?.name ?? scopedProjectSlug,
                                          }
                                        : null
                                    }
                                    chatFontSize={chatFontSize}
                                    dockHeight={dockHeight}
                                    showContextMeter={contextMeterShown}
                                    modelSupportsAttachments={
                                      modelSupportsAttachments
                                    }
                                    fileAttachmentsSupported={
                                      fileAttachmentsSupported
                                    }
                                    modelProviderLabel={modelProviderLabel}
                                    modelProviders={modelProviders}
                                    agentDefaultModelId={
                                      agentDefaultModelId ?? null
                                    }
                                    newChatDefaultModel={
                                      chatWorkspace && executionProfile
                                        ? (executionSelection.defaultEffectiveModelForAgent(
                                            executionProfile,
                                          ).id ?? undefined)
                                        : undefined
                                    }
                                    agentApprovalModeDefault={
                                      agentApprovalModeDefault
                                    }
                                    stationApprovalModeDefault={
                                      appConfig?.defaultApprovalMode
                                    }
                                    toolPolicyDelivery={toolPolicyDelivery}
                                    availableModels={effectiveModels}
                                    stagedAgentChange={stagedComposer}
                                    modelAgentChoices={modelAgentChoices}
                                    executionModels={
                                      !chatWorkspace &&
                                      stagedAgentChange.enabled &&
                                      executionProfile?.executionDefault &&
                                      executionProfile.execution
                                        ?.agentConnectionId
                                        ? executionRoutes.filter(
                                            (route) =>
                                              route.executionAgentId ===
                                              currentExecutionAgentId,
                                          )
                                        : executionRoutes
                                    }
                                    onExecutionModelSelect={
                                      conversationCanMutate &&
                                      !stagedAgentChange.previewChecking &&
                                      !stagedAgentChange.pending
                                        ? (model) => {
                                            const textarea =
                                              chatInput.textareaRef.current;
                                            conversationBoundaryDialogs.openExecutionHandoff(
                                              model,
                                              textarea ===
                                                document.activeElement
                                                ? textarea
                                                : null,
                                            );
                                          }
                                        : undefined
                                    }
                                    modelsLoading={modelsLoading}
                                    chatInput={chatInput}
                                    onComposerEnabledChange={
                                      onComposerEnabledChange
                                    }
                                    sendQueuedForUploads={
                                      startSendWaitsForUploads
                                    }
                                    secondaryActions={
                                      secondaryActions &&
                                      (stagedAgentChange.previewChecking ||
                                        stagedAgentChange.pending)
                                        ? {
                                            ...secondaryActions,
                                            onOpenHandoff: undefined,
                                            handoffDisabled: true,
                                            handoffDisabledReason:
                                              stagedAgentChange.pending
                                                ? 'Check the pending Agent change first.'
                                                : 'Checking Agent change settings…',
                                          }
                                        : secondaryActions
                                    }
                                    onOpenAgentHandoff={
                                      handoffDisabledReason ||
                                      stagedAgentChange.previewChecking ||
                                      stagedAgentChange.pending
                                        ? undefined
                                        : () => {
                                            const textarea =
                                              chatInput.textareaRef.current;
                                            openConversationHandoff(
                                              textarea ===
                                                document.activeElement
                                                ? textarea
                                                : composerAgentTriggerRef.current,
                                            );
                                          }
                                    }
                                    agentHandoffTriggerRef={
                                      composerAgentTriggerRef
                                    }
                                    onOpenUsage={openChatUsage}
                                    onForkFromTurn={
                                      hostConversation && !automationChatHeld
                                        ? handleForkFromTurn
                                        : undefined
                                    }
                                    onResendFromMessage={
                                      hostConversation && !automationChatHeld
                                        ? handleResendFromMessage
                                        : undefined
                                    }
                                    onOpenBackgroundTasks={showBackgroundTasks}
                                    onOpenTurnPatch={
                                      chatWorkspace &&
                                      inChatsRoute &&
                                      !readerCovered
                                        ? openTurnPatch
                                        : null
                                    }
                                  />
                                </AutomationChatHeldContext.Provider>
                              </div>
                            ) : null}
                          </SplitPaneCompanion>
                        </div>
                      </div>
                      {inChatsRoute &&
                        inspectorTab &&
                        inspectorData &&
                        !readerCovered &&
                        !showOpeningIdentity &&
                        sessionContextCardProps && (
                          <LazyBoundary
                            key={activeSessionId}
                            load={loadChatInspectorPanel}
                            componentProps={{
                              id: inspectorId,
                              tab: inspectorTab,
                              chatWorkspace,
                              patch:
                                turnPatch?.chatId === activeSessionId
                                  ? turnPatch.target
                                  : undefined,
                              onClearPatch: () => setTurnPatch(null),
                              onSelect: selectInspectorTab,
                              inline: inspectorBesideChat,
                              returnFocusTarget: sessionContextReturnFocus,
                              anchorRef: sessionContextChipRef,
                              onClose: () => selectInspectorTab(null),
                              project:
                                hostConversation &&
                                activeSession?.projectSlug &&
                                sessionDisplayCwd
                                  ? {
                                      slug: activeSession.projectSlug,
                                      workingDir: sessionDisplayCwd,
                                      threadId:
                                        activeOrchestrationSession?.threadId ??
                                        activeSession.currentSessionId,
                                    }
                                  : null,
                              details: {
                                ...sessionContextCardProps,
                                gitStatus: visibleSessionGit,
                                status: sessionContextStatus
                                  ? {
                                      tone: sessionContextStatus.tone,
                                      text: sessionContextStatus.word,
                                    }
                                  : null,
                                onOpenBackgroundTasks: undefined,
                                copyActions: copyActions.filter(
                                  ({ key }) => key !== 'copy-session-id',
                                ),
                                details: {
                                  ...previewDetails,
                                  runningWork,
                                  ...detailsBlocks(
                                    sessionContextCardProps && {
                                      ...sessionContextCardProps,
                                      gitStatus: visibleSessionGit,
                                    },
                                  ),
                                },
                              },
                            }}
                            opens={
                              inspectorBesideChat
                                ? undefined
                                : {
                                    title: 'Details',
                                    closeLabel: 'Close inspector',
                                    anchor:
                                      sessionContextReturnFocus ??
                                      sessionContextChipRef.current,
                                  }
                            }
                            surface={{
                              id: 'chat-details',
                              label: 'this chat’s details',
                            }}
                            pending={null}
                          />
                        )}
                      {workspaceShown && <LandscapeSlot />}
                    </div>
                  </>
                )}
              </ActiveWorkBackground>
              {activeWorkPanel && activeSession?.projectSlug && isMobile && (
                <LazyBoundary
                  load={loadActiveWorkContextFrame}
                  shareAcrossMounts
                  opens={{
                    title:
                      activeWorkPanel === 'files'
                        ? 'Changed files'
                        : 'Task context',
                    closeLabel: 'Close',
                  }}
                  componentProps={{
                    panel: activeWorkPanel,
                    isMobile,
                    session: activeSession,
                    gitStatus,
                    link: markdownLinkContext,
                    returnFocusTarget: mobileChatActionsTrigger(
                      activeWorkPanelTriggerRef.current ??
                        composerMenuTriggerRef.current,
                    ),
                    onClose: () => setActiveWorkPanel(null),
                    onOpenProjectContext: () => {
                      setActiveWorkPanel(null);
                      setProject(activeSession.projectSlug!);
                    },
                  }}
                />
              )}
            </ChatPaneFileDropBoundary>

            {isBackgroundTasksOpen && activeSessionId && (
              // The Agents pane itself, in the shared phone sheet.
              <LazyBoundary
                load={loadAgentsSheet}
                surface={{ id: 'agents-sheet', label: 'agents' }}
                componentProps={{
                  station: conversationConnection ?? undefined,
                  chatId: activeSessionId,
                  returnFocusTarget: backgroundTasksTriggerRef.current,
                  onClose: closeBackgroundTasks,
                }}
                opens={{ title: 'Agents', closeLabel: 'Close agents' }}
              />
            )}

            {!inChatsRoute &&
              isSessionContextSheetOpen &&
              sessionContextCardProps && (
                <LazyBoundary
                  load={loadSessionContextSheet}
                  componentProps={{
                    ...sessionContextCardProps,
                    runningWork:
                      chatWorkspace && activeSessionId && runningWorkCount > 0
                        ? {
                            sessionId: activeSessionId,
                            station: conversationConnection ?? undefined,
                          }
                        : undefined,
                    details: previewDetails && {
                      ...previewDetails,
                      ...detailsBlocks(sessionContextCardProps),
                    },
                    anchorRef: sheetAnchorRef,
                    returnFocusTarget: sheetReturnFocus,
                    onClose: () => setIsSessionContextSheetOpen(false),
                  }}
                  opens={{
                    title: 'Details',
                    closeLabel: 'Close details',
                    anchor: sheetReturnFocus ?? sessionContextChipRef.current,
                  }}
                />
              )}
            {memory.dialog && (
              <LazyBoundary
                load={loadChatMemory}
                surface={{ id: 'chat-memory', label: 'Private memory' }}
                componentProps={memory.dialog}
                pending={null}
              />
            )}
            {chatWorkspace &&
              renameTrigger &&
              activeSession?.conversationId && (
                <LazyBoundary
                  key={activeSession.conversationId}
                  load={loadChatRenameDialog}
                  surface={{ id: 'rename-chat', label: 'Rename chat' }}
                  componentProps={{
                    conversationId: activeSession.conversationId,
                    agentSlug: activeSession.agentSlug,
                    title: restoredTitle || activeSession.title,
                    named: activeOrchestrationSession?.titleSource === 'user',
                    returnFocusTarget: renameTrigger,
                    onRename: (title) =>
                      handleTitleUpdate(activeSession.id, title),
                    onClose: () => setRenameTrigger(null),
                  }}
                  pending={null}
                />
              )}

            {isCommandLauncherOpen && activeSession?.projectSlug && (
              <LazyBoundary
                load={loadCommandLauncher}
                componentProps={{
                  context: commandLauncherContext,
                  returnFocusTarget: composerMenuTriggerRef.current,
                  onClose: () => setIsCommandLauncherOpen(false),
                  onConfirm: (intent) => {
                    void submitCommandLauncherIntent(
                      intent,
                      chatInput.attachments,
                      chatInput,
                    );
                  },
                }}
                opens={{
                  title: 'Command launcher',
                  closeLabel: 'Close command launcher',
                }}
              />
            )}

            {isDelegationLauncherOpen && (
              <LazyBoundary
                load={loadDelegationLauncher}
                componentProps={{
                  isOpen: isDelegationLauncherOpen,
                  apiBase,
                  projectSlug: activeSession?.projectSlug,
                  projectName: sessionProjectName,
                  currentAgentId: activeSession?.agentSlug,
                  currentModel: activeChatModelId,
                  parentTaskId: activeSession?.id,
                  parentTaskLabel: activeSession?.title,
                  initialPrompt: chatInput.input,
                  onClose: () => {
                    setIsDelegationLauncherOpen(false);
                    requestAnimationFrame(() =>
                      composerMenuTriggerRef.current?.focus(),
                    );
                  },
                  onDelegated: (task, _target, placement) => {
                    setIsDelegationLauncherOpen(false);
                    restoreComposerMenuFocus();
                    invalidate(orchestrationQueries.sessions().queryKey);
                    notifyTaskStarted(task, placement.stationName);
                  },
                }}
                opens={{ title: 'Delegate', closeLabel: 'Close delegation' }}
              />
            )}

            {((handoffSource &&
              !stagedAgentChange.previewChecking &&
              !stagedAgentChange.pending) ||
              contextResetSource ||
              (forkSource && (!forkSource.quiet || forkOperation.error))) && (
              <LazyBoundary
                load={loadConversationBoundaryDialogs}
                componentProps={{
                  dialogs: conversationBoundaryDialogs,
                  apiBase,
                  agents,
                  projects,
                  activeSession,
                  activeOrchestrationSession,
                  activeOrchestrationSessionRead,
                  chatInput,
                  composerMenuTriggerRef,
                  updateChat,
                  focusSessionInPane,
                  invalidate,
                  showToast,
                  refetchOrchestrationSessions,
                  continueOnStation,
                  onFork: (agent, choice) => {
                    if (!forkSource || forkOperation.pending) return;
                    void runFork(
                      forkSource,
                      agent,
                      forkSource.projectSlug,
                      forkSource.projectName,
                      choice,
                    );
                  },
                  chatDetails: chatWorkspace,
                  handoffAvailable:
                    !stagedAgentChange.previewChecking &&
                    !stagedAgentChange.pending,
                  onStageAgentChange: stagedAgentChange.enabled
                    ? stagedAgentChange.stage
                    : undefined,
                }}
                opens={{
                  title: forkSource
                    ? 'Fork from here'
                    : contextResetSource
                      ? chatWorkspace
                        ? 'Start fresh context'
                        : 'Reset agent context'
                      : 'Switch agent',
                  closeLabel: 'Close',
                  onClose: () => {
                    conversationBoundaryDialogs.cancelFork();
                    conversationBoundaryDialogs.setHandoffSource(null);
                    conversationBoundaryDialogs.setContextResetSource(null);
                  },
                }}
              />
            )}

            {!chatWorkspace && showSessionPicker && (
              <LazyBoundary
                load={loadChatDockModalStack}
                componentProps={{
                  agents,
                  projects:
                    hasImmutableProjectScope && projectSlug
                      ? projects.filter(
                          (project) => project.slug === projectSlug,
                        )
                      : projects,
                  sessions,
                  showSessionPicker,
                  onCloseSessionPicker: () => {
                    cancelReaderOpen();
                    setShowSessionPicker(false);
                  },
                  // Discovery is not proof that a writable Session exists. The lazy
                  // controller resolves, opens, and binds this row as one command.
                  onSessionPickerSelect: openConversationForDock,
                }}
                opens={{
                  title: 'Open chat',
                  closeLabel: 'Close',
                  onClose: () => {
                    cancelReaderOpen();
                    setShowSessionPicker(false);
                  },
                }}
              />
            )}

            {activeSession?.conversationId &&
            activeSession.conversationOpenPending ? (
              <LazyBoundary
                load={loadConversationOpenRevalidator}
                shareAcrossMounts
                componentProps={{
                  sessionId: activeSession.id,
                  conversationId: activeSession.conversationId,
                  apiBase,
                  updateChat,
                  availableModels: effectiveModels,
                  modelConnections,
                  modelsLoading,
                  modelsStale,
                  modelsChecking,
                  modelsPartial,
                  canModelSelect: chatInput.canModelSelect,
                  catalogConnectionId:
                    activeSession.executionMode === EXECUTION_MODE.STATION
                      ? undefined
                      : chatEngineConnection?.id,
                  catalogProvider:
                    activeSession.executionMode === EXECUTION_MODE.STATION
                      ? 'station-agent'
                      : resolveEngineCapabilityMatrix(
                          chatEngineConnection?.id,
                          chatEngineConnection,
                        ).engineId,
                  agents,
                }}
                quiet
              />
            ) : null}

            <ShareIntakeController />
            {continueInProject && (
              <LazyBoundary
                load={loadContinueInProject}
                surface={{
                  id: 'continue-in-project',
                  label: 'Save to Project',
                }}
                componentProps={{
                  conversation: continueInProject.conversation,
                  sourceOwnerKey: continueInProject.ownerKey,
                  sourceProjectSlug: continueInProject.sourceProjectSlug,
                  onClose: () => setContinueInProject(null),
                }}
                pending={null}
              />
            )}
          </ChatLineContexts>
        </SessionReaderBindingProvider>
      </ChildChatNavigation>
    </TranscriptPrefetchTargetProvider>
  );
  const comparisonPane = (
    <ModelComparisonPreview.Provider value={severalModelsEnabled}>
      {pane}
    </ModelComparisonPreview.Provider>
  );
  return (
    <OwningAutomations.Provider value={owningAutomations}>
      <SharedChatUsage
        source={usageSource}
        readTarget={conversationConnection ?? null}
        redesigned={chatWorkspace}
      >
        {/* Without the Chat workspace preview the answer menus, Basis chip
            and context ring keep their classic behavior: nothing reads this
            context. */}
        <ChatDetailsIntentContext.Provider
          value={chatWorkspace ? openDetailsAt : null}
        >
          <AnswerDetailsContext.Provider value={openAnswerDetails}>
            {comparisonPane}
          </AnswerDetailsContext.Provider>
        </ChatDetailsIntentContext.Provider>
      </SharedChatUsage>
    </OwningAutomations.Provider>
  );
}

/**
 * The model-less ambient placement of the shared Chat workspace pane: Chat
 * mounted in its own dock (`RegionPaneHost` → `DockShell` → chromeless
 * `WorkspacePaneHost`). `RegionShells` mounts this only without a region
 * model (App-level tests on the pre-region mount), and without a `regionId`,
 * which is what puts the host on the legacy `chat-dock` document. With a
 * model, every dock region mounts its own host and Chat renders through it
 * as a pane (#2045). A `regionId` forwarded here — pinned plumbing
 * (`ChatDockRegionForwarding.test.tsx`), no production caller — makes the
 * host that region's, on that region's document, with the same admission
 * `RegionShells` would apply (not the same props: this path supplies no
 * Activity renderer).
 */
export function ChatDock({
  regionId,
  onRequestAuth,
}: {
  onRequestAuth?: () => Promise<boolean> | undefined;
  regionId?: DockMode;
}) {
  // `pending={null}`: the dock is a persistent shell affordance, and the
  // chunk is pre-warmed at module load above, so the boundary resolves
  // without a visible gap rather than blinking a placeholder in and out.
  return (
    <LazyBoundary
      load={loadRegionPaneHost}
      componentProps={{
        onRequestAuth,
        renderChatPane: renderAmbientChatPane,
        chatPaneFailureContext: ambientChatPaneFailureContext,
        regionId,
      }}
      surface={{ id: 'panel', label: 'this panel' }}
      pending={null}
    />
  );
}

import { useConnections } from '@kontourai/station-connect';
import { useAgentModelLabel } from '../../hooks/useAgentModelLabel';
import {
  effortLabel,
  modelIdentityLabel,
  modelOptionLabel,
  shortModelLabel,
} from '../../utils/modelCapabilities';
import type { SessionContextCardProps } from './SessionContextCard';
