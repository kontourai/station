import type { HomeWorkItem } from './home-view-model';
import type { WorkFacts, WorkFactsById } from './work-facts';

/**
 * Whether the row has something only the person can do: a question, or a
 * message of theirs on this device that Station does not have yet.
 */
function needsItsRow(item: HomeWorkItem, facts: WorkFacts | undefined) {
  return (
    (facts?.openRequests === undefined
      ? item.lifecycleLabel === 'Needs attention'
      : facts.openRequests > 0) ||
    facts?.attention === 'queued' ||
    Boolean(facts?.unconfirmedDelivery?.length)
  );
}

/**
 * The one rule for every list of chats and every count over one. A chat asked
 * in a channel or a Task (`WorkFacts.askedIn`) is answered there, so it is
 * left out, with the helpers it started, until the person writes in it. It
 * has its row while it needs the person, and where they `placed` it
 * themselves (pinned, snoozed). Search and the bell do not use this rule.
 */
export function withoutChatsAskedElsewhere<T extends HomeWorkItem>(
  items: T[],
  facts: WorkFactsById | undefined,
  placed: (item: T) => boolean = () => false,
): T[] {
  if (!facts || !items.some(({ id }) => facts.get(id)?.askedIn)) return items;
  /** The asked chat this row belongs to: itself, or the one that started it. */
  const askedChatOf = (item: T) => {
    let asked: string | undefined;
    const seen = new Set<string>();
    for (
      let id: string | undefined = item.id;
      id && !seen.has(id);
      id = facts.get(id)?.runRootId
    ) {
      seen.add(id);
      if (facts.get(id)?.askedIn) asked = id;
    }
    return asked;
  };
  const kept = new Set<string>();
  for (const item of items) {
    const asked = askedChatOf(item);
    if (asked && (placed(item) || needsItsRow(item, facts.get(item.id))))
      kept.add(asked);
  }
  return items.filter((item) => {
    const asked = askedChatOf(item);
    return !asked || kept.has(asked);
  });
}
