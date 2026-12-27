/**
 * How many messages this device could not send and the person must decide on.
 * The Station can't know them, so only the bell on this device adds them. The
 * mount that watches the message queue writes the number; the top bar reads it
 * without loading the queue itself.
 */
let count = 0;
const listeners = new Set<() => void>();

export const unsentCount = {
  get: () => count,
  set(next: number) {
    if (next === count) return;
    count = next;
    for (const listener of listeners) listener();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
