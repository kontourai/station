import type { ApiRequestScope } from '@kontourai/station-sdk';
import { useEngineAccountsQuery } from '@kontourai/station-sdk/engine-accounts';
import { useEngineSignInQuery } from '@kontourai/station-sdk/engine-sign-in';

/**
 * Where this person can sign the engine in, or nothing while that is not
 * known or not theirs to do: a step that leads to a refusal is no step.
 */
export function useEngineSignInHref(
  engine: string,
  authority: ApiRequestScope & { isCurrent: () => boolean },
): string | undefined {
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
  return allowed && current
    ? `/customize/engines/${encodeURIComponent(engine)}`
    : undefined;
}
