import {
  AUTOMATION_CHAT_HELD_CHANGE_MESSAGE,
  AUTOMATION_CHAT_HELD_CODE,
  AUTOMATION_CHAT_HELD_READ_MESSAGE,
  AUTOMATION_CHAT_HELD_SEND_MESSAGE,
  AUTOMATION_CHAT_HELD_START_MESSAGE,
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
 * #5869: whether the hold applies to this request at all: a Station Control
 * caller, an Agent request with no caller identity, or a request a paired
 * Station forwarded. A person in the app and Station's own server code are
 * not held to it.
 */
export function automationChatHoldAppliesToRequest(
  hold: Pick<AutomationChatHoldReader, 'peerStationRequest'> | undefined,
  request: Request,
): boolean {
  if (!hold) return false;
  const authority = stationControlRequestAuthority(request);
  if (authority) return authority.kind !== 'server';
  return hold.peerStationRequest(request);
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

/**
 * #5869: whether this request is a held chat's own Agent starting work that
 * runs outside its chat and delegates: a job or review that starts a new
 * Session (`targetConversationId` undefined), or a job whose runs land in
 * another conversation. One rule for `add_job`, `update_job`, `enable_job`,
 * `run_job` and `run_independent_review`.
 */
export function automationChatCallerStartsOutside(
  hold:
    | Pick<AutomationChatHoldReader, 'callerHeld' | 'sendsOutside'>
    | undefined,
  request: Request,
  targetConversationId: string | undefined,
): boolean {
  if (!hold) return false;
  const authority = stationControlRequestAuthority(request);
  if (authority?.kind !== 'caller') return false;
  if (!hold.callerHeld(authority.caller)) return false;
  return (
    targetConversationId === undefined ||
    hold.sendsOutside(authority.caller, targetConversationId)
  );
}

/**
 * #5869: whether a scheduled run landed in a held chat kept from this
 * request: the conversation its claim recorded, or its job's target. Such a
 * run is not given to another chat's Agent. A read that throws counts as
 * held.
 */
export function scheduleRunHeldFromRequest(
  hold: HoldForRequest | undefined,
  request: Request,
  run: Readonly<{
    sourceId?: string;
    providerId: string;
    metadata?: Readonly<Record<string, unknown>>;
  }>,
  jobs: readonly Readonly<{
    name: string;
    provider: string;
    target?: Readonly<{ conversationId?: string }>;
  }>[],
): boolean {
  if (!hold) return false;
  const recorded = run.metadata?.runTarget as
    | { conversationId?: unknown }
    | null
    | undefined;
  const job = jobs.find(
    (candidate) =>
      candidate.name === run.sourceId && candidate.provider === run.providerId,
  );
  const ids = [recorded?.conversationId, job?.target?.conversationId].filter(
    (id): id is string => typeof id === 'string' && id.length > 0,
  );
  try {
    return ids.some((id) => automationChatHeldFromRequest(hold, request, id));
  } catch {
    return true;
  }
}

/** The typed refusal a held chat's own Agent receives for starting work outside it. */
export function automationChatHeldStartRefusal(c: Context) {
  return c.json(
    {
      success: false,
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_START_MESSAGE,
      persisted: false,
    },
    403,
  );
}

/** The typed refusal a held chat's own Agent receives for changing another chat. */
export function automationChatHeldChangeRefusal(c: Context) {
  return c.json(
    {
      success: false,
      code: AUTOMATION_CHAT_HELD_CODE,
      error: AUTOMATION_CHAT_HELD_CHANGE_MESSAGE,
    },
    403,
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
