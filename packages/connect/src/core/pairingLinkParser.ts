import {
  COMPACT_PAYLOAD_PREFIX,
  decodeDevicePairingPayload,
  encodeDevicePairingPayload,
} from './devicePairing';
import {
  devPairingDeepLinkScheme,
  RELEASE_PAIRING_DEEP_LINK_SCHEMES,
} from './pairingDeepLinkChannels.generated';

/** The client build selected by a pairing link, never the Station backend. */
export type PairingDeepLinkChannel = 'stable' | 'nightly' | 'dev';

export const PAIRING_DEEP_LINK_VERSION = '1';
/** The link a QR code holds: its scheme names the app, `code` the offer. */
export const COMPACT_PAIRING_LINK_VERSION = '2';
export const PAIRING_LINK_REMEDY =
  'Create a current pairing link for the intended Station channel. If that app is not installed, install it or select another channel; otherwise paste the raw pairing payload into Join.';

function pairingLinkError(message: string): PairingDeepLinkParseResult {
  return { status: 'error', message: `${message} ${PAIRING_LINK_REMEDY}` };
}

export function pairingDeepLinkScheme(
  channel: PairingDeepLinkChannel,
  devScheme?: string,
): string | null {
  if (channel === 'dev') return devScheme ?? null;
  return Object.hasOwn(RELEASE_PAIRING_DEEP_LINK_SCHEMES, channel)
    ? RELEASE_PAIRING_DEEP_LINK_SCHEMES[channel]
    : null;
}

export { devPairingDeepLinkScheme };

export type PairingDeepLinkParseResult =
  | { status: 'ok'; payload: string }
  | { status: 'error'; message: string };

/**
 * Total, side-effect-free admission for the native URL association. The
 * payload's environment identity is deliberately not related to the client
 * channel: any current channel may pair with any valid Station backend.
 */
export function parsePairingDeepLink(
  url: string,
  expected: {
    clientChannel: PairingDeepLinkChannel;
    devScheme?: string;
  },
): PairingDeepLinkParseResult {
  try {
    const parsed = new URL(url);
    const scheme = pairingDeepLinkScheme(
      expected.clientChannel,
      expected.devScheme,
    );
    if (
      !scheme ||
      parsed.protocol !== `${scheme}:` ||
      !isPairLinkShape(parsed)
    ) {
      return pairingLinkError('This is not a current Station pairing link.');
    }
    const fields = pairLinkFields(parsed);
    if (!fields) {
      return pairingLinkError('This Station pairing link is malformed.');
    }
    if (
      !isReadablePairLinkVersion(fields.linkVersion) ||
      (fields.clientChannel ?? expected.clientChannel) !==
        expected.clientChannel
    ) {
      return pairingLinkError(
        'This pairing link is for a different or unsupported Station app.',
      );
    }
    if (
      !decodeDevicePairingPayload(fields.payload, {
        requireCanonicalOfferFields: true,
      })
    ) {
      return pairingLinkError(
        'This Station pairing offer is invalid, expired, or contains unsupported data.',
      );
    }
    return { status: 'ok', payload: fields.payload };
  } catch {
    return pairingLinkError('This Station pairing link is malformed.');
  }
}

/** `<scheme>://pair` and nothing else: no path, credentials, port or fragment. */
export function isPairLinkShape(parsed: URL): boolean {
  return (
    parsed.hostname === 'pair' &&
    parsed.pathname === '' &&
    !parsed.username &&
    !parsed.password &&
    !parsed.port &&
    !parsed.hash
  );
}

export function isReadablePairLinkVersion(version: string): boolean {
  return (
    version === PAIRING_DEEP_LINK_VERSION ||
    version === COMPACT_PAIRING_LINK_VERSION
  );
}

/** Exactly one each of its version's link fields, and no others. */
export function pairLinkFields(
  parsed: URL,
): { linkVersion: string; clientChannel?: string; payload: string } | null {
  const compact =
    parsed.searchParams.get('linkVersion') === COMPACT_PAIRING_LINK_VERSION;
  const allowed = compact
    ? ['linkVersion', 'code']
    : ['linkVersion', 'clientChannel', 'payload'];
  const keys = [...parsed.searchParams.keys()];
  if (
    keys.length !== allowed.length ||
    keys.some((key) => !allowed.includes(key)) ||
    allowed.some((key) => parsed.searchParams.getAll(key).length !== 1)
  ) {
    return null;
  }
  if (compact)
    return {
      linkVersion: COMPACT_PAIRING_LINK_VERSION,
      payload: `${COMPACT_PAYLOAD_PREFIX}${parsed.searchParams.get('code')}`,
    };
  return {
    linkVersion: parsed.searchParams.get('linkVersion') ?? '',
    clientChannel: parsed.searchParams.get('clientChannel') ?? '',
    payload: parsed.searchParams.get('payload') ?? '',
  };
}

export function parseBrowserPairingLink(
  url: string,
): PairingDeepLinkParseResult | undefined {
  try {
    const parsed = new URL(url);
    const hash = new URLSearchParams(parsed.hash.slice(1));
    if (!hash.has('station-pairing')) return undefined;
    const payload = hash.get('station-pairing');
    const offer = payload
      ? decodeDevicePairingPayload(payload, {
          requireCanonicalOfferFields: true,
        })
      : null;
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password ||
      hash.getAll('station-pairing').length !== 1 ||
      !offer
    ) {
      return pairingLinkError(
        'This Station pairing offer is invalid or expired.',
      );
    }
    // The browser UI proxies this Station's API; a separate API origin would
    // fail browser pairing provenance and could not install its session cookie.
    return {
      status: 'ok',
      payload: encodeDevicePairingPayload({
        ...offer,
        endpoint: parsed.origin,
      }),
    };
  } catch {
    return pairingLinkError('This Station pairing link is malformed.');
  }
}
