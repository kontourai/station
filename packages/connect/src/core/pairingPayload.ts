import {
  DEVICE_PAIRING_PROTOCOL_VERSION,
  type DevicePairingOffer,
  type PairingScope,
  parsePairingScope,
} from '@kontourai/station-contracts/environment-security';
import { encodeBase64Url } from '@kontourai/station-shared/base64url';

const PAYLOAD_PREFIX = 'station-pairing:v1:';
/** The same offer in the few characters a phone can read off a screen. */
export const COMPACT_PAYLOAD_PREFIX = 'station-pairing:v2:';
/** One letter per permission. A letter keeps its meaning for good. */
const SCOPE_LETTERS: Record<PairingScope, string> = {
  'orchestration:read': 'r',
  'orchestration:operate': 'o',
  'terminal:operate': 't',
  'terminal:observe': 'w',
  'access:manage': 'm',
  'access:devices': 'd',
  'inference:invoke': 'i',
  'access:approve': 'a',
  'relay:manage': 'l',
  'consent:decide': 'c',
  'home:transfer': 'h',
  'home:control': 'n',
  'telemetry:manage': 'y',
  'engine:login': 'e',
  'coding:exec': 'x',
  'approval:full-access': 'f',
};
const SCOPE_BY_LETTER = new Map(
  Object.entries(SCOPE_LETTERS).map(([scope, letter]) => [letter, scope]),
);
/** kind, scope, expiry, environment, offer, challenge, then the address. */
const COMPACT_PAYLOAD =
  /^(?<kind>[12])(?<letters>[a-z]+)\.(?<expiry>[0-9a-z]{1,11})\.(?<environment>[\w-]+)\.(?<offer>[\w-]+)\.(?<challenge>[\w-]+)\.(?<address>\S+)$/;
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

/**
 * The offer for a QR code: the fields without their names, once encoded. An
 * offer it cannot hold exactly keeps the longer form, so nothing is lost.
 */
export function encodeCompactPairingPayload(
  offer: DevicePairingOffer | ScannedPairingOffer,
): string {
  const full = encodeDevicePairingPayload(offer);
  const letters = (parsePairingScope(offer.scope) ?? [])
    .map((token) => SCOPE_LETTERS[token])
    .join('');
  const compact = `${COMPACT_PAYLOAD_PREFIX}${[
    `${offer.kind === 'delegation' ? 2 : 1}${letters}`,
    offer.expiresAt.toString(36),
    offer.environmentId,
    offer.offerId,
    offer.challenge,
    offer.endpoint.replace(/^https:\/\//, ''),
  ].join('.')}`;
  const read = readCompactPayload(compact);
  return read && encodeDevicePairingPayload(read) === full ? compact : full;
}

function readCompactPayload(value: string): ScannedPairingOffer | null {
  const parts = COMPACT_PAYLOAD.exec(
    value.slice(COMPACT_PAYLOAD_PREFIX.length),
  )?.groups;
  if (!parts) return null;
  const part = (name: string) => parts[name] ?? '';
  const address = part('address');
  return {
    ...(part('kind') === '2' ? { kind: 'delegation' as const } : {}),
    protocolVersion: DEVICE_PAIRING_PROTOCOL_VERSION,
    environmentId: part('environment'),
    offerId: part('offer'),
    challenge: part('challenge'),
    endpoint: /^https?:\/\//.test(address) ? address : `https://${address}`,
    // An unknown letter leaves a gap, which no scope reader accepts.
    scope: Array.from(
      part('letters'),
      (letter) => SCOPE_BY_LETTER.get(letter) ?? '',
    ).join(' '),
    expiresAt: Number.parseInt(part('expiry'), 36),
  };
}

export function decodeDevicePairingPayload(
  value: string,
  options: {
    requireCanonicalOfferFields?: boolean;
    /** The time to judge expiry against; defaults to now. */
    now?: number;
  } = {},
): ScannedPairingOffer | null {
  const compact = value.startsWith(COMPACT_PAYLOAD_PREFIX);
  if (!compact && !value.startsWith(PAYLOAD_PREFIX)) return null;
  try {
    const payload = (
      compact
        ? readCompactPayload(value)
        : JSON.parse(decodeBase64Url(value.slice(PAYLOAD_PREFIX.length)))
    ) as Partial<ScannedPairingOffer> | null;
    if (!payload) return null;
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
