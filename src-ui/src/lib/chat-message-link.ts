const CHAT_MESSAGE_HASH_PREFIX = '#station-message=';

export function chatMessageHash(messageId: string): string {
  return `${CHAT_MESSAGE_HASH_PREFIX}${encodeURIComponent(messageId)}`;
}

export function hasChatMessageHash(hash: string): boolean {
  return hash.startsWith(CHAT_MESSAGE_HASH_PREFIX);
}

export function revealChatMessage(messageId: string): void {
  const hash = chatMessageHash(messageId);
  const oldURL = window.location.href;
  if (window.location.hash !== hash)
    window.history.replaceState(window.history.state, '', hash);
  window.dispatchEvent(
    new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }),
  );
}
