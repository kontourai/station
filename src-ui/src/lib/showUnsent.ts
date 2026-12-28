/** A chat that isn't there by then couldn't be opened, or nobody waits any more. */
const WAITS_MS = 60_000;
/** A chat drawn right after the press was on its way before it. */
const JUST_PRESSED_MS = 1_000;

/** The chat whose unsent message was asked for, until it is there to show it. */
let asked: { chat: string; at: number } | undefined;
const listeners = new Set<() => void>();

/**
 * Shows the reader their own unsent message in its chat: call it when a "Not
 * sent" row is pressed, beside opening the chat. `chat` is its conversation, or
 * its session while it has none. It also opens a list that was closed by hand.
 */
export function showUnsent(chat: string): void {
  asked = { chat, at: Date.now() };
  for (const listener of listeners) listener();
}

/**
 * Whether it was asked for this chat, answered once. Another chat that was
 * opened since ends it: the list must not open later without a reason.
 */
export function takeShowUnsent(
  sessionId: string,
  conversationId: string | undefined,
): boolean {
  if (!asked) return false;
  const age = Date.now() - asked.at;
  if (![sessionId, conversationId].includes(asked.chat)) {
    if (conversationId && age > JUST_PRESSED_MS) asked = undefined;
    return false;
  }
  asked = undefined;
  return age < WAITS_MS;
}

export function onShowUnsent(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
