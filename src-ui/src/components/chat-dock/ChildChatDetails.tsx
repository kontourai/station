import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import type { OrchestrationSessionSummary } from '@kontourai/station-contracts/orchestration';
import { projectRuntimeEventsToMessages } from '@kontourai/station-shared/runtime-event-projection';
import { type RefObject, useMemo } from 'react';
import { conversationMessageToChatMessage } from '../../hooks/orchestration/conversationTranscriptParts';
import { useSessionTranscriptEvents } from '../../hooks/orchestration/useSessionTranscriptEvents';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import { approvalModeLabel } from '../../utils/approvalMode';
import { CHILD_WORK_STATUS_LABEL } from '../../utils/child-work-display';
import { effortLabel } from '../../utils/modelCapabilities';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import type { WorkStatusTone } from '../../views/home/work-status';
import { ConversationConnectionProvider } from '../conversation/ConversationConnectionContext';
import { ChatDetailsUsage } from '../conversation-stats/ChatDetailsUsage';
import { SharedChatUsage } from '../conversation-stats/ContextPercentage';
import { ChatDetailsSetup } from './ChatDetailsSetup';
import { ChatDetailsWork } from './ChatDetailsWork';
import type { ChildChatTarget } from './ChildChatNavigationContext';
import { SessionContextSheet } from './SessionContextSheet';

/**
 * A delegate's own Details, read from its own Session: its transcript feeds
 * Work, its conversation's usage feeds Usage, and its record feeds Setup.
 * Nothing here is the parent chat's, and the delegate is read-only from here.
 * The actions sheet opens it only for a Session it read on this Station.
 */
export function ChildChatDetails({
  entry,
  session,
  anchorRef,
  trigger,
  onClose,
}: {
  entry: ChildChatTarget;
  session: OrchestrationSessionSummary;
  anchorRef: RefObject<HTMLElement | null>;
  trigger: HTMLElement | null;
  onClose(): void;
}) {
  const { connection } = entry;
  const redesigned = useSurfaceVisibilityFlags().has('chat-workspace');
  const running = session.status === 'running';
  const { events } = useSessionTranscriptEvents(
    connection.apiBase,
    session,
    running,
  );
  const messages = useMemo(
    () =>
      projectRuntimeEventsToMessages([...events], {
        stableIds: true,
        markEndedTurns: true,
      }).map(conversationMessageToChatMessage),
    [events],
  );
  const engine = engineDisplayLabel(session.provider) ?? session.provider;
  const model =
    session.appliedModel ?? session.effectiveModel ?? session.requestedModel;
  const effort = session.effectiveModelOptions?.effort;
  const approvals = session.appliedApprovalMode
    ? approvalModeLabel(session.appliedApprovalMode)
    : undefined;
  return (
    <ConversationConnectionProvider value={connection}>
      <SharedChatUsage
        source={
          session.conversationId
            ? {
                agentSlug: session.assignedAgentSlug ?? session.provider,
                apiBase: connection.apiBase,
                conversationId: session.conversationId,
                threadId: session.threadId,
                engineName: engine,
                poll: running,
                ...(connection.requestScope
                  ? { scope: connection.requestScope }
                  : {}),
              }
            : undefined
        }
        readTarget={connection.station ?? null}
        redesigned={redesigned}
      >
        <SessionContextSheet
          anchorRef={anchorRef}
          returnFocusTarget={trigger}
          workspace={null}
          gitStatus={undefined}
          backgroundTasksRunning={0}
          conversationId={null}
          details={{
            canMutate: false,
            target: { intent: { section: 'work' }, revision: 0 },
            // Without Chat workspace the sheet keeps the classic shape the
            // chat's own Details has there: its rows, Usage and Work.
            ...(redesigned && {
              redesigned: true,
              agentModel: [entry.title, model].filter(Boolean).join(' · '),
              // The row's own time: when the delegate last did something.
              activeAt: session.updatedAt,
              // A delegate read over its parent shows its state nowhere else
              // (no message box, no running line): the Agents pane's word.
              status: delegateStatus(session),
              approvals,
            }),
            setup: redesigned && (
              <ChatDetailsSetup
                agent={entry.title}
                engine={engine}
                model={model}
                effort={
                  typeof effort === 'string' ? effortLabel(effort) : undefined
                }
                approvals={approvals}
                showNewSession={false}
                workingDir={session.cwd}
                sessionId={session.threadId}
                provider={session.provider}
                conversationCanMutate={false}
              />
            ),
            usage: <ChatDetailsUsage />,
            work: (
              <ChatDetailsWork
                sessionId={session.threadId}
                messages={messages}
                hostInventory
                conversationCanMutate={false}
                onCloseDetails={onClose}
              />
            ),
          }}
          onClose={onClose}
        />
      </SharedChatUsage>
    </ConversationConnectionProvider>
  );
}

/** The Agents pane's word for a delegate's state, with its tone. */
function delegateStatus(session: OrchestrationSessionSummary): {
  text: string;
  tone: WorkStatusTone;
} {
  if (session.status === 'running' || session.status === 'connecting')
    return { text: CHILD_WORK_STATUS_LABEL.running, tone: 'active' };
  if (session.status === 'error' || session.status === 'dead')
    return { text: CHILD_WORK_STATUS_LABEL.failed, tone: 'broken' };
  if (session.lastTurnCutOff)
    return { text: WORK_STATUS_WORDS.cutOff, tone: 'caution' };
  return { text: CHILD_WORK_STATUS_LABEL.completed, tone: 'neutral' };
}
