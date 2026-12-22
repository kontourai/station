type ChatListRequestListener = () => void;
const listeners = new Set<ChatListRequestListener>();

/**
 * "Show the phone dock's chat list", for a control outside the dock. False
 * with no dock mounted to answer it.
 */
export function requestChatList(): boolean {
  for (const listener of [...listeners]) listener();
  return listeners.size > 0;
}

export function subscribeChatListRequests(
  listener: ChatListRequestListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
