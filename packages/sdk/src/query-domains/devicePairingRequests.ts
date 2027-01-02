import {
  type LoginOwnerAnswer,
  MATCH_NUMBER_PATTERN,
  type PairedDevice,
} from '@kontourai/station-contracts/environment-security';
import { useCallback, useMemo, useRef } from 'react';
import { envelopeError } from '../client/api-error-message';
import {
  authenticatedFetch,
  type ClientRequestOptions,
  getJson,
  readJsonBody,
  StationHttpError,
} from '../client/http';
import { rethrowDeadline } from '../client/request-deadline';
import {
  type QueryConfig,
  resolveApiBase,
  useApiMutation,
  useApiQuery,
} from '../query-core';
import { StationStepUpRequiredError } from './stationPeople';

interface PairedDevicesResponse {
  devices: PairedDevice[];
  loginAnswers?: LoginOwnerAnswer[];
  stationLogin?: string | null;
}

/** Read the current inbound paired-device registry from its canonical route. */
export async function fetchPairedDevices(
  apiBase?: string,
  options?: ClientRequestOptions,
): Promise<PairedDevice[]> {
  return (await fetchInventory(apiBase, options)).devices;
}

async function fetchInventory(
  apiBase?: string,
  options?: ClientRequestOptions,
): Promise<PairedDevicesResponse> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await getJson(
    `${resolvedApiBase}/api/pairing/devices`,
    options,
  );
  if (!response.ok) {
    throw envelopeError(
      response,
      await readJsonBody(response),
      `Paired devices request failed (HTTP ${response.status})`,
    );
  }
  const body = (await response.json()) as PairedDevicesResponse;
  if (!Array.isArray(body.devices)) {
    throw new Error('Paired devices response is missing its device list');
  }
  return {
    devices: body.devices,
    ...(body.stationLogin !== undefined
      ? { stationLogin: body.stationLogin }
      : {}),
    ...(Array.isArray(body.loginAnswers)
      ? { loginAnswers: body.loginAnswers }
      : {}),
  };
}

/** Where an allowed address came from: only `added` ones can be removed. */
export type AllowedAddressKind = 'own' | 'startup' | 'added';

export interface AllowedAddress {
  origin: string;
  kind: AllowedAddressKind;
  /** When an `added` address was added, in epoch milliseconds. */
  addedAt?: number;
}

export interface AllowedAddresses {
  addresses: AllowedAddress[];
  /** The most addresses a Station keeps in its own list. */
  limit: number;
  /** Whether the reader may add or remove addresses. */
  viewerCanChange: boolean;
}

/** Read the web addresses this Station accepts requests from. */
export async function fetchAllowedAddresses(
  apiBase?: string,
  options?: ClientRequestOptions,
): Promise<AllowedAddresses> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await getJson(
    `${resolvedApiBase}/api/pairing/allowed-addresses`,
    options,
  );
  if (!response.ok) {
    throw new StationHttpError(
      response.status,
      `Allowed addresses request failed (HTTP ${response.status})`,
    );
  }
  const body = (await response.json()) as Partial<AllowedAddresses>;
  if (!Array.isArray(body.addresses)) {
    throw new Error('Allowed addresses response is missing its list');
  }
  return {
    addresses: body.addresses,
    limit: typeof body.limit === 'number' ? body.limit : body.addresses.length,
    viewerCanChange: body.viewerCanChange === true,
  };
}

/**
 * The Station's allowed addresses, from `GET /api/pairing/allowed-addresses`.
 * A Station that does not have the list, or refuses this reader, is a query
 * error, never an empty list.
 */
export function useAllowedAddressesQuery(
  apiBase?: string,
  config?: QueryConfig<AllowedAddresses>,
) {
  return useApiQuery(
    ['allowed-addresses', apiBase ?? 'default'],
    (signal) => fetchAllowedAddresses(apiBase, { signal }),
    {
      staleTime: 15_000,
      retry: false,
      refetchIntervalForError: (error) =>
        error instanceof StationHttpError &&
        [401, 403, 404].includes(error.status)
          ? false
          : undefined,
      ...config,
    },
  );
}

export const pairedDeviceQueries = {
  list: (apiBase?: string) => ({
    queryKey: ['paired-devices', apiBase ?? 'default'],
    queryFn: () => fetchPairedDevices(apiBase),
  }),
};

/**
 * Current paired-device identity inventory. Polling matches the existing
 * management surface so a name changed outside this observer does not remain
 * a durable display claim.
 */
export function usePairedDevicesQuery(
  apiBase?: string,
  config?: QueryConfig<PairedDevice[]> & {
    requestScope?: ClientRequestOptions['requestScope'];
    requireRequestScope?: boolean;
  },
) {
  return useDeviceList(apiBase, config, fetchPairedDevices);
}

/** The full device list and any sign-in answers this reader may change. */
export function usePairedDeviceInventoryQuery(
  requestScope: NonNullable<ClientRequestOptions['requestScope']>,
) {
  return useDeviceList(
    requestScope.apiBase,
    { requestScope, requireRequestScope: true, refetchOnMount: 'always' },
    fetchInventory,
    'inventory',
  );
}

function useDeviceList<T>(
  apiBase: string | undefined,
  config:
    | (QueryConfig<T> & {
        requestScope?: ClientRequestOptions['requestScope'];
        requireRequestScope?: boolean;
      })
    | undefined,
  read: (apiBase?: string, options?: ClientRequestOptions) => Promise<T>,
  view?: 'inventory',
) {
  const query = pairedDeviceQueries.list(apiBase);
  const scope = config?.requestScope;
  const key = scope
    ? ['paired-devices', scope.apiBase, scope.authorityKey]
    : config?.requireRequestScope
      ? ['paired-devices', 'scope-unavailable']
      : query.queryKey;
  const queryKey = view ? [...key, view] : key;
  const activityKey = JSON.stringify(queryKey);
  const lastActivityKey = useRef<string | undefined>(undefined);
  const result = useApiQuery(
    queryKey,
    (signal) => {
      const userInitiated = lastActivityKey.current !== activityKey;
      lastActivityKey.current = activityKey;
      return read(scope?.apiBase ?? apiBase, {
        requestScope: scope,
        signal,
        headers: userInitiated
          ? undefined
          : { 'X-Station-Background-Refresh': '1' },
      });
    },
    {
      staleTime: 15_000,
      refetchInterval: 15_000,
      refetchIntervalForError: (error) =>
        error instanceof StationHttpError && [401, 403].includes(error.status)
          ? false
          : undefined,
      retry: false,
      ...config,
      enabled:
        (config?.enabled ?? true) && (!config?.requireRequestScope || !!scope),
    },
  );
  const queryRefetch = result.refetch;
  const refetch = useCallback(
    (...args: Parameters<typeof queryRefetch>) => {
      lastActivityKey.current = undefined;
      return queryRefetch(...args);
    },
    [queryRefetch],
  );
  // Forward reads lazily so React Query tracks only the caller's properties.
  return useMemo(
    () =>
      new Proxy(result, {
        get(target, property, receiver) {
          return property === 'refetch'
            ? refetch
            : Reflect.get(target, property, receiver);
        },
      }),
    [result, refetch],
  );
}

/**
 * A refused/failed pairing-request decision (#765 D5). Carries the HTTP
 * status (and the server's error code when one was returned) so callers can
 * render the honest remedy — notably 403, where the pairing service refused
 * because the caller's session cannot prove approval authority for this
 * request (`DevicePairingService.confirmRequest`), and the remedy is a
 * credentialed session rather than a retry.
 */
export class DevicePairingRequestActionError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    readonly signInUrl?: string,
  ) {
    super(
      code
        ? `Pairing request action failed: ${code} (HTTP ${status})`
        : `Pairing request action failed (HTTP ${status})`,
    );
    this.name = 'DevicePairingRequestActionError';
  }
}

async function pairingActionError(
  response: Response,
): Promise<DevicePairingRequestActionError> {
  let code: string | undefined;
  let signInUrl: string | undefined;
  try {
    const body = (await response.json()) as {
      error?: unknown;
      signInUrl?: unknown;
    };
    if (typeof body.error === 'string') code = body.error;
    if (typeof body.signInUrl === 'string') signInUrl = body.signInUrl;
  } catch (error) {
    rethrowDeadline(error);
    // Non-JSON failure body; the status alone is the signal.
  }
  return new DevicePairingRequestActionError(response.status, code, signInUrl);
}

/**
 * Approve a pending inbound device-pairing request — the SAME
 * `POST /api/pairing/requests/:requestId/confirm` route the Connections
 * pairing panel and `station environment access approve` use, so the
 * pairing family's authorization (operator credential, `access:approve`
 * promotion, or the documented attested-local floor for off-box requests)
 * decides at the HTTP boundary. This client function grants nothing.
 */
type ConfirmDevicePairingRequestInput = {
  requestId: string;
  scope?: string;
} & (
  | {
      matchNumber: string;
      bindVerifiedIdentity?: boolean;
      /** Only for a request that carries `offersLoadSharing`. */
      shareMachineLoad?: true;
      stage?: never;
    }
  | {
      stage: true;
      matchNumber?: never;
      shareMachineLoad?: never;
      bindVerifiedIdentity?: never;
    }
);

export async function confirmDevicePairingRequest(
  input: ConfirmDevicePairingRequestInput,
  apiBase?: string,
): Promise<void> {
  const { requestId, scope, matchNumber, stage, shareMachineLoad } = input;
  if (
    stage === true
      ? matchNumber !== undefined
      : typeof matchNumber !== 'string' ||
        !MATCH_NUMBER_PATTERN.test(matchNumber)
  )
    throw new DevicePairingRequestActionError(
      400,
      matchNumber === undefined
        ? 'match_number_required'
        : 'match_number_invalid',
    );
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/pairing/requests/${encodeURIComponent(requestId)}/confirm`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        stage === true
          ? { scope }
          : {
              scope,
              matchNumber,
              bindVerifiedIdentity: input.bindVerifiedIdentity,
              ...(shareMachineLoad ? { shareMachineLoad } : {}),
            },
      ),
    },
  );
  if (response.status === 202) {
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null || !('transaction' in body))
      throw new Error('Invalid step-up response');
    const transaction = body.transaction;
    if (
      !('status' in body) ||
      body.status !== 'step_up_required' ||
      typeof transaction !== 'object' ||
      transaction === null ||
      !('id' in transaction) ||
      typeof transaction.id !== 'string' ||
      !('reviewUrl' in transaction) ||
      typeof transaction.reviewUrl !== 'string' ||
      !('expiresAt' in transaction) ||
      typeof transaction.expiresAt !== 'number' ||
      !Number.isFinite(transaction.expiresAt)
    )
      throw new Error('Invalid step-up response');
    throw new StationStepUpRequiredError({
      id: transaction.id,
      reviewUrl: transaction.reviewUrl,
      expiresAt: transaction.expiresAt,
    });
  }
  if (!response.ok) throw await pairingActionError(response);
}

/** Deny a pending inbound device-pairing request — `DELETE /api/pairing/requests/:requestId`, same route as the panel and CLI deny. */
export async function denyDevicePairingRequest(
  requestId: string,
  apiBase?: string,
): Promise<void> {
  const resolvedApiBase = await resolveApiBase(apiBase);
  const response = await authenticatedFetch(
    `${resolvedApiBase}/api/pairing/requests/${encodeURIComponent(requestId)}`,
    { method: 'DELETE' },
  );
  if (!response.ok) throw await pairingActionError(response);
}

/**
 * Invalidates both projections a decision changes: the attention projection
 * (the item resolves out of Needs attention) and the notifications list
 * (the mirror activity row's status converges via the provider's sync).
 */
export function useConfirmDevicePairingRequestMutation(apiBase?: string) {
  return useApiMutation(
    (input: ConfirmDevicePairingRequestInput) =>
      confirmDevicePairingRequest(input, apiBase),
    { invalidateKeys: [['attention'], ['notifications']] },
  );
}

/** See {@link useConfirmDevicePairingRequestMutation} — same invalidation. */
export function useDenyDevicePairingRequestMutation(apiBase?: string) {
  return useApiMutation(
    (requestId: string) => denyDevicePairingRequest(requestId, apiBase),
    { invalidateKeys: [['attention'], ['notifications']] },
  );
}
