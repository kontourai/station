import { onlineManager } from '@tanstack/react-query';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  doesStationAnswer,
  subscribeStationAnswers,
} from '../lib/stationOnline';

const subscribe = (listener: () => void) => onlineManager.subscribe(listener);

const online = () => onlineManager.isOnline();

/**
 * False only where this device has no network and the Station in use doesn't
 * answer (`stationOnline.ts`), live. The one answer for "Offline":
 * a list that says it is held, a refresh that is waiting for a connection,
 * and a reload that would only land on the offline reader all read it here.
 */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribe, online, () => true);
}

/**
 * False while the Station button says "Offline", for either cause: this device
 * has no network, or the Station can't be reached. What is on screen can't be
 * fresh then, and asking again can't help.
 */
export function useStationAnswers(): boolean {
  const answers = useSyncExternalStore(
    subscribeStationAnswers,
    doesStationAnswer,
    () => true,
  );
  return useOnline() && answers;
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
