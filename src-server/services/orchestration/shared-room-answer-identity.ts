import { createHash } from 'node:crypto';

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

/** Keep shared publications outside the personal Session and Run namespaces. */
export function sharedRoomAnswerIdentity({
  sessionId,
  turnId,
}: {
  sessionId: string;
  turnId: string;
}) {
  const session = digest(sessionId);
  return {
    proposalId: `shared-answer:${digest(JSON.stringify([sessionId, turnId]))}`,
    deviceId: `shared-agent:${session}`,
    correlationId: `shared-answer:${session}`,
    causationId: turnId,
  };
}
