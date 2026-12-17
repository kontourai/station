import type { DesktopUpdateState } from '@kontourai/station-contracts/desktop-update';
import { useCallback, useEffect, useState } from 'react';
import { describeStationFailure } from '../../utils/stationFailure';
import type { DesktopUpdateControlView } from './desktopUpdatePresentation';
import type { DesktopUpdateSnapshot } from './observeDesktopUpdate';

export interface DesktopUpdateRead {
  control: DesktopUpdateControlView;
  /** Null until the native side answers, and while `enabled` is false. */
  state: DesktopUpdateState | null;
  /** Why the state could not be read; null when it was, or is pending. */
  error: string | null;
  retry: () => void;
}

/**
 * The native desktop update state (#3851), live. Subscribes before pulling
 * the snapshot, and applies an event or snapshot only when its `sequence`
 * is newer than the last one applied, so neither a slow snapshot nor an
 * out-of-order event can roll the state back.
 *
 * Inert when `enabled` is false (web, mobile, or a desktop profile that has
 * not resolved yet). A failed read is reported, never replaced by an
 * invented state.
 */
export function useDesktopUpdateState(enabled: boolean): DesktopUpdateRead {
  const [snapshot, setSnapshot] = useState<DesktopUpdateSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` re-runs the read on retry.
  useEffect(() => {
    if (!enabled) {
      setSnapshot(null);
      setError(null);
      return;
    }
    // The web and mobile sidebars never need the desktop updater.
    const controller = new AbortController();
    const { signal } = controller;
    setError(null);
    void import('./observeDesktopUpdate')
      .then(({ observeDesktopUpdate }) =>
        observeDesktopUpdate(signal, setSnapshot),
      )
      .catch((cause: unknown) => {
        if (!signal.aborted) setError(describeStationFailure(cause).body);
      });
    return () => controller.abort();
  }, [enabled, attempt]);

  return {
    state: snapshot?.state ?? null,
    control: snapshot?.control ?? { kind: 'hidden' },
    error,
    retry,
  };
}
