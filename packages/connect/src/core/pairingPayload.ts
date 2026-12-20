import {
  DEVICE_PAIRING_PROTOCOL_VERSION,
  type DevicePairingOffer,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { encodeBase64Url } from '@kontourai/station-shared/base64url';

const PAYLOAD_PREFIX = 'station-pairing:v1:';
const CANONICAL_SCANNED_PAIRING_OFFER_FIELDS = new Set([
  'kind',
  'protocolVersion',
  'environmentId',
  'offerId',
  'challenge',
  'endpoint',
  'scope',
  'expiresAt',
]);

export interface ScannedPairingOffer {
  kind?: 'device' | 'delegation';
  protocolVersion: typeof DEVICE_PAIRING_PROTOCOL_VERSION;
  environmentId: string;
  offerId: string;
  challenge: string;
  endpoint: string;
  /** Space-delimited {@link PairingScope} string (station#1098). */
  scope: string;
  expiresAt: number;
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  return new TextDecoder().decode(
    Uint8Array.from(binary, (character) => character.charCodeAt(0)),
  );
}

export function encodeDevicePairingPayload(
  offer: DevicePairingOffer | ScannedPairingOffer,
): string {
  const payload: ScannedPairingOffer = {
    ...(offer.kind === 'delegation' ? { kind: offer.kind } : {}),
    protocolVersion: offer.protocolVersion,
    environmentId: offer.environmentId,
    offerId: offer.offerId,
    challenge: offer.challenge,
    endpoint: offer.endpoint,
    scope: offer.scope,
    expiresAt: offer.expiresAt,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  return `${PAYLOAD_PREFIX}${encodeBase64Url(bytes)}`;
}

export function decodeDevicePairingPayload(
  value: string,
  options: {
    requireCanonicalOfferFields?: boolean;
    /** The time to judge expiry against; defaults to now. */
    now?: number;
  } = {},
): ScannedPairingOffer | null {
  if (!value.startsWith(PAYLOAD_PREFIX)) return null;
  try {
    const payload = JSON.parse(
      decodeBase64Url(value.slice(PAYLOAD_PREFIX.length)),
    ) as Partial<ScannedPairingOffer>;
    if (
      options.requireCanonicalOfferFields &&
      Object.keys(payload).some(
        (key) => !CANONICAL_SCANNED_PAIRING_OFFER_FIELDS.has(key),
      )
    ) {
      return null;
    }
    if (
      (payload.kind !== undefined &&
        payload.kind !== 'device' &&
        payload.kind !== 'delegation') ||
      payload.protocolVersion !== DEVICE_PAIRING_PROTOCOL_VERSION ||
      typeof payload.scope !== 'string' ||
      parsePairingScope(payload.scope) === null ||
      typeof payload.environmentId !== 'string' ||
      typeof payload.offerId !== 'string' ||
      typeof payload.challenge !== 'string' ||
      typeof payload.endpoint !== 'string' ||
      typeof payload.expiresAt !== 'number' ||
      payload.expiresAt <= (options.now ?? Date.now())
    ) {
      return null;
    }
    const endpoint = new URL(payload.endpoint);
    const loopback =
      endpoint.hostname === 'localhost' ||
      endpoint.hostname === '127.0.0.1' ||
      endpoint.hostname === '[::1]';
    if (
      endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && loopback)
    ) {
      return null;
    }
    return payload as ScannedPairingOffer;
  } catch {
    return null;
  }
}
