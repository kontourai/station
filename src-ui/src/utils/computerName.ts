import type { DevicePresentation } from '@kontourai/station-contracts/system-status';

/**
 * The one name of the computer Station runs on: the name its operator gave it,
 * else the computer's own. `undefined` until Station has answered. Read this
 * instead of `hostName`, which keeps the old name after a rename.
 */
export function computerName(
  presentation: DevicePresentation | undefined,
): string | undefined {
  return (
    presentation?.stationName?.trim() ||
    presentation?.hostName?.trim() ||
    undefined
  );
}
