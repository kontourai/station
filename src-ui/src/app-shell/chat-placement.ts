import { createContext, useContext } from 'react';
import type { LayoutChatPlacement } from './project-layout-kind';

/**
 * The current route's Chat placement (`resolveLayoutChatPlacement`), provided
 * by App from the layout it is rendering. Readers outside the layout — the
 * region shells, the toolbar's Chat chord, `useShowSurface` — use it to know
 * that the Coding layout's centre owns Chat, so they suspend the ambient
 * `chat` surface and route "show Chat" to the centre instead of the dock.
 *
 * `none` outside App (isolated tests, the model-less mount): Chat is wherever
 * the region model placed it.
 */
export const LayoutChatPlacementContext =
  createContext<LayoutChatPlacement>('none');

export function useLayoutChatPlacement(): LayoutChatPlacement {
  return useContext(LayoutChatPlacementContext);
}

/**
 * Whether the page shows Chat itself, in its middle or as the whole page. The
 * panels then hold every other tab.
 */
export function usePageOwnsChat(): boolean {
  return useLayoutChatPlacement() !== 'none';
}

/**
 * What the Coding layout's centre suspends while it owns Chat. One constant
 * so the suspension's identity — a memo input of every reader below it — is
 * stable wherever it is applied (the region shells and the toolbar).
 */
export const CENTER_OWNED_SURFACES: readonly string[] = ['chat'];

/**
 * A request one part of the shell makes of whichever Chat is mounted. Asking
 * with none mounted returns false, so the caller can do its ordinary thing.
 */
function requestChannel() {
  const listeners = new Set<() => void>();
  return {
    request: (): boolean => {
      for (const listener of [...listeners]) listener();
      return listeners.size > 0;
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

type ChatTabRequestListener = () => void;
const chatTabRequestListeners = new Set<ChatTabRequestListener>();

/** The region model answers: Chat's tab comes to the front of an open dock. */
export function subscribeChatTabRequests(
  listener: ChatTabRequestListener,
): () => void {
  chatTabRequestListeners.add(listener);
  return () => {
    chatTabRequestListeners.delete(listener);
  };
}

/**
 * "Show the Chat page and focus its composer" — the request the toolbar's Chat
 * chord and `showSurface('chat')` make while the Coding centre owns Chat. The
 * mounted Coding workbench answers it.
 */
export const {
  request: requestCenterChatPage,
  subscribe: subscribeCenterChatPageRequests,
} = requestChannel();

/** "Show your chat list" — the sidebar's Chats row, answered by a phone dock. */
export const {
  request: requestChatList,
  subscribe: subscribeChatListRequests,
} = requestChannel();

/**
 * "Show Chat" for a writer outside the region model — the command palette,
 * a turn notification, a share or a new session. While the Coding centre owns
 * Chat that is its Chat page; opening the dock there would persist a visible
 * Chat region that renders nothing on the route (the region shells suspend
 * it). Anywhere else it is the dock, with Chat's tab in front: a dock that is
 * already open on another pane, such as the terminal, holds no mounted Chat to
 * take a message, and opening it again would change nothing.
 */
export function showChatPageOrDock(openDock: () => void): void {
  if (requestCenterChatPage()) return;
  openDock();
  for (const listener of [...chatTabRequestListeners]) listener();
}
