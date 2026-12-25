import { useEffect, useState } from 'react';
import { StartupHandoff } from './StartupHandoff';

/** After this a start is no longer an ordinary one, and the page says so. */
export const STATION_START_LONG_MS = 120_000;

/**
 * The page is served before the Station behind it answers for the first time.
 * There is nothing to press: the gate that shows this asks again by itself.
 */
export function StationStarting({
  failedStarts,
}: {
  /** Why earlier starts failed, once there were a few of them. */
  failedStarts?: string;
}) {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLong(true), STATION_START_LONG_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    // Not the reconnecting screen's class: a first-run check waits this out
    // instead of looking for a button (`local-ui-access-readiness.ts`).
    <main className="local-ui-session-starting" aria-live="polite">
      <StartupHandoff recovery />
      <h1>Station is starting</h1>
      <p>This page opens by itself.</p>
      {failedStarts && <p>{failedStarts}</p>}
      {(long || failedStarts) && (
        <p>
          {!failedStarts && 'It is taking longer than usual. '}On the computer
          it runs on, <code>station doctor</code> checks what is missing.
        </p>
      )}
    </main>
  );
}
