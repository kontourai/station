import {
  EngineAccountRequestError,
  useEngineAccountsQuery,
} from '@kontourai/station-sdk/engine-accounts';
import { useHostRequestAuthorityScope } from '../../contexts/ApiBaseContext';
import { isAccountSignInEngine } from './account-sign-in-engine';

const NOBODY = { apiBase: '', authorityKey: '' };

/** Chats run on a saved account, which is signed in on the engine's page. */
export function useRunsOnSavedAccount(
  engineId: string | undefined,
  refused: boolean,
): boolean {
  const scope = useHostRequestAuthorityScope();
  const { data } = useEngineAccountsQuery(
    engineId ?? '',
    scope ?? NOBODY,
    Boolean(refused && scope && engineId && isAccountSignInEngine(engineId)),
  );
  return Boolean(data?.activeProfileRef);
}

/**
 * Whether Station said this person may not sign the engine in on this device:
 * the answer of the login routes themselves, asked only while a refused sign-in
 * is on screen. Unknown is not a no: then the sign-in itself says it.
 */
export function useMayNotSignIn(
  engineId: string | undefined,
  refused: boolean,
): boolean {
  const scope = useHostRequestAuthorityScope();
  const ask = Boolean(
    refused && scope && engineId && isAccountSignInEngine(engineId),
  );
  const { data, error } = useEngineAccountsQuery(
    engineId ?? '',
    scope ?? NOBODY,
    ask,
  );
  return (
    ask &&
    (data?.allowed?.signIn === false ||
      (error instanceof EngineAccountRequestError && error.status === 403))
  );
}
