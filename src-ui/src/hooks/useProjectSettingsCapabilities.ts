import { readProjectSettingsCapabilities } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';

/**
 * Which Project settings the Station can save. `data` is absent until it has
 * answered, and a failed read is asked again. Only a `false` in the answer is
 * an older Station: nothing may ask for an update before that.
 */
export function useProjectSettingsCapabilities(
  apiBase: string | undefined,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['project-settings-capabilities', apiBase],
    queryFn: () => readProjectSettingsCapabilities(apiBase!),
    enabled: !!apiBase && enabled,
    refetchInterval: (query) =>
      query.state.status === 'error' ? 5_000 : false,
  });
}
