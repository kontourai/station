import { NOTIFICATION_READ_INPUT_EVENTS } from './openedNotificationRead';

export function subscribeToTurnInput(onInput: () => void) {
  for (const type of NOTIFICATION_READ_INPUT_EVENTS)
    window.addEventListener(type, onInput, { passive: true, capture: true });
  return () => {
    for (const type of NOTIFICATION_READ_INPUT_EVENTS)
      window.removeEventListener(type, onInput, { capture: true });
  };
}
