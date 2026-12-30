import { useEffect, useRef } from 'react';

const QUIETLY = { first: 5_000, longest: 60_000 };
/** Somebody pressed something that waits for the answer. */
const FOR_A_PRESS = { first: 2_500, longest: 10_000 };

/**
 * Reads again while something could not be read: after a pause that grows, and
 * at once when the connection or the page comes back. A page that uses it
 * needs no Retry: what was missing appears by itself. `awaited`: a person waits
 * for it now, so the pauses stay short.
 */
export function useKeepTrying(
  failed: boolean,
  again: () => void,
  awaited = false,
): void {
  const latest = useRef(again);
  useEffect(() => {
    latest.current = again;
  });
  useEffect(() => {
    if (!failed) return;
    const { first, longest } = awaited ? FOR_A_PRESS : QUIETLY;
    let pause = first;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        latest.current();
        pause = Math.min(pause * 2, longest);
        wait();
      }, pause);
    };
    wait();
    const now = () => {
      if (document.visibilityState === 'visible') latest.current();
    };
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', now);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', now);
    };
  }, [failed, awaited]);
}
