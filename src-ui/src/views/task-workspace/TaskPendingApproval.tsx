import type { OrchestrationSessionSummary } from '@kontourai/station-sdk';
import { useMemo } from 'react';
import { PendingApprovalStrip } from '../../components/chat/PendingApprovalStrip';
import {
  ConversationConnectionProvider,
  useConversationConnection,
} from '../../components/conversation/ConversationConnectionContext';
import { useApprovalAnswering } from '../../components/conversation/useApprovalAnswering';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { unansweredApprovalRequests } from '../../hooks/orchestration/pendingRequestRows';
import { useSessionTranscriptEvents } from '../../hooks/orchestration/useSessionTranscriptEvents';

export function TaskPendingApproval({
  session,
}: {
  session: OrchestrationSessionSummary;
}) {
  const scope = useHostRequestAuthorityScope();
  if (
    !scope ||
    !session.answerability.answerable ||
    session.controlMode === 'read-only-attached'
  )
    return null;
  return (
    <ConversationConnectionProvider
      value={{
        apiBase: scope.apiBase,
        requestScope: scope,
        record: { readOnly: false },
      }}
    >
      <ExecutionApprovals key={session.threadId} session={session} />
    </ConversationConnectionProvider>
  );
}

function ExecutionApprovals({
  session,
}: {
  session: OrchestrationSessionSummary;
}) {
  const { apiBase } = useConversationConnection();
  const transcript = useSessionTranscriptEvents(
    apiBase,
    session,
    session.hasActiveTurn === true,
  );
  const answer = useApprovalAnswering(apiBase);
  const requests = useMemo(
    () =>
      unansweredApprovalRequests(
        [],
        transcript.events.filter(
          (event) => event.threadId === session.threadId,
        ),
      ).filter((request) => request.requestKind === 'approval'),
    [transcript.events, session.threadId],
  );
  return (
    <PendingApprovalStrip
      requests={transcript.error ? [] : requests}
      settled={transcript.settled}
      onApprove={(request, action) => {
        if (
          !request.approvalId ||
          !request.approvalEventId ||
          request.approvalThreadId !== session.threadId
        )
          return Promise.reject(new Error('This approval is unavailable.'));
        return answer(
          session.threadId,
          session.provider,
          request.approvalId,
          request.toolName || request.name || '',
          action,
          request.approvalThreadId,
          request.approvalEventId,
        );
      }}
    />
  );
}
