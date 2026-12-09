import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';

/** Matches the scope of a provider connection update on the serving Station. */
export function canWriteProviderConfiguration(
  observation: AuthorityObservation | null,
  environmentId?: string | null,
): boolean {
  return Boolean(
    observation &&
      (environmentId === undefined ||
        environmentId === observation.environmentId) &&
      (observation.grant.kind === 'operator' ||
        observation.grant.grantedScopes.includes(
          PAIRING_SCOPE_ORCHESTRATION_OPERATE,
        )),
  );
}

export function useProviderConfigurationAuthority(
  environmentId?: string | null,
): boolean {
  const { namespace, observation } = useAuthorityPersistence();
  return Boolean(
    namespace && canWriteProviderConfiguration(observation, environmentId),
  );
}
