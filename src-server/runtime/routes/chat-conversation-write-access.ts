/**
 * Whether a caller of `POST /api/agents/:slug/chat` may write under the
 * conversation id it names (`options.conversationId`). Writing under an id
 * attaches the caller's stream to that chat: its approvals reach the chat's
 * owner and what it says may land in their chat. So:
 *
 * - a chat Station knows (a Session, or a conversation with Sessions) is
 *   written to only by whoever may change it (the Session change rule);
 * - an agent's own stored conversation, only by its owner (the operator's
 *   under every id that is theirs, the OS display alias included);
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
  /** The owner an agent's store recorded for this conversation, if any. */
  storedOwner(
    slug: string,
    conversationId: string,
  ): Promise<string | undefined>;
  /** Whether `callerId` may write to a stored conversation `owner` owns. */
  mayWriteStored(owner: string, callerId: string, request: Request): boolean;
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
    slug: string;
    conversationId: string;
  }): Promise<boolean> => {
    const { request, slug, conversationId } = input;
    if (deps.isStationItself(request)) return true;
    const callerId = deps.callerId(request);
    if (callerId === undefined) return false;
    const access = deps.sessionAccess(conversationId, callerId, request);
    if (access !== 'unused') return access === 'allowed';
    let owner: string | undefined;
    try {
      owner = await deps.storedOwner(slug, conversationId);
    } catch {
      return false;
    }
    if (owner !== undefined)
      return deps.mayWriteStored(owner, callerId, request);
    // Decided after the last await, so the first caller to get here holds it.
    const at = now();
    for (const [id, claim] of claims) if (claim.until <= at) claims.delete(id);
    const held = claims.get(conversationId);
    if (held && held.callerId !== callerId) return false;
    claims.set(conversationId, { callerId, until: at + claimMs });
    return true;
  };
}
