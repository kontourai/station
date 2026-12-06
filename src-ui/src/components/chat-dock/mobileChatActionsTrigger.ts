/**
 * The phone dock header's Chat actions button (the ⋯). Surfaces opened from the
 * Chat actions sheet, such as Active work, return focus to it: the sheet is gone
 * by then, and this is the button that opened it.
 */
export const MOBILE_CHAT_ACTIONS_TRIGGER_CLASS =
  'chat-dock__mobile-overflow-trigger';

export function mobileChatActionsTrigger(
  fallback: HTMLElement | null,
): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      `.${MOBILE_CHAT_ACTIONS_TRIGGER_CLASS}`,
    ) ?? fallback
  );
}
