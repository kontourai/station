import { onlineManager } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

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

/** The same answer, read once outside a render. */
export function isOnline(): boolean {
  return online();
}
