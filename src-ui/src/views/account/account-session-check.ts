import {
  type AccountSessionView,
  getAccountSession,
} from '@kontourai/station-sdk/account-authentication';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useSyncExternalStore } from 'react';

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

const waiting = new Set<symbol>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const change = (apply: () => void) => {
  const before = waiting.size > 0;
  apply();
  if (before !== waiting.size > 0) for (const listener of listeners) listener();
};

/** Whether an account check is waiting for a Station too busy to make one. */
export function useAccountCheckWaiting(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => waiting.size > 0,
    () => false,
  );
}

/**
 * Reads who is signed in. A 503 says the Station could not check yet, not that
 * the person is signed out, so this keeps asking, less and less often, and
 * whatever is on the page stays there. Any other answer is the caller's.
 */
export async function checkAccountSession(
  apiBase: string,
  signal: AbortSignal,
): Promise<AccountSessionView | null> {
  const check = Symbol('account check');
  try {
    for (
      let delay = FIRST_RETRY_MS;
      ;
      delay = Math.min(delay * 2, MAX_RETRY_MS)
    ) {
      try {
        return await getAccountSession(apiBase, { signal });
      } catch (cause) {
        if (!(cause instanceof StationHttpError) || cause.status !== 503)
          throw cause;
      }
      change(() => waiting.add(check));
      await pause(delay, signal);
    }
  } finally {
    change(() => waiting.delete(check));
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}
