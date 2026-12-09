import {
  classifyStationHandshakeAnswer,
  PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH,
  PUBLIC_STATION_HANDSHAKE_PATH,
} from '@kontourai/station-contracts/environment-security';
import { pageOrigin } from './devicePairing';

// Its own module so it loads with the pairing panel, the one caller, rather
// than with the app's first paint.

/** What asking a Station whether it accepts this page's address came back with. */
export type PairingAddressCheck =
  /** The Station answered and takes a code from this page's address. */
  | { state: 'accepted' }
  /** The Station answered and does not list this page's address. */
  | { state: 'blocked' }
  /**
   * No Station answer a page can read: the Station is off or out of reach, or
   * what answered at this address is not a Station.
   */
  | { state: 'unreachable' }
  /**
   * A Station that predates the check: it has no such route, or it refuses
   * the route (with a response a browser may hide) while its public handshake
   * still answers. Nothing is known, so nothing is refused.
   */
  | { state: 'unchecked' };

const ADDRESS_CHECK_TIMEOUT_MS = 6_000;
const ADDRESS_CHECK_MAX_BYTES = 1_024;
/** A handshake carries capability flags; it is still a small document. */
const HANDSHAKE_CHECK_MAX_BYTES = 32_768;

/**
 * Asks a Station whether it takes a code from this page's address, before a
 * code is spent on it. It is a bare cross-origin `GET` with no credentials
 * and no body, which starts nothing on the Station: a code, an offer or a
 * request is never created or used by asking. The answer is one boolean: the
 * Station names itself to no page it has not accepted, so there is no name to
 * show. A page on the Station's own address is accepted without asking.
 *
 * A Station built before the check refuses the route through its scope gate
 * (`403` with no CORS headers, which a browser turns into a thrown fetch), so
 * a failed read falls back to the public handshake every Station answers. A
 * Station handshake there means an older Station: `unchecked`, so Connect is
 * allowed and the Station itself decides. Anything else unreadable is
 * `unreachable`; nothing that fails is ever `accepted`.
 */
export async function checkPairingAddress(
  endpoint: string,
  signal?: AbortSignal,
): Promise<PairingAddressCheck> {
  let url: URL;
  try {
    url = new URL(PUBLIC_DEVICE_PAIRING_ADDRESS_STATUS_PATH, endpoint);
  } catch {
    return { state: 'unreachable' };
  }
  if (url.origin === pageOrigin()) return { state: 'accepted' };
  // One deadline for the whole check, the fallback read included: a Station
  // that never answered the first read does not get a second wait.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ADDRESS_CHECK_TIMEOUT_MS);
  const abortFromCaller = () => abort.abort();
  if (signal?.aborted) abort.abort();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  const read = (target: URL) =>
    fetch(target, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: abort.signal,
    });
  try {
    let response: Response | undefined;
    try {
      response = await read(url);
    } catch {
      // Out of time or cancelled: nothing more to ask.
      if (abort.signal.aborted) return { state: 'unreachable' };
      // Otherwise possibly an older Station's refusal the browser hid.
    }
    // A Station that has no such route: nothing to learn from it.
    if (response?.status === 404 || response?.status === 405)
      return { state: 'unchecked' };
    if (!response?.ok) {
      return (await answersStationHandshake(
        new URL(PUBLIC_STATION_HANDSHAKE_PATH, url),
        read,
      ))
        ? { state: 'unchecked' }
        : { state: 'unreachable' };
    }
    const text = await response.text();
    if (text.length > ADDRESS_CHECK_MAX_BYTES) return { state: 'unreachable' };
    const body = JSON.parse(text) as { accepts?: unknown } | null;
    if (body?.accepts === true) return { state: 'accepted' };
    return body?.accepts === false
      ? { state: 'blocked' }
      : { state: 'unreachable' };
  } catch {
    return { state: 'unreachable' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromCaller);
  }
}

/**
 * True only when the address answers the public Station handshake: a `200`
 * whose small JSON body carries the handshake schema version and an
 * environment id. Any failure is false.
 */
async function answersStationHandshake(
  handshake: URL,
  read: (target: URL) => Promise<Response>,
): Promise<boolean> {
  try {
    const response = await read(handshake);
    if (!response.ok) return false;
    const text = await response.text();
    if (text.length > HANDSHAKE_CHECK_MAX_BYTES) return false;
    return (
      classifyStationHandshakeAnswer({
        httpStatus: response.status,
        body: JSON.parse(text),
      }).status === 'online'
    );
  } catch {
    return false;
  }
}
