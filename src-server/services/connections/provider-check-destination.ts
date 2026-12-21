/**
 * Where a provider check may send a key.
 *
 * A check posts the key a person typed to the address they typed, before
 * anything is saved. That is what a provider needs, and it is also a request
 * the server makes on a caller's behalf, so the address is held to one policy:
 *
 * - Only `http` and `https` addresses.
 * - Never link-local (`169.254.0.0/16`, `fe80::/10`) or a cloud metadata
 *   service. Those answer to anything on the machine's own network and hand out
 *   the host's credentials.
 * - Loopback and private LAN addresses stay allowed: a local or LAN Ollama and a
 *   self-hosted gateway are real providers. The check route is the operator's
 *   alone, which is what makes that acceptable.
 * - A redirect is never followed. A provider that moves its API answers with a
 *   new address the person can type; following it would send the key somewhere
 *   nobody chose.
 *
 * A host name is resolved before the request, and refused when any address it
 * names is blocked. The connection then opens to exactly the addresses that
 * lookup approved, never to a second answer for the same name, so a name that
 * changes between the check and the connect cannot reach a refused address
 * (DNS rebinding, #5891). When the policy lookup could not resolve the name,
 * the connection's own lookup is held to the same policy.
 */
import { lookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { raceWithSignal } from '../../utils/bounded-async.js';

type ProviderCheckDestinationReason =
  | 'unreadable-address'
  | 'unsupported-scheme'
  | 'blocked-destination'
  | 'redirect';

/**
 * The only sentences a refused destination ever puts in an answer. Fixed and
 * reviewed: a route returns one of these by its reason, never the exception's
 * own message.
 */
const PUBLIC_WORDS: Readonly<Record<ProviderCheckDestinationReason, string>> =
  Object.freeze({
    'unreadable-address':
      'Station could not read that address. Check that it starts with http:// or https://.',
    'unsupported-scheme': 'Station checks only http:// and https:// addresses.',
    'blocked-destination':
      'Station does not check a provider at a link-local or cloud metadata address.',
    redirect:
      'That address redirected somewhere else. Station does not follow a redirect when it checks a key, so enter the address it redirects to.',
  });

/**
 * The text itself when it is, whole, one of the fixed sentences above. A
 * provider adapter that flattened a refused destination to its message lets a
 * caller recognise it without trusting any other text.
 */
export function fixedDestinationWords(text: string): string | undefined {
  return Object.values(PUBLIC_WORDS).find((words) => words === text);
}

/** A destination the check refuses, with a fixed sentence safe to show the person. */
export class ProviderCheckDestinationError extends Error {
  readonly reason: ProviderCheckDestinationReason;
  constructor(reason: ProviderCheckDestinationReason) {
    super(PUBLIC_WORDS[reason]);
    this.name = 'ProviderCheckDestinationError';
    this.reason = reason;
  }

  /** The fixed sentence for this refusal: the one text a route may send. */
  get publicMessage(): string {
    return PUBLIC_WORDS[this.reason];
  }
}

const BLOCKED_ADDRESSES = new BlockList();
BLOCKED_ADDRESSES.addSubnet('169.254.0.0', 16, 'ipv4');
BLOCKED_ADDRESSES.addSubnet('fe80::', 10, 'ipv6');
// Metadata services that do not sit in link-local space.
BLOCKED_ADDRESSES.addAddress('100.100.100.200', 'ipv4');
BLOCKED_ADDRESSES.addAddress('fd00:ec2::254', 'ipv6');

const BLOCKED_HOSTS: ReadonlySet<string> = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
  'metadata.azure.internal',
]);

function addressIsBlocked(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return BLOCKED_ADDRESSES.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

type Resolve = (host: string) => Promise<string[]>;

const resolveAll: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map(
    (entry) => entry.address,
  );

/** `[::1]` arrives with its brackets; a trailing dot names the same host. */
function normalizedHost(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
}

/**
 * Refuse an address the check must not send a key to. Resolves with nothing
 * when the address is allowed; throws {@link ProviderCheckDestinationError}.
 */
export async function assertProviderCheckDestination(
  address: string,
  resolve: Resolve = resolveAll,
  signal?: AbortSignal,
): Promise<void> {
  await approveProviderCheckDestination(address, resolve, signal);
}

/**
 * The policy check itself. Answers the resolved addresses it approved for a
 * host name, or `undefined` for an address literal or a name it could not
 * resolve.
 */
async function approveProviderCheckDestination(
  address: string,
  resolve: Resolve,
  signal: AbortSignal | undefined,
): Promise<readonly string[] | undefined> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ProviderCheckDestinationError('unreadable-address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProviderCheckDestinationError('unsupported-scheme');
  }
  const host = normalizedHost(url.hostname);
  if (BLOCKED_HOSTS.has(host) || addressIsBlocked(host)) {
    throw new ProviderCheckDestinationError('blocked-destination');
  }
  if (isIP(host) !== 0) return undefined;
  let resolved: string[];
  try {
    // A resolver that never answers must not outlast the caller's deadline.
    resolved = await raceWithSignal(resolve(host), signal);
  } catch (error) {
    // The caller's own deadline is not "the provider did not resolve": it ends
    // the request the way an aborted request ends.
    if (signal?.aborted) throw error;
    // Not resolving is the provider being unreachable, which the check reports
    // itself; it is not a reason to refuse here. The connection's own lookup
    // is still held to the policy (see `boundLookup`).
    return undefined;
  }
  if (resolved.some(addressIsBlocked)) {
    throw new ProviderCheckDestinationError('blocked-destination');
  }
  const usable = resolved.filter((entry) => isIP(entry) !== 0);
  return usable.length > 0 ? usable : undefined;
}

/**
 * The connection's name lookup: the addresses the policy approved for this
 * request, never a fresh answer. With nothing approved (the policy lookup did
 * not resolve), it resolves now and refuses a blocked answer the same way.
 */
function boundLookup(
  approved: readonly string[] | undefined,
  resolve: Resolve,
): LookupFunction {
  return (hostname, options, callback) => {
    void (async () => {
      let addresses = approved;
      if (!addresses) {
        addresses = (await resolve(normalizedHost(hostname))).filter(
          (entry) => isIP(entry) !== 0,
        );
        if (addresses.some(addressIsBlocked)) {
          throw new ProviderCheckDestinationError('blocked-destination');
        }
      }
      const entries = addresses
        .map((address) => ({ address, family: isIP(address) }))
        .filter(({ family }) =>
          options.family !== 4 && options.family !== 6
            ? true
            : family === options.family,
        );
      const [first] = entries;
      if (!first) {
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
          code: 'ENOTFOUND',
        });
      }
      if (options.all) callback(null, entries);
      else callback(null, first.address, first.family);
    })().catch((error: NodeJS.ErrnoException) => callback(error, '', 0));
  };
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/** Statuses whose response carries no body, which `Response` refuses one for. */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

function responseHeaders(message: IncomingMessage): Headers {
  const headers = new Headers();
  const raw = message.rawHeaders;
  for (let index = 0; index + 1 < raw.length; index += 2) {
    try {
      headers.append(raw[index] as string, raw[index + 1] as string);
    } catch {
      // A header `Headers` cannot hold is one no provider client reads.
    }
  }
  return headers;
}

/**
 * One request over `node:http`/`node:https` whose connection resolves its host
 * only through `lookup`. The URL keeps the typed host name, so the `Host`
 * header and the TLS server name (and certificate check) stay the name the
 * person typed while the socket goes to the approved address. No connection
 * is pooled: a socket is never reused for a later request's approval.
 *
 * It answers as `fetch` does where the provider clients look: a `Response`
 * whose body streams, a network failure as `TypeError('fetch failed')` with
 * the system error as its cause, and an abort rejecting with the signal's
 * reason: the request before its headers arrive, the body read after. A
 * redirect is returned, never followed.
 */
async function boundRequest(
  input: Parameters<typeof fetch>[0],
  init: RequestInit | undefined,
  boundLookupFn: LookupFunction,
): Promise<Response> {
  const prepared = new Request(input, init);
  const url = new URL(prepared.url);
  const signal = init?.signal ?? undefined;
  signal?.throwIfAborted();
  const body =
    prepared.body === null
      ? undefined
      : Buffer.from(await prepared.arrayBuffer());
  const headers: Record<string, string> = {};
  prepared.headers.forEach((value, name) => {
    headers[name] = value;
  });
  // The body is read as sent: no transfer decoding stands between the
  // provider and its client, so ask for none.
  headers['accept-encoding'] = 'identity';
  if (body !== undefined) headers['content-length'] = String(body.length);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const secure = url.protocol === 'https:';
  // The body read above may have outlasted the caller's deadline.
  signal?.throwIfAborted();
  return new Promise<Response>((resolveResponse, reject) => {
    const fail = (error: unknown) =>
      reject(
        signal?.aborted
          ? signal.reason
          : new TypeError('fetch failed', { cause: error }),
      );
    // The signal is held here rather than handed to `request`, so an abort
    // after the headers ends the body with the signal's reason, as `fetch`
    // does, not with the socket's reset.
    let incoming: IncomingMessage | undefined;
    const onAbort = () => {
      const reason = signal?.reason;
      incoming?.destroy(reason);
      outgoing.destroy(reason);
    };
    const release = () => signal?.removeEventListener('abort', onAbort);
    const outgoing = (secure ? httpsRequest : httpRequest)(
      {
        protocol: url.protocol,
        hostname: host,
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: prepared.method,
        headers,
        lookup: boundLookupFn,
        agent: false,
        ...(secure && isIP(host) === 0 ? { servername: host } : {}),
      },
      (message) => {
        incoming = message;
        message.once('close', release);
        const status = message.statusCode ?? 0;
        if (status < 200 || status > 599) {
          message.destroy();
          fail(new Error(`unexpected HTTP status ${status}`));
          return;
        }
        const nullBody =
          NULL_BODY_STATUSES.has(status) || prepared.method === 'HEAD';
        if (nullBody) message.resume();
        resolveResponse(
          new Response(
            nullBody
              ? null
              : (Readable.toWeb(message) as ReadableStream<Uint8Array>),
            {
              status,
              statusText: message.statusMessage ?? '',
              headers: responseHeaders(message),
            },
          ),
        );
      },
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    outgoing.on('error', (error) => {
      if (!incoming) release();
      fail(error);
    });
    outgoing.end(body);
  });
}

/**
 * A `fetch` that holds every request a check makes to the destination policy
 * and refuses to follow a redirect. Handed to the provider adapters in place of
 * the global one, so the catalogue request and the test message both pass
 * through it. Each request's connection is bound to the addresses its policy
 * check approved (see `boundRequest`).
 *
 * `transport` replaces that bound request; only tests pass one, to observe or
 * fake what the policy lets through.
 */
export function createProviderCheckFetch(
  resolve: Resolve = resolveAll,
  transport?: typeof fetch,
): typeof fetch {
  return async (input, init) => {
    const target =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const approved = await approveProviderCheckDestination(
      target,
      resolve,
      init?.signal ?? undefined,
    );
    let response: Response;
    try {
      response = transport
        ? await transport(input, { ...init, redirect: 'manual' })
        : await boundRequest(input, init, boundLookup(approved, resolve));
    } catch (error) {
      // A refusal from the connection's own lookup arrives as the cause of
      // the generic network failure; it keeps its fixed sentence.
      if (
        error instanceof Error &&
        error.cause instanceof ProviderCheckDestinationError
      ) {
        throw error.cause;
      }
      throw error;
    }
    if (
      REDIRECT_STATUSES.has(response.status) ||
      response.type === 'opaqueredirect'
    ) {
      await response.body?.cancel().catch(() => undefined);
      throw new ProviderCheckDestinationError('redirect');
    }
    return response;
  };
}
