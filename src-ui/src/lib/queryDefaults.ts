import type { AuthorityObservation } from '@kontourai/station-contracts/authority-observation';
import { PAIRING_SCOPE_ORCHESTRATION_OPERATE } from '@kontourai/station-contracts/environment-security';
import { isTerminalConnectionStatus } from '@kontourai/station-contracts/http';
import {
  StationHttpError,
  StationRequestAuthorityError,
} from '@kontourai/station-sdk/client';
import type { DefaultOptions, RefetchOptions } from '@tanstack/react-query';

/**
 * station#2327 — the desktop native broker refuses a read with this code when
 * its per-Station request queue is already full. Retrying that read only adds
 * another entry to the queue that just refused it, so a stalled Station's
 * backlog grows with every poll instead of draining. Keyed on the stable FFI
 * `code` (`src-desktop/src/lib.rs`, `native_http_capacity_refusal`), never on
 * the message text, which Rust may reword.
 */
const SATURATED_TRANSPORT_CODE = 'transport_capacity';

function isSaturatedTransportError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === SATURATED_TRANSPORT_CODE
  );
}

/**
 * Authority model v2 (RD-7): the address is the Station owner's, not this
 * viewer's. The answer will not change on a retry.
 */
function isStationOwnerOnlyRefusal(error: unknown): error is StationHttpError {
  return (
    error instanceof StationHttpError &&
    error.status === 403 &&
    error.code === 'station_owner_only'
  );
}

/**
 * `retry: 1` semantics — one retry after the first failure — except for a
 * saturated transport or owner-only refusal (no retries). When Station is
 * too busy to check sign-ins, ask five more times over about half a minute.
 */
function stationDefaultQueryRetry(
  failureCount: number,
  error: unknown,
): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  // The Station could not check a sign-in yet. It has not refused anyone.
  if (code === 'authentication_unavailable') return failureCount < 5;
  return (
    failureCount < 1 &&
    !isSaturatedTransportError(error) &&
    !isStationOwnerOnlyRefusal(error)
  );
}

export function isStationReadAccessRefusal(
  error: unknown,
): error is StationHttpError {
  return (
    error instanceof StationHttpError &&
    isTerminalConnectionStatus(error.status)
  );
}

// The operator bearer proves neither home possession nor owner-device
// standing. A Device also needs operate scope. Leave unknown observations
// and owner standing to the server, including on older Stations.
export function remoteInventoryBlocked(
  observation: AuthorityObservation | null,
) {
  const grant = observation?.grant;
  return (
    grant?.kind === 'operator' ||
    (grant?.kind === 'device' &&
      !grant.grantedScopes.includes(PAIRING_SCOPE_ORCHESTRATION_OPERATE))
  );
}

function isRemoteInventoryMissing(error: unknown): boolean {
  return error instanceof StationHttpError && error.status === 404;
}

/** The host may omit the optional remote-work reader. */
export function isRemoteInventoryUnavailable(error: unknown): boolean {
  return isStationReadAccessRefusal(error) || isRemoteInventoryMissing(error);
}

export function optionalRemoteInventoryRefetch(
  refetch: (options?: RefetchOptions) => Promise<unknown>,
) {
  return async (options: RefetchOptions) => {
    try {
      await refetch(options);
    } catch (error) {
      if (!isRemoteInventoryMissing(error)) throw error;
    }
  };
}

export const stationViewReadQueryOptions = {
  retry: (failureCount: number, error: Error) =>
    !isStationReadAccessRefusal(error) &&
    !(error instanceof StationRequestAuthorityError) &&
    stationDefaultQueryRetry(failureCount, error),
};

/**
 * The query defaults shared by every app-owned QueryClient: the bootstrap
 * observation client (`main.tsx`), each per-authority client
 * (`AuthorityQueryContext.tsx`) and the recovery client
 * (`RecoveryQueryBoundary.tsx`). One definition, so the three cannot drift
 * apart on how hard they lean on a failing Station.
 */
export function stationQueryDefaults(): NonNullable<DefaultOptions['queries']> {
  return {
    staleTime: 5 * 60 * 1000, // 5 minutes
    gcTime: 10 * 60 * 1000, // 10 minutes (renamed from cacheTime in v5)
    refetchOnWindowFocus: false,
    // Prevent StrictMode double-fetch — if data is in cache, don't refetch on mount
    refetchOnMount: false,
    retry: stationDefaultQueryRetry,
  };
}

/**
 * The mutation defaults for the same clients. `networkMode: 'always'`: a write
 * made while the browser reports offline is attempted now and fails visibly,
 * instead of pausing in memory and firing on the next `online` event, possibly
 * minutes later. Station has no general offline write protocol: approvals are
 * live decisions with expiring authority, and configuration writes carry no
 * revision precondition (docs/design/offline-outbound-queue.md), so a silent
 * late replay is wrong. Writes designed to wait say so themselves: chat turns
 * go through the outbound queue, and account preferences pause with
 * `networkMode: 'online'` and show that they are waiting.
 */
export function stationMutationDefaults(): NonNullable<
  DefaultOptions['mutations']
> {
  return { networkMode: 'always' };
}

/**
 * How long something a person sent or started goes by itself once Station is
 * there. Later nobody expects it any more, so the person decides. Read it from
 * the clock: the timers of a sleeping device fire late.
 */
export const LONGEST_WAIT_MS = 10 * 60_000;
