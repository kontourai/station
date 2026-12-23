/**
 * Ids Station gives the messages it stores for a person. A client never
 * supplies one, so two stored records sharing such an id and its content are
 * one message written twice, not the person asking again.
 */
export const DURABLE_AUTHORED_ID_PREFIX = 'agent-runtime-user:';
export const INBOX_STEER_ID_PREFIX = 'inbox-steer:';

export function isStationMessageId(id: string): boolean {
  return (
    id.startsWith(DURABLE_AUTHORED_ID_PREFIX) ||
    id.startsWith(INBOX_STEER_ID_PREFIX)
  );
}
