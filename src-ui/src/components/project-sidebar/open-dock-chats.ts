import { requestChatList } from '../../app-shell/chat-placement';
import { deviceSettingsStore } from '../../lib/device-settings-store';

const TARGETS = {
  /** The chat list, in whichever form this width shows. */
  list: '.mobile-inbox:not([hidden]), .chat-dock-inbox:not(.chat-dock-inbox--exiting)',
  /** A side dock's menu of running chats and History. */
  more: '.chat-dock__more-btn',
};
const GIVE_UP_MS = 5000;

/**
 * Focuses where the dock switches chats, once it is on screen. The dock may
 * load it first, so this waits; a press or a key in the meantime means the
 * person moved on.
 */
function focusDockChats(target: keyof typeof TARGETS): void {
  const done = new AbortController();
  const focus = () => {
    const found = document.querySelector<HTMLElement>(TARGETS[target]);
    if (!found) return;
    done.abort();
    found.focus({ preventScroll: true });
  };
  const observer = new MutationObserver(focus);
  const timer = window.setTimeout(() => done.abort(), GIVE_UP_MS);
  done.signal.addEventListener('abort', () => {
    observer.disconnect();
    window.clearTimeout(timer);
  });
  for (const type of ['pointerdown', 'keydown'])
    document.addEventListener(type, () => done.abort(), {
      capture: true,
      signal: done.signal,
    });
  observer.observe(document.body, {
    attributeFilter: ['hidden', 'class'],
    childList: true,
    subtree: true,
  });
  focus();
}

/**
 * Chats for a Station without the Chats page: the dock at its chat list. A
 * side dock has none and keeps its place, so focus goes to its More menu.
 */
export function openDockChats({
  isMobile,
  chatInSideDock,
  showSurface,
  setActiveChat,
}: {
  isMobile: boolean;
  chatInSideDock?: boolean;
  showSurface: (surfaceId: string) => void;
  setActiveChat: (id: null) => void;
}): void {
  if (!isMobile && !chatInSideDock) deviceSettingsStore.set('inboxOpen', true);
  showSurface('chat');
  // A phone dock not mounted yet starts at its list when no chat is chosen.
  if (isMobile && !requestChatList()) setActiveChat(null);
  focusDockChats(chatInSideDock ? 'more' : 'list');
}
