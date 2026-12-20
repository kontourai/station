import { isTaskSessionIdShape } from '@kontourai/station-contracts/task-graph';
import type { ApiRequestScope } from '@kontourai/station-sdk/client';
import { AutomationChatMarker } from './AutomationChatMarker';
import { useAutomationChatHold } from './conversation/ConversationConnectionContext';

/**
 * #5869: the marker for an approval answered away from its chat, read from
 * that chat's own Station through the request's connection.
 */
export default function AutomationRequestMarker({
  threadId,
  authority,
}: {
  threadId: string;
  authority:
    | (ApiRequestScope & { apiBase: string; isCurrent(): boolean })
    | null
    | undefined;
}) {
  // Avoid a read for each unrelated approval row. Continuations retain
  // the dispatched Task Session ID before their :session: segment.
  const taskSession = isTaskSessionIdShape(
    threadId.split(':session:')[0] ?? threadId,
  );
  const heldReason = useAutomationChatHold(
    taskSession && authority?.isCurrent() ? threadId : undefined,
    authority ? { apiBase: authority.apiBase, requestScope: authority } : {},
  );
  return <AutomationChatMarker held={Boolean(heldReason)} />;
}
