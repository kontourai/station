import {
  decodeDevicePairingPayload,
  encodeDevicePairingPayload,
  pageOrigin,
} from './devicePairing';
import {
  devPairingDeepLinkScheme,
  RELEASE_PAIRING_DEEP_LINK_SCHEMES,
} from './pairingDeepLinkChannels.generated';

/** The client build selected by a pairing link, never the Station backend. */
export type PairingDeepLinkChannel = 'stable' | 'nightly' | 'dev';

export const PAIRING_DEEP_LINK_VERSION = '1';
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
  const params = new URLSearchParams([
    ['linkVersion', PAIRING_DEEP_LINK_VERSION],
    ['clientChannel', input.clientChannel],
    ['payload', input.payload],
  ]);
  return `${scheme}://pair?${params}`;
}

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
      fields.linkVersion !== PAIRING_DEEP_LINK_VERSION ||
      fields.clientChannel !== expected.clientChannel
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
function isPairLinkShape(parsed: URL): boolean {
  return (
    parsed.hostname === 'pair' &&
    parsed.pathname === '' &&
    !parsed.username &&
    !parsed.password &&
    !parsed.port &&
    !parsed.hash
  );
}

/** Exactly one each of the three link fields, and no others. */
function pairLinkFields(
  parsed: URL,
): { linkVersion: string; clientChannel: string; payload: string } | null {
  const allowed = ['linkVersion', 'clientChannel', 'payload'];
  const keys = [...parsed.searchParams.keys()];
  if (
    keys.length !== allowed.length ||
    keys.some((key) => !allowed.includes(key)) ||
    allowed.some((key) => parsed.searchParams.getAll(key).length !== 1)
  ) {
    return null;
  }
  return {
    linkVersion: parsed.searchParams.get('linkVersion') ?? '',
    clientChannel: parsed.searchParams.get('clientChannel') ?? '',
    payload: parsed.searchParams.get('payload') ?? '',
  };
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
    return text.startsWith(CURRENT_PAIRING_PAYLOAD_PREFIX)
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
    const fields = isPairLinkShape(parsed) ? pairLinkFields(parsed) : null;
    if (!fields) {
      return { status: 'unusable', message: PAIRING_CODE_UNUSABLE_MESSAGE };
    }
    if (fields.linkVersion !== PAIRING_DEEP_LINK_VERSION) {
      return { status: 'unusable', message: PAIRING_CODE_NEWER_APP_MESSAGE };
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
