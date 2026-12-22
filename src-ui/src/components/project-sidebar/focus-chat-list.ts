/** The dock's chat list, in whichever form this width shows. */
const SHOWN_LIST =
  '.mobile-inbox:not([hidden]), .chat-dock-inbox:not(.chat-dock-inbox--exiting)';
const GIVE_UP_MS = 5000;

/**
 * Focuses the chat list once it is on screen. The dock may load it first, so
 * this waits; a press or a key in the meantime means the person moved on.
 */
export function focusChatList(): void {
  const done = new AbortController();
  const focus = () => {
    const list = document.querySelector<HTMLElement>(SHOWN_LIST);
    if (!list) return;
    done.abort();
    list.focus({ preventScroll: true });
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
