import type { AttentionItem } from '@kontourai/station-contracts/attention';
import type { KeyedRow, NeedsYouEntry } from './inbox-lists';
import { type InboxContextPart, requestHeading } from './inboxContext';

/** The name and the place of the chat these entries belong to. */
export function chatOf(
  rows: readonly KeyedRow<NeedsYouEntry>[],
  contextOf: (item: AttentionItem) => readonly InboxContextPart[],
): { title: string; context: readonly InboxContextPart[] } {
  const known = rows.flatMap(({ item }) => {
    const entry =
      item.kind === 'request'
        ? item.item
        : item.kind === 'update'
          ? item.update.item
          : undefined;
    return entry ? [{ entry, parts: contextOf(entry) }] : [];
  });
  const chat = known
    .flatMap(({ parts }) => parts)
    .find(({ kind }) => kind === 'chat');
  // A request for a tool is titled with what it asks, never with its chat.
  const named = known.find(
    ({ entry }) =>
      rows.length === 1 ||
      (entry.kind !== 'approval' && entry.kind !== 'review_pending'),
  );
  return {
    title:
      chat?.value ??
      (named ? requestHeading(named.entry, named.parts).title : 'Chat'),
    context: (known[0]?.parts ?? []).filter(({ kind }) => kind !== 'chat'),
  };
}
