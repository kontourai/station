import type { ApiRequestScope } from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useEngineSignInQuery } from '@kontourai/station-sdk/engine-sign-in';

/**
 * Whether this person can sign the engine in; no while that is not known. A
 * step that leads to a refusal is no step.
 */
export function useMaySignInEngine(
  engine: string,
  authority: ApiRequestScope & { isCurrent: () => boolean },
): boolean {
  const credential = ['codex', 'claude', 'muse'].includes(engine);
  const current = authority.isCurrent();
  const accounts = useEngineAccountsQuery(
    engine,
    authority,
    credential && current,
  );
  const signIn = useEngineSignInQuery(
    engine,
    authority,
    !credential && current,
  );
  const allowed = credential
    ? !accounts.isError &&
      accounts.data?.accounts.some(
        (account) =>
          account.ref === accounts.data?.activeProfileRef &&
          account.signInAllowed === true,
      )
    : !signIn.isError && signIn.data?.allowed.signIn === true;
  return current && allowed === true;
}
