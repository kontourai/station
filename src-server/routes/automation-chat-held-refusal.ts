import {
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_READ_MESSAGE,
  AUTOMATION_CHAT_HELD_SEND_MESSAGE,
} from '@kontourai/station-contracts/automation';
import type { Context } from 'hono';
import { stationControlRequestAuthority } from '../security/station-control-request-authority.js';
import type { AutomationChatHoldReader } from '../services/automation/automation-chat-hold.js';

type HoldForRequest = Pick<
  AutomationChatHoldReader,
  'heldFrom' | 'forConversation' | 'peerStationRequest'
>;

/**
 * #5869: whether this request is another chat's Agent asking for a held
 * chat's content or sending it work. A person in the app, and Station's own
 * server code, are never refused here. Refused: a Station Control caller
 * bound to another conversation; an Agent request with no caller identity,
 * which cannot show the chat is its own; and a request a paired Station
 * forwarded, which arrives with no Station Control authority but is not a
 * person in this Station's app.
 */
export function automationChatHeldFromRequest(
  hold: HoldForRequest | undefined,
  request: Request,
  targetId: string,
): boolean {
  if (!hold) return false;
  const authority = stationControlRequestAuthority(request);
  if (authority?.kind === 'server') return false;
  if (authority?.kind === 'caller')
    return hold.heldFrom(targetId, authority.caller);
  if (!authority && !hold.peerStationRequest(request)) return false;
  return hold.forConversation(targetId)?.held === true;
}

/**
 * #5869: whether this request is a held chat's own Agent sending work into
 * `targetId`, a conversation outside its chat and delegates.
 */
export function automationChatSendsOutside(
  hold: Pick<AutomationChatHoldReader, 'sendsOutside'> | undefined,
  request: Request,
  targetId: string,
): boolean {
  if (!hold) return false;
  const authority = stationControlRequestAuthority(request);
  return (
    authority?.kind === 'caller' &&
    hold.sendsOutside(authority.caller, targetId)
  );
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

/** The typed refusal a held chat's own Agent receives for sending elsewhere. */
export function automationChatHeldSendRefusal(c: Context) {
  return c.json(
    {
      success: false,
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_SEND_MESSAGE,
    },
    403,
  );
}
