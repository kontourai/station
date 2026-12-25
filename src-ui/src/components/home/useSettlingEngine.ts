import { useEffect, useEffectEvent, useState } from 'react';

/**
 * Looks again every few seconds while `name`'s Agent can't start although its
 * engine is signed in. Answers the name for at most a minute; after that the
 * setup guidance says what is wrong.
 */
export function useSettlingEngine(
  name: string | undefined,
  refresh: () => Promise<unknown>,
): string | undefined {
  const [gaveUpOn, setGaveUpOn] = useState<string>();
  const look = useEffectEvent(() => void refresh().catch(() => undefined));
  useEffect(() => {
    setGaveUpOn(undefined);
    if (!name) return;
    const beat = setInterval(look, 2500);
    const giveUp = setTimeout(() => {
      clearInterval(beat);
      setGaveUpOn(name);
    }, 60_000);
    return () => {
      clearInterval(beat);
      clearTimeout(giveUp);
    };
  }, [name]);
  return name === gaveUpOn ? undefined : name;
}
