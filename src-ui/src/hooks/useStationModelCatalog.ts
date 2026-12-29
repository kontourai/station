import { discoverDelegationOptions } from '@kontourai/station-sdk/client';
import { useQuery } from '@tanstack/react-query';
import type { AgentData } from '../contexts/AgentsContext';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import {
  profileCompatibilityReason,
  type SelectableModel,
} from '../utils/modelCapabilities';
import { mayTakeWork } from '../utils/readiness-wait';
import { useExecutionStations } from './useExecutionStationCatalog';

// Read the remote engine bindings only for a chosen Station or an open picker.
// Keep the initial Station list independent of this on-demand code.
export function useStationModelCatalog(
  profile: AgentData,
  environmentId: string,
  projectSelected = false,
  forStart = false,
) {
  const scope = useHostRequestAuthorityScope();
  const { enabled, stations, nameFor, stationsUnavailable, retryStations } =
    useExecutionStations({ projectSelected });
  const query = useQuery({
    queryKey: [
      'execution-station-catalog',
      scope?.authorityKey,
      scope?.apiBase,
      environmentId,
    ],
    enabled: enabled && environmentId !== 'current',
    staleTime: 0,
    // Opening the picker from the start box shares its live read.
    refetchOnMount: (query) => query.getObserversCount() <= 1 && 'always',
    retry: forStart ? 1 : false,
    queryFn: () => {
      if (!scope?.isCurrent())
        throw new Error(
          'Reconnect to this Station before reading engine choices.',
        );
      return discoverDelegationOptions(
        scope.apiBase,
        { environmentId },
        { requestScope: scope },
      );
    },
  });
  const catalog =
    enabled && query.isSuccess && !query.isFetching ? query.data : undefined;
  const sameEnvironment = catalog?.environment.id === environmentId;
  const counterpart = sameEnvironment
    ? catalog.targets.find(
        (entry) =>
          entry.id === profile.slug &&
          profile.definitionFingerprint &&
          entry.definitionFingerprint === profile.definitionFingerprint,
      )
    : undefined;
  const stationName = nameFor(environmentId) ?? 'Selected Station';
  const profileEngine = counterpart
    ? (catalog!.targets.find(
        (binding) =>
          binding.executionDefault &&
          binding.engineId === counterpart.engineId &&
          binding.engineConnectionId === counterpart.engineConnectionId,
      ) ?? counterpart)
    : undefined;
  const models: SelectableModel[] = counterpart
    ? catalog!.targets.flatMap((binding) => {
        if (!binding.executionDefault && binding !== profileEngine) return [];
        const incompatibility =
          profileCompatibilityReason(
            counterpart.profileCapabilities,
            binding.unsupportedProfileCapabilities,
          ) ??
          (binding.engineId === 'station' && counterpart.engineId !== 'station'
            ? 'This Station engine cannot apply an external Agent profile as an override.'
            : undefined);
        return binding.models.map((model) => ({
          ...model,
          executionAgentId: binding.id,
          providerId: binding.engineConnectionId ?? binding.id,
          engineId: binding.engineId,
          engineName: binding.engineName,
          stationName,
          environmentId,
          expectedDefinitionFingerprint: profile.definitionFingerprint,
          available:
            mayTakeWork(counterpart) &&
            (binding.executionReady === true ||
              binding.readiness !== undefined) &&
            !incompatibility,
          unavailableReason:
            incompatibility ??
            (!mayTakeWork(counterpart)
              ? counterpart.unavailableReason
              : binding.executionReady || binding.readiness
                ? undefined
                : (binding.unavailableReason ?? 'Engine is not ready.')),
        }));
      })
    : [];
  return {
    stations,
    models,
    profileExecutionAgentId: profileEngine?.id,
    engineName: profileEngine?.engineName,
    retry: query.refetch,
    loading: environmentId !== 'current' && query.isFetching,
    error: query.error,
    unmatched: environmentId !== 'current' && sameEnvironment && !counterpart,
    stationName,
    stationsUnavailable,
    retryStations,
  };
}
