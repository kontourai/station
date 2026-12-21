import { useCredentialRecoveryQuery } from '@kontourai/station-sdk';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export const accountSwitchWarning =
  'One engine turn checks this account first and may be billed. A successful check changes the engine’s default for everyone on this Station.';

/** The account list and recovery policy must belong to the same Station user. */
export function useEngineRecovery(id: string | undefined) {
  const scope = useHostRequestAuthorityScope();
  const recovery = useCredentialRecoveryQuery(scope ? id : undefined, {
    readTarget: scope
      ? { targetApiBase: scope.apiBase, requestScope: scope }
      : undefined,
    enabled: !!scope,
  });
  return { scope, recovery };
}
