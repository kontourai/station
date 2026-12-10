/**
 * This Station's public tailnet origin, asked of Tailscale rather than
 * reconstructed from a request (archive#3379 follow-up).
 *
 * A pairing endpoint must be an address the DEVICE can reach. The public
 * pairing routes derived it from `new URL(c.req.url).origin`, which is only
 * true when the client reached the API directly. Behind `tailscale serve` —
 * the topology Station's own docs and `station environment offer --tailscale`
 * assume — TLS terminates in the Tailscale daemon and the API sees plain HTTP
 * with either the tailnet Host or, through Station's UI proxy, `127.0.0.1`.
 * Both produce a wrong endpoint, and the first is additionally REJECTED by
 * `createOffer`'s "https or private/loopback" rule, which is why an access
 * request over the tailnet failed with `invalid_request`.
 *
 * Forwarded headers are not the answer: `x-forwarded-proto` and
 * `x-forwarded-host` are attacker-controlled for anyone who can reach the API
 * directly, and this value decides where a credential is later presented. So
 * ask the daemon instead. `tailscale serve status --json` states which public
 * origin proxies to which local port, and `tailscale status --json` states
 * this node's MagicDNS name; neither is client-influenced.
 *
 * Both shipping topologies consume this. Behind Station's own UI proxy the
 * hop is attested and the caller prefers this value outright. Pointed
 * STRAIGHT at a server (a channel app, which has no proxy: archive#3645) no
 * attestation can exist, so the caller instead requires the request's Host
 * to equal the origin resolved here — the daemon's own statement of where it
 * serves us — before using it. `station environment offer --tailscale` still
 * demands the direct topology and refuses the proxy one; that residual
 * disagreement lives with archive#3645's history.
 *
 * This resolves every valid origin. WHETHER to select one over the request
 * URL is the caller's decision, made against the caller's own evidence of how
 * the request arrived.
 */

import {
  createTailscaleCli,
  parseMagicDnsHost,
  parseServeOwnedOrigins,
  parseServePublicOrigins,
  type TailscaleCli,
} from '@kontourai/station-shared/tailscale';

/** `tailscale status --json` parses and does not report this node offline. */
function reportsOnline(statusJson: string): boolean {
  try {
    const self = (JSON.parse(statusJson) as { Self?: { Online?: unknown } })
      ?.Self;
    return (
      !!self &&
      typeof self === 'object' &&
      !Array.isArray(self) &&
      self.Online !== false
    );
  } catch {
    return false;
  }
}

interface PublicIngressOriginResolver {
  /**
   * Daemon-validated origins in canonical order, or `undefined` whenever no
   * origin can be established. Never throws.
   *
   * A proxy-attested request cannot retain its original authority, so its
   * caller uses the first (default HTTPS port, then lowest port) origin. A
   * direct request instead matches its exact request authority against this
   * complete list.
   */
  resolve(): Promise<readonly string[] | undefined>;
  /**
   * The subset of {@link resolve} this Station owns
   * ({@link parseServeOwnedOrigins}), read by the same cached lookup, or
   * `undefined` when there is none. Never throws.
   *
   * These are the only Serve addresses Station offers a person: its routes,
   * the endpoint suggestions and its own allowed addresses. A shared origin
   * (another app's handler beside Station's, a raw TCP forward, Funnel) is
   * still a valid pairing endpoint for a request that already arrived through
   * it, but a page served there is refused as `Origin`, so offering it would
   * hand out an address Station then turns away (#6048).
   */
  resolveOwned(): Promise<readonly string[] | undefined>;
  /**
   * This node's MagicDNS name, read by the same cached lookup, or `undefined`
   * when Tailscale is absent or offline. Never throws.
   */
  magicDnsHost(): Promise<string | undefined>;
  /**
   * True when `origin` is exactly one of this Station's owned Serve origins
   * ({@link parseServeOwnedOrigins}). Anything that is not a canonical
   * `https://*.ts.net` origin is refused without consulting the daemon, so a
   * stream of foreign Origins cannot make this spawn processes. Never throws.
   *
   * This is a security admission, so it never reads the 30-second suggestion
   * cache: it reads the daemon through its own single-flight lookup whose
   * answer is trusted for at most `admissionTtlMs` (1 s) counted from when
   * the lookup started. A reply that arrives after that bound, a lookup that
   * fails, or one that outlasts `admissionTimeoutMs` refuses (fail closed).
   */
  isOwnedOrigin(origin: string): Promise<boolean>;
  ownedOrigins(localPorts?: readonly number[]): Promise<readonly string[]>;
  /**
   * {@link ownedOrigins} with how the answer was reached, from the same
   * one-second admission read. `answered`: the daemon stated its Serve
   * configuration (an empty list is a real "none", including Funnel turning
   * an address public). `unavailable`: no usable Tailscale CLI. `indeterminate`:
   * the lookup failed, timed out, outlasted its trust bound, or the node was
   * offline; its empty list says nothing about the configuration.
   */
  ownedOriginsObservation(localPorts?: readonly number[]): Promise<{
    readonly outcome: IngressOutcome;
    readonly origins: readonly string[];
  }>;
  /**
   * Forgets the cached suggestion lookup, so the next read asks the daemon
   * again. Called after Station itself changed Tailscale Serve, which must
   * show at once rather than after the 30-second cache expires.
   */
  invalidate(): void;
}

type IngressOutcome = 'answered' | 'unavailable' | 'indeterminate';

interface IngressLookup {
  readonly serveJson?: string;
  readonly host?: string;
  readonly origins?: readonly string[];
  readonly ownedOrigins?: readonly string[];
  /** Absent on the legacy empty answer, which reads as indeterminate. */
  readonly outcome?: IngressOutcome;
}

/**
 * Caches the resolved origins for `ttlMs`. Pairing is rare, but the lookup
 * spawns two processes, and an operator can change `tailscale serve` while
 * Station runs — so this re-reads periodically instead of pinning a value at
 * boot that would silently go stale.
 *
 * A failed lookup is cached for the same interval: when Tailscale is absent
 * (the common case for a laptop-only Station) this must not spawn processes
 * per request.
 */
export function createPublicIngressOriginResolver(input: {
  readonly localPorts: readonly number[];
  readonly cli: TailscaleCli;
  readonly ttlMs?: number;
  /** Longest an ownership answer is trusted for admission. */
  readonly admissionTtlMs?: number;
  /** Bound on one admission lookup; a slower daemon refuses. */
  readonly admissionTimeoutMs?: number;
  /** Monotonic milliseconds (default `performance.now`); a test seam. */
  readonly now?: () => number;
}): PublicIngressOriginResolver {
  const ttlMs = input.ttlMs ?? 30_000;
  const admissionTtlMs = input.admissionTtlMs ?? 1_000;
  const admissionTimeoutMs = input.admissionTimeoutMs ?? 3_000;
  // Monotonic: ages for a trust decision must not move with the wall clock
  // (a clock set back would make old evidence look fresh).
  const now = input.now ?? (() => performance.now());
  /** Within `bound` of `since`; a negative age (time went back) is not. */
  const within = (since: number, bound: number) => {
    const age = now() - since;
    return age >= 0 && age < bound;
  };
  let cachedAt = Number.NEGATIVE_INFINITY;
  let cached: IngressLookup = {};
  let inFlight: Promise<IngressLookup> | undefined;

  const lookup = async (): Promise<IngressLookup> => {
    try {
      const status = await input.cli(['status', '--json']);
      if (status.unavailable === true) return { outcome: 'unavailable' };
      if (status.exitCode !== 0) return { outcome: 'indeterminate' };
      const host = parseMagicDnsHost(status.stdout);
      // Offline (as just after waking from sleep) or unreadable says nothing
      // about Serve; an online node without a MagicDNS name owns no address.
      if (!host)
        return {
          outcome: reportsOnline(status.stdout) ? 'answered' : 'indeterminate',
        };
      const serve = await input.cli(['serve', 'status', '--json']);
      if (serve.unavailable === true) return { host, outcome: 'unavailable' };
      if (serve.exitCode !== 0) return { host, outcome: 'indeterminate' };
      return {
        outcome: 'answered',
        host,
        serveJson: serve.stdout,
        origins: parseServePublicOrigins(serve.stdout, host, input.localPorts),
        ownedOrigins: parseServeOwnedOrigins(
          serve.stdout,
          host,
          input.localPorts,
        ),
      };
    } catch {
      return { outcome: 'indeterminate' };
    }
  };

  // Bumped by `invalidate`: a lookup that started before it describes the
  // configuration Station just changed, so its answer is returned to its own
  // callers but never cached.
  let generation = 0;
  const read = async (): Promise<IngressLookup> => {
    if (within(cachedAt, ttlMs)) return cached;
    // Collapse concurrent misses so a burst of requests spawns one lookup.
    const started = generation;
    if (!inFlight) {
      const created = lookup().finally(() => {
        if (inFlight === created) inFlight = undefined;
      });
      inFlight = created;
    }
    const resolved = await inFlight;
    if (started === generation) {
      cached = resolved;
      cachedAt = now();
    }
    return resolved;
  };

  // Admission's own cache. One short-lived answer coalesces a burst of
  // requests (the UI sends Origin on every POST) into one daemon read, so
  // reconfiguring Serve or turning Funnel on stops admitting within about a
  // second instead of the suggestion cache's 30.
  let admittedAt = Number.NEGATIVE_INFINITY;
  let admitted: IngressLookup = {};
  let admissionInFlight: Promise<IngressLookup> | undefined;
  const ownedForAdmission = async (): Promise<IngressLookup> => {
    if (within(admittedAt, admissionTtlMs)) return admitted;
    if (admissionInFlight) return admissionInFlight;
    // A lookup that `invalidate` overtook describes the configuration Station
    // just changed: it answers its own callers but writes neither cache.
    const started = generation;
    const created = (async () => {
      // Trust is bounded from when the evidence was asked for, not when it
      // arrived: a slow daemon reply describes the configuration as it was
      // at the start, so it can only shorten the window, never extend it.
      const startedAt = now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<IngressLookup>((resolveDeadline) => {
        timer = setTimeout(
          () => resolveDeadline({ outcome: 'indeterminate' }),
          admissionTimeoutMs,
        );
        timer.unref?.();
      });
      let owned: IngressLookup = {};
      try {
        owned = await Promise.race([lookup(), deadline]);
      } finally {
        clearTimeout(timer);
      }
      // Evidence already older than the bound admits nothing (fail closed);
      // the next admission reads the daemon again.
      const answer: IngressLookup = within(startedAt, admissionTtlMs)
        ? owned
        : { outcome: 'indeterminate' };
      if (started === generation) {
        // A fresh read also refreshes endpoint suggestions.
        cached = owned;
        cachedAt = now();
        admitted = answer;
        admittedAt = startedAt;
      }
      return answer;
    })().finally(() => {
      if (admissionInFlight === created) admissionInFlight = undefined;
    });
    admissionInFlight = created;
    return created;
  };

  return {
    invalidate() {
      generation += 1;
      inFlight = undefined;
      admissionInFlight = undefined;
      cachedAt = Number.NEGATIVE_INFINITY;
      admittedAt = Number.NEGATIVE_INFINITY;
    },
    async ownedOrigins(localPorts) {
      const snapshot = await ownedForAdmission();
      return localPorts && snapshot.host && snapshot.serveJson
        ? parseServeOwnedOrigins(snapshot.serveJson, snapshot.host, localPorts)
        : (snapshot.ownedOrigins ?? []);
    },
    async ownedOriginsObservation(localPorts) {
      const snapshot = await ownedForAdmission();
      const outcome = snapshot.outcome ?? 'indeterminate';
      return {
        outcome,
        origins:
          outcome !== 'answered'
            ? []
            : localPorts && snapshot.host && snapshot.serveJson
              ? parseServeOwnedOrigins(
                  snapshot.serveJson,
                  snapshot.host,
                  localPorts,
                )
              : (snapshot.ownedOrigins ?? []),
      };
    },
    async resolve() {
      return (await read()).origins;
    },
    async resolveOwned() {
      const owned = (await read()).ownedOrigins;
      return owned && owned.length > 0 ? owned : undefined;
    },
    async magicDnsHost() {
      return (await read()).host;
    },
    async isOwnedOrigin(origin) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        return false;
      }
      if (
        parsed.protocol !== 'https:' ||
        parsed.origin !== origin ||
        !parsed.hostname.endsWith('.ts.net')
      ) {
        return false;
      }
      return ((await ownedForAdmission()).ownedOrigins ?? []).includes(origin);
    },
  };
}

/** Bounded, non-throwing `tailscale` invocation. */
const defaultTailscaleCli = createTailscaleCli();

const resolvers = new Map<string, PublicIngressOriginResolver>();

/**
 * The process-wide resolver for this server's ports, memoized so its cache is
 * shared rather than re-created per call site.
 *
 * `STATION_UI_PORT` is included because a `tailscale serve` mapping for this
 * Station usually targets the sibling UI proxy, not the API: the proxy is what
 * a human browses to, and it forwards the pairing paths onward. A mapping to
 * either port is this Station, so either establishes the same public origin.
 */
export function publicIngressOriginResolver(
  serverPort: number,
  environment: NodeJS.ProcessEnv = process.env,
): PublicIngressOriginResolver {
  // Keyed by the ports it resolves, not by `serverPort` alone: memoizing on
  // the port while accepting an `environment` argument would silently ignore
  // that argument on every later call, which is a trap for a test that passes
  // one. In production `process.env` is constant and this is a single entry.
  const uiPortValue = Number(environment.STATION_UI_PORT);
  const key = `${serverPort}:${environment.STATION_UI_PORT ?? ''}`;
  const existing = resolvers.get(key);
  if (existing) return existing;
  const localPorts = [
    serverPort,
    ...(Number.isInteger(uiPortValue) && uiPortValue > 0 ? [uiPortValue] : []),
  ];
  const created = createPublicIngressOriginResolver({
    localPorts,
    cli: defaultTailscaleCli,
  });
  resolvers.set(key, created);
  return created;
}

/** A negative exposure proof must inspect every handler/forward, not just the root MagicDNS origin. */
export async function inspectServePort(
  port: number,
  cli: TailscaleCli = defaultTailscaleCli,
): Promise<'clear' | 'mapped' | 'unverifiable'> {
  const result = await cli(['serve', 'status', '--json']);
  if (result.unavailable === true) return 'clear';
  if (result.exitCode !== 0) return 'unverifiable';
  let status: unknown;
  try {
    status = JSON.parse(result.stdout);
  } catch {
    return 'unverifiable';
  }
  if (!status || typeof status !== 'object' || Array.isArray(status))
    return 'unverifiable';
  let mapped = false,
    invalid = false;
  const record = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const target = (value: unknown) => {
    if (typeof value !== 'string') {
      invalid = true;
      return;
    }
    if (/^\d+$/.test(value)) {
      const targetPort = Number(value);
      if (targetPort < 1 || targetPort > 65535) invalid = true;
      else if (targetPort === port) mapped = true;
      return;
    }
    try {
      const url = new URL(value.includes('://') ? value : `tcp://${value}`);
      if (
        !url.hostname ||
        !['tcp:', 'http:', 'https:', 'https+insecure:'].includes(url.protocol)
      )
        invalid = true;
      if (Number(url.port || (url.protocol === 'http:' ? 80 : 443)) === port)
        mapped = true;
    } catch {
      invalid = true;
    }
  };
  const config = (value: unknown) => {
    if (!record(value)) {
      invalid = true;
      return;
    }
    for (const [key, section] of Object.entries(value)) {
      if (key === 'TCP') {
        if (!record(section)) {
          invalid = true;
          continue;
        }
        for (const listener of Object.values(section)) {
          if (
            !record(listener) ||
            Object.entries(listener).some(
              ([field, v]) =>
                !['HTTPS', 'HTTP', 'TCPForward', 'TerminateTLS'].includes(
                  field,
                ) ||
                (field === 'HTTPS' || field === 'HTTP'
                  ? typeof v !== 'boolean'
                  : typeof v !== 'string'),
            )
          ) {
            invalid = true;
            continue;
          }
          if ('TCPForward' in listener) target(listener.TCPForward);
        }
      } else if (key === 'Web') {
        if (!record(section)) {
          invalid = true;
          continue;
        }
        for (const listener of Object.values(section)) {
          if (!record(listener) || !record(listener.Handlers)) {
            invalid = true;
            continue;
          }
          for (const handler of Object.values(listener.Handlers)) {
            if (!record(handler)) {
              invalid = true;
              continue;
            }
            for (const [field, v] of Object.entries(handler)) {
              if (field === 'Proxy') target(v);
              else if (
                !['Path', 'Text'].includes(field) ||
                typeof v !== 'string'
              )
                invalid = true;
            }
          }
        }
      } else if (key === 'Foreground') {
        if (!record(section)) invalid = true;
        else for (const nested of Object.values(section)) config(nested);
      } else if (!['AllowFunnel', 'ETag'].includes(key)) {
        // A new Serve feature might forward traffic; do not infer absence from an unknown schema.
        invalid = true;
      }
    }
  };
  config(status);
  return mapped ? 'mapped' : invalid ? 'unverifiable' : 'clear';
}
