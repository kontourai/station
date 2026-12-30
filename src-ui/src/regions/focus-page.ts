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
 *
 * `chatHadFocus` is there after the chat's own shortcut. A chat it showed is
 * ready to type in once its box is there; one it hid gives the keyboard back
 * only if it had it. `from` is where the cursor was at the press.
 */
export function focusPage(from: Element | null, chatHadFocus?: boolean): void {
  const until = performance.now() + OPENING_MS;
  const look = () => {
    const now = document.activeElement;
    // Somebody has gone on meanwhile.
    if (now !== from && now !== document.body) return;
    const dock = document.getElementById('chat-dock');
    const open =
      chatHadFocus !== undefined &&
      dock &&
      !dock.classList.contains('is-collapsed') &&
      dock.getClientRects().length > 0;
    if (!open && dock && chatHadFocus === false) return;
    const page = document.getElementById('station-main');
    const box = messageBox(open ? dock : page) ?? (open ? undefined : page);
    if (box) box.focus({ preventScroll: true });
    else if (performance.now() < until) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
