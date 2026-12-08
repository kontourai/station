import type { ConversationForkProvenance } from '@kontourai/station-contracts/orchestration';

/**
 * #5865 (the Side chats preview): where Station returns a conversation's fork
 * provenance, the side chat marker is returned beside it only while the preview
 * is on. With the preview off, a side chat created earlier has no fork facts at
 * all, as on `main`: it is listed as a chat with nothing saying where it came
 * from, and its source lists no side chat.
 */
type ForkProvenanceFacts = {
  forkedFrom?: ConversationForkProvenance;
  forkedTo: ConversationForkProvenance[];
};

function withoutMarker(fork: ConversationForkProvenance) {
  const { relation: _marker, ...ordinary } = fork;
  return ordinary;
}

/** `facts` as an ordinary fork's: no marker on either direction. */
function withoutSideChatMarker<T extends ForkProvenanceFacts>(facts: T): T {
  return {
    ...facts,
    ...(facts.forkedFrom
      ? { forkedFrom: withoutMarker(facts.forkedFrom) }
      : {}),
    forkedTo: facts.forkedTo.map(withoutMarker),
  };
}

/** Whether a read looks at the side chats, which live on their own saved rows. */
export type ForkProvenanceReadOptions = { includeSideChats?: boolean };

/**
 * A provenance reader whose answers carry the marker only while `enabled()`.
 * With the preview off the store is asked not to look at side chats at all, so
 * the read issues the statements `main`'s read does. Station's own decisions
 * (the nested refusal, a native fork's continuation) read the store directly
 * and keep the marker.
 */
export function gateSideChatMarker<
  S extends {
    readConversationForkProvenance(
      conversationId: string,
      options?: ForkProvenanceReadOptions,
    ): ForkProvenanceFacts;
    readConversationForkProvenanceBatch?(
      conversationIds: readonly string[],
      options?: ForkProvenanceReadOptions,
    ): Map<string, ForkProvenanceFacts>;
  },
>(store: S, enabled: () => boolean) {
  return {
    readConversationForkProvenance(
      conversationId: string,
      options?: ForkProvenanceReadOptions,
    ) {
      const includeSideChats = enabled() && options?.includeSideChats !== false;
      const facts = store.readConversationForkProvenance(conversationId, {
        includeSideChats,
      });
      return includeSideChats ? facts : withoutSideChatMarker(facts);
    },
    readConversationForkProvenanceBatch:
      store.readConversationForkProvenanceBatch
        ? (
            conversationIds: readonly string[],
            options?: ForkProvenanceReadOptions,
          ) => {
            const includeSideChats =
              enabled() && options?.includeSideChats !== false;
            const found = store.readConversationForkProvenanceBatch?.(
              conversationIds,
              { includeSideChats },
            );
            if (!found || includeSideChats) return found ?? new Map();
            return new Map(
              [...found].map(([id, facts]) => [
                id,
                withoutSideChatMarker(facts),
              ]),
            );
          }
        : undefined,
  };
}
