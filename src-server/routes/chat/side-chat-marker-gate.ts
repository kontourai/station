import type { ConversationForkProvenance } from '@kontourai/station-contracts/orchestration';

/**
 * #5865 (the Side chats preview): where Station returns a conversation's fork
 * provenance, the side chat marker is returned beside it only while the preview
 * is on. With the preview off, a side chat created earlier reads exactly as an
 * ordinary fork does: same facts, no marker.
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
export function withoutSideChatMarker<T extends ForkProvenanceFacts>(
  facts: T,
): T {
  return {
    ...facts,
    ...(facts.forkedFrom
      ? { forkedFrom: withoutMarker(facts.forkedFrom) }
      : {}),
    forkedTo: facts.forkedTo.map(withoutMarker),
  };
}

/**
 * A provenance reader whose answers carry the marker only while `enabled()`.
 * Station's own decisions (the nested refusal, a native fork's continuation)
 * read the store directly and keep the marker.
 */
export function gateSideChatMarker<
  S extends {
    readConversationForkProvenance(conversationId: string): ForkProvenanceFacts;
    readConversationForkProvenanceBatch?(
      conversationIds: readonly string[],
    ): Map<string, ForkProvenanceFacts>;
  },
>(store: S, enabled: () => boolean) {
  return {
    readConversationForkProvenance(conversationId: string) {
      const facts = store.readConversationForkProvenance(conversationId);
      return enabled() ? facts : withoutSideChatMarker(facts);
    },
    readConversationForkProvenanceBatch:
      store.readConversationForkProvenanceBatch
        ? (conversationIds: readonly string[]) => {
            const found =
              store.readConversationForkProvenanceBatch?.(conversationIds);
            if (!found || enabled()) return found ?? new Map();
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
