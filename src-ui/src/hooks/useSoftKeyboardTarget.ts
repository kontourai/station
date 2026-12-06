import {
  subscribeVisualViewport,
  visualViewportSnapshot,
} from '@kontourai/station-shared/visual-viewport';
import { useSyncExternalStore } from 'react';

/**
 * How much of the layout viewport the visual viewport must lose before the
 * loss is a software keyboard rather than browser chrome. iOS Safari's
 * floating toolbar and Android's navigation bar cost well under this; the
 * smallest phone keyboard (a hardware-keyboard accessory bar aside) is over
 * 200px.
 */
export const SOFT_KEYBOARD_MIN_INSET_PX = 150;

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'email',
  'url',
  'tel',
  'password',
  'number',
]);

/** An element that raises a software keyboard when focused. */
export function isTextEntryElement(element: Element | null): boolean {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return !element.readOnly;
  if (element instanceof HTMLInputElement)
    return (
      TEXT_INPUT_TYPES.has(element.type.toLowerCase()) && !element.readOnly
    );
  return element instanceof HTMLElement && element.isContentEditable;
}

function subscribeKeyboardTarget(listener: () => void) {
  const unsubscribeViewport = subscribeVisualViewport(listener);
  document.addEventListener('focusin', listener);
  document.addEventListener('focusout', listener);
  return () => {
    unsubscribeViewport();
    document.removeEventListener('focusin', listener);
    document.removeEventListener('focusout', listener);
  };
}

function keyboardTargetSnapshot(): Element | null {
  if (visualViewportSnapshot().bottomInset < SOFT_KEYBOARD_MIN_INSET_PX)
    return null;
  const focused = document.activeElement;
  return isTextEntryElement(focused) ? focused : null;
}

/**
 * The element the open software keyboard is typing into, or null.
 *
 * Derived, not reported: the web has no keyboard-open event. A keyboard is
 * open when a text entry has focus AND the visual viewport (the shared
 * per-window store) ends at least `SOFT_KEYBOARD_MIN_INSET_PX` above the
 * layout viewport. Either alone is not enough: a focused field on a device
 * with a hardware keyboard shortens nothing, and a short visual viewport with
 * nothing focused is browser chrome.
 */
export function useSoftKeyboardTarget(): Element | null {
  return useSyncExternalStore(
    subscribeKeyboardTarget,
    keyboardTargetSnapshot,
    () => null,
  );
}
