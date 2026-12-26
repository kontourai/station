const MESSAGE_BOX =
  ':is(.start-composer, .chat-input, .new-chat-modal) textarea:not(:disabled)';

/** How long a chat that is just opening may take to show its message box. */
const OPENING_MS = 1500;

const messageBox = (place: HTMLElement | null) =>
  [...(place?.querySelectorAll<HTMLElement>(MESSAGE_BOX) ?? [])].find(
    (element) => element.getClientRects().length > 0,
  );

/**
 * After a panel that had the keyboard is hidden: the page's message box takes
 * it, or the page itself, so the next key does not go to something unseen.
 */
export function focusPage(): void {
  requestAnimationFrame(() => {
    const page = document.getElementById('station-main');
    (messageBox(page) ?? page)?.focus({ preventScroll: true });
  });
}

/** After the chat's own shortcut showed it: ready to type, once it is there. */
export function focusChat(): void {
  const from = document.activeElement;
  const until = performance.now() + OPENING_MS;
  const look = () => {
    // Somebody went elsewhere meanwhile.
    if (document.activeElement !== from && from?.isConnected) return;
    const box = messageBox(document.getElementById('chat-dock'));
    if (box) box.focus({ preventScroll: true });
    else if (performance.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
