import { useSyncExternalStore } from 'react';

/**
 * Whether the ambient dock is showing its New chat draft, as the dock
 * publishes it from its own state (`useChatDockState().showNewChatModal`).
 * The dock owns the fact; this only carries it to a surface outside the dock
 * (Home's start composer), the same way `publishReferenceableConversations`
 * carries the dock's referenceable conversations.
 */
let draftOpen = false;
let draftHasText = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function publishDockNewChatDraftOpen(open: boolean): void {
  if (draftOpen === open && (open || !draftHasText)) return;
  draftOpen = open;
  // A draft that is gone holds nothing.
  if (!open) draftHasText = false;
  notify();
}

/**
 * Whether the open draft holds any text, as the draft reports it. It lets a
 * caller that would put its own text into the dock tell an empty draft (safe
 * to fill) from one with something the person wrote (to keep).
 */
export function publishDockNewChatDraftText(text: string): void {
  const hasText = text.trim().length > 0;
  if (draftHasText === hasText) return;
  draftHasText = hasText;
  notify();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useDockNewChatDraftOpen(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => draftOpen,
    () => false,
  );
}

export function useDockNewChatDraftHasText(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => draftHasText,
    () => false,
  );
}
