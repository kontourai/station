const MESSAGE_BOX =
  ':is(.start-composer, .chat-input, .new-chat-modal) textarea:not(:disabled)';

/**
 * After a panel that had the keyboard is hidden: the page's message box takes
 * it, or the page itself, so the next key does not go to something unseen.
 */
export function focusPage(): void {
  requestAnimationFrame(() => {
    const page = document.getElementById('station-main');
    const box = [
      ...(page?.querySelectorAll<HTMLElement>(MESSAGE_BOX) ?? []),
    ].find((element) => element.getClientRects().length > 0);
    (box ?? page)?.focus({ preventScroll: true });
  });
}
