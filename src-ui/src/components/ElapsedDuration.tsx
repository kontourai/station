import { useElapsedClock } from '../hooks/useElapsedClock';
import { formatDuration } from '../utils/relativeTime';

/**
 * Text-only elapsed time. Only this component subscribes to the shared clock,
 * so a tick can update the duration without rendering its parent row.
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
