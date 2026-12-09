import { useElapsedClock } from '../hooks/useElapsedClock';
import { formatDuration } from '../utils/relativeTime';

/**
 * How long something has lasted, in the one duration format, read off the
 * one shared clock (`useElapsedClock`). Every row, card and sentence that
 * shows a live elapsed time renders this rather than its own interval and
 * formatter, so Home, the dock and Activity use the same elapsed clock.
 * Text only: nothing here animates.
 */
export function ElapsedDuration({
  since,
  mode,
}: {
  since: number;
  mode?: Parameters<typeof formatDuration>[1];
}) {
  const now = useElapsedClock();
  return <>{formatDuration(now - since, mode)}</>;
}
