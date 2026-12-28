import type { ChatOfNumberAnswer } from '../../services/identity/chat-of-number.js';
import { sameOwner } from '../../services/identity/operator-owner.js';

/**
 * Whether a caller of `POST /api/agents/:slug/chat` may write under the
 * conversation id it names (`options.conversationId`). Writing under an id
 * attaches the caller's stream to that chat: its approvals reach the chat's
 * owner and what it says may land in their chat. So:
 *
 * - a chat Station knows (a Session, or a conversation with Sessions) is
 *   written to only by whoever may change it (the Session change rule);
 * - a chat kept in files, or what is left of a damaged one, by the rule for a
 *   chat's number (`chat-of-number.ts`): the same as when a Session starts;
 * - an id nobody uses yet belongs to the first caller who names it: it is
 *   held for that caller while the chat is being created, so two callers
 *   racing for one new id never both write under it.
 *
 * Station's own server code acting for no caller writes as before. A caller
 * that resolves to nobody writes under no id.
 */

export interface ChatConversationWriteAccessDeps {
  /** Station's own server code, acting for no caller. */
  isStationItself(request: Request): boolean;
  /** The request's principal id; `undefined` when it resolves to nobody. */
  callerId(request: Request): string | undefined;
  /** The Session change rule for an id Station knows; `unused` otherwise. */
  sessionAccess(
    conversationId: string,
    callerId: string,
    request: Request,
  ): 'allowed' | 'refused' | 'unused';
  /** See `mayGoByNumber`. */
  chatOfNumber(
    conversationId: string,
    callerId: string,
  ): Promise<ChatOfNumberAnswer>;
  now?: () => number;
  /** How long a new id stays held for its first caller. */
  claimMs?: number;
}

export function createChatConversationWriteAccess(
  deps: ChatConversationWriteAccessDeps,
) {
  const claims = new Map<string, { callerId: string; until: number }>();
  const now = deps.now ?? Date.now;
  const claimMs = deps.claimMs ?? 10 * 60_000;
  return async (input: {
    request: Request;
    conversationId: string;
  }): Promise<boolean | Exclude<ChatOfNumberAnswer, string>> => {
    const { request, conversationId } = input;
    if (deps.isStationItself(request)) return true;
    const callerId = deps.callerId(request);
    if (callerId === undefined) return false;
    const access = deps.sessionAccess(conversationId, callerId, request);
    if (access !== 'unused') return access === 'allowed';
    const answer = await deps.chatOfNumber(conversationId, callerId);
    if (typeof answer !== 'string') return answer;
    if (answer !== 'yes') return false;
    // Decided after the last await, so the first caller to get here holds it.
    // Mac and Windows take upper and lower case for the same chat.
    const number = conversationId.normalize('NFC').toLowerCase();
    const at = now();
    for (const [id, claim] of claims) if (claim.until <= at) claims.delete(id);
    const held = claims.get(number);
    // The same person may ask under another ID that is theirs.
    if (held && !sameOwner(held.callerId, callerId)) return false;
    claims.set(number, { callerId, until: at + claimMs });
    return true;
  };
}
