import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_READ_MESSAGE,
} from '@kontourai/station-contracts/automation';
import type { Context } from 'hono';
import { stationControlRequestAuthority } from '../security/station-control-request-authority.js';
import type { AutomationChatHoldReader } from '../services/automation/automation-chat-hold.js';

/**
 * #5869: whether this request is another chat's Agent asking for a held
 * chat's content. A person in the app, and Station's own server code, are
 * never refused here; an Agent request with no caller identity cannot show
 * the chat is its own, so a held chat is kept from it.
 */
export function automationChatHeldFromRequest(
  hold:
    | Pick<AutomationChatHoldReader, 'heldFrom' | 'forConversation'>
    | undefined,
  request: Request,
  targetId: string,
): boolean {
  if (!hold) return false;
  const authority = stationControlRequestAuthority(request);
  if (!authority || authority.kind === 'server') return false;
  if (authority.kind === 'caller')
    return hold.heldFrom(targetId, authority.caller);
  return hold.forConversation(targetId)?.held === true;
}

/** The typed refusal another chat's Agent receives for a held chat. */
export function automationChatHeldReadRefusal(c: Context) {
  return c.json(
    {
      success: false,
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_READ_MESSAGE,
    },
    403,
  );
}
