/**
 * The phone dock header's Chat actions button (the ⋯), found by the class
 * `ChatDockMobileHeader` renders on it. That class is the header's own (the
 * header file is not edited for this); it is named here, privately, for the one
 * lookup. Surfaces opened from the Chat actions sheet, such as Active work,
 * return focus to the button: the sheet is gone by then, and this opened it.
 */
const MOBILE_CHAT_ACTIONS_TRIGGER_CLASS = 'chat-dock__mobile-overflow-trigger';

export function mobileChatActionsTrigger(
  fallback: HTMLElement | null,
): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      `.${MOBILE_CHAT_ACTIONS_TRIGGER_CLASS}`,
    ) ?? fallback
  );
}
