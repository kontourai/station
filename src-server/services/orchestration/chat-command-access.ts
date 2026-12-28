import type { TenantExecutionContext } from '@kontourai/station-contracts/tenancy';
import type { OrchestrationService } from './orchestration-service.js';

/** The route that answers, allows, denies and continues in a chat. */
export const CHAT_COMMANDS_PATH = '/api/orchestration/commands';

/**
 * THE rule for whether a request may act in a chat: answer its question, allow
 * or deny what it asks for, continue it. The chat routes and the Inbox both
 * ask here, so nobody is told that something needs them which the route would
 * then refuse.
 *
 * It takes both halves: the request itself, a device that may only read is
 * refused every command, and the person, who may write in this chat or not.
 */
export function mayCommandChat(
  chats: Pick<
    OrchestrationService,
    'canUserMutateSession' | 'isReadOnlyAttachedSession'
  >,
  caller: {
    /** Whether this request is admitted to `CHAT_COMMANDS_PATH`. */
    mayPostCommands: boolean;
    userId: string;
    tenant: TenantExecutionContext | undefined;
    /** A device whose person nobody has answered for yet: it changes nothing. */
    narrowed: boolean;
  },
  threadId: string,
): boolean {
  return (
    caller.mayPostCommands &&
    chats.canUserMutateSession(
      threadId,
      caller.userId,
      caller.tenant,
      caller.narrowed,
    ) &&
    !chats.isReadOnlyAttachedSession(threadId)
  );
}
