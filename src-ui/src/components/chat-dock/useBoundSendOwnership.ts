import { useEffect, useMemo, useRef } from 'react';
import type { BoundStartVerdict } from './boundFirstSend';

/**
 * A start held for a sign-in puts a verdict callback on its pending first send,
 * and Home records the first-run default on that callback's word. The verdict
 * belongs to the send that was dispatched:
 *
 * - the dispatch takes the callback its own pending send carries, never one
 *   left over from an earlier pending send;
 * - a pending send that is replaced or dropped before it was dispatched answers
 *   its own callback as `refused`;
 * - a send that carries no callback (an ordinary start) can never settle
 *   another chat's held start.
 *
 * Pending sends are compared by their callback, so the same send updated in
 * place (its files staged, say) is the same send.
 */
export function useBoundSendOwnership(
  pending: { onBoundSend?: (verdict: BoundStartVerdict) => void } | null,
): {
  /**
   * The callback of the pending send being dispatched, and the mark that the
   * dispatch took it (so replacing or dropping it afterwards does not refuse
   * it again). `undefined` for a send that carries none.
   */
  take: (dispatching: {
    onBoundSend?: (verdict: BoundStartVerdict) => void;
  }) => ((verdict: BoundStartVerdict) => void) | undefined;
} {
  const held = useRef<{
    report: (verdict: BoundStartVerdict) => void;
    taken: boolean;
  } | null>(null);
  useEffect(() => {
    const report = pending?.onBoundSend;
    const current = held.current;
    if (current && current.report !== report && !current.taken)
      current.report('refused');
    if (current && current.report === report) return;
    held.current = report ? { report, taken: false } : null;
  }, [pending]);
  // Stable, so an effect that takes from it is not re-run by it.
  return useMemo(
    () => ({
      take: (dispatching) => {
        const report = dispatching.onBoundSend;
        if (report && held.current?.report === report)
          held.current.taken = true;
        return report;
      },
    }),
    [],
  );
}
