import { useEffect, useState } from 'react';
import type { ChatSession } from '../../types';
import { stoppingReply } from '../../utils/conversation-activity';
import { isTurnStreamLive } from '../../utils/execution';

/** The receipt can beat the final row. Keep the button beside the visible
 * reply, without extending the turn's controls. If the row never comes,
 * offer to read it again. Only the server can say a turn is still open. */
export function useComposerStop(
  session: ChatSession,
  displayed: ChatSession['messages'],
  turnInFlight: boolean,
) {
  const stoppingTurnId = stoppingReply(session, displayed);
  const waitingFor =
    stoppingTurnId && !turnInFlight
      ? JSON.stringify([session.id, session.currentSessionId, stoppingTurnId])
      : undefined;
  const [delayed, setDelayed] = useState<string>();
  useEffect(() => {
    setDelayed(undefined);
    if (!waitingFor) return;
    const timer = setTimeout(() => setDelayed(waitingFor), 10_000);
    return () => clearTimeout(timer);
  }, [waitingFor]);
  const replyDelayed = !!waitingFor && delayed === waitingFor;
  const stopping =
    !!stoppingTurnId ||
    (!!session.stopPending &&
      !session.conversationActivity?.openTurn &&
      !session.openTurnId &&
      isTurnStreamLive(session));
  return {
    stoppingTurnId,
    stopping: replyDelayed ? ('delayed' as const) : stopping,
    stopPending:
      (!!stoppingTurnId && !replyDelayed) ||
      (turnInFlight && !!session.stopPending),
  };
}
