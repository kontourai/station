import {
  type ApiRequestScope,
  StationHttpError,
} from '@kontourai/station-sdk/client';
import { recheckStation } from '../hooks/useOwnFailure';
import type { FetchAuthorityObservation } from './AuthorityQueryContext';

export function startWaitingDeviceProbe(
  apiBase: string,
  boundScope: ApiRequestScope & { isCurrent(): boolean },
  principalId: string,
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
      const next = await readObservation({
        apiBase,
        requestScope: boundScope,
        signal,
      });
      if (
        !signal.aborted &&
        boundScope.isCurrent() &&
        next.principal.id !== principalId
      )
        reobserve();
    } catch (error) {
      if (signal.aborted || !boundScope.isCurrent()) return;
      if (error instanceof StationHttpError && error.status === 401)
        reobserve();
      else recheckStation();
    } finally {
      reading = false;
    }
  }, 5000);
  signal.addEventListener('abort', () => window.clearInterval(timer), {
    once: true,
  });
}
