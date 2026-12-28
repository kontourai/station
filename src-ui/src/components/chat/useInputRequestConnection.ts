import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { useOptionalConversationConnection } from '../conversation/ConversationConnectionContext';

// The transcript keeps the prompt when the card can only show a connection notice.
export function useInputRequestConnection() {
  const host = useHostRequestAuthorityScope();
  const target = useOptionalConversationConnection();
  const scope = target?.requestScope ?? host;
  const unavailable =
    target?.record?.readOnly ||
    target?.record?.answeringDeniedReason ||
    (target?.station &&
      (!target.station.isCurrent() ||
        target.station.capabilities.inputAnswer.state !== 'allowed'));
  return { target, scope: unavailable ? undefined : scope };
}
