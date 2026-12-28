import {
  type AttentionItem,
  isNeedsYouAttentionItem,
  type NeedsYouRead,
  needsYou,
  needsYouKey,
} from '@kontourai/station-contracts/attention';
import { useSyncExternalStore } from 'react';
import type { UnsentMessage } from './unsent-messages';

/**
 * The messages this device could not send and the person must decide on. The
 * Station can't know them, so only the bell on this device adds them. The
 * mount that watches the message queue writes them; the top bar reads them
 * without loading the queue itself.
 */
let messages: readonly UnsentMessage[] = [];
const listeners = new Set<() => void>();

export const unsentHere = {
  get: () => messages,
  set(next: readonly UnsentMessage[]) {
    if (JSON.stringify(next) === JSON.stringify(messages)) return;
    messages = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export const useUnsentHere = () =>
  useSyncExternalStore(unsentHere.subscribe, unsentHere.get, unsentHere.get);

/** The chat a message was written in, as `needsYouKey` names it. */
export const unsentChat = (message: UnsentMessage): string =>
  message.conversationId ?? message.sessionId;

/** The chats with such a message that nothing else has counted already. */
export function unsentChatsBeside(
  unsent: readonly UnsentMessage[],
  items: readonly AttentionItem[] = [],
): number {
  const counted = new Set(
    items.filter(isNeedsYouAttentionItem).map(needsYouKey),
  );
  return new Set(unsent.map(unsentChat).filter((chat) => !counted.has(chat)))
    .size;
}

/** THE number of the bell, its list and Home: the Station's and this device's. */
export const needsYouHere = (
  read: NeedsYouRead | undefined,
  unsent: readonly UnsentMessage[],
): number => needsYou(read).requests + unsentChatsBeside(unsent, read?.items);
