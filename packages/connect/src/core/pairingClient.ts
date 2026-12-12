import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import type { StationProfileCredentialRef } from '@kontourai/station-contracts/station-profile';
import { randomCorrelationId } from '@kontourai/station-shared/random-id';

// One client identity per origin and one optional desktop transport. Startup
// registers the transport without pulling in request and exchange handlers.
const PAIRING_CLIENT_INSTANCE_STORAGE_PREFIX =
  'station-pairing-client-instance:v1:';
export const CLIENT_INSTANCE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const volatilePairingClientInstanceIds = new Map<string, string>();

export interface PairingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** Client identity storage only needs get/set. Pending exchanges also need deletion. */
  removeItem?(key: string): void;
}

export type NativePairingExchangeTransport = (input: {
  endpoint: string;
  offerId: string;
  proof: string;
  requestId: string;
  clientInstanceId: string;
  /** Unique for one exchange attempt; used by the host cancellation registry. */
  operationId: string;
  browserSession?: boolean;
  signal?: AbortSignal;
}) => Promise<{
  environmentId: string;
  device: PairedDevice;
  credentialHandle: string;
  credentialRef: StationProfileCredentialRef;
}>;

// Optional and origin-specific at its registration point: only the desktop
// host installs it. Browser and mobile preserve the public wire response.
let nativePairingExchangeTransport: NativePairingExchangeTransport | undefined;

export function setNativePairingExchangeTransport(
  transport?: NativePairingExchangeTransport,
): void {
  nativePairingExchangeTransport = transport;
}

export function getNativePairingExchangeTransport() {
  return nativePairingExchangeTransport;
}

/**
 * Returns one opaque identifier for a Station endpoint origin. This is
 * correlation only: the offer proof and an operator approval remain the
 * pairing authority. Keeping it in client-local storage lets an approved
 * re-pair replace this app instance's old grant without inferring identity
 * from the user-visible device name.
 */
export function pairingClientInstanceIdForOrigin(
  endpoint: string,
  storage?: PairingStorage,
): string {
  const key = `${PAIRING_CLIENT_INSTANCE_STORAGE_PREFIX}${
    new URL(endpoint).origin
  }`;
  try {
    // Reading the localStorage property itself can throw SecurityError for an
    // opaque or policy-restricted origin, so even resolving the default lives
    // inside this boundary.
    const selectedStorage = storage ?? globalThis.localStorage;
    const existing = selectedStorage?.getItem(key);
    if (existing && CLIENT_INSTANCE_ID_PATTERN.test(existing)) return existing;
    const volatile = volatilePairingClientInstanceIds.get(key);
    if (volatile) {
      selectedStorage?.setItem(key, volatile);
      return volatile;
    }
    const instanceId = randomCorrelationId();
    selectedStorage?.setItem(key, instanceId);
    volatilePairingClientInstanceIds.set(key, instanceId);
    return instanceId;
  } catch {
    // Storage can be unavailable in private/restricted browser contexts. A
    // process-local opaque id still keeps request and exchange correlated;
    // only replacement semantics across launches are unavailable.
    const existing = volatilePairingClientInstanceIds.get(key);
    if (existing) return existing;
    const instanceId = randomCorrelationId();
    volatilePairingClientInstanceIds.set(key, instanceId);
    return instanceId;
  }
}
