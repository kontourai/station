import { AsyncLocalStorage } from 'node:async_hooks';

/** Leave room for the response before the web proxy's 30-second limit. */
const START_LIMIT_MS = 25_000;
export const START_REMAINING_HEADER = 'x-station-start-remaining-ms';

// Dispatch and its prerequisites share a deadline. Never put a clock value in
// a saved command, its digest, or a request to another Station.
const starts = new AsyncLocalStorage<{ deadline?: number }>();

export function startDeadline(remaining?: string): number {
  const ms =
    remaining !== undefined && /^\d+$/.test(remaining)
      ? Math.min(START_LIMIT_MS, Number(remaining))
      : START_LIMIT_MS;
  return Math.min(starts.getStore()?.deadline ?? Infinity, Date.now() + ms);
}

export function remainingStartMs(
  deadline = starts.getStore()?.deadline,
): number {
  return deadline === undefined
    ? START_LIMIT_MS
    : Math.max(0, Math.min(START_LIMIT_MS, deadline - Date.now()));
}

export function startWaitHeaders() {
  return { [START_REMAINING_HEADER]: String(remainingStartMs()) };
}

export async function withStartDeadline<T>(
  work: () => Promise<T>,
  remaining?: string,
): Promise<T> {
  if (remaining === undefined && starts.getStore()?.deadline !== undefined)
    return work();
  const scope: { deadline?: number } = { deadline: startDeadline(remaining) };
  try {
    return await starts.run(scope, work);
  } finally {
    // A listener created while starting can later receive unrelated turns.
    scope.deadline = undefined;
  }
}

/** A server caller without an HTTP request starts the same clock. */
export function boundStart<Args extends unknown[], T>(
  start: (...args: Args) => Promise<T>,
): (...args: Args) => Promise<T> {
  return (...args) => withStartDeadline(() => start(...args));
}
