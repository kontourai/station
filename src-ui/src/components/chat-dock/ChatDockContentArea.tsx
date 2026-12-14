import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { type ComponentProps, type ContextType, memo } from 'react';
import type { AgentData } from '../../contexts/AgentsContext';
import type { NewChatIntent } from '../../lib/newChatIntent';
import type { ChatSession, FileAttachment } from '../../types';
import { ChatTurnPatchContext } from '../chat/ChatTurnPatchContext';
import type {
  ForkTurnSource,
  MessageResendRequest,
} from '../chat/fork-turn-source';
import { useAutomationChatHeld } from '../conversation/ConversationConnectionContext';
import { LazyBoundary, LazyBoundaryError } from '../LazyBoundary';
import { NewChatAction } from '../NewChatAction';
import { Empty, SkeletonList } from '../state';
import '../skill-experiences/skill-experiences.css';
import { ChatDockBody } from './ChatDockBody';
import type { ComposerActionsMenuProps } from './ComposerActionsMenu';

// Stable module-scope loader: LazyBoundary rebuilds its lazy component when
// the load identity changes, so an inline loader re-suspends on every parent
// render (station#2605).
const loadLegacyConversationRecovery = () =>
  import('../conversation/LegacyConversationRecovery').then(
    ({ LegacyConversationRecovery }) => ({
      default: LegacyConversationRecovery,
    }),
  );

const loadConversationHistory = () =>
  import('../chat/ConversationHistory').then(({ ConversationHistory }) => ({
    default: ConversationHistory,
  }));

const loadSkillExperiencePanel = () =>
  import('../skill-experiences/SkillExperiencePanel').then((module) => ({
    default: module.SkillExperiencePanel,
  }));

interface ChatDockContentAreaProps {
  activeSession: ChatSession | null;
  onOpenTurnPatch?: ContextType<typeof ChatTurnPatchContext>;
  /**
   * #5592: with no chat open the desktop dock shows its New chat draft
   * instead of an empty card. With no Agents the card remains and says so.
   */
  noAgentReady?: boolean;
  transcriptSnapshotRef?: ComponentProps<
    typeof ChatDockBody
  >['transcriptSnapshotRef'];
  onLatestForkSource?: ComponentProps<
    typeof ChatDockBody
  >['onLatestForkSource'];
  connection?: import('../../connections/station-connection').StationConnection;
  workingDirectory?: string | null;
  /**
   * station#3213: the serving Station's own record of this chat, correlated
   * once in `useChatDockViewModel`. `null` when the dock is showing a chat the
   * server has no session for (a chat before its first send, or the direct
   * `/chat` path) — a state with no failure to report, not a failure hidden.
   */
  activeOrchestrationSession: OrchestrationSessionSummary | null;
  /** UX audit T5: see `useChatDockViewModel`'s `activeOrchestrationSessionRead`. */
  activeOrchestrationSessionRead: 'pending' | 'error' | 'present' | 'absent';
  onRetryOrchestrationSessions: () => void;
  activeSessionId: string | null;
  sessions: ChatSession[];
  agents: AgentData[];
  projects: Array<{ slug: string; name: string }>;
  projectScope?: { slug: string; name: string } | null;
  chatFontSize: number;
  dockHeight: number;
  /** Whether the composer shows the context meter for this chat. */
  showContextMeter?: boolean;
  showReasoning: boolean;
  showToolDetails: boolean;
  modelSupportsAttachments: boolean;
  fileAttachmentsSupported: boolean;
  modelProviderLabel?: string;
  modelProviders: ComponentProps<typeof ChatDockBody>['modelProviders'];
  agentDefaultModelId: string | null;
  newChatDefaultModel?: string;
  agentApprovalModeDefault?: unknown;
  /** This Station's `AppConfig.defaultApprovalMode` (#2144 slice 6). */
  stationApprovalModeDefault?: unknown;
  toolPolicyDelivery?: ComponentProps<
    typeof ChatDockBody
  >['toolPolicyDelivery'];
  availableModels: ComponentProps<typeof ChatDockBody>['availableModels'];
  stagedAgentChange?: ComponentProps<typeof ChatDockBody>['stagedAgentChange'];
  executionModels?: ComponentProps<typeof ChatDockBody>['executionModels'];
  onExecutionModelSelect?: ComponentProps<
    typeof ChatDockBody
  >['onExecutionModelSelect'];
  modelsLoading?: ComponentProps<typeof ChatDockBody>['modelsLoading'];
  onComposerEnabledChange?: (element: HTMLTextAreaElement | null) => void;
  sendQueuedForUploads?: boolean | 'start';
  chatInput: ComponentProps<typeof ChatDockBody>['chatInput'];
  secondaryActions?: ComposerActionsMenuProps;
  modelAgentChoices?: ComponentProps<typeof ChatDockBody>['modelAgentChoices'];
  onOpenAgentHandoff?: ComponentProps<
    typeof ChatDockBody
  >['onOpenAgentHandoff'];
  agentHandoffTriggerRef?: ComponentProps<
    typeof ChatDockBody
  >['agentHandoffTriggerRef'];
  isHistoryOpen: boolean;
  /** The Side chats preview is on; History lists side chats under their chat. */
  sideChatsEnabled?: boolean;
  onCloseHistory: () => void;
  onToggleStatsPanel: (show: boolean) => void;
  onTitleUpdate: (sessionId: string, title: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onFocusSession: (sessionId: string) => void;
  onOpenImportedSession?: (threadId: string) => void;
  onOpenConversation: ComponentProps<
    Awaited<ReturnType<typeof loadConversationHistory>>['default']
  >['onOpenConversation'];
  onForkFromTurn?: (source: ForkTurnSource) => void;
  onResendFromMessage?: (request: MessageResendRequest) => void;
  /** Starts a new chat from the empty state (#800). */
  onNewChat: (
    initialMessage?: string,
    attachments?: FileAttachment[],
    migratedTurnId?: string,
  ) => void | Promise<void>;
  onEditPeerChatDraft?: (intent: NewChatIntent) => void;
  onRetryConversationOpen?: () => void | Promise<void>;
  /** station#1301 slice 1: opens the Background tasks sheet. */
  onOpenBackgroundTasks?: () => void;
}

function ChatDockContentAreaImpl({
  activeSession,
  onOpenTurnPatch = null,
  transcriptSnapshotRef,
  onLatestForkSource,
  connection,
  workingDirectory,
  activeOrchestrationSession,
  activeOrchestrationSessionRead,
  onRetryOrchestrationSessions,
  activeSessionId,
  sessions,
  agents,
  projects,
  projectScope,
  chatFontSize,
  dockHeight,
  showContextMeter = false,
  showReasoning,
  showToolDetails,
  modelSupportsAttachments,
  fileAttachmentsSupported,
  modelProviderLabel,
  modelProviders,
  agentDefaultModelId,
  newChatDefaultModel,
  agentApprovalModeDefault,
  stationApprovalModeDefault,
  toolPolicyDelivery,
  availableModels,
  stagedAgentChange,
  executionModels,
  onExecutionModelSelect,
  modelsLoading,
  chatInput,
  onComposerEnabledChange,
  sendQueuedForUploads,
  secondaryActions,
  onOpenAgentHandoff,
  modelAgentChoices,
  agentHandoffTriggerRef,
  isHistoryOpen,
  sideChatsEnabled = false,
  onCloseHistory,
  onToggleStatsPanel,
  onTitleUpdate,
  onDeleteSession,
  onFocusSession,
  onOpenConversation,
  onOpenImportedSession,
  onForkFromTurn,
  onResendFromMessage,
  onNewChat,
  noAgentReady = false,
  onRetryConversationOpen,
  onOpenBackgroundTasks,
}: ChatDockContentAreaProps) {
  const automationChatHeld = useAutomationChatHeld();
  if (activeSession?.peerChat || activeSession?.peerChatInvalid)
    return (
      <LazyBoundary
        key={activeSession.id}
        load={loadLegacyConversationRecovery}
        componentProps={{ chat: activeSession, onNewChat: () => onNewChat() }}
        pending={<SkeletonList label="Opening saved chat" />}
      />
    );
  const content = (
    <div className="chat-dock__content-area">
      {isHistoryOpen && (
        <>
          <button
            type="button"
            className="conversation-history__backdrop"
            aria-label="Close history"
            tabIndex={-1}
            onClick={onCloseHistory}
          />
          <LazyBoundary
            load={loadConversationHistory}
            pending={
              <div className="conversation-history">
                <div className="conversation-history__header">
                  <span className="conversation-history__title">History</span>
                </div>
                <div className="conversation-history__list">
                  <SkeletonList label="Loading history" />
                </div>
              </div>
            }
            unavailable={(onRetry) => (
              <div className="conversation-history">
                <div className="conversation-history__header">
                  <span className="conversation-history__title">History</span>
                  <div className="conversation-history__actions">
                    <button
                      type="button"
                      className="conversation-history__close-btn"
                      onClick={onCloseHistory}
                    >
                      ×
                    </button>
                  </div>
                </div>
                <div className="conversation-history__list">
                  <LazyBoundaryError
                    onRetry={onRetry}
                    surface={{ id: 'conversation-history', label: 'History' }}
                  />
                </div>
              </div>
            )}
            componentProps={{
              sessions: sessions
                .filter((s) => s.conversationId)
                .map((s) => ({
                  id: s.id,
                  conversationId: s.conversationId as string,
                  agentSlug: s.agentSlug,
                  agentName: s.agentName,
                  title: s.title,
                })),
              activeSessionId,
              agents,
              projects,
              projectScope,
              sideChats: sideChatsEnabled,
              onTitleUpdate,
              onDelete: onDeleteSession,
              onSelect: onFocusSession,
              onOpenImportedSession,
              onOpenConversation,
              onClose: onCloseHistory,
            }}
          />
        </>
      )}
      <div
        className="skill-experience-workspace"
        data-presentation={
          activeSession?.skillExperienceMode ??
          activeSession?.skillExperienceDraft?.definition.presentation
            .defaultMode ??
          'guided'
        }
      >
        {activeSession && (
          <LazyBoundary
            key={activeSession.id}
            load={loadSkillExperiencePanel}
            componentProps={{ session: activeSession }}
            pending={null}
          />
        )}
        <div className="chat-dock__body">
          {activeSession ? (
            <ChatDockBody
              connection={connection}
              activeSession={activeSession}
              readerPositionProject={projectScope?.slug ?? null}
              transcriptSnapshotRef={transcriptSnapshotRef}
              onLatestForkSource={onLatestForkSource}
              workingDirectory={workingDirectory}
              activeOrchestrationSession={activeOrchestrationSession}
              activeOrchestrationSessionRead={activeOrchestrationSessionRead}
              onRetryOrchestrationSessions={onRetryOrchestrationSessions}
              chatFontSize={chatFontSize}
              dockHeight={dockHeight}
              showContextMeter={showContextMeter}
              showReasoning={showReasoning}
              showToolDetails={showToolDetails}
              modelSupportsAttachments={modelSupportsAttachments}
              fileAttachmentsSupported={fileAttachmentsSupported}
              modelProviderLabel={modelProviderLabel}
              modelProviders={modelProviders}
              agentDefaultModelId={agentDefaultModelId ?? undefined}
              newChatDefaultModel={newChatDefaultModel}
              agentApprovalModeDefault={agentApprovalModeDefault}
              stationApprovalModeDefault={stationApprovalModeDefault}
              toolPolicyDelivery={toolPolicyDelivery}
              availableModels={availableModels}
              stagedAgentChange={stagedAgentChange}
              executionModels={executionModels}
              onExecutionModelSelect={onExecutionModelSelect}
              modelsLoading={modelsLoading}
              chatInput={chatInput}
              onComposerEnabledChange={onComposerEnabledChange}
              sendQueuedForUploads={sendQueuedForUploads}
              secondaryActions={secondaryActions}
              onOpenAgentHandoff={onOpenAgentHandoff}
              modelAgentChoices={modelAgentChoices}
              agentHandoffTriggerRef={agentHandoffTriggerRef}
              setShowStatsPanel={onToggleStatsPanel}
              onOpenBackgroundTasks={onOpenBackgroundTasks}
              // #5869: a new chat from a held chat's message would carry its
              // content out of the one conversation the rule's approval
              // covers.
              onNewChat={automationChatHeld ? undefined : onNewChat}
              onRetryConversationOpen={onRetryConversationOpen}
              onForkFromTurn={onForkFromTurn}
              onResendFromMessage={onResendFromMessage}
            />
          ) : (
            // #800: this instructed the user to click "New", which renders as a
            // bare + icon on phone — naming a control the eye cannot find. The
            // empty state carries the action itself: the one New chat action,
            // not a second "Start a chat" wording for the same act.
            <Empty
              variant="prominent"
              className="chat-dock__no-chat"
              label={noAgentReady ? 'No Agents yet' : 'No chat open'}
              description={
                noAgentReady ? 'Create an Agent to start a chat.' : undefined
              }
              action={<NewChatAction onClick={() => onNewChat()} />}
            />
          )}
        </div>
      </div>
    </div>
  );
  return (
    <ChatTurnPatchContext.Provider value={onOpenTurnPatch}>
      {content}
    </ChatTurnPatchContext.Provider>
  );
}

/**
 * Memoized: the surrounding dock re-renders every animation frame while the
 * bottom/side resize handle is dragged (`liveDragHeight`/width state), and
 * this subtree does not depend on either — skip its render work per frame.
 */
export const ChatDockContentArea = memo(ChatDockContentAreaImpl);
