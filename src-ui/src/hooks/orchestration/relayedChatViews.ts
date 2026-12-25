/**
 * Which chats on a paired Station are on screen. Apart from the feed that
 * reads it, and no more than views need, so a view can say so without loading
 * the feed.
 */
export const relayedChatViews = new Set<{ apiBase: string; chatKey: string }>();
export const relayedChatViewListeners = new Set<() => void>();

const changed = () => {
  for (const listener of [...relayedChatViewListeners]) listener();
};

/** `chatKey` is on screen until the returned function is called. */
export function viewRelayedChat(apiBase: string, chatKey: string): () => void {
  const view = { apiBase, chatKey };
  relayedChatViews.add(view);
  changed();
  return () => {
    if (relayedChatViews.delete(view)) changed();
  };
}
