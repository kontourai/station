/**
 * How long a live stream waits out "cannot tell" whether the one who opened
 * it is still the one asking, before it ends. Must equal `UNKNOWN_LIMIT_MS`
 * in `runtime/bootstrap/open-responses.ts`, so a stream and an open
 * response wait out "cannot tell" for the same time.
 */
export const ASKER_UNKNOWN_LIMIT_MS = 10_000;
/** How often it asks again meanwhile. */
export const ASKER_RECHECK_MS = 250;

/**
 * Waits out "cannot tell": true once the asker is known to be unchanged,
 * false once known to have changed, after {@link ASKER_UNKNOWN_LIMIT_MS} of
 * not knowing, or when the client leaves. Never reads "cannot tell" as
 * either answer before that.
 */
export async function whenAskerDecided(
  state: () => 'current' | 'changed' | 'unknown',
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<boolean> {
  const deadline = now() + ASKER_UNKNOWN_LIMIT_MS;
  for (;;) {
    const current = state();
    if (current !== 'unknown') return current === 'current';
    if (signal.aborted || now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, ASKER_RECHECK_MS));
  }
}
