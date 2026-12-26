/**
 * Lets a host close live streams it does not need for a while (#6937).
 *
 * A browser speaking HTTP/1.1 gives an origin about six connections, shared by
 * every tab. An SSE stream holds one for as long as it is open, so enough
 * hidden tabs leave none for the tab in use. The host decides when a tab gives
 * its streams up; `fetchSSE` closes them, waits, and resumes from the last
 * event it applied.
 *
 * - `none`: every stream runs.
 * - `secondary`: only streams opened with `primary: true` run.
 * - `all`: no stream runs.
 */
export type SseRelease = 'none' | 'secondary' | 'all';

let current: SseRelease = 'none';
const listeners = new Set<() => void>();

export function getSseRelease(): SseRelease {
  return current;
}

export function setSseRelease(next: SseRelease): void {
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeSseRelease(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reported to `onError` when the host released an open stream. */
export class StationStreamReleasedError extends Error {
  constructor() {
    super('Live updates paused while this page is hidden');
    this.name = 'StationStreamReleasedError';
  }
}
