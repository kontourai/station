/**
 * The chats this person has snoozed on the host, for code outside React: a
 * snoozed chat raises no banner and no sound for an answer. What newly needs
 * the person is never kept back here, because it ends the snooze.
 */
let snoozedUntil: ReadonlyMap<string, number> = new Map();

const listeners = new Set<() => void>();

/** A new snooze can take a chat out of a banner still waiting for room. */
export function subscribeSnoozedChats(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Replaces what is known; the returned release forgets it again. */
export function publishSnoozedChats(
  next: ReadonlyMap<string, number>,
): () => void {
  snoozedUntil = next;
  if (next.size) for (const listener of listeners) listener();
  return () => {
    if (snoozedUntil === next) snoozedUntil = new Map();
  };
}

/** `ids`: the chat's conversation, and the Session it runs in. */
export function isChatSnoozed(
  ids: readonly (string | undefined)[],
  now = Date.now(),
): boolean {
  return ids.some(
    (id) => id !== undefined && (snoozedUntil.get(id) ?? 0) > now,
  );
}
