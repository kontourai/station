import { useSyncExternalStore } from 'react';

/**
 * What Home, on screen, is asking for before a chat can start: to choose an
 * engine from its cards, or to add one it found. Home owns the fact; this only
 * carries it to the dock's New chat, which then leaves the question to Home
 * (the counterpart of `dockNewChatDraftPresence`). `undefined` when Home asks
 * nothing or is not in view.
 */
export type HomeEngineAsk = 'choose' | 'add' | undefined;

let ask: HomeEngineAsk;
const listeners = new Set<() => void>();

export function publishHomeEngineAsk(next: HomeEngineAsk): void {
  if (ask === next) return;
  ask = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useHomeEngineAsk(): HomeEngineAsk {
  return useSyncExternalStore(
    subscribe,
    () => ask,
    () => undefined,
  );
}
