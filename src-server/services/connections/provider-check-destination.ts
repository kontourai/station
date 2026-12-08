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
 * names is blocked. The request then resolves it again, so this narrows
 * rebinding rather than closing it; the route being operator-only is the rest of
 * the answer.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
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

/**
 * Refuse an address the check must not send a key to. Resolves with nothing
 * when the address is allowed; throws {@link ProviderCheckDestinationError}.
 */
export async function assertProviderCheckDestination(
  address: string,
  resolve: Resolve = resolveAll,
  signal?: AbortSignal,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ProviderCheckDestinationError('unreadable-address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProviderCheckDestinationError('unsupported-scheme');
  }
  // `[::1]` arrives with its brackets; a trailing dot names the same host.
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (BLOCKED_HOSTS.has(host) || addressIsBlocked(host)) {
    throw new ProviderCheckDestinationError('blocked-destination');
  }
  if (isIP(host) !== 0) return;
  let resolved: string[];
  try {
    // A resolver that never answers must not outlast the caller's deadline.
    resolved = await raceWithSignal(resolve(host), signal);
  } catch (error) {
    // The caller's own deadline is not "the provider did not resolve": it ends
    // the request the way an aborted request ends.
    if (signal?.aborted) throw error;
    // Not resolving is the provider being unreachable, which the check reports
    // itself; it is not a reason to refuse here.
    return;
  }
  if (resolved.some(addressIsBlocked)) {
    throw new ProviderCheckDestinationError('blocked-destination');
  }
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
]);

/**
 * A `fetch` that holds every request a check makes to the destination policy
 * and refuses to follow a redirect. Handed to the provider adapters in place of
 * the global one, so the catalogue request and the test message both pass
 * through it.
 */
export function createProviderCheckFetch(
  resolve: Resolve = resolveAll,
  base: typeof fetch = (input, init) => fetch(input, init),
): typeof fetch {
  return async (input, init) => {
    const target =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    await assertProviderCheckDestination(
      target,
      resolve,
      init?.signal ?? undefined,
    );
    const response = await base(input, { ...init, redirect: 'manual' });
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
