import {
  COMPACT_PAYLOAD_PREFIX,
  decodeDevicePairingPayload,
  pageOrigin,
} from './devicePairing';
import {
  COMPACT_PAIRING_LINK_VERSION,
  isPairLinkShape,
  isReadablePairLinkVersion,
  PAIRING_DEEP_LINK_VERSION,
  type PairingDeepLinkChannel,
  pairingDeepLinkScheme,
  pairLinkFields,
  parseBrowserPairingLink,
} from './pairingLinkParser';

// Home handles incoming invitations. Creating, scanning and pasting codes
// belong to the pairing screens, which share the same link format.
export {
  devPairingDeepLinkScheme,
  PAIRING_DEEP_LINK_VERSION,
  PAIRING_LINK_REMEDY,
  type PairingDeepLinkChannel,
  type PairingDeepLinkParseResult,
  pairingDeepLinkScheme,
  parseBrowserPairingLink,
  parsePairingDeepLink,
} from './pairingLinkParser';

export function encodePairingDeepLink(input: {
  payload: string;
  clientChannel: PairingDeepLinkChannel;
  /** Required only for a worktree-scoped development shell. */
  devScheme?: string;
}): string {
  const scheme = pairingDeepLinkScheme(input.clientChannel, input.devScheme);
  if (!scheme) {
    throw new Error('A development pairing link requires its native scheme.');
  }
  // The scheme already names the app, and every character makes a QR denser.
  if (input.payload.startsWith(COMPACT_PAYLOAD_PREFIX))
    return `${scheme}://pair?${new URLSearchParams([
      ['linkVersion', COMPACT_PAIRING_LINK_VERSION],
      ['code', input.payload.slice(COMPACT_PAYLOAD_PREFIX.length)],
    ])}`;
  const params = new URLSearchParams([
    ['linkVersion', PAIRING_DEEP_LINK_VERSION],
    ['clientChannel', input.clientChannel],
    ['payload', input.payload],
  ]);
  return `${scheme}://pair?${params}`;
}

/** A browser invitation keeps the one-time proof out of HTTP request URLs. */
export function encodeBrowserPairingLink(input: {
  payload: string;
  browserUrl: string;
}): string {
  const url = new URL(input.browserUrl);
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password
  ) {
    throw new Error('Use an HTTP or HTTPS Station browser address.');
  }
  url.pathname = '/';
  url.search = '';
  url.hash = new URLSearchParams([
    ['station-pairing', input.payload],
  ]).toString();
  return url.toString();
}

/** What a scanned or pasted value turned out to be. */
export type PairingCodeReading =
  /** A usable offer, as the raw `station-pairing:v1:` payload. */
  | { status: 'ok'; payload: string }
  /** Recognisably a Station pairing code that this app cannot use. */
  | { status: 'unusable'; message: string }
  /** Not a Station pairing code at all. */
  | { status: 'unrecognized' };

const PAIRING_CODE_EXPIRED_MESSAGE =
  'This pairing code expired. Make a new one on the Station.';
const PAIRING_CODE_UNUSABLE_MESSAGE =
  'This pairing code can’t be used. Make a new one on the Station.';
const PAIRING_CODE_ADDRESS_MESSAGE =
  'This pairing link’s address can’t be used here. Scan the code shown on the Station.';
const PAIRING_CODE_NEWER_APP_MESSAGE =
  'This pairing code needs a newer Station app. Update Station, then try again.';
export const PAIRING_CODE_UNRECOGNIZED_MESSAGE =
  'This isn’t a Station pairing code.';

const PAIRING_PAYLOAD_PREFIX = 'station-pairing:';
const CURRENT_PAIRING_PAYLOAD_PREFIX = 'station-pairing:v1:';
/** Every app link a Station host renders: `station-stable`, `station-nightly`, `station-dev-…`. */
const STATION_APP_LINK_PROTOCOL = /^station-[a-z0-9-]+:$/;

/**
 * Reads anything a Station host shows or copies for pairing, as one raw
 * payload: the raw `station-pairing:v1:` payload, the app link the host's QR
 * shows by default (`station-<channel>://pair?…`), or the browser pairing link
 * (`https://…/#station-pairing=…`).
 *
 * An app link's channel is not checked here. The channel only tells the
 * phone's operating system which installed app to open; once a person scans
 * or pastes the link inside a Station app, that app is the one pairing, and
 * the payload is channel-independent (any channel may pair with any Station).
 * The OS association in `usePairingDeepLink` still uses
 * {@link parsePairingDeepLink}, which does check the channel. A newer link
 * version is refused with its own message, since its fields may mean
 * something this app cannot read.
 *
 * A browser link names two addresses: the browser page it opens and, inside
 * its offer, the Station's endpoint. Only a page on that same browser address
 * pairs through it, as `usePairingDeepLink` does when the link is opened:
 * that address serves the Station's API to that page. Read anywhere else (the
 * app, another browser, another computer), the browser address may be the
 * host's own `localhost`, so the offer's own endpoint is kept.
 *
 * `ok` is returned only for a payload the callers' decoder accepts, so a
 * scanner never stops on a code that is then refused.
 */
export function readPairingCode(value: string): PairingCodeReading {
  const text = value.trim();
  if (text.startsWith(PAIRING_PAYLOAD_PREFIX)) {
    return text.startsWith(CURRENT_PAIRING_PAYLOAD_PREFIX) ||
      text.startsWith(COMPACT_PAYLOAD_PREFIX)
      ? readPayload(text, false)
      : { status: 'unusable', message: PAIRING_CODE_NEWER_APP_MESSAGE };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { status: 'unrecognized' };
  }
  if (STATION_APP_LINK_PROTOCOL.test(parsed.protocol)) {
    if (parsed.hostname !== 'pair') return { status: 'unrecognized' };
    // The version first: a newer link may have other fields.
    const version = parsed.searchParams.get('linkVersion');
    if (version && !isReadablePairLinkVersion(version)) {
      return { status: 'unusable', message: PAIRING_CODE_NEWER_APP_MESSAGE };
    }
    const fields = isPairLinkShape(parsed) ? pairLinkFields(parsed) : null;
    if (!fields) {
      return { status: 'unusable', message: PAIRING_CODE_UNUSABLE_MESSAGE };
    }
    return readPayload(fields.payload, true);
  }
  const browserLink = parseBrowserPairingLink(text);
  if (!browserLink) return { status: 'unrecognized' };
  const hashPayload = new URLSearchParams(parsed.hash.slice(1)).get(
    'station-pairing',
  );
  if (browserLink.status === 'ok' && hashPayload) {
    const payload =
      parsed.origin === pageOrigin() ? browserLink.payload : hashPayload;
    return decodeDevicePairingPayload(payload)
      ? { status: 'ok', payload }
      : { status: 'unusable', message: PAIRING_CODE_ADDRESS_MESSAGE };
  }
  return {
    status: 'unusable',
    message:
      hashPayload && isExpiredPayload(hashPayload, true)
        ? PAIRING_CODE_EXPIRED_MESSAGE
        : PAIRING_CODE_UNUSABLE_MESSAGE,
  };
}

/**
 * True when the value is a well-formed pairing payload whose only fault is
 * that its offer has run out, so a reader can say "expired" rather than
 * "can't be used".
 */
function isExpiredPayload(
  value: string,
  requireCanonicalOfferFields: boolean,
): boolean {
  return (
    !decodeDevicePairingPayload(value, { requireCanonicalOfferFields }) &&
    decodeDevicePairingPayload(value, {
      requireCanonicalOfferFields,
      now: Number.NEGATIVE_INFINITY,
    }) !== null
  );
}

function readPayload(
  payload: string,
  requireCanonicalOfferFields: boolean,
): PairingCodeReading {
  if (decodeDevicePairingPayload(payload, { requireCanonicalOfferFields })) {
    return { status: 'ok', payload };
  }
  return {
    status: 'unusable',
    message: isExpiredPayload(payload, requireCanonicalOfferFields)
      ? PAIRING_CODE_EXPIRED_MESSAGE
      : PAIRING_CODE_UNUSABLE_MESSAGE,
  };
}
