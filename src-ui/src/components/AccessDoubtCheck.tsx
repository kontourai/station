import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { getAccountAuthentication } from '@kontourai/station-sdk/account-authentication';
import { getAuthorityObservation } from '@kontourai/station-sdk/authority-observation';
import {
  type ApiRequestScope,
  isAccountRefusal,
  notifyCredentialChanged,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { useEffect, useRef, useState } from 'react';
import { useHostRequestAuthorityScope } from '../contexts/ApiBaseContext';
import { useAuthorityPersistence } from '../contexts/AuthorityPersistenceContext';
import { raiseAccessDoubt, settleAccessDoubt } from '../lib/accessDoubt';
import { onAccountChange } from '../lib/accountChange';
import { buildAuthorityNamespace } from '../lib/authorityNamespace';
import { holdStationReads } from '../lib/stationOnline';
import { Button } from './Button';
import { StationPreparingSurface } from './StationPreparingSurface';

const FIRST_RECHECK_MS = 1_000;
const MAX_RECHECK_MS = 30_000;
const RECHECK_TIMEOUT_MS = 10_000;
const OFFER_ACTIONS_MS = 5_000;

/**
 * Whether the page still belongs to the person it was opened for, asked
 * without covering it. No answer is no confirmation: the caller sets the limit.
 */
export async function isSamePerson(
  scope: ApiRequestScope,
  namespace: string,
  signal: AbortSignal,
): Promise<boolean> {
  const observation = await getAuthorityObservation(scope.apiBase, {
    requestScope: scope,
    signal,
  });
  return namespace === buildAuthorityNamespace(observation);
}

/**
 * Asks the Station until it says whether this browser still has access, and
 * says what is happening meanwhile. Loaded by `AccessDoubtGate`'s cover.
 */
export default function AccessDoubtCheck({
  connectionId,
  signedOut,
}: {
  connectionId: string;
  signedOut: boolean;
}) {
  const scope = useHostRequestAuthorityScope();
  const persistence = useAuthorityPersistence();
  const latest = useRef(persistence);
  latest.current = persistence;
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const release = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    // Background reads would only be refused too, and spend the attempts the
    // recheck needs. Paused reads keep their data and resume where they were.
    release.current = holdStationReads();
    const timer = setTimeout(() => setSlow(true), OFFER_ACTIONS_MS);
    return () => {
      clearTimeout(timer);
      release.current?.();
    };
  }, []);
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    let delay = FIRST_RECHECK_MS;
    let timer: ReturnType<typeof setTimeout>;
    let asking = false;
    const recheck = async () => {
      if (asking) return;
      asking = true;
      clearTimeout(timer);
      let notBefore = 0;
      try {
        const observation = await getAuthorityObservation(scope.apiBase, {
          requestScope: scope,
          signal: controller.signal,
          timeoutMs: RECHECK_TIMEOUT_MS,
        });
        if (controller.signal.aborted) return;
        const { namespace, reobserve } = latest.current;
        if (namespace === buildAuthorityNamespace(observation)) {
          settleAccessDoubt(connectionId);
          // Live streams that were refused meanwhile need not wait their turn.
          notifyCredentialChanged(scope.apiBase);
          return;
        }
        // The page belongs to whoever it was opened for. When that was someone
        // else, or never confirmed, start over instead of uncovering it.
        if (namespace) return window.location.reload();
        if (!reobserve) return settleAccessDoubt(connectionId);
        release.current?.();
        reobserve();
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof StationHttpError) {
          // A Station too old to have this check: nothing to wait for, 404.
          if (error.status === 404) return settleAccessDoubt(connectionId);
          // This browser's read access was reduced (a scope it once had is
          // gone). It must not see the old, higher-access page again: reload
          // into what it may read now. Only a page that never confirmed who it
          // was can safely uncover in place.
          if (error.code === 'insufficient_scope')
            return latest.current.namespace
              ? window.location.reload()
              : settleAccessDoubt(connectionId);
          // Any other refusal is already replacing the workspace. Limited or
          // unanswered is still doubt, so ask again, less often, and never
          // sooner than the Station said.
          if (isAccountRefusal(error))
            raiseAccessDoubt(connectionId, 'account');
          notBefore = error.retryAfterMs ?? 0;
        }
      } finally {
        asking = false;
      }
      delay = Math.min(delay * 2, MAX_RECHECK_MS);
      schedule(notBefore);
    };
    // Spread out, so many tabs opened together do not all ask at once.
    const schedule = (notBefore = 0) => {
      const wait = delay * (0.75 + Math.random() / 2);
      timer = setTimeout(recheck, notBefore + wait);
    };
    if (attempt) void recheck();
    else schedule();
    // Signed in on another tab, or back from trying to.
    const returned = () => {
      if (document.visibilityState === 'visible') void recheck();
    };
    document.addEventListener('visibilitychange', returned);
    const stopListening = onAccountChange(recheck);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', returned);
      stopListening();
    };
  }, [scope, attempt, connectionId]);
  return (
    <StationPreparingSurface
      title={signedOut ? 'Sign in again' : 'Checking access'}
      message={
        signedOut
          ? 'Your account was signed out. Sign in and this page comes back as you left it.'
          : slow
            ? `Station has not confirmed ${currentDeviceNoun().noun} yet. Still checking.`
            : `Making sure ${currentDeviceNoun().noun} can still open this Station.`
      }
      busy={!signedOut}
    >
      {(signedOut || slow) && scope && (
        <Actions
          apiBase={scope.apiBase}
          signedOut={signedOut}
          onRetry={() => setAttempt((current) => current + 1)}
        />
      )}
    </StationPreparingSurface>
  );
}

/**
 * What to do when the cover stays. Sign-in opens beside this page, so the page
 * keeps everything typed into it and returns once access is confirmed.
 */
function Actions({
  apiBase,
  signedOut,
  onRetry,
}: {
  apiBase: string;
  signedOut: boolean;
  onRetry: () => void;
}) {
  // A Station without accounts has no sign-in page to offer.
  const [accounts, setAccounts] = useState(false);
  useEffect(() => {
    if (signedOut) return;
    let current = true;
    getAccountAuthentication(apiBase).then(
      () => current && setAccounts(true),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [apiBase, signedOut]);
  const signIn = signedOut || accounts;
  return (
    <div className="access-doubt__actions">
      {signIn && (
        <a
          className={`button button--${signedOut ? 'primary' : 'secondary'}`}
          href={new URL('/account', apiBase).href}
          target="_blank"
          rel="noopener noreferrer"
        >
          Sign in
          <span className="sr-only"> (opens a new tab)</span>
        </a>
      )}
      <Button variant={signedOut ? 'secondary' : 'primary'} onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
