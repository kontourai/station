import {
  isNeedsYouAttentionItem,
  type NeedsYou,
  type NeedsYouRead,
  needsYou,
  needsYouKey,
} from '@kontourai/station-contracts/attention';
import { needsYouHere, unsentChat, unsentOnlyHere } from './unsent-here';
import type { UnsentMessage } from './unsent-messages';

/**
 * All the answers of `needsYou` with this device's unsent messages in them, so
 * that a list of chats, its heading and the bell (`needsYouHere`) agree. A
 * chat with such a message needs the person and counts once, whatever else is
 * open in it. The messages of one chat are one request, whether the Station
 * could not deliver them or this device could not send them.
 */
export function needsYouOnThisDevice(
  read: NeedsYouRead | undefined,
  onDevice: readonly UnsentMessage[],
): NeedsYou {
  const base = needsYou(read);
  const unsent = unsentOnlyHere(onDevice, read?.items);
  if (!unsent.length) return base;
  const counted = new Set(
    (read?.items ?? []).filter(isNeedsYouAttentionItem).map(needsYouKey),
  );
  /** The chats of these messages that nothing else has counted already. */
  const beside = (messages: readonly UnsentMessage[]) =>
    new Set(messages.map(unsentChat).filter((chat) => !counted.has(chat)));
  const of = (ids: Iterable<string | undefined>) => {
    const names = new Set(ids);
    return unsent.filter(
      ({ conversationId, sessionId }) =>
        (conversationId !== undefined && names.has(conversationId)) ||
        names.has(sessionId),
    );
  };
  const requestsByProject = new Map(base.requestsByProject);
  for (const slug of new Set(unsent.map(({ projectSlug }) => projectSlug))) {
    const more = beside(
      unsent.filter(({ projectSlug }) => projectSlug === slug),
    ).size;
    if (slug && more)
      requestsByProject.set(slug, (requestsByProject.get(slug) ?? 0) + more);
  }
  return {
    ...base,
    requests: needsYouHere(read, unsent),
    requestsByProject,
    chats: base.chats + beside(unsent).size,
    requestsOf: (ids) => {
      const names = [...ids];
      const more = of(names).length > 0 && base.notSentOf(names) === 0;
      return base.requestsOf(names) + (more ? 1 : 0);
    },
    chatsOf: (ids) => {
      const names = [...ids];
      return base.chatsOf(names) + beside(of(names)).size;
    },
    notSentOf: (ids) => {
      const names = [...ids];
      return base.notSentOf(names) + of(names).length;
    },
  };
}
