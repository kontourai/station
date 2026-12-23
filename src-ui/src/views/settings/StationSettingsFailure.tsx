import {
  connectionFailureCopy,
  useConnectionStatus,
  useConnections,
} from '@kontourai/station-connect';
import { Button } from '../../components/Button';
import {
  describeReadFailure,
  describeReadFailureDetail,
  ErrorState,
} from '../../components/state';
import { useActiveStationName } from '../../hooks/useActiveStationName';
import {
  checkServerHealth,
  probeServerConnection,
} from '../../lib/serverHealth';
import { isStationTransportFailure } from '../../utils/stationTransportFailure';

/**
 * The Station's settings could not be read. When the read itself names no
 * cause, or only that nothing answered, the connection's own state says which
 * Station and why, so this agrees with the header instead of "Try again in a
 * moment." A refusal Station did explain keeps its own words.
 */
export function StationSettingsFailure({
  title,
  error,
  onRetry,
  variant,
}: {
  title: string;
  error: unknown;
  onRetry: () => void;
  variant?: 'compact';
}) {
  const { activeConnection } = useConnections();
  const stationName = useActiveStationName();
  const { status, reason } = useConnectionStatus({
    checkHealth: checkServerHealth,
    probeEndpoint: probeServerConnection,
    pollInterval: 10_000,
  });
  const connectionExplains =
    describeReadFailureDetail(error) === undefined ||
    isStationTransportFailure(error);
  let description = describeReadFailure(error);
  if (
    connectionExplains &&
    status === 'error' &&
    reason &&
    reason !== 'awaiting-approval'
  ) {
    const copy = connectionFailureCopy(
      reason,
      stationName,
      activeConnection?.url,
    );
    description = `${copy.summary} ${copy.action}`;
  }
  return (
    <ErrorState
      variant={variant}
      title={title}
      description={description}
      action={
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      }
    />
  );
}
