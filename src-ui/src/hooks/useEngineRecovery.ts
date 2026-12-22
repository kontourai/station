import { useCredentialRecoveryQuery } from '@kontourai/station-sdk';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';

export const accountSwitchWarning =
  'One engine turn checks this account first and may be billed. A successful check changes the engine’s default for everyone on this Station.';

/** Every read of an engine's accounts names the signed-in Station user. */
export function useEngineAccountRead() {
  const scope = useHostRequestAuthorityScope();
  return {
    scope,
    config: {
      readTarget: scope
        ? { targetApiBase: scope.apiBase, requestScope: scope }
        : undefined,
      enabled: !!scope,
    },
  };
}

/** The account list and recovery policy must belong to the same Station user. */
export function useEngineRecovery(id: string | undefined) {
  const { scope, config } = useEngineAccountRead();
  const recovery = useCredentialRecoveryQuery(scope ? id : undefined, config);
  return { scope, recovery };
}
