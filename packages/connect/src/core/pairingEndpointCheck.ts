import {
  parseStationEndpointCheck,
  STATION_ENDPOINT_CHECK_PATH,
  type StationEndpointCheckResult,
} from '@kontourai/station-contracts/station-routes';

/**
 * #6048: before Connect a device puts a typed address in a pairing code, the
 * host checks that the address answers as this Station
 * (`POST /api/pairing/endpoint-check`). The host reads the address itself, so
 * the browser's cross-origin rules cannot hide the answer.
 *
 * `unchecked` means the host gave no answer this can use: an older Station
 * without the check (404), a refusal, or a failed request. The panel then
 * makes the code as it did before the check existed, so the check can only
 * ever stop a code for a definite answer about the address.
 */
export type PairingEndpointCheckOutcome =
  | StationEndpointCheckResult
  | 'unchecked';

export async function checkPairingEndpoint(
  fetcher: (path: string, init?: RequestInit) => Promise<Response>,
  endpoint: string,
): Promise<PairingEndpointCheckOutcome> {
  try {
    const response = await fetcher(STATION_ENDPOINT_CHECK_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint }),
    });
    if (!response.ok) return 'unchecked';
    const answer = parseStationEndpointCheck(await response.json());
    // An answer about some other address is no answer about this one.
    return answer && answer.endpoint === endpoint ? answer.result : 'unchecked';
  } catch {
    return 'unchecked';
  }
}

/** What the panel says when the address is not this Station. */
export const PAIRING_ENDPOINT_CHECK_COPY: Record<
  Exclude<StationEndpointCheckResult, 'same-station'>,
  string
> = {
  'different-station': 'A different Station answers at this address.',
  unreachable:
    'No Station answered at this address from this computer. Your phone may still reach it.',
};
