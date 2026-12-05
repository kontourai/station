import { onlineManager } from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';

const subscribe = (listener: () => void) => onlineManager.subscribe(listener);

// React Query's manager starts online and follows the browser's events;
// `navigator.onLine` also covers a page that loaded while offline.
const online = () =>
  onlineManager.isOnline() &&
  (typeof navigator === 'undefined' || navigator.onLine !== false);

/**
 * Whether this browser has a network, live. The one answer for "Offline":
 * a list that says it is held, a refresh that is waiting for a connection,
 * and a reload that would only land on the offline reader all read it here.
 */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, online, () => true);
}

/**
 * Runs `callback` when the connection comes back, if `active` was true while
 * it was down: a list that showed only "Offline" asks again the moment it can,
 * instead of waiting for the reader to notice.
 */
export function useOnReconnect(callback: () => void, active: boolean) {
  const online = useOnline();
  const previous = useRef({ online, active });
  useEffect(() => {
    if (online && !previous.current.online && previous.current.active)
      callback();
    previous.current = { online, active };
  });
}

/** The same answer, read once outside a render. */
export function isOnline(): boolean {
  return online();
}
