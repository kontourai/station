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

import { execFile } from 'node:child_process';
import { isRecord } from '../../utils/is-record.js';

export interface TailscaleCliResult {
  readonly stdout: string;
  /** `null` when the CLI could not be executed at all. */
  readonly exitCode: number | null;
  /** True only when the executable does not exist; installed failures are unverifiable. */
  readonly unavailable?: boolean;
}

type TailscaleCli = (args: readonly string[]) => Promise<TailscaleCliResult>;

/**
 * Tailscale's signed macOS app-bundle command. This is a reviewed, constant
 * path — never a value derived from a request, configuration, or PATH entry.
 */
export const TAILSCALE_MACOS_APP_CLI =
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

/**
 * Ordered executable names this process is permitted to invoke. A GUI-launched
 * packaged app does not inherit an interactive shell PATH, so macOS tries the
 * official app bundle before the ordinary PATH installation.
 */
function tailscaleCliExecutableCandidates(
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  return platform === 'darwin'
    ? [TAILSCALE_MACOS_APP_CLI, 'tailscale']
    : ['tailscale'];
}

type TailscaleCliExecutor = (
  executable: string,
  args: readonly string[],
) => Promise<TailscaleCliResult>;

/** Loopback hosts a serve mapping may name for a port on this machine. */
const LOOPBACK_PROXY_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '[::1]',
  '::1',
]);

/**
 * A MagicDNS name, lowercased and trailing-dot-stripped. Deliberately strict:
 * this becomes the authority a paired device is told to trust, so anything
 * that is not a plain `*.ts.net` hostname is refused rather than coerced.
 */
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

export function parseMagicDnsHost(statusJson: string): string | undefined {
  let status: unknown;
  try {
    status = JSON.parse(statusJson);
  } catch {
    return undefined;
  }
  if (!status || typeof status !== 'object' || Array.isArray(status)) {
    return undefined;
  }
  const self = (status as { Self?: unknown }).Self;
  if (!self || typeof self !== 'object' || Array.isArray(self))
    return undefined;
  const record = self as { DNSName?: unknown; Online?: unknown };
  if (record.Online === false) return undefined;
  if (typeof record.DNSName !== 'string') return undefined;
  const host = record.DNSName.replace(/\.$/, '').toLowerCase();
  if (
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(
      host,
    ) ||
    !host.endsWith('.ts.net')
  ) {
    return undefined;
  }
  return host;
}

/** The local port a serve handler proxies to, when it proxies to this machine. */
function loopbackProxyPort(handler: unknown): number | undefined {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) {
    return undefined;
  }
  const proxy = (handler as { Proxy?: unknown }).Proxy;
  if (typeof proxy !== 'string') return undefined;
  let target: URL;
  try {
    target = new URL(proxy);
  } catch {
    return undefined;
  }
  if (target.protocol !== 'http:') return undefined;
  if (!LOOPBACK_PROXY_HOSTS.has(target.hostname)) return undefined;
  if (target.pathname !== '/' && target.pathname !== '') return undefined;
  if (target.search || target.hash) return undefined;
  const port = Number(target.port);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined;
}

interface ServeOriginCandidate {
  readonly origin: string;
  /**
   * True only when the daemon would serve nothing but this Station at the
   * origin: every handler proxies to one of `localPorts`, Funnel is off for
   * the authority, no raw TCP forward replaces the web listener, and no
   * foreground `serve` session overrides it.
   */
  readonly ownedByStation: boolean;
}

/** Every `host:port` a foreground session configures or exposes through Funnel. */
function foregroundOrFunnelAuthorities(
  config: Record<string, unknown>,
): Set<string> {
  const authorities = new Set<string>();
  const funnel = config.AllowFunnel;
  if (isRecord(funnel)) {
    for (const [authority, allowed] of Object.entries(funnel)) {
      if (allowed === true) authorities.add(authority.toLowerCase());
    }
  }
  const foreground = config.Foreground;
  if (isRecord(foreground)) {
    for (const session of Object.values(foreground)) {
      if (!isRecord(session)) continue;
      if (isRecord(session.Web)) {
        for (const authority of Object.keys(session.Web)) {
          authorities.add(authority.toLowerCase());
        }
      }
      for (const authority of foregroundOrFunnelAuthorities(session)) {
        authorities.add(authority);
      }
    }
  }
  return authorities;
}

/** Root-handler candidates on this node's MagicDNS authority, in canonical order. */
function serveOriginCandidates(
  serveJson: string,
  magicDnsHost: string,
  localPorts: readonly number[],
): readonly ServeOriginCandidate[] | undefined {
  let serve: unknown;
  try {
    serve = JSON.parse(serveJson);
  } catch {
    return undefined;
  }
  if (!isRecord(serve)) return undefined;
  const web = serve.Web;
  if (!isRecord(web)) return undefined;
  const wanted = new Set(localPorts);
  const unowned = foregroundOrFunnelAuthorities(serve);
  const tcp = isRecord(serve.TCP) ? serve.TCP : {};
  const candidates: ServeOriginCandidate[] = [];
  for (const [authority, listener] of Object.entries(web)) {
    // Keys are `host:port`; IPv6 literals never appear here because a serve
    // listener is published on the node's own MagicDNS authority.
    const separator = authority.lastIndexOf(':');
    if (separator <= 0) continue;
    const host = authority.slice(0, separator).toLowerCase();
    const servePort = Number(authority.slice(separator + 1));
    if (host !== magicDnsHost) continue;
    if (!Number.isInteger(servePort) || servePort <= 0 || servePort > 65_535) {
      continue;
    }
    if (!isRecord(listener)) continue;
    const handlers = listener.Handlers;
    if (!isRecord(handlers)) continue;
    const port = loopbackProxyPort(handlers['/']);
    if (port === undefined || !wanted.has(port)) continue;
    const tcpListener = tcp[String(servePort)];
    const ownedByStation =
      !unowned.has(`${host}:${servePort}`) &&
      !(isRecord(tcpListener) && 'TCPForward' in tcpListener) &&
      Object.values(handlers).every((handler) => {
        const target = loopbackProxyPort(handler);
        return target !== undefined && wanted.has(target);
      });
    candidates.push({
      origin:
        servePort === 443 ? `https://${host}` : `https://${host}:${servePort}`,
      ownedByStation,
    });
  }
  if (candidates.length === 0) return undefined;
  // Deterministic when several listeners reach the same Station: prefer the
  // default HTTPS port, then the lowest, so the endpoint a device is handed
  // does not depend on object key order.
  candidates.sort(({ origin: left }, { origin: right }) => {
    const leftPort = Number(new URL(left).port || '443');
    const rightPort = Number(new URL(right).port || '443');
    if (leftPort === rightPort) return left.localeCompare(right);
    if (leftPort === 443) return -1;
    if (rightPort === 443) return 1;
    return leftPort - rightPort;
  });
  return candidates;
}

/**
 * The daemon-validated public HTTPS origins that serve one of `localPorts`,
 * ordered deterministically, or `undefined`.
 *
 * Only root (`/`) handlers count: a mapping that serves this Station under a
 * subpath does not make its origin a valid pairing endpoint, because the
 * device would resolve the pairing paths against the origin and miss the
 * prefix. Only mappings on the node's own MagicDNS authority count, so a
 * mapping published for some other host cannot supply the endpoint.
 */
export function parseServePublicOrigins(
  serveJson: string,
  magicDnsHost: string,
  localPorts: readonly number[],
): readonly string[] | undefined {
  return serveOriginCandidates(serveJson, magicDnsHost, localPorts)?.map(
    (candidate) => candidate.origin,
  );
}

/**
 * The subset of {@link parseServePublicOrigins} this Station may treat as its
 * own browser origin: a page or caller presenting it can only have come from
 * this Station, because the daemon serves nothing else there and does not
 * expose it through Funnel. Returns `[]` when none qualifies.
 */
export function parseServeOwnedOrigins(
  serveJson: string,
  magicDnsHost: string,
  localPorts: readonly number[],
): readonly string[] {
  return (serveOriginCandidates(serveJson, magicDnsHost, localPorts) ?? [])
    .filter((candidate) => candidate.ownedByStation)
    .map((candidate) => candidate.origin);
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

  const read = async (): Promise<IngressLookup> => {
    if (within(cachedAt, ttlMs)) return cached;
    // Collapse concurrent misses so a burst of requests spawns one lookup.
    inFlight ??= lookup().finally(() => {
      inFlight = undefined;
    });
    const resolved = await inFlight;
    cached = resolved;
    cachedAt = now();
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
    admissionInFlight ??= (async () => {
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
        const fresh = await Promise.race([lookup(), deadline]);
        // A fresh read also refreshes endpoint suggestions.
        cached = fresh;
        cachedAt = now();
        owned = fresh;
      } finally {
        clearTimeout(timer);
      }
      admittedAt = startedAt;
      // Evidence already older than the bound admits nothing (fail closed);
      // the next admission reads the daemon again.
      admitted = within(startedAt, admissionTtlMs)
        ? owned
        : { outcome: 'indeterminate' };
      return admitted;
    })().finally(() => {
      admissionInFlight = undefined;
    });
    return admissionInFlight;
  };

  return {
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

/** Bounded, non-throwing invocation of one reviewed Tailscale executable. */
const executeTailscaleCli: TailscaleCliExecutor = (executable, args) =>
  new Promise((resolvePromise) => {
    execFile(
      executable,
      [...args],
      {
        timeout: 2_500,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout) => {
        // An absent CLI, a timeout, and a non-zero exit all mean the same
        // thing to the caller: no origin. `code` is absent for a spawn
        // failure, which `null` distinguishes from a real non-zero exit.
        const code =
          error && typeof (error as { code?: unknown }).code === 'number'
            ? ((error as { code: number }).code satisfies number)
            : error
              ? null
              : 0;
        resolvePromise({
          stdout: stdout ?? '',
          exitCode: code,
          ...(error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))
            ? { unavailable: true }
            : {}),
        });
      },
    );
  });

/**
 * Bounded, non-throwing CLI discovery. Every executable is an exact reviewed
 * candidate, and only a successful invocation is accepted. This preserves the
 * ordinary PATH install as a fallback when a packaged macOS app cannot invoke
 * its official app-bundle command.
 */
export function createTailscaleCli(
  input: {
    readonly platform?: NodeJS.Platform;
    readonly execute?: TailscaleCliExecutor;
  } = {},
): TailscaleCli {
  const candidates = tailscaleCliExecutableCandidates(input.platform);
  const execute = input.execute ?? executeTailscaleCli;
  return async (args) => {
    let allAbsent = true;
    for (const executable of candidates) {
      try {
        const result = await execute(executable, args);
        if (result.exitCode === 0) return result;
        if (result.unavailable !== true) allAbsent = false;
      } catch {
        allAbsent = false;
        // A malformed executor or failed spawn is indistinguishable from an
        // unavailable candidate at this narrow, fail-closed boundary.
      }
    }
    return {
      stdout: '',
      exitCode: null,
      ...(allAbsent ? { unavailable: true } : {}),
    };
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
