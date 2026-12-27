import { createHash } from 'node:crypto';
import { withinDeadline } from '../utils/bounded-async.js';
import { RuntimeAuthFailureLimiter } from './runtime-request-security.js';

/** How many verified sessions are remembered at once, across everyone. */
const MAX_REMEMBERED_SESSIONS = 4_096;
/** How many are remembered for a single person: each has their own share. */
const MAX_SESSIONS_PER_PRINCIPAL = 16;
/** A verified session with no stated expiry is remembered for this long. */
const REMEMBER_MS = 15 * 60_000;
/** The longest a session is remembered, however far off its own expiry is. */
const MAX_REMEMBER_MS = 24 * 60 * 60_000;
/** A provider call that never settles gives its place back after this. */
const MAX_HOLD_MS = 60_000;
/**
 * Once an address is slowed, an invalid check keeps its place for this many
 * times as long as it took. That bounds the work an address can cause: a slow
 * provider gets few calls, and a fast one never builds a queue.
 */
const SLOWED_FACTOR = 4;
const MAX_SLOWED_MS = 1_000;

/**
 * The key an address shares its places and its slow-down with. People at one
 * network share it, so an IPv6 caller is grouped by its /64: a single network
 * hands out 2^64 addresses, and without this one caller could take a place
 * under each. An IPv4-mapped address reads as its IPv4. Anything that does not
 * parse keeps its own key, which only ever narrows the grouping.
 *
 * Private, link-local and loopback addresses keep their full address. There one
 * /64 holds unrelated devices: a whole tailnet, or everyone on a link. The cost
 * is that a device on such a network can choose several addresses.
 */
export function accountCheckNetworkKey(address: string): string {
  const bare = address
    .trim()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .split('%')[0]!;
  if (!bare.includes(':')) return bare;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bare);
  if (mapped) return mapped[1]!;
  const groups = expandIpv6(bare);
  if (!groups) return bare;
  const first = Number.parseInt(groups[0]!, 16);
  if (
    // fc00::/7 (Tailscale's fd7a:115c:a1e0::/48 is in it) and fe80::/10
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    groups.slice(0, 4).every((group) => group === '0')
  )
    return groups.join(':');
  // The /64 prefix, trailing zero hextets collapsed into `::` for one canonical
  // spelling (`fe80:0:0:0` → `fe80::/64`).
  const prefix = groups.slice(0, 4);
  while (prefix.length > 0 && prefix[prefix.length - 1] === '0') prefix.pop();
  return `${prefix.join(':')}::/64`;
}

/** The eight hextets of an IPv6 address, lower-case, or undefined if malformed. */
function expandIpv6(address: string): string[] | undefined {
  if (!/^[0-9a-f:]+$/i.test(address)) return undefined;
  const halves = address.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return undefined;
  const groups = [
    ...head,
    ...(halves.length === 2 ? Array<string>(fill).fill('0') : []),
    ...tail,
  ];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g)))
    return undefined;
  // Canonical hextets: lower-case, leading zeros dropped, so one /64 maps to
  // exactly one key whichever spelling arrives.
  return groups.map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}

interface Queue {
  running: number;
  readonly waiting: Array<(admitted: boolean) => void>;
}

/** Counts checks in progress for one key, and lets a few more wait. */
class Places {
  readonly #queues = new Map<string, Queue>();

  constructor(
    private readonly maxWaiting: number,
    private readonly maxWaitMs: number,
  ) {}

  async enter(key: string, limit: number): Promise<boolean> {
    const queue = this.#queues.get(key) ?? { running: 0, waiting: [] };
    this.#queues.set(key, queue);
    if (queue.running < limit) {
      queue.running += 1;
      return true;
    }
    const { waiting } = queue;
    if (waiting.length >= this.maxWaiting) return false;
    return new Promise<boolean>((resolve) => {
      const settle = (admitted: boolean) => {
        clearTimeout(timer);
        resolve(admitted);
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(settle), 1);
        settle(false);
      }, this.maxWaitMs);
      timer.unref();
      waiting.push(settle);
    });
  }

  /** Hands the finished check's place straight to the next one waiting. */
  leave(key: string): void {
    const queue = this.#queues.get(key);
    if (!queue) return;
    const next = queue.waiting.shift();
    if (next) next(true);
    else if (--queue.running === 0) this.#queues.delete(key);
  }
}

/** What a verified result tells the memory: whose session, and until when. */
export interface VerifiedSessionFacts {
  /** A stable per-person key, so one person's sessions evict only their own. */
  principal: string;
  /** When the session expires, in ms. Capped before use. */
  expiresAt: number;
}

interface Remembered {
  until: number;
  principal: string;
}

/**
 * Bounds how many account sessions are verified at once.
 *
 * A session is verified before anything is held against it, and verifying can
 * be a call to a deployment's identity provider, so the calls need a bound.
 * There is none across the whole Station: one caller could fill it and keep
 * everyone else out.
 *
 * - A session verified not long ago is bounded on its own, so nobody else can
 *   take its places, even from the same address. A session is remembered until
 *   it expires, so someone returning after a break is still recognised.
 * - Every other session shares its address's places. After repeated invalid
 *   sessions the address is slowed in proportion to what its checks cost. It is
 *   not refused, because the next one may be valid.
 *
 * Only a digest of a session that verified is kept, in memory, with a per-person
 * cap: each person has their own share of what is remembered. It chooses the
 * places a check uses and never admits anyone.
 */
export class AccountSessionChecks {
  readonly #verified = new Map<string, Remembered>();
  readonly #byPrincipal = new Map<string, Set<string>>();
  readonly #places: Places;
  readonly #invalid: RuntimeAuthFailureLimiter;
  readonly #now: () => number;
  readonly #perSession: number;
  readonly #perAddress: number;
  readonly #maxRemembered: number;
  readonly #maxPerPrincipal: number;

  constructor(
    options: {
      now?: () => number;
      perSession?: number;
      perAddress?: number;
      maxWaiting?: number;
      maxWaitMs?: number;
      maxRemembered?: number;
      maxPerPrincipal?: number;
    } = {},
  ) {
    const {
      now = Date.now,
      perSession = 64,
      perAddress = 8,
      maxWaiting = 64,
      maxWaitMs = 5_000,
      maxRemembered = MAX_REMEMBERED_SESSIONS,
      maxPerPrincipal = MAX_SESSIONS_PER_PRINCIPAL,
    } = options;
    this.#now = now;
    this.#perSession = perSession;
    this.#perAddress = perAddress;
    this.#maxRemembered = maxRemembered;
    this.#maxPerPrincipal = maxPerPrincipal;
    this.#places = new Places(maxWaiting, maxWaitMs);
    this.#invalid = new RuntimeAuthFailureLimiter({ now });
  }

  /**
   * Runs `check` when a place is free. `undefined` means none came free in
   * time, which says nothing about the credential.
   *
   * `check` passes its provider call to `hold`. The place stays taken until
   * that call settles, even when the caller has stopped waiting for it.
   *
   * `verified` reads a person and an expiry off an authenticated result, so the
   * session is remembered until it expires and counted against that person. A
   * result it does not recognise is remembered briefly under the session alone.
   */
  async run<Result extends { kind: string }>(
    credential: string,
    address: string,
    check: (
      hold: (call: Promise<Result>) => Promise<Result>,
    ) => Promise<Result>,
    verified?: (result: Result) => VerifiedSessionFacts | undefined,
  ): Promise<Result | undefined> {
    const session = createHash('sha256').update(credential).digest('base64url');
    const network = accountCheckNetworkKey(address);
    const remembered = this.#isRemembered(session);
    const key = remembered ? `session:${session}` : `address:${network}`;
    if (
      !(await this.#places.enter(
        key,
        remembered ? this.#perSession : this.#perAddress,
      ))
    )
      return undefined;
    let held = false;
    try {
      return await check((call) => {
        held = true;
        void this.#keepPlace(key, session, network, call, verified);
        return call;
      });
    } finally {
      if (!held) this.#places.leave(key);
    }
  }

  async #keepPlace<Result extends { kind: string }>(
    key: string,
    session: string,
    network: string,
    call: Promise<Result>,
    verified?: (result: Result) => VerifiedSessionFacts | undefined,
  ): Promise<void> {
    const started = performance.now();
    const result = await withinDeadline(
      call.catch(() => undefined),
      MAX_HOLD_MS,
      () => undefined,
      { unref: true },
    );
    // An outage says nothing about the session, so it changes nothing.
    if (result?.kind === 'authenticated') {
      this.#remember(session, verified?.(result));
    } else if (result && result.kind !== 'unavailable') {
      this.#forget(session);
      this.#invalid.recordFailure(network);
      if (this.#invalid.retryAfterSeconds(network) !== undefined) {
        const took = performance.now() - started;
        setTimeout(
          () => this.#places.leave(key),
          Math.min(took * SLOWED_FACTOR, MAX_SLOWED_MS),
        ).unref();
        return;
      }
    }
    this.#places.leave(key);
  }

  /**
   * Whether a verified session is still remembered. An expired entry is
   * cleaned up as it is read. Used by the check path and by tests; it grants
   * nothing, only reports which queue a check would use.
   */
  remembers(credential: string): boolean {
    return this.#isRemembered(
      createHash('sha256').update(credential).digest('base64url'),
    );
  }

  #isRemembered(session: string): boolean {
    const entry = this.#verified.get(session);
    if (entry === undefined) return false;
    if (entry.until > this.#now()) return true;
    this.#forget(session);
    return false;
  }

  #remember(session: string, facts: VerifiedSessionFacts | undefined): void {
    const now = this.#now();
    const until =
      facts && Number.isFinite(facts.expiresAt)
        ? Math.min(Math.max(facts.expiresAt, now), now + MAX_REMEMBER_MS)
        : now + REMEMBER_MS;
    const principal = facts?.principal ?? `session:${session}`;
    this.#forget(session);
    this.#verified.set(session, { until, principal });
    const group = this.#byPrincipal.get(principal) ?? new Set<string>();
    this.#byPrincipal.set(principal, group);
    group.add(session);
    // A person's own cap first, then the shared one: evict the session that
    // expires soonest, since it is worth the least.
    while (group.size > this.#maxPerPrincipal)
      this.#forget(this.#soonestToExpire(group)!);
    while (this.#verified.size > this.#maxRemembered)
      this.#forget(this.#soonestToExpire(this.#verified.keys())!);
  }

  #forget(session: string): void {
    const entry = this.#verified.get(session);
    if (!entry) return;
    this.#verified.delete(session);
    const group = this.#byPrincipal.get(entry.principal);
    if (group) {
      group.delete(session);
      if (group.size === 0) this.#byPrincipal.delete(entry.principal);
    }
  }

  #soonestToExpire(sessions: Iterable<string>): string | undefined {
    let soonest: string | undefined;
    let until = Number.POSITIVE_INFINITY;
    for (const session of sessions) {
      const entry = this.#verified.get(session);
      if (entry && entry.until < until) {
        until = entry.until;
        soonest = session;
      }
    }
    return soonest;
  }
}
