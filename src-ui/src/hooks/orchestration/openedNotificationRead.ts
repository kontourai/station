import { OPENED_NOTIFICATION_QUERY_PARAM } from '@kontourai/station-contracts/notification';
import { navigationStore } from '../../contexts/NavigationContext';

export const NOTIFICATION_READ_INPUT_EVENTS = [
  'pointerdown',
  'pointermove',
  'keydown',
  'wheel',
  'touchstart',
] as const;

/**
 * Opening an OS alert reads its record. A Web Push tap loads the alert's
 * link (the service worker navigates or opens a tab), and a desktop alert
 * click navigates the app to it (`notificationOpen.ts`); both links name
 * the record in `OPENED_NOTIFICATION_QUERY_PARAM` (the server adds it,
 * `withOpenedNotification`). Whenever the URL carries it — on load or after
 * a navigation — the id is handed to `deliver` and the parameter is dropped
 * from the URL at once, so it does not linger in history and a reload or a
 * shared link does not repeat it. Plain window focus never reads anything:
 * only this explicit open does.
 *
 * Kept free of the SDK so the entry chunk can run it on mount, before the
 * lazily loaded reader exists; `useTurnNotificationReads` queues what it
 * captures until then.
 *
 * Native Android/iOS alert taps route by session (`session_id`); their
 * route also names the record, which `agentActivitySessionTarget` adds as
 * this parameter, so they are read here too.
 */
export function startOpenedNotificationCapture(
  deliver: (notificationId: string) => void,
): () => void {
  const consume = () => {
    if (typeof window === 'undefined') return;
    const id = new URLSearchParams(window.location.search).get(
      OPENED_NOTIFICATION_QUERY_PARAM,
    );
    if (!id) return;
    navigationStore.updateParams({ [OPENED_NOTIFICATION_QUERY_PARAM]: null });
    deliver(id);
  };
  consume();
  return navigationStore.subscribe(consume);
}
