import { useEffect, useEffectEvent, useState } from 'react';
import { useOnline } from '../../hooks/useOnline';
import { recheckStation, useStationReachable } from '../../hooks/useOwnFailure';
import type { AttachedNoticeMessage } from '../state/AttachedNotice';

/** How long one try waits for the Station before it has failed again. */
const TRY_MS = 3_000;

interface Kept {
  /** `back`: it returned by itself, and the message still waits for a press. */
  step: 'trying' | 'away' | 'back';
  /** Counts the presses, so each one waits anew. */
  presses: number;
  /** The tries that failed, which is what the notice says. */
  failures: number;
}

/**
 * Start while the Station is away. The message stays in its field, the box
 * says so, and every press asks for the Station again. An answer to that press
 * starts the message; a Station that returns later only says that it is back.
 */
export function useKeptStart(start: () => void): {
  /** Whether Start has to wait for the Station. */
  away: boolean;
  press: () => void;
  /** The person typed: what the box said is over. */
  clear: () => void;
  notice: AttachedNoticeMessage | null;
} {
  const reachable = useStationReachable();
  // The same check as the Station button, so both say the same thing.
  const online = useOnline();
  const [kept, setKept] = useState<Kept | null>(null);
  const answered = useEffectEvent(() => {
    setKept(null);
    start();
  });
  const { step, presses } = kept ?? {};

  // biome-ignore lint/correctness/useExhaustiveDependencies: each press waits anew.
  useEffect(() => {
    if (step === 'trying') {
      if (reachable) {
        answered();
        return;
      }
      const timer = window.setTimeout(
        () =>
          setKept(
            (now) =>
              now && { ...now, step: 'away', failures: now.failures + 1 },
          ),
        TRY_MS,
      );
      return () => window.clearTimeout(timer);
    }
    if (step === 'away' && reachable)
      setKept((now) => now && { ...now, step: 'back' });
    if (step === 'back' && !reachable)
      setKept((now) => now && { ...now, step: 'away' });
  }, [step, presses, reachable]);

  const press = () => {
    setKept((now) => ({
      step: 'trying',
      presses: (now?.presses ?? 0) + 1,
      failures: now?.failures ?? 0,
    }));
    recheckStation();
  };

  const notice: AttachedNoticeMessage | null = !kept
    ? null
    : kept.step === 'back'
      ? { tone: 'success', text: 'Connected again. You can press Start.' }
      : {
          tone: 'warning',
          text: online
            ? 'Station is offline. Your message is kept.'
            : "You're offline. Your message is kept.",
          attempt: Math.max(1, kept.failures),
          action: {
            label: kept.step === 'trying' ? 'Trying…' : 'Try again',
            pending: kept.step === 'trying',
            onClick: press,
          },
        };
  return { away: !reachable, press, clear: () => setKept(null), notice };
}
