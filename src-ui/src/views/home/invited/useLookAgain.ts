import { useEffect, useRef, useState } from 'react';

const LOOK_AGAIN_MS = 30_000;

/**
 * Station tells an invited person's Home about none of what it shows, so it
 * asks: all of it together, every half minute while the page can be seen and
 * at once when somebody comes back to it.
 *
 * Returns when this look began. A look starts when the page opens, on coming
 * back to it and with `lookNow`; until the next one, what a person can read
 * keeps its place.
 */
export function useLookAgain(again: () => void) {
  const latest = useRef(again);
  useEffect(() => {
    latest.current = again;
  });
  const [since, setSince] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const watch = () => {
      clearInterval(timer);
      if (document.visibilityState === 'visible')
        timer = setInterval(() => latest.current(), LOOK_AGAIN_MS);
    };
    const back = () => {
      if (document.visibilityState === 'visible') {
        setSince(Date.now());
        latest.current();
      }
      watch();
    };
    watch();
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
  return { since, lookNow: () => setSince(Date.now()) };
}
