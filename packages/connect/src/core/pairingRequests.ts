import {
  DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
  type DevicePairingAccessRequestResponse,
  type DevicePairingCodeRequestResponse,
  type DevicePairingExchangeAccess,
  type DevicePairingExchangeResponse,
  MATCH_NUMBER_PATTERN,
  type PairedDevice,
  PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
  PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
  PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
  parsePublicStationHandshake,
} from '@kontourai/station-contracts/environment-security';
import type { StationProfileCredentialRef } from '@kontourai/station-contracts/station-profile';
import { clientProtocolHeaders } from '@kontourai/station-shared/client-protocol';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';
import {
  getNativePairingExchangeTransport,
  pairingClientInstanceIdForOrigin,
} from './pairingClient';

// Only pairing surfaces send requests. Keep the transport off the Home path
// that reads pending approvals and checks incoming links.

/** Long enough for a slow tailnet hop, short enough to retry within the offer. */
const PAIRING_REQUEST_TIMEOUT_MS = 20_000;

/**
 * A transport failure leaves delivery uncertain. The Station may already have
 * received a POST. Response parsing and local errors are separate failures.
 */
export function isTransportFailure(error: unknown): boolean {
  return (error as { transport?: boolean } | null)?.transport === true;
}

async function pairingFetch<T>(
  endpoint: string,
  path: string,
  body: unknown,
  // Typed as a string union rather than the DOM-only `RequestCredentials` so
  // this module type-checks under a Node `lib` too (the Station CLI imports it
  // via the `./device-pairing` subpath and compiles it without DOM types).
  credentials?: 'same-origin' | 'include' | 'omit',
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  // A connection that is dropped rather than refused — a device losing its
  // network, or a webview resumed onto a dead socket — leaves fetch pending
  // with nothing to reject it. Without this, a polling caller waits forever on
  // a request that will never answer.
  const abort = new AbortController();
  const abortTimer = setTimeout(
    () => abort.abort(new Error('pairing_request_timeout')),
    PAIRING_REQUEST_TIMEOUT_MS,
  );
  const abortFromCaller = () => abort.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  try {
    const url = new URL(path, endpoint);
    response = await fetch(url, {
      redirect: 'error',
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(extraHeaders ?? {}),
        // After the caller's headers: this build's protocol is not theirs to
        // restate (#2962).
        ...clientProtocolHeaders(url),
      },
      body: JSON.stringify(body),
      signal: abort.signal,
      credentials: credentials ?? 'omit',
    });
  } catch (cause) {
    // No usable response was received. A redirect refusal or lost response
    // may follow a POST the Station already received; this is transport
    // uncertainty, not proof that a one-time request was never consumed.
    throw Object.assign(new Error('network_unreachable'), {
      code: 'network_unreachable',
      transport: true,
      cause,
    });
  } finally {
    clearTimeout(abortTimer);
    signal?.removeEventListener('abort', abortFromCaller);
  }
  if (!response.ok) {
    const body = (await response
      .json()
      .catch(() => ({ error: 'request_failed' }))) as {
      error?: string | { code?: unknown };
      reason?: unknown;
    };
    // Pairing handlers answer `{ error: '<code>' }`; the runtime boundary in
    // front of them (client protocol, origin) answers `{ error: { code } }`.
    const code =
      typeof body.error === 'string'
        ? body.error
        : typeof body.error?.code === 'string'
          ? body.error.code
          : undefined;
    throw Object.assign(new Error(code ?? 'request_failed'), {
      code,
      status: response.status,
      ...(response.status === 403 &&
      code === 'request_denied' &&
      body.reason === 'match_mismatch'
        ? { reason: 'match_mismatch' }
        : {}),
    });
  }
  return response.json() as Promise<T>;
}

async function requirePairingNumberCapability(endpoint: string): Promise<void> {
  const handshake = parsePublicStationHandshake(
    await pairingFetch<unknown>(
      endpoint,
      PUBLIC_STATION_HANDSHAKE_PATH,
      undefined,
    ),
  );
  if (handshake?.capabilities?.accessRequestMatchNumberV1 !== true)
    throw Object.assign(new Error('match_number_upgrade_required'), {
      code: 'match_number_upgrade_required',
    });
}

function requireReceiptNumber(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !MATCH_NUMBER_PATTERN.test(value))
    throw Object.assign(new Error('match_number_missing'), {
      code: 'match_number_missing',
    });
}

export async function requestDevicePairing(input: {
  endpoint: string;
  offerId: string;
  proof: string;
  deviceName: string;
}): Promise<DevicePairingCodeRequestResponse> {
  await requirePairingNumberCapability(input.endpoint);
  const receipt = await pairingFetch<DevicePairingCodeRequestResponse>(
    input.endpoint,
    PUBLIC_DEVICE_PAIRING_REQUEST_PATH,
    {
      clientInstanceId: pairingClientInstanceIdForOrigin(input.endpoint),
      deviceName: input.deviceName,
      offerId: input.offerId,
      proof: input.proof,
      showsMatchNumber: true,
    },
    'same-origin',
  );
  if (receipt.status === 'pending') requireReceiptNumber(receipt.matchNumber);
  return receipt;
}

export async function requestCurrentStationAccess(input: {
  endpoint: string;
  deviceName: string;
  /** Fresh correlation selected by a caller that must not supersede an old Device. */
  clientInstanceId?: string;
  /** Server-enforced intent: confirmation may create only an account-bound Device. */
  requireAccountBinding?: true;
  /**
   * The pairing panel explicitly requests Read-only for an account-bound
   * guest and full Device access otherwise. Neither requests access:manage.
   * The Station may include access:manage in its default grant if omitted.
   */
  scope?: string;
  /**
   * Explicit `Origin` header value. Browser callers omit this — the browser
   * sets `Origin` itself and forbids scripts from overriding it. Non-browser
   * requesters (the Station CLI) must pass the host origin here so the
   * host's `same-origin` pairing-origin gate accepts the request; without it
   * Node's `fetch` sends no `Origin` header and the host answers
   * `origin_forbidden`.
   */
  origin?: string;
}): Promise<DevicePairingAccessRequestResponse> {
  await requirePairingNumberCapability(input.endpoint);
  const receipt = await pairingFetch<DevicePairingAccessRequestResponse>(
    input.endpoint,
    PUBLIC_DEVICE_PAIRING_ACCESS_REQUEST_PATH,
    {
      clientInstanceId:
        input.clientInstanceId ??
        pairingClientInstanceIdForOrigin(input.endpoint),
      deviceName: input.deviceName,
      requireAccountBinding: input.requireAccountBinding,
      scope: input.scope,
      showsMatchNumber: true,
    },
    'same-origin',
    input.origin ? { Origin: input.origin } : undefined,
  );
  requireReceiptNumber(receipt.matchNumber);
  return receipt;
}

export function exchangeDevicePairing(
  input: {
    endpoint: string;
    offerId: string;
    proof: string;
    requestId: string;
    /** Explicit injection is useful to non-browser clients and focused tests. */
    clientInstanceId?: string;
    browserSession?: boolean;
    /** Cancels only this exchange attempt; browser callers retain the 20s cap. */
    signal?: AbortSignal;
    /** Explicit injection is useful to native transport tests. */
    operationId?: string;
  },
  onCookieRefused?: () => void,
): Promise<{
  environmentId: string;
  clientInstanceId: string;
  device: PairedDevice;
  credential?: string;
  credentialHandle?: string;
  credentialRef?: StationProfileCredentialRef;
  browserSession: boolean;
  /** What the Station resolved for the issued credential; absent when it did not say. */
  access?: DevicePairingExchangeAccess;
}> {
  const exchangeInput = {
    ...input,
    clientInstanceId:
      input.clientInstanceId ??
      pairingClientInstanceIdForOrigin(input.endpoint),
    operationId: input.operationId ?? randomCorrelationId(),
  };
  const send = (browserSession: boolean | undefined) =>
    pairingFetch<DevicePairingExchangeResponse>(
      input.endpoint,
      PUBLIC_DEVICE_PAIRING_EXCHANGE_PATH,
      {
        ...(browserSession
          ? { delivery: DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY }
          : {}),
        clientInstanceId: exchangeInput.clientInstanceId,
        offerId: input.offerId,
        proof: input.proof,
        requestId: input.requestId,
      },
      browserSession ? 'same-origin' : undefined,
      undefined,
      input.signal,
    );
  const nativePairingExchangeTransport = getNativePairingExchangeTransport();
  const exchange = nativePairingExchangeTransport
    ? nativePairingExchangeTransport(exchangeInput)
    : send(input.browserSession).catch((error: unknown) => {
        // A page on an address the Station only added is never given a
        // cookie: it refuses that delivery before spending the offer, and
        // this page takes the credential in the response instead, as a page
        // on another address always does.
        const refused = error as { code?: unknown; status?: unknown } | null;
        if (
          input.browserSession &&
          refused?.status === 403 &&
          refused.code === 'origin_forbidden'
        ) {
          onCookieRefused?.();
          return send(false);
        }
        throw error;
      });
  return exchange.then((result) => ({
    environmentId: result.environmentId,
    // This is the exact UUID sent to the host and bound into its device grant.
    // Carry it through completion so native persistence never reconstructs or
    // guesses the server's supersession subject.
    clientInstanceId: exchangeInput.clientInstanceId,
    device: result.device,
    credential: 'credential' in result ? result.credential : undefined,
    credentialHandle:
      'credentialHandle' in result &&
      typeof result.credentialHandle === 'string'
        ? result.credentialHandle
        : undefined,
    credentialRef:
      'credentialRef' in result && result.credentialRef
        ? result.credentialRef
        : undefined,
    browserSession:
      'delivery' in result &&
      result.delivery === DEVICE_PAIRING_BROWSER_COOKIE_DELIVERY,
    ...readExchangeAccess(result),
  }));
}

/**
 * The receipt a Station attached to an exchange, or nothing. It came from a
 * Station this device has not yet established trust in, so only the two exact
 * fields, of the exact types, with a bounded scope string, are kept.
 */
function readExchangeAccess(
  result: unknown,
): { access: DevicePairingExchangeAccess } | Record<string, never> {
  const access = (result as { access?: unknown } | null)?.access as
    | Partial<DevicePairingExchangeAccess>
    | undefined;
  return access &&
    typeof access.effectiveScope === 'string' &&
    access.effectiveScope.length <= 512 &&
    typeof access.ownerStanding === 'boolean'
    ? {
        access: {
          effectiveScope: access.effectiveScope,
          ownerStanding: access.ownerStanding,
          ...(typeof access.stationName === 'string' &&
          access.stationName.trim().length > 0 &&
          access.stationName.length <= 80
            ? { stationName: access.stationName.trim() }
            : {}),
        },
      }
    : {};
}
