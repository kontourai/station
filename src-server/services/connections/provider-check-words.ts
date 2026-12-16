/**
 * What a provider check or saved receipt may say about a failure.
 *
 * The check is the operator's own request, but the text of a failure is a
 * stranger's: a transport error carries the host it tried, a file path, a token
 * the library added. Redacting the values Station knows (the key, the address)
 * cannot remove the ones it does not, so the answer never carries text taken
 * from a failure. It carries a sentence chosen by the failure's kind, read off
 * its own fields (its class, its HTTP status, its error code and its causes'
 * codes), and every sentence is written here, once, and reviewed. A failure
 * that carries none of those gets the generic sentence.
 *
 * Nothing here reads an error's message. The only text it passes on is a
 * string that is, whole, one of the fixed sentences a refused destination
 * uses, which adds nothing a reader could not already have.
 */
import {
  ModelCatalogShapeError,
  providerHttpErrorStatus,
} from '../../providers/registries/catalog-http.js';
import {
  fixedDestinationWords,
  ProviderCheckDestinationError,
} from './provider-check-destination.js';

/** Said when a failure carries nothing Station can name. */
const UNKNOWN_WORDS = 'Check the address and the key, then try again.';

const DNS_WORDS =
  'The address could not be found. Check the host name in the address.';
const REFUSED_CONNECTION_WORDS =
  'Nothing at that address accepted the connection. Check the address and port.';
const CONNECTION_LOST_WORDS =
  'The connection closed before the provider answered. Try again.';
const TIMEOUT_WORDS = 'The provider did not answer in time. Try again.';
const TLS_WORDS =
  'The secure connection could not be set up. Check the address.';
const INVALID_RESPONSE_WORDS =
  'The provider answered, but not in a form Station could read. Check that the address is its API address.';

/** The catalogue answered with no models, or had no route to ask. */
export const CATALOG_EMPTY_WORDS =
  'The provider answered with an empty model catalog.';
export const CATALOG_ABSENT_WORDS = 'This provider offers no model catalog.';

/** A named model the endpoint does not have. */
export const MODEL_NOT_FOUND_WORDS =
  "The provider has no model by that name. Check the provider's default model, then check again.";

/** The test message was not sent, or was not answered. */
export const NO_MODEL_WORDS =
  'Set a default model on this connection — its "Default model" field — so Station can verify chat directly.';
export const CHAT_TIMED_OUT_WORDS =
  'The chat check timed out before the provider answered.';
export const CHAT_NO_RESPONSE_WORDS =
  'The chat check produced no response to judge.';

/** Said when a provider already flattened its refusal to a kind and text. */
const PROVIDER_REFUSED_WORDS = 'The provider refused these settings.';

type Request = 'catalog' | 'chat';

/** The sentence for an HTTP status, by its class. */
function statusWords(status: number, request: Request): string {
  if (status === 401 || status === 403) {
    return 'The provider did not accept the key.';
  }
  if (
    request === 'catalog' &&
    (status === 404 || status === 405 || status === 501)
  ) {
    // No route to list models is not a broken connection; chat may still work.
    return CATALOG_ABSENT_WORDS;
  }
  if (status === 404) return MODEL_NOT_FOUND_WORDS;
  if (status === 429) {
    return 'The provider is limiting requests right now. Wait a minute, then try again.';
  }
  if (status >= 500 && status <= 599) {
    return 'The provider had a problem on its side. Try again later.';
  }
  return 'The provider gave an unexpected answer. Check the address.';
}

const DNS_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'EAI_NONAME',
  'EAI_NODATA',
]);
const REFUSED_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);
const LOST_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);
const TIMEOUT_CODES: ReadonlySet<string> = new Set([
  'ETIMEDOUT',
  'ECONNABORTED',
  'ABORT_ERR',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);
const TLS_CODES: ReadonlySet<string> = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REVOKED',
  'HOSTNAME_MISMATCH',
  'EPROTO',
]);

function wordsForCode(code: string): string | undefined {
  if (DNS_CODES.has(code)) return DNS_WORDS;
  if (REFUSED_CODES.has(code)) return REFUSED_CONNECTION_WORDS;
  if (LOST_CODES.has(code)) return CONNECTION_LOST_WORDS;
  if (TIMEOUT_CODES.has(code)) return TIMEOUT_WORDS;
  if (TLS_CODES.has(code) || code.startsWith('ERR_TLS_')) return TLS_WORDS;
  return undefined;
}

/** How far down an error's `cause` chain a status or code is looked for. */
const CAUSE_DEPTH = 5;

/** The error and what caused it, nearest first, bounded. */
function causeChain(error: unknown): object[] {
  const chain: object[] = [];
  let current: unknown = error;
  while (current && typeof current === 'object' && chain.length < CAUSE_DEPTH) {
    chain.push(current);
    // ai-sdk wraps a failed retry; the failure that mattered is `lastError`.
    const next =
      (current as { cause?: unknown }).cause ??
      (current as { lastError?: unknown }).lastError;
    current = next;
  }
  return chain;
}

/**
 * The sentence for a failure thrown while the check made a request. A refused
 * destination keeps its own fixed sentence.
 */
export function providerCheckFailureWords(
  error: unknown,
  request: Request,
): string {
  const chain = causeChain(error);
  for (const link of chain) {
    if (link instanceof ProviderCheckDestinationError) {
      return link.publicMessage;
    }
  }
  for (const link of chain) {
    const status = providerHttpErrorStatus(link);
    if (status !== undefined) return statusWords(status, request);
    if (link instanceof ModelCatalogShapeError) return INVALID_RESPONSE_WORDS;
  }
  for (const link of chain) {
    const code = (link as { code?: unknown }).code;
    const byCode = typeof code === 'string' ? wordsForCode(code) : undefined;
    if (byCode) return byCode;
    const name = (link as { name?: unknown }).name;
    if (name === 'TimeoutError' || name === 'AbortError') return TIMEOUT_WORDS;
  }
  return UNKNOWN_WORDS;
}

/**
 * The sentence for a failed chat turn that arrived as a stream chunk, which
 * keeps only the HTTP status and the text. The text is never said; it is read
 * only to recognise, whole, a refused destination's fixed sentence.
 */
export function providerCheckChatChunkWords(
  status: number | undefined,
  text: string | undefined,
): string {
  const destination =
    text === undefined ? undefined : fixedDestinationWords(text);
  if (destination) return destination;
  return status === undefined ? UNKNOWN_WORDS : statusWords(status, 'chat');
}

/**
 * The sentence for a catalogue a provider's adapter already flattened to a kind
 * and a text: the kind is said, the text only if it is, whole, a refused
 * destination's fixed sentence.
 */
export function providerCheckFlattenedCatalogWords(
  reasonKind: 'refused' | 'no-catalog' | 'unreachable' | undefined,
  reason: string | undefined,
): string {
  const destination =
    reason === undefined ? undefined : fixedDestinationWords(reason);
  if (destination) return destination;
  if (reasonKind === 'refused') return PROVIDER_REFUSED_WORDS;
  if (reasonKind === 'no-catalog') return CATALOG_ABSENT_WORDS;
  return UNKNOWN_WORDS;
}
