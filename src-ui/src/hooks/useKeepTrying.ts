import { useEffect, useRef } from 'react';

const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 60_000;

/**
 * Reads again while something could not be read: after a pause that grows, and
 * at once when the connection or the page comes back. A page that uses it
 * needs no Retry: what was missing appears by itself.
 */
export function useKeepTrying(failed: boolean, again: () => void): void {
  const latest = useRef(again);
  useEffect(() => {
    latest.current = again;
  });
  useEffect(() => {
    if (!failed) return;
    let pause = FIRST_PAUSE_MS;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(() => {
        latest.current();
        pause = Math.min(pause * 2, LONGEST_PAUSE_MS);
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
  }, [failed]);
}
