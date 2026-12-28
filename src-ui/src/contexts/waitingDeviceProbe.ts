import {
  type ApiRequestScope,
  isAccountRefusal,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { recheckStation } from '../hooks/useOwnFailure';
import { buildAuthorityNamespace } from '../lib/authorityNamespace';
import type { FetchAuthorityObservation } from './AuthorityQueryContext';

/**
 * Reads who is here beside the interface. Only another answer than the one
 * `shown` (its namespace, null when there is none) is worth `reobserve`, which
 * takes the interface down while it reads.
 */
export async function askAgainWhoIsHere(
  apiBase: string,
  boundScope: ApiRequestScope & { isCurrent(): boolean },
  shown: string | null,
  readObservation: FetchAuthorityObservation,
  reobserve: () => void,
  signal: AbortSignal,
  onFailure?: () => void,
) {
  const over = () => signal.aborted || !boundScope.isCurrent();
  if (over()) return;
  try {
    const next = await readObservation({
      apiBase,
      requestScope: boundScope,
      signal,
    });
    if (!over() && buildAuthorityNamespace(next) !== shown) reobserve();
  } catch (error) {
    if (over()) return;
    // An ended account session leaves a page that shows nobody as it is.
    if (
      error instanceof StationHttpError &&
      error.status === 401 &&
      (shown !== null || !isAccountRefusal(error))
    )
      reobserve();
    else onFailure?.();
  }
}

export function startWaitingDeviceProbe(
  apiBase: string,
  boundScope: ApiRequestScope & { isCurrent(): boolean },
  shown: string,
  readObservation: FetchAuthorityObservation,
  reobserve: () => void,
  signal: AbortSignal,
) {
  if (signal.aborted) return;
  let reading = false;
  const timer = window.setInterval(async () => {
    if (document.hidden || reading || !boundScope.isCurrent()) return;
    reading = true;
    try {
      await askAgainWhoIsHere(
        apiBase,
        boundScope,
        shown,
        readObservation,
        reobserve,
        signal,
        recheckStation,
      );
    } finally {
      reading = false;
    }
  }, 5000);
  signal.addEventListener('abort', () => window.clearInterval(timer), {
    once: true,
  });
}
