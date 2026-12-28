import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { KeyedRow, NeedsYouEntry } from './inbox-lists';
import type { InboxContextPart } from './inboxContext';

/**
 * The name and the place of the chat these entries belong to. No name where it
 * isn't known: an entry's own title says what it asks, not where.
 */
export function chatOf(
  rows: readonly KeyedRow<NeedsYouEntry>[],
  {
    forAttention,
    chatName,
  }: {
    forAttention: (item: AttentionItem) => readonly InboxContextPart[];
    chatName: (item: AttentionItem) => string | undefined;
  },
): {
  name?: string;
  href?: string;
  context: readonly InboxContextPart[];
} {
  const entries = rows.flatMap(({ item }) =>
    item.kind === 'request'
      ? [item.item]
      : item.kind === 'update'
        ? [item.update.item]
        : [],
  );
  const [first] = entries;
  return {
    name: entries.map(chatName).find(Boolean),
    href: first?.openHref,
    context: first
      ? forAttention(first).filter(({ kind }) => kind !== 'chat')
      : [],
  };
}
