import type { StationConnection } from '../../connections/station-connection';
import {
  describeStationFailure,
  STATION_FAILURE_GENERIC,
  STATION_FAILURE_UNREACHABLE,
  STATION_FAILURE_UNREADABLE,
} from '../../utils/stationFailure';

export const READ_FAILURE_FALLBACK = STATION_FAILURE_GENERIC;
export const READ_FAILURE_UNREADABLE = STATION_FAILURE_UNREADABLE;
export const READ_FAILURE_UNREACHABLE = STATION_FAILURE_UNREACHABLE;

/**
 * What Station can say about a failed read, or `undefined` when it named no
 * cause. A failed read says "Couldn't load {thing}" and offers Retry; a generic
 * "try again" line under it only repeats the button, so a surface that can
 * leave the line out passes this as its description.
 */
export function describeReadFailureDetail(
  error: unknown,
  connection?: StationConnection,
): string | undefined {
  const failure = describeStationFailure(error, connection);
  return failure.unexplained ? undefined : failure.body;
}

/** Shared safe read copy; raw errors belong behind Details. */
export function describeReadFailure(
  error: unknown,
  connection?: StationConnection,
): string {
  return describeStationFailure(error, connection).body;
}
