import { useEffect, useState } from 'react';

const SHOWS_AFTER_MS = 6_000;

/** Whether something has been on its way for long enough to say so. */
export function useNoAnswerYet(onItsWay: boolean) {
  const [noAnswerYet, setNoAnswerYet] = useState(false);
  useEffect(() => {
    setNoAnswerYet(false);
    if (!onItsWay) return;
    const timer = window.setTimeout(() => setNoAnswerYet(true), SHOWS_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [onItsWay]);
  return noAnswerYet;
}
