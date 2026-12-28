import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import {
  getAccountSession,
  runAccountOperation,
} from '@kontourai/station-sdk/account-authentication';
import { StationHttpError } from '@kontourai/station-sdk/client';
import { useEffect, useState } from 'react';
import {
  type AccountInTheWay,
  accountInTheWayWords,
} from '../lib/account-in-the-way';
import { announceAccountChange } from '../lib/accountChange';
import { userFacingErrorMessage } from '../utils/errorText';

/** How long the words wait for the name, so that they don't change later. */
const NAME_WAIT_MS = 1_500;

/**
 * Ends the account's sign-in here, and nothing else: this device stays
 * connected. Station may have ended it although its answer never came, and
 * the browser then still carries it, so an attempt without an answer is made
 * once more. Signing out twice is signing out.
 */
async function signOutHere(apiBase: string): Promise<void> {
  const signOut = () => runAccountOperation(apiBase, '/sign-out', {});
  try {
    await signOut();
  } catch (error) {
    if (error instanceof StationHttpError) throw error;
    await signOut();
  }
}

/** The words and the button wherever an account signed in here is in the way. */
export function useAccountWayOut({
  apiBase,
  kind,
  onSignedOut,
}: {
  apiBase: string;
  kind: AccountInTheWay;
  onSignedOut: () => void;
}) {
  const named = kind === 'signed-in' || kind === 'owner-only';
  // Undefined while Station is asked, null where it doesn't say.
  const [name, setName] = useState<string | null | undefined>(
    named ? undefined : null,
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  // Whoever carries the sign-in may read whose it is.
  useEffect(() => {
    if (!named) return;
    const reading = new AbortController();
    const known = (value: string | null) =>
      setName((before) => (before === undefined ? value : before));
    const wait = window.setTimeout(() => known(null), NAME_WAIT_MS);
    void getAccountSession(apiBase, { signal: reading.signal }).then(
      (session) =>
        known(
          session?.contacts[0]?.value ?? session?.principal.display ?? null,
        ),
      () => known(null),
    );
    return () => {
      window.clearTimeout(wait);
      reading.abort();
    };
  }, [apiBase, named]);
  return {
    /** Undefined for the moment in which Station says whose account it is. */
    words:
      name === undefined
        ? undefined
        : accountInTheWayWords(kind, currentDeviceNoun(), name ?? undefined),
    pending,
    error,
    async signOut() {
      setPending(true);
      setError(undefined);
      try {
        await signOutHere(apiBase);
        // The browser is another person's, who signs in here again.
        if (kind === 'someone-else') window.location.assign('/account');
        else onSignedOut();
      } catch (cause) {
        setError(userFacingErrorMessage(cause));
      } finally {
        setPending(false);
        announceAccountChange();
      }
    },
  };
}
