/**
 * Which chats on a paired Station are on screen, by the Station's API base.
 * Apart from the feed that reads it, so a view can say so without loading it.
 */
const views = new Map<string, Map<string, number>>();
const listeners = new Set<() => void>();

const changed = () => {
  for (const listener of [...listeners]) listener();
};

/** `chatKey` is on screen until the returned function is called. */
export function viewRelayedChat(apiBase: string, chatKey: string): () => void {
  const chats = views.get(apiBase) ?? new Map<string, number>();
  views.set(apiBase, chats);
  chats.set(chatKey, (chats.get(chatKey) ?? 0) + 1);
  changed();
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    const left = (chats.get(chatKey) ?? 1) - 1;
    if (left > 0) chats.set(chatKey, left);
    else chats.delete(chatKey);
    if (chats.size === 0 && views.get(apiBase) === chats) views.delete(apiBase);
    changed();
  };
}

export function relayedChatsOnScreen(apiBase: string): string[] {
  return [...(views.get(apiBase)?.keys() ?? [])];
}

export function onRelayedChatViews(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
