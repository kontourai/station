import { useSystemStatusForApiBaseQuery } from '@kontourai/station-sdk';
import { useEffect } from 'react';

const LOOK_AGAIN_MS = 5_000;

/**
 * Whether the Station computer has no Git, from the status the Station already
 * reports. While it is missing the status is read again, so installing Git
 * ends the message without a press. Unknown is not missing.
 */
export function useGitMissing(apiBase: string, enabled: boolean): boolean {
  const { data, refetch } = useSystemStatusForApiBaseQuery(apiBase, undefined, {
    enabled,
  });
  const missing =
    enabled &&
    data?.developerServices?.some(
      (service) => service.id === 'git' && service.state === 'not_installed',
    ) === true;
  useEffect(() => {
    if (!missing) return;
    const again = setInterval(() => void refetch(), LOOK_AGAIN_MS);
    return () => clearInterval(again);
  }, [missing, refetch]);
  return missing;
}
